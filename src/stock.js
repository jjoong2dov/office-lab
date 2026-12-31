// 재고 기록(stock_entries)을 읽고 쓰는 일은 모두 이 파일에 둔다. 다른 파일은 이 표에 직접 넣지 않는다.
// 지금 수량은 저장하지 않는다. 언제나 stock_entries 의 합이다. 잘못 적은 줄은 고치지 않고 반대 줄을 더한다.
// 원가를 세는 묶음은 이 표에 줄이 들어갈 때 DB 트리거가 만들고 덜어 낸다 (39편). 읽는 것은 lots.js 다.
import { isDay } from './approval-delegation.js';
import { record } from './audit.js';
import { withTransaction } from './db.js';
import { runningBalance } from './stock-balance.js';

export const QTY_MAX = 9_999_999;   // 한 번에 넣을 수 있는 수량
export const NOTE_MAX = 200;
export const MOVE_KINDS = { in: '들어옴', out: '나감' };   // 손으로 적을 수 있는 종류
// 출하는 orders.js 의 출하 확정에서만, 출하 취소와 반품은 returns.js 에서만, 입고와 입고 취소는 purchase.js 에서만, 재고 조사는 counts.js 의 승인에서만, 정정은 closing.js 에서만 생긴다.
// 세트를 만들고 풀 때(80편)는 bundles.js 가 in 과 out 으로 적는다. 그 줄의 번호는 bundle_build_entries 에 있다.
export const ENTRY_KINDS = {
  opening: '처음 재고', ...MOVE_KINDS, ship: '출하', ship_cancel: '출하 취소', return: '반품 (재고로)', receive: '입고', receive_cancel: '입고 취소', count: '재고 조사',
  correction: '정정',
};
const DEFAULT_REVERSE_NOTE = '되돌리기';   // 되돌리는 이유를 적지 않았을 때

// 업무 오류. status 는 응답 코드, message 는 화면에 보여 줄 말이다.
export class StockError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const fail = (status, message) => { throw new StockError(status, message); };

const toId = (v) => (/^\d{1,15}$/.test(String(v)) ? String(v) : null);
const num = (n) => n.toLocaleString('ko-KR');
const asLine = (e) => ({ id: Number(e.id), on: e.on_day, qty: e.qty });   // runningBalance 에 넣을 모양

export async function todayInSeoul(db) {
  return (await db.query(`SELECT to_char(clock_timestamp() AT TIME ZONE 'Asia/Seoul', 'YYYY-MM-DD') AS d`)).rows[0].d;
}

// ── 읽기 ─────────────────────────────────────
// 품목을 지울 수 있는지, 코드·단위를 바꿀 수 있는지는 이 함수로만 묻는다.
// 판매가나 원가, 거래처에 약속한 값(77편)이 있는 것도 거래로 본다. 단위 하나의 값이라 단위가 바뀌면 뜻이 달라진다. 세트의 구성(80편)도 마찬가지다.
export async function itemHasHistory(db, itemId) {
  return (await db.query(
    `SELECT EXISTS (SELECT 1 FROM stock_entries WHERE item_id = $1)
         OR EXISTS (SELECT 1 FROM sales_order_lines WHERE item_id = $1)
         OR EXISTS (SELECT 1 FROM purchase_orders WHERE item_id = $1)
         OR EXISTS (SELECT 1 FROM stock_count_lines WHERE item_id = $1)
         OR EXISTS (SELECT 1 FROM item_costs WHERE item_id = $1)
         OR EXISTS (SELECT 1 FROM item_prices WHERE item_id = $1)
         OR EXISTS (SELECT 1 FROM quote_lines WHERE item_id = $1)
         OR EXISTS (SELECT 1 FROM partner_prices WHERE item_id = $1)
         OR EXISTS (SELECT 1 FROM bundle_parts WHERE bundle_item_id = $1 OR part_item_id = $1) AS yes`, [itemId])).rows[0].yes;
}

