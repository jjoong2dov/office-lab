// 39편 확인: 먼저 들어온 것부터 나가고, 정한 원가는 안 바뀌며, 어느 길로 들어와도 묶음과 재고가 맞는다.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startLab } from './helper.js';
import { main, hiddenFields } from './approvals-helper.js';
import { HQ, refs, day, idOf, order, ship, stock } from './orders-helper.js';

let lab, r, lee, moon, yoon, choi, PAPER;
before(async () => {
  lab = await startLab(); r = await refs(lab); PAPER = r.item['PAPER-A4'];
  [lee, moon, yoon, choi] = await Promise.all(['lee', 'moon', 'yoon', 'choi'].map((u) => lab.as(u)));
});
after(async () => { await lab.stop(); });

const tags = (html, attr) => [...html.matchAll(new RegExp(`<tr[^>]*data-${attr}[^>]*>`, 'g'))].map((m) => m[0]);
const val = (tag, name) => tag.match(new RegExp(`data-${name}="([^"]*)"`))?.[1];
const uses = async (s) => { const res = await yoon.get(`/shipments/${s}/cost`); assert.equal(res.status, 200); return tags(res.text, 'use').map((t) => [Number(val(t, 'qty')), Number(val(t, 'unit-cost'))]); };
const total = async (s, name = 'cost-total') => Number((await yoon.get(`/shipments/${s}/cost`)).text.match(new RegExp(`data-${name}="(\\d+)"`))?.[1]);
const move = async (code, kind, qty) => { await moon.get(`/stock/new?kind=${kind}`); const res = await moon.post('/stock', { item: String(r.item[code]), warehouse: String(r.wh[HQ]), kind, qty: String(qty), on: await day(lab, 0), note: '확인용' }); assert.equal(res.status, 302); };
const send = async (code, qty, price = 30000) => { const o = idOf((await order(lab, lee, '가람문구', [[code, qty, price]])).location); assert.equal((await ship(lab, moon, o, { [code]: qty })).status, 302); return { order: o, id: (await lab.sql('SELECT max(id)::int AS id FROM shipments'))[0].id }; };
const receive = async (qty) => {
  const po = (await lab.sql('SELECT id::int AS id FROM purchase_orders ORDER BY id LIMIT 1'))[0].id;
  const hidden = hiddenFields((await moon.get(`/purchases/${po}`)).text);
  assert.equal((await moon.post(`/purchases/${po}/receipts`, { ...hidden, warehouse: String(r.wh[HQ]), on: await day(lab, 0), qty: String(qty), damaged: '0', note: '' })).status, 302);
  return (await lab.sql('SELECT max(id)::int AS id FROM receipts'))[0].id;
};
const setCost = async (code, cost) => { await yoon.get(`/items/${r.item[code]}`); return lab.sql(`INSERT INTO item_costs(item_id, starts_on, cost, source) VALUES ($1, (now() AT TIME ZONE 'Asia/Seoul')::date, $2, 'manual')`, [r.item[code], cost]); };
const balanced = async (when) => {
  const off = await lab.sql(`SELECT * FROM (SELECT item_id, warehouse_id, sum(qty) AS q FROM stock_entries GROUP BY 1, 2) e
    FULL JOIN (SELECT l.item_id, l.warehouse_id, sum(l.qty - coalesce(u.n, 0)) AS q FROM stock_lots l LEFT JOIN (SELECT lot_id, sum(qty) AS n FROM lot_uses GROUP BY 1) u ON u.lot_id = l.id GROUP BY 1, 2) x USING (item_id, warehouse_id)
    WHERE coalesce(e.q, 0) <> coalesce(x.q, 0)`);
  assert.deepEqual(off, [], when);
};
let two;

test('핵심: 처음 자료부터 재고와 묶음이 맞는다', async () => {
  await balanced('처음');
  const first = (await lab.sql('SELECT id::int AS id FROM shipments ORDER BY id LIMIT 1'))[0].id;
  assert.equal(await total(first), 60 * 15200 + 50 * 310);
});

test('핵심: 먼저 들어온 것이 모자라면 다음 묶음에서 이어 덜어 낸다', async () => {
  const had = await stock(lab, 'PAPER-A4');
  await receive(60);
  two = await send('PAPER-A4', had + 10);
  const u = await uses(two.id);
  assert.equal(u.reduce((n, [q]) => n + q, 0), had + 10);
  assert.deepEqual(u.at(-1), [10, 15000]);
  assert.equal(await total(two.id), had * 15200 + 10 * 15000);
  await balanced('출하 뒤');
});

test('핵심: 품목 원가를 바꿔도 이미 나간 것은 그대로다', async () => {
  const before0 = await total(two.id);
  await setCost('PAPER-A4', 19000);
  assert.equal(await total(two.id), before0);
  await move('PAPER-A4', 'in', 5);
  const s = await send('PAPER-A4', 52);
  assert.deepEqual(await uses(s.id), [[50, 15000], [2, 19000]]);
});

