// 인사 발령: personnel_orders 를 읽고 바꾸는 일은 이 파일에만 둔다. 소속과 부서장을 실제로 바꾸는 것은 org.js 의 안쪽 함수가 같은 트랜잭션에서 한다.
// 밤에 도는 작업이 없다. 요청마다 사용자를 읽기 전에 날짜가 된 발령을 찾아 반영한다 (applyBeforeRequest). 오늘은 DB 시계의 한국 날짜다.
// 잠그는 순서는 늘 발령 → 부서(번호순) → 사용자(번호순)다.
import { isDay } from './approval-delegation.js';
import { record } from './audit.js';
import { withTransaction } from './db.js';
import { TODAY, employed } from './employed.js';
import { countInto } from './menu-counts.js';
import { setHeadIn, transferIn } from './org.js';
import { whileOpen } from './pause.js';
import { canManagePersonnel } from './policy.js';

export const TITLE_MAX = 50;
export const REASON_MAX = 200;
const HISTORY = 200;   // 끝난 발령은 최근 이만큼만 보인다

// 업무 오류. 경로가 status 로 답하고 message 를 화면에 보여 준다.
export class PersonnelError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const fail = (status, message) => { throw new PersonnelError(status, message); };

const toId = (v) => (/^\d{1,15}$/.test(String(v)) ? String(v) : null);
const same = (a, b) => String(a) === String(b);

// ── 반영 ─────────────────────────────────────
// 다시 하면 될 수 있는 DB 오류: 연결이 끊김, 서로 기다리다 멈춤, 자원 부족, 서버가 내려감. 발령의 잘못이 아니므로 실패로 적지 않고 다음 요청이 다시 한다.
const isTransient = (e) => /^(08|40|53|55|57|58)/.test(e.code ?? '') || /^E[A-Z]+$/.test(e.code ?? '') || /connection|timeout/i.test(e.message);

// 날짜가 된 발령을 날짜 순서대로 반영하고, 반영한 번호를 돌려준다. today 를 주지 않으면 DB 의 한국 날짜다.
// 한 발령이 한 트랜잭션이다. 안 되는 것은 까닭과 함께 failed 로 남기고 나머지를 계속한다.
export async function applyDueOrders(pool, { today, req } = {}) {
  if (today !== undefined && today !== null && !isDay(today)) throw new Error('today 는 YYYY-MM-DD 로 적어 주세요.');
  const { rows } = await pool.query(
    `SELECT id FROM personnel_orders WHERE status = 'scheduled' AND effective_on <= COALESCE($1::date, ${TODAY}) ORDER BY effective_on, id`, [today ?? null]);
  const applied = [];
  for (const { id } of rows) {
    try {
      if (await applyOne(pool, id, req)) applied.push(Number(id));
    } catch (e) {
      console.error(`발령 ${id} 을 반영하지 못했습니다. 다음 요청에서 다시 합니다.`, e);
      break;   // 뒤의 것을 먼저 반영하면 날짜 순서가 바뀐다
    }
  }
  return applied;
}

// 입력을 멈춘 동안에는 하지 않는다 (63편). → { paused, applied }. 날짜가 된 것이 없으면 잠금도 얻지 않는다.
export async function applyDueWhileOpen(pool, { req } = {}) {
  const { rowCount } = await pool.query(`SELECT 1 FROM personnel_orders WHERE status = 'scheduled' AND effective_on <= ${TODAY} LIMIT 1`);
  if (rowCount === 0) return { paused: false, applied: [] };
  // 저장 요청은 이미 잠금을 쥐고 있다. 하나 더 얻으려 하면 작은 묶음에서 서로 기다릴 수 있다.
  if (req?.holdsWrite) return { paused: false, applied: await applyDueOrders(pool, { req }) };
  const { paused, result = [] } = await whileOpen(pool, () => applyDueOrders(pool, { req }));
  return { paused, applied: result };
}

// 요청마다 사용자를 읽기 전에 부른다. 여기서 난 오류로 화면을 막지 않는다.
export function applyBeforeRequest(pool) {
  return async (req, res, next) => {
    try {
      await applyDueWhileOpen(pool, { req });
    } catch (e) {
      console.error('날짜가 된 발령을 확인하지 못했습니다.', e);
    }
    next();
  };
}

