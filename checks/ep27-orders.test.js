// 27편 확인: 재고는 출하를 확정할 때만 줄고, 나눠 보내도 주문보다 많이 나가지 않는다.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startLab } from './helper.js';
import { main } from './approvals-helper.js';
import { HQ, AY, refs, day, stock, idOf, order, ship, shipFields, orderRow, lineOf } from './orders-helper.js';

let lab;
before(async () => { lab = await startLab(); });
after(async () => { await lab.stop(); });
const count = async (t) => Number((await lab.sql(`SELECT count(*) AS n FROM ${t}`))[0].n);
const act = async (who, id, what, reason) => { await who.get(`/orders/${id}`); return who.post(`/orders/${id}/${what}`, { reason }); };

test('핵심: 100개 주문에 60개를 먼저 보내고, 남은 40개를 이어서 보낸다', async () => {
  const [lee, moon] = [await lab.as('lee'), await lab.as('moon')];
  const start = await stock(lab, 'PEN-BK');
  const o = await order(lab, lee, '가람문구', [['PEN-BK', 100, 700]]);
  assert.equal(o.status, 302);
  const id = idOf(o.location);
  assert.equal(await stock(lab, 'PEN-BK'), start, '주문만으로는 줄지 않는다');
  assert.equal((await ship(lab, moon, id, { 'PEN-BK': 60 })).status, 302);
  const html = (await lee.get(`/orders/${id}`)).text;
  assert.deepEqual([lineOf(html, 'PEN-BK').ordered, lineOf(html, 'PEN-BK').shipped, lineOf(html, 'PEN-BK').remaining], [100, 60, 40]);
  assert.equal(await stock(lab, 'PEN-BK'), start - 60);
  assert.equal((await orderRow(lab, id)).status, 'open');
  assert.equal((await ship(lab, moon, id, { 'PEN-BK': 41 })).status, 409, '남은 것보다 많이');
  assert.equal((await ship(lab, moon, id, { 'PEN-BK': 40 })).status, 302);
  assert.equal((await orderRow(lab, id)).status, 'done');
  assert.equal((await ship(lab, moon, id, { 'PEN-BK': 1 })).status, 409, '끝난 주문');
});

test('핵심: 한 품목이라도 모자라면 그 출하는 하나도 나가지 않는다', async () => {
  const [lee, moon] = [await lab.as('lee'), await lab.as('moon')];
  const id = idOf((await order(lab, lee, '나래디자인', [['FILE-CL', 10, 900], ['TONER-01', 50, 60000]])).location);
  const [files, toner, ships] = [await stock(lab, 'FILE-CL'), await stock(lab, 'TONER-01'), await count('shipments')];
  const r = await ship(lab, moon, id, { 'FILE-CL': 10, 'TONER-01': 50 });
  assert.equal(r.status, 409);
  assert.match(main(r.text), /토너/);
  assert.deepEqual([await stock(lab, 'FILE-CL'), await stock(lab, 'TONER-01'), await count('shipments')], [files, toner, ships]);
});

test('핵심: 같은 주문을 동시에 보내도 남은 수량을 넘지 않고, 같은 화면에서 두 번 눌러도 한 번이다', async () => {
  const [lee, moon] = [await lab.as('lee'), await lab.as('moon')];
  const id = idOf((await order(lab, lee, '가람문구', [['PEN-BK', 30, 700]])).location);
  const start = await stock(lab, 'PEN-BK');
  const pages = [];
  for (let i = 0; i < 4; i += 1) pages.push(await shipFields(lab, moon, id, { 'PEN-BK': 20 }));
  const res = await Promise.all(pages.map((f) => moon.post(`/orders/${id}/shipments`, f)));
  assert.deepEqual(res.map((r) => r.status).sort(), [302, 409, 409, 409]);
  const same = await shipFields(lab, moon, id, { 'PEN-BK': 5 });
  const twice = await Promise.all([moon.post(`/orders/${id}/shipments`, same), moon.post(`/orders/${id}/shipments`, same)]);
  assert.ok(twice.every((r) => r.status === 302), '두 번 눌러도 오류가 아니다');
  assert.equal(await stock(lab, 'PEN-BK'), start - 25);
});

