// 출하 취소·반품·검수: shipment_cancels, returns, return_lines, return_checks 를 읽고 쓰는 일.
// 재고 줄은 stock.js, 판매의 반대 기록은 sales.js, 주문의 상태는 orders.js 를 불러 바꾼다.
// 출하 취소는 물건이 나가지 않았을 때, 반품은 나갔다가 돌아왔을 때다. 돌아온 물건은 살펴보기 전에는 재고가 아니다.
// 잠그는 순서: 주문 줄 → 출하 줄 → 품목 줄(번호순). 검수는 반품 줄 → 품목 줄이고, 주문과 출하는 잠그지 않는다.
import { record } from './audit.js';
import { withTransaction } from './db.js';
import { isKey, lockShipment, reopenIfDone } from './orders.js';
import { CANCEL_DAYS, RETURN_DAYS, canCancelShipment, canReturn, lastReturnDay } from './return-rules.js';
import { reverseSale } from './sales.js';
import { addReturnEntry, addShipmentCancelEntries, checkDay, checkNote, toQty, todayInSeoul } from './stock.js';

// 업무 오류. status 는 응답 코드, message 는 화면에 보여 줄 말이다. newKey 면 화면을 새 submit_key 로 다시 그린다.
export class ReturnError extends Error {
  constructor(status, message, { newKey = false } = {}) { super(message); this.status = status; this.newKey = newKey; }
}
const fail = (status, message, options) => { throw new ReturnError(status, message, options); };
const toId = (v) => (/^\d{1,15}$/.test(String(v)) ? String(v) : null);
const num = (n) => n.toLocaleString('ko-KR');

// ── 읽기 ─────────────────────────────────────
// 출하 하나. 취소됐으면 cancel_reason 이 있다. 줄마다 보낸 수량(qty), 이미 반품한 수량(returned), 받을 수 있는 수량(left). 없으면 null.
export async function findShipment(db, id) {
  if (toId(id) === null) return null;
  const { rows: [shipment] } = await db.query(
    `SELECT s.id, s.order_id, o.order_no, o.partner_name, to_char(s.shipped_on, 'YYYY-MM-DD') AS shipped_on, s.warehouse_id, w.name AS warehouse,
            c.reason AS cancel_reason
       FROM shipments s JOIN sales_orders o ON o.id = s.order_id JOIN warehouses w ON w.id = s.warehouse_id
       LEFT JOIN shipment_cancels c ON c.shipment_id = s.id WHERE s.id = $1`, [id]);
  if (!shipment) return null;
  const { rows: lines } = await db.query(
    `SELECT l.id AS order_line_id, l.line_no, l.item_id, l.item_name, l.unit, sl.qty,
            coalesce((SELECT sum(b.qty) FROM return_lines b JOIN returns r ON r.id = b.return_id
                       WHERE r.shipment_id = sl.shipment_id AND b.order_line_id = l.id), 0)::int AS returned
       FROM shipment_lines sl JOIN sales_order_lines l ON l.id = sl.order_line_id
      WHERE sl.shipment_id = $1 ORDER BY l.line_no`, [id]);
  return { ...shipment, lines: lines.map((l) => ({ ...l, left: l.qty - l.returned })) };
}

// 주문 화면에 쓸 것. 출하 번호 → { cancel: { reason, on, actor } 또는 null, returned: [{ name, unit, qty }], left: 아직 반품받지 않은 수량 }
export async function returnsOfOrder(db, orderId) {
  const { rows } = await db.query(
    `SELECT s.id, c.reason, to_char(c.cancelled_on, 'YYYY-MM-DD') AS on, u.display_name AS actor,
            (SELECT sum(qty) FROM shipment_lines WHERE shipment_id = s.id) AS sent,
            (SELECT json_agg(json_build_object('name', b.item_name, 'unit', b.unit, 'qty', b.qty) ORDER BY b.line_no)
               FROM (SELECT l.line_no, l.item_name, l.unit, sum(rl.qty) AS qty
                       FROM returns r JOIN return_lines rl ON rl.return_id = r.id JOIN sales_order_lines l ON l.id = rl.order_line_id
                      WHERE r.shipment_id = s.id GROUP BY l.id) b) AS returned
       FROM shipments s LEFT JOIN shipment_cancels c ON c.shipment_id = s.id LEFT JOIN users u ON u.id = c.cancelled_by
      WHERE s.order_id = $1`, [orderId]);
  return new Map(rows.map((s) => {
    const returned = s.returned ?? [];
    return [s.id, {
      cancel: s.reason === null ? null : { reason: s.reason, on: s.on, actor: s.actor },
      returned, left: Number(s.sent) - returned.reduce((sum, l) => sum + l.qty, 0),
    }];
  }));
}

