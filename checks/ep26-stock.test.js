// 26편 확인: 지금 수량은 기록의 합이고, 동시에 빼도 0 아래로 내려가지 않는다.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startLab } from './helper.js';
import { main } from './approvals-helper.js';
import { runningBalance } from '../src/stock-balance.js';

let lab, W;
before(async () => {
  lab = await startLab();
  W = Object.fromEntries((await lab.sql('SELECT id::int AS id, name FROM warehouses')).map((w) => [w.name, w.id]));
});
after(async () => { await lab.stop(); });

const HQ = '본사 창고', AY = '안양 창고';
const item = async (code) => (await lab.sql('SELECT id::int AS id, code, name, unit, low_at FROM items WHERE code = $1', [code]))[0];
const day = async (n) => (await lab.sql(`SELECT to_char((now() AT TIME ZONE 'Asia/Seoul')::date + $1::int, 'YYYY-MM-DD') AS d`, [n]))[0].d;
const sum = async (code, warehouse = HQ) => (await lab.sql(
  'SELECT coalesce(sum(qty), 0)::int AS n FROM stock_entries e JOIN items i ON i.id = e.item_id WHERE i.code = $1 AND e.warehouse_id = $2', [code, W[warehouse]]))[0].n;
const move = async (who, code, kind, qty, extra = {}) => {
  const it = await item(code);
  await who.get('/stock/new');
  return who.post('/stock', { item: String(it.id), warehouse: String(W[HQ]), kind, qty: String(qty), on: await day(0), note: '확인용', ...extra });
};
const row = (html, code) => main(html).match(new RegExp(`<tr[^>]*data-item="${code}"[\\s\\S]*?</tr>`))?.[0];
const last = async (code) => (await lab.sql('SELECT e.id::int AS id, e.qty, e.reverses_id::int AS reverses_id FROM stock_entries e JOIN items i ON i.id = e.item_id WHERE i.code = $1 ORDER BY e.id DESC LIMIT 1', [code]))[0];
const reverse = async (who, no) => { await who.get('/stock'); return who.post(`/stock/entries/${no}/reverse`, {}); };

test('정상: 남은 수량의 흐름을 손으로 센 값과 견준다', () => {
  const r = runningBalance([{ id: 4, on: '2027-03-10', qty: -4 }, { id: 1, on: '2027-02-01', qty: 8 }, { id: 3, on: '2027-03-06', qty: 5 }, { id: 5, on: '2027-03-06', qty: -2 }, { id: 2, on: '2027-03-01', qty: -3 }]);
  assert.deepEqual(r.map((x) => [x.id, x.balance]), [[1, 8], [2, 5], [3, 10], [5, 8], [4, 4]]);
  assert.deepEqual(runningBalance([]), []);
});

test('정상: 숫자를 누르면 왜 그 숫자인지 나온다', async () => {
  const lee = await lab.as('lee');
  const tr = row((await lee.get('/stock')).text, 'TONER-01');
  assert.match(tr, /data-total="6"/);
  const href = tr.match(new RegExp(`data-qty="${HQ}"[^>]*>\\s*<a href="([^"]+)"`))[1].replace(/&amp;/g, '&');
  const html = main((await lee.get(href)).text);
  assert.match(html, /data-stock="6"/);
  assert.deepEqual([...html.matchAll(/data-balance="(-?\d+)"/g)].map((m) => Number(m[1])), [6, 10, 5, 8]);
  assert.match(html, /2층 복합기 두 대/);
  assert.match(html, /문가영/);
});

test('핵심: 동시에 빼도 있는 만큼만 나간다', async () => {
  const moon = await lab.as('moon');
  await moon.get('/stock/new');
  const f = { item: String((await item('TONER-01')).id), warehouse: String(W[HQ]), kind: 'out', qty: '4', on: await day(0), note: '동시에' };
  const res = await Promise.all([0, 1, 2, 3, 4].map(() => moon.post('/stock', f)));
  assert.deepEqual(res.map((r) => r.status).sort(), [302, 409, 409, 409, 409]);
  assert.equal(await sum('TONER-01'), 2);
  assert.match(main((await moon.post('/stock', f)).text), /2/);
  assert.equal((await move(moon, 'TONER-01', 'out', 2)).status, 302, '남은 만큼 딱 맞게는 된다');
  assert.equal(await sum('TONER-01'), 0);
});

test('핵심: 지난 날짜로 빼도, 그 뒤 어느 날에도 0 아래가 되면 안 된다', async () => {
  const moon = await lab.as('moon');
  // STAPLER: 5일 전 +3, 오늘 +10. 지금은 13 이지만 3일 전에는 3 뿐이다.
  assert.equal((await move(moon, 'STAPLER', 'in', 3, { on: await day(-5) })).status, 302);
  assert.equal((await move(moon, 'STAPLER', 'in', 10)).status, 302);
  assert.equal((await move(moon, 'STAPLER', 'out', 4, { on: await day(-3) })).status, 409);
  assert.equal((await move(moon, 'STAPLER', 'out', 3, { on: await day(-3) })).status, 302);
  assert.equal((await move(moon, 'STAPLER', 'out', 1, { on: await day(-5) })).status, 409, '그날은 되지만 3일 전이 -1 이 된다');
  assert.equal(await sum('STAPLER'), 10);
});

