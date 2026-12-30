// 34편 확인: 판매마다 받을 돈이 하나 생기고, 취소와 반품이 그만큼 줄이며, 지난 것은 날짜로 센다.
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
const dues = (html) => [...html.matchAll(/<tr[^>]*data-due="(\d+)"[^>]*>/g)].map((m) => ({ id: Number(m[1]), balance: num(m[0], 'balance'), late: num(m[0], 'days-late'), on: m[0].match(/data-due-on="([\d-]+)"/)?.[1] }));
const partnerRow = (html, name) => { const tr = html.match(new RegExp(`<tr[^>]*data-partner="${r.partner[name]}"[^>]*>`))?.[0] ?? ''; return { balance: num(tr, 'balance'), late: num(tr, 'late') }; };
const saleOf = async (shipment) => (await lab.sql(`SELECT id::int AS id FROM sales WHERE shipment_id = $1 AND kind = 'sale'`, [shipment]))[0]?.id;
const rootOf = async (sale) => (await lab.sql(`SELECT id::int AS id, amount::int, tax::int, total::int, to_char(due_on, 'YYYY-MM-DD') AS due_on, to_char(on_day, 'YYYY-MM-DD') AS on_day FROM dues WHERE sale_id = $1`, [sale]))[0];
const left = async (root) => (await lab.sql('SELECT coalesce(sum(total), 0)::int AS n FROM dues WHERE id = $1 OR root_id = $1', [root]))[0].n;
const shipped = async (partner, qty, price, on = 0) => {
  const d = await day(lab, on);
  const id = idOf((await order(lab, lee, partner, [['PEN-BK', qty, price]], { on: d })).location);
  assert.equal((await ship(lab, moon, id, { 'PEN-BK': qty }, { on: d })).status, 302);
  return { order: id, shipment: (await lab.sql('SELECT max(id)::int AS id FROM shipments'))[0].id };
};
const recordSale = async (shipment) => { await yoon.get('/sales'); const res = await yoon.post('/sales', { shipment: String(shipment) }); assert.equal(res.status, 302); return saleOf(shipment); };
const takeBack = async (shipment, qty) => {
  const page = (await moon.get(`/shipments/${shipment}/return`)).text;
  return moon.post(`/shipments/${shipment}/returns`, { ...hiddenFields(page), on: await day(lab, 0), qty_1: String(qty), reason: '포장이 찢어짐' });
};
const opening = async (who, f) => { await who.get('/dues/new'); return who.post('/dues', { partner: String(r.partner['가람문구']), on: await day(lab, -40), total: '110000', due_on: await day(lab, -10), note: '지난 외상', ...f }); };

test('정상: 처음 받을 돈이 거래처마다 모이고, 지난 것만 따로 센다', async () => {
  const html = (await lee.get('/dues')).text;
  assert.deepEqual(partnerRow(html, '가람문구'), { balance: 330000, late: 330000 });
  assert.deepEqual(partnerRow(html, '나래디자인'), { balance: 242000, late: 154000 });
  assert.equal(num(html, 'total-balance'), 572000);
  assert.equal(num(html, 'total-late'), 484000);
  assert.deepEqual(dues(html).map((d) => d.late), [15, 3, 0], '받을 날이 이른 것부터');
  const late = (await lee.get(`/dues?late=1&partner=${r.partner['나래디자인']}`)).text;
  assert.deepEqual(dues(late).map((d) => d.balance), [154000]);
  assert.equal(num(late, 'total-balance'), 154000);
  assert.match(main(html), /사내 확인용/);
});