async function applyOne(pool, id, req) {
  // 사람이 시킨 일이 아니다. 어느 요청에서 반영됐는지만 남기고 누가는 비운다.
  const by = { requestId: req?.requestId };
  return withTransaction(pool, async (client) => {
    // 동시에 온 요청은 여기서 기다렸다가, 앞의 것이 끝낸 상태를 보고 그만둔다.
    const { rows: [order] } = await client.query(
      `SELECT id, user_id, to_department_id, to_title, to_char(effective_on, 'YYYY-MM-DD') AS day, successor_mode, successor_id, becomes_head, status
         FROM personnel_orders WHERE id = $1 FOR UPDATE`, [id]);
    if (order.status !== 'scheduled') return false;
    const event = (action) => ({ action, resourceType: 'personnel_order', resourceId: order.id, detail: { user_id: Number(order.user_id) }, actorId: null });

    await client.query('SAVEPOINT change');
    try {
      await changeOrg(client, order, by);
    } catch (e) {
      if (isTransient(e)) throw e;
      await client.query('ROLLBACK TO SAVEPOINT change');
      if (e.code) console.error(`발령 ${order.id} 의 반영이 DB 에서 막혔습니다.`, e);   // DB 의 말은 화면에 내지 않는다
      const why = e.code ? '저장하는 중에 오류가 났습니다. 다시 시도해도 같으면 시스템 관리자에게 알려 주세요.' : e.message;
      await client.query(`UPDATE personnel_orders SET status = 'failed', fail_reason = $2 WHERE id = $1`, [order.id, why]);
      await record(client, by, event('personnel.fail'));
      return false;
    }
    await client.query(`UPDATE personnel_orders SET status = 'applied', applied_at = now() WHERE id = $1`, [order.id]);
    await record(client, by, event('personnel.apply'));
    return true;
  });
}

const headOf = async (client, departmentId) => (await client.query(
  'SELECT user_id FROM department_heads WHERE department_id = $1 AND ends_on IS NULL', [departmentId])).rows[0]?.user_id ?? null;

// 소속과 부서장을 함께 바꾼다. 날짜는 늦게 반영해도 발령 날짜다. 안 되면 까닭을 던진다.
async function changeOrg(client, order, req) {
  // 부서장을 바꾸는 쪽(setHeadIn)은 부서를 먼저 잠근다. 같은 순서로 미리 모두 잠가 서로 기다리지 않게 한다.
  const { rows: [{ department_id: guess }] } = await client.query('SELECT department_id FROM users WHERE id = $1', [order.user_id]);
  await client.query('SELECT id FROM departments WHERE id = ANY($1::bigint[]) ORDER BY id FOR NO KEY UPDATE', [[guess, order.to_department_id]]);
  const { rows: people } = await client.query(
    'SELECT id, department_id FROM users WHERE id = ANY($1::bigint[]) ORDER BY id FOR UPDATE', [[order.user_id, order.successor_id].filter(Boolean)]);
  const from = people.find((p) => same(p.id, order.user_id)).department_id;
  if (!same(from, guess)) throw Object.assign(new Error('잠그는 사이에 소속이 바뀌었습니다.'), { code: '40001' });   // 다음 요청에서 다시 한다

  const onDate = order.day;
  const leaving = !same(from, order.to_department_id);
  const oldHead = await headOf(client, from);
  const wasHead = oldHead !== null && same(oldHead, order.user_id);
  await transferIn(client, { userId: order.user_id, departmentId: order.to_department_id, title: order.to_title, onDate, req });

  if (leaving && wasHead) {
    if (order.successor_mode === 'none') {
      throw new Error('발령을 넣은 뒤에 부서장이 됐는데 후임이 정해져 있지 않습니다. 취소하고 후임을 골라 다시 넣어 주세요.');
    }
    await aboutSuccessor(() => setHeadIn(client, { departmentId: from, userId: order.successor_mode === 'person' ? order.successor_id : null, onDate, req }));
  } else if (leaving && order.successor_mode === 'person' && !(oldHead !== null && same(oldHead, order.successor_id))) {
    // 그사이 부서장이 아니게 됐다. 자리가 비었으면 후임을 앉히고, 다른 사람이 앉아 있으면 밀어내지 않는다.
    if (oldHead !== null) throw new Error('그사이 다른 사람이 부서장이 되어 후임을 앉힐 수 없습니다. 취소하고 다시 넣어 주세요.');
    await aboutSuccessor(() => setHeadIn(client, { departmentId: from, userId: order.successor_id, onDate, req }));
  }
  const newHead = order.becomes_head ? await headOf(client, order.to_department_id) : null;
  if (order.becomes_head && !(newHead !== null && same(newHead, order.user_id))) {
    await setHeadIn(client, { departmentId: order.to_department_id, userId: order.user_id, onDate, req });
  }
}

