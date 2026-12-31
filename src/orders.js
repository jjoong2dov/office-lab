// 주문과 출하: 이 표들을 읽고 쓰는 일은 이 파일에만 둔다. 재고 줄은 stock.js 의 addShipmentEntries 가 넣는다.
// 재고는 출하를 확정할 때만 줄어든다. 보낸 수량과 남은 수량은 저장하지 않고 언제나 DB 함수 shipped_qty 로 센다 (취소된 출하는 빼고, 반품은 빼지 않는다).
// 잠그는 순서: 주문 줄(sales_orders) → 출하 줄(shipments) → 품목 줄(번호순). 모두 이 순서라 서로 멈춰 서지 않는다.
import { formatDocNo } from './approval-number.js';
import { record } from './audit.js';
import { withTransaction } from './db.js';
import { QTY_MAX, addShipmentEntries, checkDay, checkNote, checkWarehouse, toQty } from './stock.js';

export const LINES_MAX = 5;   // 주문 하나에 넣는 품목 줄
export const PRICE_MAX = 100_000_000;   // 다섯 줄을 가장 크게 곱해 더해도 JS 가 정확히 셀 수 있는 크기다
export const ORDER_STATUS = { open: '진행 중', done: '완료', closed: '나머지 마무리', cancelled: '취소' };

// 업무 오류. status 는 응답 코드, message 는 화면에 보여 줄 말이다. newKey 면 화면을 새 submit_key 로 다시 그린다.
export class OrderError extends Error {
  constructor(status, message, { newKey = false } = {}) { super(message); this.status = status; this.newKey = newKey; }
}
const fail = (status, message, options) => { throw new OrderError(status, message, options); };

const UUID_RE = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
export const isKey = (v) => UUID_RE.test(v);
const toId = (v) => (/^\d{1,15}$/.test(String(v)) ? String(v) : null);
const num = (n) => n.toLocaleString('ko-KR');

// ── 읽기 ─────────────────────────────────────
// 최근 것부터. status 가 없으면 모두. remaining 은 줄마다 남은 수량을 더한 값이다.
export async function listOrders(db, status = null) {
  const { rows } = await db.query(
    `SELECT o.id, o.order_no, o.partner_name, to_char(o.ordered_on, 'YYYY-MM-DD') AS ordered_on, o.status,
            (SELECT sum(l.qty - shipped_qty(l.id)) FROM sales_order_lines l WHERE l.order_id = o.id) AS remaining
       FROM sales_orders o
      WHERE $1::text IS NULL OR o.status = $1
      ORDER BY o.ordered_on DESC, o.id DESC`, [status]);
  return rows.map((o) => ({ ...o, remaining: Number(o.remaining) }));
}

// 줄마다 주문 수량(qty), 보낸 수량(shipped), 남은 수량(remaining).
async function orderLines(db, orderId) {
  const { rows } = await db.query(
    `SELECT l.id, l.line_no, l.item_id, i.code, i.tracks_expiry, l.item_name, l.unit, l.qty, l.unit_price,
            shipped_qty(l.id) AS shipped
       FROM sales_order_lines l JOIN items i ON i.id = l.item_id
      WHERE l.order_id = $1 ORDER BY l.line_no`, [orderId]);
  return rows.map((l) => ({ ...l, unit_price: Number(l.unit_price), shipped: Number(l.shipped), remaining: l.qty - Number(l.shipped) }));
}

