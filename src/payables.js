// 줄 돈과 지급: vendor_bills, vendor_bill_receipts, vendor_bill_notes, payments_out 을 읽고 쓰는 일은 이 파일에만 둔다.
// 이 앱은 돈을 보내지 않는다. 승인(approved)은 보내도 된다는 뜻이고, 사람이 은행에서 보낸 다음 적은 것이 완료(done)다.
// 견준 값·줄 돈·남은 금액은 DB 함수 bill_expected, bill_payable, bill_left 로만 구한다. 한도는 여기서 먼저 보고 DB 트리거가 한 번 더 막는다.
// 잠그는 순서: 거래처 → 발주 줄(명세서를 적을 때), 명세서 → 지급(그다음 일). 잠근 다음의 문장으로 남은 금액을 읽는다. 금액은 BigInt 로만 셈한다.
import { isDay } from './approval-delegation.js';
import { record } from './audit.js';
import { withTransaction } from './db.js';
import { DUE_TOTAL_MAX } from './dues.js';
import { isKey } from './orders.js';
import { todayInSeoul } from './stock.js';

export const PAY_APPROVAL_MIN = 1_000_000;   // 한 명세서로 나가는 돈을 모두 합쳐 이만큼이면 다른 사람이 승인한다
export const BILL_AMOUNT_MAX = DUE_TOTAL_MAX;
export const BILL_NO_MAX = 40;
export const BANK_REF_MAX = 40;
export const TEXT_MAX = 200;   // 메모, 이유
export const PAYOUT_STATUS = { requested: '승인 기다림', approved: '승인됨 · 아직 안 보냄', done: '보냄', stopped: '그만둠' };

// 업무 오류. status 는 응답 코드, message 는 화면에 보여 줄 말이다.
// fresh 면 화면을 새 submit_key 로 다시 그린다. billId 는 같은 번호로 이미 적은 명세서다.
export class PayableError extends Error {
  constructor(status, message, { fresh = false, billId = null } = {}) { super(message); this.status = status; this.fresh = fresh; this.billId = billId; }
}
const fail = (status, message, options) => { throw new PayableError(status, message, options); };
const toId = (v) => (/^\d{1,15}$/.test(String(v)) ? String(BigInt(v)) : null);
const won = (n) => `${BigInt(n).toLocaleString('ko-KR')}원`;

// ── 칸의 규칙 (400) ───────────────────────────────
function readAmount(label, text, min = 1n) {
  const amount = /^\d{1,13}$/.test(text.trim()) ? BigInt(text.trim()) : -1n;
  if (amount < min || amount > BigInt(BILL_AMOUNT_MAX)) fail(400, `${label}은 ${won(min)}부터 ${won(BILL_AMOUNT_MAX)}까지의 정수를 쉼표 없이 적어 주세요.`);
  return amount;
}
function readText(label, value, max, { empty = false } = {}) {
  const text = value.trim();
  if (text === '' && empty) return '';
  if (text === '' || [...text].length > max || /\p{Cc}/u.test(text)) fail(400, `${label} 칸은 1자에서 ${max}자 사이로 한 줄에 적어 주세요.`);
  return text;
}

// ── 읽기 ─────────────────────────────────────
const BILLS = `SELECT b.id, b.partner_id, b.partner_name, v.name AS partner_now, b.bill_no, to_char(b.billed_on, 'YYYY-MM-DD') AS billed_on, b.supply, b.tax, b.total,
            to_char(b.due_on, 'YYYY-MM-DD') AS due_on, (now() AT TIME ZONE 'Asia/Seoul')::date - b.due_on AS days_over, b.memo, b.created_at, u.display_name AS creator,
            bill_expected(b.id) AS expected, bill_payable(b.id) AS payable, bill_left(b.id) AS left,
            EXISTS (SELECT 1 FROM vendor_bill_notes n WHERE n.bill_id = b.id) AS looked,
            p.done, p.waiting, p.to_send,
            EXISTS (SELECT 1 FROM vendor_bills s WHERE s.id <> b.id AND (s.partner_id, s.billed_on, s.total) = (b.partner_id, b.billed_on, b.total)) AS has_similar
       FROM vendor_bills b JOIN partners v ON v.id = b.partner_id JOIN users u ON u.id = b.created_by
      CROSS JOIN LATERAL (SELECT coalesce(sum(amount) FILTER (WHERE status = 'done'), 0)::bigint AS done,
                                 count(*) FILTER (WHERE status = 'requested')::int AS waiting, count(*) FILTER (WHERE status = 'approved')::int AS to_send
                            FROM payments_out WHERE bill_id = b.id) p`;

