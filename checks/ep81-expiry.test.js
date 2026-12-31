// 81편 확인: 만료일을 챙기는 품목은 먼저 만료되는 것부터 나가고, 지난 것과 모르는 것은 출하에서 저절로 고르지 않는다.
import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { startLab } from './helper.js';
import { main, hiddenFields } from './approvals-helper.js';
import { HQ, refs, day, stock, order, ship, idOf } from './orders-helper.js';

let lab, R, CID, lee, moon, seq;
const row = async (sql, p) => (await lab.sql(sql, p))[0];
const expire = async (lot, on, who = moon) => { await who.get('/expiry'); return who.post(`/expiry/lots/${lot}`, { expires_on: on }); };
const lastLot = async () => (await row('SELECT max(id)::int AS id FROM stock_lots WHERE item_id = $1', [CID])).id;
// 만료일은 며칠 뒤(null 이면 적지 않음), ago 는 며칠 전에 들어왔는지
const lot = async (qty, exp, item = CID, ago = 0) => { await moon.get('/stock/new?kind=in'); assert.equal((await moon.post('/stock', { item: String(item), warehouse: String(R.wh[HQ]), kind: 'in', qty: String(qty), on: await day(lab, -ago), note: '확인용' })).status, 302); const n = (await row('SELECT max(id)::int AS id FROM stock_lots WHERE item_id = $1', [item])).id; if (exp !== null) assert.equal((await expire(n, await day(lab, exp))).status, 302); return n; };
const out = async (qty) => { await moon.get('/stock/new?kind=out'); return moon.post('/stock', { item: String(CID), warehouse: String(R.wh[HQ]), kind: 'out', qty: String(qty), on: await day(lab, 0), note: '버림' }); };
const send = async (qty, code = 'T-COF') => { const o = idOf((await order(lab, lee, '가람문구', [[code, qty, 9000]])).location); return { o, r: await ship(lab, moon, o, { [code]: qty }) }; };
const used = async () => (await lab.sql('SELECT u.lot_id::int AS lot, u.qty FROM lot_uses u JOIN stock_lots l ON l.id = u.lot_id WHERE l.item_id = $1 ORDER BY u.id', [CID])).map((x) => [x.lot, x.qty]);

// 한 태그에 이 속성들이 모두 있나(순서는 상관없다)
const has = (html, ...want) => (html.match(/<\w+[^>]*>/g) ?? []).some((t) => want.every((w) => t.includes(w)));

beforeEach(async () => { lab = await startLab(); R = await refs(lab); [lee, moon] = await Promise.all(['lee', 'moon'].map((u) => lab.as(u))); CID = (await row(`INSERT INTO items(code, name, unit, tracks_expiry) VALUES ('T-COF', '확인 커피', '상자', true) RETURNING id::int AS id`)).id; });
afterEach(async () => { await lab?.stop(); });

test('핵심: 늦게 들어왔어도 먼저 만료되는 것부터 나간다', async () => {
  const b = await lot(10, 5), a = await lot(20, 60, CID, 1); const { o, r } = await send(12); assert.equal(r.status, 302); assert.deepEqual(await used(), [[b, 10], [a, 2]]); assert.ok(has(main((await moon.get(`/orders/${o}`)).text), `data-used-lot="${b}"`, 'data-qty="10"')); assert.equal(await stock(lab, 'T-COF'), 18);
});

test('핵심: 챙기지 않는 품목은 먼저 들어온 것부터 그대로다', async () => {
  CID = (await row(`INSERT INTO items(code, name, unit) VALUES ('T-CUP', '확인 컵', '상자') RETURNING id::int AS id`)).id; const a = await lot(5, null), b = await lot(5, null); assert.equal((await send(7, 'T-CUP')).r.status, 302); assert.deepEqual(await used(), [[a, 5], [b, 2]]);
});

