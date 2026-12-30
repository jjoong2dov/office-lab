// 판매차익과 폐기 손실. 저장하지 않고, 판매 기록(28·29·33편)과 덜어 낸 묶음(39편)에서 언제나 다시 센다.
// 판매차익 = 세금을 뺀 판매 금액 - 나간 묶음의 원가. 회사의 이익이 아니다 (임대료, 월급, 운임, 카드 수수료가 없다).
// 여기서 읽는 것은 원가다. 부르는 쪽이 canSeeCost 를 먼저 보고, 볼 수 없으면 부르지 않는다. 번호만 돌려주는 lossesToReview 만 예외다.
// 금액은 모두 BigInt 다. 원가를 모르는 것은 null 이고 0 으로 세지 않는다.
import { record } from './audit.js';
import { withTransaction } from './db.js';
import { checkNote } from './stock.js';

// 한 번에(반품 한 줄의 검수에서) 버린 물건의 원가가 이만큼이면 원가 담당의 확인이 필요하다.
export const LOSS_REVIEW_MIN = 100_000;

// 업무 오류. status 는 응답 코드, message 는 화면에 보여 줄 말이다.
export class MarginError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const fail = (status, message) => { throw new MarginError(status, message); };
const toId = (v) => (/^\d{1,15}$/.test(String(v)) ? String(v) : null);
const big = (v) => (v === null ? null : BigInt(v));

// ── 판매차익의 줄 ────────────────────────────────
// 판매 a 의 품목 줄 l 이 덜어 낸 묶음 조각. 판매는 나간 것(+), 취소와 반품은 그때 되돌아온 것(-)이고, 원가는 나갈 때의 것이다.
const PIECES = `
  SELECT u.id AS use_id, x.id AS lot_id, x.in_on, u.qty, x.unit_cost
    FROM stock_entries e JOIN lot_uses u ON u.entry_id = e.id JOIN stock_lots x ON x.id = u.lot_id
   WHERE a.kind = 'sale' AND e.kind = 'ship' AND e.shipment_id = a.shipment_id AND e.item_id = l.item_id
  UNION ALL
  SELECT u.id, x.id, x.in_on, -b.qty, x.unit_cost
    FROM stock_entries e JOIN lot_uses u ON u.entry_id = e.id JOIN stock_lots x ON x.id = u.lot_id
    JOIN lot_backs b ON b.lot_use_id = u.id LEFT JOIN return_lines rl ON rl.id = b.return_line_id
   WHERE e.kind = 'ship' AND e.shipment_id = a.shipment_id AND e.item_id = l.item_id
     AND ((a.kind = 'cancel' AND b.why = 'cancel') OR (a.kind = 'return' AND rl.return_id = a.return_id))`;

// 그 출하에 원가를 모르는 묶음이 하나라도 있는가. 있으면 판매도 그 반대 기록도 통째로 빠진다.
// 줄마다 따로 보면, 원가를 아는 것만 돌아온 반품이 혼자 들어와서 합계에 없는 판매의 금액을 뺀다.
const UNKNOWN = `EXISTS (SELECT 1 FROM stock_entries e JOIN lot_uses u ON u.entry_id = e.id JOIN stock_lots x ON x.id = u.lot_id
                    WHERE e.kind = 'ship' AND e.shipment_id = a.shipment_id AND x.unit_cost IS NULL)`;

// 판매 기록 하나의 품목 하나가 한 줄이다. 정정은 품목이 없어서(item_id 가 null) 금액만 있는 한 줄이고 원가는 0 이다.
async function readRows(db, where, params) {
  const { rows } = await db.query(
    `SELECT a.id AS sale_id, a.kind, to_char(a.sold_on, 'YYYY-MM-DD') AS on, a.partner_id, a.partner_name, p.name AS partner_now,
            a.reverses_sale_id, a.correction_id, to_char(k.original_on, 'YYYY-MM-DD') AS original_on,
            l.item_id, l.item_name, i.name AS item_now, i.code AS item_code, l.unit, l.qty, l.unit_price::text AS unit_price, coalesce(l.amount, a.amount)::text AS amount,
            CASE WHEN a.kind = 'correction' THEN '0' WHEN ${UNKNOWN} THEN NULL
                 ELSE (SELECT sum(x.qty * x.unit_cost) FROM (${PIECES}) x)::text END AS cost
       FROM sales a JOIN partners p ON p.id = a.partner_id LEFT JOIN corrections k ON k.id = a.correction_id
       LEFT JOIN sale_lines l ON l.sale_id = a.id LEFT JOIN items i ON i.id = l.item_id
      WHERE ${where} ORDER BY a.sold_on DESC, a.id DESC, l.order_line_id`, params);
  return rows.map((r) => {
    const [amount, cost] = [BigInt(r.amount), big(r.cost)];
    return { ...r, amount, cost, margin: cost === null ? null : amount - cost };
  });
}

