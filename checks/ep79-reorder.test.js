// 79편 확인: 오는 중인 것을 더하고도 모자란 것만 다시 주문할 것이고, 결재 중인 요청은 더하지 않고 보여 주기만 한다.
import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { startLab } from './helper.js';
import { main, ids, hiddenFields, submitDoc } from './approvals-helper.js';
import { HQ, refs, day } from './orders-helper.js';

let lab, id, R, lee, moon, choi, yoon, M, seq;
const row = async (sql, p) => (await lab.sql(sql, p))[0];
const item = async (have, low = 10, fill = 30) => {
  const code = `RE-${++seq}`, n = (await row('INSERT INTO items(code, name, unit, low_at, fill_to) VALUES ($1, $2, $3, $4, $5) RETURNING id::int AS id', [code, `확인 ${code}`, '개', low, fill])).id;
  if (have) { await moon.get('/stock/new?kind=in'); assert.equal((await moon.post('/stock', { item: String(n), warehouse: String(R.wh[HQ]), kind: 'in', qty: String(have), on: await day(lab, 0), note: '확인용' })).status, 302); }
  return { code, id: n };
};
const po = async (it, qty, ago = 1) => (await row(`INSERT INTO purchase_orders(po_no, partner_id, partner_name, item_id, item_name, unit, qty, unit_price, ordered_on) VALUES ($1, $2, '다온종이', $3, $4, '개', $5, 7777, $6) RETURNING id::int AS id`, [`PO-T-${++seq}`, R.partner['다온종이'], it.id, it.code, qty, await day(lab, -ago)])).id;
const see = async (it, who = moon) => { const m = main((await who.get('/reorder')).text), tr = m.match(new RegExp(`<tr[^>]*data-reorder="${it.code}"[\\s\\S]*?</tr>`))?.[0]; if (!tr) return null; const g = (k) => tr.match(new RegExp(`data-${k}="([^"]*)"`))[1]; return { state: g('state'), stock: Number(g('stock')), incoming: Number(g('incoming')), qty: g('qty'), tr }; };

beforeEach(async () => { seq = 0; lab = await startLab(); id = await ids(lab); R = await refs(lab); M = await import('../src/reorder.js'); [lee, moon, choi, yoon] = await Promise.all(['lee', 'moon', 'choi', 'yoon'].map((u) => lab.as(u))); });
afterEach(async () => { await lab?.stop(); });

test('핵심: 오는 중을 더해 기준을 넘으면 기다리고, 안 넘으면 다시 주문한다', () => {
  const s = (stock, incoming, low = 10, fill = 30) => { const x = M.reorderState({ stock, low_at: low, fill_to: fill, incoming }); return [x.state, x.qty]; };
  assert.deepEqual(s(11, 0), ['enough', null]); assert.deepEqual(s(10, 0), ['order', 20], '기준과 같으면 부족'); assert.deepEqual(s(4, 0), ['order', 26]); assert.deepEqual(s(4, 7), ['wait', null]); assert.deepEqual(s(4, 6), ['order', 20], '더해도 기준과 같다'); assert.deepEqual(s(4, 0, 10, null), ['order', null]); assert.deepEqual(s(0, 0, null, null), ['enough', null]);
  assert.equal(M.countIncoming([], '2027-01-01'), 0); assert.equal(M.countIncoming([{ remaining: 20, ordered_on: '2026-10-01' }, { remaining: 5, ordered_on: '2026-12-31' }], '2027-01-01'), 25);
});

test('핵심: 화면이 다시 주문할 것과 기다리면 되는 것을 나눈다', async () => {
  const a = await item(4), b = await item(4), c = await item(11), d = await item(4, null, null); const n = await po(b, 20, 5); const x = await see(a), y = await see(b); assert.deepEqual([x.state, x.stock, x.incoming, x.qty], ['order', 4, 0, '26']); assert.deepEqual([y.state, y.incoming, y.qty], ['wait', 20, 'none']); assert.match(y.tr, new RegExp(`data-po="${(await row('SELECT po_no FROM purchase_orders WHERE id = $1', [n])).po_no}"`)); assert.match(y.tr, /5일 전/); assert.equal(await see(c), null); assert.equal(await see(d), null);
});

