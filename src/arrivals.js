// 들어올 물건 (93편): po_dates, po_waits, po_wait_events 를 읽고 바꾸는 일은 이 파일에만 둔다. 발주와 주문은 읽고 잠그기만 한다.
// 약속한 날을 넘길 것 같은지는 waitState, 볼 것에 넣을지는 needsLook 하나가 정한다. 목록과 홈과 메뉴의 숫자가 같이 쓴다.
// 앱이 아는 것은 예상이다. 고객에게 연락하지 않고, 약속한 날을 저절로 바꾸지 않고, 물건을 누구 몫으로 나누지 않는다.
// 누가 보고 누를 수 있는지는 policy.js 가 정한다. 기록(audit_events)에 거래처 이름과 까닭은 넣지 않는다. 발주의 단가는 읽지 않는다.
// 잠그는 순서는 늘 발주 → 주문 → 이어 둔 줄이나 사용자다. 날은 한국 날짜, 'YYYY-MM-DD' 글자다. 시각은 DB 시계다. 업무 오류는 TaskError 다.
import { isDay } from './approval-delegation.js';
import { addDays } from './attendance.js';
import { record } from './audit.js';
import { readTx, withTransaction } from './db.js';
import { employed } from './employed.js';
import { countInto } from './menu-counts.js';
import { isKey } from './orders.js';
import { canHandleWait, canReadOrder, canSetArrival, canUnlinkWait } from './policy.js';
import { todayInSeoul } from './stock.js';
import { TaskError, readText } from './tasks.js';

export const READY_DAYS = 1;       // 들어오는 날부터 이만큼 뒤에 보낼 수 있다
export const DUE_DAYS = 180;       // 들어올 날은 오늘부터 이만큼 뒤까지
export const PROMISE_DAYS = 365;   // 약속한 날은 오늘부터 이만큼 뒤까지
export const NOTE_MAX = 100;

// fresh 면 화면을 새 submit_key 로 다시 그린다. hidden 이면 있지만 볼 수 없는 것이다.
const fail = (status, message, more = {}) => { throw Object.assign(new TaskError(status, message), more); };
const isId = (v) => /^\d{1,15}$/.test(String(v));
const STALE = '저장하지 않았습니다. 이 화면을 연 뒤에 바뀐 것이 있습니다. 지금 들어올 날과 약속한 날을 확인하고 다시 눌러 주세요.';

// ── 규칙 (DB 도 시계도 쓰지 않는다) ─────────────────────
// due_on 이 null 이면 미정이거나 적지 않은 것이다. today 를 안 주면 지났는지는 보지 않는다.
export function waitState({ due_on: dueOn, promised_on: promisedOn }, today) {
  if (!dueOn || (today && dueOn < today)) return 'unknown';
  return addDays(dueOn, READY_DAYS) > promisedOn ? 'late' : 'ok';
}

// 볼 것 목록에 넣을까. 지금 규칙에서는 이어 둔 것을 모두 본다.
export function needsLook(state) {
  return true;
}

// 화면에 쓸 것을 붙인다: 상태, 보낼 수 있는 날(모르면 null), 며칠 넘기는지, 들어올 날이 몇 번 바뀌었는지.
function withState(wait, today) {
  const state = waitState(wait, today);
  const readyOn = state === 'unknown' ? null : addDays(wait.due_on, READY_DAYS);
  return {
    ...wait, state, ready_on: readyOn, contacted: wait.contacted_at !== null, changes: changesOf(wait.dates),
    late_days: state === 'late' ? (Date.parse(readyOn) - Date.parse(wait.promised_on)) / 86_400_000 : 0,
  };
}
const changesOf = (dates) => Math.max(0, dates - 1);

