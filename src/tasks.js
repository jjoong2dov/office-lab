// 업무 요청 (52편): tasks, task_events, task_seen 을 읽고 바꾸는 일은 이 파일에만 둔다. 담당을 넘기는 일만 handover.js 에 있다 (56편).
// 누구 차례인지는 TURN, 상태가 바뀌는 길은 MOVES 하나로 정한다. 화면의 버튼도 처리도 메뉴의 숫자도 이것을 본다.
// 누가 볼 수 있는지는 policy.js 의 canReadTask 와 taskReach 가 정한다. 기록(audit_events)에 제목과 글은 넣지 않는다.
// 오늘은 DB 시계, 한국 날짜다. 날짜는 'YYYY-MM-DD' 글자다.
import { isDay } from './approval-delegation.js';
import { record } from './audit.js';
import { readTx, withTransaction } from './db.js';
import { TODAY, employed } from './employed.js';
import { countInto } from './menu-counts.js';
import { canReadTask } from './policy.js';

export const TITLE_MAX = 100;
export const BODY_MAX = 2000;
export const NOTE_MAX = 500;
export const REOPEN_DAYS = 7;   // 끝난 뒤 며칠 안에 다시 부탁할 수 있나

// ── 규칙 ─────────────────────────────────────
// 상태마다 지금 차례인 쪽. null 이면 끝난 일이다.
const TURN = { waiting: 'assignee', doing: 'assignee', asking: 'requester', done: null, cancelled: null };

// 어떤 상태에서(from), 누가(who), 무엇을 하면(kind), 어떤 상태가 되는가(to). 여기 없는 길은 없다.
// 글(note)이 있어야 하는지와 새 날짜(due)를 받는지는 하는 일마다 정해져 있다 (INPUT).
export const MOVES = [
  { from: 'waiting', who: 'assignee', kind: 'accept', to: 'doing' },
  { from: 'waiting', who: 'assignee', kind: 'return', to: 'cancelled' },
  { from: 'doing', who: 'assignee', kind: 'done', to: 'done' },
  { from: 'doing', who: 'assignee', kind: 'ask', to: 'asking' },
  { from: 'asking', who: 'requester', kind: 'answer', to: 'doing' },
  { from: 'doing', who: 'assignee', kind: 'due', to: 'doing' },
  { from: 'asking', who: 'assignee', kind: 'due', to: 'asking' },   // 답이 늦어 날짜가 밀릴 때. 차례는 그대로다
  { from: 'done', who: 'requester', kind: 'reopen', to: 'doing' },   // REOPEN_DAYS 안에만 (can_reopen)
  { from: 'waiting', who: 'requester', kind: 'cancel', to: 'cancelled' },
  { from: 'doing', who: 'requester', kind: 'cancel', to: 'cancelled' },
  { from: 'asking', who: 'requester', kind: 'cancel', to: 'cancelled' },
];
export const KINDS = [...new Set(MOVES.map((m) => m.kind))];

const INPUT = {
  accept: {}, cancel: {},
  ask: { note: '물어볼 말', lines: true }, answer: { note: '답', lines: true },
  due: { note: '까닭', due: true }, reopen: { note: '까닭', due: true },
  done: { note: '무엇을 어디에 두었는지' }, return: { note: '까닭' },
};

const same = (a, b) => Number(a) === Number(b);
const sideOf = (task, userId) => (same(task.requester_id, userId) ? 'requester' : same(task.assignee_id, userId) ? 'assignee' : null);

export const isOpen = (task) => TURN[task.status] !== null;
// 지금 차례인 사람의 번호. 끝난 일이면 null.
export const turnOf = (task) => (isOpen(task) ? Number(task[`${TURN[task.status]}_id`]) : null);

const possible = (task, move) => move.from === task.status && (move.kind !== 'reopen' || task.can_reopen);
// 이 사람이 지금 할 수 있는 일. 화면은 이것만 버튼으로 그린다.
export const movesOf = (task, userId) => MOVES.filter((m) => m.who === sideOf(task, userId) && possible(task, m));