// 품목마다 { 창고 번호: 수량 }. 기록이 없는 품목과 창고는 없다.
export async function stockByItem(db) {
  const { rows } = await db.query('SELECT item_id, warehouse_id, sum(qty) AS qty FROM stock_entries GROUP BY item_id, warehouse_id');
  const stock = new Map();
  for (const r of rows) stock.set(r.item_id, { ...stock.get(r.item_id), [r.warehouse_id]: Number(r.qty) });
  return stock;
}

// 모든 창고를 합한 수량과, 그것이 부족 기준 이하인가. item 은 items.js 의 listItems 가 준 한 줄이다.
export const totalOf = (item) => Object.values(item.stock).reduce((sum, n) => sum + n, 0);
export const isLow = (item) => item.low_at !== null && totalOf(item) <= item.low_at;

// 품목의 재고 기록. 최근 것부터. warehouseId 가 없으면 모든 창고.
export async function itemEntries(db, itemId, warehouseId = null) {
  const { rows } = await db.query(
    `SELECT e.id, to_char(e.on_day, 'YYYY-MM-DD') AS on_day, e.warehouse_id, w.name AS warehouse, e.kind, e.qty, e.item_name, e.note,
            to_char(e.created_at AT TIME ZONE 'Asia/Seoul', 'YYYY-MM-DD') AS written_on, u.display_name AS actor,
            e.reverses_id, back.id AS reversed_by, o.id AS order_id, o.order_no,
            p.id AS purchase_id, p.po_no, e.count_id, e.correction_id, to_char(c.original_on, 'YYYY-MM-DD') AS original_on,
            b.bundle_item_id AS bundle_id
       FROM stock_entries e
       JOIN warehouses w ON w.id = e.warehouse_id
       LEFT JOIN users u ON u.id = e.actor_id
       LEFT JOIN stock_entries back ON back.reverses_id = e.id
       LEFT JOIN return_lines rl ON rl.id = e.return_line_id
       LEFT JOIN returns r ON r.id = rl.return_id
       LEFT JOIN shipments s ON s.id = coalesce(e.shipment_id, r.shipment_id)
       LEFT JOIN sales_orders o ON o.id = s.order_id
       LEFT JOIN receipts rc ON rc.id = e.receipt_id
       LEFT JOIN purchase_orders p ON p.id = rc.purchase_order_id
       LEFT JOIN corrections c ON c.id = e.correction_id
       LEFT JOIN bundle_build_entries be ON be.entry_id = e.id
       LEFT JOIN bundle_builds b ON b.id = be.build_id
      WHERE e.item_id = $1 AND ($2::bigint IS NULL OR e.warehouse_id = $2)
      ORDER BY e.on_day DESC, e.id DESC`, [itemId, warehouseId]);
  return rows;
}

// 한 품목·창고의 기록에 그 줄까지의 남은 수량(balance)을 붙인다. 최근 것부터.
export async function stockHistory(db, itemId, warehouseId) {
  const entries = await itemEntries(db, itemId, warehouseId);
  const balances = new Map(runningBalance(entries.map(asLine)).map((l) => [l.id, l.balance]));
  return entries.map((e) => ({ ...e, balance: balances.get(Number(e.id)) }));
}

export async function findEntry(db, id) {
  if (toId(id) === null) return null;
  return (await db.query(
    `SELECT id, item_id, warehouse_id, kind, qty, to_char(on_day, 'YYYY-MM-DD') AS on_day, reverses_id
       FROM stock_entries WHERE id = $1`, [id])).rows[0] ?? null;
}

// 들어옴·나감을 적을 때 고르는 품목. 사용 중지한 품목은 남은 것을 뺄 수 있게 재고가 있을 때만 나온다.
export async function movableItems(db) {
  return (await db.query(
    `SELECT i.id, i.code, i.name, i.unit, i.stopped_at FROM items i
      WHERE i.stopped_at IS NULL
         OR EXISTS (SELECT 1 FROM stock_entries WHERE item_id = i.id GROUP BY warehouse_id HAVING sum(qty) > 0)
      ORDER BY i.stopped_at IS NOT NULL, i.code`)).rows;
}

