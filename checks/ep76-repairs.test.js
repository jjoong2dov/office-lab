// 76편 확인: 접수번호 하나로 지금 어디 있는지 알고, 기준을 넘는 금액은 고객이 하자고 한 것을 적기 전에는 고치지 않는다.
import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { startLab } from './helper.js';
import { main, ids, hiddenFields } from './approvals-helper.js';
import { day, idOf } from './orders-helper.js';

let lab, id, lee, kim, moon, P;
const row = async (sql, p) => (await lab.sql(sql, p))[0];
const q = (n) => row('SELECT *, estimate::int AS est, agreed_amount::int AS agreed FROM repairs WHERE id = $1', [n]);
const make = async (f = {}, who = lee) => { const h = hiddenFields((await who.get('/repairs/new')).text); const r = await who.post('/repairs', { ...h, customer: '단골손님', phone_last4: '4821', item: '탁상 라벨기', symptom: '전원이 안 들어옴', received_on: await day(lab, 0), owner_id: String(id.lee), ...f }); return r.status === 302 ? idOf(r.location) : r.status; };
const act = async (who, n, what, f = {}) => { await who.get('/repairs'); return who.post(`/repairs/${n}/${what}`, { rev: String((await q(n)).rev), ...f }); };
const ok = async (...a) => { const r = await act(...a); assert.equal(r.status, 302, `${a[2]}: ${main(r.text).slice(0, 300)}`); };
const agree = async () => ({ agreed_on: await day(lab, 0), agreed_how: 'phone' });
const line = async (n) => main((await lee.get('/repairs')).text).match(new RegExp(`<tr[^>]*data-repair="${n}"[^>]*>`))?.[0] ?? '';
const kinds = async (n) => (await lab.sql('SELECT kind FROM repair_events WHERE repair_id = $1 ORDER BY id', [n])).map((r) => r.kind);
const quoted = async (amount) => { const n = await make(); await ok(lee, n, 'send', { shop: '가상수리' }); await ok(lee, n, 'estimate', { amount: String(amount) }); return n; };

beforeEach(async () => { lab = await startLab(); id = await ids(lab); P = await import('../src/repairs.js'); [lee, kim, moon] = await Promise.all(['lee', 'kim', 'moon'].map((u) => lab.as(u))); });
afterEach(async () => { await lab?.stop(); });

test('핵심: 접수번호로 찾으면 지금 어디에 있는지 나온다', async () => {
  const n = await make(), no = (await q(n)).repair_no; assert.match(no, /^R-\d{4}-\d{4}$/); await ok(lee, n, 'send', { shop: '가상수리' });
  for (const s of [no, no.slice(-4), '4821']) { const r = await kim.get(`/repairs?q=${s}`); assert.equal(r.status, 302, s); assert.equal(idOf(r.location), n); }
  const t = main((await kim.get(`/repairs/${n}`)).text); assert.match(t, /data-where="quoting"/); assert.match(t, /가상수리/); assert.equal((await kim.get('/repairs?q=0000')).status, 200);
});

test('핵심: 기준을 넘으면 묻기 전에는 고칠 수 없다', async () => {
  assert.equal(P.mustAsk({ estimate: 100000, agreed_amount: null }), false); assert.equal(P.mustAsk({ estimate: 100001, agreed_amount: null }), true); assert.equal(P.mustAsk({ estimate: 150000, agreed_amount: 150000 }), false); assert.equal(P.mustAsk({ estimate: 160000, agreed_amount: 150000 }), true); assert.equal(P.mustAsk({ estimate: null, agreed_amount: null }), false);
  const a = await quoted(100000); assert.match(await line(a), /data-ask="0"/); await ok(lee, a, 'fix'); assert.equal((await q(a)).status, 'fixing');
  const b = await quoted(150000); assert.match(await line(b), /data-ask="1"/); assert.equal((await act(lee, b, 'fix')).status, 409); assert.match((await lee.get('/')).text, new RegExp(`data-todo="repair-${b}"`)); await ok(lee, b, 'agree', await agree()); assert.equal((await q(b)).agreed, 150000); assert.match(await line(b), /data-ask="0"/); await ok(lee, b, 'fix');
});

test('핵심: 고치는 중에 금액이 오르면 다시 묻고, 앞의 답이 남는다', async () => {
  const n = await quoted(150000); await ok(lee, n, 'agree', await agree()); await ok(lee, n, 'fix'); await ok(lee, n, 'estimate', { amount: '140000' }); assert.equal((await q(n)).status, 'fixing', '내려가면 그대로'); await ok(lee, n, 'estimate', { amount: '145000' }); assert.equal((await q(n)).status, 'fixing', '하자고 한 150,000원 안이다');
  await ok(lee, n, 'estimate', { amount: '180000' }); assert.equal((await q(n)).status, 'quoting'); assert.equal((await act(lee, n, 'fix')).status, 409); await ok(lee, n, 'agree', await agree()); await ok(lee, n, 'fix'); assert.deepEqual((await kinds(n)).filter((k) => k === 'agree').length, 2);
  const s = await quoted(60000); await ok(lee, s, 'fix'); await ok(lee, s, 'estimate', { amount: '90000' }); assert.equal((await q(s)).status, 'fixing', '기준 아래는 올라도 그대로');
});

