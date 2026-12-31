// 64편 확인: 오류 화면에는 번호만, 기록에는 적은 글이 없고, 운영 담당만 번호로 찾는다.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { startLab, Client, login } from './helper.js';
import { main, ids } from './approvals-helper.js';
import { createApp } from '../src/app.js';

let lab, id, srv, base, kim, jung, E, logged = [], real;
const SECRET = '급여비밀글';
const row = async (sql, p) => (await lab.sql(sql, p))[0];
const codeIn = (t) => t.match(/<b[^>]*data-error-code[^>]*>\s*(E-[A-Z2-9]{4}-[A-Z2-9]{4})\s*<\/b>/)?.[1];
const boom = async () => { const r = await kim.get(`/boom/77?q=${encodeURIComponent(SECRET)}`); return { ...r, code: codeIn(r.text) }; };

before(async () => {
  lab = await startLab(); id = await ids(lab); E = await import('../src/errors.js'); real = console.error; console.error = (...a) => { logged.push(a.map((x) => (x instanceof Error ? x.stack : String(x))).join(' ')); };
  const r = express.Router(); r.all('/boom/:id', () => { throw new Error(`고장 ${SECRET} /private/fixture-77.js`); });
  r.get('/dbboom/:id', async () => { await lab.pool.query('SELECT $1::int', [SECRET]); });
  srv = await new Promise((ok) => { const s = createApp(lab.pool, { filesDir: lab.filesDir, extraRoutes: r }).listen(0, '127.0.0.1', () => ok(s)); });
  base = `http://127.0.0.1:${srv.address().port}`; [kim, jung] = await Promise.all(['kim', 'jung'].map((u) => login(base, u)));
});
after(async () => { if (real) console.error = real; try { if (srv) await new Promise((ok) => srv.close(ok)); } finally { await lab?.stop(); } });

test('핵심: 오류 화면에 번호가 나오고, 원문은 나오지 않는다', async () => {
  const r = await boom(); assert.equal(r.status, 500); assert.ok(r.code); assert.ok(!r.text.includes(SECRET) && !r.text.includes('fixture-77')); assert.ok(logged.some((l) => l.includes(r.code)));
  assert.doesNotMatch(r.text, /확실하지 않습니다/); await kim.get('/me'); const p = await kim.post('/boom/77', { body: SECRET }); assert.equal(p.status, 500); assert.match(p.text, /확실하지 않습니다/);
});

test('핵심: 기록에는 화면의 모양만 있고, 주소의 값과 적은 글이 없다', async () => {
  const { code } = await boom(); const d = await kim.get('/dbboom/77'); const all = await lab.sql('SELECT * FROM error_reports'); const t = JSON.stringify(all);
  assert.ok(!t.includes(SECRET) && !t.includes('boom/77') && !t.includes(encodeURIComponent(SECRET)));
  const a = all.find((x) => x.code === code), b = all.find((x) => x.code === codeIn(d.text)); assert.equal(a.route, '/boom/:id'); assert.equal(a.kind, 'app'); assert.equal(b.kind, 'db'); assert.equal(Number(a.user_id), id.kim); assert.ok(a.request_id);
});

test('핵심: 앱이 알고 답한 것은 오류 번호를 만들지 않는다', async () => {
  const n = async () => Number((await row('SELECT count(*) AS n FROM error_reports')).n); const was = await n();
  assert.equal((await kim.get('/admin/users')).status, 404); assert.equal((await kim.get('/tasks/999999')).status, 404); await kim.get('/me'); assert.equal((await kim.post('/tasks', { title: '' })).status, 400); assert.equal(await n(), was);
});

test('핵심: 운영 담당은 번호로 찾는다. 줄표가 없거나 작은 글자여도 된다', async () => {
  const { code } = await boom();
  for (const q of [code, code.toLowerCase(), code.slice(2).replace('-', '')]) assert.ok(main((await jung.get(`/ops/errors?q=${q}`)).text).includes(`data-error="${code}"`), q);
  const t = main((await jung.get(`/ops/errors/${code}`)).text); assert.ok(t.includes('/boom/:id') && t.includes('김하늘'));
});

test('거부: 운영 담당이 아니면 404. 겪은 본인도, 시스템 관리자도', async () => {
  const { code } = await boom(); const choi = await login(base, 'choi');
  for (const w of [kim, choi]) { assert.equal((await w.get('/ops/errors')).status, 404); assert.equal((await w.get(`/ops/errors/${code}`)).status, 404); }
});

test('경계: 기록을 못 적어도 화면은 나오고, 못 적었다고 알린다', async () => {
  await lab.sql('ALTER TABLE error_reports RENAME TO error_reports_x');
  try { const r = await boom(); assert.equal(r.status, 500); assert.ok(r.code); assert.match(r.text, /저장하지 못했습니다/); assert.ok(logged.some((l) => l.includes(r.code))); } finally { await lab.sql('ALTER TABLE error_reports_x RENAME TO error_reports'); }
});

test('경계: 기록할 표가 잠겨 있어도 오래 기다리지 않는다', async () => {
  const c = await lab.pool.connect(); try { await c.query('BEGIN'); await c.query('LOCK TABLE error_reports IN ACCESS EXCLUSIVE MODE'); const t = Date.now(); const r = await Promise.race([kim.get('/boom/5'), new Promise((ok) => { setTimeout(() => ok({ status: 0, text: '' }), 12000).unref(); })]); assert.equal(r.status, 500); assert.match(r.text, /저장하지 못했습니다/); assert.ok(Date.now() - t < 10000); } finally { await c.query('ROLLBACK'); c.release(); }
  assert.doesNotMatch((await boom()).text, /저장하지 못했습니다/);
});

test('정상: 끝남으로 바꾸고, 그사이 바뀌었으면 409. 30일이 지나면 지운다', async () => {
  const { code } = await boom(); const rev = async () => String((await row('SELECT rev FROM error_reports WHERE code = $1', [code])).rev); await jung.get(`/ops/errors/${code}`); const r = await rev();
  assert.equal((await jung.post(`/ops/errors/${code}`, { status: 'done', memo: '고침', rev: r })).status, 302); assert.equal((await jung.post(`/ops/errors/${code}`, { status: 'new', memo: '', rev: r })).status, 409);
  await lab.sql(`UPDATE error_reports SET happened_at = now() - interval '31 days' WHERE code = $1`, [code]); await jung.get('/ops/errors'); assert.equal(await row('SELECT 1 AS x FROM error_reports WHERE code = $1', [code]), undefined);
  const { SKIP_TABLES } = await import('../scripts/backup-common.js'); assert.ok(SKIP_TABLES.includes('error_reports'));
});

test('경계: 번호에 헷갈리는 글자가 없다', () => {
  for (const c of Array.from({ length: 500 }, () => E.newCode())) assert.match(c, /^E-[A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4}$/);
});
void Client;