// 이 창고에 재고 기록이 한 번이라도 있는 품목의 번호. 지금 0 이거나 사용 중지한 것도 들어 있다.
export async function itemsWithEntries(db, warehouseId) {
  return (await db.query('SELECT DISTINCT item_id FROM stock_entries WHERE warehouse_id = $1', [warehouseId])).rows.map((r) => r.item_id);
}

// ── 쓰기: 안쪽 ─────────────────────────────────
// 이 품목의 재고를 바꾸는 일이 차례로 일어나게 품목 줄을 잠근다. 사용 중지·이름 바꾸기·지우기도 기다린다.
async function lockItem(client, itemId) {
  if (toId(itemId) === null) fail(400, '품목을 골라 주세요.');
  const { rows: [item] } = await client.query('SELECT id, name, unit, stopped_at FROM items WHERE id = $1 FOR UPDATE', [itemId]);
  return item ?? fail(400, '품목을 골라 주세요.');
}

// 여러 품목은 번호순으로 잠근다. 모두 이 순서라 서로 멈춰 서지 않는다.
export async function lockItems(client, itemIds) {
  return (await client.query('SELECT id, code, name, unit, low_at, stopped_at, tracks_expiry FROM items WHERE id = ANY($1::bigint[]) ORDER BY id FOR UPDATE', [itemIds])).rows;
}

// 그 창고의 지금 수량. Map(품목 번호 → 수량), 기록이 없으면 0. 쓰기 전에 볼 때는 lockItems 로 잠근 다음에 부른다.
export async function stockIn(db, itemIds, warehouseId) {
  const { rows } = await db.query(
    'SELECT item_id, sum(qty) AS qty FROM stock_entries WHERE warehouse_id = $1 AND item_id = ANY($2::bigint[]) GROUP BY item_id', [warehouseId, itemIds]);
  return new Map([...itemIds.map((id) => [id, 0]), ...rows.map((r) => [r.item_id, Number(r.qty)])]);
}

export async function checkWarehouse(client, id) {
  if (toId(id) === null || (await client.query('SELECT 1 FROM warehouses WHERE id = $1', [id])).rowCount === 0) fail(400, '창고를 골라 주세요.');
}

export async function checkDay(client, onDay) {
  if (!isDay(onDay)) fail(400, '날짜는 실제로 있는 날로 적어 주세요.');
  if (onDay > await todayInSeoul(client)) fail(400, '앞으로 올 날은 적을 수 없습니다.');
}

export function checkNote(note) {
  const text = note.trim();
  if (text === '' || [...text].length > NOTE_MAX) fail(400, `이유는 1자에서 ${NOTE_MAX}자 사이로 적어 주세요.`);
  if (/\p{Cc}/u.test(text)) fail(400, '이유에 쓸 수 없는 글자가 있습니다. 한 줄로 적어 주세요.');
  return text;
}

// 줄 하나를 더했을 때 0 아래가 되는 날이 있는지 센다. 품목 줄을 잠근 다음에 불러야 한다.
// 새 줄은 그날의 마지막 줄이 되므로, 달라지는 것은 그 줄과 그 뒤의 줄뿐이다.
// 없으면 null, 있으면 지금 수량(now), 가장 모자라는 날(on), 그날 있던 수량(had), 모자라는 수량(lack).
async function findShortage(client, { item, warehouseId, qty, onDay }) {
  const { rows } = await client.query(
    `SELECT id, to_char(on_day, 'YYYY-MM-DD') AS on_day, qty FROM stock_entries WHERE item_id = $1 AND warehouse_id = $2`,
    [item.id, warehouseId]);
  const lines = rows.map(asLine);
  const after = runningBalance([...lines, { id: Infinity, on: onDay, qty }]);
  const lowest = after.reduce((low, l) => (l.balance < low.balance ? l : low));
  if (lowest.balance >= 0) return null;
  return { now: lines.reduce((sum, l) => sum + l.qty, 0), on: lowest.on, had: lowest.balance - qty, lack: -lowest.balance };
}

