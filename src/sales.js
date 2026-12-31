// 판매 기록: sales 와 sale_lines 를 읽고 쓰는 일은 이 파일에만 둔다. 출하 하나에 판매 하나이고, 값은 출하 줄과 주문 줄에서만 가져온다.
// 재고는 여기서 줄이지 않는다 (출하를 확정할 때 이미 줄었다). 판매 날짜는 보낸 날이다.
// 취소와 반품은 원래 판매를 고치지 않고 오늘 날짜의 반대 기록(kind 가 cancel, return)을 더한다. 수량과 금액이 음수다.
// 판매를 만드는 길 셋(recordSales, reverseSale, addCorrectionSale)은 모두 같은 트랜잭션에서 받을 돈(dues.js)도 넣는다. 빠지면 DB 가 저장을 막는다.
// 잠그는 순서: 주문 줄(번호순) → 출하 줄(번호순). 금액은 DB 가 준 글자 그대로 넘긴다 (화면이 BigInt 로 더해 합이 커도 정확하다).
import { isDay } from './approval-delegation.js';
import { record } from './audit.js';
import { withTransaction } from './db.js';
import { addSaleDue } from './dues.js';
import { countInto } from './menu-counts.js';
import { canReadSales } from './policy.js';
import { todayInSeoul } from './stock.js';

export const SALE_KINDS = { sale: '판매', cancel: '출하 취소', return: '반품', correction: '정정' };

// 업무 오류. status 는 응답 코드, message 는 화면에 보여 줄 말이다.
export class SaleError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const fail = (status, message) => { throw new SaleError(status, message); };
const toId = (v) => (/^\d{1,15}$/.test(String(v)) ? String(v) : null);

// ── 읽기 ─────────────────────────────────────
// 아직 판매로 적지 않은 출하. 취소된 출하는 뺀다. 오래된 것부터. shipmentIds 를 주면 그 가운데서만 찾는다.
// 메뉴의 숫자, 판매 화면의 목록, 적기 전의 확인이 모두 이 함수를 쓴다.
export async function unrecordedShipments(db, shipmentIds = null) {
  return (await db.query(
    `SELECT s.id, to_char(s.shipped_on, 'YYYY-MM-DD') AS shipped_on, o.id AS order_id, o.order_no, o.partner_name,
            (now() AT TIME ZONE 'Asia/Seoul')::date - s.shipped_on AS days,
            (SELECT sum(sl.qty * l.unit_price) FROM shipment_lines sl JOIN sales_order_lines l ON l.id = sl.order_line_id
              WHERE sl.shipment_id = s.id) AS amount,
            EXISTS (SELECT 1 FROM returns r WHERE r.shipment_id = s.id) AS returned
       FROM shipments s JOIN sales_orders o ON o.id = s.order_id
      WHERE NOT EXISTS (SELECT 1 FROM sales a WHERE a.shipment_id = s.id AND a.kind = 'sale')
        AND NOT EXISTS (SELECT 1 FROM shipment_cancels c WHERE c.shipment_id = s.id)
        AND ($1::bigint[] IS NULL OR s.id = ANY($1))
      ORDER BY s.shipped_on, s.id`, [shipmentIds])).rows;
}

// 볼 수 있는 사람의 요청마다 안 적은 출하의 수를 읽어 둔다. 메뉴(menu.js 의 count)가 보여 준다. withCounts 다음에 온다.
export function withUnrecorded(pool) {
  return async (req, res, next) => {
    if (canReadSales(req.user)) await countInto(pool, req, 'unrecorded', async (db) => (await unrecordedShipments(db)).length);
    next();
  };
}

// 있는 달의 YYYY-MM 인가
export const isMonth = (v) => typeof v === 'string' && isDay(`${v}-01`);

// 그 달(판매 날짜)의 판매와 반대 기록과 정정. 정정에는 주문이 없다. 최근 것부터. month 는 isMonth 를 통과한 글자다.
export async function listSales(db, month) {
  return (await db.query(
    `SELECT a.id, a.kind, a.reverses_sale_id, to_char(a.sold_on, 'YYYY-MM-DD') AS sold_on, a.partner_id, a.partner_name, p.name AS partner_now, a.order_id, o.order_no, a.amount,
            to_char(a.created_at AT TIME ZONE 'Asia/Seoul', 'YYYY-MM-DD') AS written_on, a.correction_id, to_char(c.original_on, 'YYYY-MM-DD') AS original_on
       FROM sales a JOIN partners p ON p.id = a.partner_id LEFT JOIN sales_orders o ON o.id = a.order_id LEFT JOIN corrections c ON c.id = a.correction_id
      WHERE a.sold_on >= $1::date AND a.sold_on < $1::date + interval '1 month'
      ORDER BY a.sold_on DESC, a.id DESC`, [`${month}-01`])).rows;
}

