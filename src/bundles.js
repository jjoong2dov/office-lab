// 세트 (80편): bundle_parts, bundle_builds, bundle_build_entries 를 읽고 바꾸는 일은 이 파일에 둔다. 재고 줄은 stock.js 의 addBundleEntries 가 넣는다.
// 세트도 품목 하나다. 만들면 구성품이 나가고(out) 세트가 들어온다(in). 풀면 그 줄마다 반대 줄이 생긴다.
// 몇 세트까지인지는 makeable 하나로 정한다. 화면과 저장이 같이 쓴다. 세트의 원가는 여기서 셈하지 않는다.
// 잠그는 순서는 늘 품목(번호순) → 만든 기록 → 사용자다. 기록(audit_events)에 이름과 까닭은 넣지 않는다.
import { formatDocNo } from './approval-number.js';
import { record } from './audit.js';
import { ClosedMonthError, readTx, withTransaction } from './db.js';
import { employed } from './employed.js';
import { findItem, listWarehouses } from './items.js';
import { isKey } from './orders.js';
import { canManageItems } from './policy.js';
import { StockError, addBundleEntries, checkDay, checkWarehouse, lockItems, stockIn, toQty, todayInSeoul } from './stock.js';
import { TaskError, readText } from './tasks.js';

export const PARTS_MIN = 2;
export const PARTS_MAX = 10;
export const NEED_MAX = 1_000;    // 한 세트에 드는 수량
export const SETS_MAX = 10_000;   // 한 번에 만드는 세트
export const REASON_MAX = 200;
const MAIN_WAREHOUSE = '본사 창고';

// fresh 면 화면을 새 submit_key 로 다시 그린다.
const fail = (status, message, more = {}) => { throw Object.assign(new TaskError(status, message), more); };
// 화면에 말로 보여 줄 오류인가
export const isExpected = (e) => e instanceof TaskError || e instanceof StockError || e instanceof ClosedMonthError;

const isId = (v) => /^\d{1,15}$/.test(String(v));
const num = (n) => n.toLocaleString('ko-KR');

// ── 규칙 ─────────────────────────────────────
// 몇 세트까지 만들 수 있나. DB 도 시계도 쓰지 않는다. parts: [{ code, need, stock, low_at }].
// limits 는 그 수를 정한 품목의 코드이고 받은 순서다. 재고가 음수면 0 으로 본다. low_at 은 아직 보지 않는다.
export function makeable(parts) {
  if (parts.length === 0) return { sets: 0, limits: [] };
  const each = parts.map((p) => Math.floor(Math.max(0, p.stock) / p.need));
  const sets = Math.min(...each);
  return { sets, limits: parts.filter((_, i) => each[i] === sets).map((p) => p.code) };
}

// 화면에 보일 수. 사용 중지한 것이 있으면 재고가 있어도 새로 만들 수 없으므로 0 이고, stopped 에 그 이름이 있다.
function canMake(item, parts) {
  const stopped = [item, ...parts].filter((i) => i.stopped_at !== null);
  if (stopped.length === 0) return { ...makeable(parts), stopped: [] };
  return { sets: 0, limits: parts.filter((p) => p.stopped_at !== null).map((p) => p.code), stopped: stopped.map((i) => i.name) };
}

// ── 읽기 ─────────────────────────────────────
// 세트의 구성품. 코드 순서. bundleId 가 없으면 모든 세트의 것.
async function readParts(db, bundleId = null) {
  return (await db.query(
    `SELECT p.bundle_item_id, i.id, i.code, i.name, i.unit, i.low_at, i.stopped_at, p.qty AS need
       FROM bundle_parts p JOIN items i ON i.id = p.part_item_id
      WHERE $1::bigint IS NULL OR p.bundle_item_id = $1 ORDER BY p.bundle_item_id, i.code`, [bundleId])).rows;
}

const isBundle = async (db, itemId) => (await db.query('SELECT 1 FROM bundle_parts WHERE bundle_item_id = $1 LIMIT 1', [itemId])).rowCount > 0;

// 볼 창고. wanted 가 없으면(undefined) 본사 창고, 없는 창고면 undefined.
function pickWarehouse(warehouses, wanted) {
  if (wanted === undefined) return warehouses.find((w) => w.name === MAIN_WAREHOUSE) ?? warehouses[0];
  return warehouses.find((w) => w.id === wanted);
}

