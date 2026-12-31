// 83편 확인: 같은 것끼리 묶인 주문표와 각자 낼 돈이 맞고, 안 고른 사람은 주문에 넣지 않는다.
import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { startLab } from './helper.js';
import { main, ids, hiddenFields } from './approvals-helper.js';
import { day, idOf } from './orders-helper.js';

let lab, id, C, P;
const N = ['lee', 'kim', 'seo', 'park', 'jung'];
const row = async (sql, p) => (await lab.sql(sql, p))[0];
const q = (n) => row('SELECT * FROM drink_rounds WHERE id = $1', [n]);
const at = async (d, t = '15:00') => `${await day(lab, d)}T${t}`;
const make = async (f = {}, who = C.lee) => { const h = hiddenFields((await who.get('/drinks/new')).text); const r = await who.post('/drinks', { ...h, title: '오후 커피', closes_at: await at(2), menu: '아메리카노, 3000\n카페라떼, 4000', large_extra: '500', people: N.map((u) => id[u]).join(','), ...f }); return r.status === 302 ? idOf(r.location) : r.status; };
const menu = async (n) => Object.fromEntries((await lab.sql('SELECT id, name FROM drink_menu WHERE round_id = $1', [n])).map((r) => [r.name, String(r.id)]));
const pick = async (who, n, name, temp, size = 'regular') => who.post(`/drinks/${n}/choose`, name ? { choice: 'drink', menu_id: (await menu(n))[name], temp, size } : { choice: 'none' });
const act = async (who, n, what, f = {}) => { await who.get('/drinks'); return who.post(`/drinks/${n}/${what}`, { rev: String((await q(n)).rev), ...f }); };
const page = async (n, who = C.lee) => main((await who.get(`/drinks/${n}`)).text);
const lines = (t) => [...t.matchAll(/<tr[^>]*data-line="(\d+)"[^>]*>/g)].map((m) => ({ line: Number(m[1]), temp: m[0].match(/data-temp="(\w+)"/)[1], count: Number(m[0].match(/data-count="(\d+)"/)[1]) }));
const person = (t, u) => t.match(new RegExp(`<tr[^>]*data-person="${id[u]}"[^>]*>`))?.[0] ?? '';
const total = (t) => Number(t.match(/data-total="(\d+)"/)[1]);
const home = async (u, n) => new RegExp(`data-todo="drink-${n}"`).test(main((await C[u].get('/')).text));

beforeEach(async () => { lab = await startLab(); id = await ids(lab); P = await import('../src/drinks.js'); C = {}; for (const u of [...N, 'moon']) C[u] = await lab.as(u); });
afterEach(async () => { await lab?.stop(); });

test('핵심: 온도가 다르면 다른 줄이고, 크게가 섞여 있으면 보인다', async () => {
  const s = P.orderSheet([{ line_no: 1, name: '아메리카노', temp: 'ice', size: 'regular', price: 3000 }, { line_no: 1, name: '아메리카노', temp: 'ice', size: 'large', price: 3500 }, { line_no: 1, name: '아메리카노', temp: 'hot', size: 'regular', price: 3000 }]);
  assert.deepEqual(s.map((x) => [x.line_no, x.temp, x.count, x.large, x.amount]), [[1, 'ice', 2, 1, 6500], [1, 'hot', 1, 0, 3000]]);
  const n = await make(); await pick(C.lee, n, '아메리카노', 'ice'); await pick(C.kim, n, '아메리카노', 'ice', 'large'); await pick(C.seo, n, '아메리카노', 'hot'); await pick(C.park, n, '카페라떼', 'hot'); const t = await page(n); assert.deepEqual(lines(t).map((x) => [x.line, x.temp, x.count]), [[1, 'ice', 2], [1, 'hot', 1], [2, 'hot', 1]]); assert.match(t, /크게 1잔/); assert.equal(total(t), 3000 + 3500 + 3000 + 4000); assert.match(person(t, 'kim'), /data-amount="3500"/); assert.match(t, /data-copy/);
});

test('핵심: 안 마심과 아직 안 고름은 다르고, 둘 다 주문표에 없다', async () => {
  const n = await make(); assert.equal(await home('kim', n), true); await pick(C.lee, n, '아메리카노', 'ice'); assert.equal((await pick(C.kim, n)).status, 302); const t = await page(n); assert.match(person(t, 'kim'), /data-choice="none"/); assert.match(person(t, 'seo'), /data-choice="wait"/); assert.match(person(t, 'seo'), /data-amount="0"/); assert.equal(lines(t).reduce((a, x) => a + x.count, 0), 1); assert.equal(await home('kim', n), false); assert.equal(await home('seo', n), true);
});

test('핵심: 마감 전에는 자기 것을 바꾸고 마지막 것 하나만 남는다', async () => {
  const n = await make(); await pick(C.kim, n, '아메리카노', 'ice'); await pick(C.kim, n, '카페라떼', 'hot', 'large'); const t = await page(n); assert.deepEqual(lines(t).map((x) => [x.line, x.temp, x.count]), [[2, 'hot', 1]]); assert.equal(total(t), 4500);
  const other = await make({ title: '다른 것' }); assert.equal((await C.kim.post(`/drinks/${n}/choose`, { choice: 'drink', menu_id: (await menu(other))['아메리카노'], temp: 'ice', size: 'regular' })).status, 400, '다른 모음의 메뉴'); for (const f of [{ temp: 'warm' }, { size: 'tall' }, { menu_id: '' }]) assert.equal((await C.kim.post(`/drinks/${n}/choose`, { choice: 'drink', menu_id: (await menu(n))['아메리카노'], temp: 'ice', size: 'regular', ...f })).status, 400);
});