// 주문 하나와 그 줄, 출하 기록. 없으면 null.
export async function findOrder(db, id) {
  if (toId(id) === null) return null;
  const { rows: [order] } = await db.query(
    `SELECT o.id, o.order_no, o.partner_name, to_char(o.ordered_on, 'YYYY-MM-DD') AS ordered_on, o.status, o.close_reason,
            o.closed_at, u.display_name AS creator, o.quote_version_id, to_char(o.agreed_on, 'YYYY-MM-DD') AS agreed_on, o.agreed_how, o.agreed_note
       FROM sales_orders o JOIN users u ON u.id = o.created_by WHERE o.id = $1`, [id]);
  if (!order) return null;
  const lines = await orderLines(db, id);
  const { rows: shipments } = await db.query(
    `SELECT s.id, to_char(s.shipped_on, 'YYYY-MM-DD') AS shipped_on, w.name AS warehouse, u.display_name AS actor,
            (SELECT json_agg(json_build_object('name', l.item_name, 'unit', l.unit, 'qty', sl.qty) ORDER BY l.line_no)
               FROM shipment_lines sl JOIN sales_order_lines l ON l.id = sl.order_line_id WHERE sl.shipment_id = s.id) AS lines
       FROM shipments s JOIN warehouses w ON w.id = s.warehouse_id JOIN users u ON u.id = s.confirmed_by
      WHERE s.order_id = $1 ORDER BY s.id`, [id]);
  return { ...order, lines, shipments };
}

// 이 견적 차수들로 만든 살아 있는(취소하지 않은) 주문. 없으면 null.
// 살아 있는 주문이 있으면 다음 차수를 보낼 수 없으므로(quotes.js) 견적 하나에 많아야 하나다.
export async function liveOrderOf(db, versionIds) {
  const { rows: [order] } = await db.query(
    `SELECT id, order_no, quote_version_id FROM sales_orders WHERE quote_version_id = ANY($1::bigint[]) AND status <> 'cancelled'`, [versionIds]);
  return order ?? null;
}

// ── 주문 넣기 ──────────────────────────────────
// 화면의 다섯 줄에서 빈 줄을 빼고 규칙을 본다. rows: [{ item, qty, price }] (글자 그대로). 견적(quotes.js)도 이것을 쓴다.
export function checkRows(rows) {
  const lines = [];
  for (const [i, row] of rows.entries()) {
    const [item, qty, price] = [row.item.trim(), row.qty.trim(), row.price.trim()];
    if (item === '' && qty === '' && price === '') continue;
    const at = `${i + 1}번째 줄: `;
    if (toId(item) === null) fail(400, `${at}품목을 골라 주세요.`);
    const line = { itemId: String(BigInt(item)), qty: toQty(qty), unitPrice: toQty(price) };
    if (!(line.qty >= 1 && line.qty <= QTY_MAX)) fail(400, `${at}수량은 1부터 ${num(QTY_MAX)} 사이의 정수로 적어 주세요.`);
    if (!(line.unitPrice >= 1 && line.unitPrice <= PRICE_MAX)) fail(400, `${at}단가는 1원부터 ${num(PRICE_MAX)}원 사이의 정수로 적어 주세요.`);
    if (lines.some((l) => l.itemId === line.itemId)) fail(400, `${at}같은 품목이 두 줄에 있습니다. 한 줄로 합쳐 주세요.`);
    lines.push(line);
  }
  if (lines.length === 0) fail(400, '품목을 한 줄 이상 적어 주세요.');
  return lines;
}

// 거래처와 품목을 잠그고(사용 중지·이름 바꾸기·지우기가 기다린다) 새 주문에 쓸 수 있는지 본다.
async function lockForOrder(client, partnerId, itemIds) {
  if (toId(partnerId) === null) fail(400, '거래처를 골라 주세요.');
  const { rows: [partner] } = await client.query('SELECT id, name, kind, stopped_at FROM partners WHERE id = $1 FOR SHARE', [partnerId]);
  if (!partner) fail(400, '거래처를 골라 주세요.');
  if (partner.kind === 'supplier') fail(400, '공급처에는 주문을 넣을 수 없습니다. 고객인 거래처를 골라 주세요.');
  const { rows: items } = await client.query('SELECT id, name, unit, stopped_at FROM items WHERE id = ANY($1::bigint[]) ORDER BY id FOR SHARE', [itemIds]);
  if (items.length !== itemIds.length) fail(400, '없는 품목이 있습니다. 다시 골라 주세요.');
  if (partner.stopped_at !== null) fail(409, `사용 중지한 거래처입니다: ${partner.name}`);
  const stopped = items.filter((i) => i.stopped_at !== null);
  if (stopped.length > 0) fail(409, `사용 중지한 품목이 있습니다: ${stopped.map((i) => i.name).join(', ')}`);
  return { partner, items: new Map(items.map((i) => [i.id, i])) };
}