// 모든 세트와 그 창고의 재고, 만들 수 있는 수. 없는 창고면 null. 모두 같은 순간의 값이다.
export async function listBundles(pool, wanted) {
  return readTx(pool, async (db) => {
    const warehouses = await listWarehouses(db);
    const warehouse = pickWarehouse(warehouses, wanted);
    if (!warehouse) return null;
    const { rows: items } = await db.query(
      `SELECT id, code, name, unit, stopped_at FROM items WHERE id IN (SELECT bundle_item_id FROM bundle_parts) ORDER BY stopped_at IS NOT NULL, code`);
    const all = await readParts(db);
    const stock = await stockIn(db, [...items, ...all].map((i) => i.id), warehouse.id);
    const bundles = items.map((item) => {
      const parts = all.filter((p) => p.bundle_item_id === item.id).map((p) => ({ ...p, stock: stock.get(p.id) }));
      return { ...item, stock: stock.get(item.id), parts, can: canMake(item, parts) };
    });
    return { warehouses, warehouse, bundles };
  });
}

// 세트 하나: 구성품, 만들 수 있는 수, 만든 기록(최근 것부터, 모든 창고). 세트가 아니거나 없는 창고면 null.
export async function loadBundle(pool, id, wanted) {
  if (!isId(id)) return null;
  return readTx(pool, async (db) => {
    const item = await findItem(db, id);
    const warehouses = await listWarehouses(db);
    const warehouse = pickWarehouse(warehouses, wanted);
    const found = await readParts(db, id);
    if (!item || found.length === 0 || !warehouse) return null;
    const stock = await stockIn(db, [item.id, ...found.map((p) => p.id)], warehouse.id);
    const parts = found.map((p) => ({ ...p, stock: stock.get(p.id) }));
    const { rows: builds } = await db.query(
      `SELECT b.id, b.build_no, b.warehouse_id, w.name AS warehouse, to_char(b.on_day, 'YYYY-MM-DD') AS on_day, b.sets, u.display_name AS builder,
              to_char(b.created_at AT TIME ZONE 'Asia/Seoul', 'YYYY-MM-DD') AS written_on,
              to_char(b.undone_at AT TIME ZONE 'Asia/Seoul', 'YYYY-MM-DD') AS undone_on, x.display_name AS undoer, b.undo_reason
         FROM bundle_builds b JOIN warehouses w ON w.id = b.warehouse_id JOIN users u ON u.id = b.built_by LEFT JOIN users x ON x.id = b.undone_by
        WHERE b.bundle_item_id = $1 ORDER BY b.id DESC`, [item.id]);
    return { item, stock: stock.get(item.id), parts, can: canMake(item, parts), builds, warehouses, warehouse, today: await todayInSeoul(db) };
  });
}

// 구성을 정하는 화면에서 고를 것. bundles 는 세트가 될 수 있는 품목, parts 는 구성품이 될 수 있는 품목.
export async function bundleChoices(db) {
  const { rows } = await db.query(
    `SELECT i.id, i.code, i.name, i.unit, EXISTS (SELECT 1 FROM bundle_parts WHERE bundle_item_id = i.id) AS is_bundle,
            EXISTS (SELECT 1 FROM bundle_parts WHERE part_item_id = i.id) AS is_part
       FROM items i WHERE i.stopped_at IS NULL AND NOT i.tracks_expiry ORDER BY i.code`);
  return { bundles: rows.filter((i) => !i.is_bundle && !i.is_part), parts: rows.filter((i) => !i.is_bundle) };
}

// 만든 기록 하나가 어느 세트의 어느 창고 것인가. 없으면 null.
export async function placeOfBuild(db, id) {
  if (!isId(id)) return null;
  return (await db.query('SELECT bundle_item_id AS item_id, warehouse_id FROM bundle_builds WHERE id = $1', [id])).rows[0] ?? null;
}

// ── 쓰기 ─────────────────────────────────────
// 줄을 잠근 다음 지금의 역할로 다시 본다. 기다리는 사이에 역할을 거뒀거나 퇴사 처리됐으면 403.
async function lockManager(client, req) {
  await client.query('SELECT 1 FROM users WHERE id = $1 FOR SHARE', [req.user.id]);
  const { rows: [me] } = await client.query(
    `SELECT u.id, ARRAY(SELECT role FROM user_roles WHERE user_id = u.id) AS roles FROM users u WHERE u.id = $1 AND ${employed('u')}`, [req.user.id]);
  if (!canManageItems(me)) fail(403, '세트의 구성을 정하고, 만들고, 푸는 것은 재고 담당만 할 수 있습니다.');
}