export const BOXES = {
  turn: { label: '내 차례', has: (t, me) => turnOf(t) === Number(me) },
  mine: { label: '맡은 일', has: (t, me) => isOpen(t) && same(t.assignee_id, me) },
  asked: { label: '부탁한 일', has: (t, me) => isOpen(t) && same(t.requester_id, me) },
  closed: { label: '끝난 일', has: (t) => !isOpen(t) },
};

// 업무 오류. status 는 응답 코드, message 는 화면에 보여 줄 말이다.
export class TaskError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const fail = (status, message) => { throw new TaskError(status, message); };

// ── 읽기 ─────────────────────────────────────
export async function taskClock(db) {
  return (await db.query(
    `SELECT to_char(${TODAY}, 'YYYY-MM-DD') AS today, to_char(${TODAY} + interval '1 year', 'YYYY-MM-DD') AS last`)).rows[0];
}

// 부탁할 수 있는 사람: 재직 중인 다른 직원
export async function assigneeChoices(db, userId) {
  return (await db.query(
    `SELECT u.id, u.display_name, u.title, u.department_id, d.name AS department_name FROM users u JOIN departments d ON d.id = u.department_id
      WHERE ${employed('u')} AND u.id <> $1 ORDER BY d.id, u.display_name, u.id`, [userId])).rows;
}

// $1 은 보는 사람. news 는 이 사람이 마지막으로 연 뒤에 상대가 한 일의 종류(차례대로)다. 자기가 한 일은 소식이 아니다.
// 넘겨받은 사람에게는 넘겨받은 때부터의 일만 소식이다 (56편).
// turn_since 는 지금 차례가 시작된 때다 (57편). 받기와 날짜 바꾸기는 차례를 옮기지 않고, 이 사람이 넘겨받았으면 그때부터다.
const VIEW = `
  SELECT t.id, t.title, t.body, t.requester_id, t.assignee_id, t.status, t.created_at, t.closed_at,
         to_char(t.due_on, 'YYYY-MM-DD') AS due, t.due_on - ${TODAY} AS days_left,
         t.status = 'done' AND t.closed_at > now() - interval '${REOPEN_DAYS} days' AS can_reopen,
         t.closed_at + interval '${REOPEN_DAYS} days' AS reopen_until,
         EXISTS (SELECT 1 FROM task_events e WHERE e.task_id = t.id AND e.kind = 'return') AS returned,
         r.display_name AS requester_name, r.status = 'left' AS requester_left,
         a.display_name AS assignee_name, a.status = 'left' AS assignee_left,
         ARRAY(SELECT e.kind FROM task_events e WHERE e.task_id = t.id AND e.actor_id <> $1
                  AND e.id > coalesce((SELECT s.last_event_id FROM task_seen s WHERE s.task_id = t.id AND s.user_id = $1), 0)
                  AND e.id >= coalesce((SELECT max(h.id) FROM task_events h WHERE h.task_id = t.id AND h.kind = 'handover' AND h.to_user_id = $1), 0)
                ORDER BY e.id) AS news,
         coalesce((SELECT max(e.created_at) FROM task_events e WHERE e.task_id = t.id
                      AND (e.kind IN ('create', 'ask', 'answer', 'reopen') OR (e.kind = 'handover' AND e.to_user_id = $1))), t.created_at) AS turn_since
    FROM tasks t JOIN users r ON r.id = t.requester_id JOIN users a ON a.id = t.assignee_id`;

// 이 사람이 부탁했거나 맡은 일 모두. 끝날 날이 이른 것부터. 어느 칸에 놓을지는 BOXES 가 정한다.
export async function listTasks(db, userId) {
  return (await db.query(`${VIEW} WHERE t.requester_id = $1 OR t.assignee_id = $1 ORDER BY t.due_on, t.id`, [userId])).rows;
}

