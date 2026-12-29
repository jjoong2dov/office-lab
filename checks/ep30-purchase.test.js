// 30편 확인: 온 만큼만 재고가 늘고, 발주보다 많이 받지 않는다. 결재가 끝난 발주만 받는다.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startLab } from './helper.js';
import { ids, main, hiddenFields, submitDoc, act } from './approvals-helper.js';
import { HQ, refs, day, stock, order, idOf, ship } from './orders-helper.js';

let lab, id, r, lee, moon, seo, yoon;
before(async () => {
  lab = await startLab(); id = await ids(lab); r = await refs(lab);
  [lee, moon, seo, yoon] = [await lab.as('lee'), await lab.as('moon'), await lab.as('seo'), await lab.as('yoon')];
});
after(async () => { await lab.stop(); });

const values = { field_item_code: 'TONER-01', field_partner: '다온종이', field_qty: '20', field_unit_price: '45000', field_reason: '남은 수량이 적음' };
const request = (over = {}) => submitDoc(lee, id.form.PO_REQ, { title: '토너 발주', ...values, ...over });
const approveAll = async (loc) => { const a = await act(seo, loc, 'approve', { note: '' }); const b = await act(yoon, loc, 'approve', { note: '' }); return [a.status, b.status]; };
const lastPo = async () => (await lab.sql('SELECT * FROM purchase_orders ORDER BY id DESC LIMIT 1'))[0];
const newPo = async (qty, over = {}) => { const d = await request({ field_qty: String(qty), ...over }); assert.deepEqual(await approveAll(d.location), [302, 302]); return Number((await lastPo()).id); };
const po = async (n) => (await lab.sql('SELECT * FROM purchase_orders WHERE id = $1', [n]))[0];
const fields = async (who, n, qty, extra = {}) => ({ ...hiddenFields((await who.get(`/purchases/${n}`)).text), warehouse: String(r.wh[HQ]), on: await day(lab, 0), qty: String(qty), damaged: '0', note: '', ...extra });
const receive = async (who, n, qty, extra = {}) => who.post(`/purchases/${n}/receipts`, await fields(who, n, qty, extra));
const numbers = async (n) => { const html = (await lee.get('/purchases')).text; const tag = html.match(new RegExp(`<tr[^>]*data-po="${(await po(n)).po_no}"[^>]*>`))[0]; return ['ordered', 'received', 'remaining'].map((k) => Number(tag.match(new RegExp(`data-${k}="(-?\\d+)"`))[1])); };

test('핵심: 100상자 시켰는데 95상자가 오면, 5상자가 남아 있다', async () => {
  const [first] = await lab.sql(`SELECT id::int AS id FROM purchase_orders WHERE doc_id IS NULL`);
  const start = await stock(lab, 'PAPER-A4');
  assert.deepEqual(await numbers(first.id), [100, 0, 100]);
  assert.equal((await receive(moon, first.id, 95)).status, 302);
  assert.deepEqual(await numbers(first.id), [100, 95, 5]);
  assert.equal(await stock(lab, 'PAPER-A4'), start + 95);
  assert.equal((await receive(moon, first.id, 6)).status, 409);
  assert.equal((await receive(moon, first.id, 5)).status, 302);
  assert.equal((await po(first.id)).status, 'done');
  assert.equal((await receive(moon, first.id, 1)).status, 409);
});

test('핵심: 결재가 모두 끝나야 발주가 생긴다', async () => {
  const n = async () => (await lab.sql('SELECT count(*)::int AS n FROM purchase_orders'))[0].n;
  const start = await n();
  const d = await request();
  assert.equal(d.status, 302);
  await act(seo, d.location, 'approve', { note: '' });
  assert.equal(await n(), start);
  const s = await stock(lab, 'TONER-01');
  await act(yoon, d.location, 'approve', { note: '' });
  assert.equal(await n(), start + 1);
  assert.equal(await stock(lab, 'TONER-01'), s, '발주만으로는 늘지 않는다');
  const no = await request();
  await act(seo, no.location, 'reject', { note: '지난주에 샀습니다' });
  assert.equal(await n(), start + 1);
});

test('핵심: 승인을 기다리는 사이 거래처를 사용 중지하면, 마지막 승인이 막힌다', async () => {
  const d = await request();
  await act(seo, d.location, 'approve', { note: '' });
  await moon.get('/partners');
  await moon.post(`/partners/${r.partner['다온종이']}/stop`, {});
  assert.equal((await act(yoon, d.location, 'approve', { note: '' })).status, 409);
  assert.equal((await request()).status, 400);
  await moon.post(`/partners/${r.partner['다온종이']}/resume`, {});
  assert.equal((await act(yoon, d.location, 'approve', { note: '' })).status, 302);
});

test('핵심: 동시에 받아도 발주 수량을 넘지 않고, 같은 화면에서 두 번 눌러도 한 번이다', async () => {
  const n = await newPo(10);
  const start = await stock(lab, 'TONER-01');
  const pages = [await fields(moon, n, 7), await fields(moon, n, 7), await fields(moon, n, 7)];
  const res = await Promise.all(pages.map((f) => moon.post(`/purchases/${n}/receipts`, f)));
  assert.deepEqual(res.map((x) => x.status).sort(), [302, 409, 409]);
  const same = await fields(moon, n, 1);
  const twice = await Promise.all([moon.post(`/purchases/${n}/receipts`, same), moon.post(`/purchases/${n}/receipts`, same)]);
  assert.ok(twice.every((x) => x.status === 302));
  assert.equal(await stock(lab, 'TONER-01'), start + 8);
});

