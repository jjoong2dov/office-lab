// 살펴볼 묶음 (94편): lot_checks, lot_check_contacts 를 읽고 바꾸는 일은 이 파일에만 둔다.
// 어디로 나갔는지는 39편의 lot_uses 와 lot_backs 에 적힌 대로만 읽는다. 묶음을 새로 만들거나 짐작해서 잇지 않는다.
// 어느 묶음까지 볼지는 lotsToCheck 하나가 정한다. 되돌아온 묶음(origin_id)은 처음 묶음과 같은 묶음이다.
// 앱이 아는 것은 같은 묶음에서 나갔다는 기록뿐이다. 연락은 사람이 하고, 남은 것이 나가는 것을 막지 않는다. 원가는 읽지 않는다.
// 누가 볼 수 있는지는 policy.js 의 canSeeLotChecks 다. 기록(audit_events)에 거래처 이름과 적은 글은 넣지 않는다.
// 잠그는 순서는 처음 묶음이나 살펴볼 묶음의 줄 → 사용자다. 시각은 DB 시계다. 업무 오류는 TaskError 다.
import { record } from './audit.js';
import { readTx, withTransaction } from './db.js';
import { employed } from './employed.js';
import { isKey } from './orders.js';
import { canSeeLotChecks } from './policy.js';
import { todayInSeoul } from './stock.js';
import { TaskError, readText } from './tasks.js';

export const REASON_MAX = 200;
export const CONTACT_MAX = 100;
export const CLOSE_MAX = 200;

// fresh 면 화면을 새 submit_key 로 다시 그린다. hidden 이면 있지만 볼 수 없는 것이다.
const fail = (status, message, more = {}) => { throw Object.assign(new TaskError(status, message), more); };
const isId = (v) => /^\d{1,15}$/.test(String(v));
const sum = (list, key) => list.reduce((n, x) => n + x[key], 0);

// ── 규칙 (DB 도 시계도 쓰지 않는다) ─────────────────────
// lots 는 그 품목의 처음 묶음들 [{ id, partner_id, in_on }]. 지금 규칙에서는 고른 묶음 하나뿐이다.
export function lotsToCheck(lots, lotId) {
  return lots.filter((l) => Number(l.id) === Number(lotId)).map((l) => ({ id: l.id, why: 'same' }));
}

// 확인해 볼 거래처 수. 같은 곳은 하나로 세고, 모두 돌아온 출하는 세지 않는다.
export const countPlaces = (shipments) => new Set(shipments.filter((s) => s.kept > 0).map((s) => s.partner_id)).size;

// ── 읽기: 묶음 ──────────────────────────────────
// 한 품목의 처음 묶음들. 산 곳은 입고 → 발주의 거래처다. 입고로 들어온 것이 아니면 null (모름).
const FIRST_LOTS = `
  SELECT l.id::int AS id, to_char(l.in_on, 'YYYY-MM-DD') AS in_on, l.qty, p.partner_id::int AS partner_id, p.partner_name,
         (SELECT c.id::int FROM lot_checks c WHERE c.lot_id = l.id AND c.status = 'open') AS open_check
    FROM stock_lots l JOIN stock_entries e ON e.id = l.entry_id
    LEFT JOIN receipts r ON r.id = e.receipt_id LEFT JOIN purchase_orders p ON p.id = r.purchase_order_id
   WHERE l.origin_id IS NULL AND l.item_id = $1 ORDER BY l.in_on, l.id`;

// 처음 묶음과 거기서 되돌아온 묶음. $1 은 처음 묶음의 번호들이다.
const FAMILY = `family AS (
    SELECT id, warehouse_id, qty, coalesce(origin_id, id) AS first_id FROM stock_lots WHERE id = ANY($1::bigint[]) OR origin_id = ANY($1::bigint[]))`;