// 화면의 열 줄에서 빈 줄을 빼고 규칙을 본다. rows: [{ item, need }] (글자 그대로).
function readRows(rows, bundleId) {
  const parts = [];
  for (const [i, row] of rows.entries()) {
    const [item, need] = [row.item.trim(), row.need.trim()];
    if (item === '' && need === '') continue;
    const at = `${i + 1}번째 줄: `;
    if (!isId(item)) fail(400, `${at}품목을 골라 주세요.`);
    const part = { itemId: String(BigInt(item)), need: toQty(need) };
    if (!(part.need >= 1 && part.need <= NEED_MAX)) fail(400, `${at}한 세트에 드는 수량은 1부터 ${num(NEED_MAX)} 사이의 정수로 적어 주세요.`);
    if (part.itemId === bundleId) fail(400, `${at}세트 자신은 구성에 넣을 수 없습니다.`);
    if (parts.some((p) => p.itemId === part.itemId)) fail(400, `${at}같은 품목이 두 줄에 있습니다. 한 줄로 합쳐 주세요.`);
    parts.push(part);
  }
  if (parts.length < PARTS_MIN || parts.length > PARTS_MAX) fail(400, `구성품은 ${PARTS_MIN}가지에서 ${PARTS_MAX}가지까지 적어 주세요.`);
  return parts;
}

// 구성을 넣는다. 품목은 부르는 쪽이 이미 잠갔다. items 는 lockItems 의 결과, parts 는 [{ itemId, need }].
async function insertParts(client, { bundleId, parts, items }) {
  const itemOf = new Map(items.map((i) => [i.id, i]));
  const all = [bundleId, ...parts.map((p) => p.itemId)].map((id) => itemOf.get(id) ?? fail(400, '없는 품목이 있습니다. 다시 골라 주세요.'));
  const stopped = all.filter((i) => i.stopped_at !== null);
  if (stopped.length > 0) fail(400, `사용 중지한 품목은 쓸 수 없습니다: ${stopped.map((i) => i.name).join(', ')}`);
  const dated = all.filter((i) => i.tracks_expiry);   // 세트로 만들면 만료일이 사라진다 (81편)
  if (dated.length > 0) fail(400, `만료일을 챙기는 품목은 세트나 구성품이 될 수 없습니다: ${dated.map((i) => i.name).join(', ')}`);
  if ((await client.query('SELECT 1 FROM bundle_parts WHERE part_item_id = $1 LIMIT 1', [bundleId])).rowCount > 0) {
    fail(400, `${all[0].name}: 이미 다른 세트의 구성품이라 세트가 될 수 없습니다.`);
  }
  const { rows: nested } = await client.query('SELECT DISTINCT bundle_item_id AS id FROM bundle_parts WHERE bundle_item_id = ANY($1::bigint[])', [parts.map((p) => p.itemId)]);
  if (nested.length > 0) fail(400, `세트는 다른 세트의 구성품이 될 수 없습니다: ${nested.map((n) => itemOf.get(n.id).name).join(', ')}`);
  // 문장 하나로 모두 넣는다. DB 의 트리거가 그렇게 들어온 것만 받는다.
  await client.query('INSERT INTO bundle_parts(bundle_item_id, part_item_id, qty) SELECT $1, * FROM unnest($2::bigint[], $3::int[])',
    [bundleId, parts.map((p) => p.itemId), parts.map((p) => p.need)]);
}

// 트랜잭션 안에서 구성을 정한다 (연습 자료가 쓴다). 감사 기록은 남기지 않는다.
export async function addBundle(client, { bundleId, parts }) {
  await insertParts(client, { bundleId, parts, items: await lockItems(client, [bundleId, ...parts.map((p) => p.itemId)]) });
}

