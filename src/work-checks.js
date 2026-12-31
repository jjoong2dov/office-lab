// 근무 확인: work_check_answers(본인의 답)와 work_check_verdicts(결론)를 읽고 더하는 일은 이 파일에만 둔다.
// 확인할 것은 저장하지 않는다. 볼 때마다 findChecks 가 기록에서 다시 찾는다.
// 찍힌 시각이 곧 일한 시간은 아니다. 여기서는 물어볼 것을 찾기만 하고, 일한 시간이었는지는 사람이 적은 결론에만 있다.
// 누가 보고 누가 정하는지는 policy.js, 정한 근무 시각은 work-rules.js 에 있다.
import { isDay, seoulToday } from './approval-delegation.js';
import { TIME_RE, addDays, dayHistory, recognizedOf } from './attendance.js';
import { record } from './audit.js';
import { withTransaction } from './db.js';
import { TODAY, employed } from './employed.js';
import { holidaysBetween, leaveHistory, leaveTakenOf } from './leave.js';
import { countInto } from './menu-counts.js';
import { canAnswerWorkCheck, canDecideWorkCheck, canReadWorkCheck } from './policy.js';
import { WORK_RULES } from './work-rules.js';

export const TEXT_MAX = 500;
export const KINDS = {
  missing_in: '출근 기록 없음', missing_out: '퇴근 기록 없음', missing_day: '출근·퇴근 모두 없음',
  on_leave: '휴가인데 기록 있음', off_day: '쉬는 날인데 기록 있음', late_out: '늦은 퇴근', self: '본인이 더함',
};
export const VERDICTS = { worked: '일한 시간이 있었다', not_worked: '일한 시간이 아니다', fixed: '기록이 틀렸다' };

// 업무 오류. 경로가 status 로 답하고 message 를 화면에 보여 준다.
export class WorkCheckError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const fail = (status, message) => { throw new WorkCheckError(status, message); };

// ── 찾기 (DB 도 시계도 쓰지 않는다) ──────────────────────────
const minutes = (time) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
const isWeekend = (day) => [0, 6].includes(new Date(`${day}T00:00:00Z`).getUTCDay());
export const isOffDay = (d) => isWeekend(d.workOn) || Boolean(d.holiday);

// days: 한 사람의 하루마다 { userId, workOn: 'YYYY-MM-DD', holiday: 회사 쉬는 날인가, leave: 그날 쓴 휴가 일수(0, 0.5, 1), in, out }.
//   in, out 은 인정되는 시각 'HH:MM' 이고 없으면 null. 볼 날만 준다 (오늘과 앞날, 입사 전과 퇴사 뒤는 부르는 쪽이 뺀다).
// rules: work-rules.js 의 WORK_RULES.
// 확인할 것 { userId, workOn, kind } 의 배열을 days 의 순서대로 돌려준다. 쉬는 날과 하루 휴가에는 그 까닭 하나만 묻는다.
export function findChecks({ days, rules }) {
  const found = [];
  for (const d of days) {
    const hasIn = d.in !== null, hasOut = d.out !== null;
    const add = (kind) => found.push({ userId: d.userId, workOn: d.workOn, kind });
    if (isOffDay(d)) {
      if (hasIn || hasOut) add('off_day');
    } else if (d.leave >= 1) {
      if (hasIn || hasOut) add('on_leave');
    } else {
      if (!hasIn && !hasOut) {
        if (d.leave === 0) add('missing_day');
      } else if (!hasIn) add('missing_in');
      else if (!hasOut) add('missing_out');
      if (hasOut && minutes(d.out) - minutes(rules.end) >= rules.lateOutMinutes) add('late_out');
    }
  }
  return found;
}

// ── 읽기 ─────────────────────────────────────
export const checkKey = (c) => `${c.userId}:${c.workOn}:${c.kind}`;
export const toId = (v) => (/^\d{1,15}$/.test(String(v)) ? String(v) : null);

// 지금 그 부서의 부서장. 재직 중이고 지금 그 부서에 있어야 한다 (auth.js 의 isHead 와 같은 뜻).
const HEAD = `SELECT h.user_id FROM department_heads h JOIN users x ON x.id = h.user_id AND x.department_id = h.department_id
   WHERE h.starts_on <= ${TODAY} AND (h.ends_on IS NULL OR h.ends_on > ${TODAY}) AND ${employed('x')}`;