test('정상: 상한 물건은 재고에도, 받은 수량에도 넣지 않는다', async () => {
  const n = await newPo(10);
  const start = await stock(lab, 'TONER-01');
  assert.equal((await receive(moon, n, 7, { damaged: '3' })).status, 400, '메모 필수');
  assert.equal((await receive(moon, n, 7, { damaged: '3', note: '상자가 젖음' })).status, 302);
  assert.equal(await stock(lab, 'TONER-01'), start + 7);
  assert.deepEqual(await numbers(n), [10, 7, 3]);
  assert.match(main((await lee.get(`/purchases/${n}`)).text), /상자가 젖음/);
});

test('정상: 나머지를 마무리하면 더 받지 않는다', async () => {
  const n = await newPo(10);
  await receive(moon, n, 8);
  await moon.get(`/purchases/${n}`);
  assert.equal((await moon.post(`/purchases/${n}/close`, { reason: '' })).status, 400);
  assert.equal((await moon.post(`/purchases/${n}/close`, { reason: '단종이라 더 안 온다고 함' })).status, 302);
  assert.equal((await po(n)).status, 'closed');
  assert.equal((await receive(moon, n, 1)).status, 409);
  assert.equal((await moon.post(`/purchases/${n}/close`, { reason: '다시' })).status, 409);
});

test('핵심: 입고를 취소하면 재고와 남은 수량이 돌아가고, 이미 나갔으면 취소되지 않는다', async () => {
  const n = await newPo(10);
  const start = await stock(lab, 'TONER-01');
  await receive(moon, n, 10);
  assert.equal((await po(n)).status, 'done');
  const last = async () => (await lab.sql('SELECT max(id)::int AS id FROM receipts'))[0].id;
  const undo = async (no) => { await moon.get(`/purchases/${n}`); return moon.post(`/receipts/${no}/cancel`, { reason: '다른 발주였음' }); };
  const first = await last();
  assert.equal((await undo(first)).status, 302);
  assert.equal(await stock(lab, 'TONER-01'), start);
  assert.equal((await po(n)).status, 'open');
  assert.deepEqual(await numbers(n), [10, 0, 10]);
  assert.equal((await undo(first)).status, 409);
  await receive(moon, n, 10);
  const all = await stock(lab, 'TONER-01');
  const o = idOf((await order(lab, lee, '가람문구', [['TONER-01', all, 60000]])).location);
  assert.equal((await ship(lab, moon, o, { 'TONER-01': all })).status, 302);
  assert.equal((await undo(await last())).status, 409, '0 아래가 된다');
});

test('경계: 틀린 값은 올릴 수도, 받을 수도 없다', async () => {
  for (const over of [{ field_item_code: 'NONE-1' }, { field_partner: '없는 거래처' }, { field_partner: '가람문구' }, { field_qty: '0' }, { field_qty: '1.5' }, { field_qty: '100001' }, { field_unit_price: '0' }]) {
    assert.equal((await request(over)).status, 400, JSON.stringify(over));
  }
  const n = await newPo(5);
  for (const q of ['-1', '1.5', 'x']) assert.equal((await receive(moon, n, q)).status, 400, q);
  assert.equal((await receive(moon, n, 0)).status, 400, '둘 다 0');
  assert.equal((await receive(moon, n, 1, { on: await day(lab, 1) })).status, 400);
  assert.equal((await receive(moon, n, 1, { on: await day(lab, -1) })).status, 400, '발주보다 이르다');
});

test('권한: 입고는 재고 담당만, 단가는 볼 수 있는 사람만', async () => {
  const n = await newPo(5, { field_unit_price: '45678' });
  assert.equal((await receive(lee, n, 1)).status, 403);
  assert.equal((await lee.post(`/purchases/${n}/close`, { reason: '몰래' })).status, 403);
  const jung = await lab.as('jung');
  assert.doesNotMatch(main((await jung.get(`/purchases/${n}`)).text), /45,?678/);
  // 32편부터 발주 단가는 원가다. 영업팀은 발주 화면에서 못 보고 cost_viewer 는 본다.
  assert.doesNotMatch(main((await lee.get(`/purchases/${n}`)).text), /45,?678/);
  assert.match(main((await yoon.get(`/purchases/${n}`)).text), /45,678/);
});

test('DB: 받은 합이 발주를 넘지 않고, 입고 기록은 바뀌지 않는다', async () => {
  const over = await lab.sql(`SELECT p.id FROM purchase_orders p JOIN receipts x ON x.purchase_order_id = p.id LEFT JOIN receipt_cancels c ON c.receipt_id = x.id WHERE c.receipt_id IS NULL GROUP BY p.id HAVING sum(x.qty) > p.qty`);
  assert.equal(over.length, 0);
  for (const q of ['UPDATE receipts SET qty = 1', 'DELETE FROM receipts', 'DELETE FROM receipt_cancels']) await assert.rejects(lab.sql(q), undefined, q);
});