// 화면에서 온 구성. 세트가 된 품목의 번호를 돌려준다. 차례대로: 이미 구성이 있으면 409, 재고 담당이 아니면 403, 틀린 값이면 400.
export async function createBundle(pool, { item, rows, req }) {
  const bundleId = isId(item.trim()) ? String(BigInt(item.trim())) : null;
  return withTransaction(pool, async (client) => {
    const items = await lockItems(client, [bundleId, ...rows.map((r) => r.item.trim())].filter((id) => id !== null && isId(id)));
    if (bundleId !== null && await isBundle(client, bundleId)) fail(409, '이미 구성을 정한 세트입니다. 구성은 바꿀 수 없습니다. 속이 달라지면 새 품목으로 새 세트를 만들어 주세요.');
    await lockManager(client, req);
    if (bundleId === null) fail(400, '세트가 될 품목을 골라 주세요.');
    await insertParts(client, { bundleId, parts: readRows(rows, bundleId), items });
    await record(client, req, { action: 'bundle.create', resourceType: 'bundle', resourceId: bundleId });
    return bundleId;
  });
}

// 다음 번호. 되돌려지면 번호도 되돌려진다. 연도는 주문번호처럼 적은 날짜(on_day)의 것이다.
async function nextBuildNo(client, onDay) {
  const year = onDay.slice(0, 4);
  const { rows: [{ last_no: seq }] } = await client.query(
    `INSERT INTO bundle_build_counters(year, last_no) VALUES ($1, 1)
     ON CONFLICT (year) DO UPDATE SET last_no = bundle_build_counters.last_no + 1 RETURNING last_no`, [Number(year)]);
  return formatDocNo({ code: 'B', year, seq });
}

async function linkEntries(client, { buildId, entryIds, undo }) {
  await client.query('INSERT INTO bundle_build_entries(build_id, entry_id, undo) SELECT $1, x, $3 FROM unnest($2::bigint[]) AS x', [buildId, entryIds, undo]);
}

// 세트를 만든다. 보여 줄 곳 { item_id, warehouse_id } 를 돌려준다. 하나라도 모자라면 아무것도 남지 않는다.
// 같은 사람이 같은 submit_key 를 또 보내면 다른 것은 보지 않고 처음 저장한 것의 곳이다.
export async function buildSets(pool, { bundleId, values, req }) {
  const saved = async (db) => {
    if (!isKey(values.submit_key)) return null;
    const { rows: [found] } = await db.query('SELECT bundle_item_id AS item_id, warehouse_id, built_by FROM bundle_builds WHERE submit_key = $1', [values.submit_key]);
    if (!found) return null;
    return Number(found.built_by) === Number(req.user.id) ? found : fail(409, '이 화면의 확인 값은 이미 쓰였습니다. 내용을 확인하고 다시 눌러 주세요.', { fresh: true });
  };
  const before = await saved(pool);
  if (before) return before;
  if (!isId(bundleId)) fail(404, '없는 세트입니다.');

  try {
    return await withTransaction(pool, async (client) => {
      const needs = await readParts(client, bundleId);   // 구성은 바뀌지 않으므로 잠그기 전에 읽는다
      if (needs.length === 0) fail(404, '없는 세트입니다.');
      const items = new Map((await lockItems(client, [bundleId, ...needs.map((p) => p.id)])).map((i) => [i.id, i]));
      const again = await saved(client);   // 같은 키가 동시에 와서 앞의 것을 기다렸다
      if (again) return again;

      const bundle = items.get(needs[0].bundle_item_id);
      const stopped = [...items.values()].filter((i) => i.stopped_at !== null);
      if (stopped.length > 0) fail(409, `사용 중지한 품목이 있어 새로 만들 수 없습니다: ${stopped.map((i) => i.name).join(', ')}`);
      await lockManager(client, req);
      if (!isKey(values.submit_key)) fail(400, '화면의 확인 값이 없습니다. 내용을 확인하고 다시 눌러 주세요.', { fresh: true });
      const { warehouse: warehouseId, on: onDay } = values;
      await checkWarehouse(client, warehouseId);
      await checkDay(client, onDay);
      const sets = toQty(values.sets);
      if (!(sets >= 1 && sets <= SETS_MAX)) fail(400, `몇 세트인지는 1부터 ${num(SETS_MAX)} 사이의 정수로 적어 주세요.`);

      const stock = await stockIn(client, needs.map((p) => p.id), warehouseId);
      const parts = needs.map((p) => ({ ...items.get(p.id), need: p.need, stock: stock.get(p.id) }));
      refuseShort(parts, sets);

      const buildNo = await nextBuildNo(client, onDay);
      const { rows: [{ id }] } = await client.query(
        `INSERT INTO bundle_builds(build_no, bundle_item_id, warehouse_id, on_day, sets, built_by, submit_key)
         VALUES ($1, $2, $3, $4::date, $5, $6, $7) RETURNING id`, [buildNo, bundle.id, warehouseId, onDay, sets, req.user.id, values.submit_key]);
      const entryIds = await addBundleEntries(client, {
        warehouseId, onDay, actorId: req.user.id, note: `세트 만들기 ${buildNo}`,
        lines: [...parts.map((p) => ({ item: p, kind: 'out', qty: -p.need * sets })), { item: bundle, kind: 'in', qty: sets }],
      });
      await linkEntries(client, { buildId: id, entryIds, undo: false });
      await record(client, req, { action: 'bundle.build', resourceType: 'bundle_build', resourceId: id, detail: { item_id: Number(bundle.id), sets } });
      return { item_id: bundle.id, warehouse_id: warehouseId };
    });
  } catch (e) {
    // 같은 키가 다른 세트로 동시에 왔다. UNIQUE 가 하나만 받았고, 이쪽은 번호까지 되돌려졌다.
    if (e.code === '23505' && e.constraint === 'bundle_builds_submit_key_key') return saved(pool);
    throw e;
  }
}

