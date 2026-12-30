// 40편 확인: 차익은 나간 묶음의 원가로 세고, 반품은 둘 다 되돌리며, 버린 것은 손실로 한 번만 센다.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startLab } from './helper.js';
import { main, hiddenFields } from './approvals-helper.js';
import { HQ, refs, day, idOf, order, ship, stock } from './orders-helper.js';

let lab, r, lee, moon, yoon, choi, MONTH;
before(async () => {
  lab = await startLab(); r = await refs(lab); MONTH = (await day(lab, 0)).slice(0, 7);
  [lee, moon, yoon, choi] = await Promise.all(['lee', 'moon', 'yoon', 'choi'].map((u) => lab.as(u)));
});
after(async () => { await lab.stop(); });

const num = (html, name) => { const m = html.match(new RegExp(`data-${name}="(-?\\d+)"`)); return m ? Number(m[1]) : undefined; };
const page = async (q = '') => { const res = await yoon.get(`/margins?month=${MONTH}${q}`); assert.equal(res.status, 200); return res.text; };
const sums = async () => { const h = await page(); return Object.fromEntries(['sales', 'cost', 'margin', 'loss', 'after-loss', 'unknown'].map((k) => [k, num(h, k)])); };
const diff = (a, b) => Object.fromEntries(Object.keys(a).map((k) => [k, b[k] - a[k]]));
const rowOf = (html, attr, id) => { const t = html.match(new RegExp(`<tr[^>]*data-${attr}="${id}"[^>]*>`))?.[0] ?? ''; return ['amount', 'cost', 'margin'].map((k) => num(t, k)); };
const move = async (code, qty) => { await moon.get('/stock/new?kind=in'); assert.equal((await moon.post('/stock', { item: String(r.item[code]), warehouse: String(r.wh[HQ]), kind: 'in', qty: String(qty), on: await day(lab, 0), note: '확인용' })).status, 302); };
const setCost = (code, cost) => lab.sql(`INSERT INTO item_costs(item_id, starts_on, cost, source) VALUES ($1, (now() AT TIME ZONE 'Asia/Seoul')::date, $2, 'manual')`, [r.item[code], cost]);
const sell = async (code, qty, price, partner = '가람문구') => {
  const o = idOf((await order(lab, lee, partner, [[code, qty, price]])).location);
  assert.equal((await ship(lab, moon, o, { [code]: qty })).status, 302);
  const s = (await lab.sql('SELECT max(id)::int AS id FROM shipments'))[0].id;
  await choi.get('/sales'); assert.equal((await choi.post('/sales', { shipment: String(s) })).status, 302);
  return { order: o, shipment: s, sale: (await lab.sql(`SELECT id::int AS id FROM sales WHERE shipment_id = $1 AND kind = 'sale'`, [s]))[0].id };
};
const takeBack = async (s, qty) => { const hidden = hiddenFields((await moon.get(`/shipments/${s}/return`)).text); assert.equal((await moon.post(`/shipments/${s}/returns`, { ...hidden, on: await day(lab, 0), reason: '색이 다름', qty_1: String(qty) })).status, 302); return (await lab.sql('SELECT max(id)::int AS id FROM return_lines'))[0].id; };
const check = async (line, restock, discard) => { await moon.get('/returns'); assert.equal((await moon.post(`/returns/lines/${line}/check`, { restock: String(restock), discard: String(discard), note: '깨짐' })).status, 302); };
let cheap, dear;

test('핵심: 같은 값에 팔아도 비싸게 들어온 것이 나가면 덜 남는다', async () => {
  cheap = await sell('TONER-01', await stock(lab, 'TONER-01'), 61000);
  const had = (await lab.sql('SELECT qty::int AS n FROM sale_lines WHERE sale_id = $1', [cheap.sale]))[0].n;
  await setCost('TONER-01', 50000); await move('TONER-01', 6);
  dear = await sell('TONER-01', 2, 61000);
  const html = await page();
  assert.deepEqual(rowOf(html, 'row', cheap.sale), [had * 61000, had * 43700, had * 17300]);
  assert.deepEqual(rowOf(html, 'row', dear.sale), [122000, 100000, 22000]);
  const one = (await yoon.get(`/margins/${dear.sale}`)).text;
  assert.equal(num(one, 'compare'), cheap.sale);
  assert.match(main(html), /임대료/);
});

test('핵심: 돌아와 버린 물건은 차익 0, 손실 한 번', async () => {
  const start = await sums();
  const s = await sell('TONER-01', 1, 100000);
  const line = await takeBack(s.shipment, 1);
  assert.deepEqual(diff(start, await sums()), { sales: 0, cost: 0, margin: 0, loss: 0, 'after-loss': 0, unknown: 0 }, '검수 대기');
  await check(line, 0, 1);
  assert.deepEqual(diff(start, await sums()), { sales: 0, cost: 0, margin: 0, loss: 50000, 'after-loss': -50000, unknown: 0 });
});

