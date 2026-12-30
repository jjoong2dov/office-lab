// 원가와 판매가: item_costs, item_prices 의 금액을 읽고 쓰는 일은 이 파일에만 둔다.
// 볼 수 없는 사람의 요청에서는 원가를 DB 에서 읽지도 않는다. 읽은 다음 화면에서 빼면, 나중에 화면을 고치다가 새기 쉽다.
// 이익, 이익률, 재고 금액은 저장하지 않고 원가를 읽었을 때만 계산한다. 회계의 원가 계산(이동평균 등)은 하지 않는다.
import { isDay } from './approval-delegation.js';
import { record } from './audit.js';
import { withTransaction } from './db.js';
import { PRICE_MAX } from './orders.js';
import { canSeeCost, canSeePrice } from './policy.js';
import { stockByItem, toQty, todayInSeoul } from './stock.js';

export const COST_SOURCES = { quote: '거래처 견적', purchase: '지난 매입', manual: '직접 입력' };

// 업무 오류. status 는 응답 코드, message 는 화면에 보여 줄 말이다. 저장된 금액은 어떤 message 에도 넣지 않는다.
export class CostError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const fail = (status, message) => { throw new CostError(status, message); };

// 품목 i 의 지금 줄: 오늘(한국 날짜)까지 시작한 것 가운데 가장 늦은 것
const joinNow = (table, columns, as) => `LEFT JOIN LATERAL (SELECT ${columns} FROM ${table}
         WHERE item_id = i.id AND starts_on <= (clock_timestamp() AT TIME ZONE 'Asia/Seoul')::date
         ORDER BY starts_on DESC LIMIT 1) ${as} ON true`;

// ── 읽기 ─────────────────────────────────────
// 가격표의 열. 화면과 CSV 가 이 순서로 그린다. sort 는 그 열로 정렬할 때 주소에 적는 이름이다.
const BASE_COLUMNS = [
  { key: 'code', label: '코드', sort: 'code' }, { key: 'name', label: '이름' }, { key: 'unit', label: '단위' }, { key: 'state', label: '상태' },
  { key: 'price', label: '판매가', sort: 'price' },
];
const COST_COLUMNS = [
  { key: 'cost', label: '원가', sort: 'cost' }, { key: 'profit', label: '이익' }, { key: 'rate', label: '이익률(%)', sort: 'margin' },
  { key: 'stockValue', label: '재고 금액', sort: 'stock_value' }, { key: 'source', label: '출처' },
];

// 원가에서 나오는 값. 원가나 판매가가 없어 계산할 수 없는 것은 null.
// 재고 금액은 수량이 많으면 JS 가 정확히 셀 수 있는 정수를 넘으므로 BigInt 다. ratio 는 정렬에, rate(소수 한 자리)는 보여 주는 데 쓴다.
function withCost(row, qty) {
  const profit = row.cost === null || row.price === null ? null : row.price - row.cost;
  const ratio = profit === null ? null : profit / row.price;
  return {
    ...row, profit, ratio, rate: ratio === null ? null : Number((ratio * 100).toFixed(1)),
    stockValue: row.cost === null ? null : BigInt(qty) * BigInt(row.cost),
    source: row.cost === null ? null : COST_SOURCES[row.source],
  };
}

// 코드는 차례대로, 금액과 이익률은 큰 것부터. 값이 없는 것은 맨 뒤이고, 같으면 코드 순서다.
function sortRows(rows, column) {
  const key = column.key === 'rate' ? 'ratio' : column.key;
  const byCode = (a, b) => (a.code < b.code ? -1 : 1);
  if (key === 'code') return rows.sort(byCode);
  return rows.sort((a, b) => {
    if (a[key] === null || b[key] === null) return (a[key] === null) - (b[key] === null) || byCode(a, b);
    return a[key] < b[key] ? 1 : a[key] > b[key] ? -1 : byCode(a, b);
  });
}

// 보는 사람에 맞는 열만 든 가격표: { columns, rows, stockTotal }. stockTotal 은 원가를 볼 수 있을 때만 있다.
// 볼 수 없는 열로 정렬하려는 것은 없는 이름과 똑같이 400 이다. 순서만으로도 어느 것이 많이 남는지 알 수 있다.
export async function priceList(db, user, { sort = 'code', q = '' } = {}) {
  if (!canSeePrice(user)) fail(403, '가격표를 볼 권한이 없습니다.');
  const seesCost = canSeeCost(user);
  const columns = seesCost ? [...BASE_COLUMNS, ...COST_COLUMNS] : BASE_COLUMNS;
  const column = columns.find((c) => c.sort !== undefined && c.sort === sort) ?? fail(400, '정렬할 수 없는 이름입니다.');
  const { rows } = await db.query(
    `SELECT i.id, i.code, i.name, i.unit, CASE WHEN i.stopped_at IS NULL THEN '사용' ELSE '사용 중지' END AS state,
            p.price::float8 AS price${seesCost ? ', c.cost::float8 AS cost, c.source' : ''}
       FROM items i ${joinNow('item_prices', 'price', 'p')}
       ${seesCost ? joinNow('item_costs', 'cost, source', 'c') : ''}
      WHERE strpos(lower(i.name), lower($1)) > 0 OR strpos(lower(i.code), lower($1)) > 0`, [q]);
  if (!seesCost) return { columns, rows: sortRows(rows, column) };
  const stock = await stockByItem(db);
  const full = rows.map((r) => withCost(r, Object.values(stock.get(r.id) ?? {}).reduce((sum, n) => sum + n, 0)));
  return { columns, rows: sortRows(full, column), stockTotal: full.reduce((sum, r) => sum + (r.stockValue ?? 0n), 0n) };
}

