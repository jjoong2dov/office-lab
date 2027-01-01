// 발주와 입고: purchase_requests, purchase_orders, receipts, receipt_cancels 를 읽고 쓰는 일은 이 파일에만 둔다. 재고 줄은 stock.js 가 넣는다.
// 발주는 결재(양식 PO_REQ)의 마지막 승인이 끝나는 그 트랜잭션에서 생긴다. approval-effects.js 가 purchaseEffects 를 부른다.
// 재고는 입고를 확정할 때만 늘어난다. 받은 수량과 남은 수량은 저장하지 않고 언제나 DB 함수 received_qty 로 센다 (취소한 입고와 상한 것은 뺀다).
// 잠그는 순서: 발주 줄(purchase_orders) → 품목 줄. 발주를 만들 때는 거래처 → 품목 → 번호 카운터다 (주문과 같다).
import { isDay } from './approval-delegation.js';
import { formatDocNo } from './approval-number.js';
import { record } from './audit.js';
import { withTransaction } from './db.js';
import { PRICE_MAX, isKey } from './orders.js';
import { isBilled } from './payables.js';
import { RECEIPT_CANCEL_DAYS, canCancelReceipt } from './return-rules.js';
import {
  QTY_MAX, addReceiptCancelEntry, addReceiptEntry, checkDay, checkNote, checkWarehouse, toQty, todayInSeoul,
} from './stock.js';

export const PO_QTY_MAX = 100_000;
export const PO_FORM = 'PO_REQ';
export const PO_STATUS = { open: '진행 중', done: '완료', closed: '나머지 마무리' };

// 업무 오류. status 는 응답 코드, message 는 화면에 보여 줄 말이다. newKey 면 화면을 새 submit_key 로 다시 그린다.
export class PurchaseError extends Error {
  constructor(status, message, { newKey = false } = {}) { super(message); this.status = status; this.newKey = newKey; }
}
const fail = (status, message, options) => { throw new PurchaseError(status, message, options); };
const toId = (v) => (/^\d{1,15}$/.test(String(v)) ? String(v) : null);
const num = (n) => n.toLocaleString('ko-KR');

// ── 읽기 ─────────────────────────────────────
// 단가는 원가라서 여기서 읽지 않는다. 볼 수 있는 사람의 화면만 findPurchase 의 withCost 로 따로 읽는다.
const ORDERS =`SELECT p.id, p.po_no, p.doc_id, p.partner_name, p.item_id, i.code AS item_code, i.tracks_expiry, p.item_name, p.unit, p.qty,
            to_char(p.ordered_on, 'YYYY-MM-DD') AS ordered_on, p.status, p.close_reason, p.closed_at, cu.display_name AS closer,
            u.display_name AS requester, received_qty(p.id)::int AS received
       FROM purchase_orders p JOIN items i ON i.id = p.item_id
       LEFT JOIN users cu ON cu.id = p.closed_by
       LEFT JOIN approval_docs d ON d.id = p.doc_id LEFT JOIN users u ON u.id = d.requester_id`;
const withRemaining = (p) => ({ ...p, remaining: p.qty - p.received });

// 최근 것부터. status 가 없으면 모두.
export async function listPurchases(db, status = null) {
  const { rows } = await db.query(`${ORDERS} WHERE $1::text IS NULL OR p.status = $1 ORDER BY p.ordered_on DESC, p.id DESC`, [status]);
  return rows.map(withRemaining);
}

// 진행 중인 발주를 품목마다 (79편). Map(품목 번호 → [{ id, po_no, ordered_on, remaining, … }]), 오래된 것부터. 단가는 없다.
export async function openPurchasesByItem(db) {
  return Map.groupBy((await listPurchases(db, 'open')).filter((p) => p.remaining > 0).reverse(), (p) => p.item_id);
}

