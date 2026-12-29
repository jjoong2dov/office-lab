// 25편 확인: 거래가 있는 품목은 지워지지 않고, 사용을 멈추면 새 거래에서만 빠진다.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startLab } from './helper.js';
import { main } from './approvals-helper.js';

let lab;
before(async () => { lab = await startLab(); });
after(async () => { await lab.stop(); });

const item = async (code) => (await lab.sql('SELECT id::int AS id, code, name, unit, stopped_at FROM items WHERE code = $1', [code]))[0];
const wh = async (name) => (await lab.sql('SELECT id::int AS id FROM warehouses WHERE name = $1', [name]))[0].id;
const day = async (n) => (await lab.sql(`SELECT to_char((now() AT TIME ZONE 'Asia/Seoul')::date + $1::int, 'YYYY-MM-DD') AS d`, [n]))[0].d;
const post = async (who, path, fields = {}) => { await who.get('/items'); return who.post(path, fields); };
const opening = async (who, code, warehouse, qty, extra = {}) => post(who, '/items/opening', { item: String((await item(code)).id), warehouse: String(await wh(warehouse)), qty: String(qty), on: await day(0), ...extra });
const row = (html, code) => main(html).match(new RegExp(`<tr[^>]*data-item="${code}"[\\s\\S]*?</tr>`))?.[0];
const qty = (tr, name) => Number(tr.match(new RegExp(`data-qty="${name}"[^>]*>([\\s\\S]*?)</td>`))[1].replace(/<[^>]*>/g, '').replace(/[^\d-]/g, ''));

test('정상: 목록에 창고별 수량이 나오고, 찾을 수 있다', async () => {
  const lee = await lab.as('lee');
  const html = (await lee.get('/items')).text;
  // 화면의 숫자를 DB 의 합과 견준다. 처음 재고는 40 과 25 다.
  const sum = async (w) => (await lab.sql('SELECT sum(qty)::int AS n FROM stock_entries WHERE item_id = $1 AND warehouse_id = $2', [(await item('PAPER-A4')).id, await wh(w)]))[0].n;
  for (const w of ['본사 창고', '안양 창고']) assert.equal(qty(row(html, 'PAPER-A4'), w), await sum(w), w);
  const open = await lab.sql(`SELECT e.qty FROM stock_entries e JOIN items i ON i.id = e.item_id WHERE i.code = 'PAPER-A4' AND e.kind = 'opening' ORDER BY e.warehouse_id`);
  assert.deepEqual(open.map((e) => e.qty), [40, 25]);
  const found = (await lee.get(`/items?q=${encodeURIComponent('볼펜')}`)).text;
  assert.ok(row(found, 'PEN-BK'));
  assert.equal(row(found, 'PAPER-A4'), undefined);
});

test('핵심: 거래가 있는 품목은 지울 수 없고, 거래가 없으면 지울 수 있다', async () => {
  const moon = await lab.as('moon');
  const [toner, stapler] = [await item('TONER-01'), await item('STAPLER')];
  assert.equal((await post(moon, `/items/${toner.id}/delete`)).status, 409);
  assert.ok(await item('TONER-01'));
  assert.equal((await post(moon, `/items/${stapler.id}/delete`)).status, 302);
  assert.equal(await item('STAPLER'), undefined);
});

test('핵심: 사용을 멈추면 새 거래에서 빠지고, 지난 기록은 그대로 보인다', async () => {
  const [moon, lee] = [await lab.as('moon'), await lab.as('lee')];
  const it = await item('FILE-CL');
  assert.match((await moon.get('/items/opening')).text, /클리어 파일/);
  assert.equal((await post(moon, `/items/${it.id}/stop`)).status, 302);
  assert.doesNotMatch(main((await moon.get('/items/opening')).text), /클리어 파일/);
  assert.equal((await opening(moon, 'FILE-CL', '안양 창고', 5)).status, 409, '주소로 직접 보내도 막힌다');
  assert.match(row((await lee.get('/items')).text, 'FILE-CL'), /사용 중지/);
  assert.match(main((await lee.get(`/items/${it.id}`)).text), /120/);
  assert.equal((await post(moon, `/items/${it.id}/resume`)).status, 302);
  assert.equal((await opening(moon, 'FILE-CL', '안양 창고', 5)).status, 302);
});

test('핵심: 이름을 바꿔도 지난 거래에는 그때 이름이 남는다', async () => {
  const moon = await lab.as('moon');
  const it = await item('TONER-01');
  assert.equal((await post(moon, `/items/${it.id}`, { code: it.code, name: '토너 카트리지(검정)', unit: it.unit })).status, 302);
  assert.equal((await opening(moon, 'TONER-01', '안양 창고', 2)).status, 302);
  const names = (await lab.sql('SELECT item_name FROM stock_entries WHERE item_id = $1 ORDER BY id', [it.id])).map((r) => r.item_name);
  assert.deepEqual([names[0], names.at(-1), new Set(names).size], ['토너 카트리지', '토너 카트리지(검정)', 2]);
});

