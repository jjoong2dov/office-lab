// 입금과 잇기: payments_in, payment_in_cancels, due_settlements 를 읽고 쓰는 일은 이 파일에만 둔다.
// 입금액은 통장에 들어온 그대로 두고, 어느 받을 돈에 이었는지는 따로 적는다. 지우지 않고 풀기(반대 기록)와 취소를 더한다.
// 남은 금액은 DB 함수 due_balance(받을 돈)와 payment_left(입금)로만 구한다. 한도는 여기서 먼저 보고 DB 트리거가 한 번 더 막는다.
// 잠그는 순서: 입금 → 받을 돈(번호순). 잠근 다음의 문장으로 남은 금액을 읽는다. 금액은 BigInt 로만 셈한다.
import { isDay } from './approval-delegation.js';
import { record } from './audit.js';
import { withTransaction } from './db.js';
import { DUE_TOTAL_MAX, dueBoard } from './dues.js';
import { isKey } from './orders.js';
import { todayInSeoul } from './stock.js';

export const WRITEOFF_FREE_MAX = 500;   // 마감 담당이 아니어도 혼자 정리할 수 있는 차액 (한 번에)
export const WRITEOFF_REASONS = { fee: '이체 수수료', discount: '합의한 할인', other: '기타' };
export const PAYMENT_MAX = DUE_TOTAL_MAX;
export const PAYER_MAX = 60;
export const TEXT_MAX = 200;   // 메모, 합의한 내용, 취소 이유

// 업무 오류. status 는 응답 코드, message 는 화면에 보여 줄 말이다.
// fresh 면 적던 것을 버리고 화면을 새로 그린다 (입금 쓰기에서는 새 submit_key 로 다시 그린다).
export class PaymentError extends Error {
  constructor(status, message, { fresh = false } = {}) { super(message); this.status = status; this.fresh = fresh; }
}
const fail = (status, message, options) => { throw new PaymentError(status, message, options); };
const toId = (v) => (/^\d{1,15}$/.test(String(v)) ? String(BigInt(v)) : null);
const won = (n) => `${BigInt(n).toLocaleString('ko-KR')}원`;

// ── 칸의 규칙 (400) ───────────────────────────────
function readAmount(label, text) {
  const amount = /^\d{1,13}$/.test(text.trim()) ? BigInt(text.trim()) : 0n;
  if (amount < 1n || amount > BigInt(PAYMENT_MAX)) fail(400, `${label}은 1원부터 ${won(PAYMENT_MAX)}까지의 정수를 쉼표 없이 적어 주세요.`);
  return amount;
}
function readText(label, value, max, { empty = false } = {}) {
  const text = value.trim();
  if (text === '' && empty) return '';
  if (text === '' || [...text].length > max || /\p{Cc}/u.test(text)) fail(400, `${label} 칸은 1자에서 ${max}자 사이로 한 줄에 적어 주세요.`);
  return text;
}

// 이을 금액. body 의 alloc_<받을 돈 번호> 칸에서 빈칸과 0 을 빼고 { dueId, amount } 로, 번호순으로.
function readAllocations(body) {
  const out = new Map();
  for (const [name, value] of Object.entries(body ?? {})) {
    if (!name.startsWith('alloc_')) continue;
    const dueId = toId(name.slice('alloc_'.length));
    if (dueId === null || typeof value !== 'string' || out.has(dueId)) fail(400, '이을 받을 돈의 번호가 맞지 않습니다.');
    if (/^0*$/.test(value.trim())) continue;
    out.set(dueId, readAmount('이을 금액', value));
  }
  if (out.size === 0) fail(400, '이을 금액을 하나 이상 적어 주세요.');
  return [...out].map(([dueId, amount]) => ({ dueId, amount })).sort((a, b) => (BigInt(a.dueId) < BigInt(b.dueId) ? -1 : 1));
}

export function readWriteoff({ amount, reason_code: reasonCode, note }) {
  if (!Object.hasOwn(WRITEOFF_REASONS, reasonCode)) fail(400, '차액의 사유를 골라 주세요.');
  return { amount: readAmount('정리할 차액', amount), reasonCode, note: readText('메모', note, TEXT_MAX) };
}

// 화면을 열었을 때의 남은 금액(seen)이 지금과 다르면 막는다. 두 번 누르거나 다른 사람이 먼저 이은 경우다. 칸이 오지 않았으면 보지 않는다.
function checkSeen(seen, now) {
  if (seen && seen !== String(now)) fail(409, '화면을 연 뒤에 남은 금액이 바뀌었습니다. 방금 누른 것이 이미 들어갔는지 아래에서 확인하고 다시 적어 주세요.', { fresh: true });
}