// 나간 기록마다 한 줄. back 은 돌아온 것 모두, 그 가운데 discard 는 검수에서 버린 것, pending 은 검수를 기다리는 것이다.
const USES = `
  WITH ${FAMILY},
  used AS (
    SELECT f.first_id, u.entry_id, sum(u.qty)::int AS qty, sum(b.back)::int AS back, sum(b.discard)::int AS discard, sum(b.pending)::int AS pending
      FROM family f JOIN lot_uses u ON u.lot_id = f.id
      CROSS JOIN LATERAL (
        SELECT coalesce(sum(x.qty), 0) AS back, coalesce(sum(c.discard_qty), 0) AS discard,
               coalesce(sum(x.qty) FILTER (WHERE x.why = 'return' AND c.lot_back_id IS NULL), 0) AS pending
          FROM lot_backs x LEFT JOIN lot_back_checks c ON c.lot_back_id = x.id WHERE x.lot_use_id = u.id) b
     GROUP BY f.first_id, u.entry_id)
  SELECT u.first_id::int AS first_id, e.kind, u.qty, u.back, u.discard, u.pending,
         EXISTS (SELECT 1 FROM bundle_build_entries x WHERE x.entry_id = e.id) AS in_bundle,
         s.id::int AS shipment_id, to_char(s.shipped_on, 'YYYY-MM-DD') AS shipped_on, o.id::int AS order_id, o.order_no, o.partner_id::int AS partner_id, o.partner_name
    FROM used u JOIN stock_entries e ON e.id = u.entry_id
    LEFT JOIN shipments s ON s.id = e.shipment_id AND e.kind = 'ship' LEFT JOIN sales_orders o ON o.id = s.order_id
   ORDER BY s.shipped_on, e.id`;

const LEFTS = `
  WITH ${FAMILY}
  SELECT f.first_id::int AS first_id, w.name AS warehouse, sum(f.qty - (SELECT coalesce(sum(u.qty), 0) FROM lot_uses u WHERE u.lot_id = f.id))::int AS qty
    FROM family f JOIN warehouses w ON w.id = f.warehouse_id GROUP BY f.first_id, w.id, w.name ORDER BY w.id`;

// 출하가 아닌 나감의 종류. in 이 나간 것은 들어옴을 되돌린 것이다.
const OTHER_KINDS = { out: 'manual', in: 'undo', receive_cancel: 'undo', count: 'count', correction: 'correction' };

// 처음 묶음마다 어디로 갔는지. Map(묶음 번호 → { shipments, others, netOut, otherOut, warehouses, pending, left }).
// 검수를 기다리는 반품은 창고에 와 있으므로 left 에 넣고, 검수에서 버린 것은 출하가 아닌 나감이다.
async function traceLots(db, lotIds) {
  const { rows: uses } = await db.query(USES, [lotIds]);
  const { rows: lefts } = await db.query(LEFTS, [lotIds]);
  const usesOf = Map.groupBy(uses, (u) => u.first_id);
  const leftsOf = Map.groupBy(lefts, (l) => l.first_id);
  return new Map(lotIds.map((id) => {
    const mine = usesOf.get(id) ?? [];
    const shipments = mine.filter((u) => u.shipment_id !== null).map((u) => ({ ...u, kept: u.qty - u.back }));
    const others = {};
    const addOther = (kind, qty) => { if (qty > 0) others[kind] = (others[kind] ?? 0) + qty; };
    for (const u of mine.filter((x) => x.shipment_id === null)) addOther(u.in_bundle ? 'bundle' : OTHER_KINDS[u.kind] ?? 'etc', u.qty - u.back);
    addOther('discard', sum(shipments, 'discard'));
    const warehouses = (leftsOf.get(id) ?? []).filter((l) => l.qty > 0);
    const pending = sum(shipments, 'pending');
    return [id, {
      shipments, others, netOut: sum(shipments, 'kept'), otherOut: Object.values(others).reduce((a, b) => a + b, 0),
      warehouses, pending, left: sum(warehouses, 'qty') + pending,
    }];
  }));
}