// 결재 중인 발주 요청을 품목마다 (79편). Map(품목 번호 → { count, qty }). 누가 올렸는지와 단가는 읽지 않는다.
export async function pendingRequestsByItem(db) {
  const { rows } = await db.query(
    `SELECT q.item_id, d.field_values->>'qty' AS qty FROM purchase_requests q JOIN approval_docs d ON d.id = q.doc_id WHERE d.status = 'in_progress'`);
  const found = new Map();
  for (const r of rows) {
    const { count, qty } = found.get(r.item_id) ?? { count: 0, qty: 0 };
    found.set(r.item_id, { count: count + 1, qty: qty + toQty(r.qty) });   // 올릴 때 checkAmounts 를 지난 글자다
  }
  return found;
}

// 발주 하나와 입고 기록. 취소한 입고에는 cancel_reason 이 있다. 없으면 null.
// withCost(policy.js 의 canSeeCost) 일 때만 unit_price 가 있다.
export async function findPurchase(db, id, { withCost = false } = {}) {
  if (toId(id) === null) return null;
  const { rows: [purchase] } = await db.query(`${ORDERS} WHERE p.id = $1`, [id]);
  if (!purchase) return null;
  const { rows: receipts } = await db.query(
    `SELECT r.id, to_char(r.received_on, 'YYYY-MM-DD') AS received_on, w.name AS warehouse, r.qty, r.damaged_qty, r.note, to_char(r.expires_on, 'YYYY-MM-DD') AS expires_on, u.display_name AS actor,
            c.reason AS cancel_reason, to_char(c.cancelled_on, 'YYYY-MM-DD') AS cancelled_on, cu.display_name AS canceller
       FROM receipts r JOIN warehouses w ON w.id = r.warehouse_id JOIN users u ON u.id = r.received_by
       LEFT JOIN receipt_cancels c ON c.receipt_id = r.id LEFT JOIN users cu ON cu.id = c.cancelled_by
      WHERE r.purchase_order_id = $1 ORDER BY r.id`, [id]);
  const price = withCost ? (await db.query('SELECT unit_price::float8 AS unit_price FROM purchase_orders WHERE id = $1', [id])).rows[0] : {};
  return { ...withRemaining(purchase), ...price, receipts };
}

// 입고 하나. 없으면 null. 입고는 바뀌지 않으므로 잠그기 전에 읽은 것을 그대로 써도 된다.
export async function findReceipt(db, id) {
  if (toId(id) === null) return null;
  return (await db.query(
    `SELECT id, purchase_order_id, warehouse_id, to_char(received_on, 'YYYY-MM-DD') AS received_on, qty FROM receipts WHERE id = $1`, [id])).rows[0] ?? null;
}

// 발주 요청 버튼에 쓸 양식 번호. 양식이 아직 없으면 undefined.
export async function purchaseFormId(db) {
  return (await db.query('SELECT id FROM approval_forms WHERE code = $1', [PO_FORM])).rows[0]?.id;
}

// ── 발주 만들기 ─────────────────────────────────
// 거래처와 품목을 잠그고(사용 중지·이름 바꾸기·지우기가 기다린다) 새 발주에 쓸 수 있는지 본다. status 는 막을 때의 응답 코드다.
// by 는 무엇으로 찾는가: 올릴 때는 적은 글자(name, code), 그다음부터는 그때 찾아 둔 번호(id)다.
async function lockForPurchase(client, { partner: partnerKey, item: itemKey, by, status }) {
  const [partnerColumn, itemColumn] = by === 'id' ? ['id', 'id'] : ['name', 'code'];
  const { rows: [partner] } = await client.query(`SELECT id, name, kind, stopped_at FROM partners WHERE ${partnerColumn} = $1 FOR SHARE`, [partnerKey]);
  if (!partner) fail(status, '없는 거래처입니다. 거래처 화면에 있는 이름 그대로 적어 주세요.');
  if (partner.kind === 'customer') fail(status, `${partner.name}: 고객이라 발주할 수 없습니다. 공급처인 거래처를 적어 주세요.`);
  if (partner.stopped_at !== null) fail(status, `사용 중지한 거래처입니다: ${partner.name}`);
  const { rows: [item] } = await client.query(`SELECT id, name, unit, stopped_at FROM items WHERE ${itemColumn} = $1 FOR SHARE`, [itemKey]);
  if (!item) fail(status, '없는 품목입니다. 품목 화면에 있는 코드 그대로 적어 주세요.');
  if (item.stopped_at !== null) fail(status, `사용 중지한 품목입니다: ${item.name}`);
  return { partner, item };
}

