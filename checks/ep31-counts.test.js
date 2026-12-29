// 31편 확인: 세기 전에는 화면 수량을 보여 주지 않고, 승인되면 센 수량이 아니라 차이만큼 반영한다.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startLab } from './helper.js';
import { main } from './approvals-helper.js';
import { HQ, AY, refs, day, stock, idOf, order, ship } from './orders-helper.js';

let lab, r, lee, moon, yoon;
before(async () => { lab = await startLab(); r = await refs(lab); [lee, moon, yoon] = [await lab.as('lee'), await lab.as('moon'), await lab.as('yoon')]; });
after(async () => { await lab.stop(); });

const start = async (warehouse = HQ) => { await moon.get('/counts'); return moon.post('/counts', { warehouse: String(r.wh[warehouse]) }); };
const write = async (who, n, code, counted, reason = '') => { await who.get(`/counts/${n}`); return who.post(`/counts/${n}/lines`, { item: String(r.item[code]), counted: String(counted), reason }); };
const does = async (who, n, what, fields = {}) => { await who.get(`/counts/${n}`); return who.post(`/counts/${n}/${what}`, fields); };
const status = async (n) => (await lab.sql('SELECT status FROM stock_counts WHERE id = $1', [n]))[0].status;
const row = (html, code) => main(html).match(new RegExp(`<tr[^>]*data-count-item="${code}"[\\s\\S]*?</tr>`))?.[0];
const n = (tr, k) => Number(tr.match(new RegExp(`data-${k}="(-?\\d+)"`))[1]);
const fresh = async (warehouse = HQ) => { const s = await start(warehouse); assert.equal(s.status, 302); return idOf(s.location); };

test('핵심: 세기 전에는 화면 수량이 HTML 어디에도 없다', async () => {
  const c = await fresh();
  const moveQty = 7913;   // 다른 곳에 나올 리 없는 수
  await moon.get('/stock/new');
  assert.equal((await moon.post('/stock', { item: String(r.item['FILE-CL']), warehouse: String(r.wh[HQ]), kind: 'in', qty: String(moveQty), on: await day(lab, 0), note: '큰 입고' })).status, 302);
  const book = await stock(lab, 'FILE-CL');
  const re = new RegExp(`${book}|${book.toLocaleString('ko-KR')}`);
  assert.doesNotMatch((await moon.get(`/counts/${c}`)).text, re);
  assert.doesNotMatch((await yoon.get(`/counts/${c}`)).text, re);
  assert.equal((await write(moon, c, 'FILE-CL', book - 1, '한 개 찢어짐')).status, 302);
  const tr = row((await moon.get(`/counts/${c}`)).text, 'FILE-CL');
  assert.deepEqual([n(tr, 'book'), n(tr, 'counted'), n(tr, 'diff')], [book, book - 1, -1]);
  await does(moon, c, 'cancel');
  assert.equal(await stock(lab, 'FILE-CL'), book, '그만하면 아무것도 바뀌지 않는다');
});

test('핵심: 센 뒤에 물건이 나가도, 차이만큼만 반영된다', async () => {
  const c = await fresh();
  const book = await stock(lab, 'PEN-BK');
  await write(moon, c, 'PEN-BK', book - 2, '두 자루가 없음');
  const o = idOf((await order(lab, lee, '가람문구', [['PEN-BK', 10, 700]])).location);
  assert.equal((await ship(lab, moon, o, { 'PEN-BK': 10 })).status, 302);
  assert.equal((await does(moon, c, 'submit')).status, 302);
  assert.equal(await stock(lab, 'PEN-BK'), book - 10, '승인 전에는 그대로');
  const toner = await stock(lab, 'TONER-01');
  const res = await Promise.all([does(yoon, c, 'approve'), does(yoon, c, 'approve')]);
  assert.deepEqual(res.map((x) => x.status).sort(), [302, 409]);
  assert.equal(await stock(lab, 'PEN-BK'), book - 12);
  assert.equal(await stock(lab, 'TONER-01'), toner, '안 센 품목은 그대로');
  assert.equal(await status(c), 'approved');
});

