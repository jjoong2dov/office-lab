// 45편 확인: 한 달 기록에서 물어볼 것만 나오고, 결론은 사람이 근거와 함께 적는다.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startLab } from './helper.js';
import { main, ids } from './approvals-helper.js';

let lab, id, M, wd, jung, park, yoon, moon, lee, han, choi, seo;
const row = async (sql, p) => (await lab.sql(sql, p))[0];
const list = async (who, m = M) => {
  const text = main((await who.get(`/work-checks?month=${m}`)).text);
  return { text, keys: Object.fromEntries([...text.matchAll(/<tr[^>]*data-check="([^"]+)"[^>]*data-state="(\w+)"/g)].map((x) => [x[1], x[2]])),
    days: Number(text.match(/data-days="(\d+)"/)?.[1]), checks: Number(text.match(/data-checks="(\d+)"/)?.[1]) };
};
const key = (u, n, kind) => `${id[u]}:${wd[n - 1]}:${kind}`;
const url = (u, n, kind) => `/work-checks/${id[u]}/${wd[n - 1]}/${kind}`;
const post = async (who, path, f = {}) => { await who.get('/work-checks'); return who.post(path, f); };
const verdict = (who, path, f = {}) => post(who, `${path}/verdict`, { verdict: 'not_worked', start_at: '', end_at: '', basis: '본인에게 확인', ...f });

before(async () => {
  lab = await startLab(); id = await ids(lab);
  M = (await row(`SELECT to_char(date_trunc('month', (now() AT TIME ZONE 'Asia/Seoul')::date) - interval '1 day', 'YYYY-MM') AS m`)).m;
  const { fillMonth } = await import('../scripts/sample-month.js');
  await fillMonth(lab.pool, M); await fillMonth(lab.pool, M);
  wd = (await lab.sql(`SELECT to_char(d, 'YYYY-MM-DD') AS d FROM generate_series(($1 || '-01')::date, ($1 || '-01')::date + interval '1 month - 1 day', interval '1 day') d
    WHERE extract(isodow FROM d) < 6 AND NOT EXISTS (SELECT 1 FROM company_holidays h WHERE h.on_day = d::date) ORDER BY d`, [M])).map((x) => x.d);
  [jung, park, yoon, moon, lee, han, choi, seo] = await Promise.all(['jung', 'park', 'yoon', 'moon', 'lee', 'han', 'choi', 'seo'].map((u) => lab.as(u)));
});
after(async () => { await lab.stop(); });

test('핵심: 일부러 넣은 네 건이 모두 나오고, 멀쩡한 날은 나오지 않는다', async () => {
  const all = await list(yoon);
  for (const k of [key('jung', 3, 'missing_out'), key('moon', 5, 'missing_day'), key('jung', 8, 'late_out'), key('choi', 12, 'on_leave')]) assert.equal(all.keys[k], 'waiting', k);
  const mine = Object.keys((await list(jung)).keys); assert.deepEqual(mine.sort(), [key('jung', 3, 'missing_out'), key('jung', 8, 'late_out')].sort());
  assert.deepEqual(Object.keys((await list(han)).keys), [], '반차로 일찍 나간 날은 확인할 것이 아니다');
  assert.equal(all.checks, Object.keys(all.keys).length); assert.ok(all.days > all.checks * 10);
});

test('핵심: 본인·부서장·인사 담당만 보고, 볼 수 없는 것은 건수에도 없다', async () => {
  assert.deepEqual(Object.keys((await list(park)).keys).sort(), Object.keys((await list(jung)).keys).sort());
  const other = await list(lee); assert.ok(!Object.keys(other.keys).some((k) => k.startsWith(`${id.jung}:`)));
  assert.equal((await lee.get(url('jung', 3, 'missing_out'))).status, 404);
  assert.equal((await seo.get(url('jung', 3, 'missing_out'))).status, 404);
  assert.equal((await jung.get(url('jung', 3, 'missing_out'))).status, 200);
  assert.equal((await yoon.get(url('jung', 4, 'missing_out'))).status, 404, '없는 확인거리');
});

test('정상: 본인이 답하고 부서장이 근거와 함께 정하면 끝난 것이 된다. 찍힌 기록은 그대로다', async () => {
  const at = url('jung', 3, 'missing_out'); const n = () => row('SELECT count(*)::int AS n FROM attendance_punches WHERE user_id = $1', [id.jung]);
  const first = await n();
  assert.equal((await post(park, `${at}/answer`, { answer: '제가 대신', start_at: '', end_at: '' })).status, 403);
  assert.equal((await post(jung, `${at}/answer`, { answer: '18시 10분에 나갔고 찍는 것을 잊었습니다', start_at: '', end_at: '' })).status, 302);
  assert.equal((await list(park)).keys[key('jung', 3, 'missing_out')], 'answered');
  assert.equal((await verdict(jung, at)).status, 403); assert.equal((await verdict(seo, at)).status, 404);
  assert.equal((await verdict(park, at, { verdict: 'fixed', start_at: '08:50', end_at: '18:10', basis: ' ' })).status, 400);
  assert.equal((await verdict(park, at, { verdict: 'fixed', start_at: '18:10', end_at: '08:50' })).status, 400);
  assert.equal((await verdict(park, at, { verdict: 'fixed', start_at: '08:50', end_at: '18:10', basis: '출입 기록 확인' })).status, 302);
  assert.equal((await list(jung)).keys[key('jung', 3, 'missing_out')], 'decided');
  assert.match(main((await jung.get(at)).text), /출입 기록 확인/); assert.deepEqual(await n(), first);
});

test('경계: 답이 없어도 정할 수 있지만 그렇게 남고, 새 결론은 옛 결론 옆에 붙는다', async () => {
  const at = url('jung', 8, 'late_out');
  assert.equal((await verdict(park, at, { verdict: 'not_worked', basis: '저녁 식사' })).status, 302);
  assert.match(main((await jung.get(at)).text), /답 없이 정함/);
  assert.equal((await verdict(park, at, { verdict: 'worked', start_at: '18:00', end_at: '20:30', basis: '배포 작업 확인' })).status, 302);
  const text = main((await jung.get(at)).text); assert.match(text, /저녁 식사/); assert.match(text, /배포 작업 확인/);
  await assert.rejects(lab.sql('UPDATE work_check_verdicts SET basis = $1', ['x'])); await assert.rejects(lab.sql('DELETE FROM work_check_answers'));
});

test('거부: 누구도 자기 것을 정하지 못한다. 부서장의 것은 인사 담당, 인사 담당의 것은 다른 부서장이 정한다', async () => {
  const self = async (who, at = wd[1]) => { await who.get('/work-checks'); return who.post('/work-checks/self', { on: at, answer: '점심시간에 전화를 받았습니다', start_at: '12:20', end_at: '12:50' }); };
  assert.equal((await self(park)).status, 302); assert.equal((await self(park)).status, 409); assert.equal((await self(yoon)).status, 302);
  const p = url('park', 2, 'self'), y = url('yoon', 2, 'self'); const w = { verdict: 'worked', start_at: '12:20', end_at: '12:50' };
  assert.equal((await verdict(park, p, w)).status, 403); assert.equal((await verdict(yoon, p, w)).status, 302);
  assert.equal((await verdict(yoon, y, w)).status, 403); assert.equal((await verdict(seo, y, w)).status, 302);
});

test('경계: 달을 잘못 적거나 앞으로 올 달이면 400, 오늘 날짜로는 더하지 못한다', async () => {
  for (const m of ['2026-13', 'abc', '2999-01']) assert.equal((await yoon.get(`/work-checks?month=${m}`)).status, 400, m);
  const today = (await row(`SELECT to_char((now() AT TIME ZONE 'Asia/Seoul')::date, 'YYYY-MM-DD') AS d`)).d;
  assert.equal((await post(lee, '/work-checks/self', { on: today, answer: '오늘', start_at: '12:00', end_at: '12:30' })).status, 400);
});

test('핵심: 찾는 함수는 정한 기준 그대로다 (30분 미만은 아니고 30분부터)', async () => {
  const { findChecks } = await import('../src/work-checks.js');
  assert.equal(typeof findChecks, 'function');
  const put = (u, on, k, t) => lab.sql(`INSERT INTO attendance_punches(user_id, work_on, kind, punched_at) VALUES ($1, $2::date, $3, ($2 || ' ' || $4)::timestamp AT TIME ZONE 'Asia/Seoul')`, [u, on, k, t]);
  const prev = async (n) => (await row(`SELECT to_char(d, 'YYYY-MM-DD') AS d FROM generate_series(($1 || '-01')::date - 40, ($1 || '-01')::date - 1, interval '1 day') d WHERE extract(isodow FROM d) < 6 ORDER BY d DESC OFFSET $2 LIMIT 1`, [M, n])).d;
  const [a, b] = [await prev(0), await prev(1)];
  for (const [on, out] of [[a, '18:29'], [b, '18:30']]) { await put(id.kim, on, 'in', '08:55'); await put(id.kim, on, 'out', out); }
  const seen = { ...(await list(seo, a.slice(0, 7))).keys, ...(await list(seo, b.slice(0, 7))).keys };
  assert.ok(!(`${id.kim}:${a}:late_out` in seen)); assert.ok(`${id.kim}:${b}:late_out` in seen);
});

test('기록: 적은 글은 남지 않는다', async () => {
  const all = JSON.stringify(await lab.sql(`SELECT action, detail FROM audit_events WHERE action LIKE 'work_check.%'`));
  assert.match(all, /work_check.verdict/); assert.doesNotMatch(all, /저녁 식사|출입 기록|잊었습니다/);
});