async function refuseNegative(client, line) {
  const short = await findShortage(client, line);
  if (!short) return;
  const { item, qty, onDay } = line;
  const { now } = short;
  const amount = (n) => `${num(n)}${item.unit}`;
  if (now + qty < 0) fail(409, `지금 ${amount(now)} 있습니다. 있는 것보다 많이 뺄 수 없습니다.`);
  fail(409, `지금은 ${amount(now)} 있지만 ${short.on} 에는 ${amount(short.had)}뿐이었습니다. ${onDay} 날짜로 ${amount(-qty)} 빼면 그날 0 아래가 됩니다.`);
}

// 만료일 때문에 출하가 모자라면 알릴 말, 아니면 null (81편). 품목 줄을 잠근 다음에 부른다. 덜어 내는 트리거와 같은 DB 함수(lots_shippable)로 본다.
// 만료일 때문에 빠지는 것이 없으면 재고 자체가 모자란 것이므로 findShortage 에 맡긴다.
async function expiryShortage(client, { item, warehouseId, qty, onDay }) {
  if (!item.tracks_expiry) return null;
  const { rows: [sums] } = await client.query(
    `SELECT coalesce(sum(l.left_qty) FILTER (WHERE s.lot_id IS NOT NULL), 0) AS can,
            coalesce(sum(l.left_qty) FILTER (WHERE s.lot_id IS NULL AND x.lot_id IS NULL), 0) AS unknown,
            coalesce(sum(l.left_qty) FILTER (WHERE s.lot_id IS NULL AND x.lot_id IS NOT NULL), 0) AS over
       FROM lots_left($1, $2) l LEFT JOIN lots_shippable($1, $2, $3::date) s ON s.lot_id = l.lot_id LEFT JOIN lot_expiry x ON x.lot_id = l.first_id`,
    [item.id, warehouseId, onDay]);
  const [can, unknown, over] = [sums.can, sums.unknown, sums.over].map(Number);
  if (can >= -qty || unknown + over === 0) return null;
  const amount = (n) => `${num(n)}${item.unit}`;
  const parked = [unknown > 0 ? `만료일을 모르는 것 ${amount(unknown)}` : '', over > 0 ? `지난 것 ${amount(over)}` : ''].filter(Boolean).join(', ');
  return `보낼 수 있는 것은 ${amount(can)}입니다. ${parked}가 따로 있습니다.`;
}

async function insertEntry(client, { item, warehouseId, kind, qty, onDay, note = '', actorId, reversesId = null, shipmentId = null, returnLineId = null, receiptId = null, countId = null, correctionId = null }) {
  const { rows: [made] } = await client.query(
    `INSERT INTO stock_entries(item_id, warehouse_id, kind, qty, on_day, item_name, note, actor_id, reverses_id, shipment_id, return_line_id, receipt_id, count_id, correction_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14) RETURNING id`,
    [item.id, warehouseId, kind, qty, onDay, item.name, note, actorId, reversesId, shipmentId, returnLineId, receiptId, countId, correctionId]);
  return made.id;
}

// 취소의 반대 줄이 들어갈 날. 원래 날짜(onDay)로 넣지만, 그 달을 마감했으면 취소한 날(today)이다. DB 의 짝 확인도 같은 함수(month_closed)로 정한다.
// month_closed 는 공유 잠금을 잡으므로, 답을 들은 다음 이 트랜잭션이 끝나기 전에 마감되는 일은 없다.
async function cancelDay(client, onDay, today) {
  return (await client.query('SELECT month_closed($1::date) AS yes', [onDay])).rows[0].yes ? today : onDay;
}