// ── 읽기 ─────────────────────────────────────
const PAYMENTS = `SELECT p.id, p.partner_id, a.name AS partner, p.payer_name, to_char(p.paid_on, 'YYYY-MM-DD') AS paid_on, to_char(p.booked_on, 'YYYY-MM-DD') AS booked_on,
            p.amount, p.memo, p.created_at, u.display_name AS creator, payment_left(p.id) AS left, payment_linked(p.id) AS linked,
            c.payment_id IS NOT NULL AS cancelled, c.reason AS cancel_reason, to_char(c.cancelled_on, 'YYYY-MM-DD') AS cancelled_on, cu.display_name AS canceller
       FROM payments_in p JOIN users u ON u.id = p.created_by LEFT JOIN partners a ON a.id = p.partner_id
       LEFT JOIN payment_in_cancels c ON c.payment_id = p.id LEFT JOIN users cu ON cu.id = c.cancelled_by`;

// 거래처의 돈으로 세는 입금: 취소하지 않았고 거래처를 아는 것. 아직 안 이은 돈도 들어간다. 잔액표(statements.js)와 약속(contacts.js)이 쓴다.
export const RECEIVED = `SELECT p.id, p.partner_id, p.paid_on AS on_day, p.amount, p.created_at FROM payments_in p
  WHERE p.partner_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM payment_in_cancels c WHERE c.payment_id = p.id)`;

// 풀지 않은 차액 정리. 잔액표가 쓴다.
export const WRITEOFFS = `SELECT s.id, d.partner_id, s.booked_on AS on_day, s.amount, s.created_at FROM due_settlements s JOIN dues d ON d.id = s.due_id
  WHERE s.kind = 'writeoff' AND s.reverses_id IS NULL AND NOT EXISTS (SELECT 1 FROM due_settlements r WHERE r.reverses_id = s.id)`;

// 최근에 들어온 것부터. totalLeft 는 아직 안 이은 돈의 합(BigInt)이고, leftOnly 여도 같다.
export async function listPayments(db, { leftOnly = false } = {}) {
  const { rows } = await db.query(`${PAYMENTS} ORDER BY p.paid_on DESC, p.id DESC`);
  return {
    payments: leftOnly ? rows.filter((p) => BigInt(p.left) > 0n) : rows,
    totalLeft: rows.reduce((sum, p) => sum + BigInt(p.left), 0n),
  };
}

// undone_by 는 이 기록을 푼 기록의 번호 (없으면 null)
const SETTLEMENTS = `SELECT s.id, s.kind, s.due_id, s.payment_id, s.credit_due_id, s.amount, s.reason_code, s.note, to_char(s.booked_on, 'YYYY-MM-DD') AS booked_on,
            s.reverses_id, r.id AS undone_by, u.display_name AS creator
       FROM due_settlements s JOIN users u ON u.id = s.created_by LEFT JOIN due_settlements r ON r.reverses_id = s.id`;

// 이 받을 돈을 줄인 기록과, 이 줄에서 다른 줄로 충당한 기록
export async function settlementsOfDue(db, dueId) {
  return (await db.query(`${SETTLEMENTS} WHERE s.due_id = $1 OR s.credit_due_id = $1 ORDER BY s.id`, [dueId])).rows;
}

// 이 거래처의 돌려줄 돈 (남은 금액이 음수인 줄)
export async function creditsOf(db, partnerId) {
  return (await dueBoard(db, { partnerId })).dues.filter((d) => BigInt(d.balance) < 0n);
}

// 입금 하나와 이은 기록, 그리고 이을 수 있는 받을 돈(dues). 받을 날이 이른 것부터 안 이은 돈을 채운 값이 proposed 다. 없으면 null.
export async function findPayment(db, id) {
  if (toId(id) === null) return null;
  const { rows: [payment] } = await db.query(`${PAYMENTS} WHERE p.id = $1`, [id]);
  if (!payment) return null;
  const { rows: settlements } = await db.query(`${SETTLEMENTS} WHERE s.payment_id = $1 ORDER BY s.id`, [id]);
  const open = payment.cancelled || payment.partner_id === null ? []
    : (await dueBoard(db, { partnerId: payment.partner_id })).dues.filter((d) => BigInt(d.balance) > 0n);
  let rest = BigInt(payment.left);
  const dues = open.map((d) => {
    const proposed = rest < BigInt(d.balance) ? rest : BigInt(d.balance);
    rest -= proposed;
    return { ...d, proposed };
  });
  return { ...payment, settlements, dues };
}