test('경계: 거래가 있으면 코드와 단위는 바꿀 수 없다 (DB 에서도)', async () => {
  const moon = await lab.as('moon');
  const it = await item('PEN-BK');
  assert.equal((await post(moon, `/items/${it.id}`, { code: 'PEN-01', name: it.name, unit: it.unit })).status, 409);
  assert.equal((await post(moon, `/items/${it.id}`, { code: it.code, name: it.name, unit: '상자' })).status, 409);
  await assert.rejects(lab.sql(`UPDATE items SET unit = '상자' WHERE id = $1`, [it.id]));
  const made = await post(moon, '/items', { code: 'TAPE-18', name: '테이프', unit: '개' });
  assert.equal(made.status, 302);
  const tape = await item('TAPE-18');
  assert.equal((await post(moon, `/items/${tape.id}`, { code: 'TAPE-24', name: '넓은 테이프', unit: '묶음' })).status, 302, '거래가 없으면 다 바꾼다');
});

test('핵심: 처음 재고는 품목·창고마다 한 번이고, 동시에 와도 하나만 들어간다', async () => {
  const moon = await lab.as('moon');
  assert.equal((await opening(moon, 'PAPER-A4', '본사 창고', 99)).status, 409);
  const f = { item: String((await item('PEN-BK')).id), warehouse: String(await wh('안양 창고')), qty: '50', on: await day(0) };
  await moon.get('/items/opening');
  const res = await Promise.all([0, 1, 2, 3].map(() => moon.post('/items/opening', f)));
  assert.deepEqual(res.map((r) => r.status).sort(), [302, 409, 409, 409]);
  assert.equal(qty(row((await moon.get('/items')).text, 'PEN-BK'), '안양 창고'), 50);
});

test('경계: 수량·날짜·코드가 틀리면 400 이고 아무것도 남지 않는다', async () => {
  const moon = await lab.as('moon');
  const n = async () => Number((await lab.sql('SELECT count(*) AS n FROM stock_entries'))[0].n);
  await post(moon, '/items', { code: 'CLIP', name: '클립', unit: '통' });
  const start = await n();
  for (const q of ['-1', '1.5', '', '한개', '99999999999']) assert.equal((await opening(moon, 'CLIP', '본사 창고', q)).status, 400, `수량 ${q}`);
  assert.equal((await opening(moon, 'CLIP', '본사 창고', 3, { on: await day(1) })).status, 400, '앞으로 올 날');
  assert.equal((await opening(moon, 'CLIP', '본사 창고', 3, { on: '2027-02-30' })).status, 400);
  assert.equal(await n(), start);
  assert.equal((await opening(moon, 'CLIP', '본사 창고', 0)).status, 302, '0 은 넣을 수 있다');
  for (const code of ['a', 'clip-1', '클립', 'X'.repeat(21)]) assert.equal((await post(moon, '/items', { code, name: '시험', unit: '개' })).status, 400, code);
  assert.equal((await post(moon, '/items', { code: 'CLIP', name: '다른 클립', unit: '개' })).status, 409, '같은 코드');
});

test('권한: 재고 담당이 아니면 아무것도 바꿀 수 없다', async () => {
  const it = await item('PAPER-A4');
  for (const name of ['lee', 'yoon', 'choi']) {
    const who = await lab.as(name);
    assert.equal((await who.get('/items')).status, 200);
    assert.equal((await post(who, '/items', { code: `NEW-${name.toUpperCase()}`, name: '새 품목', unit: '개' })).status, 403);
    for (const a of ['', '/stop', '/delete']) assert.equal((await post(who, `/items/${it.id}${a}`, { code: it.code, name: '바꿈', unit: it.unit })).status, 403, `${name} ${a}`);
    assert.equal((await opening(who, 'PAPER-A4', '안양 창고', 1)).status, 403);
    assert.equal((await post(who, '/partners', { name: `새 거래처 ${name}`, kind: 'customer' })).status, 403);
    assert.doesNotMatch(main((await who.get(`/items/${it.id}`)).text), new RegExp(`action="/items/${it.id}/(stop|delete)"`));
  }
});

test('정상: 거래처도 만들고, 사용을 멈추고, 거래가 없으면 지운다', async () => {
  const moon = await lab.as('moon');
  assert.equal((await post(moon, '/partners', { name: '라온상사', kind: 'both' })).status, 302);
  const [p] = await lab.sql(`SELECT id::int AS id FROM partners WHERE name = '라온상사'`);
  assert.equal((await post(moon, '/partners', { name: '라온상사', kind: 'customer' })).status, 409);
  assert.equal((await post(moon, '/partners', { name: '마루', kind: 'friend' })).status, 400);
  assert.equal((await post(moon, `/partners/${p.id}/stop`)).status, 302);
  assert.match(main((await moon.get('/partners')).text), /라온상사[\s\S]*사용 중지/);
  assert.equal((await post(moon, `/partners/${p.id}/delete`)).status, 302);
});

test('DB: 재고 기록은 고치거나 지울 수 없다', async () => {
  for (const q of ['UPDATE stock_entries SET qty = 1', 'DELETE FROM stock_entries', 'TRUNCATE stock_entries', 'DELETE FROM items']) await assert.rejects(lab.sql(q), undefined, q);
});

test('기록: 이름을 남기지 않는다', async () => {
  const rows = await lab.sql(`SELECT action, detail::text AS d FROM audit_events WHERE action LIKE 'item.%' OR action LIKE 'partner.%' OR action = 'stock.opening'`);
  assert.ok(new Set(rows.map((r) => r.action)).size >= 6);
  for (const r of rows) assert.doesNotMatch(r.d, /[가-힣]/, r.action);
});
