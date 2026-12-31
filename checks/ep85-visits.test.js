// 85편 확인: 나간 확인이 빠진 방문만 모이고, 지울 때가 된 것은 사람이 보고 지운다.
import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { startLab } from './helper.js';
import { main, ids, hiddenFields } from './approvals-helper.js';
import { day, idOf } from './orders-helper.js';

let lab, id, lee, kim, park, moon, yoon, P;
const row = async (sql, p) => (await lab.sql(sql, p))[0];
const q = (n) => row('SELECT * FROM visits WHERE id = $1', [n]);
const make = async (f = {}, who = lee) => { const h = hiddenFields((await who.get('/visits/new')).text); const r = await who.post('/visits', { ...h, visitor: '손님하나', company: '가람문구', host_id: String(id.lee), planned_on: await day(lab, 0), planned_time: '14:00', ...f }); return r.status === 302 ? idOf(r.location) : r.status; };
const act = async (who, n, what, f = {}) => { await who.get('/visits'); return who.post(`/visits/${n}/${what}`, { rev: String((await q(n)).rev), ...f }); };
const line = async (who, box, n) => main((await who.get(`/visits?box=${box}`)).text).match(new RegExp(`<tr[^>]*data-visit="${n}"[^>]*>`))?.[0] ?? '';
const home = async (who, n) => new RegExp(`data-todo="visit-${n}"`).test(main((await who.get('/')).text));
const came = (n, d) => lab.sql(`UPDATE visits SET arrived_at = now() - make_interval(days => $2), planned_on = (now() AT TIME ZONE 'Asia/Seoul')::date - $2::int WHERE id = $1`, [n, d]);
const left = async (d) => { const n = await make(); await act(lee, n, 'in'); await act(lee, n, 'out', { left_at: '' }); await lab.sql(`UPDATE visits SET arrived_at = arrived_at - make_interval(days => $2), left_at = left_at - make_interval(days => $2), closed_at = closed_at - make_interval(days => $2), planned_on = planned_on - $2::int WHERE id = $1`, [n, d]); return n; };
const expired = async () => { const t = main((await moon.get('/visits/expired')).text); return { n: Number(t.match(/data-expired="(\d+)"/)[1]), ids: [...t.matchAll(/data-visit="(\d+)"/g)].map((m) => Number(m[1])), h: hiddenFields(t) }; };

beforeEach(async () => { lab = await startLab(); id = await ids(lab); P = await import('../src/visits.js'); [lee, kim, park, moon, yoon] = await Promise.all(['lee', 'kim', 'park', 'moon', 'yoon'].map((u) => lab.as(u))); });
afterEach(async () => { await lab?.stop(); });

test('핵심: 오늘 온 손님은 빠진 것이 아니고, 날이 지났는데 나간 확인이 없으면 빠진 것이다', async () => {
  const n = await make(); assert.equal(await home(lee, n), true); assert.notEqual(await line(lee, 'today', n), ''); assert.equal((await act(lee, n, 'in')).status, 302); assert.equal((await q(n)).status, 'in'); assert.match(await line(moon, 'all', n), /data-missing="0"/); assert.equal(await line(moon, 'missing', n), ''); await came(n, 1); assert.match(await line(moon, 'missing', n), /data-missing="1"/); assert.equal(await home(lee, n), true); assert.equal(await home(moon, n), true); assert.match(main((await lee.get(`/visits/${n}`)).text), /나간 확인/);
});

test('핵심: 빠진 것은 나간 때를 적거나 모른다고 적는다. 지어내지 않는다', async () => {
  const n = await make(), m = await make(); for (const x of [n, m]) { await act(lee, x, 'in'); await came(x, 1); } assert.equal((await act(lee, n, 'out', { left_at: '' })).status, 400, '비우면 지금으로 채우지 않는다'); assert.equal((await act(lee, n, 'out', { left_at: `${await day(lab, -3)}T10:00` })).status, 400, '온 때보다 앞'); assert.equal((await act(lee, n, 'out', { left_at: `${await day(lab, 1)}T10:00` })).status, 400); assert.equal((await act(lee, n, 'out', { unknown: '1' })).status, 302); const a = await q(n); assert.equal(a.status, 'out'); assert.equal(a.left_at, null); assert.equal(a.left_unknown, true); assert.equal(Number(a.closed_by), id.lee); assert.equal(await line(moon, 'missing', n), ''); assert.equal(await home(lee, n), false);
  await lab.sql(`UPDATE visits SET arrived_at = now() - interval '26 hours' WHERE id = $1`, [m]); const t = (await row(`SELECT to_char((now() - interval '25 hours') AT TIME ZONE 'Asia/Seoul', 'YYYY-MM-DD"T"HH24:MI') AS t`)).t; assert.equal((await act(moon, m, 'out', { left_at: t })).status, 302); assert.ok((await q(m)).left_at);
});

