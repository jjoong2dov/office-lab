// 품목·창고·거래처·재고 기록: 이 표들을 읽고 바꾸는 일은 이 파일에만 둔다.
// 지금 수량은 저장하지 않는다. 언제나 stock_entries 의 합이다.
import { isDay } from './approval-delegation.js';
import { record } from './audit.js';
import { withTransaction } from './db.js';

export const CODE_PATTERN = '[A-Z0-9-]{2,20}';
export const NAME_MAX = 60;
export const UNIT_MAX = 10;
export const QTY_MAX = 9_999_999;   // 한 번에 넣을 수 있는 수량
export const PARTNER_KINDS = { customer: '고객', supplier: '공급처', both: '고객·공급처' };
export const ENTRY_KINDS = { opening: '처음 재고' };

// 업무 오류. status 는 응답 코드, message 는 화면에 보여 줄 말이다.
export class ItemError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const fail = (status, message) => { throw new ItemError(status, message); };

// 화면과 주소에서 온 번호. 숫자가 아니면 null.
const toId = (v) => (/^\d{1,15}$/.test(String(v)) ? String(v) : null);

export async function todayInSeoul(db) {
  return (await db.query(`SELECT to_char(clock_timestamp() AT TIME ZONE 'Asia/Seoul', 'YYYY-MM-DD') AS d`)).rows[0].d;
}

// ── 거래가 있는가 ─────────────────────────────
// 지울 수 있는지, 코드·단위를 바꿀 수 있는지는 이 두 함수로만 묻는다.
export async function itemHasHistory(db, itemId) {
  return (await db.query('SELECT EXISTS (SELECT 1 FROM stock_entries WHERE item_id = $1) AS yes', [itemId])).rows[0].yes;
}

// 거래처의 거래는 27편부터 생긴다. 지금은 거래를 담는 표가 없어 언제나 false 다.
export async function partnerHasHistory(db, partnerId) {   // eslint-disable-line no-unused-vars
  return false;
}

// ── 읽기 ─────────────────────────────────────
// 새 거래에서 고를 수 있는 품목. 고르는 칸은 모두 이 함수를 쓴다.
export async function selectableItems(db) {
  return (await db.query('SELECT id, code, name, unit FROM items WHERE stopped_at IS NULL ORDER BY code')).rows;
}

export async function listWarehouses(db) {
  return (await db.query('SELECT id, name FROM warehouses ORDER BY id')).rows;
}

// 이름이나 코드에 q 가 든 품목. 사용 중지한 것은 맨 아래. stock 은 { 창고 번호: 수량 } 이고, 기록이 없는 창고는 없다.
export async function listItems(db, q = '') {
  const { rows } = await db.query(
    `SELECT i.id, i.code, i.name, i.unit, i.stopped_at,
            (SELECT coalesce(jsonb_object_agg(s.warehouse_id, s.qty), '{}')
               FROM (SELECT warehouse_id, sum(qty) AS qty FROM stock_entries WHERE item_id = i.id GROUP BY warehouse_id) s) AS stock
       FROM items i
      WHERE strpos(lower(i.name), lower($1)) > 0 OR strpos(lower(i.code), lower($1)) > 0
      ORDER BY i.stopped_at IS NOT NULL, i.code`, [q]);
  return rows;
}

export async function findItem(db, id) {
  if (toId(id) === null) return null;
  return (await db.query('SELECT id, code, name, unit, stopped_at FROM items WHERE id = $1', [id])).rows[0] ?? null;
}

// 품목의 재고 기록. 최근 날짜부터.
export async function itemEntries(db, itemId) {
  const { rows } = await db.query(
    `SELECT e.id, to_char(e.on_day, 'YYYY-MM-DD') AS on_day, e.warehouse_id, w.name AS warehouse, e.kind, e.qty, e.item_name
       FROM stock_entries e JOIN warehouses w ON w.id = e.warehouse_id
      WHERE e.item_id = $1 ORDER BY e.on_day DESC, e.id DESC`, [itemId]);
  return rows;
}

export async function listPartners(db, q = '') {
  const { rows } = await db.query(
    `SELECT id, name, kind, stopped_at FROM partners WHERE strpos(lower(name), lower($1)) > 0
      ORDER BY stopped_at IS NOT NULL, name`, [q]);
  return Promise.all(rows.map(async (p) => ({ ...p, hasHistory: await partnerHasHistory(db, p.id) })));
}

