// 35편 확인: 들어온 돈은 그대로 두고 잇기만 한다. 넘치지 않고, 풀면 되살아나고, 모르는 돈은 남는다.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startLab } from './helper.js';
import { main, hiddenFields } from './approvals-helper.js';
import { refs, day, idOf, order, ship } from './orders-helper.js';

let lab, r, lee, moon, yoon, choi, jung;
before(async () => {
  lab = await startLab(); r = await refs(lab);
  [lee, moon, yoon, choi, jung] = await Promise.all(['lee', 'moon', 'yoon', 'choi', 'jung'].map((u) => lab.as(u)));
});
after(async () => { await lab.stop(); });

const num = (html, name) => Number(html.match(new RegExp(`data-${name}="(-?\\d+)"`))?.[1]);
const balance = async (due) => Number((await lab.sql('SELECT due_balance($1) AS n', [due]))[0].n);
const dueNo = async (note) => (await lab.sql('SELECT id::int AS id FROM dues WHERE note = $1', [note]))[0].id;
const opening = async (partner, total, note, dueIn = 5) => {
  await choi.get('/dues/new');
  assert.equal((await choi.post('/dues', { partner: String(r.partner[partner]), on: await day(lab, -10), total: String(total), due_on: await day(lab, dueIn), note })).status, 302);
  return dueNo(note);
};
const pay = async (who, f = {}) => {
  const hidden = hiddenFields((await who.get('/payments/new')).text);
  return who.post('/payments', { ...hidden, payer_name: '가람문구', partner: String(r.partner['가람문구']), paid_on: await day(lab, -1), amount: '10000', memo: '', ...f });
};
const paid = async (amount, partner = '가람문구') => { const res = await pay(choi, { amount: String(amount), partner: partner ? String(r.partner[partner]) : '' }); assert.equal(res.status, 302); return idOf(res.location); };
const alloc = async (who, id, map) => { await who.get(`/payments/${id}`); return who.post(`/payments/${id}/allocate`, Object.fromEntries(Object.entries(map).map(([k, v]) => [`alloc_${k}`, String(v)]))); };
const left = async (id) => num((await choi.get(`/payments/${id}`)).text, 'left');
const writeoff = async (who, due, f) => { await who.get(`/dues/${due}`); return who.post(`/dues/${due}/writeoff`, { amount: '500', reason_code: 'fee', note: '이체 수수료를 뺐다고 함', ...f }); };
const undo = async (who, id) => { await who.get('/payments'); return who.post(`/settlements/${id}/undo`, {}); };
const lastSettle = async () => (await lab.sql('SELECT max(id)::int AS id FROM due_settlements'))[0].id;

test('핵심: 입금 하나를 셋에 나눠 잇고, 모자란 만 원은 그 줄에 남는다', async () => {
  const [a, b] = [await opening('가람문구', 100000, '묶음 1'), await opening('가람문구', 50000, '묶음 2')];
  const c = await opening('가람문구', 80000, '묶음 3');
  const id = await paid(220000);
  assert.equal((await alloc(choi, id, { [a]: 100000, [b]: 50000, [c]: 70000 })).status, 302);
  assert.deepEqual([await balance(a), await balance(b), await balance(c), await left(id)], [0, 0, 10000, 0]);
  const html = (await lee.get(`/dues/${c}`)).text;
  assert.equal(num(html, 'balance'), 10000);
  assert.ok(!(await lee.get('/dues')).text.includes(`data-due="${a}"`), '다 받은 줄은 목록에서 빠진다');
});

test('핵심: 입금보다 많이, 받을 돈보다 많이 잇지 못하고, 막히면 하나도 저장하지 않는다', async () => {
  const [a, b] = [await opening('가람문구', 30000, '한도 1'), await opening('가람문구', 30000, '한도 2')];
  const id = await paid(50000);
  assert.equal((await alloc(choi, id, { [a]: 30000, [b]: 20001 })).status, 409);
  assert.equal((await alloc(choi, id, { [b]: 10000, [a]: 30001 })).status, 409);
  assert.deepEqual([await balance(a), await balance(b), await left(id)], [30000, 30000, 50000]);
  for (const v of ['-1', '1.5', 'abc']) assert.equal((await alloc(choi, id, { [a]: v })).status, 400, v);
});

