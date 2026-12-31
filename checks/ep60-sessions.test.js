// 60편 확인: 내 로그인만 보고 끊고, 여러 번 틀리면 잠깐 멈추고, 없는 아이디도 똑같다.
import test, { before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startLab } from './helper.js';
import { main, ids } from './approvals-helper.js';

let lab, id, auth;
const row = async (sql, p) => (await lab.sql(sql, p))[0];
const list = async (c) => [...main((await c.get('/me/sessions')).text).matchAll(/<tr[^>]*data-session="(\d+)"[^>]*>/g)].map((m) => ({ no: Number(m[1]), here: /data-here="1"/.test(m[0]) }));
const bad = async (username, password = '틀린비밀번호') => { const c = lab.anon(); return c.post('/login', { username, password }); };
const alive = async (c) => (await c.get('/boards')).status === 200;

before(async () => { lab = await startLab(); id = await ids(lab); auth = await import('../src/auth.js'); });
after(async () => { await lab.stop(); });
beforeEach(async () => { await lab.sql('DELETE FROM login_pauses'); await lab.sql('DELETE FROM sessions'); });

test('핵심: 내 자리에서 다른 곳의 로그인을 끊으면, 거기서는 다음에 누를 때 막힌다', async () => {
  const desk = await lab.as('lee'), room = await lab.as('lee'); const l = await list(desk);
  assert.equal(l.length, 2); assert.equal(l.filter((x) => x.here).length, 1);
  assert.equal((await desk.post(`/me/sessions/${l.find((x) => !x.here).no}/end`)).status, 302);
  assert.equal(await alive(room), false); assert.equal(await alive(desk), true); assert.equal((await list(desk)).length, 1);
});

test('정상: 여기만 남기고 모두 끊기. 다른 사람의 로그인은 그대로', async () => {
  const [a, b, c, k] = [await lab.as('lee'), await lab.as('lee'), await lab.as('lee'), await lab.as('kim')]; await list(a);
  assert.equal((await a.post('/me/sessions/end-others')).status, 302); assert.deepEqual([await alive(a), await alive(b), await alive(c), await alive(k)], [true, false, false, true]);
});

test('거부: 남의 로그인은 보이지도 끊기지도 않는다. 화면에 토큰이 없다', async () => {
  const lee = await lab.as('lee'), yoon = await lab.as('yoon'); const no = (await row('SELECT id FROM sessions WHERE user_id = $1', [id.lee])).id;
  assert.ok((await list(yoon)).every((x) => x.no !== Number(no))); assert.equal((await yoon.post(`/me/sessions/${no}/end`)).status, 404); assert.equal(await alive(lee), true);
  const t = (await lee.get('/me/sessions')).text; const s = await row('SELECT token_hash FROM sessions WHERE id = $1', [no]);
  assert.ok(!t.includes(s.token_hash) && !t.includes(lee.cookie.split('=')[1]));
});

test('핵심: 5번 틀리면 맞는 비밀번호도 잠깐 안 받고, 시간이 지나면 풀린다', async () => {
  const inside = await lab.as('jung');
  for (let i = 0; i < auth.WRONG_LIMIT; i += 1) assert.ok([401, 429].includes((await bad('jung')).status));
  const r = await bad('jung', 'pass1234'); assert.equal(r.status, 429); assert.match(r.text, /잠깐 멈췄습니다/); assert.equal(await alive(inside), true);
  assert.equal((await bad('kim', 'pass1234')).status, 302);
  const u = (await row('SELECT paused_until FROM login_pauses WHERE paused_until IS NOT NULL')).paused_until; await bad('jung');
  assert.deepEqual((await row('SELECT paused_until FROM login_pauses WHERE paused_until IS NOT NULL')).paused_until, u);
  await lab.sql(`UPDATE login_pauses SET first_wrong_at = first_wrong_at - interval '6 minutes', paused_until = paused_until - interval '6 minutes'`);
  assert.equal((await bad('jung')).status, 401); assert.equal((await bad('jung', 'pass1234')).status, 302);
});

test('핵심: 없는 아이디도 같은 말로 똑같이 멈추고, 아이디를 저장하지 않는다', async () => {
  const strip = (t) => t.replaceAll('nobody1', 'X').replaceAll('park', 'X');
  for (let i = 0; i < 6; i += 1) { const [a, b] = [await bad('park'), await bad('nobody1')]; assert.equal(a.status, b.status); assert.equal(strip(a.text), strip(b.text)); }
  assert.equal((await bad('nobody1')).status, 429);
  assert.ok(!JSON.stringify([await lab.sql('SELECT * FROM login_pauses'), await lab.sql(`SELECT detail, resource_id FROM audit_events WHERE action = 'login.pause'`)]).match(/nobody1|park/));
});

test('경계: 동시에 틀려도 빠뜨리지 않고 센다', async () => {
  await Promise.all(Array.from({ length: auth.WRONG_LIMIT }, () => bad('seo'))); assert.equal((await bad('seo', 'pass1234')).status, 429);
});

test('경계: 저절로 보낸 요청은 쓴 것으로 치지 않고, 오래 안 쓰면 끊긴다', async () => {
  const lee = await lab.as('lee'); const back = async (m) => lab.sql('UPDATE sessions SET last_seen_at = now() - make_interval(mins => $1::int) WHERE user_id = $2', [m, id.lee]);
  const seen = async () => Number((await row('SELECT extract(epoch FROM now() - last_seen_at) AS s FROM sessions WHERE user_id = $1', [id.lee])).s);
  await back(3); await fetch(`${lab.base}/boards`, { headers: { cookie: lee.cookie, 'x-background': '1' } }); assert.ok(await seen() > 170);
  await lee.get('/boards'); assert.ok(await seen() < 60);
  await back(auth.IDLE_MINUTES + 1); assert.equal(await alive(lee), false);
});

test('정상: 백업에 멈춤과 비밀 값이 들어가지 않는다', async () => {
  const { SKIP_TABLES } = await import('../scripts/backup-common.js'); for (const t of ['login_pauses', 'app_secrets']) assert.ok(SKIP_TABLES.includes(t), t);
  await bad('kim'); const { backup } = await import('../scripts/backup.js'); const { execFileSync } = await import('node:child_process'); const fs = await import('node:fs'); const out = fs.mkdtempSync('/tmp/office-lab-ep60-');
  try { const d = await backup({ databaseUrl: process.env.DATABASE_URL, filesDir: lab.filesDir, outDir: out }); const toc = execFileSync('pg_restore', ['-l', `${d}/db.dump`]).toString(); assert.doesNotMatch(toc, /TABLE DATA public (login_pauses|app_secrets|sessions) /); assert.match(toc, /TABLE public login_pauses /); } finally { fs.rmSync(out, { recursive: true, force: true }); }
});