export async function findPartner(db, id) {
  if (toId(id) === null) return null;
  return (await db.query('SELECT id, name, kind, stopped_at FROM partners WHERE id = $1', [id])).rows[0] ?? null;
}

// ── 만들기·고치기 ─────────────────────────────
function checkText(label, value, max) {
  const text = value.trim();
  if (text === '' || [...text].length > max) fail(400, `${label}은 1자에서 ${max}자 사이로 적어 주세요.`);
  if (/\p{Cc}/u.test(text)) fail(400, `${label}에 쓸 수 없는 글자가 있습니다. 한 줄로 적어 주세요.`);
  return text;
}

// 품목과 거래처에서 다른 것. check 는 값의 규칙을 보고 저장할 값을 돌려준다. locked 는 거래가 있으면 못 바꾸는 칸이다.
const TYPES = {
  item: {
    table: 'items', columns: ['code', 'name', 'unit'], locked: ['code', 'unit'], hasHistory: itemHasHistory,
    duplicate: '이미 있는 코드입니다.',
    lockedMessage: '거래가 있는 품목의 코드와 단위는 바꿀 수 없습니다. 다른 코드나 단위가 필요하면 새 품목을 만들어 주세요.',
    deleteMessage: '거래가 있는 품목은 지울 수 없습니다. 더 쓰지 않으면 사용 중지해 주세요.',
    check({ code, name, unit }) {
      if (!new RegExp(`^${CODE_PATTERN}$`).test(code.trim())) fail(400, '코드는 영문 대문자, 숫자, - 로 2자에서 20자 사이로 적어 주세요.');
      return { code: code.trim(), name: checkText('이름', name, NAME_MAX), unit: checkText('단위 이름', unit, UNIT_MAX) };
    },
  },
  partner: {
    table: 'partners', columns: ['name', 'kind'], locked: [], hasHistory: partnerHasHistory,
    duplicate: '이미 있는 거래처 이름입니다.',
    deleteMessage: '거래가 있는 거래처는 지울 수 없습니다. 더 쓰지 않으면 사용 중지해 주세요.',
    check({ name, kind }) {
      if (!Object.hasOwn(PARTNER_KINDS, kind)) fail(400, '거래처의 종류를 골라 주세요.');
      return { name: checkText('이름', name, NAME_MAX), kind };
    },
  },
};

// 같은 코드·이름(UNIQUE)이면 409. 동시에 와도 DB 가 정한다.
async function refuseDuplicate(type, work) {
  try {
    return await work();
  } catch (e) {
    if (e.code === '23505') fail(409, TYPES[type].duplicate);
    throw e;
  }
}

// 줄을 잠그고 읽는다. 거래를 넣는 쪽은 같은 줄에 FOR SHARE 를 걸므로 둘은 차례로 일어난다.
async function lockRow(client, type, id) {
  const { table, columns } = TYPES[type];
  const { rows: [row] } = await client.query(`SELECT id, ${columns.join(', ')} FROM ${table} WHERE id = $1 FOR UPDATE`, [id]);
  return row ?? fail(404, '찾을 수 없습니다.');
}

// 만들고 번호를 돌려준다. type 은 'item' 이나 'partner'.
export async function create(pool, type, { values, req }) {
  const { table, columns, check } = TYPES[type];
  const clean = check(values);
  return refuseDuplicate(type, () => withTransaction(pool, async (client) => {
    const { rows: [made] } = await client.query(
      `INSERT INTO ${table}(${columns.join(', ')}) VALUES (${columns.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING id`,
      columns.map((c) => clean[c]));
    await record(client, req, { action: `${type}.create`, resourceType: type, resourceId: made.id });
    return made.id;
  }));
}

