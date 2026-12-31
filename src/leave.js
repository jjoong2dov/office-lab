// 연차: leave_rules 와 leave_entries 를 읽고 더하는 일은 이 파일에만 둔다. 계산은 leave-calc.js 가 한다.
// 두 표는 추가만 한다 (고치기·지우기는 DB 트리거가 막는다). "오늘"은 서울 날짜다.
import { isDay, seoulToday } from './approval-delegation.js';
import { record } from './audit.js';
import { withTransaction } from './db.js';
import { employed } from './employed.js';
import { leaveBalance, leavePeriod } from './leave-calc.js';

export const REASON_MAX = 200;
export const ADJUST_MAX = 30;

// 업무 오류. 경로가 status 로 답하고 message 를 화면에 보여 준다.
export class LeaveError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const bad = (message) => { throw new LeaveError(400, message); };

// 연차에서 쓸 수 있는 날짜인가. 9999년은 다음 기념일의 연도가 다섯 자리가 되어 받지 않는다.
export const isLeaveDay = (v) => isDay(v) && v < '9999';
const isHalfStep = (n) => typeof n === 'number' && Number.isInteger(n * 2);

const USER = `
  SELECT u.id, u.display_name, u.title, u.status, d.name AS department_name, to_char(u.hired_on, 'YYYY-MM-DD') AS hired_on
    FROM users u JOIN departments d ON d.id = u.department_id`;

export async function findLeaveUser(db, id) {
  return (await db.query(`${USER} WHERE u.id = $1`, [id])).rows[0] ?? null;
}

// 재직 중인 모든 사람
export async function listLeaveUsers(db) {
  return (await db.query(`${USER} WHERE ${employed('u')} ORDER BY d.id, u.id`)).rows;
}

// 사람마다 on 기준의 연차. users 와 같은 순서의 배열이고, 계산할 수 없는 사람은 null 이다.
export async function balancesOf(db, users, on) {
  // pg 는 numeric 을 글자로 돌려주므로 float8 로 받는다 (0.5 단위라 오차가 없다).
  const { rows: rules } = await db.query(
    `SELECT to_char(effective_from, 'YYYY-MM-DD') AS effective_from, min_years, days::float8 AS days FROM leave_rules`);
  const { rows: entries } = await db.query(
    `SELECT user_id, kind, to_char(on_day, 'YYYY-MM-DD') AS on_day, days::float8 AS days, reason
       FROM leave_entries WHERE user_id = ANY($1::bigint[]) ORDER BY on_day, id`, [users.map((u) => u.id)]);
  const { rows: requests } = await db.query(
    `SELECT user_id, to_char(start_on, 'YYYY-MM-DD') AS start_on, days::float8 AS days
       FROM leave_requests WHERE user_id = ANY($1::bigint[]) AND status = 'pending'`, [users.map((u) => u.id)]);
  const byUser = Map.groupBy(entries, (e) => e.user_id);
  const pendingByUser = Map.groupBy(requests, (r) => r.user_id);
  return users.map((u) => {
    // 어느 해의 연차인지는 시작하는 날로 정한다.
    const period = leavePeriod(u.hired_on, on);
    const pending = (pendingByUser.get(u.id) ?? [])
      .filter((r) => period && r.start_on >= period.periodStart && r.start_on <= period.periodEnd)
      .reduce((n, r) => n + r.days, 0);
    return leaveBalance({ hiredOn: u.hired_on, rules, entries: byUser.get(u.id) ?? [], on, pending });
  });
}

// 여러 사람이 날마다 쓴 휴가 일수 (45편). 취소로 돌아온 것은 빼고, 연차 담당의 조정은 넣지 않는다. 다 돌아온 날은 나오지 않는다.
// half 는 반차가 오전('am')인지 오후('pm')인지이고, 모르거나 반차가 아니면 null.
export async function leaveTakenOf(db, userIds, from, to) {
  return (await db.query(
    `SELECT user_id, to_char(on_day, 'YYYY-MM-DD') AS on_day, -sum(days)::float8 AS days, max(half) AS half
       FROM leave_entries WHERE user_id = ANY($1::bigint[]) AND on_day BETWEEN $2::date AND $3::date AND kind IN ('use', 'cancel')
      GROUP BY user_id, on_day HAVING sum(days) < 0`, [userIds, from, to])).rows;
}

// 한 사람의 하루에 적힌 휴가 사용과 취소 (45편). 이유는 읽지 않는다.
export async function leaveHistory(db, userId, onDay) {
  return (await db.query(
    `SELECT 'leave' AS type, created_at AS at, kind, abs(days)::float8 AS days, half
       FROM leave_entries WHERE user_id = $1 AND on_day = $2::date AND kind IN ('use', 'cancel') ORDER BY created_at, id`, [userId, onDay])).rows;
}

// since 뒤에 적힌 휴가 사용과 취소 (46편). 이유는 읽지 않는다.
export async function leaveSince(db, userIds, from, to, since) {
  return (await db.query(
    `SELECT user_id, to_char(on_day, 'YYYY-MM-DD') AS work_on, kind, created_at AS at, abs(days)::float8 AS days
       FROM leave_entries
      WHERE kind IN ('use', 'cancel') AND created_at > $4 AND user_id = ANY($1::bigint[]) AND on_day BETWEEN $2::date AND $3::date
      ORDER BY created_at, id`, [userIds, from, to, since])).rows;
}

