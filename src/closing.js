// 월 마감과 정정: month_closes, month_close_stocks, corrections 를 읽고 쓰는 일은 이 파일에만 둔다. 정정의 재고 줄은 stock.js, 판매 줄은 sales.js 가 넣는다.
// 마감은 풀지 않는다. 마감한 달의 날짜로 넣는 것은 DB 트리거(MC001)가 막고, db.js 가 그것을 ClosedMonthError(409) 로 바꾼다.
// 잠그는 순서: 마감은 month_close_key 의 배타 잠금 하나만 잡는다. 정정은 같은 번호의 공유 잠금 → 품목 줄(또는 거래처 줄)이다.
import { isDay } from './approval-delegation.js';
import { record } from './audit.js';
import { openCounts } from './counts.js';
import { withTransaction } from './db.js';
import { listReturnLines } from './returns.js';
import { addCorrectionSale, isMonth, unrecordedShipments } from './sales.js';
import { QTY_MAX, addCorrectionEntry, checkNote, checkWarehouse, lockItemStock, toQty, todayInSeoul } from './stock.js';

export const CORRECTION_KINDS = { stock_out: '빠진 나감', stock_in: '빠진 들어옴', sale_missing: '빠진 판매', sale_wrong: '잘못 적은 판매' };
export const isStockKind = (kind) => kind === 'stock_in' || kind === 'stock_out';
export const EVIDENCE_MAX = 40;
export const AMOUNT_MAX = 1_000_000_000_000;

// 업무 오류. status 는 응답 코드, message 는 화면에 보여 줄 말이다.
export class ClosingError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const fail = (status, message) => { throw new ClosingError(status, message); };
const toId = (v) => (/^\d{1,15}$/.test(String(v)) ? String(v) : null);