// gap 은 명세서의 공급가액에서 우리가 센 금액을 뺀 것. blocked 면 아직 아무도 그 차이를 보지 않아 지급을 요청할 수 없다.
// unsent 는 줄 돈 가운데 아직 보내지 않은 것이다. 요청하거나 승인만 한 돈은 left 에서는 빠져도 여기에는 남는다. 늦었는지는 이것으로 본다.
function withSums(b) {
  const gap = BigInt(b.supply) - BigInt(b.expected);
  const unsent = BigInt(b.payable) - BigInt(b.done);
  return { ...b, gap, blocked: gap !== 0n && !b.looked, unsent, daysLate: unsent > 0n ? Math.max(b.days_over, 0) : 0 };
}

// 아직 다 보내지 않은 것이 먼저, 그 안에서 줄 날이 이른 것부터. totalLeft 와 totalUnsent 는 BigInt.
export async function listBills(db) {
  const bills = (await db.query(`${BILLS} ORDER BY b.due_on, b.id`)).rows.map(withSums);
  return {
    bills: [...bills.filter((b) => b.unsent > 0n), ...bills.filter((b) => b.unsent <= 0n)],
    totalLeft: bills.reduce((sum, b) => sum + BigInt(b.left), 0n),
    totalUnsent: bills.reduce((sum, b) => sum + b.unsent, 0n),
  };
}

// 명세서 하나와 이어진 입고, 차이를 본 기록, 지급 이력, 비슷한 명세서. 없으면 null.
// 발주 단가는 원가라서 여기서 읽지 않는다. 합한 금액(expected)만 준다.
export async function findBill(db, id) {
  if (toId(id) === null) return null;
  const { rows: [bill] } = await db.query(`${BILLS} WHERE b.id = $1`, [id]);
  if (!bill) return null;
  const { rows: receipts } = await db.query(
    `${RECEIPTS} JOIN vendor_bill_receipts b ON b.receipt_id = r.id WHERE b.bill_id = $1 ORDER BY r.id`, [id]);
  const { rows: notes } = await db.query(
    `SELECT n.id, n.kind, n.amount, n.note, n.created_at, u.display_name AS creator FROM vendor_bill_notes n JOIN users u ON u.id = n.created_by WHERE n.bill_id = $1 ORDER BY n.id`, [id]);
  const { rows: payouts } = await db.query(`${PAYOUTS} WHERE p.bill_id = $1 ORDER BY p.id`, [id]);
  const { rows: similar } = await db.query(
    `SELECT s.id, s.bill_no FROM vendor_bills s JOIN vendor_bills b ON (s.partner_id, s.billed_on, s.total) = (b.partner_id, b.billed_on, b.total)
      WHERE b.id = $1 AND s.id <> b.id ORDER BY s.id`, [id]);
  return { ...withSums(bill), receipts, notes, payouts, similar };
}

const RECEIPTS = `SELECT r.id, to_char(r.received_on, 'YYYY-MM-DD') AS received_on, r.qty, r.damaged_qty, r.note,
            o.id AS purchase_id, o.po_no, o.item_name, o.unit, o.qty AS ordered
       FROM receipts r JOIN purchase_orders o ON o.id = r.purchase_order_id`;

// 새 명세서에서 고를 수 있는 입고: 이 공급처의, 취소하지 않았고 다른 명세서에 없는 것. 받은 순서로.
export async function billableReceipts(db, partnerId) {
  return (await db.query(
    `${RECEIPTS} WHERE o.partner_id = $1 AND NOT EXISTS (SELECT 1 FROM receipt_cancels c WHERE c.receipt_id = r.id)
        AND NOT EXISTS (SELECT 1 FROM vendor_bill_receipts b WHERE b.receipt_id = r.id) ORDER BY r.received_on, r.id`, [partnerId])).rows;
}