// 이 날들에 들어온 입금 (취소한 것도). 통장 파일의 줄과 같은 돈인지 볼 때 쓴다. 번호순.
export async function paymentsOn(db, days) {
  return (await db.query(
    `SELECT p.id, to_char(p.paid_on, 'YYYY-MM-DD') AS paid_on, p.payer_name, p.amount, c.payment_id IS NOT NULL AS cancelled
       FROM payments_in p LEFT JOIN payment_in_cancels c ON c.payment_id = p.id WHERE p.paid_on = ANY($1::date[]) ORDER BY p.id`, [days])).rows;
}

// 번호로 고른 입금. 순서는 정하지 않는다.
export async function paymentsByIds(db, ids) {
  return (await db.query(`${PAYMENTS} WHERE p.id = ANY($1::bigint[])`, [ids])).rows;
}

// 보낸 이름마다 가장 최근에 정한 거래처 { payer_name, partner_id }. 최근에 정한 것부터. 취소한 입금은 보지 않는다.
export async function decidedPayers(db) {
  return (await db.query(
    `SELECT payer_name, partner_id FROM (
       SELECT DISTINCT ON (p.payer_name) p.id, p.payer_name, p.partner_id, p.partner_set_at FROM payments_in p
        WHERE p.partner_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM payment_in_cancels c WHERE c.payment_id = p.id)
        ORDER BY p.payer_name, p.partner_set_at DESC, p.id DESC) x
      ORDER BY partner_set_at DESC, id DESC`)).rows;
}

// ── 잠그기 ────────────────────────────────────
// 통장 줄을 입금에 이을 때는 bank-files.js 도 부른다.
export async function lockPayment(client, id) {
  if (toId(id) === null) fail(404, '없는 입금입니다.');
  const { rowCount } = await client.query('SELECT 1 FROM payments_in WHERE id = $1 FOR UPDATE', [id]);
  if (rowCount === 0) fail(404, '없는 입금입니다.');
  const { rows: [payment] } = await client.query(`${PAYMENTS} WHERE p.id = $1`, [id]);
  return payment;
}

// 원래 줄들을 번호순으로 잠그고 번호마다 { partner_id, balance } 를 돌려준다. 없거나 원래 줄이 아니면 400.
async function lockDues(client, ids) {
  await client.query('SELECT 1 FROM dues WHERE id = ANY($1::bigint[]) ORDER BY id FOR UPDATE', [ids]);
  const { rows } = await client.query(
    'SELECT id, partner_id, due_balance(id) AS balance FROM dues WHERE id = ANY($1::bigint[]) AND root_id IS NULL', [ids]);
  if (rows.length !== new Set(ids).size) fail(400, '없는 받을 돈입니다.');
  return new Map(rows.map((d) => [d.id, d]));
}

async function lockPartner(client, id) {
  const { rows: [partner] } = toId(id) === null ? { rows: [] }
    : await client.query('SELECT id, kind FROM partners WHERE id = $1 FOR SHARE', [id]);
  if (!partner) fail(400, '없는 거래처입니다.');
  if (partner.kind === 'supplier') fail(400, '매입만 하는 거래처입니다. 고객인 거래처를 골라 주세요.');
  return partner.id;
}

// ── 입금 ─────────────────────────────────────
// 입금 한 줄을 넣고 { id, created } 를 돌려준다. 같은 submit_key 가 이미 있으면 넣지 않고 그 번호를 준다. 트랜잭션 안에서만 부른다.
// partnerId 가 빈칸이면 거래처를 모르는 돈이다. 지난 거래의 돈일 수 있어 사용 중지한 거래처도 받는다.
export async function addPayment(client, { partnerId, payerName, paidOn, amount, memo, submitKey, actorId }) {
  const payer = readText('보낸 이름', payerName, PAYER_MAX);
  const text = readText('메모', memo, TEXT_MAX, { empty: true });
  const value = readAmount('들어온 금액', amount);
  if (!isDay(paidOn)) fail(400, '들어온 날은 실제로 있는 날로 적어 주세요.');
  const today = await todayInSeoul(client);
  if (paidOn > today) fail(400, '들어온 날은 오늘까지만 적을 수 있습니다.');
  if (!isKey(submitKey)) fail(400, '화면의 확인 값이 없습니다. 내용을 확인하고 다시 눌러 주세요.', { fresh: true });
  const partner = partnerId === '' ? null : await lockPartner(client, partnerId);
  const { rows: [made] } = await client.query(
    `INSERT INTO payments_in(partner_id, payer_name, paid_on, booked_on, amount, memo, created_by, submit_key)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT (submit_key) DO NOTHING RETURNING id`,
    [partner, payer, paidOn, today, String(value), text, actorId, submitKey]);
  if (made) return { id: made.id, created: true };
  // 거래처는 저장한 다음에 바뀌었을 수 있어 견주지 않는다.
  const { rows: [same] } = await client.query(
    `SELECT id FROM payments_in WHERE submit_key = $1 AND (payer_name, paid_on, amount, memo, created_by) = ($2, $3::date, $4::bigint, $5, $6::bigint)`,
    [submitKey, payer, paidOn, String(value), text, actorId]);
  if (!same) fail(409, '이 화면에서 이미 저장한 입금과 내용이 다릅니다. 저장한 것은 그대로 있습니다. 목록을 확인하고, 다른 입금이면 한 번 더 눌러 주세요.', { fresh: true });
  return { id: same.id, created: false };
}

