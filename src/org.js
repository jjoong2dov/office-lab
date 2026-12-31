// 조직: 소속 이력(org_assignments)과 부서장(department_heads)을 바꾸는 일, 퇴사 처리, 새 직원의 계정은 이 파일에만 둔다.
// 부서 이동, 퇴사 처리, 부서장 변경은 모두 기록(audit_events)을 같은 트랜잭션에서 남긴다. 변경이 되돌려지면 기록도 남지 않는다.
// req 는 그 변경을 시킨 요청이다 (누가·어느 요청인지 기록에 쓴다). 스크립트처럼 요청이 없으면 주지 않는다 — 그때 기록의 actor_id 는 NULL 이다.
// 기간은 starts_on 부터 ends_on 전날까지다 (ends_on 당일은 포함하지 않는다). ends_on 이 NULL 이면 지금 소속이다.
// 날짜를 주지 않았을 때의 오늘은 DB 시계의 한국 날짜다 (44편). 발령이 한국 날짜로 반영되므로, DB 의 시간대가 달라도 어긋나지 않게 한다.

import { record } from './audit.js';
import { leaveCourses, lockCoursesOf } from './courses.js';
import { withTransaction } from './db.js';
import { closeDueBeforeLeaving } from './drinks.js';
import { TODAY, employed } from './employed.js';

// 날짜는 'YYYY-MM-DD' 글자로 맞춘다. Date 를 받으면 그 날짜(로컬 기준)로 바꾼다.
function toDay(v) {
  if (v instanceof Date && !Number.isNaN(v.getTime())) {
    const p = (n) => String(n).padStart(2, '0');
    return `${v.getFullYear()}-${p(v.getMonth() + 1)}-${p(v.getDate())}`;
  }
  if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)) return v;
  throw new Error('날짜는 YYYY-MM-DD 로 적어 주세요.');
}

// 부서(또는 직급)를 옮긴다. 한 트랜잭션에서
//   1) 열린 소속을 ends_on = onDate 로 닫고  2) 새 소속을 onDate 부터 열고  3) users 의 지금 소속·직급을 바꾼다.
// ends_on 당일은 옛 소속에 포함되지 않으므로 두 기간은 겹치지 않는다.
// title 을 주지 않으면 직급은 그대로, onDate 를 주지 않으면 오늘이다.
// 중간에 실패하면 전부 되돌리고 오류를 던진다.
export async function transferUser(pool, values) {
  return withTransaction(pool, (client) => transferIn(client, values));
}

// 부서 이동의 안쪽. 부르는 쪽의 트랜잭션 안에서 같은 일을 한다. 인사 발령(personnel.js)이 부서장과 함께 바꿀 때도 이것을 부른다.
export async function transferIn(client, { userId, departmentId, title, onDate, req } = {}) {
  // 같은 사람을 동시에 옮기지 못하게 사용자 줄을 잠근다.
  const user = (await client.query(
    'SELECT id, department_id, title, status FROM users WHERE id = $1 FOR UPDATE', [userId])).rows[0];
  if (!user) throw new Error('없는 사용자입니다.');
  if (user.status !== 'active') throw new Error('퇴사한 사람은 옮길 수 없습니다.');
  const dept = (await client.query('SELECT id, name FROM departments WHERE id = $1', [departmentId])).rows[0];
  if (!dept) throw new Error('없는 부서입니다.');

  const newTitle = title === undefined || title === null ? user.title : String(title);
  // pg 는 bigint 를 문자열로 돌려주므로 글자로 맞춰 비교한다.
  if (String(user.department_id) === String(dept.id) && user.title === newTitle) {
    throw new Error('이미 그 부서·직급입니다. 바뀌는 것이 없습니다.');
  }

  const day = (await client.query(
    `SELECT to_char(COALESCE($1::date, ${TODAY}), 'YYYY-MM-DD') AS day`,
    [onDate === undefined || onDate === null ? null : toDay(onDate)])).rows[0].day;

  const open = (await client.query(
    `SELECT id, starts_on > $2::date AS starts_later FROM org_assignments
      WHERE user_id = $1 AND ends_on IS NULL FOR UPDATE`, [user.id, day])).rows[0];
  if (!open) throw new Error('열린 소속이 없습니다. 소속 이력을 먼저 확인하세요.');
  if (open.starts_later) throw new Error('지금 소속의 시작일보다 앞선 날짜로는 옮길 수 없습니다.');

  // 옮기는 날로 닫는다. 시작한 바로 그날 옮기면 ends_on = starts_on 인 길이 0 의 줄이 남는다.
  await client.query('UPDATE org_assignments SET ends_on = $2::date WHERE id = $1', [open.id, day]);
  await client.query(
    `INSERT INTO org_assignments(user_id, department_id, title, starts_on) VALUES ($1, $2, $3, $4::date)`,
    [user.id, dept.id, newTitle, day]);
  await client.query('UPDATE users SET department_id = $2, title = $3 WHERE id = $1', [user.id, dept.id, newTitle]);
  // 옮기기 전에 열어 둔 역할 살펴보기 화면(61편)은 옛것이 된다. 이동을 모르고 계속 쓰기로 정하지 않게.
  if (String(user.department_id) !== String(dept.id)) await client.query('UPDATE user_roles SET rev = rev + 1 WHERE user_id = $1', [user.id]);
  // 기록에는 이전·이후 부서 번호만 남긴다.
  await record(client, req, {
    action: 'user.transfer', resourceType: 'user', resourceId: user.id, result: 'ok',
    detail: { from_department_id: Number(user.department_id), to_department_id: Number(dept.id) },
  });
  return { userId: user.id, departmentId: dept.id, departmentName: dept.name, title: newTitle, onDate: day };
}

