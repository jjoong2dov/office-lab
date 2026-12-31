// 80편 확인: 세트를 만들면 낱개가 같이 줄고, 하나라도 모자라면 아무것도 적지 않으며, 풀면 그대로 돌아온다.
import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { startLab } from './helper.js';
import { main, hiddenFields } from './approvals-helper.js';
import { HQ, AY, refs, day, stock, order, ship, idOf } from './orders-helper.js';

let lab, R, I, lee, moon, B;
const row = async (sql, p) => (await lab.sql(sql, p))[0];
const entries = async () => Number((await row('SELECT count(*) AS n FROM stock_entries')).n);
const move = async (code, kind, qty, wh = HQ) => { await moon.get(`/stock/new?kind=${kind}`); const r = await moon.post('/stock', { item: String(I[code]), warehouse: String(R.wh[wh]), kind, qty: String(qty), on: await day(lab, 0), note: '확인용' }); assert.equal(r.status, 302); };
const define = async (f = {}, who = moon) => { const h = hiddenFields((await who.get('/bundles/new')).text); return who.post('/bundles', { ...h, item: String(I['T-SET']), part_1: String(I['T-NOTE']), need_1: '1', part_2: String(I['T-PEN']), need_2: '2', ...f }); };
const build = async (sets, f = {}, who = moon) => { const u = `/bundles/${I['T-SET']}`, h = hiddenFields((await who.get(u)).text); return who.post(`${u}/builds`, { ...h, warehouse: String(R.wh[HQ]), on: await day(lab, 0), sets: String(sets), ...f }); };
const undo = async (n, reason = '속이 바뀜', who = moon) => { await who.get(`/bundles/${I['T-SET']}`); return who.post(`/bundles/builds/${n}/undo`, { reason }); };
const last = async () => (await row('SELECT max(id)::int AS id FROM bundle_builds')).id;
const have = async () => [await stock(lab, 'T-SET'), await stock(lab, 'T-NOTE'), await stock(lab, 'T-PEN')];

// 한 태그에 이 속성들이 모두 있나(순서는 상관없다)
const has = (html, ...want) => (html.match(/<\w+[^>]*>/g) ?? []).some((t) => want.every((w) => t.includes(w)));

beforeEach(async () => {
  lab = await startLab(); R = await refs(lab); I = {}; B = await import('../src/bundles.js'); [lee, moon] = await Promise.all(['lee', 'moon'].map((u) => lab.as(u)));
  for (const [c, low] of [['T-SET', null], ['T-NOTE', null], ['T-PEN', 10], ['T-SET2', null]]) I[c] = (await row('INSERT INTO items(code, name, unit, low_at) VALUES ($1, $2, $3, $4) RETURNING id::int AS id', [c, `확인 ${c}`, '개', low])).id;
  await move('T-NOTE', 'in', 30); await move('T-PEN', 'in', 35);
});
afterEach(async () => { await lab?.stop(); });

test('핵심: 몇 세트까지인지는 가장 모자란 구성품이 정한다', () => {
  const p = (code, need, stock) => ({ code, need, stock, low_at: 10 }); assert.deepEqual(B.makeable([p('A', 1, 30), p('B', 2, 35)]), { sets: 17, limits: ['B'] }); assert.deepEqual(B.makeable([p('A', 1, 5), p('B', 2, 11)]), { sets: 5, limits: ['A', 'B'] }); assert.deepEqual(B.makeable([p('A', 1, 5), p('B', 2, 1)]), { sets: 0, limits: ['B'] }); assert.equal(B.makeable([p('A', 1, -3), p('B', 1, 9)]).sets, 0);
});

test('핵심: 세트를 만들면 낱개가 같이 줄고, 세트는 다른 품목처럼 나간다', async () => {
  assert.equal((await define()).status, 302); assert.ok(has(main((await lee.get('/bundles')).text), 'data-bundle="T-SET"', 'data-stock="0"', 'data-makeable="17"')); assert.equal((await build(12)).status, 302); assert.deepEqual(await have(), [12, 18, 11]);
  const o = idOf((await order(lab, lee, '가람문구', [['T-SET', 5, 30000]])).location); assert.equal((await ship(lab, moon, o, { 'T-SET': 5 })).status, 302); assert.deepEqual(await have(), [7, 18, 11]); assert.ok(has(main((await lee.get(`/bundles/${I['T-SET']}`)).text), 'data-part="T-PEN"', 'data-need="2"', 'data-stock="11"', 'data-limit="1"'));
});

test('핵심: 하나라도 모자라면 아무것도 적지 않고 모자란 것을 모두 알린다', async () => {
  await define(); const n = await entries(); const r = await build(31); assert.equal(r.status, 409); const t = main(r.text); assert.match(t, /T-NOTE|확인 T-NOTE/); assert.match(t, /T-PEN|확인 T-PEN/); assert.match(t, /27/, '볼펜은 62 - 35 = 27 모자란다'); assert.equal(await entries(), n); assert.equal(Number((await row('SELECT count(*) AS n FROM bundle_builds')).n), 0); assert.equal((await build(17)).status, 302); assert.equal((await build(1)).status, 409);
});