export async function submitPayment(pool, { values, req }) {
  return withTransaction(pool, async (client) => {
    const { id, created } = await addPayment(client, {
      partnerId: values.partner, payerName: values.payer_name, paidOn: values.paid_on, amount: values.amount, memo: values.memo,
      submitKey: values.submit_key, actorId: req.user.id,
    });
    if (created) await record(client, req, { action: 'payment.create', resourceType: 'payment', resourceId: id });
    return id;
  });
}

// 거래처를 정하거나 바꾼다. 빈칸이면 다시 모르는 돈으로 둔다.
export async function setPaymentPartner(pool, { id, partnerId, req }) {
  await withTransaction(pool, async (client) => {
    const payment = await lockPayment(client, id);
    if (payment.cancelled) fail(409, '취소한 입금입니다.');
    if (BigInt(payment.linked) !== 0n) fail(409, '이은 것이 있는 입금은 거래처를 바꿀 수 없습니다. 이은 것을 모두 푼 다음에 바꿔 주세요.');
    const partner = partnerId === '' ? null : await lockPartner(client, partnerId);
    if (partner === payment.partner_id) return;
    await client.query('UPDATE payments_in SET partner_id = $2 WHERE id = $1', [payment.id, partner]);
    await record(client, req, {
      action: 'payment.partner', resourceType: 'payment', resourceId: payment.id,
      detail: { from: payment.partner_id === null ? null : Number(payment.partner_id), to: partner === null ? null : Number(partner) },
    });
  });
}

export async function cancelPayment(pool, { id, reason, req }) {
  const text = readText('취소 이유', reason, TEXT_MAX);
  await withTransaction(pool, async (client) => {
    const payment = await lockPayment(client, id);
    if (payment.cancelled) fail(409, '이미 취소한 입금입니다.');
    if (BigInt(payment.linked) !== 0n) fail(409, '이은 것이 남아 있습니다. 모두 푼 다음에 취소해 주세요.');
    await client.query('INSERT INTO payment_in_cancels(payment_id, reason, cancelled_by, cancelled_on) VALUES ($1, $2, $3, $4)',
      [payment.id, text, req.user.id, await todayInSeoul(client)]);
    await record(client, req, { action: 'payment.cancel', resourceType: 'payment', resourceId: payment.id });
  });
}