test('핵심: 재고로 돌아온 반품과 출하 취소는 금액과 원가를 둘 다 되돌린다', async () => {
  const start = await sums();
  const s = await sell('PEN-BK', 10, 700);
  assert.deepEqual(diff(start, await sums()), { sales: 7000, cost: 3100, margin: 3900, loss: 0, 'after-loss': 3900, unknown: 0 });
  await check(await takeBack(s.shipment, 4), 4, 0);
  assert.deepEqual(diff(start, await sums()), { sales: 4200, cost: 1860, margin: 2340, loss: 0, 'after-loss': 2340, unknown: 0 });
  const t = await sell('PEN-BK', 3, 700);
  await moon.get(`/orders/${t.order}`);
  assert.equal((await moon.post(`/shipments/${t.shipment}/cancel`, { reason: '잘못 보냄' })).status, 302);
  assert.equal(diff(start, await sums()).margin, 2340);
});

test('핵심: 품목 원가를 바꿔도 지난 판매의 차익은 그대로다', async () => {
  const start = await sums();
  await setCost('PEN-BK', 650); await setCost('FILE-CL', 899);
  assert.deepEqual(await sums(), start);
});

test('핵심: 거래처별·품목별로 묶어도 합계가 같다', async () => {
  await sell('FILE-CL', 5, 900, '나래디자인');
  const all = await sums();
  for (const by of ['partner', 'item']) {
    const html = await page(`&by=${by}`);
    const rows = [...html.matchAll(/<tr[^>]*data-group="\d+"[^>]*>/g)].map((m) => m[0]);
    assert.ok(rows.length >= 2);
    for (const [k, t] of [['amount', 'sales'], ['cost', 'cost'], ['margin', 'margin']]) assert.equal(rows.reduce((n, x) => n + num(x, k), 0), all[t], `${by} ${k}`);
  }
  assert.equal(all.margin, all.sales - all.cost);
});

test('경계: 원가를 모르는 판매는 0원으로 치지 않고, 빠진 건수를 알린다', async () => {
  const start = await sums();
  await move('STAPLER', 3);
  const s = await sell('STAPLER', 1, 5000);
  const d = diff(start, await sums());
  const known = (await lab.sql('SELECT 1 FROM lot_uses u JOIN stock_lots l ON l.id = u.lot_id JOIN stock_entries e ON e.id = u.entry_id WHERE e.shipment_id = $1 AND l.unit_cost IS NULL', [s.shipment])).length === 0;
  assert.equal(known, false, '스테이플러에는 원가가 없다');
  assert.deepEqual(d, { sales: 0, cost: 0, margin: 0, loss: 0, 'after-loss': 0, unknown: 1 });
  assert.deepEqual(rowOf(await page(), 'row', s.sale).at(-1), undefined);
});

test('경계: 10만 원부터 확인이 필요하고, 확인해도 숫자는 그대로다', async () => {
  const s = await sell('TONER-01', 3, 61000);
  const two = await takeBack(s.shipment, 2); await check(two, 0, 2);
  const one = await takeBack(s.shipment, 1); await check(one, 0, 1);
  const state = async (line) => (await yoon.get(`/margins/losses?month=${MONTH}`)).text.match(new RegExp(`<tr[^>]*data-loss-line="${line}"[^>]*>`))[0].match(/data-review="(\w+)"/)[1];
  assert.deepEqual([await state(two), await state(one)], ['needed', 'none']);
  const start = await sums();
  const review = async (who, line, note) => { await who.get('/margins/losses'); return who.post(`/margins/losses/${line}/review`, { note }); };
  assert.equal((await review(yoon, two, ' ')).status, 400);
  assert.equal((await review(moon, two, '봤음')).status, 403);
  assert.equal((await review(yoon, two, '사진 확인')).status, 302);
  assert.equal((await review(yoon, two, '또')).status, 409);
  assert.equal(await state(two), 'done');
  assert.deepEqual(await sums(), start);
});

test('권한: 원가 담당만 본다. 재고 담당에게는 금액 없이 알린다', async () => {
  for (const who of [lee, moon, choi]) { assert.equal((await who.get('/margins')).status, 403); assert.equal((await who.get(`/margins/${dear.sale}`)).status, 403); assert.equal((await who.get('/margins/losses')).status, 403); }
  assert.doesNotMatch((await moon.get('/returns')).text, /100,000원|50,000/);
  for (const q of ['month=2027-13', `month=${MONTH}&by=user`]) assert.equal((await yoon.get(`/margins?${q}`)).status, 400, q);
  assert.equal((await yoon.get('/margins/999999')).status, 404);
  const rows = await lab.sql(`SELECT detail::text AS d FROM audit_events WHERE action = 'loss.review'`);
  assert.equal(rows.length, 1); assert.doesNotMatch(rows[0].d, /사진|100000/);
});
