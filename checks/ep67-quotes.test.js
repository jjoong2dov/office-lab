// 67편 확인: 보낸 견적은 굳고, 고치면 다음 차수가 된다. 금액은 정한 순서로만 계산한다.
import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { startLab } from './helper.js';
import { main, ids, hiddenFields } from './approvals-helper.js';
import { refs, day, idOf } from './orders-helper.js';

let lab, id, R, lee, seo, yoon, jung, calc;
const row = async (sql, p) => (await lab.sql(sql, p))[0];
const V = (q, ver) => row(`SELECT *, id::int AS id, supply::int AS supply, tax::int AS tax, total::int AS total FROM quote_versions WHERE quote_id = $1 AND ver = $2`, [q, ver]);
const body = async (lines, f = {}) => { const o = { partner: String(R.partner['가람문구']), valid_until: await day(lab, 14), discount: '0', words: '', ...f }; lines.forEach(([c, q, p], i) => Object.assign(o, { [`item_${i + 1}`]: String(R.item[c]), [`qty_${i + 1}`]: String(q), [`price_${i + 1}`]: String(p) })); return o; };
const make = async (who, lines, f) => { const h = hiddenFields((await who.get('/quotes/new')).text); const r = await who.post('/quotes', { ...h, ...await body(lines, f) }); return r.status === 302 ? idOf(r.location) : r.status; };
const act = async (who, q, what, ver, f = {}) => { await who.get(`/quotes/${q}`); const v = await V(q, ver); return who.post(`/quotes/${q}/${what}`, { ver: String(ver), rev: String(v?.rev ?? 1), ...(what === 'send' ? { sent_on: await day(lab, 0) } : {}), ...f }); };
const edit = async (who, q, ver, lines, f) => { await who.get(`/quotes/${q}/edit?ver=${ver}`); return who.post(`/quotes/${q}/edit`, { ver: String(ver), rev: String((await V(q, ver)).rev), ...await body(lines, f) }); };
const A4 = [['PAPER-A4', 10, 21000]];

beforeEach(async () => { lab = await startLab(); id = await ids(lab); R = await refs(lab); calc = (await import('../src/quote-calc.js')).quoteTotals; [lee, seo, yoon, jung] = await Promise.all(['lee', 'seo', 'yoon', 'jung'].map((u) => lab.as(u))); });
afterEach(async () => { await lab?.stop(); });

test('핵심: 할인한 단가부터 원 아래를 버리고 곱한다', () => {
  const t = calc({ discount: 7, lines: [{ qty: 3, listPrice: 705 }, { qty: 1, listPrice: 9999 }] });
  assert.deepEqual(t.lines, [{ unitPrice: 655, amount: 1965 }, { unitPrice: 9299, amount: 9299 }]); assert.equal(t.supply, 11264); assert.equal(t.tax, 1126); assert.equal(t.total, 12390);
  assert.equal(calc({ discount: 29, lines: [{ qty: 1, listPrice: 100 }] }).lines[0].unitPrice, 71, '소수로 계산하면 70이 나올 수 있다');
});

test('핵심: 고쳐서 다시 보내면 2차가 되고, 1차는 그때 값 그대로다', async () => {
  const q = await make(lee, A4); assert.equal((await act(lee, q, 'send', 1)).status, 302); const one = await V(q, 1); assert.equal(one.status, 'sent'); assert.equal(one.total, 231000);
  assert.equal((await act(lee, q, 'revise', 1)).status, 302); assert.equal((await V(q, 1)).status, 'sent', '2차를 보낼 때까지는 1차가 지금 견적이다');
  assert.equal((await edit(lee, q, 2, [['PAPER-A4', 10, 20000]])).status, 302); assert.equal((await act(lee, q, 'send', 2)).status, 302);
  const a = await V(q, 1), b = await V(q, 2); assert.equal(a.status, 'replaced'); assert.equal(a.total, 231000); assert.equal(b.status, 'sent'); assert.equal(b.total, 220000);
  assert.match(main((await lee.get(`/quotes/${q}?ver=1`)).text), /data-total="231000"/); assert.match(main((await lee.get(`/quotes/${q}`)).text), /data-ver="2"/); assert.match((await lee.get(`/quotes/${q}/print?ver=1`)).text, /새 차수가 있습니다/);
  assert.match(main((await lee.get(`/quotes/${q}/compare?a=1&b=2`)).text), /data-diff="1"/);
});