// ── 잇기·충당·차액 정리·풀기 ─────────────────────────
async function addSettlement(client, { kind, dueId, paymentId = null, creditDueId = null, amount, reasonCode = null, note = '', reversesId = null, actorId }) {
  return (await client.query(
    `INSERT INTO due_settlements(kind, due_id, payment_id, credit_due_id, amount, reason_code, note, booked_on, created_by, reverses_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
    [kind, dueId, paymentId, creditDueId, String(amount), reasonCode, note, await todayInSeoul(client), actorId, reversesId])).rows[0].id;
}
const overBalance = (dueId, balance) => fail(409, BigInt(balance) > 0n
  ? `받을 돈 ${dueId}번의 남은 금액은 ${won(balance)}입니다. 그보다 많이 적을 수 없습니다.` : `받을 돈 ${dueId}번에는 더 받을 금액이 없습니다.`);

// 입금 하나를 받을 돈 여러 개에 잇는다. 하나라도 막히면 아무것도 저장하지 않는다.
export async function allocatePayment(pool, { id, body, req }) {
  const lines = readAllocations(body);
  await withTransaction(pool, async (client) => {
    const payment = await lockPayment(client, id);
    if (payment.cancelled) fail(409, '취소한 입금은 이을 수 없습니다.');
    if (payment.partner_id === null) fail(409, '거래처를 먼저 정해 주세요.');
    checkSeen(body.seen, payment.left);
    const sum = lines.reduce((n, l) => n + l.amount, 0n);
    if (sum > BigInt(payment.left)) fail(409, `아직 안 이은 돈은 ${won(payment.left)}인데 ${won(sum)}을 이으려고 했습니다.`);
    const dues = await lockDues(client, lines.map((l) => l.dueId));
    for (const { dueId, amount } of lines) {
      const due = dues.get(dueId);
      if (due.partner_id !== payment.partner_id) fail(409, `받을 돈 ${dueId}번은 다른 거래처의 것입니다.`);
      if (amount > BigInt(due.balance)) overBalance(dueId, due.balance);
      await addSettlement(client, { kind: 'payment', dueId, paymentId: payment.id, amount, actorId: req.user.id });
    }
    await record(client, req, {
      action: 'payment.allocate', resourceType: 'payment', resourceId: payment.id, detail: { due_ids: lines.map((l) => Number(l.dueId)) },
    });
  });
}

// 모자란 차액을 정리한다. input 은 readWriteoff 의 결과다. 한도(WRITEOFF_FREE_MAX)는 경로가 policy.js 로 본다.
export async function writeOff(pool, { dueId, input, seen, req }) {
  await withTransaction(pool, async (client) => {
    const { balance } = (await lockDues(client, [dueId])).get(dueId);
    checkSeen(seen, balance);
    if (input.amount > BigInt(balance)) overBalance(dueId, balance);
    const id = await addSettlement(client, { kind: 'writeoff', dueId, ...input, actorId: req.user.id });
    await record(client, req, { action: 'due.writeoff', resourceType: 'due', resourceId: dueId, detail: { settlement_id: Number(id), reason_code: input.reasonCode } });
  });
}

// 돌려줄 돈(from)을 이 받을 돈에 충당한다. 입금과는 관계없다.
export async function applyCredit(pool, { dueId, values, req }) {
  const from = toId(values.from);
  if (from === null || from === dueId) fail(400, '충당할 돌려줄 돈을 골라 주세요.');
  const amount = readAmount('충당할 금액', values.amount);
  const note = readText('합의한 내용', values.note, TEXT_MAX);
  await withTransaction(pool, async (client) => {
    const dues = await lockDues(client, [from, dueId]);
    const [source, due] = [dues.get(from), dues.get(dueId)];
    if (source.partner_id !== due.partner_id) fail(409, '다른 거래처의 돌려줄 돈은 충당할 수 없습니다.');
    checkSeen(values.seen, due.balance);
    if (BigInt(source.balance) >= 0n) fail(409, `${from}번에는 돌려줄 돈이 남아 있지 않습니다.`);
    if (amount > -BigInt(source.balance)) fail(409, `${from}번의 돌려줄 돈은 ${won(-BigInt(source.balance))}입니다. 그보다 많이 충당할 수 없습니다.`);
    if (amount > BigInt(due.balance)) overBalance(dueId, due.balance);
    const id = await addSettlement(client, { kind: 'credit', dueId, creditDueId: from, amount, note, actorId: req.user.id });
    await record(client, req, { action: 'due.credit', resourceType: 'due', resourceId: dueId, detail: { settlement_id: Number(id), from_due_id: Number(from) } });
  });
}

// 기록 하나를 푼다. 같은 내용의 반대 기록을 넣고 원래 기록({ payment_id, due_id })을 돌려준다.
export async function undoSettlement(pool, { id, req }) {
  if (toId(id) === null) fail(404, '없는 기록입니다.');
  return withTransaction(pool, async (client) => {
    // 추가만 하는 표라 잠그기 전에 읽어도 바뀌지 않는다. 이미 풀었는지만 잠근 다음에 본다.
    const { rows: [s] } = await client.query('SELECT * FROM due_settlements WHERE id = $1', [id]);
    if (!s) fail(404, '없는 기록입니다.');
    if (s.reverses_id !== null) fail(409, '푼 기록은 다시 풀 수 없습니다. 필요하면 새로 이어 주세요.');
    if (s.payment_id !== null) await lockPayment(client, s.payment_id);
    await lockDues(client, [s.due_id, s.credit_due_id].filter((v) => v !== null));
    if ((await client.query('SELECT 1 FROM due_settlements WHERE reverses_id = $1', [s.id])).rowCount > 0) fail(409, '이미 푼 기록입니다.');
    await addSettlement(client, {
      kind: s.kind, dueId: s.due_id, paymentId: s.payment_id, creditDueId: s.credit_due_id, amount: s.amount,
      reasonCode: s.reason_code, note: s.note, reversesId: s.id, actorId: req.user.id,
    });
    await record(client, req, { action: 'settlement.undo', resourceType: 'settlement', resourceId: s.id });
    return s;
  });
}