// 양식의 입력값에서 수량과 단가. 양식의 칸이 바뀌어 값이 없으면 여기서 막힌다.
function checkAmounts(values, status) {
  const qty = toQty(String(values.qty ?? ''));
  if (!(qty >= 1 && qty <= PO_QTY_MAX)) fail(status, `수량은 1부터 ${num(PO_QTY_MAX)} 사이의 정수를 쉼표 없이 적어 주세요.`);
  const unitPrice = values.unit_price;
  if (!Number.isInteger(unitPrice) || unitPrice < 1 || unitPrice > PRICE_MAX) fail(status, `단가는 1원부터 ${num(PRICE_MAX)}원 사이로 적어 주세요.`);
  return { qty, unitPrice };
}

// 다음 발주 번호. 같은 연도의 다른 발주는 이 트랜잭션이 끝날 때까지 카운터 줄에서 기다린다. 되돌려지면 번호도 되돌려진다.
async function nextPoNo(client, onDay) {
  const year = onDay.slice(0, 4);
  const { rows: [{ last_no: seq }] } = await client.query(
    `INSERT INTO purchase_order_counters(year, last_no) VALUES ($1, 1)
     ON CONFLICT (year) DO UPDATE SET last_no = purchase_order_counters.last_no + 1 RETURNING last_no`, [Number(year)]);
  return formatDocNo({ code: 'PO', year, seq });
}

