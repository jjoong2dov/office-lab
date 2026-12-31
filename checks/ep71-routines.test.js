// 71편 확인: 달마다 한 번씩 생기고, 없는 날은 말일로, 놓친 달도 한 번만 생겨 늦음으로 남는다.
import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { startLab } from './helper.js';
import { main, ids } from './approvals-helper.js';
import { day, idOf } from './orders-helper.js';
import { offboardUser } from '../src/org.js';

let lab, id, moon, han, yoon, kim, D, S;
const row = async (sql, p) => (await lab.sql(sql, p))[0];
const make = async (f = {}, who = moon) => { await who.get('/routines/new'); const r = await who.post('/routines', { name: '비품 수량 세기', day_no: '31', how: '선반마다 센다', owner_id: String(id.moon), starts_on: await day(lab, 0), ...f }); return r.status === 302 ? idOf(r.location) : r.status; };
const runs = (n) => lab.sql(`SELECT id::int, status, rev, owner_id::int, to_char(planned_on, 'YYYY-MM-DD') AS planned, to_char(due_on, 'YYYY-MM-DD') AS due FROM routine_runs WHERE routine_id = $1 ORDER BY planned_on`, [n]);
// 시작하는 날을 옛날로 돌리고 그때부터 만든다. 만드는 쪽의 오늘은 today 로 준다.
const old = async (n, starts) => { await lab.sql('DELETE FROM routine_runs WHERE routine_id = $1', [n]); await lab.sql('UPDATE routines SET starts_on = $2 WHERE id = $1', [n, starts]); };
const act = async (who, r, what, f = {}) => { await who.get('/routines'); return who.post(`/routines/runs/${r}/${what}`, { note: '', rev: String((await row('SELECT rev FROM routine_runs WHERE id = $1', [r])).rev), ...f }); };

beforeEach(async () => { lab = await startLab(); id = await ids(lab); D = await import('../src/routine-days.js'); S = await import('../src/routines.js'); [moon, han, yoon, kim] = await Promise.all(['moon', 'han', 'yoon', 'kim'].map((u) => lab.as(u))); });
afterEach(async () => { await lab?.stop(); });

test('핵심: 그날이 없는 달은 말일이고, 다음 달에는 다시 원래 날로 돌아온다', () => {
  assert.deepEqual(D.plannedDays(31, '2027-01-01', '2027-05-31'), ['2027-01-31', '2027-02-28', '2027-03-31', '2027-04-30', '2027-05-31']); assert.deepEqual(D.plannedDays(30, '2028-02-01', '2028-03-31'), ['2028-02-29', '2028-03-30']);
  assert.deepEqual(D.plannedDays(10, '2027-01-10', '2027-02-10'), ['2027-01-10', '2027-02-10']); assert.deepEqual(D.plannedDays(10, '2027-01-11', '2027-02-09'), []); assert.equal(D.dueOf('2027-03-31', []), '2027-03-31');
});

test('핵심: 꺼져 있던 동안의 달도 만들어지고, 여러 번 돌려도 하나씩이다', async () => {
  const n = await make(); await old(n, '2037-01-01'); await Promise.all([1, 2, 3].map(() => S.makeRuns(lab.pool, { today: '2037-03-20' }))); assert.deepEqual((await runs(n)).map((r) => r.planned), ['2037-01-31', '2037-02-28', '2037-03-31']);
  assert.equal(await S.makeRuns(lab.pool, { today: '2037-03-20' }), 0); await S.makeRuns(lab.pool, { today: '2037-04-15' }); assert.equal((await runs(n)).length, 3); await S.makeRuns(lab.pool, { today: '2037-04-16' }); assert.equal((await runs(n)).length, 4, '14일 앞');
});

test('핵심: 안 한 회차는 늦음으로 남고, 한 것으로 적으면 빠진다', async () => {
  const n = await make(); await S.makeRuns(lab.pool, { today: await day(lab, 31) }); const r = (await runs(n))[0]; await lab.sql(`UPDATE routine_runs SET due_on = $2 WHERE id = $1`, [r.id, await day(lab, -3)]);
  const cell = async () => main((await moon.get('/routines')).text).match(new RegExp(`<td[^>]*data-run="${r.id}"[^>]*>`))?.[0] ?? ''; assert.match(await cell(), /data-late="1"/); const home = async (who) => main((await who.get('/')).text).includes(`data-todo="routine-${r.id}"`); assert.equal(await home(moon), true); assert.equal(await home(han), false);
  assert.equal((await act(han, r.id, 'done', { note: '대신 셈' })).status, 302); assert.match(await cell(), /data-status="done"/); assert.equal(await home(moon), false); assert.match(main((await moon.get(`/routines/${n}`)).text), /대신 함/); assert.equal((await act(moon, r.id, 'done')).status, 409);
  assert.equal((await act(moon, r.id, 'undo')).status, 302); assert.match(await cell(), /data-status="open"/); await assert.rejects(lab.sql('DELETE FROM routine_run_log'));
});