test('핵심: 돌아온 물건은 나갈 때의 원가로 돌아와 먼저 나간다', async () => {
  const had = await stock(lab, 'FILE-CL');
  await setCost('FILE-CL', 500);
  await move('FILE-CL', 'in', 10);
  const s = await send('FILE-CL', had + 4, 900);
  const hidden = hiddenFields((await moon.get(`/shipments/${s.id}/return`)).text);
  assert.equal((await moon.post(`/shipments/${s.id}/returns`, { ...hidden, on: await day(lab, 0), reason: '남음', qty_1: '3' })).status, 302);
  await balanced('검수 대기');
  const line = (await lab.sql('SELECT max(id)::int AS id FROM return_lines'))[0].id;
  await moon.get('/returns');
  assert.equal((await moon.post(`/returns/lines/${line}/check`, { restock: '2', discard: '1', note: '하나는 찢어짐' })).status, 302);
  await balanced('검수 뒤');
  assert.equal(await total(s.id, 'net-cost'), (had - 3) * 420 + 4 * 500);
  const next = await send('FILE-CL', 3, 900);
  assert.deepEqual((await uses(next.id)).reduce((m, [q, c]) => ({ ...m, [c]: (m[c] ?? 0) + q }), {}), { 420: 2, 500: 1 });
});

test('핵심: 출하 취소와 입고 취소 뒤에도 재고와 묶음이 맞는다', async () => {
  const s = await send('PEN-BK', 7, 700);
  await moon.get(`/orders/${s.order}`);
  assert.equal((await moon.post(`/shipments/${s.id}/cancel`, { reason: '잘못 보냄' })).status, 302);
  assert.equal(await total(s.id, 'net-cost'), 0);
  await balanced('출하 취소');
  const rc = await receive(20);
  await send('PAPER-A4', 10);
  const po = (await lab.sql('SELECT id::int AS id FROM purchase_orders ORDER BY id LIMIT 1'))[0].id;
  await moon.get(`/purchases/${po}`);
  const had = await stock(lab, 'PAPER-A4');
  const res = await moon.post(`/receipts/${rc}/cancel`, { reason: '잘못 적음' });
  assert.equal(res.status, had >= 20 ? 302 : 409);
  await balanced('입고 취소');
});

test('핵심: 동시에 내보내도 같은 묶음을 두 번 덜지 않는다', async () => {
  const had = await stock(lab, 'TONER-01');
  await move('TONER-01', 'in', 4);
  const os = []; for (let i = 0; i < 3; i += 1) os.push(idOf((await order(lab, lee, '가람문구', [['TONER-01', had + 1, 61000]])).location));
  const res = await Promise.all(os.map((o) => ship(lab, moon, o, { 'TONER-01': had + 1 })));
  assert.equal(res.filter((x) => x.status === 302).length, Math.floor((had + 4) / (had + 1)));
  await balanced('동시');
});

test('경계: 원가가 없는 품목은 0원이 아니라 모름이고, 한 번만 채운다', async () => {
  const [{ id: item }] = await lab.sql(`INSERT INTO items(code, name, unit) VALUES ('NEW-01', '새 품목', '개') RETURNING id::int AS id`).catch(async () => lab.sql(`SELECT id::int AS id FROM items WHERE code = 'STAPLER'`));
  r = await refs(lab);
  const code = Object.entries(r.item).find(([, v]) => v === item)[0];
  await move(code, 'in', 5);
  const s = await send(code, 2, 1000);
  const html = (await yoon.get(`/shipments/${s.id}/cost`)).text;
  assert.equal(Number(html.match(/data-unknown-qty="(\d+)"/)[1]), 2);
  assert.doesNotMatch(html, /data-cost-total=/);
  const lot = (await lab.sql('SELECT max(id)::int AS id FROM stock_lots WHERE item_id = $1', [item]))[0].id;
  await yoon.get(`/items/${item}/lots`);
  assert.equal((await yoon.post(`/lots/${lot}/cost`, { unit_cost: '-1' })).status, 400);
  assert.equal((await yoon.post(`/lots/${lot}/cost`, { unit_cost: '640' })).status, 302);
  assert.equal((await yoon.post(`/lots/${lot}/cost`, { unit_cost: '650' })).status, 409);
  assert.equal(await total(s.id), 1280);
});

test('권한: 재고 담당과 영업팀은 묶음의 원가를 못 본다', async () => {
  for (const who of [moon, lee, choi]) {
    assert.equal((await who.get(`/shipments/${two.id}/cost`)).status, 403);
    assert.equal((await who.get(`/items/${PAPER}/lots`)).status, 403);
    assert.doesNotMatch((await who.get(`/orders/${two.order}`)).text, /\/cost"|15,200|원가/);
  }
  assert.match(main((await yoon.get(`/shipments/${two.id}/cost`)).text), /먼저 들어온/);
});

test('DB: 덜어 낸 기록은 바뀌지 않는다', async () => {
  for (const q of ['UPDATE lot_uses SET qty = 1', 'DELETE FROM stock_lots', 'DELETE FROM lot_backs', 'UPDATE stock_lots SET unit_cost = 1 WHERE unit_cost IS NOT NULL']) await assert.rejects(lab.sql(q), undefined, q);
  const rows = await lab.sql(`SELECT detail::text AS d FROM audit_events WHERE action = 'lot.fill_cost'`);
  assert.equal(rows.length, 1); assert.doesNotMatch(rows[0].d, /640/);
});