// 이 입고가 명세서에 들어 있는가. 입고를 취소할 때 purchase.js 가 묻는다.
export async function isBilled(db, receiptId) {
  return (await db.query('SELECT 1 FROM vendor_bill_receipts WHERE receipt_id = $1', [receiptId])).rowCount > 0;
}

// early 는 다른 사람의 승인이 필요했는데 승인한 날보다 먼저 보낸 것이다.
const PAYOUTS = `SELECT p.id, p.bill_id, p.amount, p.status, p.requested_by, ru.display_name AS requester, p.requested_at, p.approved_by, au.display_name AS approver, p.approved_at,
            to_char(p.sent_on, 'YYYY-MM-DD') AS sent_on, p.bank_ref, to_char(p.booked_on, 'YYYY-MM-DD') AS booked_on, du.display_name AS sender, p.stop_reason,
            coalesce(p.approved_by IS NOT NULL AND p.sent_on < (p.approved_at AT TIME ZONE 'Asia/Seoul')::date, false) AS early
       FROM payments_out p JOIN users ru ON ru.id = p.requested_by LEFT JOIN users au ON au.id = p.approved_by LEFT JOIN users du ON du.id = p.done_by`;

export async function findPayout(db, id) {
  if (toId(id) === null) return null;
  return (await db.query(`${PAYOUTS} WHERE p.id = $1`, [id])).rows[0] ?? null;
}

// 은행에서 보낸 날이 from 부터 to 까지(둘 다 넣는다)인 지급. 최근에 보낸 것부터. 요청하거나 승인만 한 것은 넣지 않는다.
export async function sentPayouts(db, { from, to }) {
  return (await db.query(
    `SELECT x.*, b.bill_no, b.partner_id, v.name AS partner_now
       FROM (${PAYOUTS} WHERE p.status = 'done' AND p.sent_on BETWEEN $1::date AND $2::date) x
       JOIN vendor_bills b ON b.id = x.bill_id JOIN partners v ON v.id = b.partner_id ORDER BY x.sent_on DESC, x.id DESC`, [from, to])).rows;
}

// ── 명세서 적기 ──────────────────────────────────
function readBill(values) {
  const billNo = readText('명세서 번호', values.bill_no, BILL_NO_MAX);
  const supply = readAmount('공급가액', values.supply);
  const tax = readAmount('부가세', values.tax, 0n);
  if (!isDay(values.billed_on)) fail(400, '명세서 날짜는 실제로 있는 날로 적어 주세요.');
  if (!isDay(values.due_on)) fail(400, '줄 날은 실제로 있는 날로 적어 주세요.');
  if (values.due_on < values.billed_on) fail(400, '줄 날은 명세서 날짜보다 이를 수 없습니다.');
  const receipts = [...new Set(values.receipts.map(toId))];
  if (receipts.includes(null)) fail(400, '입고의 번호가 맞지 않습니다.');
  return { billNo, supply, tax, billedOn: values.billed_on, dueOn: values.due_on, memo: readText('메모', values.memo, TEXT_MAX, { empty: true }), receipts };
}

// 공급처 줄을 잠근다. 같은 공급처의 명세서는 한 번에 하나씩 적힌다. 지난 거래의 명세서일 수 있어 사용 중지한 곳도 받는다.
async function lockSupplier(client, id) {
  const { rows: [partner] } = toId(id) === null ? { rows: [] } : await client.query('SELECT id, name, kind FROM partners WHERE id = $1 FOR NO KEY UPDATE', [id]);
  if (!partner) fail(400, '공급처를 골라 주세요.');
  if (partner.kind === 'customer') fail(400, `${partner.name}: 고객이라 명세서를 적을 수 없습니다. 공급처를 골라 주세요.`);
  return partner;
}

