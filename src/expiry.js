// 만료일 (81편): lot_expiry 를 읽고 적는 일은 이 파일에 둔다. 입고로 들어온 묶음의 만료일은 DB 트리거가 옮겨 적는다.
// 나가는 차례와 출하할 수 있는지는 DB 함수(lots_left, lots_shippable)가 정한다. 여기서 다시 정렬하거나 거르지 않는다.
// 만료일은 처음 들어온 묶음에 하나다. 되돌아온 묶음은 처음 묶음(first_id)의 것을 읽는다. 원가는 여기서 읽지 않는다.
import { isDay } from './approval-delegation.js';
import { record } from './audit.js';
import { withTransaction } from './db.js';
import { employed } from './employed.js';
import { countInto } from './menu-counts.js';
import { canManageItems } from './policy.js';
import { todayInSeoul } from './stock.js';

export const SOON_DAYS = 30;

// 업무 오류. status 는 응답 코드, message 는 화면에 보여 줄 말이다.
export class ExpiryError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const fail = (status, message) => { throw new ExpiryError(status, message); };
const isId = (v) => /^\d{1,15}$/.test(String(v));

// ── 규칙 ─────────────────────────────────────
// 만료일까지 남은 날. 당일은 0, 지났으면 음수. 날짜는 둘 다 'YYYY-MM-DD' 글자다.
export const daysLeft = (expiresOn, today) => (Date.parse(expiresOn) - Date.parse(today)) / 86_400_000;

// 묶음 하나가 어디에 드는가. DB 도 시계도 쓰지 않는다. 당일은 아직 지난 것이 아니다.
export function expiryState({ expires_on: expiresOn }, today) {
  if (expiresOn === null) return 'unknown';
  const days = daysLeft(expiresOn, today);
  if (days < 0) return 'over';
  return days <= SOON_DAYS ? 'soon' : 'ok';
}

// ── 읽기 ─────────────────────────────────────
// 만료일을 챙기는 품목의 남은 묶음 모두. 만료일이 이른 것부터, 모르는 것은 맨 뒤. 한 품목·창고 안의 차례는 lots_left 의 것이다.
export async function listExpiry(db, today) {
  const { rows } = await db.query(
    `SELECT l.lot_id AS id, i.id AS item_id, i.code, i.name, i.unit, w.id AS warehouse_id, w.name AS warehouse,
            to_char(l.in_on, 'YYYY-MM-DD') AS in_on, l.left_qty, to_char(x.expires_on, 'YYYY-MM-DD') AS expires_on
       FROM items i CROSS JOIN warehouses w CROSS JOIN LATERAL lots_left(i.id, w.id) l LEFT JOIN lot_expiry x ON x.lot_id = l.first_id
      WHERE i.tracks_expiry ORDER BY x.expires_on NULLS LAST, i.code, w.id, l.turn`);
  return rows.map((l) => ({ ...l, state: expiryState(l, today) }));
}

// 출하 칸의 나갈 차례. 챙기는 품목마다 { item_id, lots: 그날 보낼 수 있는 묶음(나갈 차례대로), unknown, over: 출하에서 빠지는 수량 }.
export async function nextLots(db, { itemIds, warehouseId, day }) {
  const { rows: tracked } = await db.query('SELECT id FROM items WHERE id = ANY($1::bigint[]) AND tracks_expiry', [itemIds]);
  return Promise.all(tracked.map(async ({ id }) => {
    const { rows } = await db.query(
      `SELECT l.lot_id AS id, l.left_qty, to_char(x.expires_on, 'YYYY-MM-DD') AS expires_on, s.lot_id IS NOT NULL AS shippable
         FROM lots_left($1, $2) l LEFT JOIN lots_shippable($1, $2, $3::date) s ON s.lot_id = l.lot_id LEFT JOIN lot_expiry x ON x.lot_id = l.first_id
        ORDER BY l.turn`, [id, warehouseId, day]);
    const sum = (list) => list.reduce((n, l) => n + l.left_qty, 0);
    const parked = rows.filter((l) => !l.shippable);
    return {
      item_id: id, lots: rows.filter((l) => l.shippable),
      unknown: sum(parked.filter((l) => l.expires_on === null)), over: sum(parked.filter((l) => l.expires_on !== null)),
    };
  }));
}