// ── 읽기: 화면 ──────────────────────────────────
const CHECKS = `
  SELECT c.id::int AS id, c.lot_id::int AS lot_id, c.reason, c.status, c.close_note, c.closed_at, c.rev, c.created_at,
         i.id::int AS item_id, i.name AS item_name, i.unit, i.tracks_expiry, to_char(l.in_on, 'YYYY-MM-DD') AS in_on,
         u.display_name AS creator, u.title AS creator_title, cu.display_name AS closer, cu.title AS closer_title,
         (SELECT count(*)::int FROM lot_check_contacts x WHERE x.check_id = c.id) AS contacts
    FROM lot_checks c JOIN stock_lots l ON l.id = c.lot_id JOIN items i ON i.id = l.item_id
    JOIN users u ON u.id = c.created_by LEFT JOIN users cu ON cu.id = c.closed_by`;

// 홈에 나올 것: 내가 올렸고 안 끝난 것
export const listMyLotChecks = async (db, user) => (await db.query(`${CHECKS} WHERE c.created_by = $1 AND c.status = 'open' ORDER BY c.id`, [user.id])).rows;

// 목록 화면: 살펴볼 묶음(안 끝난 것부터, 최근 것부터), 묶음이 있는 품목, 고른 품목(없는 번호면 null)과 그 처음 묶음들.
export async function loadLotChecks(pool, itemId) {
  return readTx(pool, async (db) => {
    const today = await todayInSeoul(db);
    const { rows: checks } = await db.query(`${CHECKS} ORDER BY c.status = 'closed', c.id DESC`);
    const { rows: items } = await db.query('SELECT i.id::int AS id, i.code, i.name FROM items i WHERE EXISTS (SELECT 1 FROM stock_lots l WHERE l.item_id = i.id) ORDER BY i.code');
    const { rows: [item = null] } = isId(itemId) ? await db.query('SELECT id::int AS id, code, name, unit FROM items WHERE id = $1', [itemId]) : { rows: [] };
    const lots = item ? (await db.query(FIRST_LOTS, [item.id])).rows : [];
    const traced = await traceLots(db, lots.map((l) => l.id));
    return { today, checks, items, item, lots: lots.map((l) => ({ ...l, left: traced.get(l.id).left })) };
  });
}

// 살펴볼 묶음 하나에서 볼 묶음들과 간 곳
async function foundOf(db, check) {
  const { rows } = await db.query(FIRST_LOTS, [check.item_id]);
  const wanted = lotsToCheck(rows.map(({ id, partner_id, in_on }) => ({ id, partner_id, in_on })), check.lot_id);
  const traced = await traceLots(db, wanted.map((w) => w.id));
  return wanted.map(({ id, why }) => {
    const lot = { ...rows.find((l) => l.id === id), why, ...traced.get(id) };
    return { ...lot, even: lot.netOut + lot.otherOut + lot.left === lot.qty };
  });
}

// 하나와 찾은 결과, 적은 연락. 없거나 볼 수 없으면 found 가 null 이고, 있는데 볼 수 없으면 hidden 이 true 다.
export async function loadLotCheck(pool, user, id) {
  if (!isId(id)) return { found: null, hidden: false };
  return readTx(pool, async (db) => {
    const { rows: [check] } = await db.query(`${CHECKS} WHERE c.id = $1`, [id]);
    if (!check || !canSeeLotChecks(user)) return { found: null, hidden: Boolean(check) };
    const { rows: contacts } = await db.query(
      `SELECT x.shipment_id::int AS shipment_id, x.note, x.created_at, u.display_name AS actor, u.title AS actor_title
         FROM lot_check_contacts x JOIN users u ON u.id = x.actor_id WHERE x.check_id = $1 ORDER BY x.id`, [id]);
    return { found: { today: await todayInSeoul(db), check, lots: await foundOf(db, check), contacts: Map.groupBy(contacts, (c) => c.shipment_id) }, hidden: false };
  });
}

