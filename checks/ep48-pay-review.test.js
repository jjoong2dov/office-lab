// 48편 확인: 달라진 항목이 있는 사람만 나오고, 다 본 다음 다른 사람이 확정하고, 확정본은 바뀌지 않는다.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startLab } from './helper.js';
import { main, ids, hiddenFields } from './approvals-helper.js';

let lab, id, M, payOn, dain, choi, yoon;
const row = async (sql, p) => (await lab.sql(sql, p))[0];
const num = (tag, k) => { const m = tag?.match(new RegExp(`data-${k}="(-?\\d+)"`)); return m ? Number(m[1]) : undefined; };
const at = (p = '') => `/payroll/${M}${p}`;
const post = async (who, path, f = {}) => { await who.get('/'); return who.post(path, f); };
const review = async (who = yoon) => { const text = (await who.get(at('/review'))).text; return { text: main(text), hidden: hiddenFields(text), people: num(text, 'people'), changed: num(text, 'changed'),
  rows: Object.fromEntries([...text.matchAll(/<tr[^>]*data-person="(\d+)"[^>]*data-net-diff[^>]*>[\s\S]*?<\/tr>/g)].map((m) => [m[1], m[0]])) }; };
const decide = async (who, what, f = {}) => { const { hidden } = await review(who); return who.post(at(`/${what}`), { ...hidden, ...f }); };
const seeAll = async () => { for (const u of Object.keys((await review()).rows)) await post(Number(u) === id.yoon ? choi : yoon, at(`/review/${u}/seen`), (await review()).hidden); };
const slip = (u) => row(`SELECT s.* FROM pay_slips s JOIN pay_runs r ON r.id = s.run_id WHERE r.month = ($1 || '-01')::date AND s.user_id = $2 ORDER BY r.version DESC LIMIT 1`, [M, u]);

before(async () => {
  lab = await startLab(); id = await ids(lab);
  M = (await row(`SELECT to_char(date_trunc('month', (now() AT TIME ZONE 'Asia/Seoul')::date) - interval '1 day', 'YYYY-MM') AS m`)).m; payOn = `${M}-25`;
  const s = await import('../scripts/sample-pay.js');
  for (let i = 0; i < 2; i += 1) { await s.fillPay(lab.pool, M); await s.fillPreviousRun(lab.pool, M); }
  dain = (await row(`SELECT id::int AS id FROM users WHERE username = 'dain'`)).id;
  [choi, yoon] = await Promise.all(['choi', 'yoon'].map((u) => lab.as(u)));
});
after(async () => { await lab.stop(); });

test('거부: 계산이 안 끝난 사람이 있으면 올리지 못한다', async () => {
  assert.equal((await post(choi, at('/submit'), { pay_on: payOn })).status, 409);
  assert.equal((await post(choi, at(`/${id.jung}/extra`), { amount: '50000', source: '급여 프로그램' })).status, 302);
  assert.equal((await post(yoon, at('/submit'), { pay_on: payOn })).status, 403); assert.equal((await post(choi, at('/submit'), { pay_on: '2020-01-01' })).status, 400);
  assert.equal((await post(choi, at('/submit'), { pay_on: payOn })).status, 302); assert.equal((await post(choi, at('/submit'), { pay_on: payOn })).status, 409);
});

test('핵심: 실수령액이 같아도 항목이 달라졌으면 나오고, 그대로인 사람은 나오지 않는다', async () => {
  const r = await review(); assert.equal(r.people, 10);
  assert.deepEqual(Object.keys(r.rows).map(Number).sort((a, b) => a - b), [id.kim, id.jung, dain].sort((a, b) => a - b)); assert.equal(r.changed, 3);
  const kim = r.rows[id.kim]; assert.equal(num(kim, 'net-diff'), 0);
  assert.match(kim, /data-line="allowance"[^>]*data-before="150000"[^>]*data-after="200000"/); assert.match(kim, /data-line="extra"[^>]*data-before="50000"[^>]*data-after="0"/);
  assert.match(r.rows[dain], /입사/); assert.match(r.rows[id.jung], /추가 수당/); assert.equal(r.rows[id.lee], undefined);
});

test('핵심: 다 보기 전에는 확정되지 않고, 올린 사람은 확정하지 못한다', async () => {
  const res = await decide(yoon, 'confirm'); assert.equal(res.status, 409); assert.match(res.text, /김하늘/);
  await lab.sql(`INSERT INTO user_roles(user_id, role) VALUES ($1, 'payroll_approver')`, [id.choi]);
  assert.equal((await decide(choi, 'confirm')).status, 403);
  await lab.sql(`DELETE FROM user_roles WHERE user_id = $1 AND role = 'payroll_approver'`, [id.choi]);
});