// 다음 주문 번호. 같은 연도의 다른 주문은 이 트랜잭션이 끝날 때까지 카운터 줄에서 기다린다. 되돌려지면 번호도 되돌려진다.
async function nextOrderNo(client, onDay) {
  const year = onDay.slice(0, 4);
  const { rows: [{ last_no: seq }] } = await client.query(
    `INSERT INTO sales_order_counters(year, last_no) VALUES ($1, 1)
     ON CONFLICT (year) DO UPDATE SET last_no = sales_order_counters.last_no + 1 RETURNING last_no`, [Number(year)]);
  return formatDocNo({ code: 'SO', year, seq });
}

// 주문 하나를 넣고 번호를 돌려준다. lines: [{ itemId, qty, unitPrice }]. 감사 기록은 부르는 쪽이 같은 client 로 남긴다.
// agreed 는 견적에서 옮긴 주문(68편)만 준다: { versionId, on, how, note }.
export async function addOrder(client, { partnerId, onDay, lines, actorId, submitKey, agreed = null }) {
  await checkDay(client, onDay);
  const { partner, items } = await lockForOrder(client, partnerId, lines.map((l) => l.itemId));
  const { rows: [{ id }] } = await client.query(
    `INSERT INTO sales_orders(order_no, partner_id, partner_name, ordered_on, created_by, submit_key, quote_version_id, agreed_on, agreed_how, agreed_note)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
    [await nextOrderNo(client, onDay), partner.id, partner.name, onDay, actorId, submitKey,
      agreed?.versionId ?? null, agreed?.on ?? null, agreed?.how ?? null, agreed?.note ?? null]);
  for (const [i, line] of lines.entries()) {
    const item = items.get(line.itemId);
    await client.query(
      `INSERT INTO sales_order_lines(order_id, line_no, item_id, item_name, unit, qty, unit_price) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [id, i + 1, item.id, item.name, item.unit, line.qty, line.unitPrice]);
  }
  return id;
}

const SENT_OTHER = '이 화면에서 이미 저장한 것과 내용이 다릅니다. 저장한 것은 그대로 있습니다. 목록에서 먼저 확인하고, 따로 더 넣으려는 것이면 한 번 더 눌러 주세요.';

// 이 키로 이미 넣은 주문의 번호. 없으면 null. 내용이 다르면 조용히 넘기지 않고 409.
async function submittedOrder(db, { submitKey, actorId, partnerId, onDay, lines }) {
  const { rows: [found] } = await db.query(
    `SELECT id, partner_id, to_char(ordered_on, 'YYYY-MM-DD') AS on_day, created_by FROM sales_orders WHERE submit_key = $1`, [submitKey]);
  if (!found) return null;
  const shape = (list) => JSON.stringify(list.map((l) => [String(l.itemId), l.qty, l.unitPrice]));
  const saved = (await orderLines(db, found.id)).map((l) => ({ itemId: l.item_id, qty: l.qty, unitPrice: l.unit_price }));
  const same = Number(found.created_by) === Number(actorId) && found.partner_id === partnerId && found.on_day === onDay && shape(saved) === shape(lines);
  return same ? found.id : fail(409, SENT_OTHER, { newKey: true });
}