// 재직 중인 시스템 관리자가 한 명은 남게 하는 자물쇠 (61편). 역할을 정하는 일과 화면의 퇴사 처리가 트랜잭션의 맨 앞에서 부른다.
export const lockAdmins = (client) => client.query(`SELECT pg_advisory_xact_lock(hashtextextended('system-admins', 0))`);

// 이 사람 말고 재직 중인 시스템 관리자가 있는가. lockAdmins 뒤에 부른다.
export async function hasOtherAdmin(client, userId) {
  const { rowCount } = await client.query(
    `SELECT 1 FROM user_roles r JOIN users u ON u.id = r.user_id
      WHERE r.role = 'system_admin' AND r.user_id <> $1 AND ${employed('u')} LIMIT 1`, [userId]);
  return rowCount > 0;
}

// 퇴사 처리. 계정 행은 지우지 않는다 (글의 작성자는 계속 users.id 로 이어진다). 한 트랜잭션에서
//   1) users.status = 'left', left_on = onDate  2) 열린 소속을 ends_on = onDate 로 닫고  3) 그 사람의 세션을 모두 지운다.
//   4) 앞으로의 교육 신청을 취소하고 대기자를 올린다 (73편).
//   5) 마감하는 때가 이미 지난 커피 주문은, 이 사람 것이 남게 먼저 마감으로 적는다 (83편).
// left_on 과 ends_on 은 모두 '그날부터 직원이 아닌 날'이다 (당일은 기간에 포함하지 않는다).
// onDate 를 주지 않으면 오늘이다. 이미 퇴사한 사람, 없는 사용자는 오류를 던지고 아무것도 바꾸지 않는다.
export async function offboardUser(pool, { userId, onDate, req } = {}) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    if (req) await lockAdmins(client);

    // 교육 줄은 사용자 줄보다 먼저 잠근다. 신청·취소와 같은 순서라 서로 기다리다 멈추지 않는다.
    const courseIds = await lockCoursesOf(client, userId);
    await closeDueBeforeLeaving(client, userId);   // 커피 주문의 줄도 같은 까닭으로 먼저 잠근다 (83편)
    // 부서 이동과 동시에 일어나지 않게 사용자 줄을 잠근다.
    const user = (await client.query('SELECT id, status FROM users WHERE id = $1 FOR UPDATE', [userId])).rows[0];
    if (!user) throw new Error('없는 사용자입니다.');
    if (user.status !== 'active') throw new Error('이미 퇴사한 사람입니다.');
    // 처리하는 사람의 관리자 역할을 그사이에 다른 사람이 거두었으면, 이 사람이 마지막일 수 있다. 스크립트(req 없음)는 전처럼 막지 않는다.
    if (req && !await hasOtherAdmin(client, user.id)) throw new Error('재직 중인 마지막 시스템 관리자는 퇴사 처리할 수 없습니다.');

    const day = (await client.query(
      `SELECT to_char(COALESCE($1::date, ${TODAY}), 'YYYY-MM-DD') AS day`,
      [onDate === undefined || onDate === null ? null : toDay(onDate)])).rows[0].day;

    const open = (await client.query(
      `SELECT id, starts_on > $2::date AS starts_later FROM org_assignments
        WHERE user_id = $1 AND ends_on IS NULL FOR UPDATE`, [user.id, day])).rows[0];
    if (open?.starts_later) throw new Error('지금 소속의 시작일보다 앞선 날짜로는 퇴사 처리할 수 없습니다.');

    await client.query(`UPDATE users SET status = 'left', left_on = $2::date WHERE id = $1`, [user.id, day]);
    // 열린 소속을 퇴사일로 닫는다. 퇴사한 사람에게는 열린 소속이 없다.
    if (open) await client.query('UPDATE org_assignments SET ends_on = $2::date WHERE id = $1', [open.id, day]);
    // 이미 열려 있던 로그인도 끊는다.
    const gone = await client.query('DELETE FROM sessions WHERE user_id = $1', [user.id]);
    await record(client, req, { action: 'user.offboard', resourceType: 'user', resourceId: user.id, result: 'ok' });
    await leaveCourses(client, { userId: user.id, courseIds, req });

    await client.query('COMMIT');
    return { userId: user.id, onDate: day, sessions: gone.rowCount };
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
}