test('핵심: 판매로 적으면 부가세를 더한 받을 돈이 하나 생긴다', async () => {
  const first = (await lab.sql('SELECT id::int AS id FROM shipments ORDER BY id LIMIT 1'))[0].id;
  const d = await rootOf(await recordSale(first));
  assert.deepEqual([d.amount, d.tax, d.total], [1295000, 129500, 1424500]);
  assert.equal(d.due_on, await day(lab, -3 + 30));
  const s = await shipped('나래디자인', 3, 703);
  const odd = await rootOf(await recordSale(s.shipment));
  assert.deepEqual([odd.amount, odd.tax, odd.total], [2109, 210, 2319], '원 아래 버림');
  const html = (await lee.get(`/dues/${odd.id}`)).text;
  assert.match(main(html), /2,109/); assert.match(main(html), /2,319/);
});

test('핵심: 나눠서 반품해도 다 돌아오면 정확히 0원이다', async () => {
  const s = await shipped('가람문구', 3, 705);
  const root = await rootOf(await recordSale(s.shipment));
  assert.equal(root.total, 2115 + 211);
  assert.equal((await takeBack(s.shipment, 1)).status, 302);
  assert.equal(await left(root.id), 1410 + 141);
  assert.equal((await takeBack(s.shipment, 1)).status, 302);
  assert.equal(await left(root.id), 705 + 70);
  assert.equal((await takeBack(s.shipment, 1)).status, 302);
  assert.equal(await left(root.id), 0);
  assert.ok(!dues((await lee.get('/dues')).text).some((d) => d.id === root.id), '0원이면 목록에서 빠진다');
  const child = (await lab.sql('SELECT id::int AS id FROM dues WHERE root_id = $1 LIMIT 1', [root.id]))[0].id;
  assert.match((await lee.get(`/dues/${child}`)).location ?? '', new RegExp(`/dues/${root.id}$`));
});

test('핵심: 적기 전에 돌아온 물건도 받을 돈에서 빠진다', async () => {
  const s = await shipped('가람문구', 4, 700);
  assert.equal((await takeBack(s.shipment, 1)).status, 302);
  const root = await rootOf(await recordSale(s.shipment));
  assert.equal(root.total, 3080);
  assert.equal(await left(root.id), 2310);
});

test('경계: 받을 날 당일은 지난 것이 아니고, 다음 날부터 지난 것이다', async () => {
  for (const [n, late] of [[0, 0], [-1, 1]]) {
    const res = await opening(choi, { due_on: await day(lab, n), total: '1000' });
    assert.equal(res.status, 302);
    const id = (await lab.sql('SELECT max(id)::int AS id FROM dues'))[0].id;
    assert.equal(dues((await lee.get('/dues')).text).find((d) => d.id === id).late, late, String(n));
    assert.equal(dues((await lee.get('/dues?late=1')).text).some((d) => d.id === id), late === 1);
  }
});

test('정상: 합계는 줄을 모두 더한 값과 같다', async () => {
  const html = (await yoon.get('/dues')).text;
  const rows = dues(html);
  const sum = (a) => a.reduce((n, x) => n + x.balance, 0);
  assert.equal(num(html, 'total-balance'), sum(rows));
  assert.equal(num(html, 'total-late'), sum(rows.filter((x) => x.late > 0)));
  const [{ n }] = await lab.sql('SELECT sum(total)::int AS n FROM dues');
  assert.equal(sum(rows), n, '화면과 표의 합');
});

test('경계: 처음 받을 돈의 금액·날짜·거래처', async () => {
  const count = async () => (await lab.sql('SELECT count(*)::int AS n FROM dues'))[0].n;
  const n = await count();
  for (const f of [{ total: '0' }, { total: '-1' }, { total: '1.5' }, { total: '' }, { note: '  ' }, { on: await day(lab, 1), due_on: await day(lab, 5) },
    { due_on: await day(lab, -41) }, { on: '2027-02-30' }, { partner: '999999' }, { partner: String(r.partner['다온종이']) }]) {
    assert.equal((await opening(choi, f)).status, 400, JSON.stringify(f));
  }
  assert.equal(await count(), n);
  for (const q of ['partner=abc', 'partner=999999']) assert.equal((await lee.get(`/dues?${q}`)).status, 400, q);
  assert.equal((await lee.get('/dues/999999')).status, 404);
});