// from 부터 to 까지의 회사 쉬는 날 (45편). 토·일은 들어 있지 않다.
export async function holidaysBetween(db, from, to) {
  return (await db.query(
    `SELECT to_char(on_day, 'YYYY-MM-DD') AS day FROM company_holidays WHERE on_day BETWEEN $1::date AND $2::date ORDER BY on_day`, [from, to])).rows.map((r) => r.day);
}

// from 부터 to 까지의 회사 쉬는 날과 그 이름 (51편). Map('YYYY-MM-DD' → 이름)
export async function holidayNames(db, from, to) {
  const { rows } = await db.query(
    `SELECT to_char(on_day, 'YYYY-MM-DD') AS day, name FROM company_holidays WHERE on_day BETWEEN $1::date AND $2::date`, [from, to]);
  return new Map(rows.map((r) => [r.day, r.name]));
}

// 조정 한 줄을 더한다. days 와 onDay, reason 은 화면에서 온 글자 그대로 받는다. 할 수 있는 사람인지는 경로가 먼저 본다.
export async function addAdjustment(pool, { userId, onDay, days, reason, req }) {
  if (!isLeaveDay(onDay)) bad('날짜는 실제로 있는 날을 YYYY-MM-DD 로 적어 주세요.');
  const n = /^[+-]?\d{1,2}(\.\d)?$/.test(days) ? Number(days) : NaN;
  if (!isHalfStep(n) || n === 0 || Math.abs(n) > ADJUST_MAX) {
    bad(`일수는 -${ADJUST_MAX} ~ ${ADJUST_MAX} 사이에서 0 이 아닌 0.5 단위로 적어 주세요.`);
  }
  const text = reason.trim();
  if (text === '') bad('이유를 적어 주세요.');
  if ([...text].length > REASON_MAX) bad(`이유는 ${REASON_MAX}자까지 적을 수 있습니다.`);
  if (text.includes('\0')) bad('이유에 저장할 수 없는 글자가 들어 있습니다.');

  await withTransaction(pool, async (client) => {
    // 확인한 뒤 저장하기 전에 입사일이 바뀌지 않게 잠근다.
    const { rows: [user] } = await client.query(
      `SELECT id, to_char(hired_on, 'YYYY-MM-DD') AS hired_on FROM users WHERE id = $1 FOR SHARE`, [userId]);
    if (!user) throw new LeaveError(404, '없는 사용자입니다.');
    if (!user.hired_on) bad('입사일이 없어 조정할 수 없습니다.');
    if (onDay < user.hired_on) bad(`입사일(${user.hired_on})보다 앞선 날짜로는 조정할 수 없습니다.`);
    await client.query(
      `INSERT INTO leave_entries(user_id, kind, on_day, days, reason, created_by) VALUES ($1, 'adjust', $2::date, $3, $4, $5)`,
      [user.id, onDay, n, text, req.user.id]);
    // 이유는 기록에 넣지 않는다.
    await record(client, req, { action: 'leave.adjust', resourceType: 'user', resourceId: user.id, result: 'ok', detail: { days: n } });
  });
}

// 규칙 한 벌(effectiveFrom 이 같은 줄들)을 한 번에 더한다. rows 는 { min_years, days } 의 배열.
// 하나라도 틀리면 오류를 던지고 아무것도 넣지 않는다. 내일 이후로만 더하므로 이미 지난 기념일의 발생은 바뀌지 않는다.
export async function addLeaveRules(pool, { effectiveFrom, rows, req } = {}) {
  if (!isLeaveDay(effectiveFrom)) bad('적용 시작일은 실제로 있는 날을 YYYY-MM-DD 로 적어 주세요.');
  if (!Array.isArray(rows) || !rows.some((r) => r?.min_years === 0)) bad('규칙 한 벌에는 0년 줄이 있어야 합니다.');
  for (const r of rows) {
    if (!Number.isInteger(r?.min_years) || r.min_years < 0) bad('햇수는 0 이상의 정수여야 합니다.');
    if (!isHalfStep(r.days) || r.days < 0) bad('일수는 0 이상의 0.5 단위여야 합니다.');
  }
  if (new Set(rows.map((r) => r.min_years)).size !== rows.length) bad('같은 햇수의 줄이 두 번 들어 있습니다.');

  try {
    await withTransaction(pool, async (client) => {
      if (effectiveFrom <= await seoulToday(client)) bad('새 규칙은 내일 이후 날짜로만 더할 수 있습니다.');
      const { rowCount } = await client.query('SELECT 1 FROM leave_rules WHERE effective_from = $1::date LIMIT 1', [effectiveFrom]);
      if (rowCount > 0) throw new LeaveError(409, '같은 적용 시작일의 규칙이 이미 있습니다.');
      let zeroId;
      for (const r of rows) {
        const { rows: [made] } = await client.query(
          'INSERT INTO leave_rules(effective_from, min_years, days) VALUES ($1::date, $2, $3) RETURNING id', [effectiveFrom, r.min_years, r.days]);
        if (r.min_years === 0) zeroId = made.id;
      }
      // 한 벌에 기록 한 줄. 대상 번호는 그 벌의 0년 줄이다.
      await record(client, req, {
        action: 'leave.rules_add', resourceType: 'leave_rule', resourceId: zeroId, result: 'ok', detail: { effective_from: effectiveFrom },
      });
    });
  } catch (e) {
    // 같은 날짜의 두 벌이 동시에 오면 둘 다 0년 줄이 있으므로 UNIQUE 가 한쪽을 막는다.
    if (e.code === '23505') throw new LeaveError(409, '같은 적용 시작일의 규칙이 이미 있습니다.');
    throw e;
  }
}
