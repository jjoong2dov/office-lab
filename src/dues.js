// 받을 돈: dues 를 읽고 쓰는 일은 이 파일에만 둔다. 판매가 생기는 트랜잭션에서 sales.js 가 addSaleDue 를 부른다.
// 추가만 한다. 취소와 반품은 원래 줄(root)을 고치지 않고 음수 줄을 더한다. 남은 금액은 저장하지 않고 언제나 DB 함수 due_balance 로 구한다 (이은 입금은 payments.js).
// 금액은 DB 와 BigInt 로만 셈한다. DB 가 준 금액은 글자 그대로 넘긴다.
import { isDay } from './approval-delegation.js';
import { record } from './audit.js';
import { withTransaction } from './db.js';
import { todayInSeoul } from './stock.js';

export const TAX_PERCENT = 10;
export const DUE_DAYS = 30;   // 보낸 날부터 며칠째 되는 날까지 받는가
export const DUE_KINDS = { opening: '처음 받을 돈', sale: '판매', cancel: '출하 취소', return: '반품', correction: '정정' };
export const DUE_NOTE_MAX = 200;
export const DUE_TOTAL_MAX = 1_000_000_000_000;

// 업무 오류. status 는 응답 코드, message 는 화면에 보여 줄 말이다.
export class DueError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const fail = (status, message) => { throw new DueError(status, message); };
const toId = (v) => (/^\d{1,15}$/.test(String(v)) ? String(v) : null);

// 부가세. 판매 한 건의 금액 합계에 적용하고 원 아래를 버린다. BigInt 의 나눗셈은 0 쪽으로 버리므로 음수는 크기로 버린 다음 부호를 붙인 것과 같다.
export const taxOf = (amount) => (BigInt(amount) * BigInt(TAX_PERCENT)) / 100n;

// ── 읽기 ─────────────────────────────────────
// 원래 줄과 그 남은 금액(balance), 지난 날수(days_late). 받을 날 당일은 0 이고, 돌려줄 돈(음수)은 지난 것으로 세지 않는다.
const ROOTS = `SELECT r.*, CASE WHEN r.balance > 0 THEN greatest((now() AT TIME ZONE 'Asia/Seoul')::date - r.due_day, 0) ELSE 0 END AS days_late
  FROM (SELECT d.id, d.kind, d.partner_id, d.partner_name, p.name AS partner_now, d.sale_id, d.amount, d.tax, d.total, d.note, d.due_on AS due_day,
               to_char(d.on_day, 'YYYY-MM-DD') AS on_day, to_char(d.due_on, 'YYYY-MM-DD') AS due_on, u.display_name AS creator, d.created_at,
               due_balance(d.id) AS balance
          FROM dues d JOIN partners p ON p.id = d.partner_id JOIN users u ON u.id = d.created_by WHERE d.root_id IS NULL) r`;

// 받을 돈을 늘리거나 줄인 것 하나하나. 잔액표(statements.js)가 쓴다. 정정의 날짜는 원래 날짜(on_day)가 아니라 넣은 날이다.
export const DUE_MOVES = `SELECT d.id, d.partner_id, d.kind, CASE WHEN d.kind = 'correction' THEN s.sold_on ELSE d.on_day END AS on_day, d.total AS amount, d.created_at
  FROM dues d LEFT JOIN sales s ON s.id = d.sale_id`;

// 남은 금액이 0이 아닌 원래 줄. 받을 날이 이른 것부터. partnerId 와 lateOnly 로 고른다.
async function openDues(db, { partnerId, lateOnly }) {
  const { rows } = await db.query(
    `${ROOTS} WHERE r.balance <> 0 AND ($1::bigint IS NULL OR r.partner_id = $1) ORDER BY r.due_day, r.id`, [partnerId]);
  return lateOnly ? rows.filter((d) => d.days_late > 0) : rows;
}

// 남은 금액의 합. balance 는 받을 돈(양수인 줄만), late 는 그 가운데 받을 날이 지난 것, credit 은 돌려줄 돈(양수로). 서로 빼지 않는다. daysLate 는 가장 오래 지난 날수다.
function sumUp(list) {
  const out = { balance: 0n, late: 0n, credit: 0n, daysLate: 0 };
  for (const d of list) {
    const left = BigInt(d.balance);
    if (left < 0n) out.credit -= left;
    else out.balance += left;
    if (d.days_late > 0) out.late += left;
    out.daysLate = Math.max(out.daysLate, d.days_late);
  }
  return out;
}

// 받을 돈 화면에 쓸 것. 줄(dues), 거래처마다의 합(partners. 이름순), 맨 위의 합(total)이 모두 같은 줄에서 나온다.
export async function dueBoard(db, { partnerId = null, lateOnly = false } = {}) {
  const dues = await openDues(db, { partnerId, lateOnly });
  const byPartner = Map.groupBy(dues, (d) => d.partner_id);
  const partners = [...byPartner].map(([id, list]) => ({ id, name: list[0].partner_now, ...sumUp(list) }))
    .sort((a, b) => a.name.localeCompare(b.name, 'ko'));
  return { dues, partners, total: sumUp(dues) };
}