// 발주 하나를 넣고 번호를 돌려준다. 이름과 단위는 지금 것을 적는다. 감사 기록은 부르는 쪽이 같은 client 로 남긴다.
export async function addPurchaseOrder(client, { docId, partnerId, itemId, qty, unitPrice, onDay }) {
  const { partner, item } = await lockForPurchase(client, { partner: partnerId, item: itemId, by: 'id', status: 409 });
  const { rows: [{ id }] } = await client.query(
    `INSERT INTO purchase_orders(po_no, doc_id, partner_id, partner_name, item_id, item_name, unit, qty, unit_price, ordered_on)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
    [await nextPoNo(client, onDay), docId, partner.id, partner.name, item.id, item.name, item.unit, qty, unitPrice, onDay]);
  return id;
}

// 양식 PO_REQ. 반려·회수되면 할 일이 없다 (발주가 아직 없다).
export const purchaseEffects = {
  costKeys: ['unit_price'],

  writeNotices: [
    '품목 코드와 거래처 이름은 품목·거래처 화면에 있는 그대로 적어 주세요. 발주 하나에 품목 하나입니다.',
    `수량은 1부터 ${num(PO_QTY_MAX)} 사이의 정수를 쉼표 없이 적습니다. 마지막 승인이 끝나면 발주가 생기고, 재고는 물건을 받을 때 늘어납니다.`,
  ],

  // 쓰기 화면의 ?item=<품목 번호>&qty=<수량> (79편). 하나라도 틀리면 아무것도 채우지 않는다. qty 가 아예 없으면 품목만 채운다.
  async prefill(db, { query }) {
    const { item: itemId, qty } = query;
    if (typeof itemId !== 'string' || toId(itemId) === null) return null;
    if (qty !== undefined && !(typeof qty === 'string' && /^[1-9]\d{0,9}$/.test(qty) && Number(qty) <= PO_QTY_MAX)) return null;
    const { rows: [item] } = await db.query('SELECT code FROM items WHERE id = $1 AND stopped_at IS NULL', [itemId]);
    return item ? { values: { item_code: item.code, ...(qty === undefined ? {} : { qty }) } } : null;
  },

  async submitted(client, { docId, values }) {
    checkAmounts(values, 400);
    const { partner, item } = await lockForPurchase(client, { partner: values.partner, item: values.item_code, by: 'text', status: 400 });
    await client.query('INSERT INTO purchase_requests(doc_id, item_id, partner_id) VALUES ($1, $2, $3)', [docId, item.id, partner.id]);
  },

  async approved(client, { docId, values, req }) {
    const { rows: [request] } = await client.query('SELECT item_id, partner_id FROM purchase_requests WHERE doc_id = $1', [docId]);
    if (!request) fail(409, '이어진 발주 요청이 없어 승인할 수 없습니다.');
    const id = await addPurchaseOrder(client, {
      docId, partnerId: request.partner_id, itemId: request.item_id, ...checkAmounts(values, 409), onDay: await todayInSeoul(client),
    });
    await record(client, req, { action: 'purchase.create', resourceType: 'purchase_order', resourceId: id, detail: { doc_id: Number(docId) } });
  },

  // 문서에는 적은 글자만 있으므로, 그것이 지금 어떤 품목과 거래처인지와 모두 얼마인지를 보여 준다. 생긴 발주가 있으면 그 번호도.
  async detail(db, { docId, seesCost }) {
    const { rows: [r] } = await db.query(
      `SELECT d.status AS doc_status, d.field_values->>'qty' AS qty${seesCost ? ", (d.field_values->>'unit_price')::float8 AS unit_price" : ''}, i.name AS item, i.unit, i.stopped_at AS item_stopped, t.name AS partner, t.stopped_at AS partner_stopped,
              p.po_no, p.status, p.item_name, p.unit AS po_unit, p.partner_name
         FROM purchase_requests q JOIN approval_docs d ON d.id = q.doc_id
         LEFT JOIN items i ON i.id = q.item_id LEFT JOIN partners t ON t.id = q.partner_id
         LEFT JOIN purchase_orders p ON p.doc_id = d.id WHERE q.doc_id = $1`, [docId]);
    if (!r) return null;
    const qty = Number(r.qty);
    const made = r.po_no !== null;
    const notices = [];
    if (r.doc_status === 'in_progress') {
      if (r.item === null || r.item_stopped) notices.push('사용 중지했거나 지운 품목입니다. 이대로는 마지막 승인을 할 수 없습니다.');
      if (r.partner === null || r.partner_stopped) notices.push('사용 중지했거나 지운 거래처입니다. 이대로는 마지막 승인을 할 수 없습니다.');
    }
    return {
      title: '발주',
      rows: [
        ['품목', (made ? r.item_name : r.item) ?? '-'], ['거래처', (made ? r.partner_name : r.partner) ?? '-'],
        ['수량', `${num(qty)}${(made ? r.po_unit : r.unit) ?? ''}`], ['금액', seesCost ? `${num(qty * r.unit_price)}원 (세금은 넣지 않은 금액)` : '볼 권한이 없습니다'],
        ...(made ? [['발주 번호', r.po_no], ['발주 상태', PO_STATUS[r.status]]] : []),
      ],
      notices,
    };
  },
};

// ── 발주를 잠그고 하는 일 ─────────────────────────
// 줄을 잠근 다음에 받은 수량을 센다. 한 문장으로 하면 기다리는 사이에 끝난 입고가 빠진다.
async function lockPurchase(client, id) {
  await client.query('SELECT 1 FROM purchase_orders WHERE id = $1 FOR UPDATE', [id]);
  return withRemaining((await client.query(`${ORDERS} WHERE p.id = $1`, [id])).rows[0]);
}
const refuseEnded = (purchase) => {
  if (purchase.status !== 'open') fail(409, `이미 끝난 발주입니다 (${PO_STATUS[purchase.status]}).`);
};

const readQty = (label, text) => {
  const qty = text.trim() === '' ? 0 : toQty(text);
  if (!(qty <= QTY_MAX)) fail(400, `${label}은 0부터 ${num(QTY_MAX)} 사이의 정수로 적거나 비워 주세요.`);
  return qty;
};

// 이 키로 이미 확정한 입고인가. 내용이 다르면 409.
async function alreadyReceived(client, { submitKey, purchaseId, warehouseId, onDay, qty, damaged, note, expiresOn }) {
  const { rows: [found] } = await client.query(
    `SELECT purchase_order_id, warehouse_id, to_char(received_on, 'YYYY-MM-DD') AS on_day, qty, damaged_qty, note, to_char(expires_on, 'YYYY-MM-DD') AS expires_on FROM receipts WHERE submit_key = $1`, [submitKey]);
  if (!found) return false;
  const same = found.purchase_order_id === purchaseId && found.warehouse_id === warehouseId && found.on_day === onDay
    && found.qty === qty && found.damaged_qty === damaged && found.note === note && found.expires_on === expiresOn;
  return same || fail(409, '이 화면에서 이미 저장한 입고와 내용이 다릅니다. 저장한 것은 그대로 있습니다. 입고 기록을 확인하고, 더 받은 것이면 한 번 더 눌러 주세요.', { newKey: true });
}

// 입고 한 건과 그 재고 줄을 넣고 번호를 돌려준다. 다 받았으면 발주를 완료로 바꾼다. 발주를 잠그고 볼 것은 부르는 쪽이 이미 봤다. 연습 자료도 이것을 쓴다.
// purchase 는 { id, item_id, remaining } 이 있으면 된다.
export async function addReceipt(client, { purchase, warehouseId, onDay, qty, damaged = 0, note, actorId, submitKey, expiresOn = null }) {
  const { rows: [{ id }] } = await client.query(
    `INSERT INTO receipts(purchase_order_id, warehouse_id, received_on, qty, damaged_qty, note, received_by, submit_key, expires_on)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`, [purchase.id, warehouseId, onDay, qty, damaged, note, actorId, submitKey, expiresOn]);
  if (qty > 0) await addReceiptEntry(client, { receiptId: id, itemId: purchase.item_id, warehouseId, qty, onDay, actorId });
  if (qty === purchase.remaining) await client.query(`UPDATE purchase_orders SET status = 'done', closed_at = now() WHERE id = $1`, [purchase.id]);
  return id;
}

// 입고를 확정한다. 다 받았으면 발주를 완료로 바꾼다. 같은 화면에서 두 번 눌러 온 것은 조용히 넘긴다.
// 상한 수량은 받은 수량에도 재고에도 넣지 않고, 남은 수량과 견주지도 않는다.
export async function confirmReceipt(pool, { purchaseId, values, req }) {
  const { warehouse: warehouseId, on: onDay, submit_key: submitKey } = values;
  const actorId = req.user.id;
  const qty = readQty('받은 수량', values.qty);
  const damaged = readQty('상해서 돌려보낸 수량', values.damaged);
  if (qty === 0 && damaged === 0) fail(400, '받은 수량이나 상해서 돌려보낸 수량을 적어 주세요.');
  if (damaged > 0 && values.note.trim() === '') fail(400, '상해서 돌려보낸 것이 있으면 메모에 어떻게 상했는지 적어 주세요.');
  const note = values.note.trim() === '' ? '' : checkNote(values.note);
  const expiresOn = values.expires_on.trim() || null;   // 이미 지난 날짜도 받는다 (81편)
  if (expiresOn !== null && !isDay(expiresOn)) fail(400, '만료일은 실제로 있는 날로 적어 주세요.');
  await withTransaction(pool, async (client) => {
    const purchase = await lockPurchase(client, purchaseId);
    await checkWarehouse(client, warehouseId);
    await checkDay(client, onDay);
    if (onDay < purchase.ordered_on) fail(400, `발주 날짜(${purchase.ordered_on})보다 이른 날에는 받을 수 없습니다.`);
    // 두 번 눌러 온 것은 발주가 그사이 완료됐어도 오류가 아니다. 그래서 끝난 발주인지보다 먼저 본다.
    if (isKey(submitKey) && await alreadyReceived(client, { submitKey, purchaseId: purchase.id, warehouseId, onDay, qty, damaged, note, expiresOn })) return;
    refuseEnded(purchase);   // 끝난 발주의 화면에는 폼도 키도 없으므로 키가 없다는 것보다 먼저 알린다
    if (!isKey(submitKey)) fail(400, '화면의 확인 값이 없습니다. 내용을 확인하고 다시 눌러 주세요.', { newKey: true });
    // 품목을 잠그고 본다. 화면을 연 뒤에 켜거나 껐을 수 있다. 받은 것이 없으면(모두 상함) 묶음도 없으므로 만료일이 없어도 된다.
    const { rows: [{ tracks_expiry: tracks }] } = await client.query('SELECT tracks_expiry FROM items WHERE id = $1 FOR UPDATE', [purchase.item_id]);
    if (tracks && qty > 0 && expiresOn === null) fail(400, '만료일을 챙기는 품목입니다. 상자에 적힌 만료일을 적어 주세요.');
    if (!tracks && expiresOn !== null) fail(409, '만료일을 챙기지 않는 품목이라 만료일을 적을 수 없습니다. 내용을 확인하고 다시 눌러 주세요.');
    if (qty > purchase.remaining) {
      fail(409, `남은 수량은 ${num(purchase.remaining)}${purchase.unit}입니다. ${num(qty - purchase.remaining)}${purchase.unit} 많습니다. 남은 수량까지만 적고 더 온 것은 돌려보내 주세요.`);
    }
    const id = await addReceipt(client, { purchase, warehouseId, onDay, qty, damaged, note, actorId, submitKey, expiresOn });
    await record(client, req, {
      action: 'receipt.confirm', resourceType: 'receipt', resourceId: id, detail: { purchase_order_id: Number(purchase.id), warehouse_id: Number(warehouseId) },
    });
  });
}

// 입고 전체를 취소한다. receipt 는 findReceipt 의 결과다. 완료였던 발주는 남은 수량이 생기면 진행 중으로 돌아가고, 마무리한 발주는 다시 열지 않는다.
export async function cancelReceipt(pool, { receipt, reason, req }) {
  const text = checkNote(reason);
  const actorId = req.user.id;
  await withTransaction(pool, async (client) => {
    const purchase = await lockPurchase(client, receipt.purchase_order_id);
    if ((await client.query('SELECT 1 FROM receipt_cancels WHERE receipt_id = $1', [receipt.id])).rowCount > 0) fail(409, '이미 취소한 입고입니다.');
    if (await isBilled(client, receipt.id)) fail(409, '명세서에 들어 있습니다. 명세서에 넣은 입고는 취소할 수 없습니다.');
    const today = await todayInSeoul(client);
    if (!canCancelReceipt({ receivedOn: receipt.received_on, today })) {
      fail(409, `입고 취소는 받은 날부터 ${RECEIPT_CANCEL_DAYS}일 안에만 됩니다 (받은 날 ${receipt.received_on}).`);
    }
    await client.query('INSERT INTO receipt_cancels(receipt_id, reason, cancelled_by, cancelled_on) VALUES ($1, $2, $3, $4)', [receipt.id, text, actorId, today]);
    if (receipt.qty > 0) {
      await addReceiptCancelEntry(client, {
        receiptId: receipt.id, itemId: purchase.item_id, warehouseId: receipt.warehouse_id, qty: receipt.qty, receivedOn: receipt.received_on, today, actorId,
      });
      if (purchase.status === 'done') await client.query(`UPDATE purchase_orders SET status = 'open', closed_at = NULL WHERE id = $1`, [purchase.id]);
    }
    await record(client, req, { action: 'receipt.cancel', resourceType: 'receipt', resourceId: receipt.id, detail: { purchase_order_id: Number(purchase.id) } });
  });
}

// 나머지를 마무리한다. 하나도 안 온 발주도 된다. 다시 열 수 없다.
export async function closePurchase(pool, { purchaseId, reason, req }) {
  const text = checkNote(reason);
  await withTransaction(pool, async (client) => {
    refuseEnded(await lockPurchase(client, purchaseId));
    await client.query(`UPDATE purchase_orders SET status = 'closed', close_reason = $2, closed_by = $3, closed_at = now() WHERE id = $1`,
      [purchaseId, text, req.user.id]);
    await record(client, req, { action: 'purchase.close', resourceType: 'purchase_order', resourceId: purchaseId });
  });
}