// ── 읽기 ─────────────────────────────────────
const day = (column) => `to_char(${column}, 'YYYY-MM-DD')`;
// 발주의 지금 들어올 날(마지막 줄)과 적은 줄의 수
const NOW_DATE = (po) => `
  LEFT JOIN LATERAL (SELECT x.id, x.due_on, x.created_at FROM po_dates x WHERE x.purchase_order_id = ${po} ORDER BY x.id DESC LIMIT 1) d ON true
  CROSS JOIN LATERAL (SELECT count(*)::int AS dates FROM po_dates x WHERE x.purchase_order_id = ${po}) n`;

const WAITS = `
  SELECT w.id::int AS id, w.purchase_order_id::int AS purchase_order_id, w.order_id::int AS order_id, ${day('w.promised_on')} AS promised_on,
         w.contacted_at, w.contacted_note, cu.display_name AS contacter_name, cu.title AS contacter_title, w.unlinked_at, w.rev, w.created_by::int AS created_by,
         p.po_no, p.item_name, p.unit, p.status AS po_status, o.order_no, o.partner_name, o.status AS order_status, o.created_by::int AS order_by,
         (SELECT coalesce(sum(l.qty - shipped_qty(l.id)), 0)::int FROM sales_order_lines l WHERE l.order_id = o.id AND l.item_id = p.item_id) AS left_qty,
         ${day('d.due_on')} AS due_on, n.dates,
         greatest(w.created_at, d.created_at, (SELECT max(e.created_at) FROM po_wait_events e WHERE e.wait_id = w.id AND e.kind = 'promise')) AS since
    FROM po_waits w JOIN purchase_orders p ON p.id = w.purchase_order_id JOIN sales_orders o ON o.id = w.order_id
    LEFT JOIN users cu ON cu.id = w.contacted_by ${NOW_DATE('p.id')}`;
const LIVE = `w.unlinked_at IS NULL AND p.status = 'open' AND o.status = 'open'`;

const PURCHASES = `
  SELECT p.id::int AS id, p.po_no, p.partner_name, p.item_id, p.item_name, p.unit, p.qty, p.qty - received_qty(p.id)::int AS remaining, p.status,
         ${day('p.ordered_on')} AS ordered_on, d.id AS last_id, ${day('d.due_on')} AS due_on, n.dates
    FROM purchase_orders p ${NOW_DATE('p.id')}`;
const withChanges = (p) => ({ ...p, changes: changesOf(p.dates) });

// 볼 것: 이어져 있고 발주와 주문이 안 끝난 것 가운데 내가 볼 수 있는 주문. 약속한 날이 빠른 것부터.
export async function listLooks(db, user) {
  const today = await todayInSeoul(db);
  const { rows } = await db.query(`${WAITS} WHERE ${LIVE} ORDER BY w.promised_on, w.id`);
  return rows.filter((w) => canReadOrder(user, { id: w.order_id })).map((w) => withState(w, today)).filter((w) => needsLook(w.state));
}

// 홈에 나올 것: 내가 만든 주문 가운데 아직 연락하지 않은 것
export const listMyArrivals = async (db, user) => (await listLooks(db, user)).filter((w) => !w.contacted && w.order_by === Number(user.id));

// 메뉴의 들어올 물건 옆 숫자: 볼 것 가운데 아직 연락하지 않은 것
export function withArrivals(pool) {
  return async (req, res, next) => {
    if (req.user) await countInto(pool, req, 'arrivals', async (db) => (await listLooks(db, req.user)).filter((w) => !w.contacted).length);
    next();
  };
}

// 목록 화면: 볼 것과, 들어올 날을 적으러 갈 끝나지 않은 발주
export async function loadArrivals(pool, user) {
  return readTx(pool, async (db) => ({
    today: await todayInSeoul(db),
    waits: await listLooks(db, user),
    purchases: (await db.query(`${PURCHASES} WHERE p.status = 'open' ORDER BY d.due_on NULLS FIRST, p.id`)).rows.map(withChanges),
  }));
}

