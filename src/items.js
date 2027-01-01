// 품목·창고·거래처: 이 표들을 바꾸는 일은 이 파일에만 둔다. 재고 기록은 stock.js 에 있다.
import { record } from './audit.js';
import { withTransaction } from './db.js';
import { QTY_MAX, itemHasHistory, stockByItem } from './stock.js';

export const CODE_PATTERN = '[A-Z0-9-]{2,20}';
export const NAME_MAX = 60;
export const UNIT_MAX = 10;
export const PARTNER_KINDS = { customer: '고객', supplier: '공급처', both: '고객·공급처' };

// 업무 오류. status 는 응답 코드, message 는 화면에 보여 줄 말이다.
export class ItemError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const fail = (status, message) => { throw new ItemError(status, message); };

// 화면과 주소에서 온 번호. 숫자가 아니면 null.
const toId = (v) => (/^\d{1,15}$/.test(String(v)) ? String(v) : null);

// ── 거래가 있는가 ─────────────────────────────
// 품목은 stock.js 의 itemHasHistory 로, 거래처는 이 함수로만 묻는다.
// 거래처의 거래는 주문과 발주, 받을 돈, 입금, 확정한 잔액표, 연락 기록(37편과 66편), 공급처의 명세서, 견적, 고객 문의, 약속한 값(77편), 계좌가 바뀌었다는 연락(95편)이다. 취소한 주문과 마무리한 발주도 거래로 본다.
export async function partnerHasHistory(db, partnerId) {
  return (await db.query(
    `SELECT EXISTS (SELECT 1 FROM sales_orders WHERE partner_id = $1)
         OR EXISTS (SELECT 1 FROM purchase_orders WHERE partner_id = $1)
         OR EXISTS (SELECT 1 FROM dues WHERE partner_id = $1)
         OR EXISTS (SELECT 1 FROM payments_in WHERE partner_id = $1)
         OR EXISTS (SELECT 1 FROM partner_statements WHERE partner_id = $1)
         OR EXISTS (SELECT 1 FROM partner_contacts WHERE partner_id = $1)
         OR EXISTS (SELECT 1 FROM partner_logs WHERE partner_id = $1)
         OR EXISTS (SELECT 1 FROM vendor_bills WHERE partner_id = $1)
         OR EXISTS (SELECT 1 FROM quotes WHERE partner_id = $1)
         OR EXISTS (SELECT 1 FROM inquiries WHERE partner_id = $1)
         OR EXISTS (SELECT 1 FROM partner_prices WHERE partner_id = $1)
         OR EXISTS (SELECT 1 FROM account_changes WHERE partner_id = $1) AS yes`, [partnerId])).rows[0].yes;
}

// ── 읽기 ─────────────────────────────────────
// 새 거래에서 고를 수 있는 품목. 고르는 칸은 모두 이 함수를 쓴다.
export async function selectableItems(db) {
  return (await db.query('SELECT id, code, name, unit FROM items WHERE stopped_at IS NULL ORDER BY code')).rows;
}

export async function listWarehouses(db) {
  return (await db.query('SELECT id, name FROM warehouses ORDER BY id')).rows;
}

// 이름이나 코드에 q 가 든 품목. 사용 중지한 것은 맨 아래.
// low_at 은 부족 기준, fill_to 는 채울 수량(없으면 null), stock 은 { 창고 번호: 수량 } 이고 기록이 없는 창고는 없다.
export async function listItems(db, q = '') {
  const { rows } = await db.query(
    `SELECT id, code, name, unit, low_at, fill_to, stopped_at FROM items
      WHERE strpos(lower(name), lower($1)) > 0 OR strpos(lower(code), lower($1)) > 0
      ORDER BY stopped_at IS NOT NULL, code`, [q]);
  const stock = await stockByItem(db);
  return rows.map((i) => ({ ...i, stock: stock.get(i.id) ?? {} }));
}