test('핵심: 지난 것과 모르는 것은 출하에서 빠지고, 모자라면 아무것도 적지 않는다', async () => {
  await lot(3, -1); await lot(5, null); await lot(12, 10); const n = Number((await row('SELECT count(*) AS n FROM stock_entries')).n); const { r } = await send(13); assert.equal(r.status, 409); const t = main(r.text); assert.match(t, /12개|12상자/); assert.match(t, /모르는 것 5/); assert.match(t, /지난 것 3/); assert.equal(Number((await row('SELECT count(*) AS n FROM stock_entries')).n), n); assert.equal((await send(12)).r.status, 302); assert.equal(await stock(lab, 'T-COF'), 8);
});

test('경계: 만료일 당일까지 보낼 수 있고, 날이 같으면 먼저 들어온 것부터다', async () => {
  const b = await lot(4, 0), a = await lot(4, 0, CID, 1); assert.equal(Number((await row('SELECT ship_days_left() AS n')).n), 0); assert.equal((await send(5)).r.status, 302); assert.deepEqual(await used(), [[a, 4], [b, 1]]);
});

test('핵심: 버릴 때는 지난 것부터, 모르는 것은 맨 뒤에 나간다', async () => {
  const u = await lot(2, null), ok = await lot(2, 30), old = await lot(2, -3); assert.equal((await out(5)).status, 302); assert.deepEqual(await used(), [[old, 2], [ok, 2], [u, 1]]);
});

test('경계: 출하를 취소하면 만료일이 그대로 돌아온다', async () => {
  const a = await lot(6, 20), b = await lot(6, 8); const { o, r } = await send(6); assert.equal(r.status, 302); const s = (await row('SELECT max(id)::int AS id FROM shipments')).id; const h = hiddenFields((await moon.get(`/orders/${o}`)).text); const c = await moon.post(`/shipments/${s}/cancel`, { ...h, reason: '잘못 보냄' }); assert.equal(c.status, 302); await send(6); const x = await used(); assert.equal(Number((await row('SELECT coalesce(origin_id, id)::int AS id FROM stock_lots WHERE id = $1', [x.at(-1)[0]])).id), b, '돌아온 것이 여전히 먼저 만료된다'); assert.notEqual(x.at(-1)[0], a);
});

test('핵심: 입고할 때 챙기는 품목은 만료일을 꼭 적는다', async () => {
  const p = (await row(`INSERT INTO purchase_orders(po_no, partner_id, partner_name, item_id, item_name, unit, qty, unit_price, ordered_on) VALUES ('PO-T-81', $1, '다온종이', $2, '확인 커피', '상자', 10, 5000, $3) RETURNING id::int AS id`, [R.partner['다온종이'], CID, await day(lab, -1)])).id; const f = async (x) => { const h = hiddenFields((await moon.get(`/purchases/${p}`)).text); return moon.post(`/purchases/${p}/receipts`, { ...h, warehouse: String(R.wh[HQ]), on: await day(lab, 0), qty: '10', damaged: '0', note: '', ...x }); };
  assert.equal((await f({})).status, 400); const on = await day(lab, 90); assert.equal((await f({ expires_on: on })).status, 302); assert.equal((await row(`SELECT to_char(expires_on, 'YYYY-MM-DD') AS d FROM lot_expiry WHERE lot_id = $1`, [await lastLot()])).d, on);
});

test('거부: 만료일은 재고 담당이 한 번만 적고, 화면은 넷으로 나눈다', async () => {
  const E = await import('../src/expiry.js'), s = (d) => E.expiryState({ expires_on: d }, '2027-01-10'); assert.deepEqual([s(null), s('2027-01-09'), s('2027-01-10'), s('2027-02-09'), s('2027-02-10')], ['unknown', 'over', 'soon', 'soon', 'ok']);
  const n = await lot(5, null); assert.equal((await expire(n, await day(lab, 5), lee)).status, 403); assert.equal((await expire(n, 'x')).status, 400); assert.ok(has(main((await lee.get('/expiry')).text), `data-lot="${n}"`, 'data-expiry="unknown"', 'data-left="5"')); assert.equal((await expire(n, await day(lab, 5))).status, 302); assert.equal((await expire(n, await day(lab, 6))).status, 409); await assert.rejects(lab.sql('UPDATE lot_expiry SET expires_on = now()')); assert.ok(has(main((await lee.get('/expiry')).text), `data-lot="${n}"`, 'data-expiry="soon"'));
});