// 옮기는 사람의 까닭과 헷갈리지 않게 후임의 것이라고 적는다.
async function aboutSuccessor(fn) {
  try {
    await fn();
  } catch (e) {
    throw e.code ? e : new Error(`옛 부서의 후임: ${e.message}`);
  }
}

// ── 읽기 ─────────────────────────────────────
// 날짜로 고를 수 있는 날: 내일부터 1년 뒤의 같은 날까지
export async function dateRange(db) {
  return (await db.query(
    `SELECT to_char(${TODAY} + 1, 'YYYY-MM-DD') AS first, to_char(${TODAY} + interval '1 year', 'YYYY-MM-DD') AS last`)).rows[0];
}

export async function listPeople(db) {
  return (await db.query(
    `SELECT u.id, u.display_name, u.title, u.department_id, d.name AS department_name
       FROM users u JOIN departments d ON d.id = u.department_id WHERE ${employed('u')} ORDER BY d.id, u.id`)).rows;
}

// 부서와 지금 부서장 (공석이면 head_name 이 null)
export async function listDepartments(db) {
  return (await db.query(
    `SELECT d.id, d.name, h.user_id AS head_id, u.display_name AS head_name
       FROM departments d LEFT JOIN department_heads h ON h.department_id = d.id AND h.ends_on IS NULL LEFT JOIN users u ON u.id = h.user_id
      ORDER BY d.id`)).rows;
}

// 발령할 수 있는 한 사람(재직 중)의 지금. is_head 는 지금 소속의 부서장인가. 없으면 null.
export async function findPerson(db, rawId) {
  const id = toId(rawId);
  if (id === null) return null;
  return (await db.query(
    `SELECT u.id, u.display_name, u.title, u.department_id, d.name AS department_name,
            EXISTS (SELECT 1 FROM department_heads h WHERE h.user_id = u.id AND h.department_id = u.department_id AND h.ends_on IS NULL) AS is_head
       FROM users u JOIN departments d ON d.id = u.department_id WHERE u.id = $1 AND ${employed('u')}`, [id])).rows[0] ?? null;
}

// 이 사람이 담당인 진행 중 결재. now 는 지금 차례인 것, later 는 앞 단계를 기다리는 것. 발령이 반영돼도 그대로 남는다.
export async function countWaiting(db, userId) {
  return (await db.query(
    `SELECT count(*) FILTER (WHERE s.step_no = d.current_step)::int AS now, count(*) FILTER (WHERE s.step_no > d.current_step)::int AS later
       FROM approval_steps s JOIN approval_docs d ON d.id = s.doc_id WHERE d.status = 'in_progress' AND s.assignee_id = $1`, [userId])).rows[0];
}

const DETAILS = `o.id, o.user_id, o.to_department_id, o.to_title, d.name AS to_department, to_char(o.effective_on, 'YYYY-MM-DD') AS effective_on,
            o.effective_on - ${TODAY} AS days_left, o.successor_mode, s.display_name AS successor_name, o.becomes_head, o.status`;
const JOINS = 'JOIN departments d ON d.id = o.to_department_id LEFT JOIN users s ON s.id = o.successor_id';

// 한 사람의 예정된 발령. 날짜 순서. 본인과 인사 담당에게만 보여 주는 것은 부르는 쪽이 canSeeScheduledOrders 로 정한다.
export async function listScheduledOf(db, userId) {
  return (await db.query(
    `SELECT ${DETAILS} FROM personnel_orders o ${JOINS} WHERE o.user_id = $1 AND o.status = 'scheduled' ORDER BY o.effective_on, o.id`, [userId])).rows;
}

// 예정된 발령을 앞에서부터 겹쳐, 그날(day) 바로 전의 모습을 센다. person 은 지금, orders 는 그 사람의 예정된 발령(날짜 순서)이다.
// 두 번째 발령이 "지금" 이 아니라 첫 번째 발령 뒤의 소속에서 시작하게 한다 (석 달 뒤 돌아오는 발령을 미리 넣을 수 있다).
export function standingBefore(person, orders, day = null) {
  const at = { department_id: person.department_id, department_name: person.department_name, title: person.title, is_head: person.is_head };
  for (const o of orders) {
    if (day !== null && o.effective_on >= day) break;
    at.is_head = same(at.department_id, o.to_department_id) ? at.is_head || o.becomes_head : o.becomes_head;
    Object.assign(at, { department_id: o.to_department_id, department_name: o.to_department, title: o.to_title });
  }
  return at;
}