const LINES = `SELECT l.id, l.qty, l.order_line_id, o.item_id, o.item_name, o.unit, r.id AS return_id, r.shipment_id, s.order_id, s.warehouse_id, w.name AS warehouse,
            so.order_no, so.partner_name, to_char(r.returned_on, 'YYYY-MM-DD') AS returned_on, r.reason, u.display_name AS receiver,
            c.restock_qty, c.discard_qty, c.note, to_char(c.checked_on, 'YYYY-MM-DD') AS checked_on, cu.display_name AS checker
       FROM return_lines l JOIN returns r ON r.id = l.return_id JOIN sales_order_lines o ON o.id = l.order_line_id
       JOIN shipments s ON s.id = r.shipment_id JOIN sales_orders so ON so.id = s.order_id JOIN warehouses w ON w.id = s.warehouse_id
       JOIN users u ON u.id = r.received_by
       LEFT JOIN return_checks c ON c.return_line_id = l.id LEFT JOIN users cu ON cu.id = c.checked_by`;

// 살펴볼 것(오래된 것부터)과 끝난 것(최근 것부터)
export async function listReturnLines(db) {
  const { rows } = await db.query(`${LINES} ORDER BY l.id`);
  return {
    waiting: rows.filter((l) => l.checked_on === null),
    done: rows.filter((l) => l.checked_on !== null).sort((a, b) => (a.checked_on < b.checked_on ? 1 : a.checked_on > b.checked_on ? -1 : b.id - a.id)),
  };
}

export async function findReturnLine(db, id) {
  if (toId(id) === null) return null;
  return (await db.query(`${LINES} WHERE l.id = $1`, [id])).rows[0] ?? null;
}

// 품목 번호 → 검수 대기 수량. 재고 화면이 수량과 따로 보여 준다.
export async function waitingByItem(db) {
  const { rows } = await db.query(
    `SELECT o.item_id, sum(l.qty)::int AS qty FROM return_lines l JOIN sales_order_lines o ON o.id = l.order_line_id
      WHERE NOT EXISTS (SELECT 1 FROM return_checks c WHERE c.return_line_id = l.id) GROUP BY o.item_id`);
  return new Map(rows.map((r) => [r.item_id, r.qty]));
}

// ── 출하 취소 ──────────────────────────────────
export async function cancelShipment(pool, { shipmentId, reason, req }) {
  const text = checkNote(reason);
  const actorId = req.user.id;
  await withTransaction(pool, async (client) => {
    const order = await lockShipment(client, shipmentId);
    const shipment = await findShipment(client, shipmentId);
    if (shipment.cancel_reason !== null) fail(409, '이미 취소한 출하입니다.');
    if (shipment.lines.some((l) => l.returned > 0)) fail(409, '반품이 있는 출하는 취소할 수 없습니다.');
    const today = await todayInSeoul(client);
    if (!canCancelShipment({ shippedOn: shipment.shipped_on, today })) {
      fail(409, `출하 취소는 보낸 날부터 ${CANCEL_DAYS}일 안에만 됩니다 (보낸 날 ${shipment.shipped_on}).`);
    }
    await client.query('INSERT INTO shipment_cancels(shipment_id, reason, cancelled_by, cancelled_on) VALUES ($1, $2, $3, $4)',
      [shipment.id, text, actorId, today]);
    await addShipmentCancelEntries(client, {
      shipmentId: shipment.id, warehouseId: shipment.warehouse_id, shippedOn: shipment.shipped_on, today, actorId,
      lines: shipment.lines.map((l) => ({ itemId: l.item_id, qty: l.qty })),
    });
    await reverseSale(client, { shipmentId: shipment.id, onDay: today, actorId });
    await reopenIfDone(client, order);
    await record(client, req, { action: 'shipment.cancel', resourceType: 'shipment', resourceId: shipment.id, detail: { order_id: Number(order.id) } });
  });
}

// ── 반품 받기 ──────────────────────────────────
// 이 키로 이미 받은 반품인가. 내용이 다르면 409.
async function alreadyReceived(client, { submitKey, shipmentId, onDay, reason, wanted }) {
  const { rows: [found] } = await client.query(
    `SELECT id, shipment_id, reason, to_char(returned_on, 'YYYY-MM-DD') AS on_day FROM returns WHERE submit_key = $1`, [submitKey]);
  if (!found) return false;
  const { rows: saved } = await client.query('SELECT order_line_id, qty FROM return_lines WHERE return_id = $1', [found.id]);
  const same = found.shipment_id === shipmentId && found.on_day === onDay && found.reason === reason
    && saved.length === wanted.length && wanted.every((w) => saved.some((s) => s.order_line_id === w.line.order_line_id && s.qty === w.qty));
  return same || fail(409, '이 화면에서 이미 받은 반품과 내용이 다릅니다. 받은 것은 그대로 있습니다. 이미 반품한 수량을 확인하고, 더 받으려는 것이면 한 번 더 눌러 주세요.', { newKey: true });
}

