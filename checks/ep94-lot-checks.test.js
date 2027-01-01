// 94편 확인: 같은 묶음에서 나간 출하와 거래처를 찾고, 돌아온 것과 남은 것까지 맞는다.
import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { startLab } from './helper.js';
import { main, ids, hiddenFields } from './approvals-helper.js';
import { HQ, refs, day, order, ship, idOf } from './orders-helper.js';

const row = async (sql, p) => (await lab.sql(sql, p))[0];
const has = (html, ...want) => (html.match(/<\w+[^>]*>/g) ?? []).some((t) => want.every((w) => t.includes(w)));
let lab, R, C, lee, moon, yoon, L;
const lot = async (qty) => { await moon.get('/stock/new?kind=in'); assert.equal((await moon.post('/stock', { item: String(C), warehouse: String(R.wh[HQ]), kind: 'in', qty: String(qty), on: await day(lab, 0), note: '확인용' })).status, 302); return (await row('SELECT max(id)::int AS id FROM stock_lots WHERE item_id = $1', [C])).id; };
const out = async (qty) => { await moon.get('/stock/new?kind=out'); assert.equal((await moon.post('/stock', { item: String(C), warehouse: String(R.wh[HQ]), kind: 'out', qty: String(qty), on: await day(lab, 0), note: '버림' })).status, 302); };
const send = async (partner, qty) => { const o = idOf((await order(lab, lee, partner, [['T-CRM', qty, 9000]])).location); assert.equal((await ship(lab, moon, o, { 'T-CRM': qty })).status, 302); return { order: o, id: (await row('SELECT max(id)::int AS id FROM shipments')).id }; };
const cancel = async (s) => { await moon.get(`/orders/${s.order}`); assert.equal((await moon.post(`/shipments/${s.id}/cancel`, { reason: '잘못 보냄' })).status, 302); };
const open = async (n, f = {}, who = moon) => { const h = hiddenFields((await who.get(`/lot-checks?item=${C}`)).text); const r = await who.post('/lot-checks', { ...h, lot_id: String(n), reason: '뚜껑이 새는 것이 있음', ...f }); return r.status === 302 ? idOf(r.location) : r.status; };
const page = async (k) => main((await moon.get(`/lot-checks/${k}`)).text);
const lines = (h) => [...h.matchAll(/<tr[^>]*data-shipment="(\d+)"[^>]*>/g)].map((m) => [Number(m[1]), Number(m[0].match(/data-out="(\d+)"/)[1]), Number(m[0].match(/data-back="(\d+)"/)[1])]).sort((a, b) => a[0] - b[0]);
const top = (h) => { const t = h.match(/<\w+[^>]*data-places="[^>]*>/)[0]; return [Number(t.match(/data-places="(\d+)"/)[1]), Number(t.match(/data-in-stock="(\d+)"/)[1])]; };

beforeEach(async () => { lab = await startLab(); R = await refs(lab); L = await import('../src/lot-checks.js'); [lee, moon, yoon] = await Promise.all(['lee', 'moon', 'yoon'].map((u) => lab.as(u))); C = (await row(`INSERT INTO items(code, name, unit) VALUES ('T-CRM', '확인 크림', '개') RETURNING id::int AS id`)).id; });

test('핵심: 고른 묶음에서 나간 출하만 나온다', async () => {
  const a = await lot(10), b = await lot(10), c = await lot(10); const s1 = await send('가람문구', 8), s2 = await send('나래디자인', 8), s3 = await send('가람문구', 10); assert.deepEqual(L.lotsToCheck([{ id: a, partner_id: null, in_on: '2027-01-01' }, { id: b, partner_id: null, in_on: '2027-01-01' }], b), [{ id: b, why: 'same' }]);
  const k = await open(b), h = await page(k); assert.ok(has(h, `data-lot="${b}"`, 'data-why="same"')); assert.deepEqual(lines(h), [[s2.id, 6, 0], [s3.id, 4, 0]]); assert.deepEqual(top(h), [2, 0]); assert.doesNotMatch(h, new RegExp(`data-shipment="${s1.id}"`)); assert.ok(c > b);
});

test('핵심: 취소해서 돌아온 것은 빼고, 다시 나간 것은 찾는다', async () => {
  const a = await lot(10); const s1 = await send('가람문구', 6); await cancel(s1); const s2 = await send('나래디자인', 7), s3 = await send('나래디자인', 3); const h = await page(await open(a)); assert.deepEqual(lines(h), [[s1.id, 6, 6], [s2.id, 7, 0], [s3.id, 3, 0]]); assert.deepEqual(top(h), [1, 0]);
});

test('핵심: 버린 것과 남은 것까지 들어온 수량과 맞는다', async () => {
  const a = await lot(20); await send('가람문구', 5); await out(3); const h = await page(await open(a)); assert.deepEqual(top(h), [1, 12]); assert.ok(has(h, 'data-in="20"', 'data-net-out="5"', 'data-other-out="3"', 'data-left="12"', 'data-even="1"')); assert.match(h, /출하가 아닌 나감/); assert.doesNotMatch(h, /불량을 받/);
});

test('핵심: 연락한 것이 쌓이고, 끝내면 더 적을 수 없다', async () => {
  const a = await lot(10); const s = await send('가람문구', 4), k = await open(a); const say = (n, note) => moon.post(`/lot-checks/${k}/contacts`, { shipment_id: String(n), note }); await moon.get(`/lot-checks/${k}`); assert.equal((await say(s.id, '')).status, 400); assert.equal((await say(999999, '전화함')).status, 400); assert.equal((await say(s.id, '전화함')).status, 302); assert.equal((await say(s.id, '두 개 새는 것 확인')).status, 302); assert.ok(has(await page(k), `data-shipment="${s.id}"`, 'data-contacted="1"')); assert.equal(Number((await row('SELECT count(*) AS n FROM lot_check_contacts')).n), 2); await assert.rejects(lab.sql('DELETE FROM lot_check_contacts'));
  const rev = String((await row('SELECT rev FROM lot_checks WHERE id = $1', [k])).rev); assert.equal((await moon.post(`/lot-checks/${k}/close`, { rev, note: '모두 바꿔 드림' })).status, 302); assert.equal((await say(s.id, '더 적기')).status, 409); assert.ok(![400, 403, 409].includes(await open(a)), '끝낸 다음에는 다시 올릴 수 있다'); assert.equal(Number((await row('SELECT count(*) AS n FROM lot_checks')).n), 2);
});

test('경계: 안 끝난 것은 묶음마다 하나이고, 돌아온 묶음을 골라도 처음 묶음이다', async () => {
  const a = await lot(10); const s = await send('가람문구', 6); await cancel(s); const back = (await row(`SELECT id::int AS id FROM stock_lots WHERE source = 'back' AND item_id = $1`, [C])).id; const k = await open(back); assert.equal(Number((await row('SELECT lot_id FROM lot_checks WHERE id = $1', [k])).lot_id), a); assert.equal(await open(a), 409); assert.equal(await open(999999), 400); assert.equal(await open(a, { reason: '' }), 400);
});

test('거부: 재고 담당과 경영지원팀만 본다', async () => {
  const a = await lot(5), k = await open(a); assert.equal((await lee.get('/lot-checks')).status, 403); assert.equal((await lee.get(`/lot-checks/${k}`)).status, 404); assert.equal((await yoon.get(`/lot-checks/${k}`)).status, 200); assert.equal((await moon.get('/lot-checks/999999')).status, 404);
});
afterEach(async () => { await lab?.stop(); });