// 이 묶음의 품목 번호. 없으면 ''. 막힌 화면을 다시 그릴 때 쓴다.
export async function itemOfLot(db, lotId) {
  if (!isId(lotId)) return '';
  return (await db.query('SELECT item_id FROM stock_lots WHERE id = $1', [lotId])).rows[0]?.item_id ?? '';
}

// ── 쓰기 ─────────────────────────────────────
// 저장이 끝날 때까지 퇴사, 부서 이동, 역할 거두기와 섞이지 않게 내 줄을 잠그고 다시 읽는다. 재직 중이 아니면 undefined.
async function lockMe(client, req) {
  await client.query('SELECT 1 FROM users WHERE id = $1 FOR SHARE', [req.user.id]);
  return (await client.query(
    `SELECT u.id::int AS id, d.name AS "departmentName", ARRAY(SELECT role FROM user_roles WHERE user_id = u.id) AS roles
       FROM users u JOIN departments d ON d.id = u.department_id WHERE u.id = $1 AND ${employed('u')}`, [req.user.id])).rows[0];
}

// 처음 묶음 하나를 올리고 번호를 돌려준다. 볼 것은 부르는 쪽이 이미 봤다. 연습 자료도 이것을 쓴다.
export async function addLotCheck(client, { lotId, reason, actorId, submitKey }) {
  return (await client.query(
    'INSERT INTO lot_checks(lot_id, reason, created_by, created_at, submit_key) VALUES ($1, $2, $3, clock_timestamp(), $4) RETURNING id::int AS id',
    [lotId, reason, actorId, submitKey])).rows[0].id;
}

const ONLY = '재고 담당과 경영지원팀만 할 수 있습니다.';

// 묶음을 올리고 번호를 돌려준다. 되돌아온 묶음이면 처음 묶음으로 바꿔 넣는다.
// 차례대로: 볼 수 없으면 403, 이미 쓴 키면 처음 저장한 것, 적은 것이 틀리면 400, 안 끝난 것이 있으면 409.
export async function createLotCheck(pool, { values, req }) {
  const saved = async (db) => {
    if (!isKey(values.submit_key)) return null;
    const { rows: [found] } = await db.query('SELECT id::int AS id, created_by::int AS created_by FROM lot_checks WHERE submit_key = $1', [values.submit_key]);
    if (!found) return null;
    return found.created_by === Number(req.user.id) ? found.id : fail(409, '이 화면의 확인 값은 이미 쓰였습니다. 내용을 확인하고 다시 눌러 주세요.', { fresh: true });
  };
  if (!canSeeLotChecks(req.user)) fail(403, ONLY);
  const before = await saved(pool);
  if (before !== null) return before;
  if (!isKey(values.submit_key)) fail(400, '화면의 확인 값이 없습니다. 내용을 확인하고 다시 눌러 주세요.', { fresh: true });
  const { rows: [lot] } = isId(values.lot_id)   // 처음 묶음이 무엇인지는 바뀌지 않으므로 잠그기 전에 읽어도 된다
    ? await pool.query('SELECT coalesce(origin_id, id) AS first_id FROM stock_lots WHERE id = $1', [values.lot_id]) : { rows: [] };
  if (!lot) fail(400, '살펴볼 묶음을 골라 주세요.');
  const reason = readText(values.reason, { name: '무엇이 이상한지', max: REASON_MAX });
  try {
    return await withTransaction(pool, async (client) => {
      await client.query('SELECT 1 FROM stock_lots WHERE id = $1 FOR NO KEY UPDATE', [lot.first_id]);   // 같은 묶음을 올리는 일은 차례로 한다
      const me = await lockMe(client, req);
      if (!canSeeLotChecks(me)) fail(403, ONLY);
      const first = await saved(client);   // 기다리는 사이에 같은 키가 저장됐을 수 있다
      if (first !== null) return first;
      if ((await client.query(`SELECT 1 FROM lot_checks WHERE lot_id = $1 AND status = 'open'`, [lot.first_id])).rowCount > 0) {
        fail(409, '이미 살펴보는 중인 묶음입니다. 위의 목록에서 열어 주세요.');
      }
      const id = await addLotCheck(client, { lotId: lot.first_id, reason, actorId: me.id, submitKey: values.submit_key });
      await record(client, req, { action: 'lot_check.create', resourceType: 'lot_check', resourceId: id, detail: { lot_id: Number(lot.first_id) } });
      return id;
    });
  } catch (e) {
    // 같은 키가 다른 묶음으로 동시에 왔다. UNIQUE 가 하나만 받았다.
    if (e.code === '23505' && e.constraint === 'lot_checks_submit_key_key') return saved(pool);
    throw e;
  }
}