// from 부터 to 까지(둘 다 넣는다)의 줄. 합계도, 판매마다의 줄도, 거래처별·품목별도 모두 이 줄을 더해서 만든다.
export const marginRows = (db, { from, to }) => readRows(db, 'a.sold_on BETWEEN $1::date AND $2::date', [from, to]);

// 줄의 합. 원가를 모르는 판매는 금액도 넣지 않고, 몇 건인지(unknown)만 센다.
export function sumRows(rows) {
  const total = { amount: 0n, cost: 0n, margin: 0n, unknown: new Set(rows.filter((r) => r.cost === null).map((r) => r.sale_id)).size };
  for (const r of rows) {
    if (r.cost === null) continue;
    total.amount += r.amount;
    total.cost += r.cost;
    total.margin += r.margin;
  }
  return total;
}

// keyOf 가 같은 줄끼리 [{ key, rows, ...합 }]. 처음 나온 순서다.
export function groupRows(rows, keyOf) {
  const groups = new Map();
  for (const r of rows) {
    const key = keyOf(r);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(r);
  }
  return [...groups].map(([key, list]) => ({ key, rows: list, ...sumRows(list) }));
}
export const GROUP_KEYS = { partner: (r) => r.partner_id, item: (r) => r.item_id ?? '0' };   // 물건 없는 정정은 품목 0

// ── 판매 하나 ──────────────────────────────────
// 판매 기록 하나의 품목마다의 줄과 덜어 낸 묶음(lots). 되돌린 기록이면 수량이 음수다.
async function readSale(db, saleId) {
  const rows = await readRows(db, 'a.id = $1', [saleId]);
  const { rows: pieces } = await db.query(
    `SELECT l.item_id, x.lot_id, to_char(x.in_on, 'YYYY-MM-DD') AS in_on, x.qty, x.unit_cost::text AS unit_cost
       FROM sales a JOIN sale_lines l ON l.sale_id = a.id CROSS JOIN LATERAL (${PIECES}) x WHERE a.id = $1 ORDER BY x.use_id`, [saleId]);
  return rows.map((r) => ({ ...r, lots: pieces.filter((x) => x.item_id === r.item_id).map((x) => ({ ...x, unit_cost: big(x.unit_cost) })) }));
}

// 같은 품목을 가장 최근에 판 다른 판매의 그 품목 줄. 취소한 판매는 나간 적이 없으므로 뺀다. 없으면 null.
async function lastOther(db, { itemId, saleId }) {
  const { rows: [other] } = await db.query(
    `SELECT a.id FROM sales a JOIN sale_lines l ON l.sale_id = a.id
      WHERE a.kind = 'sale' AND l.item_id = $1 AND a.id <> $2 AND NOT EXISTS (SELECT 1 FROM shipment_cancels c WHERE c.shipment_id = a.shipment_id)
      ORDER BY a.sold_on DESC, a.id DESC LIMIT 1`, [itemId, saleId]);
  return other ? (await readSale(db, other.id)).find((r) => r.item_id === itemId) : null;
}

// { head, lines, total, reversals, net }. 판매면 줄마다 견줄 판매의 줄(other)이 있고, net 은 되돌린 것까지 더한 합이다. 없는 번호면 null.
export async function findMargin(db, id) {
  if (toId(id) === null) return null;
  const lines = await readSale(db, id);
  if (lines.length === 0) return null;
  const { rows: [head] } = await db.query(
    `SELECT a.id, a.kind, a.shipment_id, a.order_id, o.order_no, a.partner_name, to_char(a.sold_on, 'YYYY-MM-DD') AS on, a.reverses_sale_id
       FROM sales a LEFT JOIN sales_orders o ON o.id = a.order_id WHERE a.id = $1`, [id]);
  if (head.kind === 'sale') for (const l of lines) l.other = await lastOther(db, { itemId: l.item_id, saleId: head.id });
  const back = await readRows(db, 'a.reverses_sale_id = $1', [id]);
  return { head, lines, total: sumRows(lines), reversals: groupRows(back, (r) => r.sale_id), net: sumRows([...lines, ...back]) };
}

// ── 폐기 손실 ──────────────────────────────────
// 버린 것이 있는 검수마다 한 줄. cost 는 원가를 아는 것의 합이고, unknown_qty 는 원가를 몰라 더하지 못한 수량이다.
// 아는 것만으로 기준을 넘으면 확인이 필요하다. $1 은 LOSS_REVIEW_MIN 이다.
const LOSSES = `
  SELECT c.return_line_id AS id, c.checked_on, c.checked_by, c.discard_qty, c.note, d.cost, d.unknown_qty,
         v.note AS review_note, v.reviewed_by, v.reviewed_at,
         CASE WHEN v.return_line_id IS NOT NULL THEN 'done' WHEN d.cost >= $1 THEN 'needed' ELSE 'none' END AS review
    FROM return_checks c
    CROSS JOIN LATERAL (
      SELECT coalesce(sum(k.discard_qty * x.unit_cost), 0) AS cost, coalesce(sum(k.discard_qty) FILTER (WHERE x.unit_cost IS NULL), 0)::int AS unknown_qty
        FROM lot_backs b JOIN lot_back_checks k ON k.lot_back_id = b.id JOIN lot_uses u ON u.id = b.lot_use_id JOIN stock_lots x ON x.id = u.lot_id
       WHERE b.return_line_id = c.return_line_id) d
    LEFT JOIN loss_reviews v ON v.return_line_id = c.return_line_id
   WHERE c.discard_qty > 0`;