// 발주 하나: 들어올 날의 이력, 이어 둔 주문(볼 것에서 빠진 것도 모두), 이을 수 있는 주문. 없으면 null.
export async function loadArrival(pool, user, id) {
  if (!isId(id)) return null;
  return readTx(pool, async (db) => {
    const { rows: [purchase] } = await db.query(`${PURCHASES} WHERE p.id = $1`, [id]);
    if (!purchase) return null;
    const today = await todayInSeoul(db);
    const { rows: dates } = await db.query(
      `SELECT x.id, ${day('x.due_on')} AS due_on, x.reason, x.created_at, u.display_name AS actor, u.title AS actor_title
         FROM po_dates x JOIN users u ON u.id = x.set_by WHERE x.purchase_order_id = $1 ORDER BY x.id`, [id]);
    const { rows } = await db.query(`${WAITS} WHERE w.purchase_order_id = $1 ORDER BY w.promised_on, w.id`, [id]);
    const waits = rows.filter((w) => canReadOrder(user, { id: w.order_id })).map((w) => withState(w, today));
    const { rows: events } = await db.query(
      `SELECT e.wait_id::int AS wait_id, e.kind, ${day('e.day')} AS day, e.note, e.created_at, u.display_name AS actor, u.title AS actor_title
         FROM po_wait_events e JOIN users u ON u.id = e.actor_id WHERE e.wait_id = ANY($1::bigint[]) ORDER BY e.id`, [waits.map((w) => w.id)]);
    const orderNo = new Map(waits.map((w) => [w.id, w.order_no]));
    const { rows: orders } = purchase.status !== 'open' ? { rows: [] } : await db.query(
      `SELECT o.id::int AS id, o.order_no, o.partner_name, o.created_by::int AS order_by, l.qty - shipped_qty(l.id)::int AS left_qty
         FROM sales_orders o JOIN sales_order_lines l ON l.order_id = o.id AND l.item_id = $2
        WHERE o.status = 'open' AND NOT EXISTS (SELECT 1 FROM po_waits w WHERE w.purchase_order_id = $1 AND w.order_id = o.id AND w.unlinked_at IS NULL)
        ORDER BY o.id`, [id, purchase.item_id]);
    return {
      today, purchase: withChanges(purchase), dates,
      waits: waits.filter((w) => w.unlinked_at === null && whyOver(w) === ''),
      ended: waits.filter((w) => w.unlinked_at === null && whyOver(w) !== ''),
      events: events.map((e) => ({ ...e, order_no: orderNo.get(e.wait_id) })),
      orders: orders.filter((o) => canReadOrder(user, o) && canHandleWait(user, o)),
    };
  });
}

// ── 쓰기 ─────────────────────────────────────
// 저장이 끝날 때까지 퇴사나 역할 거두기와 섞이지 않게 내 줄을 잠그고 다시 읽는다. 재직 중이 아니면 undefined.
async function lockMe(client, req) {
  await client.query('SELECT 1 FROM users WHERE id = $1 FOR SHARE', [req.user.id]);
  return (await client.query(
    `SELECT u.id::int AS id, d.name AS "departmentName", ARRAY(SELECT role FROM user_roles WHERE user_id = u.id) AS roles
       FROM users u JOIN departments d ON d.id = u.department_id WHERE u.id = $1 AND ${employed('u')}`, [req.user.id])).rows[0];
}

// 발주의 줄을 잠그고 나서 읽는다. 없으면 404. 들어올 날 적기와 주문 잇기는 FOR UPDATE 라 서로 기다린다.
async function lockPurchase(client, id, how = 'UPDATE') {
  const { rowCount } = isId(id) ? await client.query(`SELECT 1 FROM purchase_orders WHERE id = $1 FOR ${how}`, [id]) : { rowCount: 0 };
  if (rowCount === 0) fail(404, '없는 발주입니다.');
  return (await client.query(`${PURCHASES} WHERE p.id = $1`, [id])).rows[0];
}
const PO_OVER = '이미 끝난 발주입니다.';
const ORDER_OVER = '이미 끝난 주문입니다.';
const whyOver = (w) => (w.unlinked_at !== null ? '이미 끊은 주문입니다.' : w.po_status !== 'open' ? PO_OVER : w.order_status !== 'open' ? ORDER_OVER : '');

