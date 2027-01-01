// 교육 신청과 대기 (73편): courses, course_signups, course_events 를 읽고 바꾸는 일은 이 파일에만 둔다.
// 한 명이 취소하면 같은 트랜잭션 안에서 대기 1번이 확정된다. 누가 올라가는지는 whoMovesUp 하나가 정한다.
// 잠그는 순서는 늘 같다: 사람의 신청 자물쇠(lockSignupsOf) → 교육 줄(번호 순서) → 사용자 줄. 퇴사 처리(org.js)도 이 순서다.
//   신청·취소의 이력과 기록을 넣으면 사용자 줄이 (외래 키로) 잠긴다. 그래서 사용자 줄을 먼저 잠그고 교육을 기다리면 서로 물린다.
// 기록(audit_events)에 이름과 글은 넣지 않는다. 업무 오류는 TaskError 다. 날짜는 한국 날짜, 'YYYY-MM-DD' 글자다.
import { isDay } from './approval-delegation.js';
import { record } from './audit.js';
import { readTx, withTransaction } from './db.js';
import { employed } from './employed.js';
import { mustBeOn } from './features.js';
import { openInTx } from './pause.js';
import { canCreateCourse, canManageCourse } from './policy.js';
import { todayInSeoul } from './stock.js';
import { TaskError, readText } from './tasks.js';

export const NAME_MAX = 100;
export const PLACE_MAX = 60;
export const SEATS_MAX = 200;
export const WAIT_LIMIT = 50;
export const INFO_MAX = 2000;
export const REASON_MAX = 200;

const fail = (status, message) => { throw new TaskError(status, message); };
const isId = (v) => /^\d{1,15}$/.test(String(v));

// ── 규칙 ─────────────────────────────────────
// 빈자리만큼 올라갈 대기자의 id 를 순서대로. DB 도 시계도 쓰지 않는다. signups 는 [{ id, status }] 이고 순서는 상관없다.
// heldOn(교육 날짜)과 today 도 받지만 지금은 보지 않는다. 날짜에 따라 달라지는 규칙이 생기면 쓴다.
export function whoMovesUp({ seats, signups }) {
  const free = Math.max(0, seats - signups.filter((s) => s.status === 'in').length);
  return signups.filter((s) => s.status === 'waiting').map((s) => s.id).sort((a, b) => Number(a) - Number(b)).slice(0, free);
}

// ── 읽기 ─────────────────────────────────────
const COURSE = `
  SELECT c.id, c.name, to_char(c.held_on, 'YYYY-MM-DD') AS held_on, c.place, c.seats, c.wait_max, to_char(c.closes_on, 'YYYY-MM-DD') AS closes_on,
         c.info, c.owner_id, o.display_name AS owner_name, o.status = 'left' AS owner_left, c.cancelled_at, c.cancel_reason, c.rev,
         (SELECT count(*)::int FROM course_signups s WHERE s.course_id = c.id AND s.status = 'in') AS in_count,
         (SELECT count(*)::int FROM course_signups s WHERE s.course_id = c.id AND s.status = 'waiting') AS waiting_count
    FROM courses c JOIN users o ON o.id = c.owner_id`;

// 알릴 것이 있는데 본인이 아직 안 봤나 (SQL 조건): 교육이 취소됐거나, 대기에서 확정됐거나.
// 확정된 것을 본 뒤에 교육이 취소되면 다시 안 본 것이 된다.
const UNSEEN = `(s.status <> 'cancelled' AND CASE WHEN c.cancelled_at IS NOT NULL THEN s.seen_at IS NULL OR s.seen_at < c.cancelled_at
  ELSE s.promoted_at IS NOT NULL AND s.seen_at IS NULL END)`;