async function readLosses(db, where, params) {
  const { rows } = await db.query(
    `SELECT z.id, to_char(z.checked_on, 'YYYY-MM-DD') AS on, z.checked_by, cu.display_name AS checker, z.discard_qty, z.note, z.unknown_qty,
            CASE WHEN z.unknown_qty = 0 THEN z.cost::text END AS cost, z.review, z.review_note, ru.display_name AS reviewer, z.reviewed_at,
            o.item_name, o.unit, so.partner_id, so.partner_name, p.name AS partner_now, so.order_no, so.id AS order_id, a.id AS sale_id
       FROM (${LOSSES}) z JOIN return_lines l ON l.id = z.id JOIN returns r ON r.id = l.return_id JOIN sales_order_lines o ON o.id = l.order_line_id
       JOIN sales_orders so ON so.id = o.order_id JOIN partners p ON p.id = so.partner_id JOIN users cu ON cu.id = z.checked_by LEFT JOIN users ru ON ru.id = z.reviewed_by
       LEFT JOIN sales a ON a.shipment_id = r.shipment_id AND a.kind = 'sale'
      WHERE ${where} ORDER BY z.checked_on DESC, z.id DESC`, [LOSS_REVIEW_MIN, ...params]);
  return rows.map((r) => ({ ...r, cost: big(r.cost) }));
}

// 검수한 날짜가 from 부터 to 까지인 폐기. 원가를 모르는 묶음이 섞였으면 cost 가 null 이다.
export const lossRows = (db, { from, to }) => readLosses(db, 'z.checked_on BETWEEN $2::date AND $3::date', [from, to]);

// 폐기(또는 검수 대기)의 합. 원가를 모르는 것은 넣지 않고 몇 건인지만 센다.
export function sumLosses(rows) {
  const known = rows.filter((r) => r.cost !== null);
  return { cost: known.reduce((sum, r) => sum + r.cost, 0n), unknown: rows.length - known.length };
}

export async function findLoss(db, id) {
  if (toId(id) === null) return null;
  return (await readLosses(db, 'z.id = $2', [id]))[0] ?? null;
}

// 확인이 필요한 폐기의 { id(반품 줄), month }. 금액은 돌려주지 않는다. 재고 담당의 반품 화면도 이것만 쓴다.
export async function lossesToReview(db) {
  return (await db.query(
    `SELECT z.id, to_char(z.checked_on, 'YYYY-MM') AS month FROM (${LOSSES}) z WHERE z.review = 'needed' ORDER BY z.checked_on, z.id`, [LOSS_REVIEW_MIN])).rows;
}

// 지금 검수를 기다리는 반품. 달과 상관없이 모두. 판매차익에서는 이미 빠졌고 아직 손실도 아니다.
export async function waitingRows(db) {
  const { rows } = await db.query(
    `SELECT l.id, to_char(r.returned_on, 'YYYY-MM-DD') AS on, so.partner_name, o.item_name, o.unit, l.qty,
            (SELECT CASE WHEN count(*) = count(x.unit_cost) THEN sum(b.qty * x.unit_cost)::text END
               FROM lot_backs b JOIN lot_uses u ON u.id = b.lot_use_id JOIN stock_lots x ON x.id = u.lot_id WHERE b.return_line_id = l.id) AS cost
       FROM return_lines l JOIN returns r ON r.id = l.return_id JOIN sales_order_lines o ON o.id = l.order_line_id JOIN sales_orders so ON so.id = o.order_id
      WHERE NOT EXISTS (SELECT 1 FROM return_checks c WHERE c.return_line_id = l.id) ORDER BY r.returned_on, l.id`);
  return rows.map((r) => ({ ...r, cost: big(r.cost) }));
}

// ── 확인 ─────────────────────────────────────
// 숫자는 바뀌지 않는다. 누가 보고 무엇이라고 적었는지만 남긴다. 자기가 적은 폐기인지는 부르는 쪽이 canReviewLoss 로 먼저 본다.
export async function reviewLoss(pool, { loss, note, req }) {
  const text = checkNote(note);
  await withTransaction(pool, async (client) => {
    if (loss.review === 'none') fail(409, '확인이 필요한 폐기가 아닙니다.');
    const { rowCount } = await client.query(
      'INSERT INTO loss_reviews(return_line_id, note, reviewed_by) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING', [loss.id, text, req.user.id]);
    if (rowCount === 0) fail(409, '이미 확인한 폐기입니다. 한 번 적은 확인은 바꿀 수 없습니다.');
    await record(client, req, { action: 'loss.review', resourceType: 'return_line', resourceId: loss.id });
  });
}
