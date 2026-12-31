// 68편 확인: 보낸 견적의 값이 그대로 주문이 되고, 지난 차수와 지난 날짜는 옮길 수 없고, 주문은 하나뿐이다.
import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { startLab } from './helper.js';
import { main, hiddenFields } from './approvals-helper.js';
import { refs, day, idOf, stock } from './orders-helper.js';

let lab, R, lee, kim, yoon, jung, Q;
const row = async (sql, p) => (await lab.sql(sql, p))[0];
const V = (q, ver) => row('SELECT *, supply::int AS supply FROM quote_versions WHERE quote_id = $1 AND ver = $2', [q, ver]);
const act = async (who, q, what, ver, f = {}) => { await who.get(`/quotes/${q}`); return who.post(`/quotes/${q}/${what}`, { ver: String(ver), rev: String((await V(q, ver)).rev), ...f }); };
const send = async (q, ver) => { const r = await act(lee, q, 'send', ver, { sent_on: await day(lab, 0) }); assert.equal(r.status, 302, '보낸 것으로 기록'); };
const make = async (f = {}) => { const h = hiddenFields((await lee.get('/quotes/new')).text); const r = await lee.post('/quotes', { ...h, partner: String(R.partner['가람문구']), valid_until: await day(lab, 5), discount: '7', words: '', item_1: String(R.item['PAPER-A4']), qty_1: '3', price_1: '21005', item_2: String(R.item['PEN-BK']), qty_2: '10', price_2: '705', ...f }); assert.equal(r.status, 302); return idOf(r.location); };
const order = async (who, q, ver, f = {}) => { await who.get(`/quotes/${q}`); return who.post(`/quotes/${q}/order`, { ver: String(ver), agreed_on: await day(lab, 0), agreed_how: 'phone', agreed_note: '', ...f }); };
const orders = async (q) => Number((await row('SELECT count(*) AS n FROM sales_orders o JOIN quote_versions v ON v.id = o.quote_version_id WHERE v.quote_id = $1', [q])).n);

beforeEach(async () => { lab = await startLab(); R = await refs(lab); Q = await import('../src/quotes.js'); [lee, kim, yoon, jung] = await Promise.all(['lee', 'kim', 'yoon', 'jung'].map((u) => lab.as(u))); });
afterEach(async () => { await lab?.stop(); });

test('핵심: 견적의 품목·수량·할인한 단가가 그대로 주문이 된다. 재고와 판매는 그대로다', async () => {
  const q = await make(); await send(q, 1); const s = await stock(lab, 'PAPER-A4'), n = Number((await row('SELECT count(*) AS n FROM sales')).n);
  const r = await order(lee, q, 1); assert.equal(r.status, 302); const o = idOf(r.location); const l = await lab.sql('SELECT item_id::int, qty, unit_price::int FROM sales_order_lines WHERE order_id = $1 ORDER BY line_no', [o]);
  assert.deepEqual(l, [{ item_id: R.item['PAPER-A4'], qty: 3, unit_price: 19534 }, { item_id: R.item['PEN-BK'], qty: 10, unit_price: 655 }]); assert.equal(l.reduce((a, x) => a + x.qty * x.unit_price, 0), (await V(q, 1)).supply);
  assert.equal(await stock(lab, 'PAPER-A4'), s); assert.equal(Number((await row('SELECT count(*) AS n FROM sales')).n), n);
  assert.match(main((await lee.get(`/orders/${o}`)).text), /QT-\d{4}-\d{4}/); assert.match(main((await lee.get(`/quotes/${q}`)).text), new RegExp(`data-order="${o}"`));
});

test('핵심: 가격표가 바뀌어도 견적의 값을 쓴다', async () => {
  const q = await make(); await send(q, 1); await lab.sql(`INSERT INTO item_prices(item_id, starts_on, price) VALUES ($1, $2, 25000)`, [R.item['PAPER-A4'], await day(lab, 0)]);
  const o = idOf((await order(lee, q, 1)).location); assert.equal(Number((await row('SELECT unit_price FROM sales_order_lines WHERE order_id = $1 AND line_no = 1', [o])).unit_price), 19534);
});

test('핵심: 2차를 보냈으면 1차로는 주문을 만들 수 없다', async () => {
  const q = await make(); await send(q, 1); await act(lee, q, 'revise', 1); assert.equal((await order(lee, q, 2)).status, 409, '아직 안 보낸 2차'); await send(q, 2);
  assert.equal((await order(lee, q, 1)).status, 409); assert.match(main((await lee.get(`/quotes/${q}?ver=1`)).text), /data-no-order="replaced"/); assert.equal((await order(lee, q, 2)).status, 302);
});

test('핵심: 두 사람이 동시에 눌러도 주문은 하나이고, 둘 다 그 주문으로 간다', async () => {
  const q = await make(); await send(q, 1); const r = await Promise.all([order(lee, q, 1), order(kim, q, 1)]); assert.ok(r.every((x) => x.status === 302)); assert.equal(r[0].location, r[1].location); assert.equal(await orders(q), 1);
});

test('경계: 유효 날짜 당일까지 된다', async () => {
  const v = { status: 'sent', valid_until: '2027-01-08' }; const at = (today) => Q.canOrder(v, { today, agreedOn: '2027-01-08' });
  assert.equal(at('2027-01-08').ok, true); assert.deepEqual(at('2027-01-09'), { ok: false, reason: 'expired' }); assert.equal(Q.canOrder({ ...v, status: 'replaced' }, { today: '2027-01-08', agreedOn: '2027-01-08' }).reason, 'replaced');
  const q = await make({ valid_until: await day(lab, 0) }); await send(q, 1); assert.equal((await order(lee, q, 1)).status, 302);
});

test('경계: 주문이 살아 있으면 고쳐서 다시 할 수 없고, 취소하면 다시 옮길 수 있다', async () => {
  const q = await make(); await send(q, 1); const o = idOf((await order(lee, q, 1)).location); assert.equal((await act(lee, q, 'revise', 1)).status, 409);
  const h = hiddenFields((await lee.get(`/orders/${o}`)).text); assert.equal((await lee.post(`/orders/${o}/cancel`, { ...h, reason: '거래처가 취소함' })).status, 302);
  const r = await order(lee, q, 1); assert.equal(r.status, 302); assert.notEqual(idOf(r.location), o);
  await assert.rejects(lab.sql('UPDATE sales_orders SET agreed_on = agreed_on - 1 WHERE id = $1', [o]));
});

test('경계: 2차를 적는 중에 1차가 주문이 되면 2차는 보낼 수 없다', async () => {
  const q = await make(); await send(q, 1); await act(lee, q, 'revise', 1); assert.equal((await order(lee, q, 1)).status, 302); assert.equal((await act(lee, q, 'send', 2, { sent_on: await day(lab, 0) })).status, 409);
});

test('거부: 경영지원팀은 403, 못 보는 사람은 404, 날짜와 방법이 틀리면 400', async () => {
  const q = await make(); await send(q, 1); assert.equal((await order(yoon, q, 1)).status, 403); assert.equal((await order(jung, q, 1)).status, 404);
  for (const f of [{ agreed_on: await day(lab, 1) }, { agreed_on: await day(lab, -1) }, { agreed_how: 'fax' }, { agreed_note: '가'.repeat(201) }]) assert.equal((await order(lee, q, 1, f)).status, 400, JSON.stringify(f)); assert.equal(await orders(q), 0);
  await lab.sql(`UPDATE items SET stopped_at = now() WHERE code = 'PEN-BK'`); assert.equal((await order(lee, q, 1)).status, 409); assert.equal(await orders(q), 0);
});