// 앞으로의 교육(past 면 지난 것과 취소된 것)과 나의 상태(mine: in, waiting, none)
export async function listCourses(db, user, { past = false } = {}) {
  const today = await todayInSeoul(db);
  const { rows } = await db.query(
    `SELECT v.*, COALESCE((SELECT s.status FROM course_signups s WHERE s.course_id = v.id AND s.user_id = $1 AND s.status <> 'cancelled'), 'none') AS mine
       FROM (${COURSE} WHERE ${past ? '(c.held_on < $2::date OR c.cancelled_at IS NOT NULL)' : 'c.held_on >= $2::date AND c.cancelled_at IS NULL'}) v
      ORDER BY v.held_on ${past ? 'DESC' : 'ASC'}, v.id ${past ? 'DESC' : 'ASC'}`, [user.id, today]);
  return { today, courses: rows };
}

// 교육 하나와 나의 신청. 없으면 null. 명단과 이력은 담당일 때만 읽고, 아니면 null 이다.
export async function loadCourse(pool, user, id) {
  if (!isId(id)) return null;
  return readTx(pool, async (db) => {
    const { rows: [course] } = await db.query(`${COURSE} WHERE c.id = $1`, [id]);
    if (!course) return null;
    const { rows: [mine = null] } = await db.query(
      `SELECT s.id, s.status, s.promoted_at, ${UNSEEN} AS unseen,
              (SELECT count(*)::int FROM course_signups w WHERE w.course_id = s.course_id AND w.status = 'waiting' AND w.id <= s.id) AS place
         FROM course_signups s JOIN courses c ON c.id = s.course_id WHERE s.course_id = $1 AND s.user_id = $2 AND s.status <> 'cancelled'`, [id, user.id]);
    const found = { course, mine, today: await todayInSeoul(db), roster: null, events: null };
    if (!canManageCourse(user, course)) return found;
    found.roster = (await db.query(
      `SELECT s.id, s.status, s.created_at, s.promoted_at, s.seen_at, ${UNSEEN} AS unseen,
              u.display_name, u.title, d.name AS department_name, u.status = 'left' AS has_left
         FROM course_signups s JOIN courses c ON c.id = s.course_id JOIN users u ON u.id = s.user_id JOIN departments d ON d.id = u.department_id
        WHERE s.course_id = $1 ORDER BY array_position(ARRAY['in', 'waiting', 'cancelled'], s.status), s.id`, [id])).rows;
    found.events = (await db.query(
      `SELECT e.id, e.kind, e.created_at, u.display_name AS who, a.display_name AS actor, e.actor_id = s.user_id AS by_self,
              p.kind AS cause_kind, pu.display_name AS cause_who
         FROM course_events e LEFT JOIN course_signups s ON s.id = e.signup_id LEFT JOIN users u ON u.id = s.user_id LEFT JOIN users a ON a.id = e.actor_id
         LEFT JOIN course_events p ON p.id = e.cause_id LEFT JOIN course_signups ps ON ps.id = p.signup_id LEFT JOIN users pu ON pu.id = ps.user_id
        WHERE e.course_id = $1 ORDER BY e.id`, [id])).rows;
    return found;
  });
}

// 홈에 나올 것: 대기하다 확정됐거나, 신청한 교육이 취소됐는데 아직 그 교육 화면을 열지 않은 것
export async function listMyNews(db, user) {
  return (await db.query(
    `SELECT c.id, c.name, to_char(c.held_on, 'YYYY-MM-DD') AS held_on, c.cancelled_at IS NOT NULL AS is_off, COALESCE(c.cancelled_at, s.promoted_at) AS since
       FROM course_signups s JOIN courses c ON c.id = s.course_id WHERE s.user_id = $1 AND ${UNSEEN} ORDER BY c.held_on, c.id`, [user.id])).rows;
}

// 보여 준 것(loadCourse 의 결과)을 봤음으로 적는다. 화면을 읽은 뒤에 교육이 취소됐으면 그 소식은 못 본 것이므로 적지 않는다.
// 입력을 멈춘 동안(63편)에는 적지 않는다. 다시 열면 그때 적힌다.
export async function markSeen(pool, { course, mine }) {
  if (!mine?.unseen) return;
  await withTransaction(pool, async (client) => {
    if (!await openInTx(client)) return;
    const { rows: [now] } = await client.query('SELECT cancelled_at IS NOT NULL AS is_off FROM courses WHERE id = $1 FOR SHARE', [course.id]);
    if (now.is_off !== (course.cancelled_at !== null)) return;
    await client.query('UPDATE course_signups SET seen_at = clock_timestamp() WHERE id = $1', [mine.id]);
  });
}