test('핵심: 풀면 모두 돌아오고, 이미 나간 세트는 풀 수 없다', async () => {
  await define(); await build(10); const n = await last(); assert.equal((await undo(n, ' ')).status, 400); assert.equal((await undo(n)).status, 302); assert.deepEqual(await have(), [0, 30, 35]); assert.equal((await undo(n)).status, 409); assert.match(main((await lee.get(`/bundles/${I['T-SET']}`)).text), /data-undone="1"/);
  await build(3); await move('T-SET', 'out', 1); const before = await entries(); assert.equal((await undo(await last())).status, 409); assert.equal(await entries(), before);
});

test('경계: 두 사람이 동시에 만들어도 재고가 모자라게 되지 않고, 두 번 눌러도 한 번', async () => {
  await define(); const u = `/bundles/${I['T-SET']}`, f = async () => ({ ...hiddenFields((await moon.get(u)).text), warehouse: String(R.wh[HQ]), on: await day(lab, 0), sets: '10' }); const [a, b] = [await f(), await f()]; const r = await Promise.all([a, b].map((x) => moon.post(`${u}/builds`, x))); assert.deepEqual(r.map((x) => x.status).sort(), [302, 409]); assert.deepEqual(await have(), [10, 20, 15]);
  const c = { ...await f(), sets: '2' }; const s = await Promise.all([c, c].map((x) => moon.post(`${u}/builds`, x))); assert.ok(s.every((x) => x.status === 302)); assert.deepEqual(await have(), [12, 18, 11]);
});

test('경계: 세트로 생긴 재고 줄은 재고 화면에서 따로 되돌릴 수 없다', async () => {
  await define(); await build(1); const e = (await row('SELECT max(entry_id)::int AS id FROM bundle_build_entries')).id; await moon.get('/stock'); const r = await moon.post(`/stock/entries/${e}/reverse`, { note: '' }); assert.equal(r.status, 409); assert.match(r.text, /세트/); assert.deepEqual(await have(), [1, 29, 33]);
});

test('거부: 잘못된 구성과 권한, 창고', async () => {
  assert.equal((await define({ part_2: String(I['T-NOTE']) })).status, 400, '같은 품목 두 번'); assert.equal((await define({ part_2: String(I['T-SET']) })).status, 400, '자기 자신'); assert.equal((await define({ part_2: '', need_2: '' })).status, 400, '한 가지뿐'); assert.equal((await define({ need_2: '0' })).status, 400); assert.equal((await define({}, lee)).status, 403); await define(); assert.equal((await define()).status, 409); assert.equal((await define({ item: String(I['T-SET2']), part_2: String(I['T-SET']) })).status, 400, '세트 안의 세트'); assert.equal((await define({ item: String(I['T-NOTE']), part_1: String(I['T-SET2']), part_2: String(I['T-PEN']) })).status, 400, '구성품은 세트가 될 수 없다');
  assert.equal((await build(1, {}, lee)).status, 403); assert.equal((await build(0)).status, 400); assert.equal((await build(1, { warehouse: String(R.wh[AY]) })).status, 409, '그 창고에는 없다'); await lab.sql('UPDATE items SET stopped_at = now() WHERE id = $1', [I['T-PEN']]); assert.equal((await build(1)).status, 409);
});

test('경계: 구성은 바꿀 수 없고, 재고와 묶음이 맞고, 감사 기록에 까닭이 없다', async () => {
  await define(); await assert.rejects(lab.sql('UPDATE bundle_parts SET qty = 9')); await assert.rejects(lab.sql('DELETE FROM bundle_parts')); await assert.rejects(lab.sql('INSERT INTO bundle_parts(bundle_item_id, part_item_id, qty) VALUES ($1, $2, 1)', [I['T-SET'], I['T-SET2']]), undefined, '나중에 더할 수도 없다'); await build(4); await undo(await last(), '까닭글자'); const off = await lab.sql(`SELECT * FROM (SELECT item_id, warehouse_id, sum(qty) AS q FROM stock_entries GROUP BY 1, 2) e FULL JOIN (SELECT l.item_id, l.warehouse_id, sum(l.qty - coalesce(u.n, 0)) AS q FROM stock_lots l LEFT JOIN (SELECT lot_id, sum(qty) AS n FROM lot_uses GROUP BY 1) u ON u.lot_id = l.id GROUP BY 1, 2) x USING (item_id, warehouse_id) WHERE coalesce(e.q, 0) <> coalesce(x.q, 0)`); assert.deepEqual(off, []); assert.equal(Number((await row(`SELECT count(*) AS n FROM audit_events WHERE detail::text LIKE '%까닭글자%'`)).n), 0);
});
