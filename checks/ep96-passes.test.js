// 96편 확인: 남은 횟수는 줄을 세어 나오고, 취소만으로는 바뀌지 않는다.
import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { startLab } from './helper.js';
import { main, ids, hiddenFields } from './approvals-helper.js';
import { day, idOf } from './orders-helper.js';

const row = async (sql, p) => (await lab.sql(sql, p))[0];
const has = (html, ...want) => (html.match(/<\w+[^>]*>/g) ?? []).some((t) => want.every((w) => t.includes(w)));
let lab, kim, lee, moon, park, P, seq = 0;
const make = async (f = {}, who = lee) => { const h = hiddenFields((await who.get('/passes/new')).text); const r = await who.post('/passes', { ...h, holder: '박 손님', tail: '3307', what: '수업', total: '3', bought_on: await day(lab, -30), ...f }); return r.status === 302 ? idOf(r.location) : r.status; };
const key = () => crypto.randomUUID();
const add = async (n, what, f = {}, who = lee) => { await who.get(`/passes/${n}`); return who.post(`/passes/${n}/${what}`, { submit_key: key(), ...f }); };
const use = async (n, ago, f = {}, who = lee) => add(n, 'use', { on_day: await day(lab, -ago), ...f }, who);
const last = async (n) => String((await row('SELECT max(id)::int AS id FROM pass_entries WHERE pass_id = $1', [n])).id);
const left = async (n) => Number(main((await lee.get(`/passes/${n}`)).text).match(/data-left="(-?\d+)"/)[1]);
const box = async (who = lee) => [...main((await who.get('/passes?box=cancels')).text).matchAll(/data-cancel="(\d+)"/g)].map((m) => m[1]);

beforeEach(async () => { lab = await startLab(); P = await import('../src/passes.js'); [kim, lee, moon, park] = await Promise.all(['kim', 'lee', 'moon', 'park'].map((u) => lab.as(u))); });

test('핵심: 남은 횟수는 산 횟수에 줄을 더한 것이다', () => {
  assert.equal(P.passLeft(10, [-1, -1, 0, 1, -1].map((delta) => ({ delta }))), 8); assert.equal(P.passLeft(5, []), 5); const e = [{ id: 1, kind: 'use', ref_id: null }, { id: 2, kind: 'cancel', ref_id: 1 }]; assert.deepEqual(P.cancelsToCheck(e), [2]); assert.deepEqual(P.cancelsToCheck(e.slice(0, 1)), []); assert.deepEqual(P.cancelsToCheck([...e, { id: 3, kind: 'giveback', ref_id: 2 }]), [2]);
});

test('핵심: 취소만으로는 안 바뀌고, 돌려줘야 하나 는다', async () => {
  const n = await make(); assert.equal((await use(n, 5)).status, 302); const u = await last(n); assert.equal(await left(n), 2); assert.equal((await add(n, 'cancel', { ref_id: u })).status, 302); const c = await last(n); assert.equal(await left(n), 2); assert.deepEqual(await box(), [c]); assert.equal((await add(n, 'cancel', { ref_id: u })).status, 409); assert.equal((await add(n, 'giveback', { ref_id: c })).status, 302); assert.equal(await left(n), 3); assert.deepEqual(await box(), [c], '돌려준 것도 보인다'); assert.equal((await add(n, 'giveback', { ref_id: c })).status, 409); assert.equal((await add(n, 'keep', { ref_id: c, reason: '약속대로' })).status, 409); await use(n, 4); await add(n, 'cancel', { ref_id: await last(n) }); const d = await last(n); await lee.get(`/passes/${n}`); const got = (await Promise.all([['giveback', {}], ['keep', { reason: '약속대로' }]].map(([w, f]) => lee.post(`/passes/${n}/${w}`, { submit_key: key(), ref_id: d, ...f })))).map((r) => r.status).sort(); assert.deepEqual(got, [302, 409]);
});

test('핵심: 남은 것보다 많이 쓸 수 없다. 동시에 눌러도', async () => {
  const n = await make({ total: '1' }); await lee.get(`/passes/${n}`); const f = { on_day: await day(lab, -1), again: '1' }; const got = (await Promise.all([1, 2].map(() => lee.post(`/passes/${n}/use`, { ...f, submit_key: key() })))).map((r) => r.status).sort(); assert.deepEqual(got, [302, 409]); assert.equal(await left(n), 0); assert.equal((await add(n, 'fix', { delta: '2', reason: '잘못 적음' })).status, 409, '산 횟수보다 많아진다'); assert.equal((await add(n, 'fix', { delta: '1', reason: '안 온 날을 적음' })).status, 302); assert.equal(await left(n), 1);
});

test('경계: 같은 날 또 적으면 한 번 멈추고, 날이 벗어나면 400', async () => {
  const n = await make(); assert.equal((await use(n, 2)).status, 302); assert.equal((await use(n, 2)).status, 400); assert.equal((await use(n, 2, { again: '1' })).status, 302); assert.equal((await use(n, 31)).status, 400); assert.equal((await use(n, -1)).status, 400); for (const f of [{ delta: '0' }, { delta: '11' }, { delta: '-1', reason: '' }]) assert.equal((await add(n, 'fix', { reason: '바로잡음', ...f })).status, 400, JSON.stringify(f)); assert.equal((await add(n, 'keep', { ref_id: await last(n), reason: '약속대로' })).status, 400, '취소 줄이 아니다');
});

test('경계: 줄은 지울 수 없고, 손님 화면에는 직원 이름이 없다', async () => {
  const n = await make(); await use(n, 3); await use(n, 1); await assert.rejects(lab.sql('DELETE FROM pass_entries')); await assert.rejects(lab.sql('UPDATE pass_entries SET delta = 0')); const t = main((await lee.get(`/passes/${n}/print`)).text); assert.match(t, /박 손님/); assert.doesNotMatch(t, /이도윤/); assert.ok(has(t, 'data-kind="use"', 'data-left="1"')); assert.equal(await make({ total: '0' }), 400); assert.equal(await make({ tail: '123' }), 400);
});

test('거부: 다른 부서는 없는 주소, 같은 부서와 경영지원팀은 본다', async () => {
  const n = await make(); assert.equal((await park.get(`/passes/${n}`)).status, 404); assert.equal((await use(n, 1, {}, park)).status, 404); assert.equal((await kim.get(`/passes/${n}`)).status, 200); assert.equal((await moon.get(`/passes/${n}`)).status, 200); await use(n, 1); await add(n, 'cancel', { ref_id: await last(n) }); assert.equal((await box(park)).length, 0); assert.equal((await box(kim)).length, 1);
});
afterEach(async () => { await lab?.stop(); });
