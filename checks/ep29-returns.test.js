// 29편 확인: 취소와 반품은 반대 기록으로 남고, 돌아온 물건은 살펴보기 전에는 재고가 아니다.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startLab } from './helper.js';
import { main, hiddenFields } from './approvals-helper.js';
import { day, stock, idOf, order, ship, orderRow, lineOf } from './orders-helper.js';
import { canCancelShipment, canReturn } from '../src/return-rules.js';

let lab, lee, moon, yoon;
before(async () => { lab = await startLab(); [lee, moon, yoon] = [await lab.as('lee'), await lab.as('moon'), await lab.as('yoon')]; });
after(async () => { await lab.stop(); });

const lastShip = async () => (await lab.sql('SELECT max(id)::int AS id FROM shipments'))[0].id;
// 검정 볼펜만 있는 주문을 넣고 보낸다.
const sent = async (qty, { ordered = qty, price = 700, on = 0 } = {}) => {
  const o = await order(lab, lee, '가람문구', [['PEN-BK', ordered, price]], { on: await day(lab, on) });
  const id = idOf(o.location);
  assert.equal((await ship(lab, moon, id, { 'PEN-BK': qty }, { on: await day(lab, on) })).status, 302);
  return { order: id, id: await lastShip() };
};
const cancel = async (who, s, reason = '잘못 눌렀음') => { await who.get(`/orders/${s.order}`); return who.post(`/shipments/${s.id}/cancel`, { reason }); };
const giveBack = async (who, s, qty, extra = {}) => {
  const hidden = hiddenFields((await who.get(`/shipments/${s.id}/return`)).text);
  return who.post(`/shipments/${s.id}/returns`, { ...hidden, on: await day(lab, 0), reason: '색이 다르다고 함', qty_1: String(qty), ...extra });
};
const waiting = async () => lab.sql('SELECT l.id::int AS id, l.qty, r.shipment_id::int AS s FROM return_lines l JOIN returns r ON r.id = l.return_id LEFT JOIN return_checks c ON c.return_line_id = l.id WHERE c.return_line_id IS NULL ORDER BY l.id');
const check = async (who, no, restock, discard, note = '포장이 뜯김') => { await who.get('/returns'); return who.post(`/returns/lines/${no}/check`, { restock: String(restock), discard: String(discard), note }); };
const record = async (s) => { await yoon.get('/sales'); return yoon.post('/sales', { shipment: String(s.id) }); };
const salesOf = (s) => lab.sql(`SELECT kind, amount::int AS amount, to_char(sold_on, 'YYYY-MM-DD') AS on FROM sales WHERE shipment_id = $1 ORDER BY id`, [s.id]);

test('경계: 3일째·14일째까지는 되고, 다음 날부터 안 된다', () => {
  assert.equal(canCancelShipment({ shippedOn: '2027-02-26', today: '2027-03-01' }), true);
  assert.equal(canCancelShipment({ shippedOn: '2027-02-26', today: '2027-03-02' }), false);
  assert.equal(canReturn({ shippedOn: '2027-02-26', today: '2027-03-12' }), true);
  assert.equal(canReturn({ shippedOn: '2027-02-26', today: '2027-03-13' }), false);
  assert.equal(canReturn({ shippedOn: '2028-02-20', today: '2028-03-05' }), true, '윤년');
});

test('핵심: 출하를 취소하면 재고와 남은 수량이 돌아오고, 출하 기록은 남는다', async () => {
  const start = await stock(lab, 'PEN-BK');
  const s = await sent(10);
  assert.equal((await orderRow(lab, s.order)).status, 'done');
  assert.equal((await cancel(moon, s)).status, 302);
  assert.equal(await stock(lab, 'PEN-BK'), start);
  assert.equal((await orderRow(lab, s.order)).status, 'open');
  const html = (await lee.get(`/orders/${s.order}`)).text;
  assert.equal(lineOf(html, 'PEN-BK').remaining, 10);
  assert.match(main(html), /취소됨/);
  assert.equal((await cancel(moon, s)).status, 409, '두 번은 안 된다');
  assert.equal((await ship(lab, moon, s.order, { 'PEN-BK': 10 })).status, 302, '다시 보낼 수 있다');
});

test('핵심: 돌아온 물건은 살펴보기 전에는 재고가 아니다', async () => {
  const s = await sent(10);
  const start = await stock(lab, 'PEN-BK');
  assert.equal((await giveBack(moon, s, 5)).status, 302);
  assert.equal(await stock(lab, 'PEN-BK'), start);
  assert.match((await lee.get('/stock')).text.match(/<tr[^>]*data-item="PEN-BK"[\s\S]*?<\/tr>/)[0], /data-waiting="5"/);
  const w = (await waiting()).find((x) => x.s === s.id);
  assert.equal((await check(moon, w.id, 3, 1)).status, 400, '합이 5 가 아니다');
  assert.equal((await check(moon, w.id, 3, 2, ' ')).status, 400, '버리는 이유');
  const res = await Promise.all([check(moon, w.id, 3, 2), check(moon, w.id, 5, 0)]);
  assert.deepEqual(res.map((r) => r.status).sort(), [302, 409]);
  const [c] = await lab.sql('SELECT restock_qty::int AS n FROM return_checks WHERE return_line_id = $1', [w.id]);
  assert.equal(await stock(lab, 'PEN-BK'), start + c.n);
  assert.equal(lineOf((await lee.get(`/orders/${s.order}`)).text, 'PEN-BK').remaining, 0, '반품은 남은 수량을 늘리지 않는다');
});