test('핵심: 같은 입금을 두 사람이 동시에 이어도 넘치지 않는다', async () => {
  const [a, b] = [await opening('가람문구', 40000, '동시 1'), await opening('가람문구', 40000, '동시 2')];
  const id = await paid(40000);
  await Promise.all([choi.get(`/payments/${id}`), yoon.get(`/payments/${id}`)]);
  const res = await Promise.all([choi.post(`/payments/${id}/allocate`, { [`alloc_${a}`]: '40000' }), yoon.post(`/payments/${id}/allocate`, { [`alloc_${b}`]: '40000' })]);
  assert.deepEqual(res.map((x) => x.status).sort(), [302, 409]);
  assert.equal(await left(id), 0);
  const c = await opening('가람문구', 25000, '동시 3');
  const two = [await paid(25000), await paid(25000)];
  await Promise.all([choi.get(`/payments/${two[0]}`), yoon.get(`/payments/${two[1]}`)]);
  const both = await Promise.all([choi.post(`/payments/${two[0]}/allocate`, { [`alloc_${c}`]: '25000' }), yoon.post(`/payments/${two[1]}/allocate`, { [`alloc_${c}`]: '25000' })]);
  assert.deepEqual(both.map((x) => x.status).sort(), [302, 409]);
  assert.equal(await balance(c), 0);
});

test('핵심: 누구 돈인지 몰라도 저장되고, 거래처를 정한 뒤에 잇는다', async () => {
  const due = await opening('나래디자인', 60000, '모르는 돈');
  const id = await paid(60000, '');
  assert.equal((await alloc(choi, id, { [due]: 60000 })).status, 409, '거래처가 없다');
  await choi.get(`/payments/${id}`);
  assert.equal((await choi.post(`/payments/${id}/partner`, { partner: String(r.partner['가람문구']) })).status, 302);
  assert.equal((await alloc(choi, id, { [due]: 60000 })).status, 409, '다른 거래처');
  assert.equal((await choi.post(`/payments/${id}/partner`, { partner: String(r.partner['나래디자인']) })).status, 302);
  assert.equal((await alloc(choi, id, { [due]: 60000 })).status, 302);
  assert.equal((await choi.post(`/payments/${id}/partner`, { partner: String(r.partner['가람문구']) })).status, 409, '이은 뒤에는 못 바꾼다');
});

test('핵심: 풀면 양쪽이 되살아나고, 두 번 풀지 못한다', async () => {
  const due = await opening('가람문구', 20000, '풀기');
  const id = await paid(20000);
  await alloc(choi, id, { [due]: 20000 });
  const s = await lastSettle();
  const res = await Promise.all([undo(choi, s), undo(yoon, s)]);
  assert.deepEqual(res.map((x) => x.status).sort(), [302, 409]);
  assert.deepEqual([await balance(due), await left(id)], [20000, 20000]);
  assert.equal((await undo(choi, await lastSettle())).status, 409, '푼 기록은 다시 풀지 못한다');
  assert.equal((await alloc(choi, id, { [due]: 5000 })).status, 302);
  await choi.get(`/payments/${id}`);
  assert.equal((await choi.post(`/payments/${id}/cancel`, { reason: '두 번 적음' })).status, 409, '이은 것이 남았다');
  await undo(choi, await lastSettle());
  assert.equal((await choi.post(`/payments/${id}/cancel`, { reason: ' ' })).status, 400);
  assert.equal((await choi.post(`/payments/${id}/cancel`, { reason: '두 번 적음' })).status, 302);
  assert.equal((await alloc(choi, id, { [due]: 1 })).status, 409, '취소한 입금');
  assert.ok(!(await choi.get('/payments?left=1')).text.includes(`data-payment="${id}"`));
});

test('핵심: 다 받은 뒤의 반품은 돌려줄 돈이 되고, 다음 청구에 충당한다', async () => {
  const d = await day(lab, 0);
  const o = idOf((await order(lab, lee, '나래디자인', [['PEN-BK', 10, 2000]], { on: d })).location);
  await ship(lab, moon, o, { 'PEN-BK': 10 }, { on: d });
  const shipment = (await lab.sql('SELECT max(id)::int AS id FROM shipments'))[0].id;
  await yoon.get('/sales'); assert.equal((await yoon.post('/sales', { shipment: String(shipment) })).status, 302);
  const due = (await lab.sql('SELECT d.id::int AS id FROM dues d JOIN sales a ON a.id = d.sale_id WHERE a.shipment_id = $1', [shipment]))[0].id;
  assert.equal(await balance(due), 22000);
  const p = await paid(22000, '나래디자인');
  await alloc(choi, p, { [due]: 22000 });
  const hidden = hiddenFields((await moon.get(`/shipments/${shipment}/return`)).text);
  assert.equal((await moon.post(`/shipments/${shipment}/returns`, { ...hidden, on: d, reason: '색이 다름', qty_1: '10' })).status, 302);
  assert.equal(await balance(due), -22000);
  assert.ok(num((await lee.get('/dues')).text, 'total-credit') >= 22000);
  const next = await opening('나래디자인', 110000, '다음 청구');
  const other = await opening('가람문구', 110000, '남의 청구');
  const credit = async (to, f) => { await choi.get(`/dues/${to}`); return choi.post(`/dues/${to}/credit`, { from: String(due), amount: '22000', note: '전화로 합의함', ...f }); };
  assert.equal((await credit(other, {})).status, 409, '다른 거래처');
  assert.equal((await credit(next, { amount: '22001' })).status, 409);
  assert.equal((await credit(next, { note: ' ' })).status, 400);
  assert.equal((await credit(next, {})).status, 302);
  assert.deepEqual([await balance(due), await balance(next)], [0, 88000]);
  assert.equal(num((await choi.get(`/payments/${p}`)).text, 'left'), 0, '입금은 그대로');
});