// 사람과, 누가 정하는지를 가리는 데 쓰는 값. userIds 를 주지 않으면 모두(퇴사한 사람도)다.
//   head_id 지금 부서의 부서장, other_head_id 번호가 가장 작은 다른 부서의 부서장. 없으면 null.
export async function peopleOf(db, userIds = null) {
  const { rows } = await db.query(
    `SELECT u.id AS user_id, u.display_name, u.title, d.name AS department_name,
            to_char(coalesce(u.hired_on, u.starts_on), 'YYYY-MM-DD') AS first_on, to_char(u.left_on, 'YYYY-MM-DD') AS left_on,
            EXISTS (SELECT 1 FROM user_roles r WHERE r.user_id = u.id AND r.role = 'hr_manager') AS is_hr,
            (${HEAD} AND h.department_id = u.department_id LIMIT 1) AS head_id,
            (${HEAD} AND h.department_id <> u.department_id AND h.user_id <> u.id ORDER BY h.department_id LIMIT 1) AS other_head_id
       FROM users u JOIN departments d ON d.id = u.department_id
      WHERE $1::bigint[] IS NULL OR u.id = ANY($1::bigint[]) ORDER BY d.id, u.id`, [userIds]);
  return rows;
}

const inService = (person, day) => (person.first_on === null || day >= person.first_on) && (person.left_on === null || day < person.left_on);

// 사람마다 from 부터 to 까지(어제까지만)의 하루하루. findChecks 가 받는 모양이다.
export async function daysOf(db, people, from, to, today) {
  const last = to < today ? to : addDays(today, -1);
  if (people.length === 0 || last < from) return [];
  const ids = people.map((p) => p.user_id);
  const holidays = new Set(await holidaysBetween(db, from, last));
  const times = new Map((await recognizedOf(db, ids, from, last)).map((r) => [`${r.user_id}:${r.work_on}:${r.kind}`, r.time]));
  const leaves = new Map((await leaveTakenOf(db, ids, from, last)).map((r) => [`${r.user_id}:${r.on_day}`, r]));
  const days = [];
  for (let day = from; day <= last; day = addDays(day, 1)) {
    for (const p of people) {
      if (!inService(p, day)) continue;
      const leave = leaves.get(`${p.user_id}:${day}`);
      days.push({
        userId: p.user_id, workOn: day, holiday: holidays.has(day), leave: leave?.days ?? 0, half: leave?.half ?? null,
        in: times.get(`${p.user_id}:${day}:in`) ?? null, out: times.get(`${p.user_id}:${day}:out`) ?? null,
      });
    }
  }
  return days;
}

// 답이나 결론이 적힌 확인거리와 그 상태. 기록이 정정돼 더는 찾아지지 않아도 여기에는 남는다.
async function writtenOf(db, userIds, from, to) {
  const { rows } = await db.query(
    `SELECT user_id AS "userId", to_char(work_on, 'YYYY-MM-DD') AS "workOn", kind, bool_or(decided) AS decided,
            coalesce(max(at) FILTER (WHERE NOT decided) > max(at) FILTER (WHERE decided), false) AS "answeredAfter"
       FROM (SELECT user_id, work_on, kind, false AS decided, created_at AS at FROM work_check_answers
             UNION ALL SELECT user_id, work_on, kind, true, created_at FROM work_check_verdicts) w
      WHERE user_id = ANY($1::bigint[]) AND work_on BETWEEN $2::date AND $3::date GROUP BY user_id, work_on, kind`, [userIds, from, to]);
  return rows;
}

// 적힌 확인거리마다 쓰이는 결론 하나 (46편). 답만 있고 결론이 없으면 verdict 가 null 이다. 정한 순서대로 준다.
export async function conclusionsOf(db, userIds, from, to) {
  return (await db.query(
    `SELECT w.user_id AS "userId", to_char(w.work_on, 'YYYY-MM-DD') AS "workOn", w.kind, v.verdict,
            to_char(v.start_at, 'HH24:MI') AS start_at, to_char(v.end_at, 'HH24:MI') AS end_at
       FROM (SELECT user_id, work_on, kind FROM work_check_answers UNION SELECT user_id, work_on, kind FROM work_check_verdicts) w
       LEFT JOIN LATERAL (SELECT * FROM work_check_verdicts x
                           WHERE x.user_id = w.user_id AND x.work_on = w.work_on AND x.kind = w.kind ORDER BY x.id DESC LIMIT 1) v ON true
      WHERE w.user_id = ANY($1::bigint[]) AND w.work_on BETWEEN $2::date AND $3::date ORDER BY v.id`, [userIds, from, to])).rows;
}