test('핵심: 두 주문이 같은 품목들을 반대 순서로 동시에 보내도 멈추지 않고, 재고는 0 아래로 가지 않는다', async () => {
  const [lee, moon] = [await lab.as('lee'), await lab.as('moon')];
  const n = await stock(lab, 'TONER-01');
  const a = idOf((await order(lab, lee, '가람문구', [['TONER-01', n, 60000], ['FILE-CL', 5, 900]])).location);
  const b = idOf((await order(lab, lee, '가람문구', [['FILE-CL', 5, 900], ['TONER-01', n, 60000]])).location);
  const [fa, fb] = [await shipFields(lab, moon, a, { 'TONER-01': n, 'FILE-CL': 5 }), await shipFields(lab, moon, b, { 'TONER-01': n, 'FILE-CL': 5 })];
  const res = await Promise.all([moon.post(`/orders/${a}/shipments`, fa), moon.post(`/orders/${b}/shipments`, fb)]);
  assert.deepEqual(res.map((r) => r.status).sort(), [302, 409]);
  assert.equal(await stock(lab, 'TONER-01'), 0);
});

test('정상: 나머지를 마무리하면 보낸 것은 남고, 하나도 안 보낸 주문만 취소된다', async () => {
  const [kim, moon] = [await lab.as('kim'), await lab.as('moon')];
  const id = idOf((await order(lab, kim, '가람문구', [['PEN-BK', 10, 700]])).location);
  await ship(lab, moon, id, { 'PEN-BK': 4 });
  const left = await stock(lab, 'PEN-BK');
  assert.equal((await act(kim, id, 'cancel', '필요 없대요')).status, 409);
  assert.equal((await act(kim, id, 'close', ' ')).status, 400);
  assert.equal((await act(kim, id, 'close', '나머지는 필요 없다고 함')).status, 302);
  assert.equal((await orderRow(lab, id)).status, 'closed');
  assert.equal(await stock(lab, 'PEN-BK'), left);
  assert.equal((await ship(lab, moon, id, { 'PEN-BK': 1 })).status, 409);
  const b = idOf((await order(lab, kim, '가람문구', [['PEN-BK', 10, 700]])).location);
  assert.equal((await act(kim, b, 'cancel', '잘못 넣음')).status, 302);
  assert.equal((await orderRow(lab, b)).status, 'cancelled');
});

test('경계: 창고·날짜·수량', async () => {
  const [lee, moon] = [await lab.as('lee'), await lab.as('moon')];
  const r = await refs(lab);
  const id = idOf((await order(lab, lee, '가람문구', [['PAPER-A4', 60, 21000]])).location);
  assert.equal((await ship(lab, moon, id, { 'PAPER-A4': 26 }, { warehouse: String(r.wh[AY]) })).status, 409, '안양 창고에는 25 뿐');
  assert.equal((await ship(lab, moon, id, { 'PAPER-A4': 25 }, { warehouse: String(r.wh[AY]) })).status, 302);
  assert.equal(await stock(lab, 'PAPER-A4', AY), 0);
  for (const q of ['', '0', '-1', '1.5']) assert.equal((await ship(lab, moon, id, { 'PAPER-A4': q })).status, 400, `수량 ${q}`);
  assert.equal((await ship(lab, moon, id, { 'PAPER-A4': 1 }, { on: await day(lab, 1) })).status, 400);
  assert.equal((await ship(lab, moon, id, { 'PAPER-A4': 1 }, { on: await day(lab, -1) })).status, 400, '주문보다 이른 날');
  assert.equal((await order(lab, lee, '가람문구', [['PEN-BK', 1, 700], ['PEN-BK', 2, 700]])).status, 400, '같은 품목 두 줄');
  assert.equal((await order(lab, lee, '가람문구', [])).status, 400);
  assert.equal((await order(lab, lee, '가람문구', [['PEN-BK', 1, 0]])).status, 400);
  assert.equal((await order(lab, lee, '다온종이', [['PEN-BK', 1, 700]])).status, 400, '파는 곳에는 주문을 넣지 않는다');
});

