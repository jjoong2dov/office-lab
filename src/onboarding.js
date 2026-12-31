// 입사 준비: onboardings, onboarding_tasks, onboarding_task_log 를 읽고 바꾸는 일은 이 파일에만 둔다.
// 계정과 소속 이력을 만들고 막는 것은 org.js 가 같은 트랜잭션에서 한다. 누가 할 수 있는지는 policy.js 가 정한다.
// 오늘은 DB 시계의 한국 날짜다. 늦었는지, 남은 날이 며칠인지는 저장하지 않고 볼 때마다 센다.
// 잠그는 순서는 늘 입사 예정자 → 할 일 → 사용자다.
import crypto from 'node:crypto';
import { isDay } from './approval-delegation.js';
import { hashPassword } from './auth.js';
import { record } from './audit.js';
import { withTransaction } from './db.js';
import { countInto } from './menu-counts.js';
import { closeNewUser, createNewUser } from './org.js';
import { isKey } from './orders.js';
import { canDoOnboardingTask } from './policy.js';
import { todayInSeoul } from './stock.js';

// 할 일 목록. department 가 null 이면 입사할 부서가 맡는다. daysBefore 는 입사일 며칠 전까지인가.
// 여기를 고쳐도 이미 만든 할 일은 바뀌지 않는다.
export const ACCOUNT = 'account';   // 손으로 끝내지 못하고, 계정을 만들면 끝난다
export const TASKS = [
  { code: ACCOUNT, label: '계정 만들기', department: '경영지원팀', daysBefore: 3 },
  { code: 'laptop', label: '노트북 준비', department: '개발팀', daysBefore: 3 },
  { code: 'desk', label: '자리와 출입 카드', department: '경영지원팀', daysBefore: 1 },
  { code: 'papers', label: '근로계약서 주고받기와 서류 확인', department: '경영지원팀', daysBefore: 0 },
  { code: 'guide', label: '첫날 안내할 사람 정하기', department: null, daysBefore: 1 },
];

export const NAME_MAX = 50;
export const TITLE_MAX = 50;
export const NOTE_MAX = 200;
export const USERNAME_PATTERN = '[a-z][a-z0-9]{2,19}';
const USERNAME_RE = new RegExp(`^${USERNAME_PATTERN}$`);

// 업무 오류. status 는 응답 코드, message 는 화면에 보여 줄 말이다. newKey 면 화면을 새 submit_key 로 다시 그린다.
export class OnboardingError extends Error {
  constructor(status, message, { newKey = false } = {}) { super(message); this.status = status; this.newKey = newKey; }
}
const fail = (status, message, more) => { throw new OnboardingError(status, message, more); };

const toId = (v) => (/^\d{1,15}$/.test(String(v)) ? String(v) : null);

// 한 줄로 적는 글자. 맞으면 다듬은 값을 돌려준다.
function oneLine(value, max, name) {
  const text = value.trim();
  if (text === '' || [...text].length > max || /\p{Cc}/u.test(text)) fail(400, `${name} 1자에서 ${max}자 사이로 한 줄에 적어 주세요.`);
  return text;
}

// ── 읽기 ─────────────────────────────────────
const TODAY = `(now() AT TIME ZONE 'Asia/Seoul')::date`;

export async function listDepartments(db) {
  return (await db.query('SELECT id, name FROM departments ORDER BY id')).rows;
}

// 첫날로 고를 수 있는 날: 오늘부터 1년 뒤의 같은 날까지
export async function startRange(db) {
  const { rows: [r] } = await db.query(
    `SELECT to_char(t, 'YYYY-MM-DD') AS first, to_char(t + interval '1 year', 'YYYY-MM-DD') AS last
       FROM (SELECT (clock_timestamp() AT TIME ZONE 'Asia/Seoul')::date AS t OFFSET 0) x`);
  return r;
}

// 기다리는 사람. 첫날이 가까운 순서. days_left 는 첫날까지 남은 날(지났으면 음수), tasks_left 는 안 끝난 할 일 수다.
export async function listWaiting(db) {
  return (await db.query(
    `SELECT o.id, o.display_name, o.title, d.name AS department_name, to_char(o.starts_on, 'YYYY-MM-DD') AS starts_on,
            o.starts_on - ${TODAY} AS days_left,
            (SELECT count(*)::int FROM onboarding_tasks t WHERE t.onboarding_id = o.id AND t.done_at IS NULL) AS tasks_left
       FROM onboardings o JOIN departments d ON d.id = o.department_id
      WHERE o.status = 'waiting' ORDER BY o.starts_on, o.id`)).rows;
}