// ── 쓰기: 트랜잭션 안에서 부르는 것 ────────────────
// 들어옴·나감 한 줄을 적고 번호를 돌려준다. qty 는 언제나 양의 정수이고, 부호는 kind 를 보고 여기서 붙인다.
// 감사 기록은 부르는 쪽이 같은 client 로 남긴다.
export async function addEntry(client, { itemId, warehouseId, kind, qty, onDay, note, actorId }) {
  if (!Object.hasOwn(MOVE_KINDS, kind)) fail(400, '들어옴인지 나감인지 골라 주세요.');
  if (!Number.isInteger(qty) || qty < 1 || qty > QTY_MAX) fail(400, `수량은 1부터 ${num(QTY_MAX)} 사이의 정수로 적어 주세요.`);
  const reason = checkNote(note);
  const item = await lockItem(client, itemId);
  await checkWarehouse(client, warehouseId);
  await checkDay(client, onDay);
  if (kind === 'in' && item.stopped_at !== null) fail(409, '사용 중지한 품목입니다. 남은 것을 빼는 것만 됩니다.');
  const signed = kind === 'in' ? qty : -qty;
  await refuseNegative(client, { item, warehouseId, qty: signed, onDay });
  return insertEntry(client, { item, warehouseId, kind, qty: signed, onDay, note: reason, actorId });
}

// 처음 재고 한 줄. 품목·창고마다 한 번인 것은 부분 UNIQUE(stock_entries_one_opening)가 지킨다.
export async function addOpeningEntry(client, { itemId, warehouseId, qty, onDay, actorId }) {
  if (!Number.isInteger(qty) || qty < 0 || qty > QTY_MAX) fail(400, `수량은 0부터 ${num(QTY_MAX)} 사이의 정수로 적어 주세요.`);
  const item = await lockItem(client, itemId);
  await checkWarehouse(client, warehouseId);
  await checkDay(client, onDay);
  if (item.stopped_at !== null) fail(409, '사용 중지한 품목입니다. 새 거래에 쓸 수 없습니다.');
  return insertEntry(client, { item, warehouseId, kind: 'opening', qty, onDay, actorId });
}

// 출하 한 건의 재고 줄. orders.js 의 출하 확정이 같은 트랜잭션에서만 부른다. 창고와 날짜는 부르는 쪽이 이미 봤다.
// lines: [{ itemId, qty }], qty 는 양의 정수. 품목은 번호순으로 잠근다. 하나라도 모자라면 모자란 품목을 모두 알리고 아무것도 넣지 않는다.
// 사용 중지한 품목도 받는다 (이미 받은 주문은 보낼 수 있다).
export async function addShipmentEntries(client, { shipmentId, warehouseId, onDay, actorId, lines }) {
  const qtyOf = new Map(lines.map((l) => [l.itemId, -l.qty]));
  const items = await lockItems(client, [...qtyOf.keys()]);
  const entries = items.map((item) => ({ item, warehouseId, qty: qtyOf.get(item.id), onDay }));
  const problems = [];
  for (const entry of entries) {
    const parked = await expiryShortage(client, entry);
    if (parked) {
      problems.push(`${entry.item.name}: ${parked}`);
      continue;
    }
    const short = await findShortage(client, entry);
    if (!short) continue;
    const amount = (n) => `${num(n)}${entry.item.unit}`;
    const have = short.now + entry.qty < 0 ? `이 창고에 지금 ${amount(short.now)} 있습니다.`
      : `이 창고에 지금은 ${amount(short.now)} 있지만 ${short.on} 에는 ${amount(short.had)}뿐이었습니다.`;
    problems.push(`${entry.item.name}: ${have} ${amount(short.lack)} 모자랍니다.`);
  }
  if (problems.length > 0) fail(409, `${problems.join(' ')} 이 출하는 하나도 나가지 않았습니다.`);
  for (const entry of entries) await insertEntry(client, { ...entry, kind: 'ship', actorId, shipmentId });
}