// 근무를 마감한 달 'YYYY-MM' 의 모음 (46편). 그 달에는 답도 결론도 적지 못한다. 실제로 막는 것은 DB 트리거다.
async function closedMonths(db) {
  return new Set((await db.query(`SELECT to_char(month, 'YYYY-MM') AS month FROM work_closings`)).rows.map((r) => r.month));
}

// 찾은 것과 적힌 것을 합친다. state: waiting(답 기다림), answered(답이 왔고 결론 없음), decided(결론 있음).
async function checksOf(db, people, from, to, today) {
  const days = await daysOf(db, people, from, to, today);
  const checks = new Map(findChecks({ days, rules: WORK_RULES }).map((c) => [checkKey(c), { ...c, state: 'waiting', found: true, answeredAfter: false }]));
  for (const { decided, answeredAfter, ...c } of await writtenOf(db, people.map((p) => p.user_id), from, to)) {
    checks.set(checkKey(c), { ...c, state: decided ? 'decided' : 'answered', found: checks.has(checkKey(c)) || c.kind === 'self', answeredAfter });
  }
  return { days, checks: [...checks.values()] };
}

export const monthEnd = (month) => addDays(`${addDays(`${month}-01`, 31).slice(0, 7)}-01`, -1);
const monthBefore = (day) => addDays(`${day.slice(0, 7)}-01`, -1).slice(0, 7);

// 화면에서 온 달. 비어 있으면 지난달이고, 모양이 틀렸거나 앞으로 올 달이면 오류다.
export function readMonth(raw, today) {
  if (raw === undefined || raw === '') return monthBefore(today);
  if (typeof raw !== 'string' || !/^\d{4}-\d{2}$/.test(raw) || !isDay(`${raw}-01`)) fail(400, '달은 2027-02 모양으로 적어 주세요.');
  if (raw > today.slice(0, 7)) fail(400, '아직 오지 않은 달은 볼 수 없습니다.');
  return raw;
}

// 한 달의 확인할 것. viewer 가 볼 수 있는 사람의 것만 읽으므로, 볼 수 없는 것은 건수에도 없다.
// total 은 살펴본 날수: 사람마다 일하는 평일(휴가도 넣는다)과, 쉬는 날이라도 확인할 것이 있는 날.
export async function listMonth(db, viewer, rawMonth) {
  const today = await seoulToday(db);
  const month = readMonth(rawMonth, today);
  const people = (await peopleOf(db)).filter((p) => canReadWorkCheck(viewer, p));
  const { days, checks } = await checksOf(db, people, `${month}-01`, monthEnd(month), today);
  const byId = new Map(people.map((p) => [p.user_id, p]));
  const byDay = new Map(days.map((d) => [`${d.userId}:${d.workOn}`, d]));
  const looked = new Set(days.filter((d) => !isOffDay(d)).map((d) => `${d.userId}:${d.workOn}`));
  for (const c of checks) looked.add(`${c.userId}:${c.workOn}`);
  const rows = checks.map((c) => {
    const person = byId.get(c.userId);
    return { ...c, person, day: byDay.get(`${c.userId}:${c.workOn}`) ?? null, mine: canAnswerWorkCheck(viewer, person), canDecide: canDecideWorkCheck(viewer, person) };
  }).sort((a, b) => (a.workOn < b.workOn ? -1 : a.workOn > b.workOn ? 1 : 0));
  return { month, thisMonth: today.slice(0, 7), closed: (await closedMonths(db)).has(month), total: looked.size, checks: rows };
}

// 확인거리 하나와 지금까지의 일(시간 순서). 볼 수 없거나 없는 확인거리면 null.
export async function findCheck(db, viewer, { userId, workOn, kind }) {
  if (toId(userId) === null || !isDay(workOn) || !Object.hasOwn(KINDS, kind)) return null;
  const [person] = await peopleOf(db, [toId(userId)]);
  if (!canReadWorkCheck(viewer, person)) return null;
  const { days, checks } = await checksOf(db, [person], workOn, workOn, await seoulToday(db));
  const check = checks.find((c) => c.kind === kind);
  if (!check) return null;
  return { ...check, person, day: days[0] ?? null, closed: (await closedMonths(db)).has(workOn.slice(0, 7)) };
}