test('핵심: 규칙을 고쳐도 이미 생긴 회차는 그대로이고, 같은 달에 두 개가 되지 않는다', async () => {
  const n = await make({ day_no: '20' }); await old(n, '2037-01-01'); await S.makeRuns(lab.pool, { today: '2037-01-10' }); await moon.get(`/routines/${n}`); const rev = String((await row('SELECT rev FROM routines WHERE id = $1', [n])).rev);
  assert.equal((await moon.post(`/routines/${n}/edit`, { name: '비품 수량 세기', day_no: '25', how: '', owner_id: String(id.han), rev })).status, 302); await lab.sql(`DELETE FROM routine_runs WHERE routine_id = $1 AND planned_on >= '2037-02-01'`, [n]);
  await S.makeRuns(lab.pool, { today: '2037-02-12' }); const l = (await runs(n)).filter((r) => r.planned < '2037-03-01'); assert.deepEqual(l.map((r) => [r.planned, r.owner_id]), [['2037-01-20', id.moon], ['2037-02-25', id.han]]);
});

test('경계: 건너뛰려면 까닭이 있어야 하고, 맡은 사람과 부서장만 한다', async () => {
  const n = await make(); await S.makeRuns(lab.pool, { today: await day(lab, 31) }); const r = (await runs(n))[0].id; assert.equal((await act(han, r, 'skip', { note: '쉼' })).status, 403); assert.equal((await act(moon, r, 'skip', { note: ' ' })).status, 400); assert.equal((await act(yoon, r, 'skip', { note: '창고 이사' })).status, 302); assert.equal((await runs(n))[0].status, 'skipped');
});

test('경계: 그만두면 앞으로의 것만 그만둠이 되고 지난 것은 남는다', async () => {
  const n = await make(); await S.makeRuns(lab.pool, { today: await day(lab, 62) }); const all = await runs(n); assert.ok(all.length >= 2); await lab.sql('UPDATE routine_runs SET planned_on = planned_on - 400 WHERE id = $1', [all[0].id]);
  await moon.get(`/routines/${n}`); assert.equal((await moon.post(`/routines/${n}/stop`, { rev: String((await row('SELECT rev FROM routines WHERE id = $1', [n])).rev) })).status, 302); const left = await runs(n), today = await day(lab, 0); assert.deepEqual(left.map((r) => [r.id, r.status]), all.map((r, i) => [r.id, i === 0 || r.planned <= today ? 'open' : 'off'])); await S.makeRuns(lab.pool, { today: await day(lab, 93) }); assert.equal((await runs(n)).length, left.length);
});

test('경계: 맡은 사람이 퇴사해도 회차는 생기고 부서장에게 나온다', async () => {
  const n = await make({ owner_id: String(id.han) }); await offboardUser(lab.pool, { userId: id.han }); await S.makeRuns(lab.pool, { today: await day(lab, 31) }); const r = (await runs(n))[0]; await lab.sql('UPDATE routine_runs SET due_on = $2 WHERE id = $1', [r.id, await day(lab, 0)]);
  assert.match(main((await yoon.get('/routines')).text), /맡은 사람을 정해 주세요/); assert.match(main((await yoon.get('/')).text), new RegExp(`data-todo="routine-${r.id}"`)); assert.equal((await act(moon, r.id, 'owner', { owner_id: String(id.moon) })).status, 403); assert.equal((await act(yoon, r.id, 'owner', { owner_id: String(id.moon) })).status, 302); assert.equal((await runs(n))[0].owner_id, id.moon);
});

test('거부: 다른 부서는 없는 주소, 틀린 칸은 400', async () => {
  const n = await make(); assert.equal((await kim.get(`/routines/${n}`)).status, 404); await S.makeRuns(lab.pool, { today: await day(lab, 31) }); assert.equal((await act(kim, (await runs(n))[0].id, 'done')).status, 404);
  for (const f of [{ day_no: '0' }, { day_no: '32' }, { day_no: '1.5' }, { name: ' ' }, { owner_id: String(id.kim) }, { starts_on: await day(lab, -1) }]) assert.equal(await make(f), 400, JSON.stringify(f)); assert.equal(Number((await row(`SELECT count(*) AS n FROM audit_events WHERE detail::text LIKE '%비품 수량%'`)).n), 0);
});