// 한 건과 이력. 상태와 이력이 같은 순간의 것이어야 하므로 한 번에 읽는다. 없으면 null.
export async function loadTask(pool, taskId, userId) {
  if (!/^\d{1,15}$/.test(taskId)) return null;
  return readTx(pool, async (db) => {
    const { rows: [task] } = await db.query(`${VIEW} WHERE t.id = $2`, [userId, taskId]);
    if (!task) return null;
    const { rows: events } = await db.query(
      `SELECT e.id, e.kind, e.note, e.created_at, u.display_name AS actor_name,
              to_char(e.old_due, 'YYYY-MM-DD') AS old_due, to_char(e.new_due, 'YYYY-MM-DD') AS new_due,
              e.side, e.from_user_id, e.to_user_id, f.display_name AS from_name, n.display_name AS to_name
         FROM task_events e JOIN users u ON u.id = e.actor_id
         LEFT JOIN users f ON f.id = e.from_user_id LEFT JOIN users n ON n.id = e.to_user_id WHERE e.task_id = $1 ORDER BY e.id`, [task.id]);
    return { ...task, events };
  });
}

// 화면에 보여 준 이력까지 봤다고 적는다. 그사이에 생긴 일은 새 소식으로 남는다.
export async function markSeen(db, task, userId) {
  await db.query(
    `INSERT INTO task_seen AS s (task_id, user_id, last_event_id) VALUES ($1, $2, $3)
     ON CONFLICT (task_id, user_id) DO UPDATE SET last_event_id = EXCLUDED.last_event_id WHERE s.last_event_id < EXCLUDED.last_event_id`,
    [task.id, userId, task.events.at(-1).id]);
}

// 메뉴의 업무 요청 옆 숫자: 지금 내 차례인 일
export function withTasks(pool) {
  const open = Object.keys(TURN).filter((status) => TURN[status] !== null);
  return async (req, res, next) => {
    if (req.user) {
      await countInto(pool, req, 'tasks', async (db) => {
        const { rows } = await db.query(
          'SELECT status, requester_id, assignee_id FROM tasks WHERE (requester_id = $1 OR assignee_id = $1) AND status = ANY($2)', [req.user.id, open]);
        return rows.filter((t) => BOXES.turn.has(t, req.user.id)).length;
      });
    }
    next();
  };
}

// ── 쓰기 ─────────────────────────────────────
// 글 하나를 다듬고 길이를 본다. 글자 수는 DB 의 char_length 와 같게 센다. lines 가 아니면 한 줄로 만든다.
export function readText(raw, { name, max, lines = false }) {
  const text = lines ? raw.replace(/\r\n?/g, '\n').trim() : raw.replace(/\s+/g, ' ').trim();
  if (text === '' || [...text].length > max) fail(400, `‘${name}’ 칸을 1~${max}자로 적어 주세요.`);
  if (/[^\P{Cc}\n\t]/u.test(text)) fail(400, `‘${name}’ 칸에 쓸 수 없는 글자가 있습니다.`);
  return text;
}

async function checkDue(client, due) {
  if (!isDay(due)) fail(400, '끝날 날은 실제로 있는 날로 적어 주세요.');
  const { today, last } = await taskClock(client);
  if (due < today || due > last) fail(400, `끝날 날은 오늘(${today})부터 1년 안(${last})으로 적어 주세요.`);
}

// 맡을 사람이 재직 중인지 본다. 저장이 끝날 때까지 퇴사 처리와 섞이지 않게 줄을 잠근다.
async function checkAssignee(client, userId, message) {
  const { rowCount } = await client.query(`SELECT 1 FROM users u WHERE u.id = $1 AND ${employed('u')} FOR SHARE`, [userId]);
  if (rowCount === 0) fail(400, message);
}

// 이력과 기록을 한 줄씩 남긴다. handover 는 담당을 넘길 때만 준다: { from, to, side }.
export async function addEvent(client, req, { taskId, kind, note = null, oldDue = null, newDue = null, handover = null }) {
  await client.query(
    `INSERT INTO task_events(task_id, actor_id, kind, note, old_due, new_due, from_user_id, to_user_id, side)
     VALUES ($1, $2, $3, $4, $5::date, $6::date, $7, $8, $9)`,
    [taskId, req.user.id, kind, note, oldDue, newDue, handover?.from ?? null, handover?.to ?? null, handover?.side ?? null]);
  await record(client, req, {
    action: `task.${kind}`, resourceType: 'task', resourceId: taskId,
    detail: handover ? { side: handover.side, from_user_id: handover.from, to_user_id: handover.to } : {},
  });
}