const TASK_STATE = `CASE WHEN t.done_at IS NOT NULL THEN 'done' WHEN t.due_on < ${TODAY} THEN 'late' WHEN t.due_on = ${TODAY} THEN 'today' ELSE 'open' END`;

// 안 끝난 일. 입사한 사람의 것도 나오고, 취소한 사람의 것은 나오지 않는다. departmentId 를 주면 그 부서가 맡은 것만.
export async function listOpenTasks(db, { departmentId = null } = {}) {
  return (await db.query(
    `SELECT t.id, t.onboarding_id, t.label, o.display_name, o.status, d.name AS department_name,
            to_char(t.due_on, 'YYYY-MM-DD') AS due_on, ${TASK_STATE} AS state
       FROM onboarding_tasks t JOIN onboardings o ON o.id = t.onboarding_id JOIN departments d ON d.id = t.department_id
      WHERE t.done_at IS NULL AND o.status <> 'cancelled' AND ($1::bigint IS NULL OR t.department_id = $1)
      ORDER BY t.due_on, t.id`, [departmentId])).rows;
}

// 한 사람과 할 일과 기록. 없으면 null.
export async function findOnboarding(db, rawId) {
  const id = toId(rawId);
  if (id === null) return null;
  const { rows: [o] } = await db.query(
    `SELECT o.id, o.display_name, o.title, o.status, o.user_id, o.cancel_note, o.created_at, o.closed_at, d.name AS department_name,
            to_char(o.starts_on, 'YYYY-MM-DD') AS starts_on, o.starts_on - ${TODAY} AS days_left,
            u.username, u.status AS user_status, c.display_name AS creator, x.display_name AS closer
       FROM onboardings o JOIN departments d ON d.id = o.department_id JOIN users c ON c.id = o.created_by
       LEFT JOIN users u ON u.id = o.user_id LEFT JOIN users x ON x.id = o.closed_by
      WHERE o.id = $1`, [id]);
  if (!o) return null;
  const { rows: tasks } = await db.query(
    `SELECT t.id, t.code, t.label, t.department_id, d.name AS department_name, to_char(t.due_on, 'YYYY-MM-DD') AS due_on,
            t.done_at, u.display_name AS done_by, ${TASK_STATE} AS state
       FROM onboarding_tasks t JOIN departments d ON d.id = t.department_id LEFT JOIN users u ON u.id = t.done_by
      WHERE t.onboarding_id = $1 ORDER BY t.due_on, t.id`, [id]);
  const { rows: log } = await db.query(
    `SELECT l.id, l.action, l.note, l.at, t.label, u.display_name AS by_name
       FROM onboarding_task_log l JOIN onboarding_tasks t ON t.id = l.task_id JOIN users u ON u.id = l.by_user
      WHERE t.onboarding_id = $1 ORDER BY l.id DESC`, [id]);
  return { ...o, tasks, log };
}

// 로그인한 요청마다 메뉴의 숫자를 읽어 둔다: 내 부서가 맡았고, 끝낼 날이 됐거나 지났는데 안 끝난 일. withCounts 다음에 온다.
export function withOnboarding(pool) {
  return async (req, res, next) => {
    if (req.user) {
      await countInto(pool, req, 'onboarding', async (db) => (await db.query(
        `SELECT count(*)::int AS n FROM onboarding_tasks t JOIN onboardings o ON o.id = t.onboarding_id
          WHERE t.done_at IS NULL AND o.status <> 'cancelled' AND t.department_id = $1 AND t.due_on <= ${TODAY}`,
        [req.user.departmentId])).rows[0].n);
    }
    next();
  };
}

