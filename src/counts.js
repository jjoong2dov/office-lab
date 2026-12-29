// 재고 조사: stock_counts, stock_count_lines 를 읽고 쓰는 일은 이 파일에만 둔다. 재고 줄은 stock.js 가 넣는다.
// 안 센 줄의 화면 수량은 어디에도 적어 두지 않는다. 줄을 적는 순간에 세어 book_qty 에 남기고, 승인하면 그 차이(센 수량 - book_qty)만 재고에 더한다.
// 잠그는 순서: 조사(stock_counts) → 품목 번호 순서.
import { record } from './audit.js';
import { withTransaction } from './db.js';
import { canApproveCount } from './policy.js';
import { QTY_MAX, addCountEntries, checkNote, checkWarehouse, itemsWithEntries, lockItemStock, toQty, todayInSeoul } from './stock.js';

export const COUNT_STATUS = { counting: '세는 중', submitted: '승인 요청', approved: '승인됨', cancelled: '그만둠' };

// 업무 오류. status 는 응답 코드, message 는 화면에 보여 줄 말이다.
export class CountError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const fail = (status, message) => { throw new CountError(status, message); };
const toId = (v) => (/^\d{1,15}$/.test(String(v)) ? String(v) : null);

// ── 읽기 ─────────────────────────────────────
// 최근 것부터. counted 는 센 품목, total 은 모든 품목, differs 는 차이가 있는 품목의 수.
export async function listCounts(db) {
  return (await db.query(
    `SELECT c.id, w.name AS warehouse, c.status, u.display_name AS starter, c.started_at,
            count(l.item_id)::int AS total, count(l.counted_qty)::int AS counted, (count(*) FILTER (WHERE l.counted_qty <> l.book_qty))::int AS differs
       FROM stock_counts c JOIN warehouses w ON w.id = c.warehouse_id JOIN users u ON u.id = c.started_by
       LEFT JOIN stock_count_lines l ON l.count_id = c.id
      GROUP BY c.id, w.name, u.display_name ORDER BY c.id DESC`)).rows;
}

// 그날까지 시작했는데 아직 끝나지 않은 조사. 마감 전의 확인 목록이 쓴다.
export async function openCounts(db, day) {
  return (await db.query(
    `SELECT c.id, w.name AS warehouse, c.status, to_char(c.started_at AT TIME ZONE 'Asia/Seoul', 'YYYY-MM-DD') AS started_on
       FROM stock_counts c JOIN warehouses w ON w.id = c.warehouse_id
      WHERE c.status IN ('counting', 'submitted') AND (c.started_at AT TIME ZONE 'Asia/Seoul')::date <= $1::date ORDER BY c.id`, [day])).rows;
}

// 조사 하나와 그 줄. 없으면 null. diff 는 안 센 줄이면 null 이다. counter_ids 는 줄을 적은 사람들.
export async function findCount(db, id) {
  if (toId(id) === null) return null;
  const { rows: [count] } = await db.query(
    `SELECT c.id, c.warehouse_id, w.name AS warehouse, c.status, c.started_by, u.display_name AS starter, c.started_at, c.submitted_at,
            a.display_name AS approver, c.approved_at, c.reject_note
       FROM stock_counts c JOIN warehouses w ON w.id = c.warehouse_id JOIN users u ON u.id = c.started_by
       LEFT JOIN users a ON a.id = c.approved_by WHERE c.id = $1`, [id]);
  if (!count) return null;
  const { rows: lines } = await db.query(
    `SELECT l.item_id, i.code, l.item_name, i.unit, i.stopped_at, l.book_qty, l.counted_qty, l.counted_qty - l.book_qty AS diff, l.reason,
            l.counted_by, u.display_name AS counter, l.counted_at
       FROM stock_count_lines l JOIN items i ON i.id = l.item_id LEFT JOIN users u ON u.id = l.counted_by
      WHERE l.count_id = $1 ORDER BY i.code`, [id]);
  return { ...count, lines, counter_ids: [...new Set(lines.filter((l) => l.counted_by !== null).map((l) => l.counted_by))] };
}

// 품목 더하기에서 고를 수 있는, 이 조사에 아직 없는 품목. 사용 중지한 것도 선반에 남아 있을 수 있어 나온다.
export async function addableItems(db, countId) {
  return (await db.query(
    `SELECT id, code, name, stopped_at FROM items i
      WHERE NOT EXISTS (SELECT 1 FROM stock_count_lines WHERE count_id = $1 AND item_id = i.id) ORDER BY code`, [countId])).rows;
}

// ── 쓰기 ─────────────────────────────────────
// 조사를 잠근 다음에 읽는다. 상태가 다르면 409.
async function lockCount(client, id) {
  await client.query('SELECT 1 FROM stock_counts WHERE id = $1 FOR UPDATE', [id]);
  return findCount(client, id);
}
function refuseUnless(count, status) {
  if (count.status !== status) fail(409, `지금은 할 수 없습니다. 이 조사는 '${COUNT_STATUS[count.status]}' 상태입니다.`);
}
async function lockCounting(client, id) {
  const count = await lockCount(client, id);
  refuseUnless(count, 'counting');
  return count;
}
const lineOf = (count, itemId) => count.lines.find((l) => l.item_id === itemId) ?? fail(400, '이 조사에 없는 품목입니다.');

async function addLines(client, countId, itemIds) {
  return (await client.query(
    `INSERT INTO stock_count_lines(count_id, item_id, item_name) SELECT $1, id, name FROM items WHERE id = ANY($2::bigint[])
     ON CONFLICT DO NOTHING`, [countId, itemIds])).rowCount;
}

