// 89편 확인: 퇴사한 사람과 오래 안 쓴 자리와 빈자리가 까닭과 함께 나오고, 답이 없는 것은 세지 않는다.
import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { startLab } from './helper.js';
import { main, ids, hiddenFields } from './approvals-helper.js';
import { day, idOf } from './orders-helper.js';

let lab, id, C, P;
const row = async (sql, p) => (await lab.sql(sql, p))[0];
const q = (n) => row('SELECT *, seats::int AS seat_n FROM services WHERE id = $1', [n]);
const seatOf = async (n, u) => row('SELECT *, id::int AS sid FROM service_seats WHERE service_id = $1 AND user_id = $2 AND released_on IS NULL', [n, id[u]]);
const make = async (f = {}, who = C.moon) => { const h = hiddenFields((await who.get('/services/new')).text); const r = await who.post('/services', { ...h, name: '가온 그림판', seats: '4', seat_price: '22000', owner_id: String(id.moon), changeable_on: '', ...f }); return r.status === 302 ? idOf(r.location) : r.status; };
const act = async (u, n, what, f = {}) => { await C[u].get('/services'); return C[u].post(`/services/${n}/${what}`, { rev: String((await q(n)).rev), ...f }); };
const give = async (n, u, ago = 300) => { const r = await act('moon', n, 'assign', { user_id: String(id[u]), assigned_on: await day(lab, -ago) }); assert.equal(r.status, 302, main(r.text).slice(0, 300)); return (await seatOf(n, u)).sid; };
const answer = async (u, s, f) => { await C[u].get('/my-seats'); return C[u].post(`/my-seats/${s}`, f); };
const page = async (n) => main((await C.moon.get(`/services/${n}`)).text);
const top = (t) => { const m = t.match(/<p[^>]*data-review="(\d+)"[^>]*>/); return [Number(m[1]), Number(m[0].match(/data-cost="(\d+)"/)[1])]; };
const why = (t, s) => t.match(new RegExp(`<tr[^>]*data-seat="${s}"[^>]*>`))[0].match(/data-why="(\w*)"/)[1];
const count = (t, r) => Number(t.match(new RegExp(`<li[^>]*data-reason="${r}"[^>]*data-count="(\\d+)"`))[1]);
const home = async (u, k) => main((await C[u].get('/')).text).includes(`data-todo="seat-${k}"`);
const gone = (u) => lab.sql(`UPDATE users SET status = 'left', left_on = (now() AT TIME ZONE 'Asia/Seoul')::date WHERE id = $1`, [id[u]]);

beforeEach(async () => { lab = await startLab(); id = await ids(lab); P = await import('../src/services.js'); C = {}; for (const u of ['kim', 'lee', 'seo', 'moon', 'yoon']) C[u] = await lab.as(u); });
afterEach(async () => { await lab?.stop(); });

test('핵심: 까닭은 퇴사, 오래 안 씀의 순서이고, 답이 없으면 까닭이 없다', async () => {
  const x = (f) => ({ has_left: false, last_used_on: null, never_used: false, assigned_on: '2026-01-01', answered: true, ...f }), t = '2027-04-10'; assert.equal(P.seatReason(x({ has_left: true, last_used_on: '2026-01-02' }), t), 'left'); assert.equal(P.seatReason(x({ last_used_on: '2027-04-01' }), t), null); assert.equal(P.seatReason(x({ last_used_on: '2026-12-01' }), t), 'idle'); assert.equal(P.seatReason(x({ never_used: true }), t), 'idle'); assert.equal(P.seatReason(x({ never_used: true, assigned_on: '2027-04-01' }), t), null); assert.equal(P.seatReason(x({ answered: false }), t), null, '답이 없는 것은 안 쓴다는 뜻이 아니다');
});

test('핵심: 퇴사한 사람과 오래 안 쓴 자리와 빈자리를 한 번씩만 세고 한 달 값을 보인다', async () => {
  const n = await make({ seats: '5' }); const k = await give(n, 'kim'), l = await give(n, 'lee'), s = await give(n, 'seo'), y = await give(n, 'yoon'); assert.equal((await answer('kim', k, { last_used_on: await day(lab, -1) })).status, 302); assert.equal((await answer('lee', l, { last_used_on: await day(lab, -120) })).status, 302); let t = await page(n); assert.deepEqual(top(t), [2, 44000]); assert.equal(why(t, l), 'idle'); assert.equal(why(t, k), ''); assert.equal(why(t, s), ''); assert.equal(count(t, 'empty'), 1); await gone('lee'); await gone('seo'); t = await page(n); assert.deepEqual([count(t, 'left'), count(t, 'idle'), count(t, 'empty')], [2, 0, 1]); assert.deepEqual(top(t), [3, 66000]); assert.doesNotMatch(t, /줄일 수 있는 돈|아낀 돈|절감/); assert.ok(y);
});