// ── 쓰기: 교육 ─────────────────────────────────
function readCount(raw, name, min, max) {
  const text = raw.trim();
  if (!/^\d{1,4}$/.test(text) || Number(text) < min || Number(text) > max) fail(400, `‘${name}’ 칸은 ${min}에서 ${max} 사이의 숫자로 적어 주세요.`);
  return Number(text);
}

// 교육을 만들고 번호를 돌려준다. 만든 사람이 담당이다.
export async function createCourse(pool, { values, req }) {
  if (!canCreateCourse(req.user)) fail(403, '교육은 경영지원팀만 만들 수 있습니다.');
  const name = readText(values.name, { name: '이름', max: NAME_MAX });
  const place = readText(values.place, { name: '장소', max: PLACE_MAX });
  const seats = readCount(values.seats, '정원', 1, SEATS_MAX);
  const waitMax = readCount(values.wait_max, '대기 인원', 0, WAIT_LIMIT);
  const info = values.info.trim() === '' ? '' : readText(values.info, { name: '안내', max: INFO_MAX, lines: true });
  if (!isDay(values.held_on)) fail(400, '교육 날짜는 실제로 있는 날로 적어 주세요.');
  if (!isDay(values.closes_on)) fail(400, '신청 마감일은 실제로 있는 날로 적어 주세요.');
  if (values.closes_on > values.held_on) fail(400, `신청 마감일은 교육 날짜(${values.held_on})와 같거나 그 앞이어야 합니다.`);
  return withTransaction(pool, async (client) => {
    await mustBeOn(client, 'courses');
    const today = await todayInSeoul(client);
    if (values.closes_on < today) fail(400, `신청 마감일은 오늘(${today})부터 적을 수 있습니다.`);
    const { rows: [{ id }] } = await client.query(
      `INSERT INTO courses(name, held_on, place, seats, wait_max, closes_on, info, owner_id) VALUES ($1, $2::date, $3, $4, $5, $6::date, $7, $8) RETURNING id`,
      [name, values.held_on, place, seats, waitMax, values.closes_on, info, req.user.id]);
    await record(client, req, { action: 'course.create', resourceType: 'course', resourceId: id, detail: { seats, wait_max: waitMax } });
    return id;
  });
}

// 교육 줄을 잠근 뒤에 읽는다. 기다리는 동안 바뀐 것까지 보인다. 없으면 404.
async function lockCourse(client, id) {
  const { rowCount } = isId(id) ? await client.query('SELECT 1 FROM courses WHERE id = $1 FOR UPDATE', [id]) : { rowCount: 0 };
  if (!rowCount) fail(404, '없는 교육입니다.');
  return (await client.query(`${COURSE} WHERE c.id = $1`, [id])).rows[0];
}

async function addEvent(client, { courseId, signupId = null, kind, actorId = null, causeId = null }) {
  return (await client.query(
    `INSERT INTO course_events(course_id, signup_id, kind, actor_id, cause_id, created_at) VALUES ($1, $2, $3, $4, $5, clock_timestamp()) RETURNING id`,
    [courseId, signupId, kind, actorId, causeId])).rows[0].id;
}

// 빈자리만큼 대기자를 확정한다. 교육 줄을 잠근 트랜잭션에서만 부른다. causeId 는 자리가 난 까닭이 된 이력이다.
async function moveUp(client, { course, causeId, today, req }) {
  const { rows: signups } = await client.query(`SELECT id, status FROM course_signups WHERE course_id = $1 AND status <> 'cancelled'`, [course.id]);
  for (const signupId of whoMovesUp({ seats: course.seats, signups, heldOn: course.held_on, today })) {
    await client.query(`UPDATE course_signups SET status = 'in', promoted_at = clock_timestamp() WHERE id = $1`, [signupId]);
    await addEvent(client, { courseId: course.id, signupId, kind: 'promote', causeId });
    // 사람이 고른 것이 아니므로 누가는 비운다. 어느 요청에서 났는지는 request_id 로 이어진다.
    await record(client, req, { action: 'course.promote', resourceType: 'course', resourceId: course.id, actorId: null, detail: { signup_id: Number(signupId) } });
  }
}

