// 59편 확인: 담당은 번호만 주고, 새 비밀번호는 본인이 적는다. 번호는 15분, 한 번.
import test, { before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startLab, login } from './helper.js';
import { main, ids } from './approvals-helper.js';

let lab, id, yoon, choi;
const GOOD = '파란우산 셋을 샀다', SAME = '아이디나 번호가 맞지 않거나 시간이 지났습니다.';
const row = async (sql, p) => (await lab.sql(sql, p))[0];
const keyOf = (t) => t.match(/name="issue_key" value="([^"]+)"/)?.[1] ?? '';
const wrong = (code) => { const b = code.replace('-', ''); const w = `${b[0] === 'A' ? 'B' : 'A'}${b.slice(1)}`; return `${w.slice(0, 5)}-${w.slice(5)}`; };
const give = async (who, n, how = 'face') => { const key = keyOf((await who.get(`/people/${id[n]}`)).text); const r = await who.post(`/people/${id[n]}/password-code`, { checked_how: how, issue_key: key }); return { ...r, code: r.text.match(/<b[^>]*data-code[^>]*>\s*([A-Z2-9-]+)\s*<\/b>/)?.[1] }; };
const use = async (username, code, password = GOOD, password2 = password) => { const c = lab.anon(); await c.get('/password'); return c.post('/password', { username, code, password, password2 }); };
const can = async (u, p) => login(lab.base, u, p).then(() => true, () => false);

before(async () => { lab = await startLab(); id = await ids(lab); [yoon, choi] = await Promise.all(['yoon', 'choi'].map((u) => lab.as(u))); });
after(async () => { await lab.stop(); });
beforeEach(async () => { await lab.sql(`UPDATE password_resets SET void_at = now(), code_hash = NULL WHERE used_at IS NULL AND void_at IS NULL`); });

test('핵심: 번호로 본인이 새 비밀번호를 정하면, 열려 있던 로그인이 모두 끊긴다', async () => {
  const a = await lab.as('lee'), b = await lab.as('lee'); const { status, code } = await give(yoon, 'lee');
  assert.equal(status, 200); assert.match(code, /^[A-HJKMNP-Z2-9]{5}-[A-HJKMNP-Z2-9]{5}$/);
  const r = await use('lee', code); assert.equal(r.status, 302); assert.match(r.location, /^\/login/);
  for (const c of [a, b]) assert.equal((await c.get('/boards')).status, 302);
  assert.equal(await can('lee', GOOD), true); assert.equal(await can('lee', 'pass1234'), false);
});

test('핵심: 한 번 쓴 번호, 지난 번호, 틀린 번호, 없는 아이디는 모두 같은 말이다', async () => {
  const one = await give(yoon, 'kim'); assert.equal((await use('kim', one.code)).status, 302);
  const old = await give(yoon, 'jung'); await lab.sql(`UPDATE password_resets SET issued_at = now() - interval '20 minutes', expires_at = now() - interval '5 minutes' WHERE user_id = $1 AND used_at IS NULL AND void_at IS NULL`, [id.jung]);
  const p = await give(yoon, 'park');
  for (const r of [await use('kim', one.code, GOOD + '1'), await use('jung', old.code), await use('park', wrong(p.code)), await use('nobody', 'AAAAA-AAAAA')]) { assert.equal(r.status, 400); assert.ok(main(r.text).includes(SAME) || r.text.includes(SAME)); assert.ok(!r.text.includes(GOOD)); }
  assert.equal(await can('jung', 'pass1234'), true);
});

test('경계: 다섯 번 틀리면 맞는 번호도 못 쓴다. 새 번호를 주면 앞의 번호는 못 쓴다', async () => {
  const x = await give(yoon, 'park'); for (let i = 0; i < 5; i += 1) await use('park', wrong(x.code));
  assert.equal((await use('park', x.code)).status, 400);
  const a = await give(yoon, 'park'), b = await give(yoon, 'park'); assert.equal((await use('park', a.code)).status, 400); assert.equal((await use('park', b.code.toLowerCase().replace('-', ''))).status, 302);
});