export async function findItem(db, id) {
  if (toId(id) === null) return null;
  return (await db.query('SELECT id, code, name, unit, low_at, fill_to, tracks_expiry, stopped_at FROM items WHERE id = $1', [id])).rows[0] ?? null;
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

// 부족 기준. 칸이 오지 않았으면 undefined(그대로 둔다), 비웠으면 null(알리지 않는다).
function checkLowAt(value) {
  if (value === undefined) return undefined;
  const text = value.trim();
  if (text === '') return null;
  if (!/^\d{1,10}$/.test(text) || Number(text) > QTY_MAX) fail(400, `부족 기준은 0부터 ${QTY_MAX.toLocaleString('ko-KR')} 사이의 정수로 적거나 비워 주세요.`);
  return Number(text);
}

// 채울 수량 (79편). 다시 주문할 때 여기까지 채운다. 칸이 오지 않았으면 undefined(그대로 둔다), 비웠으면 null.
function checkFillTo(value) {
  if (value === undefined) return undefined;
  const text = value.trim();
  if (text === '') return null;
  if (!/^\d{1,10}$/.test(text) || Number(text) < 1 || Number(text) > QTY_MAX) fail(400, `채울 수량은 1부터 ${QTY_MAX.toLocaleString('ko-KR')} 사이의 정수로 적거나 비워 주세요.`);
  return Number(text);
}

// 부족 기준과 채울 수량의 짝. 하나만 고쳐도 저장된 다른 하나와 견준다. DB 의 CHECK 와 같은 규칙이다.
function checkLevels({ low_at: lowAt, fill_to: fillTo }) {
  if (fillTo === null) return;
  if (lowAt === null) fail(400, '채울 수량은 부족 기준이 있어야 적을 수 있습니다. 부족 기준을 적거나 채울 수량도 비워 주세요.');
  if (fillTo <= lowAt) fail(400, `채울 수량(${fillTo.toLocaleString('ko-KR')})은 부족 기준(${lowAt.toLocaleString('ko-KR')})보다 커야 합니다.`);
}

// 품목 화면을 연 때의 두 수. 고치기 폼의 숨은 칸(levels)으로 갔다가 돌아온다. 그사이 바뀌었으면 옛 값으로 덮지 않는다.
export const levelsOf = (item) => `${item.low_at ?? ''}/${item.fill_to ?? ''}`;

// 만료일을 챙김 (81편). 켜면 '1' 이 오고, 끄면 칸이 화면에 있었다는 shown 만 온다. 둘 다 없으면 undefined(그대로 둔다).
function checkTracks({ tracks_expiry: tracks, tracks_expiry_shown: shown }) {
  if (tracks !== undefined && tracks !== '1') fail(400, '만료일을 챙김 칸의 값이 틀렸습니다. 품목 화면을 다시 열어 주세요.');
  if (tracks === '1') return true;
  return shown === '1' ? false : undefined;
}

// 만료일 챙기기를 켜거나 끌 수 있는가. 품목 줄을 잠근 다음에 부른다. DB 트리거(items_expiry_guard)와 같은 규칙이다.
async function checkTracksChange(client, { row, values, tracks }) {
  // 화면을 연 뒤에 다른 사람이 바꿨으면 옛 값으로 덮지 않는다
  if (values.tracks_expiry_was !== undefined && values.tracks_expiry_was !== (row.tracks_expiry ? '1' : '0')) {
    fail(409, '그사이 다른 사람이 만료일을 챙김을 바꿨습니다. 품목 화면을 다시 열어 지금 값을 확인하고 고쳐 주세요.');
  }
  if (tracks) {
    if ((await client.query('SELECT 1 FROM bundle_parts WHERE bundle_item_id = $1 OR part_item_id = $1 LIMIT 1', [row.id])).rowCount > 0) {
      fail(400, '세트와 세트의 구성품은 만료일을 챙길 수 없습니다. 세트로 만들면 낱개의 만료일이 사라집니다.');
    }
  } else if ((await client.query('SELECT 1 FROM stock_entries WHERE item_id = $1 GROUP BY warehouse_id HAVING sum(qty) <> 0 LIMIT 1', [row.id])).rowCount > 0) {
    fail(409, '남은 재고가 있으면 만료일 챙기기를 끌 수 없습니다. 끄면 만료일이 지난 것도 나가게 됩니다.');
  }
}

// 품목과 거래처에서 다른 것. check 는 값의 규칙을 보고 저장할 값을 돌려준다. locked 는 거래가 있으면 못 바꾸는 칸이다.
// checkRow(고친 뒤의 줄, { row: 잠그고 읽은 지금 줄, values, client }) 는 고칠 때 줄을 잠근 다음에 본다.
const TYPES = {
  item: {
    table: 'items', columns: ['code', 'name', 'unit', 'low_at', 'fill_to', 'tracks_expiry'], locked: ['code', 'unit'], hasHistory: itemHasHistory,
    duplicate: '이미 있는 코드입니다.',
    lockedMessage: '거래가 있는 품목의 코드와 단위는 바꿀 수 없습니다. 다른 코드나 단위가 필요하면 새 품목을 만들어 주세요.',
    deleteMessage: '거래가 있는 품목은 지울 수 없습니다. 더 쓰지 않으면 사용 중지해 주세요.',
    check({ code, name, unit, low_at: lowAt, fill_to: fillTo, ...rest }) {
      if (!new RegExp(`^${CODE_PATTERN}$`).test(code.trim())) fail(400, '코드는 영문 대문자, 숫자, - 로 2자에서 20자 사이로 적어 주세요.');
      return { code: code.trim(), name: checkText('이름', name, NAME_MAX), unit: checkText('단위 이름', unit, UNIT_MAX), low_at: checkLowAt(lowAt), fill_to: checkFillTo(fillTo), tracks_expiry: checkTracks(rest) };
    },
    async checkRow(next, { row, values, client }) {
      if (values.levels !== undefined && values.levels !== levelsOf(row)) fail(409, '그사이 다른 사람이 부족 기준이나 채울 수량을 바꿨습니다. 품목 화면을 다시 열어 지금 값을 확인하고 고쳐 주세요.');
      checkLevels(next);
      if (next.tracks_expiry !== row.tracks_expiry) await checkTracksChange(client, { row, values, tracks: next.tracks_expiry });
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
  const { table, check } = TYPES[type];
  const clean = check(values);
  const columns = TYPES[type].columns.filter((c) => clean[c] !== undefined);   // 오지 않은 칸은 DB 의 처음 값이 된다
  return refuseDuplicate(type, () => withTransaction(pool, async (client) => {
    const { rows: [made] } = await client.query(
      `INSERT INTO ${table}(${columns.join(', ')}) VALUES (${columns.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING id`,
      columns.map((c) => clean[c]));
    await record(client, req, { action: `${type}.create`, resourceType: type, resourceId: made.id });
    return made.id;
  }));
}

// 고친다. 값이 undefined 인 칸은 그대로 둔다. 바뀐 칸이 없으면 아무것도 하지 않고 기록도 남기지 않는다.
export async function update(pool, type, { id, values, req }) {
  const { table, columns, locked, hasHistory, check, checkRow, lockedMessage } = TYPES[type];
  const clean = check(values);
  await refuseDuplicate(type, () => withTransaction(pool, async (client) => {
    const row = await lockRow(client, type, id);
    const fields = columns.filter((c) => clean[c] !== undefined && clean[c] !== row[c]);
    if (fields.length === 0) return;
    await checkRow?.({ ...row, ...Object.fromEntries(fields.map((c) => [c, clean[c]])) }, { row, values, client });
    if (fields.some((c) => locked.includes(c)) && await hasHistory(client, id)) fail(409, lockedMessage);
    await client.query(
      `UPDATE ${table} SET ${fields.map((c, i) => `${c} = $${i + 2}`).join(', ')} WHERE id = $1`,
      [id, ...fields.map((c) => clean[c])]);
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