// 담당이 하는 일의 앞부분: 잠그고, 담당인지(403), 취소되거나 지나지 않았는지, 옛 화면이 아닌지(409) 본다.
async function lockToManage(client, { id, rev, user }) {
  const course = await lockCourse(client, id);
  if (!canManageCourse(user, course)) fail(403, '교육을 바꾸는 것은 담당만 할 수 있습니다.');
  if (course.cancelled_at) fail(409, '이미 취소된 교육입니다.');
  const today = await todayInSeoul(client);
  if (course.held_on < today) fail(409, '이미 지난 교육입니다.');
  if (rev !== String(course.rev)) fail(409, '보고 있는 사이에 교육이 바뀌었습니다. 아래의 지금 내용을 확인해 주세요.');
  return { course, today };
}

// 정원을 늘린다. 늘어난 만큼 대기자가 순서대로 확정된다. 줄일 수는 없다.
export async function addSeats(pool, { id, values, req }) {
  await withTransaction(pool, async (client) => {
    const { course, today } = await lockToManage(client, { id, rev: values.rev, user: req.user });
    const seats = readCount(values.seats, '정원', 1, SEATS_MAX);
    if (seats <= course.seats) fail(400, `정원은 지금(${course.seats}명)보다 늘리는 것만 됩니다.`);
    await client.query('UPDATE courses SET seats = $2, rev = rev + 1 WHERE id = $1', [course.id, seats]);
    const causeId = await addEvent(client, { courseId: course.id, kind: 'seats', actorId: req.user.id });
    await record(client, req, { action: 'course.seats', resourceType: 'course', resourceId: course.id, detail: { from: course.seats, to: seats } });
    await moveUp(client, { course: { ...course, seats }, causeId, today, req });
  });
}

// 교육을 취소한다. 신청은 그대로 두고, 그 뒤로는 신청도 취소도 받지 않는다.
export async function callOff(pool, { id, values, req }) {
  await withTransaction(pool, async (client) => {
    const { course } = await lockToManage(client, { id, rev: values.rev, user: req.user });
    const reason = readText(values.reason, { name: '까닭', max: REASON_MAX });
    await client.query('UPDATE courses SET cancelled_at = clock_timestamp(), cancel_reason = $2, rev = rev + 1 WHERE id = $1', [course.id, reason]);
    await addEvent(client, { courseId: course.id, kind: 'off', actorId: req.user.id });
    await record(client, req, { action: 'course.off', resourceType: 'course', resourceId: course.id });
  });
}

// ── 쓰기: 신청과 취소 ─────────────────────────────
// 한 사람의 신청과 퇴사 처리를 차례로 세운다. 교육 줄보다 먼저 잡아야, 퇴사 처리가 잠글 교육을 고른 뒤에 새 신청이 끼어들지 않는다.
const lockSignupsOf = (client, userId) => client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 73))', [`course-signups:${Number(userId)}`]);

const activeSignup = async (client, courseId, userId) => (await client.query(
  `SELECT id, status FROM course_signups WHERE course_id = $1 AND user_id = $2 AND status <> 'cancelled'`, [courseId, userId])).rows[0];

