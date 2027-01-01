// 91편 확인: 쓴 돈과 셈에 넣은 돈을 나눠 세고, 안 정한 줄이 있으면 확정할 수 없다.
import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { startLab } from './helper.js';
import { main, ids, hiddenFields } from './approvals-helper.js';
import { day, idOf } from './orders-helper.js';

const row = async (sql, p) => (await lab.sql(sql, p))[0];
const has = (html, ...want) => (html.match(/<\w+[^>]*>/g) ?? []).some((t) => want.every((w) => t.includes(w)));
let lab, id, lee, kim, moon, yoon, T;
const q = (n) => row('SELECT * FROM trips WHERE id = $1', [n]);
const make = async (who = lee, f = {}) => { const h = hiddenFields((await who.get('/trips/new')).text); const r = await who.post('/trips', { ...h, place: '부산', purpose: '전시회 준비', from_on: await day(lab, -5), to_on: await day(lab, -4), ...f }); return r.status === 302 ? idOf(r.location) : r.status; };
const act = async (who, n, what, f = {}) => who.post(`/trips/${n}/${what}`, { rev: String((await q(n)).rev), ...f });
const cost = async (n, amount, f = {}, who = lee) => act(who, n, 'costs', JSON.parse(JSON.stringify({ spent_on: await day(lab, -5), kind: 'ride', amount: String(amount), note: '', proof: '1', ...f })));
const lines = (n) => lab.sql('SELECT id::int AS id, amount::int AS amount, decision, proof FROM trip_costs WHERE trip_id = $1 ORDER BY id', [n]);
const page = async (who, n) => main((await who.get(`/trips/${n}`)).text);
const ready = async () => { const n = await make(); assert.equal((await act(moon, n, 'advance', { amount: '100000', on: await day(lab, -6) })).status, 302); for (const [a, f] of [[48000, {}], [12000, { kind: 'meal' }], [20000, { proof: undefined }]]) assert.equal((await cost(n, a, f)).status, 302); return n; };

beforeEach(async () => { lab = await startLab(); id = await ids(lab); T = await import('../src/trips.js'); [lee, kim, moon, yoon] = await Promise.all(['lee', 'kim', 'moon', 'yoon'].map((u) => lab.as(u))); });

test('핵심: 돌려줄 돈, 더 받을 돈, 없음을 센다', () => {
  const c = (amount, decision = 'yes', proof = true) => ({ amount, proof, decision }); const S = (advance, ...costs) => T.settle({ advance, costs });
  assert.deepEqual(S(100000, c(48000), c(12000)), { spent: 60000, counted: 60000, held: 0, diff: 40000, way: 'back' }); assert.deepEqual(S(50000, c(48000), c(12000)), { spent: 60000, counted: 60000, held: 0, diff: 10000, way: 'more' }); assert.deepEqual(S(60000, c(60000)), { spent: 60000, counted: 60000, held: 0, diff: 0, way: 'even' });
  assert.deepEqual(S(100000, c(80000), c(20000, 'no', false)), { spent: 100000, counted: 80000, held: 0, diff: 20000, way: 'back' }); assert.deepEqual(S(100000, c(48000, 'wait'), c(12000, 'wait'), c(20000, 'wait', false)), { spent: 80000, counted: 80000, held: 0, diff: 20000, way: 'back' }); assert.deepEqual(S(0), { spent: 0, counted: 0, held: 0, diff: 0, way: 'even' });
});