test('핵심: 돌아온 다음 확인하고 돌려준다. 안 고친 것도 돌려준다', async () => {
  const n = await quoted(50000); await ok(lee, n, 'fix'); assert.equal((await act(lee, n, 'return', { checked: '1' })).status, 409); await ok(lee, n, 'back'); assert.equal((await q(n)).status, 'ready'); assert.match((await lee.get('/')).text, new RegExp(`data-todo="repair-${n}"`)); assert.equal((await act(lee, n, 'return')).status, 400); await ok(lee, n, 'return', { checked: '1' }); assert.equal((await q(n)).status, 'returned'); assert.equal(await line(n), '');
  const m = await quoted(200000); await ok(lee, m, 'refuse'); assert.match(await line(m), /data-ask="0"/, '안 고치기로 했으면 물어볼 것이 아니다'); assert.equal((await act(lee, m, 'fix')).status, 409); await ok(lee, m, 'back'); const x = await q(m); assert.equal(x.status, 'ready'); assert.equal(x.unrepaired, true); const h = await make(); await ok(lee, h, 'return', { checked: '1' });
});

test('경계: 하자고 한 날은 금액을 적은 날부터 오늘까지이고, 금액이 없으면 적을 수 없다', async () => {
  const n = await make(); assert.equal((await act(lee, n, 'estimate', { amount: '1000' })).status, 409, '아직 안 보냈다'); await ok(lee, n, 'send', { shop: '가상수리' }); assert.equal((await act(lee, n, 'agree', await agree())).status, 409); assert.equal((await act(lee, n, 'estimate', { amount: '0' })).status, 400); await ok(lee, n, 'estimate', { amount: '150000' });
  assert.equal((await act(lee, n, 'agree', { agreed_on: await day(lab, -1), agreed_how: 'phone' })).status, 400); assert.equal((await act(lee, n, 'agree', { agreed_on: await day(lab, 1), agreed_how: 'phone' })).status, 400); assert.equal((await act(lee, n, 'agree', { agreed_on: await day(lab, 0), agreed_how: 'app' })).status, 400);
});

test('거부: 다른 부서는 없는 주소이고, 전화번호 전체는 받지 않는다', async () => {
  const n = await make(); assert.equal((await moon.get('/repairs')).status, 404); assert.equal((await moon.get(`/repairs/${n}`)).status, 404); assert.equal((await act(moon, n, 'send', { shop: 'x' })).status, 404); assert.equal(await make({ phone_last4: '01012344821' }), 400); assert.equal(await make({ phone_last4: '12a4' }), 400); assert.equal(await make({ owner_id: String(id.moon) }), 400); assert.equal(await make({ received_on: await day(lab, 1) }), 400);
  assert.equal((await act(kim, n, 'send', { shop: '가상수리' })).status, 302, '팀이 함께 적는다');
});

test('경계: 돌려준 지 90일이 지나면 이름과 뒤 네 자리만 지운다', async () => {
  const n = await make(), m = await make({ customer: '남을사람', phone_last4: '7777' }); for (const x of [n, m]) await ok(lee, x, 'return', { checked: '1' }); const at = (d) => `now() - interval '${d} days'`; await lab.sql(`UPDATE repairs SET returned_at = ${at(91)} WHERE id = $1`, [n]); await lab.sql(`UPDATE repairs SET returned_at = ${at(89)} WHERE id = $1`, [m]); await lee.get('/repairs');
  const a = await q(n), b = await q(m); assert.equal(a.customer, null); assert.equal(a.phone_last4, null); assert.equal(a.item, '탁상 라벨기'); assert.equal(b.customer, '남을사람'); assert.equal((await lee.get(`/repairs?q=${a.repair_no}`)).status, 302);
});

test('경계: 두 번 눌러도 한 건, 옛 화면이면 409, 이력은 고칠 수 없고 감사 기록에 글이 없다', async () => {
  const h = hiddenFields((await lee.get('/repairs/new')).text), f = { ...h, customer: '이름글자', phone_last4: '1357', item: '물건글자', symptom: '안 됨', received_on: await day(lab, 0), owner_id: String(id.lee) }; const r = await Promise.all([1, 2].map(() => lee.post('/repairs', f))); assert.ok(r.every((x) => x.status === 302)); assert.equal(r[0].location, r[1].location); const n = idOf(r[0].location);
  assert.equal((await act(lee, n, 'send', { shop: '가상수리', rev: '99' })).status, 409); await assert.rejects(lab.sql('DELETE FROM repair_events')); await assert.rejects(lab.sql(`UPDATE repair_events SET note = 'x'`)); assert.equal(Number((await row(`SELECT count(*) AS n FROM audit_events WHERE detail::text ~ '이름글자|물건글자|1357'`)).n), 0); assert.equal(Number((await row(`SELECT count(*) AS n FROM repair_events WHERE note LIKE '%이름글자%'`)).n), 0);
});