// 화면에서 온 주문. 같은 화면에서 두 번 눌렀으면 처음 주문의 번호를 돌려준다.
export async function createOrder(pool, { values, rows, req }) {
  const lines = checkRows(rows);
  if (!isKey(values.submit_key)) fail(400, '화면의 확인 값이 없습니다. 내용을 확인하고 다시 눌러 주세요.', { newKey: true });
  const order = { partnerId: values.partner, onDay: values.on, lines, actorId: req.user.id, submitKey: values.submit_key };
  const before = await submittedOrder(pool, order);
  if (before !== null) return before;
  try {
    return await withTransaction(pool, async (client) => {
      const id = await addOrder(client, order);
      await record(client, req, { action: 'order.create', resourceType: 'sales_order', resourceId: id, detail: { partner_id: Number(order.partnerId), lines: lines.length } });
      return id;
    });
  } catch (e) {
    // 같은 키가 동시에 왔다. UNIQUE 가 하나만 받았고, 이쪽은 번호까지 되돌려졌다.
    if (e.code === '23505' && e.constraint === 'sales_orders_submit_key_key') return submittedOrder(pool, order);
    throw e;
  }
}

// ── 주문을 잠그고 하는 일 ─────────────────────────
async function lockOrder(client, id) {
  return (await client.query(
    `SELECT id, order_no, status, to_char(ordered_on, 'YYYY-MM-DD') AS ordered_on FROM sales_orders WHERE id = $1 FOR UPDATE`, [id])).rows[0];
}

// 출하 하나를 다루는 일(취소·반품, returns.js)이 먼저 부른다. 주문 → 출하 순서로 잠그고 주문을 돌려준다.
export async function lockShipment(client, shipmentId) {
  const { rows: [{ order_id: orderId }] } = await client.query('SELECT order_id FROM shipments WHERE id = $1', [shipmentId]);
  const order = await lockOrder(client, orderId);
  await client.query('SELECT 1 FROM shipments WHERE id = $1 FOR UPDATE', [shipmentId]);
  return order;
}

// 출하가 취소되어 남은 수량이 다시 생긴 주문. 완료였으면 진행 중으로 돌린다. 마무리한 주문은 다시 열지 않는다. order 는 잠근 것이다.
export async function reopenIfDone(client, order) {
  if (order.status === 'done') await client.query(`UPDATE sales_orders SET status = 'open', closed_at = NULL WHERE id = $1`, [order.id]);
}

const refuseEnded = (order) => {
  if (order.status !== 'open') fail(409, `이미 끝난 주문입니다 (${ORDER_STATUS[order.status]}).`);
};

// 이 키로 이미 확정한 출하인가. 내용이 다르면 409.
async function alreadyShipped(client, { submitKey, orderId, warehouseId, onDay, wanted }) {
  const { rows: [found] } = await client.query(
    `SELECT id, order_id, warehouse_id, to_char(shipped_on, 'YYYY-MM-DD') AS on_day FROM shipments WHERE submit_key = $1`, [submitKey]);
  if (!found) return false;
  const { rows: saved } = await client.query('SELECT order_line_id, qty FROM shipment_lines WHERE shipment_id = $1', [found.id]);
  const same = found.order_id === orderId && found.warehouse_id === warehouseId && found.on_day === onDay
    && saved.length === wanted.length && wanted.every((w) => saved.some((s) => s.order_line_id === w.line.id && s.qty === w.qty));
  return same || fail(409, SENT_OTHER, { newKey: true });
}