// ── 넣기 ─────────────────────────────────────
// 화면에서 온 입사 예정자. 할 일까지 한 트랜잭션에 넣고 번호를 돌려준다. 같은 화면에서 두 번 눌렀으면 처음 번호를 돌려준다.
export async function createOnboarding(pool, { values, req }) {
  const name = oneLine(values.display_name, NAME_MAX, '이름은');
  const title = oneLine(values.title, TITLE_MAX, '직급은');
  if (!isDay(values.starts_on)) fail(400, '첫날은 실제로 있는 날로 적어 주세요.');
  if (!isKey(values.submit_key)) fail(400, '화면의 확인 값이 없습니다. 내용을 확인하고 다시 눌러 주세요.', { newKey: true });
  return withTransaction(pool, async (client) => {
    const { rows: [department] } = await client.query('SELECT id FROM departments WHERE id = $1', [toId(values.department)]);
    if (!department) fail(400, '입사할 부서를 골라 주세요.');

    // 다시 보낸 것인지 먼저 본다. 그래야 자정을 넘겨 다시 눌러도 처음 것으로 간다. 동시에 왔으면 여기서 앞의 것을 기다린다.
    const { rows: [made] } = await client.query(
      `INSERT INTO onboardings(display_name, department_id, title, starts_on, created_by, submit_key)
       VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (submit_key) DO NOTHING RETURNING id`,
      [name, department.id, title, values.starts_on, req.user.id, values.submit_key]);
    if (!made) {
      const { rows: [before] } = await client.query(
        `SELECT id, (display_name, department_id, title, starts_on, created_by) = ($2, $3::bigint, $4, $5::date, $6::bigint) AS same
           FROM onboardings WHERE submit_key = $1`, [values.submit_key, name, department.id, title, values.starts_on, req.user.id]);
      if (!before.same) fail(409, '이 화면에서 이미 저장한 것과 내용이 다릅니다. 저장한 것은 그대로 있습니다. 한 명을 더 넣으려는 것이면 한 번 더 눌러 주세요.', { newKey: true });
      return before.id;
    }

    const range = await startRange(client);
    if (values.starts_on < range.first || values.starts_on > range.last) fail(400, `첫날은 오늘(${range.first})부터 ${range.last} 까지로 적어 주세요.`);
    for (const task of TASKS) {
      const { rowCount } = await client.query(
        `INSERT INTO onboarding_tasks(onboarding_id, code, label, department_id, due_on)
         SELECT $1, $2, $3, d.id, greatest($4::date - $5::int, $6::date) FROM departments d
          WHERE CASE WHEN $7::text IS NULL THEN d.id = $8 ELSE d.name = $7 END`,
        [made.id, task.code, task.label, values.starts_on, task.daysBefore, range.first, task.department, department.id]);
      if (rowCount !== 1) throw new Error(`TASKS 의 ${task.code}: 맡을 부서가 없습니다.`);   // 할 일이 소리 없이 빠지지 않게 멈춘다
    }
    await record(client, req, { action: 'onboarding.create', resourceType: 'onboarding', resourceId: made.id, detail: { department_id: Number(department.id) } });
    return made.id;
  });
}

// ── 할 일 ─────────────────────────────────────
// 끝냄(done)이나 되돌림(undone). 입사 예정자의 번호를 돌려준다. 없으면 null. 확인 순서: 403 → 409 → 400.
export async function changeTask(pool, { taskId, action, note = '', req }) {
  const id = toId(taskId);
  if (id === null) return null;
  return withTransaction(pool, async (client) => {
    // 취소와 같이 오면 한쪽이 기다리게 입사 예정자를 먼저 잠근다.
    const { rows: [on] } = await client.query(
      `SELECT id, status FROM onboardings WHERE id = (SELECT onboarding_id FROM onboarding_tasks WHERE id = $1) FOR UPDATE`, [id]);
    if (!on) return null;
    const { rows: [task] } = await client.query(
      'SELECT id, code, department_id, done_at IS NOT NULL AS done FROM onboarding_tasks WHERE id = $1 FOR UPDATE', [id]);
    const refuse = (status, message) => { throw Object.assign(new OnboardingError(status, message), { onboardingId: on.id }); };
    if (!canDoOnboardingTask(req.user, task)) refuse(403, '이 일을 맡은 부서 사람만 할 수 있습니다.');
    if (on.status === 'cancelled') refuse(409, '취소한 사람의 할 일은 바꿀 수 없습니다.');
    if (task.code === ACCOUNT) refuse(409, '이 일은 손으로 끝내거나 되돌리지 못합니다. 인사 담당이 계정을 만들면 끝납니다.');
    if (task.done === (action === 'done')) refuse(409, task.done ? '이미 끝낸 일입니다.' : '아직 끝내지 않은 일입니다.');
    const text = note.trim();
    if (action === 'undone' && (text === '' || [...text].length > NOTE_MAX || /\p{Cc}/u.test(text))) {
      refuse(400, `되돌리는 이유를 1자에서 ${NOTE_MAX}자 사이로 한 줄에 적어 주세요.`);
    }
    await setTask(client, { taskId: task.id, action, note: action === 'undone' ? text : null, actorId: req.user.id });
    return on.id;
  });
}

