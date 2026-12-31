// 77편 확인: 거래처에 약속한 값이 빈칸에만 저절로 들어오고, 사람이 적은 값과 이미 보낸 견적은 바뀌지 않는다.
import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { startLab } from './helper.js';
import { main, hiddenFields } from './approvals-helper.js';
import { refs, day, idOf } from './orders-helper.js';

let lab, R, lee, moon, park, D;
const row = async (sql, p) => (await lab.sql(sql, p))[0];
const deal = async (f = {}, who = lee) => { await who.get('/deals/new'); return who.post('/deals', { partner: String(R.partner['가람문구']), item: String(R.item['PAPER-A4']), price: '19500', starts_on: await day(lab, 0), ends_on: await day(lab, 30), note: '통화로 약속함', ...f }); };
const lastDeal = () => row('SELECT * FROM partner_prices ORDER BY id DESC LIMIT 1');
const list = async () => (await row(`SELECT price::int AS p FROM item_prices WHERE item_id = $1 AND starts_on <= (now() AT TIME ZONE 'Asia/Seoul')::date ORDER BY starts_on DESC LIMIT 1`, [R.item['PAPER-A4']])).p;
const quote = async (f = {}, who = lee, path = '/quotes', from = '/quotes/new') => { const h = hiddenFields((await who.get(from)).text); return who.post(path, { ...h, partner: String(R.partner['가람문구']), valid_until: await day(lab, 14), discount: '0', words: '', item_1: String(R.item['PAPER-A4']), qty_1: '10', price_1: '', ...f }); };
const cell = (r, n = 1) => { const m = main(r.text), i = m.search(new RegExp(`name="price_${n}"`)); const tr = m.slice(m.lastIndexOf('<tr', i), m.indexOf('</tr>', i)); return { from: tr.match(/data-price-from="(\w+)"/)?.[1], value: tr.match(new RegExp(`<input[^>]*name="price_${n}"[^>]*>`))[0].match(/value="([^"]*)"/)?.[1] ?? '' }; };

// 한 태그에 이 속성들이 모두 있나(순서는 상관없다)
const has = (html, ...want) => (html.match(/<\w+[^>]*>/g) ?? []).some((t) => want.every((w) => t.includes(w)));

beforeEach(async () => { lab = await startLab(); R = await refs(lab); D = await import('../src/partner-prices.js'); [lee, moon, park] = await Promise.all(['lee', 'moon', 'park'].map((u) => lab.as(u))); });
afterEach(async () => { await lab?.stop(); });

test('핵심: 약속한 값이 있으면 그것을, 없거나 기간 밖이면 가격표를 고른다', () => {
  const d = { id: 1, price: 19500, starts_on: '2027-01-01', ends_on: '2027-06-30', stopped: false }, c = (day, over = {}, listPrice = 21000) => { const x = D.choosePrice({ listPrice, deals: [{ ...d, ...over }] }, day); return [x.price, x.from]; };
  assert.deepEqual(c('2027-01-01'), [19500, 'deal']); assert.deepEqual(c('2027-06-30'), [19500, 'deal'], '끝나는 날까지'); assert.deepEqual(c('2027-07-01'), [21000, 'list']); assert.deepEqual(c('2026-12-31'), [21000, 'list']); assert.deepEqual(c('2027-03-01', { stopped: true }), [21000, 'list']); assert.deepEqual(c('2027-07-01', {}, null), [null, 'none']);
  assert.equal(D.choosePrice({ listPrice: 21000, deals: [d] }, '2027-02-01').deal.id, 1); assert.equal(D.choosePrice({ listPrice: 21000, deals: [] }, '2027-02-01').deal, null);
});

test('핵심: 견적의 빈 단가에 약속한 값이 들어오고, 다른 거래처에는 가격표가 들어온다', async () => {
  assert.equal((await deal()).status, 302); const before = Number((await row('SELECT count(*) AS n FROM quotes')).n), r = await quote({ fill_prices: '1' }); assert.equal(r.status, 200); assert.deepEqual(cell(r), { from: 'deal', value: '19500' }); assert.equal(Number((await row('SELECT count(*) AS n FROM quotes')).n), before, '저장한 것이 아니다');
  assert.deepEqual(cell(await quote({ fill_prices: '1', partner: String(R.partner['나래디자인']) })), { from: 'list', value: String(await list()) });
});

test('핵심: 사람이 적은 값은 바꾸지 않고, 다르다고 보여 주기만 한다', async () => {
  await deal(); assert.deepEqual(cell(await quote({ fill_prices: '1', price_1: '20000' })), { from: 'typed', value: '20000' }); const r = await quote({ price_1: '20000' }); assert.equal(r.status, 302, '막지 않는다'); assert.match(main((await lee.get(r.location)).text), /data-deal-differs="19500"/);
  const s = await quote({ price_1: '19500' }); assert.doesNotMatch(main((await lee.get(s.location)).text), /data-deal-differs/); assert.equal((await quote({ price_1: '' })).status, 400, '비운 채 저장하면 저절로 채우지 않는다'); assert.match(main((await quote({ fill_prices: '1', discount: '5' })).text), /또 할인/);
});

test('핵심: 이미 보낸 견적은 약속이 바뀌어도 그대로다', async () => {
  const n = idOf((await quote({ price_1: '20000' })).location); const h = hiddenFields((await lee.get(`/quotes/${n}`)).text); assert.equal((await lee.post(`/quotes/${n}/send`, { ...h, ver: '1', rev: '1', sent_on: await day(lab, 0) })).status, 302); await deal(); assert.equal(Number((await row('SELECT l.unit_price FROM quote_lines l JOIN quote_versions v ON v.id = l.version_id WHERE v.quote_id = $1', [n])).unit_price), 20000); assert.doesNotMatch(main((await lee.get(`/quotes/${n}`)).text), /data-deal-differs/);
});

test('경계: 같은 거래처의 같은 품목은 기간이 겹치지 않고, 동시에 넣어도 하나다', async () => {
  const r = await Promise.all([deal(), deal({ price: '19000' })]); assert.deepEqual(r.map((x) => x.status).sort(), [302, 409]); assert.equal((await deal({ starts_on: await day(lab, 30), ends_on: await day(lab, 60) })).status, 409, '끝나는 날도 쓰는 날'); assert.equal((await deal({ starts_on: await day(lab, 31), ends_on: await day(lab, 60) })).status, 302); assert.equal((await deal({ partner: String(R.partner['나래디자인']) })).status, 302);
});

test('경계: 틀린 약속은 고치지 않고 그만 쓴 다음 새로 넣는다', async () => {
  await deal(); const n = (await lastDeal()).id; await lee.get('/deals'); assert.equal((await lee.post(`/deals/${n}/stop`, { reason: ' ' })).status, 400); assert.equal((await lee.post(`/deals/${n}/stop`, { reason: '잘못 적음' })).status, 302); assert.equal((await lee.post(`/deals/${n}/stop`, { reason: '또' })).status, 409); assert.equal(cell(await quote({ fill_prices: '1' })).from, 'list'); assert.equal((await deal({ price: '19000' })).status, 302);
  assert.ok(has(main((await lee.get('/deals?box=all')).text), `data-deal="${n}"`, 'data-state="stopped"')); assert.doesNotMatch(main((await lee.get('/deals')).text), new RegExp(`data-deal="${n}"`)); await assert.rejects(lab.sql('UPDATE partner_prices SET price = 1')); await assert.rejects(lab.sql('DELETE FROM partner_prices'));
});

test('거부: 틀린 날짜와 금액, 공급처, 볼 수 없는 사람', async () => {
  assert.equal((await deal({ ends_on: await day(lab, -1) })).status, 400); assert.equal((await deal({ ends_on: '' })).status, 400); assert.equal((await deal({ ends_on: await day(lab, 367) })).status, 400); assert.equal((await deal({ price: '0' })).status, 400); assert.equal((await deal({ note: ' ' })).status, 400); assert.equal((await deal({ partner: String(R.partner['다온종이']) })).status, 400);
  assert.equal((await park.get('/deals')).status, 404); assert.equal((await moon.get('/deals')).status, 200); assert.equal((await deal({}, moon)).status, 403); assert.equal((await deal({ starts_on: await day(lab, -90) })).status, 302, '이미 한 약속을 옮겨 적는다'); assert.equal(Number((await row(`SELECT count(*) AS n FROM audit_events WHERE detail::text ~ '19500|통화로'`)).n), 0);
});

test('경계: 주문을 직접 넣는 화면도 같은 순서로 채운다', async () => {
  await deal(); const h = hiddenFields((await lee.get('/orders/new')).text), f = { ...h, on: await day(lab, 0), item_1: String(R.item['PAPER-A4']), qty_1: '1', price_1: '', fill_prices: '1' }; assert.equal(cell(await lee.post('/orders', { ...f, partner: String(R.partner['가람문구']) })).value, '19500'); assert.equal(cell(await lee.post('/orders', { ...f, partner: String(R.partner['나래디자인']) })).value, String(await list())); assert.equal(cell(await lee.post('/orders', { ...f, partner: String(R.partner['가람문구']), price_1: '1234' })).value, '1234');
});