test('핵심: 물어보면 자리를 가진 사람 홈에 나오고, 답하면 사라진다', async () => {
  const n = await make(); const k = await give(n, 'kim', 10); assert.equal(await home('kim', k), false); assert.equal((await act('kim', n, 'ask')).status, 404); assert.equal((await act('moon', n, 'ask')).status, 302); assert.equal(await home('kim', k), true); assert.equal((await answer('lee', k, { never: '1' })).status, 404); for (const f of [{}, { last_used_on: await day(lab, 1) }, { last_used_on: await day(lab, -11) }]) assert.equal((await answer('kim', k, f)).status, 400, JSON.stringify(f)); assert.equal((await answer('kim', k, { never: '1' })).status, 302); assert.equal(await home('kim', k), false); assert.equal(why(await page(n), k), '', '받은 지 열흘이라 아직 오래가 아니다');
});

test('경계: 산 자리보다 많이 줄 수 없고, 동시에 줘도 같다', async () => {
  const n = await make({ seats: '1' }); await Promise.all([C.moon.get('/services'), C.yoon.get('/services')]); const rev = String((await q(n)).rev), on = await day(lab, 0); const r = await Promise.all([['moon', 'kim'], ['yoon', 'lee']].map(([w, u]) => C[w].post(`/services/${n}/assign`, { rev, user_id: String(id[u]), assigned_on: on }))); assert.deepEqual(r.map((x) => x.status).sort(), [302, 409]); assert.equal((await act('moon', n, 'assign', { user_id: String(id.seo), assigned_on: on })).status, 409); assert.equal((await act('moon', n, 'edit', { seats: '0', seat_price: '22000', owner_id: String(id.moon), changeable_on: '' })).status, 400); await act('moon', n, 'edit', { seats: '3', seat_price: '22000', owner_id: String(id.moon), changeable_on: '' }); assert.equal((await q(n)).seat_n, 3); await give(n, 'seo', 0); assert.equal((await act('moon', n, 'edit', { seats: '1', seat_price: '22000', owner_id: String(id.moon), changeable_on: '' })).status, 409, '준 자리보다 적게는 못 고친다');
});

test('경계: 거두면 빈자리가 되고, 그대로 두기로 하면 아래로 가지만 돈에서 빠지지 않는다', async () => {
  const n = await make({ seats: '2' }); const l = await give(n, 'lee'); await give(n, 'kim'); await gone('lee'); assert.equal(await home('moon', l), true); assert.equal((await act('moon', n, `seats/${l}/keep`, { reason: ' ' })).status, 400); assert.equal((await act('moon', n, `seats/${l}/keep`, { reason: '자료를 옮기는 중' })).status, 302); let t = await page(n); assert.match(t, new RegExp(`<tr[^>]*data-seat="${l}"[^>]*data-kept="1"`)); assert.deepEqual(top(t), [1, 22000]); assert.equal(await home('moon', l), false); assert.equal((await act('moon', n, `seats/${l}/release`)).status, 302); t = await page(n); assert.deepEqual([count(t, 'left'), count(t, 'empty')], [0, 1]); assert.equal((await act('moon', n, `seats/${l}/release`)).status, 409);
});

test('거부: 값과 누가 가졌는지는 경영지원팀만 보고, 다른 사람은 내 자리만 본다', async () => {
  const n = await make(); await give(n, 'kim'); assert.equal((await C.kim.get('/services')).status, 403); assert.equal((await C.kim.get(`/services/${n}`)).status, 404); const t = main((await C.kim.get('/my-seats')).text); assert.match(t, /가온 그림판/); assert.doesNotMatch(t, /22,?000/); assert.doesNotMatch(main((await C.lee.get('/my-seats')).text), /가온 그림판/); assert.equal((await C.yoon.get(`/services/${n}`)).status, 200);
});

test('경계: 틀린 칸은 400이고, 퇴사한 사람과 이미 가진 사람에게는 못 준다', async () => {
  for (const f of [{ name: ' ' }, { seats: '0' }, { seats: '501' }, { seat_price: '-1' }, { seat_price: '1000001' }, { owner_id: String(id.kim) }]) assert.equal(await make(f), 400, JSON.stringify(f)); const n = await make(); assert.equal(await make(), 400, '같은 이름'); await give(n, 'kim'); const on = await day(lab, 0); assert.equal((await act('moon', n, 'assign', { user_id: String(id.kim), assigned_on: on })).status, 409); await gone('lee'); assert.equal((await act('moon', n, 'assign', { user_id: String(id.lee), assigned_on: on })).status, 400); assert.equal((await act('moon', n, 'assign', { user_id: String(id.seo), assigned_on: await day(lab, 1) })).status, 400);
});

test('경계: 두 번 눌러도 한 건, 옛 화면이면 409, 이력은 고칠 수 없고 감사 기록에 글이 없다', async () => {
  const h = hiddenFields((await C.moon.get('/services/new')).text), f = { ...h, name: '이름글자', seats: '2', seat_price: '13579', owner_id: String(id.moon), changeable_on: '' }; const r = await Promise.all([1, 2].map(() => C.moon.post('/services', f))); assert.ok(r.every((x) => x.status === 302), r.map((x) => x.status).join()); assert.equal(r[0].location, r[1].location); const n = idOf(r[0].location); assert.equal((await act('moon', n, 'ask', { rev: '99' })).status, 409); await assert.rejects(lab.sql('DELETE FROM service_events')); await assert.rejects(lab.sql(`UPDATE service_events SET kind = 'ask'`)); assert.equal(Number((await row(`SELECT count(*) AS n FROM audit_events WHERE detail::text ~ '이름글자|13579'`)).n), 0);
});