// 지금 판매가: Map(품목 번호 → 금액). 판매가가 없는 품목은 들어 있지 않고, 볼 수 없는 사람이면 비어 있다. 주문 화면의 단가 칸이 쓴다.
export async function currentPrices(db, user) {
  if (!canSeePrice(user)) return new Map();
  const { rows } = await db.query(`SELECT i.id, p.price::float8 AS price FROM items i ${joinNow('item_prices', 'price', 'p')} WHERE p.price IS NOT NULL`);
  return new Map(rows.map((r) => [r.id, r.price]));
}

// 한 품목의 판매가와 원가의 모든 줄. 늦게 시작하는 것부터. 볼 수 없는 것은 읽지 않고 null 이다.
export async function priceHistory(db, user, itemId) {
  const lines = async (table, columns) => (await db.query(
    `SELECT to_char(x.starts_on, 'YYYY-MM-DD') AS starts_on, ${columns}, u.display_name AS actor
       FROM ${table} x LEFT JOIN users u ON u.id = x.created_by WHERE x.item_id = $1 ORDER BY x.starts_on DESC`, [itemId])).rows;
  return {
    prices: canSeePrice(user) ? await lines('item_prices', 'x.price::float8 AS amount') : null,
    costs: canSeeCost(user) ? await lines('item_costs', 'x.cost::float8 AS amount, x.source') : null,
  };
}

// ── 쓰기 ─────────────────────────────────────
// 한 줄 더한다. 가상 데이터(scripts/seed.js)도 이 함수를 쓴다. 지난 날짜인지는 여기서 보지 않는다.
export async function addCost(client, { itemId, onDay, cost, source, actorId }) {
  await client.query('INSERT INTO item_costs(item_id, starts_on, cost, source, created_by) VALUES ($1, $2, $3, $4, $5)', [itemId, onDay, cost, source, actorId]);
}
export async function addPrice(client, { itemId, onDay, price, actorId }) {
  await client.query('INSERT INTO item_prices(item_id, starts_on, price, created_by) VALUES ($1, $2, $3, $4)', [itemId, onDay, price, actorId]);
}

export function checkAmount(label, text, min) {
  const amount = toQty(text);
  if (!(amount >= min && amount <= PRICE_MAX)) fail(400, `${label}는 ${min}원부터 ${PRICE_MAX.toLocaleString('ko-KR')}원 사이의 정수를 쉼표 없이 적어 주세요.`);
  return amount;
}

// 날짜를 보고, 넣고, 기록한다. 같은 날짜가 이미 있는지는 UNIQUE 가 정한다 (동시에 와도 하나만 들어간다).
async function save(pool, { itemId, on, action, req, insert }) {
  if (!isDay(on)) fail(400, '적용 시작일은 실제로 있는 날로 적어 주세요.');
  try {
    await withTransaction(pool, async (client) => {
      if (on < await todayInSeoul(client)) fail(400, '지난 날짜로는 넣을 수 없습니다. 오늘이나 앞으로 올 날을 적어 주세요.');
      await insert(client);
      await record(client, req, { action, resourceType: 'item', resourceId: itemId });
    });
  } catch (e) {
    if (e.code === '23505') fail(409, '그 날짜에 시작하는 줄이 이미 있습니다. 넣은 줄은 고칠 수 없으니 다른 날짜로 넣어 주세요.');
    if (e.code === '23503') fail(404, '없는 품목입니다.');   // 그사이 지워졌다
    throw e;
  }
}

export async function setCost(pool, { itemId, values, req }) {
  const cost = checkAmount('원가', values.cost, 0);
  if (!Object.hasOwn(COST_SOURCES, values.source)) fail(400, '원가의 출처를 골라 주세요.');
  await save(pool, {
    itemId, on: values.on, action: 'cost.set', req,
    insert: (client) => addCost(client, { itemId, onDay: values.on, cost, source: values.source, actorId: req.user.id }),
  });
}

export async function setPrice(pool, { itemId, values, req }) {
  const price = checkAmount('판매가', values.price, 1);
  await save(pool, {
    itemId, on: values.on, action: 'price.set', req,
    insert: (client) => addPrice(client, { itemId, onDay: values.on, price, actorId: req.user.id }),
  });
}