// 부탁한다. 번호를 돌려준다. 규칙에 안 맞으면 TaskError(400).
export async function createTask(pool, { values, req }) {
  const who = '맡을 사람을 다시 골라 주세요. 자기 자신이나 퇴사한 사람, 첫날 전인 사람에게는 부탁할 수 없습니다.';
  if (!/^\d{1,15}$/.test(values.assignee) || same(values.assignee, req.user.id)) fail(400, who);
  const title = readText(values.title, { name: '제목', max: TITLE_MAX });
  const body = readText(values.body, { name: '부탁할 내용', max: BODY_MAX, lines: true });
  return withTransaction(pool, async (client) => {
    await checkDue(client, values.due_on);
    await checkAssignee(client, values.assignee, who);
    const { rows: [made] } = await client.query(
      'INSERT INTO tasks(title, body, requester_id, assignee_id, due_on) VALUES ($1, $2, $3, $4, $5::date) RETURNING id',
      [title, body, req.user.id, values.assignee, values.due_on]);
    await addEvent(client, req, { taskId: made.id, kind: 'create' });
    return made.id;
  });
}

// 표에 있는 일 하나를 한다. 두 사람이 아니면 404, 그 일을 할 사람이 아니면 403, 상태가 안 맞으면 409, 글이나 날짜가 틀리면 400 의 TaskError.
// 줄을 잠그고 상태를 다시 보므로, 동시에 와도 뒤에 온 것은 앞의 결과를 보고 거절된다.
export async function moveTask(pool, { taskId, kind, values, req }) {
  await withTransaction(pool, async (client) => {
    const { rows: [task] } = await client.query(
      `SELECT id, requester_id, assignee_id, status, to_char(due_on, 'YYYY-MM-DD') AS due,
              status = 'done' AND closed_at > clock_timestamp() - interval '${REOPEN_DAYS} days' AS can_reopen
         FROM tasks WHERE id = $1 FOR UPDATE`, [taskId]);
    if (!canReadTask(req.user, task)) fail(404, '없는 업무 요청입니다.');
    const side = sideOf(task, req.user.id);
    if (!MOVES.some((m) => m.kind === kind && m.who === side)) {
      fail(403, side === 'assignee' ? '부탁한 사람만 할 수 있는 일입니다.' : '맡은 사람만 할 수 있는 일입니다.');
    }
    const move = movesOf(task, req.user.id).find((m) => m.kind === kind);
    if (!move) {
      fail(409, kind === 'reopen' && task.status === 'done'
        ? `끝난 지 ${REOPEN_DAYS}일이 지나 다시 부탁할 수 없습니다. 새로 부탁해 주세요.`
        : '지금 상태에서는 할 수 없는 일입니다. 그사이에 상태가 바뀌었을 수 있으니 아래의 지금 상태를 봐 주세요.');
    }

    const input = INPUT[kind];
    const note = input.note ? readText(values.note, { name: input.note, max: NOTE_MAX, lines: input.lines }) : null;
    if (input.due) await checkDue(client, values.due_on);
    if (kind === 'due' && values.due_on === task.due) fail(400, '지금과 같은 날짜입니다. 바뀐 것이 없어 저장하지 않았습니다.');
    if (kind === 'reopen') await checkAssignee(client, task.assignee_id, '맡은 사람이 퇴사해 다시 부탁할 수 없습니다. 다른 사람에게 새로 부탁해 주세요.');

    await client.query(
      `UPDATE tasks SET status = $2, due_on = $3::date, closed_at = CASE WHEN $4 THEN NULL ELSE clock_timestamp() END WHERE id = $1`,
      [task.id, move.to, input.due ? values.due_on : task.due, isOpen({ status: move.to })]);
    await addEvent(client, req, { taskId: task.id, kind, note, ...(input.due ? { oldDue: task.due, newDue: values.due_on } : {}) });
  });
}