// 줄을 잠그고 나서 읽는다. 차례대로: 없거나 볼 수 없으면 404, 끝낸 것이면 409.
async function lockCheck(client, { id, req, how }) {
  const { rowCount } = isId(id) ? await client.query(`SELECT 1 FROM lot_checks WHERE id = $1 FOR ${how}`, [id]) : { rowCount: 0 };
  if (rowCount === 0) fail(404, '없는 것입니다.');
  const me = await lockMe(client, req);
  if (!canSeeLotChecks(me)) fail(404, '없는 것입니다.', { hidden: true });
  const { rows: [check] } = await client.query(`${CHECKS} WHERE c.id = $1`, [id]);
  if (check.status !== 'open') fail(409, '이미 끝낸 것입니다. 더 적거나 바꿀 수 없습니다.');
  return { me, check };
}

// 연락한 것을 한 줄 더한다. 더하기끼리는 막지 않도록 FOR SHARE 로 잠근다. 그래서 rev 도 보지 않고 올리지도 않는다.
export async function addContact(pool, { id, values, req }) {
  await withTransaction(pool, async (client) => {
    const { me, check } = await lockCheck(client, { id, req, how: 'SHARE' });
    const shipments = (await foundOf(client, check)).flatMap((l) => l.shipments);
    const shipment = isId(values.shipment_id) ? shipments.find((s) => s.shipment_id === Number(values.shipment_id)) : undefined;
    if (!shipment) fail(400, '찾은 결과에 있는 출하를 골라 주세요.');
    const note = readText(values.note, { name: '연락한 내용', max: CONTACT_MAX });
    await client.query('INSERT INTO lot_check_contacts(check_id, shipment_id, note, actor_id, created_at) VALUES ($1, $2, $3, $4, clock_timestamp())',
      [check.id, shipment.shipment_id, note, me.id]);
    await record(client, req, { action: 'lot_check.contact', resourceType: 'lot_check', resourceId: check.id, detail: { shipment_id: shipment.shipment_id } });
  });
}

export async function closeLotCheck(pool, { id, values, req }) {
  await withTransaction(pool, async (client) => {
    const { me, check } = await lockCheck(client, { id, req, how: 'UPDATE' });
    if (values.rev !== String(check.rev)) fail(409, '저장하지 않았습니다. 이 화면을 연 뒤에 바뀐 것이 있습니다. 지금 상태를 확인하고 다시 눌러 주세요.');
    const note = readText(values.note, { name: '까닭', max: CLOSE_MAX });
    await client.query(`UPDATE lot_checks SET status = 'closed', close_note = $2, closed_by = $3, closed_at = clock_timestamp(), rev = rev + 1 WHERE id = $1`, [check.id, note, me.id]);
    await record(client, req, { action: 'lot_check.close', resourceType: 'lot_check', resourceId: check.id });
  });
}