// 판매(또는 반대 기록) 하나와 그 줄, 그리고 이 판매의 반대 기록들(reversals). 없으면 null.
export async function findSale(db, id) {
  if (toId(id) === null) return null;
  const { rows: [sale] } = await db.query(
    `SELECT a.id, a.kind, a.reverses_sale_id, a.shipment_id, a.order_id, o.order_no, a.partner_name, to_char(a.sold_on, 'YYYY-MM-DD') AS sold_on, a.amount,
            a.created_at, u.display_name AS creator, a.correction_id, to_char(c.original_on, 'YYYY-MM-DD') AS original_on
       FROM sales a LEFT JOIN sales_orders o ON o.id = a.order_id LEFT JOIN corrections c ON c.id = a.correction_id
       JOIN users u ON u.id = a.created_by WHERE a.id = $1`, [id]);
  if (!sale) return null;
  const { rows: lines } = await db.query(
    `SELECT s.item_name, s.unit, s.qty, s.unit_price, s.amount
       FROM sale_lines s JOIN sales_order_lines l ON l.id = s.order_line_id WHERE s.sale_id = $1 ORDER BY l.line_no`, [id]);
  const { rows: reversals } = await db.query(
    `SELECT id, kind, to_char(sold_on, 'YYYY-MM-DD') AS sold_on, amount FROM sales WHERE reverses_sale_id = $1 ORDER BY id`, [id]);
  return { ...sale, lines, reversals };
}

// 그 주문의 출하 가운데 판매로 적은 것: 출하 번호 → 판매 번호
export async function salesOfOrder(db, orderId) {
  const { rows } = await db.query(`SELECT id, shipment_id FROM sales WHERE order_id = $1 AND kind = 'sale'`, [orderId]);
  return new Map(rows.map((a) => [a.shipment_id, a.id]));
}

// ── 쓰기 ─────────────────────────────────────
// 고른 출하마다 판매를 하나씩 만들고 [{ id, shipment_id, sold_on }] 를 돌려준다. 하나라도 막히면 아무것도 만들지 않는다.
// 트랜잭션 안에서만 부른다. 감사 기록은 부르는 쪽이 같은 client 로 남긴다.
export async function recordSales(client, { shipmentIds, actorId }) {
  if (shipmentIds.length === 0) fail(400, '판매로 적을 출하를 하나 이상 골라 주세요.');
  if (shipmentIds.some((id) => toId(id) === null)) fail(404, '없는 출하가 있습니다. 목록에서 다시 골라 주세요.');
  const ids = [...new Set(shipmentIds.map((id) => String(BigInt(id))))];
  // 주문을 먼저 잠근다. 출하만 잠그면, 주문부터 잠그는 취소·반품과 서로 기다리다 멈춘다 (아래 INSERT 의 외래 키도 주문 줄을 잡는다).
  await client.query(
    'SELECT 1 FROM sales_orders WHERE id IN (SELECT order_id FROM shipments WHERE id = ANY($1::bigint[])) ORDER BY id FOR SHARE', [ids]);
  // 같은 출하를 적는 다른 요청은 여기서 기다렸다가, 아래에서 이미 적힌 것을 보게 된다.
  const { rows: locked } = await client.query(
    `SELECT s.id, to_char(s.shipped_on, 'YYYY-MM-DD') AS shipped_on, o.order_no
       FROM shipments s JOIN sales_orders o ON o.id = s.order_id WHERE s.id = ANY($1::bigint[]) ORDER BY s.id FOR UPDATE OF s`, [ids]);
  if (locked.length !== ids.length) fail(404, '없는 출하가 있습니다. 목록에서 다시 골라 주세요.');
  const open = new Set((await unrecordedShipments(client, ids)).map((s) => s.id));
  const done = locked.filter((s) => !open.has(s.id));
  if (done.length > 0) {
    const names = done.map((s) => `${s.order_no} 의 ${s.shipped_on} 출하(${s.id}번)`).join(', ');
    fail(409, `이미 판매로 적었거나 취소된 출하가 있습니다: ${names}. 고른 것은 하나도 적지 않았습니다.`);
  }
  const { rows: made } = await client.query(
    `INSERT INTO sales(kind, shipment_id, order_id, partner_id, partner_name, sold_on, amount, created_by)
     SELECT 'sale', s.id, o.id, o.partner_id, o.partner_name, s.shipped_on, sum(sl.qty * l.unit_price), $2
       FROM shipments s JOIN sales_orders o ON o.id = s.order_id
       JOIN shipment_lines sl ON sl.shipment_id = s.id JOIN sales_order_lines l ON l.id = sl.order_line_id
      WHERE s.id = ANY($1::bigint[]) GROUP BY s.id, o.id ORDER BY s.id
     RETURNING id, shipment_id, to_char(sold_on, 'YYYY-MM-DD') AS sold_on`, [ids, actorId]);
  await client.query(
    `INSERT INTO sale_lines(sale_id, order_line_id, item_id, item_name, unit, qty, unit_price, amount)
     SELECT a.id, l.id, l.item_id, l.item_name, l.unit, sl.qty, l.unit_price, sl.qty * l.unit_price
       FROM sales a JOIN shipment_lines sl ON sl.shipment_id = a.shipment_id JOIN sales_order_lines l ON l.id = sl.order_line_id
      WHERE a.id = ANY($1::bigint[])`, [made.map((a) => a.id)]);
  for (const a of made) await addSaleDue(client, a.id);   // 아래의 반대 기록이 이 줄을 줄이므로 먼저 넣는다
  // 적기 전에 이미 반품받은 것이 있으면, 판매는 전체 수량으로 두고 반품마다 반대 기록을 잇는다.
  const { rows: returned } = await client.query('SELECT id, shipment_id FROM returns WHERE shipment_id = ANY($1::bigint[]) ORDER BY id', [ids]);
  if (returned.length > 0) {
    const today = await todayInSeoul(client);
    for (const r of returned) await reverseSale(client, { shipmentId: r.shipment_id, returnId: r.id, onDay: today, actorId });
  }
  return made;
}