// 고친다. 바뀐 칸이 없으면 아무것도 하지 않고 기록도 남기지 않는다.
export async function update(pool, type, { id, values, req }) {
  const { table, columns, locked, hasHistory, check, lockedMessage } = TYPES[type];
  const clean = check(values);
  await refuseDuplicate(type, () => withTransaction(pool, async (client) => {
    const row = await lockRow(client, type, id);
    const fields = columns.filter((c) => clean[c] !== row[c]);
    if (fields.length === 0) return;
    if (fields.some((c) => locked.includes(c)) && await hasHistory(client, id)) fail(409, lockedMessage);
    await client.query(
      `UPDATE ${table} SET ${columns.map((c, i) => `${c} = $${i + 2}`).join(', ')} WHERE id = $1`,
      [id, ...columns.map((c) => clean[c])]);
    await record(client, req, { action: `${type}.update`, resourceType: type, resourceId: id, detail: { fields } });
  }));
}

// 사용 중지(stopped = true)와 다시 사용. 이미 그 상태면 아무것도 하지 않고 기록도 남기지 않는다.
export async function setStopped(pool, type, { id, stopped, req }) {
  await withTransaction(pool, async (client) => {
    const { rowCount } = await client.query(
      `UPDATE ${TYPES[type].table} SET stopped_at = CASE WHEN $2 THEN now() END WHERE id = $1 AND (stopped_at IS NOT NULL) <> $2::boolean`,
      [id, stopped]);
    if (rowCount > 0) await record(client, req, { action: `${type}.${stopped ? 'stop' : 'resume'}`, resourceType: type, resourceId: id });
  });
}

// 지운다. 거래가 있으면 409. 먼저 읽어 본 것이 틀려도 외래 키(23503)가 마지막에 막는다.
export async function remove(pool, type, { id, req }) {
  const { table, hasHistory, deleteMessage } = TYPES[type];
  try {
    await withTransaction(pool, async (client) => {
      await lockRow(client, type, id);
      if (await hasHistory(client, id)) fail(409, deleteMessage);
      await client.query(`DELETE FROM ${table} WHERE id = $1`, [id]);
      await record(client, req, { action: `${type}.delete`, resourceType: type, resourceId: id });
    });
  } catch (e) {
    if (e.code === '23503') fail(409, deleteMessage);
    throw e;
  }
}

// ── 처음 재고 ─────────────────────────────────
// 품목·창고마다 한 번. 이미 있는지는 읽어 보지 않고 부분 UNIQUE(stock_entries_one_opening)에 맡긴다.
export async function addOpening(pool, { values, req }) {
  const { item, warehouse, on } = values;
  const qty = values.qty.trim();
  if (toId(item) === null) fail(400, '품목을 골라 주세요.');
  if (toId(warehouse) === null) fail(400, '창고를 골라 주세요.');
  if (!/^\d{1,10}$/.test(qty) || Number(qty) > QTY_MAX) fail(400, `수량은 0부터 ${QTY_MAX.toLocaleString('ko-KR')} 사이의 정수로 적어 주세요.`);
  if (!isDay(on)) fail(400, '날짜는 실제로 있는 날로 적어 주세요.');
  try {
    await withTransaction(pool, async (client) => {
      if (on > await todayInSeoul(client)) fail(400, '앞으로 올 날은 적을 수 없습니다.');
      // 품목 줄을 잠근다. 이 거래가 끝날 때까지 사용 중지·이름 바꾸기·지우기가 기다린다.
      const { rows: [found] } = await client.query('SELECT name, stopped_at FROM items WHERE id = $1 FOR SHARE', [item]);
      if (!found) fail(400, '품목을 골라 주세요.');
      if (found.stopped_at !== null) fail(409, '사용 중지한 품목입니다. 새 거래에 쓸 수 없습니다.');
      if ((await client.query('SELECT 1 FROM warehouses WHERE id = $1', [warehouse])).rowCount === 0) fail(400, '창고를 골라 주세요.');
      const { rows: [made] } = await client.query(
        `INSERT INTO stock_entries(item_id, warehouse_id, kind, qty, on_day, item_name, actor_id)
         VALUES ($1, $2, 'opening', $3, $4, $5, $6) RETURNING id`, [item, warehouse, Number(qty), on, found.name, req.user.id]);
      await record(client, req, {
        action: 'stock.opening', resourceType: 'stock_entry', resourceId: made.id,
        detail: { item_id: Number(item), warehouse_id: Number(warehouse) },
      });
    });
  } catch (e) {
    if (e.code === '23505') fail(409, '이 품목은 그 창고에 처음 재고를 이미 넣었습니다. 처음 재고는 한 번만 넣고, 고칠 수 없습니다.');
    throw e;
  }
}