// 주문의 출하마다 나간 묶음. Map(출하 번호 → [{ id, name, unit, qty, expires_on }]), 덜어 낸 차례대로.
// 만료일을 챙기는 품목과, 지금은 끈 품목이어도 만료일이 적힌 묶음만이다.
export async function usedLotsOfOrder(db, orderId) {
  const { rows } = await db.query(
    `SELECT s.id AS shipment_id, u.lot_id AS id, e.item_name AS name, i.unit, u.qty, to_char(x.expires_on, 'YYYY-MM-DD') AS expires_on
       FROM shipments s JOIN stock_entries e ON e.shipment_id = s.id AND e.kind = 'ship' JOIN items i ON i.id = e.item_id
       JOIN lot_uses u ON u.entry_id = e.id JOIN stock_lots l ON l.id = u.lot_id LEFT JOIN lot_expiry x ON x.lot_id = coalesce(l.origin_id, l.id)
      WHERE s.order_id = $1 AND (i.tracks_expiry OR x.lot_id IS NOT NULL) ORDER BY u.id`, [orderId]);
  return Map.groupBy(rows, (r) => r.shipment_id);
}

// 메뉴의 숫자: 지난 것과 30일 안의 묶음 수. 화면을 볼 수 있는 사람(재직자 모두)에게 보인다.
export function withExpiry(pool) {
  return async (req, res, next) => {
    if (req.user) {
      await countInto(pool, req, 'expiry', async (db) => (await listExpiry(db, await todayInSeoul(db))).filter((l) => l.state === 'over' || l.state === 'soon').length);
    }
    next();
  };
}

// ── 쓰기 ─────────────────────────────────────
// 트랜잭션 안에서 처음 묶음에 적는다 (연습 자료도 쓴다). 감사 기록은 부르는 쪽이 남긴다.
export async function addLotExpiry(client, { lotId, expiresOn, actorId }) {
  if (!isDay(expiresOn)) fail(400, '만료일은 실제로 있는 날로 적어 주세요.');
  await client.query('INSERT INTO lot_expiry(lot_id, expires_on, set_by) VALUES ($1, $2, $3)', [lotId, expiresOn, actorId]);
}

// 화면에서 온 만료일. 되돌아온 묶음이면 처음 묶음에 적는다. 적은 묶음의 번호(화면의 것)를 돌려준다.
// 차례대로: 없으면 404, 챙기지 않는 품목이거나 이미 적었으면 409, 재고 담당이 아니면 403, 날짜가 틀리면 400.
export async function setLotExpiry(pool, { id, expiresOn, req }) {
  if (!isId(id)) fail(404, '없는 묶음입니다.');
  return withTransaction(pool, async (client) => {
    const { rows: [lot] } = await client.query('SELECT id, coalesce(origin_id, id) AS first_id, item_id FROM stock_lots WHERE id = $1', [id]);
    if (!lot) fail(404, '없는 묶음입니다.');
    const { rows: [item] } = await client.query('SELECT tracks_expiry FROM items WHERE id = $1 FOR UPDATE', [lot.item_id]);
    if (!item.tracks_expiry) fail(409, '만료일을 챙기지 않는 품목입니다. 품목 화면에서 먼저 켜 주세요.');
    if ((await client.query('SELECT 1 FROM lot_expiry WHERE lot_id = $1', [lot.first_id])).rowCount > 0) {
      fail(409, '이미 만료일을 적은 묶음입니다. 적은 만료일은 고칠 수 없습니다.');
    }
    // 줄을 잠근 다음 지금의 역할로 다시 본다. 기다리는 사이에 역할을 거뒀거나 퇴사 처리됐으면 403.
    await client.query('SELECT 1 FROM users WHERE id = $1 FOR SHARE', [req.user.id]);
    const { rows: [me] } = await client.query(
      `SELECT u.id, ARRAY(SELECT role FROM user_roles WHERE user_id = u.id) AS roles FROM users u WHERE u.id = $1 AND ${employed('u')}`, [req.user.id]);
    if (!canManageItems(me)) fail(403, '만료일은 재고 담당만 적을 수 있습니다.');
    await addLotExpiry(client, { lotId: lot.first_id, expiresOn: expiresOn.trim(), actorId: req.user.id });
    await record(client, req, { action: 'lot.expiry', resourceType: 'stock_lot', resourceId: lot.first_id, detail: { item_id: Number(lot.item_id) } });
    return lot.id;
  });
}