// 입고의 발주 줄을 잠그고(입고 취소가 기다린다) 넣을 수 있는 입고인지 본다.
async function lockReceipts(client, partnerId, ids) {
  await client.query(
    'SELECT 1 FROM purchase_orders WHERE id IN (SELECT purchase_order_id FROM receipts WHERE id = ANY($1::bigint[])) ORDER BY id FOR SHARE', [ids]);
  const { rows } = await client.query(
    `SELECT r.id, o.partner_id, EXISTS (SELECT 1 FROM receipt_cancels c WHERE c.receipt_id = r.id) AS cancelled,
            EXISTS (SELECT 1 FROM vendor_bill_receipts b WHERE b.receipt_id = r.id) AS billed
       FROM receipts r JOIN purchase_orders o ON o.id = r.purchase_order_id WHERE r.id = ANY($1::bigint[])`, [ids]);
  if (rows.length !== ids.length || rows.some((r) => r.partner_id !== partnerId)) fail(400, '이 공급처의 입고가 아닙니다. 아래에서 다시 골라 주세요.');
  if (rows.some((r) => r.cancelled)) fail(400, '취소한 입고는 고를 수 없습니다.');
  const taken = rows.filter((r) => r.billed).map((r) => `${r.id}번`);
  if (taken.length > 0) fail(409, `입고 ${taken.join(', ')}은 이미 다른 명세서에 들어 있습니다. 한 입고는 명세서 하나에만 들어갑니다.`);
}

// 이 키로 이미 저장한 명세서의 번호. 없으면 null, 내용이 다르면 409.
async function submittedBill(client, { partnerId, bill, submitKey, actorId }) {
  const { rows: [found] } = await client.query(
    `SELECT b.id, (b.partner_id, b.bill_no, b.billed_on, b.supply, b.tax, b.due_on, b.memo, b.created_by) = ($2::bigint, $3::text, $4::date, $5::bigint, $6::bigint, $7::date, $8::text, $9::bigint)
              AND ARRAY(SELECT receipt_id FROM vendor_bill_receipts WHERE bill_id = b.id ORDER BY 1) = ARRAY(SELECT unnest($10::bigint[]) ORDER BY 1) AS same
       FROM vendor_bills b WHERE b.submit_key = $1`,
    [submitKey, partnerId, bill.billNo, bill.billedOn, String(bill.supply), String(bill.tax), bill.dueOn, bill.memo, actorId, bill.receipts]);
  if (!found) return null;
  if (!found.same) fail(409, '이 화면에서 이미 저장한 명세서와 내용이 다릅니다. 저장한 것은 그대로 있습니다. 다른 명세서이면 한 번 더 눌러 주세요.', { fresh: true });
  return found.id;
}