// 받을 돈 하나와 줄어든 기록(reductions). 줄인 줄의 번호면 { rootId } 만, 없으면 null.
export async function findDue(db, id) {
  if (toId(id) === null) return null;
  const { rows: [found] } = await db.query('SELECT root_id FROM dues WHERE id = $1', [id]);
  if (!found) return null;
  if (found.root_id !== null) return { rootId: found.root_id };
  const { rows: [due] } = await db.query(`${ROOTS} WHERE r.id = $1`, [id]);
  const { rows: reductions } = await db.query(
    `SELECT id, kind, sale_id, to_char(on_day, 'YYYY-MM-DD') AS on_day, amount, tax, total FROM dues WHERE root_id = $1 ORDER BY id`, [id]);
  return { ...due, reductions };
}

// 판매 화면에 쓸 것. 반대 기록이면 원래 줄의 번호다.
export async function dueOfSale(db, saleId) {
  return (await db.query(
    `SELECT coalesce(root_id, id) AS id, to_char(due_on, 'YYYY-MM-DD') AS due_on, total FROM dues WHERE sale_id = $1`, [saleId])).rows[0];
}

// ── 쓰기 ─────────────────────────────────────
// 판매(또는 반대 기록, 정정) 하나의 받을 돈. 판매를 넣은 트랜잭션에서만 부르고, 부르는 쪽이 주문을 이미 잠갔다.
// 반대 기록이면 원래 줄을 줄인다. 세금은 (줄인 다음 남는 금액의 세금 - 지금까지 적은 세금)이라, 나눠 줄여도 모두 줄면 정확히 0원이다.
// 정정의 보낸 날은 적은 날이 아니라 원래 날짜다.
export async function addSaleDue(client, saleId) {
  const { rows: [sale] } = await client.query(
    `SELECT s.amount, r.id AS root_id, coalesce(sum(d.amount), 0)::bigint AS amount_before, coalesce(sum(d.tax), 0)::bigint AS tax_before
       FROM sales s LEFT JOIN dues r ON r.sale_id = s.reverses_sale_id LEFT JOIN dues d ON d.id = r.id OR d.root_id = r.id
      WHERE s.id = $1 GROUP BY s.id, r.id`, [saleId]);
  const amount = BigInt(sale.amount);
  const tax = taxOf(BigInt(sale.amount_before) + amount) - BigInt(sale.tax_before);
  await client.query(
    `INSERT INTO dues(kind, partner_id, partner_name, sale_id, root_id, on_day, amount, tax, total, due_on, created_by)
     SELECT s.kind, s.partner_id, s.partner_name, s.id, r.id, coalesce(c.original_on, s.sold_on), s.amount, $3, $4,
            coalesce(r.due_on, coalesce(c.original_on, s.sold_on) + $5::int), s.created_by
       FROM sales s LEFT JOIN corrections c ON c.id = s.correction_id LEFT JOIN dues r ON r.id = $2 WHERE s.id = $1`,
    [saleId, sale.root_id, String(tax), String(amount + tax), DUE_DAYS]);
}

// 처음 받을 돈 한 줄을 넣고 번호를 돌려준다. total 은 세금을 더한 금액이다. 판매가 아니므로 마감한 달의 날짜도 받는다.
// 지난 외상이라 사용 중지한 거래처도 받는다. 트랜잭션 안에서만 부른다.
export async function addOpeningDue(client, { partnerId, onDay, total, dueOn, note, actorId }) {
  const { rows: [partner] } = toId(partnerId) === null ? { rows: [] }
    : await client.query('SELECT id, name, kind FROM partners WHERE id = $1 FOR SHARE', [partnerId]);
  if (!partner) fail(400, '거래처를 골라 주세요.');
  if (partner.kind === 'supplier') fail(400, '매입만 하는 거래처입니다. 고객인 거래처를 골라 주세요.');
  if (!isDay(onDay)) fail(400, '보낸 날은 실제로 있는 날로 적어 주세요.');
  if (!isDay(dueOn)) fail(400, '받을 날은 실제로 있는 날로 적어 주세요.');
  if (onDay > await todayInSeoul(client)) fail(400, '보낸 날은 오늘까지만 적을 수 있습니다.');
  if (dueOn < onDay) fail(400, '받을 날은 보낸 날보다 앞일 수 없습니다.');
  const won = /^\d{1,13}$/.test(total.trim()) ? BigInt(total.trim()) : 0n;
  if (won < 1n || won > BigInt(DUE_TOTAL_MAX)) fail(400, `금액은 1원부터 ${DUE_TOTAL_MAX.toLocaleString('ko-KR')}원까지의 정수를 쉼표 없이 적어 주세요.`);
  const text = note.trim();
  if (text === '' || [...text].length > DUE_NOTE_MAX || /\p{Cc}/u.test(text)) fail(400, `메모는 1자에서 ${DUE_NOTE_MAX}자 사이로 한 줄에 적어 주세요.`);
  return (await client.query(
    `INSERT INTO dues(kind, partner_id, partner_name, on_day, total, due_on, note, created_by) VALUES ('opening', $1, $2, $3, $4, $5, $6, $7) RETURNING id`,
    [partner.id, partner.name, onDay, String(won), dueOn, text, actorId])).rows[0].id;
}

// 화면에서 온 처음 받을 돈
export async function submitOpeningDue(pool, { values, req }) {
  return withTransaction(pool, async (client) => {
    const id = await addOpeningDue(client, {
      partnerId: values.partner, onDay: values.on, total: values.total, dueOn: values.due_on, note: values.note, actorId: req.user.id,
    });
    await record(client, req, { action: 'due.opening', resourceType: 'due', resourceId: id });
    return id;
  });
}