// 새 직원의 계정과 소속 이력. 첫날(startsOn)부터 로그인할 수 있고, 소속과 입사일도 그날부터다. 번호를 돌려준다.
// 이미 있는 아이디면 아무것도 넣지 않고 null. 부르는 쪽(onboarding.js, people-import.js)의 트랜잭션 안에서만 부르고, 기록도 그쪽이 남긴다.
export async function createNewUser(client, { username, passwordHash, displayName, title, departmentId, startsOn }) {
  const { rows: [user] } = await client.query(
    `INSERT INTO users(username, display_name, title, password_hash, department_id, starts_on, hired_on)
     VALUES ($1, $2, $3, $4, $5, $6::date, $6::date) ON CONFLICT (username) DO NOTHING RETURNING id`,
    [username, displayName, title, passwordHash, departmentId, startsOn]);
  if (!user) return null;
  await client.query(
    'INSERT INTO org_assignments(user_id, department_id, title, starts_on) VALUES ($1, $2, $3, $4::date)', [user.id, departmentId, title, startsOn]);
  return user.id;
}

// 오지 않은 새 직원의 계정을 막는다. 퇴사 처리와 같은 상태(left)가 되고, 열린 소속은 시작한 날로 닫아 길이 0 의 줄로 남는다.
// 하루도 직원이 아니었으므로 left_on 도 그 시작한 날이다. 이미 퇴사 처리한 계정이면 그대로 둔다. 부르는 쪽의 트랜잭션 안에서만 부른다.
export async function closeNewUser(client, { userId, req }) {
  const courseIds = await lockCoursesOf(client, userId);   // 첫날이 지났으면 교육을 신청해 두었을 수 있다 (73편)
  await closeDueBeforeLeaving(client, userId);   // 커피 주문도 (83편)
  const { rows: [user] } = await client.query('SELECT status FROM users WHERE id = $1 FOR UPDATE', [userId]);
  if (user.status === 'left') return;
  const { rows: [closed] } = await client.query(
    'UPDATE org_assignments SET ends_on = starts_on WHERE user_id = $1 AND ends_on IS NULL RETURNING ends_on::text AS day', [userId]);
  await client.query(`UPDATE users SET status = 'left', left_on = $2::date WHERE id = $1`, [userId, closed.day]);
  await client.query('DELETE FROM sessions WHERE user_id = $1', [userId]);
  await leaveCourses(client, { userId, courseIds, req });
}