test('경계: 차액 500원까지는 담당자, 그보다 크면 마감 담당', async () => {
  const due = await opening('가람문구', 10000, '차액');
  assert.equal((await writeoff(choi, due, { amount: '501' })).status, 403);
  assert.equal((await writeoff(choi, due, { amount: '500' })).status, 302);
  assert.equal((await writeoff(yoon, due, { amount: '501' })).status, 302);
  assert.equal(await balance(due), 8999);
  assert.equal((await writeoff(yoon, due, { amount: '9000' })).status, 409);
  for (const f of [{ note: ' ' }, { reason_code: 'etc' }, { amount: '0' }]) assert.equal((await writeoff(yoon, due, f)).status, 400, JSON.stringify(f));
  assert.equal((await writeoff(lee, due, { amount: '1' })).status, 403);
});

test('경계: 입금의 날짜·금액, 같은 전송은 한 번', async () => {
  for (const f of [{ amount: '0' }, { amount: '-5' }, { amount: '1.5' }, { paid_on: await day(lab, 1) }, { paid_on: '2027-02-30' }, { payer_name: ' ' }, { partner: '999999' }]) assert.equal((await pay(choi, f)).status, 400, JSON.stringify(f));
  const hidden = hiddenFields((await choi.get('/payments/new')).text);
  const f = { ...hidden, payer_name: '두 번', partner: '', paid_on: await day(lab, 0), amount: '777', memo: '' };
  await Promise.all([choi.post('/payments', f), choi.post('/payments', f)]);
  assert.equal((await lab.sql(`SELECT count(*)::int AS n FROM payments_in WHERE amount = 777`))[0].n, 1);
  const old = await pay(choi, { paid_on: await day(lab, -70), amount: '3333' });
  assert.equal(old.status, 302);
  const html = main((await choi.get(`/payments/${idOf(old.location)}`)).text);
  assert.ok(html.includes(await day(lab, -70)) && html.includes(await day(lab, 0)), '들어온 날과 넣은 날');
});

test('정상: 들어온 돈 = 이은 돈 + 남은 돈', async () => {
  const [{ a, s }] = await lab.sql(`SELECT (SELECT sum(amount) FROM payments_in p WHERE NOT EXISTS (SELECT 1 FROM payment_in_cancels c WHERE c.payment_id = p.id))::int AS a,
    (SELECT coalesce(sum(CASE WHEN reverses_id IS NULL THEN amount ELSE -amount END), 0) FROM due_settlements WHERE kind = 'payment')::int AS s`);
  assert.equal(num((await lee.get('/payments')).text, 'total-left'), a - s);
});

test('권한과 DB: 경영지원팀만 적고, 기록은 바뀌지 않는다', async () => {
  assert.equal((await pay(lee)).status, 403);
  assert.equal((await jung.get('/payments')).status, 403);
  assert.equal((await lee.get('/payments')).status, 200);
  for (const q of ['UPDATE payments_in SET amount = 1', 'DELETE FROM due_settlements', 'DELETE FROM payments_in']) await assert.rejects(lab.sql(q), undefined, q);
  const due = await opening('가람문구', 100, 'DB 한도');
  const [{ id: u }] = await lab.sql(`SELECT id FROM users WHERE username = 'choi'`);
  await assert.rejects(lab.sql(`INSERT INTO due_settlements(kind, due_id, amount, reason_code, note, booked_on, created_by) VALUES ('writeoff', $1, 101, 'fee', '직접', current_date, $2)`, [due, u]));
  const rows = await lab.sql(`SELECT detail::text AS d FROM audit_events WHERE action ~ '^(payment|due\\.(writeoff|credit)|settlement)'`);
  assert.ok(rows.length > 5);
  for (const x of rows) assert.doesNotMatch(x.d, /가람문구|합의함|수수료/);
});