test('핵심: 사용을 멈춘 품목은 새 주문에 넣을 수 없지만, 받은 주문은 보낼 수 있다', async () => {
  const [lee, moon] = [await lab.as('lee'), await lab.as('moon')];
  const r = await refs(lab);
  const id = idOf((await order(lab, lee, '가람문구', [['FILE-CL', 3, 900]])).location);
  await moon.get('/items');
  assert.equal((await moon.post(`/items/${r.item['FILE-CL']}/stop`, {})).status, 302);
  assert.equal((await order(lab, lee, '가람문구', [['FILE-CL', 1, 900]])).status, 409);
  assert.equal((await ship(lab, moon, id, { 'FILE-CL': 3 })).status, 302);
  assert.equal((await moon.post(`/partners/${r.partner['가람문구']}/delete`, {})).status, 409, '주문이 있는 거래처');
});

test('권한: 주문은 영업팀, 출하는 재고 담당, 금액은 영업팀과 경영지원팀만', async () => {
  const [lee, moon, jung] = [await lab.as('lee'), await lab.as('moon'), await lab.as('jung')];
  const id = idOf((await order(lab, lee, '가람문구', [['PEN-BK', 3, 777]])).location);
  assert.equal((await order(lab, moon, '가람문구', [['PEN-BK', 3, 700]])).status, 403);
  assert.equal((await ship(lab, lee, id, { 'PEN-BK': 1 })).status, 403);
  assert.equal((await act(jung, id, 'cancel', '몰래')).status, 403);
  assert.match((await moon.get(`/orders/${id}`)).text, /777/);
  const dev = await jung.get(`/orders/${id}`);
  assert.equal(dev.status, 200);
  assert.doesNotMatch(main(dev.text), /777|2,331/);
});

test('정상: 재고 기록에서 주문으로 갈 수 있고, 출하는 손으로 되돌리지 못한다', async () => {
  const moon = await lab.as('moon');
  const [e] = await lab.sql(`SELECT e.id::int AS id, e.item_id::int AS item, e.warehouse_id::int AS wh, s.order_id::int AS o, o.order_no FROM stock_entries e JOIN shipments s ON s.id = e.shipment_id JOIN sales_orders o ON o.id = s.order_id WHERE e.kind = 'ship' ORDER BY e.id DESC LIMIT 1`);
  const html = main((await moon.get(`/stock/${e.item}?warehouse=${e.wh}`)).text);
  assert.match(html, new RegExp(`href="/orders/${e.o}"[^>]*>[^<]*${e.order_no}`));
  assert.equal((await moon.post(`/stock/entries/${e.id}/reverse`, {})).status, 409);
});

test('DB: 확정한 출하와 주문 줄은 바뀌지 않는다', async () => {
  for (const q of ['UPDATE shipment_lines SET qty = 1', 'DELETE FROM shipments', 'UPDATE sales_order_lines SET qty = 1', 'DELETE FROM sales_order_lines']) await assert.rejects(lab.sql(q), undefined, q);
  const over = await lab.sql(`SELECT l.id FROM sales_order_lines l JOIN shipment_lines s ON s.order_line_id = l.id GROUP BY l.id HAVING sum(s.qty) > l.qty`);
  assert.equal(over.length, 0);
});

test('기록: 거래처 이름과 단가를 남기지 않는다', async () => {
  const rows = await lab.sql(`SELECT action, detail::text AS d FROM audit_events WHERE action LIKE 'order.%' OR action LIKE 'shipment.%'`);
  assert.ok(new Set(rows.map((r) => r.action)).size >= 4);
  for (const r of rows) assert.doesNotMatch(r.d, /[가-힣]|price/, r.action);
});