test('핵심: 지울 때가 됐는지는 끝난 날부터 센다. 나간 확인이 빠진 것은 넣지 않는다', async () => {
  const x = (f) => ({ status: 'out', planned_on: '2027-01-01', left_on: '2027-01-01', closed_on: '2027-01-02', ...f }); assert.equal(P.isExpired(x(), '2027-01-20'), false); assert.equal(P.isExpired(x(), '2027-04-02'), true); assert.equal(P.isExpired(x({ left_on: null, closed_on: '2027-03-30' }), '2027-04-02'), false, '모르면 확인한 날부터'); assert.equal(P.isExpired(x({ status: 'in', left_on: null, closed_on: null }), '2028-01-01'), false); assert.equal(P.isExpired(x({ status: 'planned', left_on: null, closed_on: null }), '2027-04-02'), true);
  const a = await left(91 + 5), b = await left(5); const c = await make(); await act(lee, c, 'in'); await came(c, 200); const e = await expired(); assert.deepEqual(e.ids, [a]); assert.equal(e.n, 1); assert.ok(b);
});

test('핵심: 본 것 그대로일 때만 지우고, 줄이 정말 없어진다', async () => {
  const a = await left(100); const old = await expired(); const b = await left(120); assert.equal((await moon.post('/visits/expired', old.h)).status, 409, '그 사이 늘었다'); assert.ok(await q(a)); const now = await expired(); assert.equal(now.n, 2); assert.equal((await moon.post('/visits/expired', now.h)).status, 302); assert.equal(await q(a), undefined); assert.equal(await q(b), undefined); const p = await row('SELECT * FROM visit_purges ORDER BY id DESC LIMIT 1'); assert.equal(Number(p.count), 2); assert.equal(Number(p.actor_id), id.moon); await assert.rejects(lab.sql('DELETE FROM visit_purges')); assert.equal((await lee.get('/visits/expired')).status, 403); assert.equal((await lee.post('/visits/expired', now.h)).status, 403);
});

test('거부: 만날 사람과 적은 사람, 경영지원팀만 본다', async () => {
  const n = await make({ host_id: String(id.park) }, lee); for (const w of [lee, park, moon]) assert.equal((await w.get(`/visits/${n}`)).status, 200); assert.equal((await kim.get(`/visits/${n}`)).status, 404); assert.equal(await line(kim, 'today', n), ''); assert.equal((await act(kim, n, 'in')).status, 404); assert.equal((await act(lee, n, 'in')).status, 403, '적은 사람은 왔음을 누르지 않는다'); assert.equal((await kim.get('/visits?box=all')).status, 403); assert.equal((await act(lee, n, 'cancel')).status, 302); assert.equal((await act(park, n, 'in')).status, 409);
});

test('경계: 예정 없이 온 손님은 경영지원팀이 적고, 지난 예정에는 왔음을 못 누른다', async () => {
  assert.equal(await make({ walkin: '1' }, lee), 403); const n = await make({ walkin: '1' }, moon); assert.equal((await q(n)).status, 'in'); assert.ok((await q(n)).arrived_at); const m = await make(); await lab.sql(`UPDATE visits SET planned_on = planned_on - 1 WHERE id = $1`, [m]); assert.equal((await act(lee, m, 'in')).status, 409); assert.equal((await act(lee, m, 'cancel')).status, 302);
  const k = await make(); assert.equal((await act(lee, k, 'out', { left_at: '' })).status, 409, '아직 안 왔다'); await act(lee, k, 'in'); assert.equal((await act(lee, k, 'out', { unknown: '1', left_at: `${await day(lab, 0)}T00:00` })).status, 400, '둘을 함께 보내지 않는다'); assert.equal((await act(lee, k, 'out', { left_at: '' })).status, 302); assert.ok((await q(k)).left_at); const z = await make({ planned_on: await day(lab, 3) }); assert.equal((await act(lee, z, 'in')).status, 409, '오기로 한 날이 아니다');
});

test('경계: 틀린 칸은 400', async () => {
  for (const f of [{ visitor: ' ' }, { visitor: 'ㄱ'.repeat(31) }, { company: 'ㄱ'.repeat(31) }, { host_id: '99999' }, { planned_time: '25:00' }, { planned_on: '' }]) assert.equal(await make(f), 400, JSON.stringify(f)); assert.equal(await make({ planned_on: await day(lab, -1) }), 400); assert.equal(await make({ planned_on: await day(lab, 61) }), 400); assert.ok((await make({ planned_time: '', company: '' })) > 0);
});

test('경계: 두 번 눌러도 한 건, 옛 화면이면 409, 홈과 감사 기록에 손님 이름이 없다', async () => {
  const h = hiddenFields((await lee.get('/visits/new')).text), f = { ...h, visitor: '이름글자', company: '소속글자', host_id: String(id.lee), planned_on: await day(lab, 0), planned_time: '' }; const r = await Promise.all([1, 2].map(() => lee.post('/visits', f))); assert.ok(r.every((x) => x.status === 302)); assert.equal(r[0].location, r[1].location); const n = idOf(r[0].location);
  assert.equal((await act(lee, n, 'in', { rev: '99' })).status, 409); assert.doesNotMatch(main((await lee.get('/')).text), /이름글자|소속글자/); assert.equal(Number((await row(`SELECT count(*) AS n FROM audit_events WHERE detail::text ~ '이름글자|소속글자'`)).n), 0);
});