// 취소한 출하의 재고 줄. 되돌리기(reverseEntry)처럼 원래 줄과 같은 창고·같은 날짜(보낸 날)에 반대 줄을 더한다. 물건은 나간 적이 없기 때문이다.
// 보낸 달을 마감했으면 오늘 날짜로 더한다. 더하기만 하므로 0 아래가 될 수 없고, 사용 중지한 품목도 받는다. lines: [{ itemId, qty }], qty 는 양의 정수.
export async function addShipmentCancelEntries(client, { shipmentId, warehouseId, shippedOn, today, actorId, lines }) {
  const onDay = await cancelDay(client, shippedOn, today);
  const qtyOf = new Map(lines.map((l) => [l.itemId, l.qty]));
  for (const item of await lockItems(client, [...qtyOf.keys()])) {
    await insertEntry(client, { item, warehouseId, kind: 'ship_cancel', qty: qtyOf.get(item.id), onDay, actorId, shipmentId });
  }
}

// 살펴보고 재고로 돌리기로 한 반품 한 줄. 이미 있는 물건이라 사용 중지한 품목도 받는다.
export async function addReturnEntry(client, { returnLineId, itemId, warehouseId, qty, onDay, actorId }) {
  const item = await lockItem(client, itemId);
  return insertEntry(client, { item, warehouseId, kind: 'return', qty, onDay, actorId, returnLineId });
}

// 확정한 입고 한 건. purchase.js 가 같은 트랜잭션에서만 부른다. 창고와 날짜는 부르는 쪽이 이미 봤다. qty 는 양의 정수.
// 사용 중지한 품목도 받는다 (이미 시킨 물건이다).
export async function addReceiptEntry(client, { receiptId, itemId, warehouseId, qty, onDay, actorId }) {
  const item = await lockItem(client, itemId);
  return insertEntry(client, { item, warehouseId, kind: 'receive', qty, onDay, actorId, receiptId });
}

// 취소한 입고의 반대 줄. 출하 취소처럼 원래 줄의 날짜(받은 날)로, 그 달을 마감했으면 오늘 날짜로 뺀다. 그사이 나가서 어느 날이든 0 아래가 되면 409.
export async function addReceiptCancelEntry(client, { receiptId, itemId, warehouseId, qty, receivedOn, today, actorId }) {
  const onDay = await cancelDay(client, receivedOn, today);
  const item = await lockItem(client, itemId);
  const line = { item, warehouseId, qty: -qty, onDay };
  const short = await findShortage(client, line);
  if (short) {
    const amount = (n) => `${num(n)}${item.unit}`;
    fail(409, `받은 물건이 이미 나가서 취소할 수 없습니다. 취소하면 이 창고의 재고가 ${short.on} 에 ${amount(short.lack)} 모자랍니다 (지금 ${amount(short.now)}).`);
  }
  return insertEntry(client, { ...line, kind: 'receive_cancel', actorId, receiptId });
}

// 품목을 잠그고 그 창고의 지금 수량을 센다. 재고 조사가 줄을 적는 순간의 화면 수량으로 쓴다.
export async function lockItemStock(client, { itemId, warehouseId }) {
  const item = await lockItem(client, itemId);
  const { rows: [{ qty }] } = await client.query(
    'SELECT coalesce(sum(qty), 0) AS qty FROM stock_entries WHERE item_id = $1 AND warehouse_id = $2', [item.id, warehouseId]);
  return { item, qty: Number(qty) };
}