test('핵심: 안 정한 줄이 있으면 확정할 수 없고, 확정하면 숫자가 남는다', async () => {
  const n = await ready(); assert.match(await page(lee, n), /data-way="back"/); assert.equal((await act(moon, n, 'settle')).status, 409, '내기 전'); assert.equal((await act(lee, n, 'send')).status, 302); assert.equal((await cost(n, 1000)).status, 409, '낸 다음'); const L = await lines(n); assert.equal(L.length, 3);
  for (const l of L.slice(0, 2)) assert.equal((await act(moon, n, `costs/${l.id}/decide`, { decision: 'yes' })).status, 302); assert.equal((await act(moon, n, 'settle')).status, 409); assert.equal((await act(moon, n, `costs/${L[2].id}/decide`, { decision: 'no', reason: ' ' })).status, 400); assert.equal((await act(moon, n, `costs/${L[2].id}/decide`, { decision: 'no', reason: '확인할 수 없음' })).status, 302); assert.ok(has(await page(lee, n), 'data-way="back"', 'data-diff="40000"'));
  assert.equal((await act(moon, n, 'settle')).status, 302); const z = await q(n); assert.equal(z.status, 'settled'); assert.equal(Number(z.settled.diff), 40000); assert.equal(z.settled.way, 'back'); assert.equal((await lines(n)).length, 3, '인정 안 한 줄도 남는다'); assert.equal((await act(moon, n, `costs/${L[0].id}/decide`, { decision: 'yes' })).status, 409); assert.equal((await act(moon, n, 'advance', { amount: '1', on: await day(lab, 0) })).status, 409);
});

test('핵심: 증빙이 없다고 저절로 인정 안 함이 되지 않는다', async () => {
  const n = await ready(); await act(lee, n, 'send'); const last = (await lines(n))[2]; assert.equal(last.proof, false); assert.equal(last.decision, 'wait'); assert.ok(has(await page(moon, n), `data-cost="${last.id}"`, 'data-proof="0"', 'data-decision="wait"'));
});

test('경계: 되돌리면 다시 적을 수 있고, 날과 금액이 벗어나면 400', async () => {
  const n = await ready(); await act(lee, n, 'send'); assert.equal((await act(moon, n, 'back', { reason: '' })).status, 400); assert.equal((await act(moon, n, 'back', { reason: '돌아온 날 교통비가 빠짐' })).status, 302); assert.equal((await cost(n, 9000, { spent_on: await day(lab, -3) })).status, 302, '오는 날 다음 날'); assert.equal((await cost(n, 9000, { spent_on: await day(lab, -2) })).status, 400); assert.equal((await cost(n, 9000, { spent_on: await day(lab, -7) })).status, 400);
  for (const a of ['0', '-1', '1.5', '5000001']) assert.equal((await cost(n, a)).status, 400, a); assert.equal((await cost(n, 1, { kind: 'hotel' })).status, 400); const l = (await lines(n)).at(-1); assert.equal((await act(lee, n, `costs/${l.id}/remove`)).status, 302); assert.equal((await lines(n)).length, 3);
});

test('경계: 자기 출장의 돈은 자기가 정하지 못한다', async () => {
  const n = await make(moon); assert.equal((await act(moon, n, 'advance', { amount: '1000', on: await day(lab, 0) })).status, 403); assert.equal((await act(yoon, n, 'advance', { amount: '1000', on: await day(lab, 0) })).status, 302); assert.equal((await cost(n, 700, {}, moon)).status, 302); await act(moon, n, 'send'); const l = (await lines(n))[0].id; assert.equal((await act(moon, n, `costs/${l}/decide`, { decision: 'yes' })).status, 403); assert.equal((await act(yoon, n, `costs/${l}/decide`, { decision: 'yes' })).status, 302); assert.equal((await act(moon, n, 'settle')).status, 403); assert.equal((await act(yoon, n, 'settle')).status, 302); await assert.rejects(lab.sql('DELETE FROM trip_events'));
});

test('거부: 남의 출장은 없는 주소이고, 옛 화면은 409', async () => {
  const n = await ready(); assert.equal((await kim.get(`/trips/${n}`)).status, 404); assert.equal((await kim.get('/trips?box=all')).status, 403); assert.equal((await moon.get(`/trips/${n}`)).status, 200); assert.equal((await act(lee, n, 'advance', { amount: '1', on: await day(lab, 0) })).status, 403); assert.equal((await lee.post(`/trips/${n}/send`, { rev: String(Number((await q(n)).rev) + 7) })).status, 409); assert.equal(await make(lee, { from_on: await day(lab, 3), to_on: await day(lab, 2) }), 400);
});
afterEach(async () => { await lab?.stop(); });