// 그 출하의 판매에 반대 기록을 하나 더하고 번호를 돌려준다. 판매로 적지 않은 출하면 null.
// returnId 가 있으면 그 반품의 수량만큼(return), 없으면 전부(cancel). 단가는 원래 판매의 것이다.
// 부르는 쪽이 주문과 출하를 이미 잠갔고, 취소나 반품은 이미 넣었다. onDay 는 오늘이다.
export async function reverseSale(client, { shipmentId, returnId = null, onDay, actorId }) {
  const { rows: [sale] } = await client.query(`SELECT id FROM sales WHERE shipment_id = $1 AND kind = 'sale'`, [shipmentId]);
  if (!sale) return null;
  const { rows: lines } = await client.query(
    `SELECT l.order_line_id, l.item_id, l.item_name, l.unit, -coalesce(b.qty, l.qty) AS qty, l.unit_price
       FROM sale_lines l LEFT JOIN return_lines b ON b.return_id = $2 AND b.order_line_id = l.order_line_id
      WHERE l.sale_id = $1 AND ($2::bigint IS NULL OR b.id IS NOT NULL)`, [sale.id, returnId]);
  const amountOf = (l) => BigInt(l.qty) * BigInt(l.unit_price);
  const { rows: [{ id }] } = await client.query(
    `INSERT INTO sales(kind, shipment_id, order_id, partner_id, partner_name, sold_on, amount, created_by, reverses_sale_id, return_id)
     SELECT $2, shipment_id, order_id, partner_id, partner_name, $3, $4, $5, id, $6 FROM sales WHERE id = $1 RETURNING id`,
    [sale.id, returnId === null ? 'cancel' : 'return', onDay, String(lines.reduce((sum, l) => sum + amountOf(l), 0n)), actorId, returnId]);
  for (const l of lines) {
    await client.query(
      `INSERT INTO sale_lines(sale_id, order_line_id, item_id, item_name, unit, qty, unit_price, amount) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [id, l.order_line_id, l.item_id, l.item_name, l.unit, l.qty, l.unit_price, String(amountOf(l))]);
  }
  await addSaleDue(client, id);
  return id;
}

// 정정 한 줄. closing.js 가 같은 트랜잭션에서만 부른다. 출하도 품목 줄도 없고 금액만 있다. 음수일 수 있다.
export async function addCorrectionSale(client, { correctionId, partner, amount, onDay, actorId }) {
  const { rows: [{ id }] } = await client.query(
    `INSERT INTO sales(kind, correction_id, partner_id, partner_name, sold_on, amount, created_by) VALUES ('correction', $1, $2, $3, $4, $5, $6) RETURNING id`,
    [correctionId, partner.id, partner.name, onDay, amount, actorId]);
  await addSaleDue(client, id);
}

// 화면에서 온 것. 판매와 감사 기록을 한 트랜잭션에 넣는다.
export async function submitSales(pool, { shipmentIds, req }) {
  return withTransaction(pool, async (client) => {
    const made = await recordSales(client, { shipmentIds, actorId: req.user.id });
    for (const a of made) {
      await record(client, req, { action: 'sale.record', resourceType: 'sale', resourceId: a.id, detail: { shipment_id: Number(a.shipment_id) } });
    }
    return made;
  });
}