test('핵심: 돌려보내고 다시 올리면 새 버전이고, 봤음은 처음부터다. 옛 화면으로는 확정되지 않는다', async () => {
  await seeAll(); const old = (await review()).hidden;
  assert.equal((await decide(yoon, 'return', { note: ' ' })).status, 400); assert.equal((await decide(yoon, 'return', { note: '정유나 수당 다시 확인' })).status, 302);
  assert.equal((await post(choi, at(`/${id.jung}/extra`), { amount: '62000', source: '다시 계산' })).status, 302);
  assert.equal((await post(choi, at('/submit'), { pay_on: payOn })).status, 302); assert.equal((await post(choi, at(`/${id.jung}/extra`), { amount: '1', source: 'x' })).status, 409);
  const r = await review(); assert.match(r.rows[id.jung], /data-seen="0"/);
  await yoon.get('/'); assert.equal((await yoon.post(at('/confirm'), old)).status, 409);
  assert.equal((await lab.sql(`SELECT 1 FROM pay_runs WHERE month = ($1 || '-01')::date`, [M])).length, 2);
});

test('정상: 다 보고 확정하면 잠기고, 뒤에 조건이 바뀌어도 확정본은 그대로다', async () => {
  assert.equal((await post(choi, at('/paid'), { paid_on: payOn })).status, 409); await seeAll();
  const other = await lab.as('yoon'); const h = (await review()).hidden; await other.get('/');
  const res = await Promise.all([yoon, other].map((w) => w.post(at('/confirm'), h))); assert.deepEqual(res.map((x) => x.status).sort(), [302, 409]);
  const s = await slip(id.jung); assert.equal(Number(s.gross), 2662000); assert.equal(s.department_name, '개발팀');
  await lab.sql(`UPDATE users SET title = '대리' WHERE id = $1`, [id.jung]);
  const page = main((await choi.get(at(`/${id.jung}`))).text); assert.match(page, /62,000/); assert.deepEqual(await slip(id.jung), s);
  await assert.rejects(lab.sql('UPDATE pay_slips SET net = 0')); await assert.rejects(lab.sql('DELETE FROM pay_slip_lines'));
  assert.equal((await decide(yoon, 'return', { note: '다시' })).status, 409);
});

test('핵심: 정정은 확정본 옆에 붙고, 처리할 때까지 보이고, 다음 달에 저절로 들어가지 않는다', async () => {
  const s = await slip(id.lee);
  assert.equal((await post(choi, at(`/${id.lee}/corrections`), { label: '빠진 수당', amount: '30000', reason: '서류 확인' })).status, 302);
  assert.deepEqual(await slip(id.lee), s); assert.match(main((await choi.get('/payroll')).text), /처리 전/);
  const n = (await row('SELECT max(id)::int AS id FROM pay_corrections')).id;
  assert.equal((await post(choi, `/payroll/corrections/${n}/settle`, { settled_on: payOn, settled_how: '' })).status, 400);
  assert.equal((await post(choi, `/payroll/corrections/${n}/settle`, { settled_on: payOn, settled_how: '따로 보냄' })).status, 302);
  assert.equal((await post(choi, `/payroll/corrections/${n}/settle`, { settled_on: payOn, settled_how: '또' })).status, 409);
  assert.doesNotMatch(main((await choi.get('/payroll')).text), /처리 전/); await assert.rejects(lab.sql('UPDATE pay_corrections SET amount = 1'));
});

test('경계: 지급 확인은 확정과 따로 적고 한 번만 적는다. 기록에 금액이 없다', async () => {
  const get = () => row(`SELECT to_char(paid_on, 'YYYY-MM-DD') AS d FROM pay_runs WHERE status = 'confirmed' AND month = ($1 || '-01')::date`, [M]);
  assert.equal((await get()).d, null); assert.equal((await post(choi, at('/paid'), { paid_on: payOn })).status, 302); assert.equal((await get()).d, payOn);
  assert.equal((await post(choi, at('/paid'), { paid_on: payOn })).status, 409);
  const all = JSON.stringify(await lab.sql(`SELECT action, detail FROM audit_events WHERE action LIKE 'payroll.%'`));
  for (const a of ['submit', 'return', 'confirm', 'paid', 'correct', 'settle']) assert.ok(all.includes(`payroll.${a}`), a); assert.doesNotMatch(all, /62000|30000|서류 확인/);
  assert.equal((await (await lab.as('lee')).get(at('/review'))).status, 403);
});