test('핵심: 보낸 뒤에 품목 이름이 바뀌어도 옛 견적은 그대로다. DB 에서도 못 고친다', async () => {
  const q = await make(lee, A4); await act(lee, q, 'send', 1); const v = await V(q, 1); await lab.sql(`UPDATE items SET name = '바뀐 이름' WHERE code = 'PAPER-A4'`);
  const t = main((await lee.get(`/quotes/${q}`)).text); assert.match(t, /복사용지 A4/); assert.doesNotMatch(t, /바뀐 이름/);
  for (const s of ['UPDATE quote_versions SET total = 1 WHERE id = $1', `UPDATE quote_versions SET status = 'draft' WHERE id = $1`, 'UPDATE quote_lines SET qty = 1 WHERE version_id = $1', 'DELETE FROM quote_lines WHERE version_id = $1', `UPDATE quote_versions SET status = 'replaced', total = 1 WHERE id = $1`, 'INSERT INTO quote_lines(version_id, line_no, item_id, item_name, unit, qty, list_price, unit_price, amount) SELECT version_id, 5, (SELECT max(id) FROM items), item_name, unit, 1, 1, 1, 1 FROM quote_lines WHERE version_id = $1']) await assert.rejects(lab.sql(s, [v.id]), s);
  assert.equal((await edit(lee, q, 1, A4)).status, 409);
});

test('핵심: 할인이 10% 를 넘으면 부서장이 확인해야 보낼 수 있고, 고치면 확인이 없어진다', async () => {
  const q = await make(lee, A4, { discount: '15' }); assert.equal((await act(lee, q, 'send', 1)).status, 409); assert.equal((await act(lee, q, 'ask', 1)).status, 302);
  assert.equal((await act(lee, q, 'approve', 1)).status, 403); assert.equal((await act(seo, q, 'approve', 1)).status, 302); assert.equal((await V(q, 1)).status, 'approved');
  assert.equal((await edit(lee, q, 1, A4, { discount: '20' })).status, 302); const v = await V(q, 1); assert.equal(v.status, 'draft'); assert.equal(v.approved_by, null); assert.equal((await act(lee, q, 'send', 1)).status, 409);
  await act(lee, q, 'ask', 1); assert.equal((await act(seo, q, 'back', 1, { reason: ' ' })).status, 400); assert.equal((await act(seo, q, 'back', 1, { reason: '15까지만' })).status, 302); assert.equal((await V(q, 1)).status, 'draft');
  const own = await make(seo, A4, { discount: '15' }); await act(seo, own, 'ask', 1); assert.equal((await act(seo, own, 'approve', 1)).status, 403, '자기 견적');
});

test('경계: 할인 10% 는 확인 없이, 11% 는 확인이 있어야', async () => {
  assert.equal((await act(lee, await make(lee, A4, { discount: '10' }), 'send', 1)).status, 302); assert.equal((await act(lee, await make(lee, A4, { discount: '11' }), 'send', 1)).status, 409);
});

test('거부: 다른 부서는 없는 주소, 경영지원팀은 보기만', async () => {
  const q = await make(lee, A4); assert.equal((await jung.get(`/quotes/${q}`)).status, 404); assert.equal((await jung.get('/quotes')).status, 404); assert.equal((await jung.get(`/quotes/${q}/print?ver=1`)).status, 404);
  assert.equal((await yoon.get(`/quotes/${q}`)).status, 200); assert.equal((await act(yoon, q, 'send', 1)).status, 403); assert.equal((await V(q, 1)).status, 'draft');
});

test('경계: 틀린 칸은 저장되지 않는다. 공급처에는 견적을 낼 수 없다', async () => {
  for (const f of [{ discount: '31' }, { discount: '-1' }, { discount: '1.5' }, { valid_until: await day(lab, -1) }, { valid_until: await day(lab, 91) }, { partner: String(R.partner['다온종이']) }]) assert.equal(await make(lee, A4, f), 400, JSON.stringify(f));
  assert.equal(await make(lee, []), 400); assert.equal(await make(lee, [['PEN-BK', 1, 1]], { discount: '30' }), 400, '할인한 단가가 0원'); assert.equal(Number((await row('SELECT count(*) AS n FROM quotes')).n), 0);
});

test('경계: 두 번 눌러도 견적은 하나, 고쳐서 다시도 하나. 옛 화면이면 409', async () => {
  const h = hiddenFields((await lee.get('/quotes/new')).text), f = { ...h, ...await body(A4) }; const r = await Promise.all([1, 2].map(() => lee.post('/quotes', f))); assert.ok(r.every((x) => x.status === 302)); assert.equal(Number((await row('SELECT count(*) AS n FROM quotes')).n), 1);
  const q = idOf(r[0].location); assert.equal((await act(lee, q, 'send', 1, { rev: '99' })).status, 409); await act(lee, q, 'send', 1); const one = { ver: '1', rev: String((await V(q, 1)).rev) }; const s = await Promise.all([1, 2].map(() => lee.post(`/quotes/${q}/revise`, one))); assert.ok(s.some((x) => x.status === 302)); assert.ok(s.every((x) => [302, 409].includes(x.status)));
  assert.equal(Number((await row('SELECT count(*) AS n FROM quote_versions WHERE quote_id = $1', [q])).n), 2); assert.equal(Number((await row(`SELECT count(*) AS n FROM audit_events WHERE action LIKE 'quote.%' AND detail::text ~ 'discount|total|231000'`)).n), 0);
});