// 그 하루에 있었던 일을 모두 시간 순서로. type: punch, correction, leave, answer, verdict.
export async function historyOf(db, { userId, workOn, kind }) {
  const events = [...await dayHistory(db, userId, workOn), ...await leaveHistory(db, userId, workOn)];
  const written = await db.query(
    `SELECT 'answer' AS type, a.created_at AS at, a.id, a.answer AS text, NULL AS verdict, NULL::boolean AS answered,
            to_char(a.start_at, 'HH24:MI') AS start_at, to_char(a.end_at, 'HH24:MI') AS end_at, u.display_name AS by
       FROM work_check_answers a JOIN users u ON u.id = a.user_id WHERE a.user_id = $1 AND a.work_on = $2::date AND a.kind = $3
     UNION ALL
     SELECT 'verdict', v.created_at, v.id, v.basis, v.verdict, v.answered, to_char(v.start_at, 'HH24:MI'), to_char(v.end_at, 'HH24:MI'), u.display_name
       FROM work_check_verdicts v JOIN users u ON u.id = v.decided_by WHERE v.user_id = $1 AND v.work_on = $2::date AND v.kind = $3
      ORDER BY at, type, id`, [userId, workOn, kind]);
  const last = written.rows.findLast((w) => w.type === 'verdict');
  events.push(...written.rows.map((w) => ({ ...w, current: w === last })));
  return events.sort((a, b) => a.at - b.at);
}

// 본인이 더하기 전에 보여 줄 그날. 더할 수 없는 날이면 오류다.
async function selfDay(db, userId, on) {
  const today = await seoulToday(db);
  if (!isDay(on)) fail(400, '날짜는 실제로 있는 날을 YYYY-MM-DD 로 적어 주세요.');
  if (on >= today) fail(400, '지난 날만 더할 수 있습니다. 오늘 것은 내일부터 적어 주세요.');
  const [person] = await peopleOf(db, [userId]);
  const [day] = await daysOf(db, [person], on, on, today);
  if (!day) fail(400, `입사일(${person.first_on})보다 앞선 날은 더할 수 없습니다.`);
  if ((await closedMonths(db)).has(on.slice(0, 7))) fail(409, '근무를 마감한 달입니다. 빠진 것은 인사 담당에게 정정을 부탁해 주세요.');
  return day;
}
const hasSelf = async (db, userId, on) => (await db.query(
  `SELECT 1 FROM work_check_answers WHERE user_id = $1 AND work_on = $2::date AND kind = 'self' LIMIT 1`, [userId, on])).rowCount > 0;

export async function readSelfDay(db, userId, on) {
  return { day: await selfDay(db, userId, on), exists: await hasSelf(db, userId, on) };
}

// 메뉴의 근무 확인 옆 숫자: 내가 답할 것(지난달과 이번 달) + 내가 정할 것(답이 왔고 결론이 없는 것. 달을 가리지 않는다).
export function withWorkChecks(pool) {
  return async (req, res, next) => {
    if (req.user) await countInto(pool, req, 'work_checks', (db) => countWorkChecks(db, req.user));
    next();
  };
}

async function countWorkChecks(db, user) {
  const today = await seoulToday(db);
  const me = await peopleOf(db, [user.id]);
  const { checks } = await checksOf(db, me, `${monthBefore(today)}-01`, today, today);
  const closed = await closedMonths(db);   // 마감한 달은 할 수 있는 일이 없어 세지 않는다
  const { rows } = await db.query(
    `SELECT DISTINCT a.user_id, to_char(a.work_on, 'YYYY-MM') AS month, a.work_on, a.kind FROM work_check_answers a
      WHERE a.user_id <> $1 AND NOT EXISTS (
        SELECT 1 FROM work_check_verdicts v WHERE v.user_id = a.user_id AND v.work_on = a.work_on AND v.kind = a.kind)`, [user.id]);
  const answered = rows.filter((a) => !closed.has(a.month));
  const people = answered.length === 0 ? [] : await peopleOf(db, [...new Set(answered.map((a) => a.user_id))]);
  const decidable = new Set(people.filter((p) => canDecideWorkCheck(user, p)).map((p) => p.user_id));
  return checks.filter((c) => c.state === 'waiting' && !closed.has(c.workOn.slice(0, 7))).length + answered.filter((a) => decidable.has(a.user_id)).length;
}

