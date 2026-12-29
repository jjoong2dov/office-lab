// 28편 확인: 출하 하나에 판매 하나, 빠진 출하는 목록에 남는다. 재고는 판매 때 줄지 않는다.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startLab } from './helper.js';
import { main } from './approvals-helper.js';
import { day, stock, idOf, order, ship } from './orders-helper.js';

let lab;
before(async () => { lab = await startLab(); });
after(async () => { await lab.stop(); });

const unrecorded = (html) => [...html.matchAll(/<tr[^>]*data-unrecorded="(\d+)"/g)].map((m) => Number(m[1])).sort((a, b) => a - b);
const record = async (who, ...ids) => {
  await who.get('/sales');
  const body = new URLSearchParams([['_csrf', who.csrf], ...ids.map((i) => ['shipment', String(i)])]);
  const res = await fetch(`${lab.base}/sales`, { method: 'POST', body, redirect: 'manual', headers: { cookie: who.cookie, 'content-type': 'application/x-www-form-urlencoded' } });
  return { status: res.status, text: await res.text(), location: res.headers.get('location') };
};
const sales = () => lab.sql(`SELECT id::int AS id, shipment_id::int AS s, amount::int AS amount, partner_name, to_char(sold_on, 'YYYY-MM-DD') AS on FROM sales ORDER BY id`);
const shipped = async (qty = 5, price = 700) => {
  const [lee, moon] = [await lab.as('lee'), await lab.as('moon')];
  const id = idOf((await order(lab, lee, '가람문구', [['PEN-BK', qty, price]])).location);
  assert.equal((await ship(lab, moon, id, { 'PEN-BK': qty })).status, 302);
  return { order: id, id: (await lab.sql('SELECT max(id)::int AS id FROM shipments'))[0].id };
};

test('핵심: 빠진 출하가 보이고, 판매로 적으면 목록에서 사라진다', async () => {
  const yoon = await lab.as('yoon');
  const [first] = unrecorded((await yoon.get('/sales')).text);
  assert.ok(first);
  const before0 = [await stock(lab, 'PAPER-A4'), await stock(lab, 'PEN-BK')];
  assert.equal((await record(yoon, first)).status, 302);
  assert.deepEqual(unrecorded((await yoon.get('/sales')).text), []);
  const [s] = await sales();
  assert.deepEqual([s.s, s.amount, s.partner_name, s.on], [first, 60 * 21000 + 50 * 700, '가람문구', await day(lab, -3)]);
  assert.deepEqual([await stock(lab, 'PAPER-A4'), await stock(lab, 'PEN-BK')], before0, '재고는 그대로');
});

test('핵심: 같은 출하를 동시에 적어도 판매는 하나다', async () => {
  const [yoon, choi] = [await lab.as('yoon'), await lab.as('choi')];
  const s = await shipped();
  await Promise.all([yoon.get('/sales'), choi.get('/sales')]);
  const f = { shipment: String(s.id) };
  const res = await Promise.all([yoon.post('/sales', f), choi.post('/sales', f), yoon.post('/sales', f)]);
  assert.deepEqual(res.map((r) => r.status).sort(), [302, 409, 409]);
  assert.equal((await sales()).filter((x) => x.s === s.id).length, 1);
});

test('핵심: 고른 것 중 하나라도 이미 적혀 있으면 하나도 만들지 않는다', async () => {
  const yoon = await lab.as('yoon');
  const [a, b] = [await shipped(), await shipped()];
  assert.equal((await record(yoon, a.id)).status, 302);
  const n = (await sales()).length;
  assert.equal((await record(yoon, b.id, a.id)).status, 409);
  assert.equal((await sales()).length, n);
  const c = await shipped();
  assert.equal((await record(yoon, b.id, c.id)).status, 302);
  assert.equal((await sales()).length, n + 2, '출하마다 한 줄');
});

test('경계: 나눠 보낸 주문은 보낸 만큼만 판매가 된다', async () => {
  const [lee, moon, yoon] = [await lab.as('lee'), await lab.as('moon'), await lab.as('yoon')];
  const id = idOf((await order(lab, lee, '나래디자인', [['PEN-BK', 10, 701]])).location);
  await ship(lab, moon, id, { 'PEN-BK': 3 });
  await ship(lab, moon, id, { 'PEN-BK': 7 });
  const two = (await lab.sql('SELECT id::int AS id FROM shipments WHERE order_id = $1 ORDER BY id', [id])).map((r) => r.id);
  await record(yoon, two[0]);
  assert.match(main((await lee.get(`/orders/${id}`)).text), /판매 기록됨[\s\S]*판매 기록 없음|판매 기록 없음[\s\S]*판매 기록됨/);
  await record(yoon, two[1]);
  assert.deepEqual((await sales()).filter((s) => two.includes(s.s)).map((s) => s.amount), [2103, 4907]);
});

test('정상: 달 합계를 따로 더한 값과 견준다', async () => {
  const lee = await lab.as('lee');
  const month = (await day(lab, 0)).slice(0, 7);
  const want = (await sales()).filter((s) => s.on.startsWith(month)).reduce((a, s) => a + s.amount, 0);
  const html = (await lee.get(`/sales?month=${month}`)).text;
  assert.equal(Number(html.match(/data-month-total="(\d+)"/)[1]), want);
  assert.match(html, /회계 담당자/);
  assert.equal(Number((await lee.get('/sales?month=2020-01')).text.match(/data-month-total="(\d+)"/)[1]), 0);
  for (const m of ['2027-13', 'abc']) assert.equal((await lee.get(`/sales?month=${m}`)).status, 400, m);
});

test('권한: 적는 것은 경영지원팀, 보는 것은 영업팀과 경영지원팀', async () => {
  const [lee, jung] = [await lab.as('lee'), await lab.as('jung')];
  const s = await shipped();
  assert.equal((await record(lee, s.id)).status, 403);
  assert.equal((await jung.get('/sales')).status, 403);
  await jung.get('/');
  assert.equal((await jung.post('/sales', { shipment: String(s.id) })).status, 403);
  const [one] = await sales();
  assert.equal((await lee.get(`/sales/${one.id}`)).status, 200);
  assert.equal((await jung.get(`/sales/${one.id}`)).status, 403);
  const han = await lab.as('han');
  assert.equal((await record(han)).status, 400);
  assert.equal((await record(han, 999999)).status, 404);
  assert.equal((await record(han, s.id)).status, 302);
});

test('DB: 출하마다 하나이고, 판매 기록은 바뀌지 않는다', async () => {
  const [s] = await sales();
  await assert.rejects(lab.sql(`INSERT INTO sales(kind, shipment_id, order_id, partner_id, partner_name, sold_on, amount) SELECT kind, shipment_id, order_id, partner_id, partner_name, sold_on, amount FROM sales WHERE id = $1`, [s.id]));
  for (const q of ['UPDATE sales SET amount = 1', 'DELETE FROM sale_lines', 'UPDATE sale_lines SET qty = 1']) await assert.rejects(lab.sql(q), undefined, q);
  const off = await lab.sql('SELECT s.id FROM sales s JOIN sale_lines l ON l.sale_id = s.id GROUP BY s.id HAVING s.amount <> sum(l.amount) OR s.amount <> sum(l.qty * l.unit_price)');
  assert.equal(off.length, 0);
});
