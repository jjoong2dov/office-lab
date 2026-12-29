// 33편 확인: 마감한 달에는 어느 길로도 들어가지 않고, 빠진 것은 이번 달 정정으로 한 번만 들어간다.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startLab } from './helper.js';
import { main } from './approvals-helper.js';
import { HQ, refs, day, stock, idOf, order, ship, shipFields } from './orders-helper.js';

let lab, r, lee, moon, yoon, choi, prev, prevDay;
before(async () => {
  lab = await startLab(); r = await refs(lab);
  [lee, moon, yoon, choi] = [await lab.as('lee'), await lab.as('moon'), await lab.as('yoon'), await lab.as('choi')];
  [{ m: prev, d: prevDay }] = await lab.sql(`SELECT to_char(t, 'YYYY-MM') AS m, to_char(t + 14, 'YYYY-MM-DD') AS d FROM (SELECT (date_trunc('month', now() AT TIME ZONE 'Asia/Seoul') - interval '1 month')::date AS t) x`);
});
after(async () => { await lab.stop(); });

const month = (n) => lab.sql(`SELECT to_char(date_trunc('month', now() AT TIME ZONE 'Asia/Seoul') + $1::int * interval '1 month', 'YYYY-MM') AS m`, [n]).then((x) => x[0].m);
const close = async (who, m) => { await who.get('/closing'); return who.post('/closing', { month: m }); };
const isClosed = async (m) => (await lab.sql(`SELECT count(*)::int AS n FROM month_closes WHERE to_char(month, 'YYYY-MM') = $1`, [m]))[0].n === 1;
const move = async (kind, qty, on) => { await moon.get('/stock/new'); return moon.post('/stock', { item: String(r.item['PEN-BK']), warehouse: String(r.wh[HQ]), kind, qty: String(qty), on, note: '확인용' }); };
const correct = async (who, f) => { await who.get('/corrections/new?kind=stock_out'); return who.post('/corrections', { original_on: prevDay, reason: '전표가 늦게 옴', item: String(r.item['PEN-BK']), warehouse: String(r.wh[HQ]), partner: String(r.partner['가람문구']), ...f }); };
const salesTotal = async (m) => Number((await lab.sql(`SELECT coalesce(sum(amount), 0)::bigint AS n FROM sales WHERE to_char(sold_on, 'YYYY-MM') = $1`, [m]))[0].n);
const recordAll = async () => { for (const s of await lab.sql(`SELECT s.id FROM shipments s WHERE NOT EXISTS (SELECT 1 FROM sales x WHERE x.shipment_id = s.id)`)) { await choi.get('/sales'); await choi.post('/sales', { shipment: String(s.id) }); } };
let lateOrder;

test('핵심: 판매로 적지 않은 출하가 있으면 그 달을 마감할 수 없다', async () => {
  const o = await order(lab, lee, '가람문구', [['PEN-BK', 5, 700]], { on: prevDay });
  assert.equal((await ship(lab, moon, idOf(o.location), { 'PEN-BK': 5 }, { on: prevDay })).status, 302);
  lateOrder = idOf((await order(lab, lee, '가람문구', [['PEN-BK', 5, 700]], { on: prevDay })).location);
  const res = await close(yoon, prev);
  assert.equal(res.status, 409);
  assert.equal(await isClosed(prev), false);
  await recordAll();
});

test('경계: 앞 달부터 차례로만, 이번 달은 마감하지 못한다', async () => {
  assert.equal((await close(yoon, await month(0))).status, 409);
  assert.equal((await close(yoon, await month(1))).status, 409);
  for (const m of ['2027-13', '', '2027-3']) assert.equal((await close(yoon, m)).status, 400, m);
  // 기록이 있는 첫 달부터 지난달까지 차례로 마감한다. 지난달을 먼저 고르면 막힌다.
  const [{ n }] = await lab.sql(`SELECT ((extract(year FROM x) * 12 + extract(month FROM x)))::int AS n FROM (SELECT age(date_trunc('month', now() AT TIME ZONE 'Asia/Seoul'), date_trunc('month', min(on_day))) AS x FROM stock_entries) t`);
  assert.ok(n >= 2, '지지난달부터 기록이 있다');
  assert.equal((await close(yoon, prev)).status, 409, '앞 달이 남아 있다');
  for (let i = n; i >= 2; i -= 1) assert.equal((await close(yoon, await month(-i))).status, 302, `${i}달 전`);
  const res = await Promise.all([close(yoon, prev), close(yoon, prev)]);
  assert.deepEqual(res.map((x) => x.status).sort(), [302, 409]);
  assert.equal(await isClosed(prev), true);
});

test('핵심: 마감한 달의 날짜로는 어느 길로도 들어가지 않는다', async () => {
  const start = await stock(lab, 'PEN-BK');
  const saved = await salesTotal(prev);
  for (const k of ['in', 'out']) {
    const res = await move(k, 1, prevDay);
    assert.equal(res.status, 409, k);
    assert.match(main(res.text), /마감한 달/);
  }
  const f = await shipFields(lab, moon, lateOrder, { 'PEN-BK': 5 }, { on: prevDay });
  assert.equal((await moon.post(`/orders/${lateOrder}/shipments`, f)).status, 409, '출하');
  assert.equal(await stock(lab, 'PEN-BK'), start);
  await assert.rejects(lab.sql(`INSERT INTO stock_entries(item_id, warehouse_id, kind, qty, on_day, item_name, note) VALUES ($1, $2, 'in', 1, $3, '볼펜', '직접')`, [r.item['PEN-BK'], r.wh[HQ], prevDay]), (e) => e.code === 'MC001');
  assert.equal(await salesTotal(prev), saved);
  assert.equal((await move('in', 1, await day(lab, 0))).status, 302, '이번 달은 된다');
});