// 승인된 재고 조사의 차이. counts.js 가 같은 트랜잭션에서만 부른다. lines: [{ itemId, qty, note }], qty 는 0 이 아닌 정수(모자라면 음수).
// 품목은 번호순으로 잠근다. 하나라도 0 아래가 되면 그 품목을 모두 알리고 아무것도 넣지 않는다. 사용 중지한 품목도 받는다.
export async function addCountEntries(client, { countId, warehouseId, onDay, actorId, lines }) {
  const lineOf = new Map(lines.map((l) => [l.itemId, l]));
  const entries = (await lockItems(client, [...lineOf.keys()])).map((item) => {
    const { qty, note } = lineOf.get(item.id);
    return { item, warehouseId, qty, note, onDay };
  });
  const problems = [];
  for (const entry of entries) {
    const short = await findShortage(client, entry);
    if (!short) continue;
    const amount = (n) => `${num(n)}${entry.item.unit}`;
    problems.push(`${entry.item.name}: 지금 ${amount(short.now)} 있는데 차이가 ${amount(entry.qty)}라서 ${amount(short.lack)} 모자랍니다.`);
  }
  if (problems.length > 0) fail(409, `${problems.join(' ')} 이 조사는 하나도 반영하지 않았습니다. 반려하고 다시 세게 해 주세요.`);
  for (const entry of entries) await insertEntry(client, { ...entry, kind: 'count', actorId, countId });
}

// 정정 한 줄. closing.js 가 같은 트랜잭션에서만 부른다. qty 는 들어옴이면 양수, 나감이면 음수. 창고는 부르는 쪽이 이미 봤다.
// 이미 있었던 거래라 사용 중지한 품목도 받는다.
export async function addCorrectionEntry(client, { correctionId, itemId, warehouseId, qty, onDay, note, actorId }) {
  const line = { item: await lockItem(client, itemId), warehouseId, qty, onDay };
  if (qty < 0) await refuseNegative(client, line);
  return insertEntry(client, { ...line, kind: 'correction', note, actorId, correctionId });
}

// 세트를 만들거나 푼 재고 줄 (80편). bundles.js 가 같은 트랜잭션에서만 부른다. 품목은 부르는 쪽이 번호순으로 이미 잠갔고, 창고와 날짜도 봤다.
// lines: [{ item, kind, qty, reversesId }], qty 는 부호가 있는 정수. 지난 날짜라 어느 날이든 0 아래가 되면 그 품목을 모두 알리고 아무것도 넣지 않는다.
// 넣은 줄의 번호를 돌려준다.
export async function addBundleEntries(client, { warehouseId, onDay, note, actorId, lines }) {
  const entries = lines.map((l) => ({ ...l, warehouseId, onDay, note, actorId }));
  const problems = [];
  for (const entry of entries.filter((e) => e.qty < 0)) {
    const short = await findShortage(client, entry);
    if (!short) continue;
    const amount = (n) => `${num(n)}${entry.item.unit}`;
    problems.push(`${entry.item.name}: 지금은 ${amount(short.now)} 있지만 ${short.on} 에는 ${amount(short.had)}뿐이었습니다. ${amount(short.lack)} 모자랍니다.`);
  }
  if (problems.length > 0) fail(409, `${problems.join(' ')} ${onDay} 날짜로는 적을 수 없습니다. 아무것도 적지 않았습니다.`);
  const ids = [];
  for (const entry of entries) ids.push(await insertEntry(client, entry));
  return ids;
}

// ── 쓰기: 화면에서 부르는 것 ──────────────────────
// 화면에서 온 글자를 수로. 숫자만 있는 글자가 아니면 NaN 이고, 위의 두 함수가 400 으로 막는다.
export const toQty = (v) => (/^\d{1,10}$/.test(v.trim()) ? Number(v.trim()) : NaN);
const detailOf = (values) => ({ item_id: Number(values.item), warehouse_id: Number(values.warehouse) });

export async function writeEntry(pool, { values, req }) {
  const { item, warehouse, kind, qty, on, note } = values;
  await withTransaction(pool, async (client) => {
    const id = await addEntry(client, { itemId: item, warehouseId: warehouse, kind, qty: toQty(qty), onDay: on, note, actorId: req.user.id });
    await record(client, req, { action: `stock.${kind}`, resourceType: 'stock_entry', resourceId: id, detail: detailOf(values) });
  });
}