test('경계: 새 비밀번호가 규칙에 안 맞으면 번호는 그대로 남는다', async () => {
  const { code } = await give(yoon, 'seo');
  for (const [p, q] of [['짧다', '짧다'], ['seo-1234567', 'seo-1234567'], [GOOD, `${GOOD}!`], ['a'.repeat(101), 'a'.repeat(101)], ['1234567890', '1234567890']]) assert.equal((await use('seo', code, p, q)).status, 400, p.slice(0, 12));
  assert.equal((await row('SELECT wrong FROM password_resets WHERE user_id = $1 AND void_at IS NULL AND used_at IS NULL', [id.seo])).wrong, 0);
  assert.equal((await use('seo', code)).status, 302);
});

test('경계: 같은 번호를 동시에 두 번 써도 한 번만 된다', async () => {
  const { code } = await give(yoon, 'moon'); const p = [`${GOOD} 하나`, `${GOOD} 둘`];
  const r = await Promise.all(p.map((x) => use('moon', code, x))); assert.deepEqual(r.map((x) => x.status).sort(), [302, 400]);
  assert.equal((await Promise.all(p.map((x) => can('moon', x)))).filter(Boolean).length, 1);
});

test('거부: 자기 번호는 스스로 못 주고, 인사 담당만 준다. 확인 방법을 꼭 고른다', async () => {
  assert.equal((await give(yoon, 'yoon')).status, 403); assert.equal((await give(yoon, 'han', '')).status, 400); assert.equal((await give(yoon, 'han', '메신저')).status, 400);
  await choi.get('/boards'); assert.equal((await choi.post(`/people/${id.han}/password-code`, { checked_how: 'face' })).status, 404);
  assert.ok(await row(`SELECT 1 FROM audit_events WHERE actor_id = $1 AND result = 'denied' AND action = 'password.code'`, [id.choi]));
  assert.doesNotMatch((await choi.get(`/people/${id.han}`)).text, /password-code/);
});

test('핵심: DB 와 기록에 번호가 없고, 새로 고쳐도 다시 보이지 않는다', async () => {
  const { code } = await give(yoon, 'han'); const bare = code.replace('-', '');
  const t = (await yoon.get(`/people/${id.kim}`)).text; assert.ok(!(await yoon.get(`/people/${id.han}`)).text.includes(code));
  const body = { checked_how: 'face', issue_key: keyOf(t) }; assert.equal((await yoon.post(`/people/${id.kim}/password-code`, body)).status, 200); const again = await yoon.post(`/people/${id.kim}/password-code`, body); assert.equal(again.status, 409); assert.doesNotMatch(again.text, /data-code/);
  const all = JSON.stringify([await lab.sql('SELECT * FROM password_resets'), await lab.sql(`SELECT * FROM audit_events WHERE action LIKE 'password%'`)]);
  assert.ok(!all.includes(code) && !all.includes(bare) && !all.includes(GOOD));
  const { SKIP_TABLES } = await import('../scripts/backup-common.js'); assert.ok(SKIP_TABLES.includes('password_resets'));
});

test('거부: 다른 사이트에서 보낸 요청은 막는다', async () => {
  const { code } = await give(yoon, 'jung'); const r = await fetch(`${lab.base}/password`, { method: 'POST', redirect: 'manual', headers: { origin: 'https://other.example', 'sec-fetch-site': 'cross-site', 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ username: 'jung', code, password: GOOD, password2: GOOD }) });
  assert.equal(r.status, 403); assert.equal((await use('jung', code)).status, 302);
});

test('정상: 로그인한 사람은 지금 비밀번호를 적고 바꾼다. 다른 로그인만 끊긴다', async () => {
  const here = await lab.as('han'), there = await lab.as('han'); await here.get('/me/password');
  assert.equal((await here.post('/me/password', { current: '틀림', password: GOOD, password2: GOOD })).status, 400);
  assert.equal((await here.post('/me/password', { current: 'pass1234', password: GOOD, password2: GOOD })).status, 302);
  assert.equal((await here.get('/boards')).status, 200); assert.equal((await there.get('/boards')).status, 302); assert.equal(await can('han', GOOD), true);
});