// 명세서를 저장하고 번호를 돌려준다. 같은 화면에서 두 번 눌러 온 것은 먼저 저장한 번호를 준다. 같은 번호의 명세서가 있으면 409 와 그 billId.
export async function submitBill(pool, { values, req }) {
  const bill = readBill(values);
  const actorId = req.user.id;
  return withTransaction(pool, async (client) => {
    const partner = await lockSupplier(client, values.partner);
    if (bill.billedOn > await todayInSeoul(client)) fail(400, '명세서 날짜는 오늘까지만 적을 수 있습니다.');
    const { rows: [{ key }] } = await client.query('SELECT bill_key_of($1) AS key', [bill.billNo]);
    if (key === '') fail(400, '명세서 번호에 빈칸과 - 말고 다른 글자가 있어야 합니다.');
    if (!isKey(values.submit_key)) fail(400, '화면의 확인 값이 없습니다. 내용을 확인하고 다시 눌러 주세요.', { fresh: true });
    const before = await submittedBill(client, { partnerId: partner.id, bill, submitKey: values.submit_key, actorId });
    if (before !== null) return before;
    const { rows: [same] } = await client.query('SELECT id FROM vendor_bills WHERE partner_id = $1 AND bill_key = $2', [partner.id, key]);
    if (same) fail(409, '이미 적은 명세서입니다. 새로 저장하지 않았습니다. 지급 이력과 남은 금액을 확인해 주세요.', { billId: same.id });
    await lockReceipts(client, partner.id, bill.receipts);
    const { rows: [{ id }] } = await client.query(
      `INSERT INTO vendor_bills(partner_id, partner_name, bill_no, billed_on, supply, tax, due_on, memo, created_by, submit_key)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
      [partner.id, partner.name, bill.billNo, bill.billedOn, String(bill.supply), String(bill.tax), bill.dueOn, bill.memo, actorId, values.submit_key]);
    await client.query('INSERT INTO vendor_bill_receipts(receipt_id, bill_id) SELECT unnest($1::bigint[]), $2', [bill.receipts, id]);
    await record(client, req, {
      action: 'bill.create', resourceType: 'bill', resourceId: id, detail: { partner_id: Number(partner.id), receipt_ids: bill.receipts.map(Number) },
    });
    return id;
  });
}

// ── 차이를 보기 ──────────────────────────────────
async function lockBill(client, id) {
  await client.query('SELECT 1 FROM vendor_bills WHERE id = $1 FOR UPDATE', [id]);
  return withSums((await client.query(`${BILLS} WHERE b.id = $1`, [id])).rows[0]);
}

async function addNote(client, req, { billId, kind, amount = null, note }) {
  const { rows: [{ id }] } = await client.query(
    'INSERT INTO vendor_bill_notes(bill_id, kind, amount, note, created_by) VALUES ($1, $2, $3, $4, $5) RETURNING id',
    [billId, kind, amount === null ? null : String(amount), note, req.user.id]);
  await record(client, req, { action: `bill.${kind}`, resourceType: 'bill', resourceId: billId, detail: { note_id: Number(id) } });
}

// 공급처와 합의한 만큼 줄인다. 금액은 세금을 넣은 것이다. 충분한지는 따지지 않는다.
// seen 은 화면을 열었을 때의 남은 금액이다. 두 번 눌러 두 번 줄어드는 것을 막는다. 칸이 오지 않았으면 보지 않는다.
export async function reduceBill(pool, { id, values, req }) {
  const amount = readAmount('줄이는 금액', values.amount);
  const note = readText('합의한 내용', values.note, TEXT_MAX);
  await withTransaction(pool, async (client) => {
    const bill = await lockBill(client, id);
    if (values.seen && values.seen !== bill.left) fail(409, '화면을 연 뒤에 남은 금액이 바뀌었습니다. 방금 누른 것이 이미 들어갔는지 아래에서 확인하고 다시 적어 주세요.', { fresh: true });
    if (amount > BigInt(bill.left)) fail(409, `남은 금액은 ${won(bill.left)}입니다. 그보다 많이 줄일 수 없습니다. 이미 요청한 지급이 있으면 먼저 그만두어야 합니다.`);
    await addNote(client, req, { billId: bill.id, kind: 'reduce', amount, note });
  });
}

// 차이가 있는 채로 맞다고 본다. 줄 돈은 바뀌지 않는다.
export async function acceptBill(pool, { id, values, req }) {
  const note = readText('이유', values.note, TEXT_MAX);
  await withTransaction(pool, async (client) => {
    const bill = await lockBill(client, id);
    if (bill.gap === 0n) fail(409, '받은 것과 차이가 없는 명세서입니다.');
    if ((await client.query(`SELECT 1 FROM vendor_bill_notes WHERE bill_id = $1 AND kind = 'accept'`, [bill.id])).rowCount > 0) fail(409, '이미 그대로 인정한 명세서입니다.');
    await addNote(client, req, { billId: bill.id, kind: 'accept', note });
  });
}

// ── 지급 ─────────────────────────────────────
// 이미 요청한 지급(살아 있는 것)에 이 금액을 더하면 다른 사람의 승인이 필요한가
const needsApproval = (bill, amount) => BigInt(bill.payable) - BigInt(bill.left) + amount >= BigInt(PAY_APPROVAL_MIN);

// 지급을 요청한다. 합친 금액이 기준보다 작으면 요청과 함께 승인된 것으로 넣는다 (approved_by 는 비워 둔다).
export async function requestPayout(pool, { billId, values, req }) {
  const amount = readAmount('지급할 금액', values.amount);
  const actorId = req.user.id;
  await withTransaction(pool, async (client) => {
    const bill = await lockBill(client, billId);
    if (isKey(values.submit_key)) {
      const { rows: [found] } = await client.query(
        'SELECT (bill_id, amount, requested_by) = ($2::bigint, $3::bigint, $4::bigint) AS same FROM payments_out WHERE submit_key = $1', [values.submit_key, bill.id, String(amount), actorId]);
      if (found?.same) return;
      if (found) fail(409, '이 화면에서 이미 요청한 지급과 내용이 다릅니다. 요청한 것은 그대로 있습니다. 아래의 지급 이력을 확인하고, 더 보낼 것이면 한 번 더 눌러 주세요.', { fresh: true });
    }
    // 막힌 명세서의 화면에는 폼도 키도 없으므로 키가 없다는 것보다 먼저 알린다.
    if (bill.blocked) fail(409, '받은 것과 명세서가 다릅니다. 감액을 합의했거나 그대로 인정한다고 적은 다음에 지급을 요청할 수 있습니다.');
    if (amount > BigInt(bill.left)) fail(409, `남은 금액은 ${won(bill.left)}입니다. 그보다 많이 요청할 수 없습니다.`);
    if (!isKey(values.submit_key)) fail(400, '화면의 확인 값이 없습니다. 내용을 확인하고 다시 눌러 주세요.', { fresh: true });
    const waits = needsApproval(bill, amount);
    const { rows: [{ id }] } = await client.query(
      `INSERT INTO payments_out(bill_id, amount, status, requested_by, approved_at, submit_key)
       VALUES ($1, $2, $3, $4, CASE WHEN $3 = 'approved' THEN now() END, $5) RETURNING id`,
      [bill.id, String(amount), waits ? 'requested' : 'approved', actorId, values.submit_key]);
    await record(client, req, { action: 'payout.request', resourceType: 'payout', resourceId: id, detail: { bill_id: Number(bill.id), needs_approval: waits } });
  });
}

// 지급 줄을 잠그고 상태를 본 다음 바꾼다. from 에 없는 상태면 409.
async function movePayout(pool, { id, from, action, req }, change) {
  await withTransaction(pool, async (client) => {
    const { rows: [payout] } = await client.query('SELECT id, bill_id, status FROM payments_out WHERE id = $1 FOR UPDATE', [id]);
    if (!from.includes(payout.status)) fail(409, `지급 ${payout.id}번은 지금 '${PAYOUT_STATUS[payout.status]}' 이라 할 수 없습니다.`);
    await change(client);
    await record(client, req, { action, resourceType: 'payout', resourceId: payout.id, detail: { bill_id: Number(payout.bill_id) } });
  });
}

// 승인한다. 할 수 있는 사람인지는 경로가 policy.js 로 본다. 이체했다는 뜻이 아니다.
export async function approvePayout(pool, { id, req }) {
  await movePayout(pool, { id, from: ['requested'], action: 'payout.approve', req }, (client) => client.query(
    `UPDATE payments_out SET status = 'approved', approved_by = $2, approved_at = now() WHERE id = $1`, [id, req.user.id]));
}

// 은행에서 보낸 결과를 적는다. 보낸 날은 마감한 달이어도 그대로 적고, 장부에 넣은 날은 오늘이다.
export async function finishPayout(pool, { id, values, req }) {
  const bankRef = readText('은행의 확인 번호', values.bank_ref, BANK_REF_MAX);
  if (!isDay(values.sent_on)) fail(400, '보낸 날은 실제로 있는 날로 적어 주세요.');
  const today = await todayInSeoul(pool);
  if (values.sent_on > today) fail(400, '보낸 날은 오늘까지만 적을 수 있습니다.');
  await movePayout(pool, { id, from: ['approved'], action: 'payout.done', req }, (client) => client.query(
    `UPDATE payments_out SET status = 'done', sent_on = $2, bank_ref = $3, booked_on = $4, done_by = $5 WHERE id = $1`,
    [id, values.sent_on, bankRef, today, req.user.id]));
}

export async function stopPayout(pool, { id, values, req }) {
  const reason = readText('그만두는 이유', values.reason, TEXT_MAX);
  await movePayout(pool, { id, from: ['requested', 'approved'], action: 'payout.stop', req }, (client) => client.query(
    `UPDATE payments_out SET status = 'stopped', stop_reason = $2 WHERE id = $1`, [id, reason]));
}