// 화면에서 온 반품. qtys: { 줄 번호: 적은 글자 }. 같은 화면에서 두 번 눌러 온 것은 조용히 넘긴다.
export async function receiveReturn(pool, { shipmentId, values, qtys, req }) {
  const { on: onDay, submit_key: submitKey } = values;
  const actorId = req.user.id;
  const reason = checkNote(values.reason);
  await withTransaction(pool, async (client) => {
    await lockShipment(client, shipmentId);
    const shipment = await findShipment(client, shipmentId);
    const wanted = [];
    for (const line of shipment.lines) {
      const text = (qtys[line.line_no] ?? '').trim();
      const qty = text === '' ? 0 : toQty(text);
      if (Number.isNaN(qty)) fail(400, `${line.item_name}: 반품 수량은 0 이상의 정수로 적거나 비워 주세요.`);
      if (qty > 0) wanted.push({ line, qty });
    }
    if (wanted.length === 0) fail(400, '반품 수량을 한 품목 이상 적어 주세요.');
    await checkDay(client, onDay);
    if (onDay < shipment.shipped_on) fail(400, `보낸 날(${shipment.shipped_on})보다 이른 날에는 반품받을 수 없습니다.`);
    if (isKey(submitKey) && await alreadyReceived(client, { submitKey, shipmentId: shipment.id, onDay, reason, wanted })) return;
    if (shipment.cancel_reason !== null) fail(409, '취소된 출하입니다. 나간 적이 없으므로 반품도 없습니다.');
    if (!canReturn({ shippedOn: shipment.shipped_on, today: onDay })) {
      fail(409, `반품은 보낸 날부터 ${RETURN_DAYS}일째인 ${lastReturnDay(shipment.shipped_on)} 까지 돌아온 것만 받습니다.`);
    }
    const over = wanted.filter(({ line, qty }) => qty > line.left);
    if (over.length > 0) fail(409, over.map(({ line }) => `${line.item_name}: 받을 수 있는 수량은 ${num(line.left)}${line.unit}입니다.`).join(' '));
    if (!isKey(submitKey)) fail(400, '화면의 확인 값이 없습니다. 내용을 확인하고 다시 눌러 주세요.', { newKey: true });
    const { rows: [{ id }] } = await client.query(
      'INSERT INTO returns(shipment_id, returned_on, reason, received_by, submit_key) VALUES ($1, $2, $3, $4, $5) RETURNING id',
      [shipment.id, onDay, reason, actorId, submitKey]);
    for (const { line, qty } of wanted) {
      await client.query('INSERT INTO return_lines(return_id, order_line_id, qty) VALUES ($1, $2, $3)', [id, line.order_line_id, qty]);
    }
    await reverseSale(client, { shipmentId: shipment.id, returnId: id, onDay: await todayInSeoul(client), actorId });
    await record(client, req, { action: 'return.receive', resourceType: 'return', resourceId: id, detail: { shipment_id: Number(shipment.id), lines: wanted.length } });
  });
}

// ── 검수 ─────────────────────────────────────
// 반품 한 줄을 재고로와 폐기로 나눈다. 빈칸은 0 으로 본다 (합이 맞아야 하므로 빠뜨린 것은 걸린다).
export async function checkReturnLine(pool, { lineId, values, req }) {
  const [restock, discard] = [values.restock, values.discard].map((v) => (v.trim() === '' ? 0 : toQty(v)));
  if (Number.isNaN(restock) || Number.isNaN(discard)) fail(400, '수량은 0 이상의 정수로 적어 주세요.');
  if (discard > 0 && values.note.trim() === '') fail(400, '폐기하는 것이 있으면 메모에 까닭을 적어 주세요.');
  const note = values.note.trim() === '' ? '' : checkNote(values.note);
  await withTransaction(pool, async (client) => {
    await client.query('SELECT 1 FROM return_lines WHERE id = $1 FOR UPDATE', [lineId]);
    const line = await findReturnLine(client, lineId);
    if (restock + discard !== line.qty) fail(400, `재고로와 폐기를 더하면 반품 수량(${num(line.qty)}${line.unit})과 같아야 합니다.`);
    if (line.checked_on !== null) fail(409, '이미 살펴본 반품입니다. 한 번 정한 것은 바꿀 수 없습니다.');
    const today = await todayInSeoul(client);
    await client.query(
      'INSERT INTO return_checks(return_line_id, restock_qty, discard_qty, checked_by, checked_on, note) VALUES ($1, $2, $3, $4, $5, $6)',
      [line.id, restock, discard, req.user.id, today, note]);
    if (restock > 0) {
      await addReturnEntry(client, {
        returnLineId: line.id, itemId: line.item_id, warehouseId: line.warehouse_id, qty: restock, onDay: today, actorId: req.user.id,
      });
    }
    await record(client, req, { action: 'return.check', resourceType: 'return_line', resourceId: line.id, detail: { return_id: Number(line.return_id), restock, discard } });
  });
}