test('핵심: 마감하면 못 고르고, 바꾸면 까닭과 함께 차수가 오른다', async () => {
  const n = await make(); await pick(C.kim, n, '아메리카노', 'ice'); assert.equal((await act(C.kim, n, 'close')).status, 403); assert.equal((await act(C.lee, n, 'close')).status, 302); let x = await q(n); assert.equal(x.status, 'closed'); assert.equal(Number(x.version), 1); assert.equal((await pick(C.kim, n, '카페라떼', 'hot')).status, 409);
  const f = { user_id: String(id.kim), choice: 'drink', menu_id: (await menu(n))['카페라떼'], temp: 'ice', size: 'regular' }; assert.equal((await act(C.lee, n, 'change', { ...f, reason: ' ' })).status, 400); assert.equal((await act(C.lee, n, 'change', { ...f, reason: '품절' })).status, 302); x = await q(n); assert.equal(Number(x.version), 2); assert.match(await page(n), /data-version="2"/); assert.equal(await home('kim', n), true); assert.equal((await C.kim.post(`/drinks/${n}/seen`)).status, 302); assert.equal(await home('kim', n), false);
});

test('경계: 마감하는 때가 지나면 누르지 않아도 마감이고, 주문했으면 아무것도 못 바꾼다', async () => {
  const n = await make(); await pick(C.kim, n, '아메리카노', 'ice'); await lab.sql(`UPDATE drink_rounds SET closes_at = now() - interval '1 minute' WHERE id = $1`, [n]); assert.equal((await pick(C.seo, n, '아메리카노', 'ice')).status, 409); assert.match(main((await C.kim.get('/drinks')).text), new RegExp(`<tr[^>]*data-drink="${n}"[^>]*data-status="closed"`)); assert.equal(await home('lee', n), true, '모으는 사람이 주문할 차례');
  assert.equal((await act(C.lee, n, 'ordered')).status, 302); assert.equal((await q(n)).status, 'ordered'); assert.equal((await act(C.lee, n, 'change', { user_id: String(id.kim), choice: 'none', reason: '품절' })).status, 409); assert.equal((await act(C.lee, n, 'cancel', { reason: '취소' })).status, 409); assert.equal(await home('lee', n), false);
});

test('거부: 답할 사람이 아니면 없는 주소이고, 마감 전에는 모으는 사람도 남의 것을 못 바꾼다', async () => {
  const n = await make(); assert.equal((await C.moon.get(`/drinks/${n}`)).status, 404); assert.equal((await C.moon.post(`/drinks/${n}/choose`, { choice: 'none' })).status, 404); assert.equal((await act(C.lee, n, 'change', { user_id: String(id.kim), choice: 'none', reason: '대신' })).status, 409); assert.equal((await act(C.kim, n, 'cancel', { reason: '취소' })).status, 403); assert.equal((await act(C.lee, n, 'cancel', { reason: '비가 와서' })).status, 302); assert.equal((await pick(C.kim, n)).status, 409);
});

test('경계: 메뉴와 값, 때가 틀리면 400', async () => {
  for (const f of [{ menu: '' }, { menu: '아메리카노' }, { menu: '아메리카노, 50' }, { menu: '아메리카노, 3000\n아메리카노, 3500' }, { large_extra: '6000' }, { large_extra: '-1' }, { title: ' ' }, { people: '99999' }]) assert.equal(await make(f), 400, JSON.stringify(f)); assert.equal(await make({ closes_at: await at(-1) }), 400); assert.equal(await make({ closes_at: await at(9) }), 400);
  const n = await make({ people: String(id.kim) }); assert.match(person(await page(n), 'lee'), /data-choice="wait"/, '모으는 사람은 저절로 들어간다'); await assert.rejects(lab.sql('UPDATE drink_menu SET price = 1')); await assert.rejects(lab.sql('DELETE FROM drink_menu'));
});

test('경계: 두 번 눌러도 한 건, 옛 화면이면 409, 동시에 골라도 모두 남는다', async () => {
  const h = hiddenFields((await C.lee.get('/drinks/new')).text), f = { ...h, title: '제목글자', closes_at: await at(1), menu: '유자차, 4500', large_extra: '0', people: N.map((u) => id[u]).join(',') }; const r = await Promise.all([1, 2].map(() => C.lee.post('/drinks', f))); assert.ok(r.every((x) => x.status === 302)); assert.equal(r[0].location, r[1].location); const n = idOf(r[0].location);
  const s = await Promise.all(N.map((u) => pick(C[u], n, '유자차', 'hot'))); assert.ok(s.every((x) => x.status === 302)); const t = await page(n); assert.deepEqual(lines(t).map((x) => x.count), [5]); assert.equal(total(t), 22500); assert.equal((await act(C.lee, n, 'close', { rev: '99' })).status, 409); assert.equal(Number((await row(`SELECT count(*) AS n FROM audit_events WHERE detail::text ~ '제목글자|유자차'`)).n), 0);
});