test('핵심: 되돌리기는 반대 줄을 하나 더하고, 한 번만 된다', async () => {
  const moon = await lab.as('moon');
  const before0 = await sum('PEN-BK');
  assert.equal((await move(moon, 'PEN-BK', 'out', 30)).status, 302);
  const wrong = await last('PEN-BK');
  const res = await Promise.all([reverse(moon, wrong.id), reverse(moon, wrong.id)]);
  assert.deepEqual(res.map((r) => r.status).sort(), [302, 409]);
  const back = await last('PEN-BK');
  assert.deepEqual([back.qty, back.reverses_id], [30, wrong.id]);
  assert.equal(await sum('PEN-BK'), before0);
  assert.equal((await reverse(moon, back.id)).status, 409, '되돌린 줄은 다시 되돌리지 않는다');
  const [open] = await lab.sql(`SELECT e.id::int AS id FROM stock_entries e JOIN items i ON i.id = e.item_id WHERE i.code = 'PEN-BK' AND e.kind = 'opening'`);
  assert.equal((await reverse(moon, open.id)).status, 409, '처음 재고');
  assert.equal((await move(moon, 'FILE-CL', 'in', 5)).status, 302);
  const plus = await last('FILE-CL');
  assert.equal((await move(moon, 'FILE-CL', 'out', await sum('FILE-CL'))).status, 302);
  assert.equal((await reverse(moon, plus.id)).status, 409, '이미 나간 것을 되돌리면 0 아래');
});

test('경계: 부족 기준과 같으면 부족이고, 모든 창고를 합해서 본다', async () => {
  const [moon, lee] = [await lab.as('moon'), await lab.as('lee')];
  const it = await item('PAPER-A4');
  const setLow = async (v) => { await moon.get(`/items/${it.id}`); return moon.post(`/items/${it.id}`, { code: it.code, name: it.name, unit: it.unit, low_at: String(v) }); };
  const total = (await sum('PAPER-A4')) + (await sum('PAPER-A4', AY));
  const low = async () => /부족/.test(row((await lee.get('/stock')).text, 'PAPER-A4'));
  assert.equal(await low(), false);
  assert.equal((await setLow(total)).status, 302);
  assert.equal(await low(), true);
  assert.ok(row((await lee.get('/stock?low=1')).text, 'PAPER-A4'));
  await setLow(total - 1);
  assert.equal(await low(), false);
  assert.equal((await setLow(-1)).status, 400);
  await setLow('');
  assert.equal((await item('PAPER-A4')).low_at, null);
});

test('경계: 수량·이유·날짜가 틀리면 400 이고, 사용 중지한 품목은 빼는 것만 된다', async () => {
  const moon = await lab.as('moon');
  for (const q of ['0', '-3', '1.5', '', '열']) assert.equal((await move(moon, 'PEN-BK', 'out', q)).status, 400, `수량 ${q}`);
  assert.equal((await move(moon, 'PEN-BK', 'out', 1, { note: '  ' })).status, 400);
  assert.equal((await move(moon, 'PEN-BK', 'out', 1, { on: await day(1) })).status, 400);
  assert.equal((await move(moon, 'PEN-BK', 'opening', 1)).status, 400);
  const bad = await move(moon, 'PEN-BK', 'out', 0, { note: '쓰던 이유입니다' });
  assert.match(bad.text, /쓰던 이유입니다/);
  const it = await item('PEN-BK');
  await moon.get('/items');
  assert.equal((await moon.post(`/items/${it.id}/stop`, {})).status, 302);
  assert.equal((await move(moon, 'PEN-BK', 'in', 1)).status, 409);
  assert.equal((await move(moon, 'PEN-BK', 'out', 1)).status, 302);
});

test('권한: 재고 담당이 아니면 보기만 한다', async () => {
  const [lee, choi] = [await lab.as('lee'), await lab.as('choi')];
  const e = await last('TONER-01');
  for (const who of [lee, choi]) {
    assert.equal((await who.get('/stock')).status, 200);
    assert.equal((await move(who, 'PAPER-A4', 'out', 1)).status, 403);
    assert.equal((await reverse(who, e.id)).status, 403);
  }
  assert.equal((await lab.anon().get('/stock')).status, 302);
});

test('DB: 부호·이유·되돌리기를 DB 도 지킨다', async () => {
  const it = await item('TONER-01');
  const add = (kind, qty, note, rev = null) => lab.sql(
    `INSERT INTO stock_entries(item_id, warehouse_id, kind, qty, on_day, item_name, note, reverses_id) VALUES ($1, $2, $3, $4, '2027-01-04', '토너', $5, $6)`, [it.id, W[HQ], kind, qty, note, rev]);
  await assert.rejects(add('out', 3, '부호가 반대'));
  await assert.rejects(add('in', -3, '부호가 반대'));
  await assert.rejects(add('in', 3, ''));
  const e = await last('PEN-BK');
  await assert.rejects(add('out', 99, '수량이 다름', e.id));
});

test('기록: 넣고 빼고 되돌린 것이 남고, 이유는 남지 않는다', async () => {
  const rows = await lab.sql(`SELECT action, detail::text AS d FROM audit_events WHERE action IN ('stock.in', 'stock.out', 'stock.reverse')`);
  assert.equal(new Set(rows.map((r) => r.action)).size, 3);
  for (const r of rows) assert.doesNotMatch(r.d, /확인용|동시에/);
});
