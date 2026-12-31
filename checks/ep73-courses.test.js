// 73편 확인: 한 명이 취소하면 대기 1번만 확정되고, 정원은 넘지 않고, 대기 순서는 저장된 순서다.
import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { startLab } from './helper.js';
import { main, ids } from './approvals-helper.js';
import { day, idOf } from './orders-helper.js';
import { offboardUser } from '../src/org.js';

let lab, id, C, K;
const NAMES = ['kim', 'lee', 'park', 'jung', 'seo', 'moon', 'choi'];
const row = async (sql, p) => (await lab.sql(sql, p))[0];
const make = async (f = {}, who = 'moon') => { await C[who].get('/courses/new'); const r = await C[who].post('/courses', { name: '엑셀 기초 교육', held_on: await day(lab, 10), place: '3층 회의실', seats: '2', wait_max: '2', closes_on: await day(lab, 7), info: '', ...f }); return r.status === 302 ? idOf(r.location) : r.status; };
const go = async (who, n, what, f = {}) => { await C[who].get(`/courses/${n}`); return C[who].post(`/courses/${n}/${what}`, f); };
const mine = async (who, n) => { const m = main((await C[who].get('/courses')).text).match(new RegExp(`<tr[^>]*data-course="${n}"[^>]*data-mine="(\\w+)"`)); return m?.[1]; };
const st = async (n) => Object.fromEntries((await lab.sql(`SELECT u.username AS k, s.status AS v FROM course_signups s JOIN users u ON u.id = s.user_id WHERE s.course_id = $1 AND s.status <> 'cancelled'`, [n])).map((r) => [r.k, r.v]));
const fill = async (n, ...who) => { for (const w of who) assert.equal((await go(w, n, 'signup')).status, 302, w); };
const rev = async (n) => String((await row('SELECT rev FROM courses WHERE id = $1', [n])).rev);

beforeEach(async () => { lab = await startLab(); id = await ids(lab); K = await import('../src/courses.js'); C = {}; await Promise.all(NAMES.map(async (u) => { C[u] = await lab.as(u); })); });
afterEach(async () => { await lab?.stop(); });

test('핵심: 확정된 사람이 취소하면 대기 1번이 바로 확정되고, 그 사람의 홈에 나온다', async () => {
  const n = await make(); await fill(n, 'kim', 'lee', 'park', 'jung'); assert.deepEqual(await st(n), { kim: 'in', lee: 'in', park: 'waiting', jung: 'waiting' }); assert.match(main((await C.jung.get(`/courses/${n}`)).text), /data-mine="waiting"[^>]*data-place="2"/);
  assert.equal((await go('kim', n, 'cancel')).status, 302); assert.deepEqual(await st(n), { lee: 'in', park: 'in', jung: 'waiting' }); const seen = () => row(`SELECT seen_at IS NOT NULL AS ok FROM course_signups WHERE course_id = $1 AND user_id = $2`, [n, id.park]); assert.equal((await seen()).ok, false);
  const home = async () => main((await C.park.get('/')).text).includes('data-todo="course-'); assert.equal(await home(), true); assert.match(main((await C.moon.get(`/courses/${n}`)).text), /data-seen="0"/); await C.park.get(`/courses/${n}`); assert.equal(await home(), false); assert.equal((await seen()).ok, true);
});

test('핵심: 같은 취소를 두 번 눌러도 한 명만 올라간다', async () => {
  const n = await make(); await fill(n, 'kim', 'lee', 'park', 'jung'); await C.kim.get(`/courses/${n}`); const r = await Promise.all([1, 2, 3].map(() => C.kim.post(`/courses/${n}/cancel`))); assert.ok(r.every((x) => x.status === 302)); assert.deepEqual(await st(n), { lee: 'in', park: 'in', jung: 'waiting' }); assert.equal(Number((await row(`SELECT count(*) AS n FROM course_events WHERE course_id = $1 AND kind = 'promote'`, [n])).n), 1);
});

test('핵심: 동시에 신청해도 정원과 대기를 넘지 않는다', async () => {
  const n = await make({ seats: '1', wait_max: '2' }); await Promise.all(NAMES.map((w) => C[w].get(`/courses/${n}`))); const r = await Promise.all(NAMES.map((w) => C[w].post(`/courses/${n}/signup`))); assert.equal(r.filter((x) => x.status === 302).length, 3); assert.equal(r.filter((x) => x.status === 409).length, NAMES.length - 3);
  const v = Object.values(await st(n)); assert.equal(v.filter((x) => x === 'in').length, 1); assert.equal(v.filter((x) => x === 'waiting').length, 2);
});