// 목록. scheduled 는 날짜가 가까운 순서, rest 는 실패한 것이 먼저이고 그다음 최근 날짜. from 은 어디에서인가다.
// 반영한 것의 from 은 소속 이력에서 바로 앞의 줄, 취소한 것은 취소한 때의 소속, 실패한 것은 지금 소속이다.
export async function listOrders(db) {
  const { rows } = await db.query(
    `SELECT ${DETAILS}, o.reason, o.fail_reason, o.created_at, o.applied_at, o.cancelled_at, u.display_name, u.status AS user_status,
            c.display_name AS created_by, x.display_name AS cancelled_by, u.department_id, u.title, ud.name AS department_name, false AS is_head,
            was.title AS was_title, was.name AS was_department
       FROM (SELECT * FROM personnel_orders WHERE status IN ('scheduled', 'failed')
             UNION ALL (SELECT * FROM personnel_orders WHERE status IN ('applied', 'cancelled') ORDER BY effective_on DESC, id DESC LIMIT ${HISTORY})) o
       ${JOINS} JOIN users u ON u.id = o.user_id JOIN departments ud ON ud.id = u.department_id
       JOIN users c ON c.id = o.created_by LEFT JOIN users x ON x.id = o.cancelled_by
       LEFT JOIN LATERAL (
              SELECT a.title, ad.name FROM org_assignments a JOIN departments ad ON ad.id = a.department_id
               WHERE a.user_id = o.user_id AND CASE o.status
                       WHEN 'applied' THEN a.id < (SELECT min(n.id) FROM org_assignments n WHERE n.user_id = o.user_id AND n.starts_on = o.effective_on
                                                      AND n.department_id = o.to_department_id AND n.title = o.to_title)
                       WHEN 'cancelled' THEN a.starts_on <= (o.cancelled_at AT TIME ZONE 'Asia/Seoul')::date
                       ELSE false END
               ORDER BY a.id DESC LIMIT 1) was ON true
      ORDER BY o.effective_on, o.id`);
  const scheduled = rows.filter((o) => o.status === 'scheduled');
  for (const o of rows) {
    const at = o.status === 'scheduled' ? standingBefore(o, scheduled.filter((p) => same(p.user_id, o.user_id)), o.effective_on) : o;
    o.from = o.was_department === null ? { department: at.department_name, title: at.title } : { department: o.was_department, title: o.was_title };
  }
  const rest = rows.filter((o) => o.status !== 'scheduled').reverse();
  return { scheduled, rest: [...rest.filter((o) => o.status === 'failed'), ...rest.filter((o) => o.status !== 'failed')] };
}

// 메뉴의 인사 발령 옆 숫자. 인사 담당에게만, 실패한 채 남아 있는 발령. withCounts 다음에 온다.
export function withPersonnel(pool) {
  return async (req, res, next) => {
    if (canManagePersonnel(req.user)) {
      await countInto(pool, req, 'personnel', async (db) => (await db.query(`SELECT count(*)::int AS n FROM personnel_orders WHERE status = 'failed'`)).rows[0].n);
    }
    next();
  };
}

// ── 인사 담당이 하는 일 ────────────────────────────
function oneLine(value, max, name) {
  const text = value.trim();
  if (text === '' || [...text].length > max || /\p{Cc}/u.test(text)) fail(400, `${name} 1자에서 ${max}자 사이로 한 줄에 적어 주세요.`);
  return text;
}