// 내 이름으로만 신청한다. 이미 신청했으면 아무것도 하지 않는다.
export async function signUp(pool, { id, req }) {
  const me = req.user.id;
  await withTransaction(pool, async (client) => {
    await lockSignupsOf(client, me);
    const course = await lockCourse(client, id);
    if (await activeSignup(client, course.id, me)) return;
    // 로그인을 확인한 뒤 여기까지 오는 사이에 퇴사 처리됐을 수 있다.
    const { rowCount } = await client.query(`SELECT 1 FROM users u WHERE u.id = $1 AND ${employed('u')} FOR SHARE`, [me]);
    if (!rowCount) fail(403, '재직 중인 사람만 신청할 수 있습니다.');
    if (course.cancelled_at) fail(409, '취소된 교육입니다. 신청을 받지 않습니다.');
    if (course.closes_on < await todayInSeoul(client)) fail(409, '신청 마감일이 지났습니다.');
    // 대기자가 있으면 자리가 비어 있어도 그 뒤에 선다.
    let status = null;
    if (course.in_count < course.seats && course.waiting_count === 0) status = 'in';
    else if (course.waiting_count < course.wait_max) status = 'waiting';
    if (status === null) fail(409, '자리와 대기가 모두 찼습니다');
    const { rows: [signup] } = await client.query(
      'INSERT INTO course_signups(course_id, user_id, status, created_at) VALUES ($1, $2, $3, clock_timestamp()) RETURNING id', [course.id, me, status]);
    await addEvent(client, { courseId: course.id, signupId: signup.id, kind: 'signup', actorId: me });
    await record(client, req, { action: 'course.signup', resourceType: 'course', resourceId: course.id, detail: { signup_id: Number(signup.id), status } });
  });
}

// 신청 하나를 취소하고, 난 자리가 있으면 대기자를 올린다. 교육 줄을 잠근 뒤에만 부른다.
async function cancelSignup(client, { course, signup, today, req, detail = {} }) {
  await client.query(`UPDATE course_signups SET status = 'cancelled', cancelled_at = clock_timestamp() WHERE id = $1`, [signup.id]);
  const causeId = await addEvent(client, { courseId: course.id, signupId: signup.id, kind: 'cancel', actorId: req?.user?.id ?? null });
  await record(client, req, {
    action: 'course.cancel', resourceType: 'course', resourceId: course.id, detail: { signup_id: Number(signup.id), status: signup.status, ...detail },
  });
  if (signup.status === 'in') await moveUp(client, { course, causeId, today, req });
}

// 내 신청을 취소한다. 이미 취소했으면 아무것도 하지 않는다.
export async function cancelMine(pool, { id, req }) {
  const me = req.user.id;
  await withTransaction(pool, async (client) => {
    const course = await lockCourse(client, id);
    const signup = await activeSignup(client, course.id, me);
    if (!signup) {
      const { rowCount } = await client.query('SELECT 1 FROM course_signups WHERE course_id = $1 AND user_id = $2 LIMIT 1', [course.id, me]);
      if (!rowCount) fail(409, '신청하지 않은 교육입니다.');
      return;
    }
    if (course.cancelled_at) fail(409, '교육이 취소돼 신청을 바꿀 수 없습니다.');
    const today = await todayInSeoul(client);
    if (course.held_on <= today) fail(409, '취소는 교육 전날까지만 됩니다. 못 가면 담당에게 직접 연락해 주세요.');
    await cancelSignup(client, { course, signup, today, req });
  });
}

// ── 퇴사 ─────────────────────────────────────
// 퇴사 처리의 앞부분. 사용자 줄을 잠그기 전에 부른다. 이 사람이 신청한 앞으로의 교육을 번호 순서대로 잠그고, 그 번호를 돌려준다.
export async function lockCoursesOf(client, userId) {
  await lockSignupsOf(client, userId);
  const { rows } = await client.query(
    `SELECT c.id FROM courses c WHERE c.held_on > $2::date AND c.cancelled_at IS NULL
        AND EXISTS (SELECT 1 FROM course_signups s WHERE s.course_id = c.id AND s.user_id = $1 AND s.status <> 'cancelled') ORDER BY c.id FOR UPDATE`,
    [userId, await todayInSeoul(client)]);
  return rows.map((c) => c.id);
}

// 퇴사 처리의 뒷부분. 위에서 잠근 교육의 신청을 취소하고 대기자를 올린다. 잠그기를 기다리는 사이에 본인이 취소한 것은 넘어간다.
export async function leaveCourses(client, { userId, courseIds, req }) {
  const today = await todayInSeoul(client);
  for (const id of courseIds) {
    const course = await lockCourse(client, id);
    const signup = await activeSignup(client, id, userId);
    if (signup) await cancelSignup(client, { course, signup, today, req, detail: { offboard: true } });
  }
}