test('핵심: 대기자가 취소하면 아무도 확정되지 않고, 다시 신청하면 맨 뒤다', async () => {
  const n = await make(); await fill(n, 'kim', 'lee', 'park', 'jung'); await go('park', n, 'cancel'); assert.deepEqual(await st(n), { kim: 'in', lee: 'in', jung: 'waiting' }); await fill(n, 'park'); await go('kim', n, 'cancel'); assert.deepEqual(await st(n), { lee: 'in', jung: 'in', park: 'waiting' }); await fill(n, 'kim'); assert.match(main((await C.kim.get(`/courses/${n}`)).text), /data-place="2"/);
});

test('경계: 마감 뒤에는 새 신청을 받지 않지만 난 자리는 대기자에게 간다. 교육 당일에는 취소할 수 없다', async () => {
  const n = await make(); await fill(n, 'kim', 'lee', 'park'); await lab.sql('UPDATE courses SET closes_on = $2 WHERE id = $1', [n, await day(lab, -1)]); assert.equal((await go('jung', n, 'signup')).status, 409); assert.equal((await go('kim', n, 'cancel')).status, 302); assert.equal((await st(n)).park, 'in');
  await lab.sql('UPDATE courses SET held_on = $2 WHERE id = $1', [n, await day(lab, 0)]); assert.equal((await go('lee', n, 'cancel')).status, 409); assert.deepEqual(K.whoMovesUp({ seats: 2, signups: [{ id: 5, status: 'waiting' }, { id: 1, status: 'in' }, { id: 3, status: 'waiting' }, { id: 2, status: 'cancelled' }], heldOn: '2027-02-10', today: '2027-02-01' }), [3]);
});

test('경계: 정원을 늘리면 순서대로 확정되고, 줄일 수는 없다', async () => {
  const n = await make({ seats: '1', wait_max: '3' }); await fill(n, 'kim', 'lee', 'park', 'jung'); assert.equal((await go('moon', n, 'seats', { seats: '3', rev: await rev(n) })).status, 302); assert.deepEqual(await st(n), { kim: 'in', lee: 'in', park: 'in', jung: 'waiting' }); assert.equal((await go('moon', n, 'seats', { seats: '2', rev: await rev(n) })).status, 400); assert.equal((await go('moon', n, 'seats', { seats: '9', rev: '99' })).status, 409); assert.equal((await go('kim', n, 'seats', { seats: '9', rev: await rev(n) })).status, 403);
});

test('경계: 퇴사하면 신청이 취소되고 대기자가 올라간다. 교육이 취소되면 모두에게 나온다', async () => {
  const n = await make(); await fill(n, 'kim', 'lee', 'park'); await offboardUser(lab.pool, { userId: id.kim }); assert.deepEqual(await st(n), { lee: 'in', park: 'in' }); await C.park.get(`/courses/${n}`);
  assert.equal((await go('moon', n, 'off', { reason: ' ', rev: await rev(n) })).status, 400); assert.equal((await go('moon', n, 'off', { reason: '강사 사정', rev: await rev(n) })).status, 302); for (const w of ['lee', 'park']) assert.match(main((await C[w].get('/')).text), /교육이 취소됐습니다/); assert.equal((await go('jung', n, 'signup')).status, 409); assert.equal((await go('lee', n, 'cancel')).status, 409);
});

test('거부: 명단은 담당만 보고, 경영지원팀만 만든다. 틀린 칸은 400', async () => {
  const n = await make(); await fill(n, 'kim', 'lee', 'park'); for (const w of ['kim', 'choi']) { const t = main((await C[w].get(`/courses/${n}`)).text); assert.doesNotMatch(t, /data-signup=/); assert.doesNotMatch(t, /이도윤|박서준/); } assert.match(main((await C.moon.get(`/courses/${n}`)).text), /박서준/); assert.equal(await mine('park', n), 'waiting'); assert.equal(await mine('jung', n), 'none');
  assert.ok([403, 404].includes(await make({}, 'kim'))); for (const f of [{ seats: '0' }, { seats: '201' }, { wait_max: '-1' }, { closes_on: await day(lab, 11) }, { closes_on: await day(lab, -1) }, { name: ' ' }]) assert.equal(await make(f), 400, JSON.stringify(f)); await assert.rejects(lab.sql('DELETE FROM course_events'));
});