// 출하를 확정한다. qtys: { 줄 번호: 적은 글자 }. 한 품목이라도 막히면 아무것도 남지 않는다.
// 마지막 줄까지 다 보냈으면 주문을 완료로 바꾼다. 재고가 줄어드는 곳은 여기뿐이다.
// 출하 번호를 돌려준다. 이 키로 이미 확정한 출하면 null. 감사 기록은 부르는 쪽이 같은 client 로 남긴다.
export async function addShipment(client, { orderId, warehouseId, onDay, qtys, actorId, submitKey }) {
  const order = await lockOrder(client, orderId);
  const lines = await orderLines(client, orderId);
  const wanted = [];
  for (const line of lines) {
    const text = (qtys[line.line_no] ?? '').trim();
    const qty = text === '' ? 0 : toQty(text);
    if (Number.isNaN(qty)) fail(400, `${line.item_name}: 보낼 수량은 0 이상의 정수로 적거나 비워 주세요.`);
    if (qty > 0) wanted.push({ line, qty });
  }
  if (wanted.length === 0) fail(400, '보낼 수량을 한 품목 이상 적어 주세요.');
  // 두 번 눌러 온 것은 주문이 그사이 완료됐어도 오류가 아니다. 그래서 끝난 주문인지보다 먼저 본다.
  if (isKey(submitKey) && await alreadyShipped(client, { submitKey, orderId: order.id, warehouseId, onDay, wanted })) return null;
  refuseEnded(order);
  if (!isKey(submitKey)) fail(400, '화면의 확인 값이 없습니다. 내용을 확인하고 다시 눌러 주세요.', { newKey: true });
  await checkWarehouse(client, warehouseId);
  await checkDay(client, onDay);
  if (onDay < order.ordered_on) fail(400, `주문 날짜(${order.ordered_on})보다 이른 날에는 보낼 수 없습니다.`);
  const over = wanted.filter(({ line, qty }) => qty > line.remaining);
  if (over.length > 0) {
    fail(409, over.map(({ line, qty }) => `${line.item_name}: 남은 수량은 ${num(line.remaining)}${line.unit}입니다. ${num(qty - line.remaining)}${line.unit} 많습니다.`).join(' '));
  }
  const { rows: [{ id }] } = await client.query(
    'INSERT INTO shipments(order_id, warehouse_id, shipped_on, confirmed_by, submit_key) VALUES ($1, $2, $3, $4, $5) RETURNING id',
    [order.id, warehouseId, onDay, actorId, submitKey]);
  for (const { line, qty } of wanted) {
    await client.query('INSERT INTO shipment_lines(shipment_id, order_line_id, qty) VALUES ($1, $2, $3)', [id, line.id, qty]);
  }
  await addShipmentEntries(client, {
    shipmentId: id, warehouseId, onDay, actorId, lines: wanted.map(({ line, qty }) => ({ itemId: line.item_id, qty })),
  });
  const sending = new Map(wanted.map(({ line, qty }) => [line.id, qty]));
  if (lines.every((l) => l.remaining === (sending.get(l.id) ?? 0))) {
    await client.query(`UPDATE sales_orders SET status = 'done', closed_at = now() WHERE id = $1`, [order.id]);
  }
  return id;
}

// 화면에서 온 출하 확정.
export async function confirmShipment(pool, { orderId, values, qtys, req }) {
  const { warehouse: warehouseId, on: onDay, submit_key: submitKey } = values;
  await withTransaction(pool, async (client) => {
    const id = await addShipment(client, { orderId, warehouseId, onDay, qtys, actorId: req.user.id, submitKey });
    if (id === null) return;
    await record(client, req, {
      action: 'shipment.confirm', resourceType: 'shipment', resourceId: id, detail: { order_id: Number(orderId), warehouse_id: Number(warehouseId) },
    });
  });
}

// 영업팀이 주문을 끝낸다. how 는 'close'(보낸 것이 있을 때) 나 'cancel'(하나도 안 보냈을 때).
export async function endOrder(pool, how, { orderId, reason, req }) {
  const text = checkNote(reason);
  await withTransaction(pool, async (client) => {
    const order = await lockOrder(client, orderId);
    refuseEnded(order);
    const shipped = (await orderLines(client, orderId)).some((l) => l.shipped > 0);   // 출하가 모두 취소됐으면 보낸 것이 없다
    if (how === 'cancel' && shipped) fail(409, '이미 보낸 것이 있어 취소할 수 없습니다. 남은 수량을 보내지 않으려면 나머지 마무리를 해 주세요.');
    if (how === 'close' && !shipped) fail(409, '아직 보낸 것이 없습니다. 주문을 그만두려면 취소해 주세요.');
    await client.query('UPDATE sales_orders SET status = $2, close_reason = $3, closed_at = now() WHERE id = $1',
      [orderId, how === 'cancel' ? 'cancelled' : 'closed', text]);
    await record(client, req, { action: `order.${how}`, resourceType: 'sales_order', resourceId: orderId });
  });
}