const addEvent = (client, { waitId, kind, day: on = null, note = null, actorId }) => client.query(
  'INSERT INTO po_wait_events(wait_id, kind, day, note, actor_id, created_at) VALUES ($1, $2, $3::date, $4, $5, clock_timestamp())', [waitId, kind, on, note, actorId]);

// 들어올 날 한 줄을 넣고, 이 발주에 이어 둔 줄의 연락함을 모두 푼다. 발주의 줄은 부르는 쪽이 잠근다. 연습 자료도 이것을 쓴다.
export async function addDate(client, { purchaseId, dueOn, reason, actorId }) {
  await client.query(
    'INSERT INTO po_dates(purchase_order_id, due_on, reason, set_by, created_at) VALUES ($1, $2::date, $3, $4, clock_timestamp())', [purchaseId, dueOn, reason, actorId]);
  await client.query(
    `UPDATE po_waits SET contacted_at = NULL, contacted_note = NULL, contacted_by = NULL, rev = rev + 1
      WHERE purchase_order_id = $1 AND unlinked_at IS NULL`, [purchaseId]);
}

// 주문 하나를 잇고 번호를 돌려준다. 발주의 줄은 부르는 쪽이 잠근다. 연습 자료도 이것을 쓴다.
export async function addWait(client, { purchaseId, orderId, promisedOn, actorId, submitKey }) {
  const { rows: [{ id }] } = await client.query(
    `INSERT INTO po_waits(purchase_order_id, order_id, promised_on, created_by, created_at, submit_key) VALUES ($1, $2, $3::date, $4, clock_timestamp(), $5) RETURNING id`,
    [purchaseId, orderId, promisedOn, actorId, submitKey]);
  await addEvent(client, { waitId: id, kind: 'link', day: promisedOn, actorId });
  return id;
}

// 들어올 날을 적는다. 비우면 미정이다. 앞에 적은 날은 남는다.
// 차례대로: 없으면 404, 끝난 발주면 409, 재고 담당이 아니면 403, 그사이 누가 적었으면 409, 적은 것이 틀리면 400.
export async function setDate(pool, { purchaseId, values, req }) {
  await withTransaction(pool, async (client) => {
    const purchase = await lockPurchase(client, purchaseId);
    if (purchase.status !== 'open') fail(409, `${PO_OVER} 들어올 날을 적을 수 없습니다.`);
    const me = await lockMe(client, req);
    if (!canSetArrival(me)) fail(403, '들어올 날은 재고 담당만 적을 수 있습니다.');
    if (values.last_id !== (purchase.last_id ?? '')) fail(409, STALE);
    const today = await todayInSeoul(client);
    const last = addDays(today, DUE_DAYS);
    const dueOn = values.due_on.trim() || null;
    if (dueOn !== null && (!isDay(dueOn) || dueOn < today || dueOn > last)) fail(400, `들어올 날은 오늘(${today})부터 ${last}까지로 적거나, 모르면 비워 주세요.`);
    const isFirst = purchase.last_id === null;
    if (!isFirst && dueOn === purchase.due_on) fail(400, `지금 적힌 날(${dueOn ?? '미정'})과 같습니다. 바뀌었을 때만 적어 주세요.`);
    const reason = isFirst && values.reason.trim() === '' ? null : readText(values.reason, { name: '까닭', max: NOTE_MAX });
    await addDate(client, { purchaseId: purchase.id, dueOn, reason, actorId: me.id });
    await record(client, req, { action: 'arrival.date', resourceType: 'purchase_order', resourceId: purchase.id });
  });
}