// ── 적기 ─────────────────────────────────────
function readText(raw, name) {
  const text = raw.replaceAll('\r\n', '\n').trim();
  if (text === '') fail(400, `${name} 적어 주세요.`);
  if ([...text].length > TEXT_MAX) fail(400, `${name} ${TEXT_MAX}자까지 적을 수 있습니다.`);
  if (text.includes('\0')) fail(400, '저장할 수 없는 글자가 들어 있습니다.');
  return text;
}

// 두 시각. 둘 다 비었으면 [null, null] 이고, required 면 둘 다 있어야 한다.
function readTimes(values, required) {
  const { start_at: start, end_at: end } = values;
  if (start === '' && end === '' && !required) return [null, null];
  if (!TIME_RE.test(start) || !TIME_RE.test(end)) fail(400, `시작과 끝 시각을 ${required ? '' : '둘 다 비우거나 '}둘 다 09:05 모양으로 적어 주세요.`);
  if (start >= end) fail(400, '끝 시각은 시작 시각보다 늦어야 합니다.');
  return [start, end];
}

const INSERT_ANSWER = `INSERT INTO work_check_answers(user_id, work_on, kind, answer, start_at, end_at) VALUES ($1, $2::date, $3, $4, $5::time, $6::time)`;
// 적은 글은 기록에 넣지 않는다. 대상은 누구의 것인지다.
const audit = (db, req, action, check, detail = {}) => record(db, req, {
  action, resourceType: 'user', resourceId: check.userId, detail: { kind: check.kind, ...detail },
});

// 본인의 답. 본인인지와 있는 확인거리인지는 경로가 먼저 본다.
export async function addAnswer(pool, { check, values, req }) {
  const text = readText(values.answer, '답을');
  const [start, end] = readTimes(values, false);
  await withTransaction(pool, async (client) => {
    await client.query(INSERT_ANSWER, [check.userId, check.workOn, check.kind, text, start, end]);
    await audit(client, req, 'work_check.answer', check);
  });
}

// 기록에 안 나타나는 것을 본인이 더한다. 같은 날에 하나뿐이다. 동시에 두 번 와도 하나만 들어가게 사람마다 차례를 세운다.
export async function addSelf(pool, { values, req }) {
  const check = { userId: req.user.id, workOn: values.on, kind: 'self' };
  const text = readText(values.answer, '무엇을 했는지');
  const [start, end] = readTimes(values, true);
  await withTransaction(pool, async (client) => {
    await selfDay(client, check.userId, check.workOn);
    await client.query(`SELECT pg_advisory_xact_lock(hashtextextended('work_check:' || $1::bigint, 0))`, [check.userId]);
    if (await hasSelf(client, check.userId, check.workOn)) fail(409, '그날에 더한 것이 이미 있습니다. 덧붙일 말은 그 화면에서 답으로 적어 주세요.');
    await client.query(INSERT_ANSWER, [check.userId, check.workOn, check.kind, text, start, end]);
    await audit(client, req, 'work_check.answer', check);
  });
  return check;
}

// 결론. 정할 수 있는 사람인지는 경로가 먼저 본다. 앞의 결론은 그대로 두고 덧붙인다.
export async function addVerdict(pool, { check, values, req }) {
  const { verdict } = values;
  if (!Object.hasOwn(VERDICTS, verdict)) fail(400, '결론을 셋 가운데 하나로 골라 주세요.');
  const [start, end] = readTimes(values, verdict !== 'not_worked');
  if (verdict === 'not_worked' && start !== null) fail(400, '일한 시간이 아니라면 시각을 비워 주세요.');
  const text = readText(values.basis, '근거를');
  await withTransaction(pool, async (client) => {
    await client.query(
      `INSERT INTO work_check_verdicts(user_id, work_on, kind, verdict, start_at, end_at, basis, answered, decided_by)
       SELECT $1, $2::date, $3, $4, $5::time, $6::time, $7,
              EXISTS (SELECT 1 FROM work_check_answers WHERE user_id = $1 AND work_on = $2::date AND kind = $3), $8`,
      [check.userId, check.workOn, check.kind, verdict, start, end, text, req.user.id]);
    await audit(client, req, 'work_check.verdict', check, { verdict });
  });
}