// 'YYYY-MM' 의 n 달 뒤 (n 은 음수도 된다). 글자끼리 견주면 앞뒤가 맞는다.
function plusMonths(month, n) {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 7);
}
export const lastDayOf =(month) => new Date(Date.parse(`${plusMonths(month, 1)}-01T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);

// ── 세기 ─────────────────────────────────────
// 마감할 때와 나중에 다시 셀 때 모두 이 두 함수만 쓴다.

// 그날까지의 재고. 기록이 있는 품목·창고마다 { item_id, warehouse_id, qty }. qty 는 글자다.
export async function stockAsOf(db, day) {
  return (await db.query(
    `SELECT item_id, warehouse_id, sum(qty)::bigint AS qty FROM stock_entries WHERE on_day <= $1::date
      GROUP BY item_id, warehouse_id ORDER BY item_id, warehouse_id`, [day])).rows;
}

// 그 달의 판매 합계(글자)와 줄 수. 출하 취소·반품의 반대 기록과, 그 달에 적은 정정도 들어 있다.
export async function salesOf(db, month) {
  return (await db.query(
    `SELECT coalesce(sum(amount), 0)::bigint AS total, count(*)::int AS count FROM sales
      WHERE sold_on >= $1::date AND sold_on < $1::date + interval '1 month'`, [`${month}-01`])).rows[0];
}

// ── 읽기 ─────────────────────────────────────
const CLOSES = `SELECT to_char(m.month, 'YYYY-MM') AS month, m.sales_total, m.sales_count, m.closed_at, u.display_name AS closer
       FROM month_closes m JOIN users u ON u.id = m.closed_by`;

async function savedStocks(db, month) {
  return (await db.query(
    `SELECT s.item_id, i.code, i.name, i.unit, s.warehouse_id, w.name AS warehouse, s.qty
       FROM month_close_stocks s JOIN items i ON i.id = s.item_id JOIN warehouses w ON w.id = s.warehouse_id
      WHERE s.month = $1::date ORDER BY i.code, w.id`, [`${month}-01`])).rows;
}

// 저장한 숫자를 지금 기록으로 다시 센 값과 견준다. drift 는 다른 칸의 수(품목·창고마다 한 칸, 판매 합계와 줄 수가 한 칸씩).
// stocks 의 줄에는 다시 센 수량(now)을 붙인다. 저장하지 않은 품목·창고가 새로 생겼으면 missing 에 든다.
async function recount(db, close) {
  const [saved, now, sales] = [await savedStocks(db, close.month), await stockAsOf(db, lastDayOf(close.month)), await salesOf(db, close.month)];
  const cell = (s) => `${s.item_id}:${s.warehouse_id}`;
  const nowOf = new Map(now.map((s) => [cell(s), s.qty]));
  const known = new Set(saved.map(cell));
  const stocks = saved.map((s) => ({ ...s, now: nowOf.get(cell(s)) ?? '0' }));
  const missing = now.filter((s) => !known.has(cell(s))).length;
  const drift = stocks.filter((s) => s.qty !== s.now).length + missing
    + (sales.total === close.sales_total ? 0 : 1) + (sales.count === close.sales_count ? 0 : 1);
  return { stocks, missing, sales, drift };
}

// 다음에 마감할 달. 마감한 것이 없으면 날짜가 있는 기록의 첫 달이고, 기록도 없으면 null. 아직 끝나지 않은 달일 수도 있다.
async function nextToClose(db) {
  const { rows: [{ last }] } = await db.query(`SELECT to_char(max(month), 'YYYY-MM') AS last FROM month_closes`);
  if (last !== null) return plusMonths(last, 1);
  return (await db.query(
    `SELECT to_char(least((SELECT min(on_day) FROM stock_entries), (SELECT min(sold_on) FROM sales), (SELECT min(shipped_on) FROM shipments),
                          (SELECT min(received_on) FROM receipts), (SELECT min(returned_on) FROM returns)), 'YYYY-MM') AS first`)).rows[0].first;
}

const unrecordedIn = async (db, month) => (await unrecordedShipments(db)).filter((s) => s.shipped_on.startsWith(month));

// 마감 화면에 쓸 것: 달마다 한 줄(최근 것부터, 이번 달까지)과, 지금 마감할 수 있는 달(next. 없으면 null)의 확인 목록.
export async function closingBoard(db) {
  const thisMonth = (await todayInSeoul(db)).slice(0, 7);
  const months = [];
  for (const close of (await db.query(`${CLOSES} ORDER BY m.month`)).rows) {
    months.push({ ...close, closed: true, drift: (await recount(db, close)).drift });
  }
  const next = await nextToClose(db);
  for (let m = next; m !== null && m <= thisMonth; m = plusMonths(m, 1)) {
    const { total, count } = await salesOf(db, m);
    months.push({ month: m, closed: false, sales_total: total, sales_count: count });
  }
  months.reverse();
  if (next === null || next >= thisMonth) return { months, next: null };
  const day = lastDayOf(next);
  return {
    months, next,
    checks: {
      shipments: await unrecordedIn(db, next),
      returns: (await listReturnLines(db)).waiting.filter((l) => l.returned_on <= day),
      counts: await openCounts(db, day),
    },
  };
}

const CORRECTIONS = `SELECT c.id, c.kind, to_char(c.original_on, 'YYYY-MM-DD') AS original_on, to_char(c.created_on, 'YYYY-MM-DD') AS created_on,
            c.item_id, i.name AS item, i.unit, c.warehouse_id, w.name AS warehouse, c.qty, p.name AS partner, c.amount, c.reason, c.evidence_no,
            u.display_name AS actor, s.id AS sale_id
       FROM corrections c JOIN users u ON u.id = c.created_by
       LEFT JOIN items i ON i.id = c.item_id LEFT JOIN warehouses w ON w.id = c.warehouse_id
       LEFT JOIN partners p ON p.id = c.partner_id LEFT JOIN sales s ON s.correction_id = c.id`;

// 정정. 최근에 적은 것부터. month 를 주면 원래 날짜가 그 달인 것만.
export async function listCorrections(db, month = null) {
  return (await db.query(`${CORRECTIONS} WHERE $1::text IS NULL OR to_char(c.original_on, 'YYYY-MM') = $1 ORDER BY c.id DESC`, [month])).rows;
}

// 마감한 달 하나. 마감하지 않았으면 null. corrected 는 저장한 판매 합계에 그 달을 바로잡은 정정을 더한 값(BigInt)이다. 저장한 숫자는 바뀌지 않는다.
export async function findClose(db, month) {
  if (!isMonth(month)) return null;
  const { rows: [close] } = await db.query(`${CLOSES} WHERE m.month = $1::date`, [`${month}-01`]);
  if (!close) return null;
  const corrections = await listCorrections(db, month);
  return {
    ...close, ...await recount(db, close), corrections,
    corrected: corrections.reduce((sum, c) => sum + BigInt(c.amount ?? 0), BigInt(close.sales_total)),
  };
}

// 정정할 수 있는 마지막 날. 아무 달도 마감하지 않았으면 null.
export async function lastClosedDay(db) {
  const { rows: [{ last }] } = await db.query(`SELECT to_char(max(month), 'YYYY-MM') AS last FROM month_closes`);
  return last === null ? null : lastDayOf(last);
}

// ── 마감 ─────────────────────────────────────
// 배타 잠금을 잡으면, 날짜가 있는 기록을 넣던 트랜잭션은 모두 끝났고 새것은 기다린다. 그다음에 보고 센다.
export async function closeMonth(pool, { month, req }) {
  if (!isMonth(month)) fail(400, '달은 2027-02 처럼 적어 주세요.');
  await withTransaction(pool, async (client) => {
    await client.query('SELECT pg_advisory_xact_lock(month_close_key())');
    if (month >= (await todayInSeoul(client)).slice(0, 7)) fail(409, '이번 달과 앞으로 올 달은 마감할 수 없습니다.');
    const next = await nextToClose(client);
    if (next === null) fail(409, '마감할 기록이 없습니다.');
    if (month < next) fail(409, `${month} 은 이미 마감했거나 기록이 없는 달입니다.`);
    if (month > next) fail(409, `앞 달부터 차례로 마감합니다. ${next} 을 먼저 마감해 주세요.`);
    const waiting = await unrecordedIn(client, month);
    if (waiting.length > 0) fail(409, `${month} 에 보냈는데 판매로 적지 않은 출하가 ${waiting.length}건 있습니다. 판매로 적은 다음에 마감해 주세요.`);
    const [stocks, sales] = [await stockAsOf(client, lastDayOf(month)), await salesOf(client, month)];
    await client.query('INSERT INTO month_closes(month, closed_by, sales_total, sales_count) VALUES ($1, $2, $3, $4)',
      [`${month}-01`, req.user.id, sales.total, sales.count]);
    await client.query(
      `INSERT INTO month_close_stocks(month, item_id, warehouse_id, qty)
       SELECT $1::date, * FROM unnest($2::bigint[], $3::bigint[], $4::bigint[])`,
      [`${month}-01`, stocks.map((s) => s.item_id), stocks.map((s) => s.warehouse_id), stocks.map((s) => s.qty)]);
    await record(client, req, { action: 'month.close', resourceType: 'month_close', detail: { month } });
  });
}

// ── 정정 ─────────────────────────────────────
function checkEvidence(text) {
  const no = text.trim();
  if (no === '' || [...no].length > EVIDENCE_MAX || /\p{Cc}/u.test(no)) fail(400, `근거 번호는 1자에서 ${EVIDENCE_MAX}자 사이로 한 줄에 적어 주세요.`);
  return no;
}
function checkAmount(kind, text) {
  const amount = /^-?\d{1,13}$/.test(text.trim()) ? Number(text.trim()) : NaN;
  if (!(Math.abs(amount) <= AMOUNT_MAX) || amount === 0) fail(400, `금액은 0 이 아닌 정수를 쉼표 없이 적어 주세요 (${AMOUNT_MAX.toLocaleString('ko-KR')}원까지).`);
  if (kind === 'sale_missing' && amount < 0) fail(400, '빠진 판매의 금액은 1원 이상이어야 합니다. 줄이려면 잘못 적은 판매로 적어 주세요.');
  return amount;
}
async function lockPartner(client, id) {
  const { rows: [partner] } = toId(id) === null ? { rows: [] }
    : await client.query('SELECT id, name, kind FROM partners WHERE id = $1 FOR SHARE', [id]);
  if (!partner) fail(400, '거래처를 골라 주세요.');
  if (partner.kind === 'supplier') fail(400, '공급처에는 판매를 적을 수 없습니다. 고객인 거래처를 골라 주세요.');
  return partner;
}

// 화면에서 온 정정. 종류에 필요 없는 칸은 보지 않는다. 재고와 판매에는 오늘 날짜로 들어간다.
// 이미 있었던 거래를 적는 것이라 사용 중지한 품목과 거래처도 받는다.
export async function createCorrection(pool, { values, req }) {
  const { kind, original_on: originalOn } = values;
  if (!Object.hasOwn(CORRECTION_KINDS, kind)) fail(400, '정정의 종류를 골라 주세요.');
  if (!isDay(originalOn)) fail(400, '원래 날짜는 실제로 있는 날로 적어 주세요.');
  const reason = checkNote(values.reason);
  const evidenceNo = checkEvidence(values.evidence_no);
  const inStock = isStockKind(kind);
  const qty = inStock ? toQty(values.qty) : null;
  if (inStock && !(qty >= 1 && qty <= QTY_MAX)) fail(400, `수량은 1부터 ${QTY_MAX.toLocaleString('ko-KR')} 사이의 정수로 적어 주세요.`);
  const amount = inStock ? null : checkAmount(kind, values.amount);
  const actorId = req.user.id;
  try {
    await withTransaction(pool, async (client) => {
      if (!(await client.query('SELECT month_closed($1::date) AS yes', [originalOn])).rows[0].yes) fail(400, '아직 마감하지 않은 달은 그 날짜로 적으세요.');
      const today = await todayInSeoul(client);
      // 품목을 먼저 잠근다. 정정부터 넣으면 외래 키가 잡은 품목 줄 때문에 같은 품목의 정정끼리 멈춰 선다.
      if (inStock) {
        await checkWarehouse(client, values.warehouse);
        await lockItemStock(client, { itemId: values.item, warehouseId: values.warehouse });
      }
      const partner = inStock ? null : await lockPartner(client, values.partner);
      const { rows: [{ id }] } = await client.query(
        `INSERT INTO corrections(kind, original_on, item_id, warehouse_id, qty, partner_id, amount, reason, evidence_no, created_by, created_on)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id`,
        [kind, originalOn, inStock ? values.item : null, inStock ? values.warehouse : null, qty, partner?.id ?? null, amount, reason, evidenceNo, actorId, today]);
      if (inStock) {
        await addCorrectionEntry(client, {
          correctionId: id, itemId: values.item, warehouseId: values.warehouse, qty: kind === 'stock_in' ? qty : -qty, onDay: today, note: reason, actorId,
        });
      } else {
        await addCorrectionSale(client, { correctionId: id, partner, amount, onDay: today, actorId });
      }
      await record(client, req, { action: 'correction.create', resourceType: 'correction', resourceId: id, detail: { kind } });
    });
  } catch (e) {
    if (e.code === '23505' && e.constraint === 'corrections_kind_evidence_no_key') {
      fail(409, '같은 종류에 같은 근거 번호로 넣은 정정이 이미 있습니다. 정정 목록에서 확인해 주세요.');
    }
    throw e;
  }
}