// 약속한 날을 읽는다. 오늘부터 PROMISE_DAYS 일 안.
async function readPromise(client, raw) {
  const today = await todayInSeoul(client);
  const last = addDays(today, PROMISE_DAYS);
  if (!isDay(raw) || raw < today || raw > last) fail(400, `약속한 날은 오늘(${today})부터 ${last}까지로 적어 주세요.`);
  return raw;
}

// 발주와 주문을 잇고, 보여 줄 발주의 번호를 돌려준다. 같은 사람이 같은 submit_key 를 또 보내면 다른 것은 보지 않고 처음 저장한 것의 발주다.
// 차례대로: 없는 발주면 404, 쓴 키인지, 이을 수 없는 상태면 409, 할 수 없는 사람이면 403, 적은 것이 틀리면 400. 없는 주문은 모르는 값이라 400.
export async function linkOrder(pool, { purchaseId, values, req }) {
  const saved = async (db) => {
    if (!isKey(values.submit_key)) return null;
    const { rows: [found] } = await db.query('SELECT purchase_order_id::int AS id, created_by::int AS created_by FROM po_waits WHERE submit_key = $1', [values.submit_key]);
    if (!found) return null;
    return found.created_by === Number(req.user.id) ? found.id : fail(409, '이 화면의 확인 값은 이미 쓰였습니다. 내용을 확인하고 다시 눌러 주세요.', { fresh: true });
  };
  try {
    return await withTransaction(pool, async (client) => {
      const purchase = await lockPurchase(client, purchaseId);
      const before = await saved(client);   // 잠근 다음에 본다. 동시에 온 같은 키는 여기서 앞의 것을 본다
      if (before !== null) return before;
      if (purchase.status !== 'open') fail(409, `${PO_OVER} 주문을 이을 수 없습니다.`);
      const { rows: [order] } = isId(values.order_id)
        ? await client.query('SELECT id::int AS id, status, created_by::int AS order_by FROM sales_orders WHERE id = $1 FOR SHARE', [values.order_id]) : { rows: [] };
      const me = await lockMe(client, req);
      if (!order || !canReadOrder(me, order)) fail(400, '이을 주문을 골라 주세요.');
      if (order.status !== 'open') fail(409, `${ORDER_OVER} 이을 수 없습니다.`);
      const { rowCount: hasItem } = await client.query('SELECT 1 FROM sales_order_lines WHERE order_id = $1 AND item_id = $2', [order.id, purchase.item_id]);
      if (!hasItem) fail(409, `${purchase.item_name}이(가) 들어 있지 않은 주문입니다.`);
      const { rowCount: linked } = await client.query('SELECT 1 FROM po_waits WHERE purchase_order_id = $1 AND order_id = $2 AND unlinked_at IS NULL', [purchase.id, order.id]);
      if (linked) fail(409, '이미 이어 둔 주문입니다. 약속한 날이 바뀌었으면 그 줄에서 고쳐 주세요.');
      if (!canHandleWait(me, order)) fail(403, '재고 담당과 그 주문을 만든 사람만 이을 수 있습니다.');
      if (!isKey(values.submit_key)) fail(400, '화면의 확인 값이 없습니다. 내용을 확인하고 다시 눌러 주세요.', { fresh: true });
      const promisedOn = await readPromise(client, values.promised_on);
      const id = await addWait(client, { purchaseId: purchase.id, orderId: order.id, promisedOn, actorId: me.id, submitKey: values.submit_key });
      await record(client, req, { action: 'arrival.link', resourceType: 'po_wait', resourceId: id });
      return purchase.id;
    });
  } catch (e) {
    // 같은 키가 다른 발주로 동시에 왔다. UNIQUE 가 하나만 받았다.
    if (e.code === '23505' && e.constraint === 'po_waits_submit_key_key') return saved(pool);
    throw e;
  }
}