// makeable 이 되지 않는다고 하면 모자란 품목과 수량을 모두 알린다.
function refuseShort(parts, sets) {
  const { sets: most } = makeable(parts);
  if (sets <= most) return;
  const short = parts.map((p) => ({ ...p, want: p.need * sets, have: Math.max(0, p.stock) })).filter((p) => p.want > p.have)
    .map((p) => `${p.name}(${p.code}): ${num(p.want)}${p.unit} 있어야 하는데 ${num(p.have)}${p.unit} 있습니다. ${num(p.want - p.have)}${p.unit} 모자랍니다.`);
  fail(409, `${short.join(' ')} 이 창고에서는 지금 ${num(most)}세트까지 만들 수 있습니다. 아무것도 적지 않았습니다.`);
}

// 만든 묶음 전체를 푼다. 날짜는 오늘이다. 보여 줄 곳 { item_id, warehouse_id } 를 돌려준다.
// 차례대로: 없으면 404, 이미 풀었거나 남은 세트가 모자라면 409, 재고 담당이 아니면 403, 까닭이 틀리면 400. 사용 중지한 품목도 풀 수 있다.
export async function undoBuild(pool, { id, reason, req }) {
  return withTransaction(pool, async (client) => {
    const place = await placeOfBuild(client, id) ?? fail(404, '없는 기록입니다.');
    const parts = await readParts(client, place.item_id);
    const items = new Map((await lockItems(client, [place.item_id, ...parts.map((p) => p.id)])).map((i) => [i.id, i]));
    const { rows: [build] } = await client.query('SELECT id, build_no, sets, undone_at FROM bundle_builds WHERE id = $1 FOR UPDATE', [id]);
    if (build.undone_at !== null) fail(409, '이미 푼 것입니다. 두 번 풀 수 없습니다.');
    const bundle = items.get(place.item_id);
    const left = (await stockIn(client, [bundle.id], place.warehouse_id)).get(bundle.id);
    if (left < build.sets) {
      fail(409, `${build.build_no} 는 ${num(build.sets)}세트인데 그 창고에 ${num(left)}세트만 남아 있습니다. ${num(build.sets - left)}세트 모자라 풀 수 없습니다. 일부만 풀 수는 없습니다.`);
    }
    await lockManager(client, req);
    const text = readText(reason, { name: '까닭', max: REASON_MAX });

    const { rows: made } = await client.query(
      `SELECT e.id, e.item_id, e.kind, e.qty FROM bundle_build_entries x JOIN stock_entries e ON e.id = x.entry_id WHERE x.build_id = $1 AND NOT x.undo ORDER BY e.id`, [id]);
    const entryIds = await addBundleEntries(client, {
      warehouseId: place.warehouse_id, onDay: await todayInSeoul(client), actorId: req.user.id, note: `세트 풀기 ${build.build_no}`,
      lines: made.map((e) => ({ item: items.get(e.item_id), kind: e.kind, qty: -e.qty, reversesId: e.id })),
    });
    await client.query('UPDATE bundle_builds SET undone_at = clock_timestamp(), undone_by = $2, undo_reason = $3 WHERE id = $1', [id, req.user.id, text]);
    await linkEntries(client, { buildId: id, entryIds, undo: true });
    await record(client, req, { action: 'bundle.undo', resourceType: 'bundle_build', resourceId: id });
    return place;
  });
}