test('핵심: 빠진 거래는 오늘 날짜의 정정으로 들어가고, 지난달 숫자는 그대로다', async () => {
  const start = await stock(lab, 'PEN-BK');
  const [saved, now0] = [await salesTotal(prev), await month(0)];
  const before0 = await salesTotal(now0);
  assert.equal((await correct(choi, { kind: 'stock_out', qty: '3', evidence_no: 'D-1' })).status, 302);
  assert.equal(await stock(lab, 'PEN-BK'), start - 3);
  assert.equal((await correct(choi, { kind: 'sale_missing', amount: '2100', evidence_no: 'D-1' })).status, 302, '종류가 다르면 같은 근거를 쓸 수 있다');
  assert.equal((await correct(choi, { kind: 'sale_wrong', amount: '-500', evidence_no: 'D-2' })).status, 302);
  assert.equal(await salesTotal(prev), saved);
  assert.equal(await salesTotal(now0), before0 + 1600);
  const e = (await lab.sql(`SELECT to_char(on_day, 'YYYY-MM-DD') AS d FROM stock_entries WHERE kind = 'correction'`)).map((x) => x.d);
  assert.deepEqual(e, [await day(lab, 0)]);
  const html = main((await yoon.get(`/closing/${prev}`)).text);
  assert.match(html, /D-1/);
  assert.ok(html.includes((saved + 1600).toLocaleString('ko-KR')), '정정까지 넣은 합계');
  assert.match((await yoon.get('/closing')).text.match(new RegExp(`<tr[^>]*data-month="${prev}"[\\s\\S]*?</tr>`))[0], /data-drift="0"/);
});

test('핵심: 같은 근거로 두 번 정정하지 못한다', async () => {
  const start = await stock(lab, 'PEN-BK');
  const res = await Promise.all([0, 1, 2].map(() => correct(choi, { kind: 'stock_out', qty: '1', evidence_no: 'D-9' })));
  assert.deepEqual(res.map((x) => x.status).sort(), [302, 409, 409]);
  assert.equal(await stock(lab, 'PEN-BK'), start - 1);
});

test('경계: 정정의 날짜·금액·수량', async () => {
  assert.equal((await correct(choi, { kind: 'stock_out', qty: '1', evidence_no: 'E-1', original_on: await day(lab, 0) })).status, 400, '마감하지 않은 달');
  assert.equal((await correct(choi, { kind: 'stock_out', qty: '0', evidence_no: 'E-2' })).status, 400);
  assert.equal((await correct(choi, { kind: 'stock_out', qty: '999999', evidence_no: 'E-3' })).status, 409, '있는 것보다 많이');
  assert.equal((await correct(choi, { kind: 'sale_missing', amount: '-1', evidence_no: 'E-4' })).status, 400);
  assert.equal((await correct(choi, { kind: 'sale_wrong', amount: '0', evidence_no: 'E-5' })).status, 400);
  assert.equal((await correct(choi, { kind: 'stock_in', qty: '1', evidence_no: ' ' })).status, 400);
  assert.equal((await correct(choi, { kind: 'stock_in', qty: '1', evidence_no: 'E-6', reason: '' })).status, 400);
  assert.equal((await correct(choi, { kind: 'other', qty: '1', evidence_no: 'E-7' })).status, 400);
  assert.equal((await lab.sql(`SELECT count(*)::int AS n FROM corrections WHERE evidence_no LIKE 'E-%'`))[0].n, 0);
});

test('권한: 마감은 마감 담당, 정정은 경영지원팀', async () => {
  for (const who of [lee, moon, choi]) assert.equal((await close(who, await month(0))).status, 403);
  assert.equal((await correct(lee, { kind: 'stock_out', qty: '1', evidence_no: 'F-1' })).status, 403);
  assert.equal((await lee.get('/closing')).status, 403);
});

test('DB: 마감과 정정은 바뀌지 않고, 저장한 수량은 다시 센 값과 같다', async () => {
  for (const q of ['DELETE FROM month_closes', 'UPDATE month_close_stocks SET qty = 0', 'DELETE FROM corrections']) await assert.rejects(lab.sql(q), undefined, q);
  const off = await lab.sql(`SELECT 1 FROM month_close_stocks m WHERE m.qty <> (SELECT coalesce(sum(e.qty), 0) FROM stock_entries e
    WHERE e.item_id = m.item_id AND e.warehouse_id = m.warehouse_id AND e.on_day < (m.month + interval '1 month')::date)`);
  assert.equal(off.length, 0);
});

test('기록: 금액과 근거 번호를 남기지 않는다', async () => {
  const rows = await lab.sql(`SELECT action, detail::text AS d FROM audit_events WHERE action IN ('month.close', 'correction.create')`);
  assert.equal(new Set(rows.map((x) => x.action)).size, 2);
  for (const x of rows) assert.doesNotMatch(x.d, /D-1|D-9|2100/);
});