const handler = { can: canHandleWait, only: '주문을 만든 사람과 재고 담당만 할 수 있습니다.' };
// 이어 둔 것에 하는 일마다: 누가(can. 아니면 only 로 403), 하는 일(work). work 는 이력에 남길 { day, note } 를 돌려준다.
export const ACTIONS = {
  promise: {
    ...handler,
    async work(client, { wait }, values) {
      const on = await readPromise(client, values.promised_on);
      if (on === wait.promised_on) fail(400, `지금 약속한 날(${on})과 같습니다. 고객과 새로 정한 날을 적어 주세요.`);
      const note = readText(values.reason, { name: '까닭', max: NOTE_MAX });
      await client.query('UPDATE po_waits SET promised_on = $2::date, contacted_at = NULL, contacted_note = NULL, contacted_by = NULL WHERE id = $1', [wait.id, on]);
      return { day: on, note };
    },
  },
  contact: {
    ...handler,
    async work(client, { wait, me }, values) {
      const note = readText(values.note, { name: '연락한 내용', max: NOTE_MAX });
      await client.query('UPDATE po_waits SET contacted_at = clock_timestamp(), contacted_note = $2, contacted_by = $3 WHERE id = $1', [wait.id, note, me.id]);
      return { note };
    },
  },
  unlink: {
    can: canUnlinkWait, only: '이은 사람과 재고 담당만 끊을 수 있습니다.',
    async work(client, { wait }) {
      await client.query('UPDATE po_waits SET unlinked_at = clock_timestamp() WHERE id = $1', [wait.id]);
      return {};
    },
  },
};
// 화면에 칸을 보일까. 저장할 때와 같은 조건이다.
export const canDo = (kind, user, wait) => whyOver(wait) === '' && ACTIONS[kind].can(user, wait);

// 이어 둔 것 하나에 ACTIONS 의 일을 한다. 발주, 주문, 이어 둔 줄을 차례로 잠그고 나서 읽는다.
// 차례대로: 볼 수 없으면 404, 끊었거나 끝난 것이면 409, 할 수 없는 사람이면 403, 옛 화면이면 409, 적은 것이 틀리면 400.
export async function changeWait(pool, { id, kind, values, req }) {
  const action = ACTIONS[kind];
  await withTransaction(pool, async (client) => {
    const { rows: [at] } = isId(id) ? await client.query('SELECT purchase_order_id, order_id FROM po_waits WHERE id = $1', [id]) : { rows: [] };   // 둘은 바뀌지 않는다
    if (!at) fail(404, '없는 것입니다.');
    await lockPurchase(client, at.purchase_order_id, 'SHARE');
    await client.query('SELECT 1 FROM sales_orders WHERE id = $1 FOR SHARE', [at.order_id]);
    await client.query('SELECT 1 FROM po_waits WHERE id = $1 FOR UPDATE', [id]);
    const me = await lockMe(client, req);
    const { rows: [wait] } = await client.query(`${WAITS} WHERE w.id = $1`, [id]);
    if (!canReadOrder(me, { id: wait.order_id })) fail(404, '없는 것입니다.', { hidden: true });
    const why = whyOver(wait);
    if (why) fail(409, `${why} 아무것도 바꿀 수 없습니다.`);
    if (!action.can(me, wait)) fail(403, action.only);
    if (values.rev !== String(wait.rev)) fail(409, STALE);
    await client.query('UPDATE po_waits SET rev = rev + 1 WHERE id = $1', [id]);   // 끊으면 더 바꿀 수 없으므로 하는 일보다 먼저 올린다
    const done = await action.work(client, { wait, me }, values);
    await addEvent(client, { waitId: wait.id, kind, ...done, actorId: me.id });
    await record(client, req, { action: 'arrival.event', resourceType: 'po_wait', resourceId: wait.id, detail: { kind } });
  });
}