test('핵심: 일부만 들어오면 안 온 만큼만 오는 중이고, 마무리한 발주는 세지 않는다', async () => {
  const a = await item(2), n = await po(a, 20); const h = hiddenFields((await moon.get(`/purchases/${n}`)).text); assert.equal((await moon.post(`/purchases/${n}/receipts`, { ...h, warehouse: String(R.wh[HQ]), on: await day(lab, 0), qty: '5', damaged: '0', note: '' })).status, 302); const x = await see(a); assert.deepEqual([x.state, x.stock, x.incoming], ['wait', 7, 15]);
  await lab.sql(`UPDATE purchase_orders SET status = 'closed', close_reason = '안 옴', closed_by = $2, closed_at = now() WHERE id = $1`, [n, id.moon]); const y = await see(a); assert.deepEqual([y.state, y.incoming, y.qty], ['order', 0, '23']);
});

test('핵심: 결재 중인 발주 요청은 더하지 않고 보여 주기만 한다', async () => {
  const code = 'PAPER-A4', have = Number((await row('SELECT sum(qty) AS n FROM stock_entries WHERE item_id = $1', [R.item[code]])).n); await lab.sql('UPDATE items SET low_at = $2, fill_to = $3 WHERE id = $1', [R.item[code], have + 100000, have + 200000]);
  const before = await see({ code }), r = await submitDoc(lee, id.form.PO_REQ, { title: '용지 발주', field_item_code: code, field_partner: '다온종이', field_qty: '10', field_unit_price: '15000', field_reason: '떨어짐' });
  assert.equal(r.status, 302, '발주 요청을 올리지 못함'); const after = await see({ code }); assert.equal(after.incoming, before.incoming); assert.equal(after.qty, before.qty); assert.match(after.tr, /결재 중인 발주 요청 1건, 10개/); assert.doesNotMatch(after.tr, /15,000|7,777/);
});

test('경계: 채울 수량은 부족 기준보다 크고, 이 칸 없이 고치면 그대로 둔다', async () => {
  const a = await item(4), save = async (f) => { const h = hiddenFields((await moon.get(`/items/${a.id}`)).text); return moon.post(`/items/${a.id}`, { ...h, code: a.code, name: `확인 ${a.code}`, unit: '개', low_at: '10', ...f }); }; const page = await moon.get(`/items/${a.id}`); assert.equal(page.status, 200, '품목 화면'); assert.match(page.text, /name="fill_to"/);
  assert.equal((await save({ fill_to: '10' })).status, 400); assert.equal((await save({ fill_to: '50' })).status, 302); assert.equal((await row('SELECT fill_to FROM items WHERE id = $1', [a.id])).fill_to, 50); assert.equal((await save({})).status, 302); assert.equal((await row('SELECT fill_to FROM items WHERE id = $1', [a.id])).fill_to, 50); assert.equal((await save({ fill_to: '' })).status, 302); assert.equal((await see(a)).qty, 'none'); await assert.rejects(lab.sql('UPDATE items SET fill_to = 5 WHERE id = $1', [a.id]));
});

test('경계: 발주 요청 쓰기가 채워져 열리고, 틀린 값이면 빈칸이며, 저절로 올라가지 않는다', async () => {
  const a = await item(4), n = async () => Number((await row('SELECT count(*) AS n FROM approval_docs')).n), before = await n(); assert.ok((await see(a)).tr.includes(`item=${a.id}`)); const u = (q) => `/approvals/new?form=${id.form.PO_REQ}&${q}`; const good = await moon.get(u(`item=${a.id}&qty=26`)); assert.equal(good.status, 200); assert.match(main(good.text), /name="field_qty"[^>]*value="26"|value="26"[^>]*name="field_qty"/); for (const q of ['item=99999&qty=26', 'item=x&qty=-1', `item=${a.id}&qty=%3Cb%3E`]) { const r = await moon.get(u(q)); assert.equal(r.status, 200, q); assert.doesNotMatch(main(r.text), /<b>"|value="-1"/); } assert.equal(await n(), before);
});

test('거부: 재고 담당과 경영지원팀만 본다. 매입 단가는 아무에게도 안 보인다', async () => {
  const a = await item(4); await po(a, 1); assert.equal((await lee.get('/reorder')).status, 404); for (const w of [moon, choi, yoon]) { const r = await w.get('/reorder'); assert.equal(r.status, 200); assert.doesNotMatch(main(r.text), /7,?777/); } await lab.sql('UPDATE items SET stopped_at = now() WHERE id = $1', [a.id]); assert.equal(await see(a), null, '사용 중지한 품목');
});