// 화면에서 온 발령을 넣고 번호를 돌려준다. values 는 폼의 칸 그대로의 글자다.
export async function createOrder(pool, { values, req }) {
  return withTransaction(pool, async (client) => {
    // 확인한 뒤 저장 전에 퇴사하거나 옮기지 못하게 두 사람을 번호순으로 잠근다.
    await client.query('SELECT id FROM users WHERE id = ANY($1::bigint[]) ORDER BY id FOR SHARE', [[toId(values.user), toId(values.successor)].filter(Boolean)]);
    const person = await findPerson(client, values.user);
    if (!person) fail(400, '재직 중인 사람을 골라 주세요. 퇴사한 사람과 첫날 전인 사람은 발령할 수 없습니다.');
    const { rows: [department] } = await client.query('SELECT id FROM departments WHERE id = $1', [toId(values.department)]);
    if (!department) fail(400, '옮길 부서를 골라 주세요. 부서가 그대로면 지금 부서를 고릅니다.');
    const title = oneLine(values.title, TITLE_MAX, '직급은');
    const reason = oneLine(values.reason, REASON_MAX, '이유는');
    const range = await dateRange(client);
    if (!isDay(values.effective_on) || values.effective_on < range.first || values.effective_on > range.last) {
      fail(400, `날짜는 내일(${range.first})부터 ${range.last} 까지로 적어 주세요. 오늘이나 지난 날짜로는 넣지 못합니다.`);
    }

    const at = standingBefore(person, await listScheduledOf(client, person.id), values.effective_on);
    const leaving = !same(at.department_id, department.id);
    if (!leaving && at.title === title) fail(400, `그날 바로 전의 소속이 이미 ${at.department_name} ${at.title}입니다. 바뀌는 것이 없습니다.`);

    // 후임은 부서장이 부서를 떠날 때만 고른다. 직급만 바뀌면 부서장도 그대로다.
    let mode = 'none';
    let successor = null;
    if (leaving && at.is_head) {
      if (values.successor === '') fail(400, `${at.department_name}의 부서장입니다. 후임을 골라 주세요. ${at.department_name} 사람 한 명이나 '비워 두기' 가운데 하나입니다.`);
      if (values.successor === 'vacant') mode = 'vacant';
      else {
        mode = 'person';
        successor = await findPerson(client, values.successor);
        if (!successor || same(successor.id, person.id) || !same(successor.department_id, at.department_id)) fail(400, `후임은 지금 ${at.department_name}에 있는 다른 사람이어야 합니다.`);
      }
    } else if (values.successor !== '') {
      fail(400, `후임은 부서장이 다른 부서로 옮길 때만 고릅니다. ${leaving ? `그날 ${at.department_name}의 부서장이 아닙니다.` : '부서가 그대로입니다.'} 후임을 '고르지 않음' 으로 두세요.`);
    }

    // 같은 날 둘은 DB 의 부분 UNIQUE 가 막는다. 동시에 와도 하나만 들어간다.
    const { rows: [made] } = await client.query(
      `INSERT INTO personnel_orders(user_id, to_department_id, to_title, effective_on, successor_mode, successor_id, becomes_head, reason, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       ON CONFLICT (user_id, effective_on) WHERE status <> 'cancelled' DO NOTHING RETURNING id`,
      [person.id, department.id, title, values.effective_on, mode, successor?.id ?? null, values.becomes_head === '1', reason, req.user.id]);
    if (!made) fail(409, `${person.display_name}님에게는 ${values.effective_on} 발령이 이미 있습니다. 바꾸려면 앞의 것을 취소하고 다시 넣으세요.`);
    await record(client, req, {
      action: 'personnel.create', resourceType: 'personnel_order', resourceId: made.id,
      detail: { user_id: Number(person.id), to_department_id: Number(department.id) },
    });
    return Number(made.id);
  });
}

const STATUS_NAMES = { scheduled: '아직 예정인', applied: '이미 반영된', cancelled: '이미 취소한', failed: '실패한' };

// 있는 발령인가. 없으면 null.
export async function findOrderId(db, rawId) {
  const id = toId(rawId);
  if (id === null) return null;
  return (await db.query('SELECT id FROM personnel_orders WHERE id = $1', [id])).rows[0]?.id ?? null;
}

const lockOrder = async (client, id) => (await client.query('SELECT id, user_id, status FROM personnel_orders WHERE id = $1 FOR UPDATE', [id])).rows[0];
const eventOf = (action, order) => ({ action, resourceType: 'personnel_order', resourceId: order.id, detail: { user_id: Number(order.user_id) } });

// 예정이거나 실패한 발령을 취소한다.
export async function cancelOrder(pool, { id, req }) {
  await withTransaction(pool, async (client) => {
    const order = await lockOrder(client, id);
    if (order.status === 'applied') fail(409, '이미 반영된 발령은 취소하지 못합니다. 되돌리려면 새 발령을 넣으세요.');
    if (order.status === 'cancelled') fail(409, '이미 취소한 발령입니다.');
    await client.query(`UPDATE personnel_orders SET status = 'cancelled', cancelled_by = $2, cancelled_at = now() WHERE id = $1`, [order.id, req.user.id]);
    await record(client, req, eventOf('personnel.cancel', order));
  });
}

// 실패한 발령을 예정으로 되돌리고 바로 반영해 본다. 또 안 되면 새 까닭으로 다시 실패가 된다. 날짜는 처음 발령 날짜 그대로다.
export async function retryOrder(pool, { id, req }) {
  await withTransaction(pool, async (client) => {
    const order = await lockOrder(client, id);
    if (order.status !== 'failed') fail(409, `${STATUS_NAMES[order.status]} 발령입니다. 실패한 것만 다시 시도합니다.`);
    await client.query(`UPDATE personnel_orders SET status = 'scheduled', fail_reason = NULL WHERE id = $1`, [order.id]);
    await record(client, req, eventOf('personnel.retry', order));
  });
  await applyDueOrders(pool, { req });
}