export async function writeOpening(pool, { values, req }) {
  const { item, warehouse, qty, on } = values;
  try {
    await withTransaction(pool, async (client) => {
      const id = await addOpeningEntry(client, { itemId: item, warehouseId: warehouse, qty: toQty(qty), onDay: on, actorId: req.user.id });
      await record(client, req, { action: 'stock.opening', resourceType: 'stock_entry', resourceId: id, detail: detailOf(values) });
    });
  } catch (e) {
    if (e.code === '23505') fail(409, '이 품목은 그 창고에 처음 재고를 이미 넣었습니다. 틀렸으면 들어옴·나감으로 바로잡고 이유를 적어 주세요.');
    throw e;
  }
}

// 되돌린다. 원래 줄과 같은 날짜에 반대 줄을 더한다. 그래야 그날 이후의 남은 수량이 모두 바로잡히고,
// 옳은 값을 그 날짜로 다시 적을 수 있다. entry 는 findEntry 의 결과다. 기록은 바뀌지 않으므로 잠그기 전에 읽은 것을 그대로 쓴다.
export async function reverseEntry(pool, { entry, note, req }) {
  // 세트의 줄을 하나만 되돌리면 낱개와 세트가 어긋난다. 이 표의 줄은 재고 줄과 같은 트랜잭션에서 생기므로 잠그지 않고 봐도 된다.
  if ((await pool.query('SELECT 1 FROM bundle_build_entries WHERE entry_id = $1', [entry.id])).rowCount > 0) fail(409, '세트를 만들거나 풀면서 생긴 줄입니다. 세트 화면에서 푸세요.');
  if (entry.kind === 'opening') fail(409, '처음 재고는 되돌릴 수 없습니다. 들어옴·나감으로 바로잡고 이유를 적어 주세요.');
  if (entry.kind === 'ship') fail(409, '출하로 나간 줄은 여기서 되돌릴 수 없습니다. 주문 화면에서 출하를 취소하거나 반품을 받아 주세요.');
  if (entry.kind === 'receive') fail(409, '입고로 들어온 줄은 여기서 되돌릴 수 없습니다. 발주 화면에서 입고를 취소해 주세요.');
  if (entry.kind === 'count') fail(409, '재고 조사로 맞춘 줄은 되돌릴 수 없습니다. 다시 조사하거나 들어옴·나감으로 바로잡아 주세요.');
  if (entry.kind === 'correction') fail(409, '정정으로 생긴 줄은 되돌릴 수 없습니다. 잘못 넣었으면 반대 정정을 새로 적어 주세요.');
  if (!Object.hasOwn(MOVE_KINDS, entry.kind)) fail(409, '출하 취소, 반품, 입고 취소로 생긴 줄은 되돌릴 수 없습니다.');
  if (entry.reverses_id !== null) fail(409, '되돌리는 줄은 다시 되돌릴 수 없습니다. 필요하면 새로 적어 주세요.');
  const reason = checkNote(note.trim() === '' ? DEFAULT_REVERSE_NOTE : note);
  await withTransaction(pool, async (client) => {
    const item = await lockItem(client, entry.item_id);
    if ((await client.query('SELECT 1 FROM stock_entries WHERE reverses_id = $1', [entry.id])).rowCount > 0) fail(409, '이미 되돌린 줄입니다.');
    const line = { item, warehouseId: entry.warehouse_id, qty: -entry.qty, onDay: entry.on_day };
    await refuseNegative(client, line);
    const id = await insertEntry(client, { ...line, kind: entry.kind, note: reason, actorId: req.user.id, reversesId: entry.id });
    await record(client, req, {
      action: 'stock.reverse', resourceType: 'stock_entry', resourceId: id,
      detail: { item_id: Number(entry.item_id), warehouse_id: Number(entry.warehouse_id), reverses_id: Number(entry.id) },
    });
  });
}