test('핵심: 잘못 적은 판매를 줄인 정정은 돌려줄 돈으로 따로 보인다', async () => {
  const [{ prev, n }] = await lab.sql(`SELECT to_char(m - interval '1 month', 'YYYY-MM') AS prev, (SELECT (extract(year FROM x) * 12 + extract(month FROM x))::int FROM (SELECT age(m, date_trunc('month', min(on_day))) AS x FROM stock_entries) t) AS n
    FROM (SELECT date_trunc('month', now() AT TIME ZONE 'Asia/Seoul') AS m) y`);
  for (let i = n; i >= 1; i -= 1) {
    const [{ m }] = await lab.sql(`SELECT to_char(date_trunc('month', now() AT TIME ZONE 'Asia/Seoul') - $1::int * interval '1 month', 'YYYY-MM') AS m`, [i]);
    await yoon.get('/closing'); assert.equal((await yoon.post('/closing', { month: m })).status, 302, m);
  }
  const before0 = (await lee.get('/dues')).text;
  await choi.get('/corrections/new?kind=sale_wrong');
  assert.equal((await choi.post('/corrections', { kind: 'sale_wrong', original_on: `${prev}-15`, partner: String(r.partner['가람문구']), amount: '-505', reason: '단가를 잘못 봄', evidence_no: 'W-1' })).status, 302);
  const html = (await lee.get('/dues')).text;
  assert.equal(num(html, 'total-credit'), num(before0, 'total-credit') + 555, '세금은 크기로 버린 다음 부호를 붙인다');
  assert.equal(num(html, 'total-balance'), num(before0, 'total-balance'));
  assert.equal(partnerRow(html, '가람문구').balance, partnerRow(before0, '가람문구').balance);
  assert.match(main(html), /돌려줄 돈/);
});

test('권한: 보는 것은 영업팀과 경영지원팀, 처음 받을 돈은 경영지원팀', async () => {
  assert.equal((await jung.get('/dues')).status, 403);
  assert.equal((await opening(lee, {})).status, 403);
  await jung.get('/');
  assert.equal((await jung.post('/dues', { total: '1' })).status, 403);
  assert.doesNotMatch((await jung.get('/')).text, /href="\/dues"/);
});

test('DB: 받을 돈 없는 판매는 저장되지 않고, 줄은 바뀌지 않는다', async () => {
  for (const q of ['UPDATE dues SET total = 1', 'DELETE FROM dues']) await assert.rejects(lab.sql(q), undefined, q);
  const [{ n }] = await lab.sql('SELECT count(*)::int AS n FROM sales a WHERE NOT EXISTS (SELECT 1 FROM dues d WHERE d.sale_id = a.id)');
  assert.equal(n, 0);
  const s = await shipped('가람문구', 1, 700);
  await assert.rejects(lab.sql(`WITH a AS (INSERT INTO sales(kind, shipment_id, order_id, partner_id, partner_name, sold_on, amount, created_by)
    SELECT 'sale', s.id, o.id, o.partner_id, o.partner_name, s.shipped_on, 700, s.confirmed_by FROM shipments s JOIN sales_orders o ON o.id = s.order_id WHERE s.id = $1 RETURNING id)
    INSERT INTO sale_lines(sale_id, order_line_id, item_id, item_name, unit, qty, unit_price, amount)
    SELECT a.id, l.id, l.item_id, l.item_name, l.unit, 1, 700, 700 FROM a, sales_order_lines l WHERE l.order_id = $2`, [s.shipment, s.order]), /받을 돈/);
  assert.equal(await saleOf(s.shipment), undefined);
});

test('기록: 처음 받을 돈의 금액과 메모를 남기지 않는다', async () => {
  const rows = await lab.sql(`SELECT detail::text AS d FROM audit_events WHERE action = 'due.opening'`);
  assert.ok(rows.length >= 2);
  for (const x of rows) assert.doesNotMatch(x.d, /지난 외상|1000/);
});