// 부서장을 바꾼다. 한 트랜잭션에서
//   1) 열린 부서장 줄을 ends_on = onDate 로 닫고  2) userId 가 있으면 onDate 부터 새 줄을 연다 (userId 가 null 이면 공석).
// 부서장이 될 사람은 재직 중이고 지금 그 부서에 있어야 한다. onDate 를 주지 않으면 오늘이다.
// 이미 올린 결재 문서의 결재선은 바뀌지 않는다 (단계에 사람으로 고정되어 있다).
export async function setDepartmentHead(pool, values) {
  return withTransaction(pool, (client) => setHeadIn(client, values));
}

// 부서장 변경의 안쪽. 부르는 쪽의 트랜잭션 안에서 같은 일을 한다 (인사 발령도 부른다).
export async function setHeadIn(client, { departmentId, userId, onDate, req } = {}) {
  // 빠뜨린 값(undefined)을 공석으로 읽지 않는다. 공석은 null 로 분명히 적는다.
  if (userId === undefined) throw new Error('부서장이 될 사람을 적어 주세요. 공석으로 두려면 null 을 줍니다.');
  // 같은 부서의 부서장을 동시에 바꾸지 못하게 부서 줄을 잠근다.
  const dept = (await client.query('SELECT id, name FROM departments WHERE id = $1 FOR NO KEY UPDATE', [departmentId])).rows[0];
  if (!dept) throw new Error('없는 부서입니다.');

  // 확인한 뒤 저장 전에 퇴사하거나 부서를 옮기지 않게 사용자 줄도 잠근다.
  let user = null;
  if (userId !== null) {
    user = (await client.query(`SELECT u.id, u.display_name, u.department_id, ${employed('u')} AS employed FROM users u WHERE u.id = $1 FOR SHARE`, [userId])).rows[0];
    if (!user) throw new Error('없는 사용자입니다.');
    if (!user.employed) throw new Error('퇴사한 사람이나 첫날 전인 사람은 부서장이 될 수 없습니다.');
    if (String(user.department_id) !== String(dept.id)) throw new Error('그 부서에 있는 사람만 부서장이 될 수 있습니다. 부서를 먼저 옮기세요.');
  }

  const day = (await client.query(
    `SELECT to_char(COALESCE($1::date, ${TODAY}), 'YYYY-MM-DD') AS day`,
    [onDate === undefined || onDate === null ? null : toDay(onDate)])).rows[0].day;

  const open = (await client.query(
    'SELECT id, user_id FROM department_heads WHERE department_id = $1 AND ends_on IS NULL', [dept.id])).rows[0];
  if (!open && !user) throw new Error('이미 부서장이 공석입니다. 바뀌는 것이 없습니다.');
  if (open && user && String(open.user_id) === String(user.id)) throw new Error('이미 그 부서의 부서장입니다. 바뀌는 것이 없습니다.');

  // 기간이 겹치지 않게, 열린 줄의 시작일이나 닫힌 줄의 종료일보다 앞선 날짜는 받지 않는다.
  const { overlaps } = (await client.query(
    `SELECT EXISTS (SELECT 1 FROM department_heads
                     WHERE department_id = $1 AND COALESCE(ends_on, starts_on) > $2::date) AS overlaps`, [dept.id, day])).rows[0];
  if (overlaps) throw new Error('앞선 부서장 기간과 겹치는 날짜로는 바꿀 수 없습니다.');

  if (open) await client.query('UPDATE department_heads SET ends_on = $2::date WHERE id = $1', [open.id, day]);
  if (user) {
    await client.query('INSERT INTO department_heads(department_id, user_id, starts_on) VALUES ($1, $2, $3::date)', [dept.id, user.id, day]);
  }
  // 기록에는 이전·이후 사람 번호만 남긴다.
  await record(client, req, {
    action: 'department.head_change', resourceType: 'department', resourceId: dept.id, result: 'ok',
    detail: { from_user_id: open ? Number(open.user_id) : null, to_user_id: user ? Number(user.id) : null },
  });
  return { departmentId: dept.id, departmentName: dept.name, userId: user?.id ?? null, displayName: user?.display_name ?? null, onDate: day };
}