test('핵심: 나눠서, 동시에 반품해도 보낸 수량을 넘지 않는다', async () => {
  const s = await sent(10);
  assert.equal((await giveBack(moon, s, 4)).status, 302);
  assert.equal((await giveBack(moon, s, 7)).status, 409);
  const res = await Promise.all([giveBack(moon, s, 4), giveBack(moon, s, 4), giveBack(moon, s, 4)]);
  assert.deepEqual(res.map((r) => r.status).sort(), [302, 409, 409]);
  assert.equal((await cancel(moon, s)).status, 409, '반품이 있는 출하는 취소하지 않는다');
});

test('핵심: 취소와 반품이 동시에 와도 하나만 된다', async () => {
  const s = await sent(6);
  await Promise.all([moon.get(`/orders/${s.order}`), moon.get(`/shipments/${s.id}/return`)]);
  const res = await Promise.all([cancel(moon, s), giveBack(moon, s, 6)]);
  assert.deepEqual(res.map((r) => r.status).sort(), [302, 409]);
});

test('핵심: 판매 기록이 있으면 오늘 날짜로 반대 기록이 생기고, 원래 판매는 그대로다', async () => {
  const today = await day(lab, 0);
  const a = await sent(10, { price: 710 });
  await record(a);
  await giveBack(moon, a, 4);
  assert.deepEqual((await salesOf(a)).map((x) => [x.kind, x.amount, x.on]), [['sale', 7100, today], ['return', -2840, today]]);
  const b = await sent(3, { price: 710, on: -2 });
  await record(b);
  await cancel(moon, b);
  assert.deepEqual((await salesOf(b)).map((x) => [x.kind, x.amount, x.on]), [['sale', 2130, await day(lab, -2)], ['cancel', -2130, today]]);
});

test('경계: 판매로 적기 전에 취소하거나 반품한 출하', async () => {
  const a = await sent(2);
  await cancel(moon, a);
  assert.doesNotMatch((await yoon.get('/sales')).text, new RegExp(`data-unrecorded="${a.id}"`));
  assert.equal((await record(a)).status, 409);
  const b = await sent(5, { price: 1000 });
  await giveBack(moon, b, 2);
  assert.deepEqual(await salesOf(b), []);
  assert.equal((await record(b)).status, 302);
  assert.deepEqual((await salesOf(b)).map((x) => [x.kind, x.amount]), [['sale', 5000], ['return', -2000]]);
});

test('경계: 기한이 지났거나 값이 틀리면 막는다', async () => {
  const old = await sent(3, { on: -4 });
  assert.equal((await cancel(moon, old)).status, 409, '4일 전에 보냈다');
  assert.equal((await giveBack(moon, old, 1)).status, 302);
  const far = await sent(3, { on: -15 });
  assert.equal((await giveBack(moon, far, 1)).status, 409, '15일 전에 보냈다');
  assert.equal((await giveBack(moon, far, 1, { on: await day(lab, -1) })).status, 302, '어제 받았으면 14일째다');
  const s = await sent(3);
  for (const q of ['', '0', '-1', '1.5']) assert.equal((await giveBack(moon, s, q)).status, 400, `수량 ${q}`);
  assert.equal((await giveBack(moon, s, 1, { reason: ' ' })).status, 400);
  assert.equal((await giveBack(moon, s, 1, { on: await day(lab, 1) })).status, 400);
  assert.equal((await giveBack(moon, s, 1, { on: await day(lab, -1) })).status, 400, '보낸 날보다 이르다');
  assert.equal((await cancel(moon, s, ' ')).status, 400);
});

test('권한: 재고 담당만 취소하고 받고 살펴본다', async () => {
  const s = await sent(3);
  for (const who of [lee, yoon]) {
    assert.equal((await cancel(who, s)).status, 403);
    assert.equal((await who.post(`/shipments/${s.id}/returns`, { on: await day(lab, 0), reason: '몰래', qty_1: '1' })).status, 403);
  }
  await giveBack(moon, s, 1);
  const w = (await waiting()).at(-1);
  assert.equal((await check(lee, w.id, 1, 0)).status, 403);
  assert.equal((await lee.get('/returns')).status, 200);
});

test('DB: 모든 품목에서 나간 것과 돌아온 것이 맞는다', async () => {
  const off = await lab.sql(`
    WITH net AS (SELECT sl.order_line_id, sum(sl.qty) AS sent FROM shipment_lines sl WHERE NOT EXISTS (SELECT 1 FROM shipment_cancels c WHERE c.shipment_id = sl.shipment_id) GROUP BY 1),
         back AS (SELECT order_line_id, sum(qty) AS qty FROM return_lines GROUP BY 1)
    SELECT 1 FROM back LEFT JOIN net USING (order_line_id) WHERE back.qty > coalesce(net.sent, 0)`);
  assert.equal(off.length, 0);
  const neg = await lab.sql('SELECT 1 FROM stock_entries GROUP BY item_id, warehouse_id HAVING sum(qty) < 0');
  assert.equal(neg.length, 0);
  for (const q of ['UPDATE return_checks SET restock_qty = 0', 'DELETE FROM shipment_cancels', 'UPDATE returns SET reason = reason']) await assert.rejects(lab.sql(q), undefined, q);
});