async function setTask(client, { taskId, action, note = null, actorId }) {
  await client.query(
    `UPDATE onboarding_tasks SET done_by = CASE WHEN $2 THEN $3::bigint END, done_at = CASE WHEN $2 THEN now() END WHERE id = $1`,
    [taskId, action === 'done', actorId]);
  await client.query('INSERT INTO onboarding_task_log(task_id, action, note, by_user) VALUES ($1, $2, $3, $4)', [taskId, action, note, actorId]);
}

// ── 인사 담당이 하는 일 ────────────────────────────
async function lockWaiting(client, id) {
  const { rows: [o] } = await client.query(
    `SELECT id, display_name, department_id, title, status, user_id, to_char(starts_on, 'YYYY-MM-DD') AS starts_on
       FROM onboardings WHERE id = $1 FOR UPDATE`, [id]);
  if (o.status !== 'waiting') fail(409, o.status === 'joined' ? '이미 입사한 사람입니다.' : '이미 취소한 사람입니다.');
  return o;
}

// 처음 비밀번호. 옮겨 적기 쉽게 헷갈리는 글자(0 O 1 l I)를 뺐다.
const LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
const newPassword = () => Array.from({ length: 14 }, () => LETTERS[crypto.randomInt(LETTERS.length)]).join('');

// 계정을 만들고 처음 비밀번호를 돌려준다. 이 값은 어디에도 저장하거나 기록하지 않는다. 'account' 할 일도 여기서 끝난다.
export async function createAccount(pool, { id, username, req }) {
  const password = newPassword();
  const passwordHash = await hashPassword(password);   // 오래 걸리는 일이라 잠그기 전에 한다
  await withTransaction(pool, async (client) => {
    const o = await lockWaiting(client, id);
    if (o.user_id !== null) fail(409, '이미 계정을 만든 사람입니다.');
    if (!USERNAME_RE.test(username)) fail(400, '아이디는 영문 소문자로 시작하고, 소문자와 숫자로 3자에서 20자까지 적어 주세요.');
    const userId = await createNewUser(client, {
      username, passwordHash, displayName: o.display_name, title: o.title, departmentId: o.department_id, startsOn: o.starts_on,
    });
    if (userId === null) fail(409, '이미 쓴 아이디입니다. 퇴사했거나 취소한 사람의 아이디도 다시 쓰지 않습니다.');
    await client.query('UPDATE onboardings SET user_id = $2 WHERE id = $1', [o.id, userId]);
    const { rows: [task] } = await client.query(
      'SELECT id FROM onboarding_tasks WHERE onboarding_id = $1 AND code = $2 FOR UPDATE', [o.id, ACCOUNT]);
    await setTask(client, { taskId: task.id, action: 'done', actorId: req.user.id });
    await record(client, req, { action: 'onboarding.account', resourceType: 'onboarding', resourceId: o.id, detail: { user_id: Number(userId) } });
  });
  return password;
}

// 입사함으로. 안 끝난 할 일은 막지 않는다.
export async function joinOnboarding(pool, { id, req }) {
  await withTransaction(pool, async (client) => {
    const o = await lockWaiting(client, id);
    if (o.starts_on > await todayInSeoul(client)) fail(409, `첫날(${o.starts_on})이 돼야 입사로 바꿀 수 있습니다.`);
    if (o.user_id === null) fail(409, '계정을 먼저 만들어 주세요.');
    const { rows: [user] } = await client.query('SELECT status FROM users WHERE id = $1 FOR SHARE', [o.user_id]);
    if (user.status !== 'active') fail(409, '이미 퇴사 처리한 계정입니다. 취소해 주세요.');
    await client.query(`UPDATE onboardings SET status = 'joined', closed_by = $2, closed_at = now() WHERE id = $1`, [o.id, req.user.id]);
    await record(client, req, { action: 'onboarding.join', resourceType: 'onboarding', resourceId: o.id });
  });
}

// 취소한다. 만들어 둔 계정도 같은 트랜잭션에서 막는다.
export async function cancelOnboarding(pool, { id, note, req }) {
  await withTransaction(pool, async (client) => {
    const o = await lockWaiting(client, id);
    const text = oneLine(note, NOTE_MAX, '취소하는 이유는');
    if (o.user_id !== null) await closeNewUser(client, { userId: o.user_id, req });
    await client.query(
      `UPDATE onboardings SET status = 'cancelled', cancel_note = $2, closed_by = $3, closed_at = now() WHERE id = $1`, [o.id, text, req.user.id]);
    await record(client, req, { action: 'onboarding.cancel', resourceType: 'onboarding', resourceId: o.id });
  });
}