// 조사를 시작하고 번호를 돌려준다. 한 창고에 하나인 것은 부분 UNIQUE(stock_counts_one_active)가 지킨다.
export async function startCount(pool, { warehouseId, req }) {
  try {
    return await withTransaction(pool, async (client) => {
      await checkWarehouse(client, warehouseId);
      const { rows: [{ id }] } = await client.query(
        'INSERT INTO stock_counts(warehouse_id, started_by) VALUES ($1, $2) RETURNING id', [warehouseId, req.user.id]);
      await addLines(client, id, await itemsWithEntries(client, warehouseId));
      await record(client, req, { action: 'count.start', resourceType: 'stock_count', resourceId: id, detail: { warehouse_id: Number(warehouseId) } });
      return id;
    });
  } catch (e) {
    if (e.code === '23505' && e.constraint === 'stock_counts_one_active') fail(409, '이 창고는 이미 조사하는 중입니다. 하던 조사를 끝내거나 그만둔 다음에 시작해 주세요.');
    throw e;
  }
}

export async function addItem(pool, { countId, itemId }) {
  await withTransaction(pool, async (client) => {
    const count = await lockCounting(client, countId);
    const { item } = await lockItemStock(client, { itemId, warehouseId: count.warehouse_id });
    if (await addLines(client, countId, [item.id]) === 0) fail(409, '이미 이 조사에 있는 품목입니다.');
  });
}

// 센 수량을 적는다. 다시 적으면 화면 수량도 지금 것으로 바뀐다. 이유는 나중에 적어도 된다.
export async function writeLine(pool, { countId, itemId, counted, reason, req }) {
  const qty = toQty(counted);
  if (!(qty <= QTY_MAX)) fail(400, `센 수량은 0부터 ${QTY_MAX.toLocaleString('ko-KR')} 사이의 정수로 적어 주세요.`);
  const text = reason.trim() === '' ? '' : checkNote(reason);
  await withTransaction(pool, async (client) => {
    const count = await lockCounting(client, countId);
    lineOf(count, itemId);
    const { qty: book } = await lockItemStock(client, { itemId, warehouseId: count.warehouse_id });
    await client.query(
      `UPDATE stock_count_lines SET book_qty = $3, counted_qty = $4, reason = $5, counted_by = $6, counted_at = clock_timestamp()
        WHERE count_id = $1 AND item_id = $2`, [countId, itemId, book, qty, text, req.user.id]);
  });
}

// 이유만 고친다. 센 수량과 화면 수량, 센 사람은 그대로다.
export async function writeReason(pool, { countId, itemId, reason }) {
  const text = checkNote(reason);
  await withTransaction(pool, async (client) => {
    if (lineOf(await lockCounting(client, countId), itemId).diff === null) fail(409, '아직 안 센 품목입니다. 센 수량을 먼저 적어 주세요.');
    await client.query('UPDATE stock_count_lines SET reason = $3 WHERE count_id = $1 AND item_id = $2', [countId, itemId, text]);
  });
}

const log = (client, req, action, id) => record(client, req, { action, resourceType: 'stock_count', resourceId: id });

export async function submitCount(pool, { countId, req }) {
  await withTransaction(pool, async (client) => {
    const { lines } = await lockCounting(client, countId);
    if (lines.every((l) => l.diff === null)) fail(409, '아직 센 품목이 없습니다. 하나라도 센 다음에 승인을 요청해 주세요.');
    const missing = lines.filter((l) => l.diff && l.reason === '').map((l) => l.item_name);
    if (missing.length > 0) fail(409, `차이가 있는 품목에 이유를 적어 주세요: ${missing.join(', ')}`);
    await client.query(`UPDATE stock_counts SET status = 'submitted', submitted_at = now() WHERE id = $1`, [countId]);
    await log(client, req, 'count.submit', countId);
  });
}

export async function cancelCount(pool, { countId, req }) {
  await withTransaction(pool, async (client) => {
    await lockCounting(client, countId);
    await client.query(`UPDATE stock_counts SET status = 'cancelled' WHERE id = $1`, [countId]);
    await log(client, req, 'count.cancel', countId);
  });
}

// 승인과 반려. 그사이 반려되어 이 사람이 다시 셌을 수 있으므로, 자기가 센 조사인지도 잠근 다음에 본다.
async function lockForDecision(client, countId, req) {
  const count = await lockCount(client, countId);
  if (!canApproveCount(req.user, count)) fail(403, '재고 조사 승인자만 승인하고 반려할 수 있고, 자기가 시작했거나 센 조사는 할 수 없습니다.');
  refuseUnless(count, 'submitted');
  return count;
}

// 차이를 한꺼번에 재고에 넣는다. 하나라도 0 아래가 되면 아무것도 바뀌지 않는다.
export async function approveCount(pool, { countId, req }) {
  await withTransaction(pool, async (client) => {
    const count = await lockForDecision(client, countId, req);
    await addCountEntries(client, {
      countId, warehouseId: count.warehouse_id, onDay: await todayInSeoul(client), actorId: req.user.id,
      lines: count.lines.filter((l) => l.diff).map((l) => ({ itemId: l.item_id, qty: l.diff, note: l.reason })),
    });
    await client.query(`UPDATE stock_counts SET status = 'approved', approved_by = $2, approved_at = now() WHERE id = $1`, [countId, req.user.id]);
    await log(client, req, 'count.approve', countId);
  });
}

// 세는 중으로 돌려보낸다. 적은 줄은 그대로 남고, 다시 센 것만 고쳐 적으면 된다.
export async function rejectCount(pool, { countId, note, req }) {
  await withTransaction(pool, async (client) => {
    await lockForDecision(client, countId, req);
    await client.query(`UPDATE stock_counts SET status = 'counting', submitted_at = NULL, reject_note = $2 WHERE id = $1`, [countId, checkNote(note)]);
    await log(client, req, 'count.reject', countId);
  });
}
