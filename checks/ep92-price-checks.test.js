// 92편 확인: 배송비와 부가세까지 더해 견주고, 모르는 것을 0원으로 치지 않는다.
import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { startLab } from './helper.js';
import { main, ids, hiddenFields } from './approvals-helper.js';
import { day, idOf } from './orders-helper.js';

const row = async (sql, p) => (await lab.sql(sql, p))[0];
const has = (html, ...want) => (html.match(/<\w+[^>]*>/g) ?? []).some((t) => want.every((w) => t.includes(w)));
let lab, kim, moon, lee, T;
const q = (n) => row('SELECT * FROM price_checks WHERE id = $1', [n]);
const make = async (who = lee, f = {}) => { const h = hiddenFields((await who.get('/price-checks/new')).text); const r = await who.post('/price-checks', { ...h, title: '복사용지', spec: 'A4 80g', qty: '10', need_on: await day(lab, 5), ...f }); return r.status === 302 ? idOf(r.location) : r.status; };
const act = async (who, n, what, f = {}) => who.post(`/price-checks/${n}/${what}`, { rev: String((await q(n)).rev), ...f });
const quote = async (n, f = {}, who = lee) => act(who, n, 'quotes', { vendor: '가온상회', unit_price: '9000', shipping: '0', vat_mode: 'included', vat: '', arrives_on: '', seen_on: await day(lab, 0), ...f });
const page = async (n) => main((await lee.get(`/price-checks/${n}`)).text);
const qid = async (n, vendor) => (await row('SELECT id::int AS id FROM price_quotes WHERE check_id = $1 AND vendor = $2', [n, vendor])).id;

beforeEach(async () => { lab = await startLab(); T = await import('../src/price-checks.js'); [kim, moon, lee] = await Promise.all(['kim', 'moon', 'lee'].map((u) => lab.as(u))); });

test('핵심: 총액은 배송비와 따로 붙는 부가세까지 더하고, 모르면 모름이다', () => {
  const Q = (f) => ({ id: 1, unit_price: 9000, shipping: 0, vat_mode: 'included', vat: null, arrives_on: null, ...f }); assert.equal(T.quoteTotal(Q({}), 10), 90000); assert.equal(T.quoteTotal(Q({ shipping: 15000, vat_mode: 'extra', vat: 10500 }), 10), 115500); assert.equal(T.quoteTotal(Q({ shipping: null }), 10), null);
});

test('핵심: 총액이 작은 순서이고, 모르는 것은 맨 아래다', () => {
  const Q = (id, unit_price, shipping, arrives_on) => ({ id, unit_price, shipping, vat_mode: 'included', vat: null, arrives_on }); const o = { qty: 10, need_on: '2027-03-10' };
  assert.deepEqual(T.rankQuotes([Q(1, 9000, 15000, '2027-03-12'), Q(2, 10000, 0, '2027-03-12'), Q(3, 100, null, '2027-03-02')], o), [{ id: 2, total: 100000, on_time: false }, { id: 1, total: 105000, on_time: false }, { id: 3, total: null, on_time: true }]); assert.deepEqual(T.rankQuotes([Q(5, 10000, 0, null), Q(6, 10000, 0, '2027-03-10'), Q(7, 10000, 0, '2027-03-09')], o).map((x) => [x.id, x.on_time]), [[7, true], [6, true], [5, null]]);
});

