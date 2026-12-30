// 묶음: stock_lots, lot_uses, lot_backs, lot_back_checks 를 읽고, 비어 있는 원가를 채우는 일. 묶음을 만들고 덜어 내는 것은 DB 트리거다 (migrations/039_stock_lots.sql).
// 여기서 읽는 것은 모두 원가다. 부르는 쪽이 canSeeCost 를 먼저 보고, 볼 수 없으면 이 파일의 함수를 부르지 않는다.
// 원가를 모르는 것(unit_cost 가 NULL)은 0 으로 세지 않는다.
import { record } from './audit.js';
import { CostError, checkAmount } from './costs.js';
import { withTransaction } from './db.js';

export const LOT_SOURCES = { receipt: '입고 (발주 단가)', item_cost: '그날의 품목 원가', back: '되돌아온 것', unknown: '원가 모름', filled: '나중에 채움' };

const toId = (v) => (/^\d{1,15}$/.test(String(v)) ? String(v) : null);

// ── 읽기 ─────────────────────────────────────
// 한 품목·창고에 남은 묶음. 먼저 나갈 순서대로. 나갈 때 덜어 내는 순서와 같은 DB 함수(lots_left)를 쓴다.
export async function lotsOf(db, itemId, warehouseId) {
  return (await db.query(
    `SELECT lot_id AS id, to_char(in_on, 'YYYY-MM-DD') AS in_on, left_qty, unit_cost::float8 AS unit_cost, source
       FROM lots_left($1, $2) ORDER BY turn`, [itemId, warehouseId])).rows;
}

export async function findLot(db, id) {
  if (toId(id) === null) return null;
  return (await db.query('SELECT id, item_id FROM stock_lots WHERE id = $1', [id])).rows[0] ?? null;
}

// 수량 × 원가의 합(BigInt)과, 원가를 몰라 더하지 못한 수량. rows: [{ qty, unit_cost }]
function sumCost(rows) {
  let total = 0n;
  let unknown = 0;
  for (const r of rows) {
    if (r.unit_cost === null) unknown += r.qty;
    else total += BigInt(r.qty) * BigInt(r.unit_cost);
  }
  return { total, unknown };
}

// 출하 하나의 원가: { items: [{ name, unit, qty, uses, backs }], out, net }.
// uses 는 덜어 낸 묶음, backs 는 거기서 되돌아온 것. out 은 나간 것, net 은 되돌아온 것을 뺀 것의 { total, unknown }. 되돌아온 것이 없으면 net 은 null.
export async function costOfShipment(db, shipmentId) {
  const { rows: uses } = await db.query(
    `SELECT u.id, e.item_id, e.item_name AS name, i.unit, u.lot_id, to_char(l.in_on, 'YYYY-MM-DD') AS in_on, u.qty, l.unit_cost::float8 AS unit_cost
       FROM stock_entries e JOIN lot_uses u ON u.entry_id = e.id JOIN stock_lots l ON l.id = u.lot_id JOIN items i ON i.id = e.item_id
      WHERE e.shipment_id = $1 AND e.kind = 'ship' ORDER BY e.id, u.id`, [shipmentId]);
  const { rows: backs } = await db.query(
    `SELECT b.id, b.lot_use_id, b.qty, b.why, c.restock_qty, c.discard_qty
       FROM lot_backs b JOIN lot_uses u ON u.id = b.lot_use_id JOIN stock_entries e ON e.id = u.entry_id
       LEFT JOIN lot_back_checks c ON c.lot_back_id = b.id
      WHERE e.shipment_id = $1 AND e.kind = 'ship' ORDER BY b.id`, [shipmentId]);
  const items = new Map();
  for (const u of uses) {
    if (!items.has(u.item_id)) items.set(u.item_id, { name: u.name, unit: u.unit, qty: 0, uses: [], backs: [] });
    const item = items.get(u.item_id);
    item.uses.push(u);
    item.qty += u.qty;
  }
  const useOf = new Map(uses.map((u) => [u.id, u]));
  const kept = new Map(uses.map((u) => [u.id, u.qty]));   // 되돌아오지 않은 수량
  for (const b of backs) {
    const u = useOf.get(b.lot_use_id);
    items.get(u.item_id).backs.push({ ...b, lot_id: u.lot_id, unit_cost: u.unit_cost });
    kept.set(u.id, kept.get(u.id) - b.qty);
  }
  return {
    items: [...items.values()], out: sumCost(uses),
    net: backs.length === 0 ? null : sumCost(uses.map((u) => ({ ...u, qty: kept.get(u.id) }))),
  };
}

// ── 쓰기 ─────────────────────────────────────
// 비어 있는 원가를 한 번 채운다. 같은 묶음에서 나갔다가 돌아온 묶음도 같은 물건이므로 같이 채운다.
// 품목 줄을 잠그므로, 그사이 되돌아오는 것이 빈 원가를 베껴 가는 일은 없다.
export async function fillLotCost(pool, { lot, value, req }) {
  const cost = checkAmount('원가', value, 0);
  await withTransaction(pool, async (client) => {
    await client.query('SELECT 1 FROM items WHERE id = $1 FOR UPDATE', [lot.item_id]);
    const { rows: [now] } = await client.query(
      'SELECT coalesce(origin_id, id) AS first_id, unit_cost IS NULL AS empty FROM stock_lots WHERE id = $1', [lot.id]);
    if (!now.empty) throw new CostError(409, '이미 원가가 있는 묶음입니다. 한 번 정한 원가는 바꿀 수 없습니다.');
    await client.query('UPDATE stock_lots SET unit_cost = $2 WHERE coalesce(origin_id, id) = $1 AND unit_cost IS NULL', [now.first_id, cost]);
    await record(client, req, { action: 'lot.fill_cost', resourceType: 'stock_lot', resourceId: lot.id, detail: { item_id: Number(lot.item_id) } });
  });
}