test('경계: 차이가 있으면 이유가 있어야 하고, 없으면 재고 줄이 생기지 않는다', async () => {
  const c = await fresh();
  assert.equal((await does(moon, c, 'submit')).status, 409, '하나도 안 셈');
  const [pen, toner] = [await stock(lab, 'PEN-BK'), await stock(lab, 'TONER-01')];
  await write(moon, c, 'PEN-BK', pen);
  await write(moon, c, 'TONER-01', toner + 1);
  assert.equal((await does(moon, c, 'submit')).status, 409);
  assert.equal((await does(moon, c, 'reasons', { item: String(r.item['TONER-01']), reason: '선반 뒤에서 찾음' })).status, 302);
  assert.equal((await does(moon, c, 'submit')).status, 302);
  assert.equal((await write(moon, c, 'PEN-BK', 1, '늦음')).status, 409, '승인 요청한 뒤에는 못 고친다');
  await does(yoon, c, 'approve');
  const rows = await lab.sql(`SELECT i.code, e.qty, e.note FROM stock_entries e JOIN items i ON i.id = e.item_id WHERE e.count_id = $1`, [c]);
  assert.deepEqual(rows, [{ code: 'TONER-01', qty: 1, note: '선반 뒤에서 찾음' }]);
  for (const q of ['-1', '1.5', '', '열']) { const d = await fresh(AY); assert.equal((await write(moon, d, 'PAPER-A4', q)).status, 400, q); await does(moon, d, 'cancel'); }
});

test('정상: 반려하면 다시 센다', async () => {
  const c = await fresh();
  await write(moon, c, 'PEN-BK', 0, '하나도 없음');
  await does(moon, c, 'submit');
  assert.equal((await does(yoon, c, 'reject', { note: '' })).status, 400);
  assert.equal((await does(yoon, c, 'reject', { note: '안쪽 상자도 봐 주세요' })).status, 302);
  assert.equal(await status(c), 'counting');
  assert.match((await moon.get(`/counts/${c}`)).text, /안쪽 상자도 봐 주세요/);
  const book = await stock(lab, 'PEN-BK');
  assert.equal((await write(moon, c, 'PEN-BK', book)).status, 302);
  await does(moon, c, 'cancel');
});

test('핵심: 자기가 센 조사는 승인할 수 없다', async () => {
  await lab.sql(`INSERT INTO user_roles(user_id, role) SELECT id, 'count_approver' FROM users WHERE username = 'moon'`);
  const both = await lab.as('moon');
  const c = await fresh();
  await write(both, c, 'PEN-BK', 1, '확인용');
  await does(both, c, 'submit');
  assert.equal((await does(both, c, 'approve')).status, 403);
  assert.equal((await does(lee, c, 'approve')).status, 403);
  assert.equal(await status(c), 'submitted');
  await does(yoon, c, 'reject', { note: '다시' });
  await does(both, c, 'cancel');
});

test('핵심: 승인하는 순간 0 아래가 되면 전체가 막힌다', async () => {
  const c = await fresh();
  const [pen, toner] = [await stock(lab, 'PEN-BK'), await stock(lab, 'TONER-01')];
  await write(moon, c, 'PEN-BK', pen - 1, '한 자루');
  await write(moon, c, 'TONER-01', 0, '빈 상자뿐');
  const o = idOf((await order(lab, lee, '가람문구', [['TONER-01', 1, 60000]])).location);
  assert.equal((await ship(lab, moon, o, { 'TONER-01': 1 })).status, 302);
  await does(moon, c, 'submit');
  const res = await does(yoon, c, 'approve');
  assert.equal(res.status, 409);
  assert.match(main(res.text), /토너/);
  assert.deepEqual([await stock(lab, 'PEN-BK'), await stock(lab, 'TONER-01')], [pen, toner - 1]);
  await does(yoon, c, 'reject', { note: '다시 세 주세요' });
  await does(moon, c, 'cancel');
});

test('권한과 경계: 창고마다 하나, 재고 담당만 센다', async () => {
  await moon.get('/counts');
  const res = await Promise.all([0, 1, 2].map(() => moon.post('/counts', { warehouse: String(r.wh[AY]) })));
  assert.deepEqual(res.map((x) => x.status).sort(), [302, 409, 409]);
  const c = idOf(res.find((x) => x.status === 302).location);
  assert.equal((await lee.get(`/counts/${c}`)).status, 403);
  assert.equal((await lee.post('/counts', { warehouse: String(r.wh[HQ]) })).status, 403);
  assert.equal((await write(yoon, c, 'PAPER-A4', 1, '승인자는 세지 않는다')).status, 403);
  await does(moon, c, 'cancel');
});

test('DB: 끝난 조사는 바뀌지 않고, 재고 줄은 차이와 같다', async () => {
  const off = await lab.sql(`SELECT 1 FROM stock_count_lines l JOIN stock_counts c ON c.id = l.count_id LEFT JOIN stock_entries e ON e.count_id = c.id AND e.item_id = l.item_id
    WHERE c.status = 'approved' AND coalesce(e.qty, 0) <> coalesce(l.counted_qty - l.book_qty, 0)`);
  assert.equal(off.length, 0);
  await assert.rejects(lab.sql(`UPDATE stock_count_lines SET counted_qty = 0 WHERE count_id IN (SELECT id FROM stock_counts WHERE status = 'approved')`));
});