test('핵심: 화면이 같은 순서로 보이고, 단가가 싼 것과 총액이 작은 것을 나눠 적는다', async () => {
  const n = await make(); assert.equal((await quote(n, { vendor: '가온상회', unit_price: '9000', shipping: '15000' })).status, 302); await quote(n, { vendor: '나래상사', unit_price: '10000', arrives_on: await day(lab, 8) }); await quote(n, { vendor: '라온유통', unit_price: '9500', shipping: '' });
  const h = await page(n); assert.ok(has(h, `data-quote="${await qid(n, '나래상사')}"`, 'data-rank="1"', 'data-total="100000"', 'data-on-time="0"')); assert.ok(has(h, `data-quote="${await qid(n, '가온상회')}"`, 'data-rank="2"', 'data-total="105000"')); assert.ok(has(h, `data-quote="${await qid(n, '라온유통')}"`, 'data-rank="3"', 'data-total=""')); const tr = async (v) => h.match(new RegExp(`<tr[^>]*data-quote="${await qid(n, v)}"[\\s\\S]*?</tr>`))[0]; assert.match(await tr('가온상회'), /단가가 제일 쌈/); assert.doesNotMatch(await tr('가온상회'), /총액이 제일 작음/); assert.match(await tr('나래상사'), /총액이 제일 작음/);
});

test('핵심: 고르면 끝나고, 총액을 모르는 것은 고를 수 없다', async () => {
  const n = await make(); await quote(n, { vendor: '라온유통', shipping: '' }); await quote(n, { vendor: '나래상사' }); const bad = String(await qid(n, '라온유통')), ok = String(await qid(n, '나래상사'));
  assert.equal((await act(lee, n, 'pick', { quote_id: bad, reason: '쌈' })).status, 409); assert.equal((await act(lee, n, 'pick', { quote_id: ok, reason: ' ' })).status, 400); assert.equal((await act(lee, n, 'pick', { quote_id: ok, reason: '날짜가 맞음' })).status, 302); const c = await q(n); assert.equal(c.status, 'picked'); assert.equal(Number(c.picked_id), Number(ok)); assert.equal((await quote(n, { vendor: '다솜문구' })).status, 409); assert.equal((await act(lee, n, 'cancel')).status, 409); await assert.rejects(lab.sql('UPDATE price_quotes SET unit_price = 1 WHERE check_id = $1', [n])); await assert.rejects(lab.sql('DELETE FROM price_quotes WHERE check_id = $1', [n]));
});

test('경계: 따로 붙는 부가세를 비우면 저장하지 않고, 틀린 값은 400', async () => {
  const n = await make(); for (const f of [{ vat_mode: 'extra', vat: '' }, { vat_mode: 'none' }, { unit_price: '0' }, { shipping: '-1' }, { seen_on: await day(lab, 1) }, { vendor: '' }]) assert.equal((await quote(n, f)).status, 400, JSON.stringify(f)); assert.equal((await quote(n)).status, 302); assert.equal((await quote(n, { vendor: ' 가온상회 ' })).status, 400, '같은 파는 곳'); assert.equal(Number((await row('SELECT count(*) AS n FROM price_quotes')).n), 1); assert.equal(await make(lee, { qty: '0' }), 400);
  const k = await qid(n, '가온상회'); assert.equal((await act(lee, n, `quotes/${k}/edit`, { vendor: '가온상회', unit_price: '8000', shipping: '0', vat_mode: 'extra', vat: '8000', arrives_on: '', seen_on: await day(lab, 0) })).status, 302); assert.match(await page(n), /data-total="88000"/); assert.equal((await act(lee, n, `quotes/${k}/remove`)).status, 302); assert.equal(Number((await row('SELECT count(*) AS n FROM price_quotes')).n), 0);
});

test('거부: 남의 비교는 없는 주소, 경영지원팀은 보기만 한다', async () => {
  const n = await make(); assert.equal((await kim.get(`/price-checks/${n}`)).status, 404); assert.equal((await quote(n, {}, kim)).status, 404); assert.equal((await moon.get(`/price-checks/${n}`)).status, 200); assert.equal((await quote(n, {}, moon)).status, 403); assert.equal((await lee.post(`/price-checks/${n}/cancel`, { rev: String(Number((await q(n)).rev) + 7) })).status, 409); assert.equal((await act(lee, n, 'cancel')).status, 302);
});
afterEach(async () => { await lab?.stop(); });
