// 경비 청구: expense_claims 를 읽고 바꾸는 일은 이 파일에만 둔다.
// 결재가 바뀌는 그 트랜잭션에서 approval-effects.js 가 부른다. 여기서 오류를 던지면 결재도 되돌려진다.
//   올릴 때 submitted → 마지막 승인 때 payable(지급 대기), 반려·회수 때 released. 지급은 이 시스템 밖의 일이라 그다음 상태가 없다.
//   카드 결제(inputs.card_tx)로 한 청구는 회사가 이미 낸 돈이라 payable 대신 confirmed(확인 완료)가 된다. 카드 표는 cards.js 가 맡는다.
// 몇 원부터 결재자가 더 붙는지는 여기에 없다. 결재선 규칙 표(approval_line_rules.min_amount)에 있다.
import { isDay, seoulToday } from './approval-delegation.js';
import { linkPayment, mustBeOpen, ownPayment, paymentOfDoc, unlinkClaim } from './cards.js';
import { sniffReceipt } from './file-sniff.js';

export const AMOUNT_MAX = 10_000_000;
export const CATEGORIES = ['교통', '식비', '숙박', '물품', '기타'];
export const STATUS_NAMES = { pending: '결재 중', payable: '지급 대기', confirmed: '확인 완료', released: '반려·회수' };
export const NOT_PAID = '지급 대기는 돈을 보냈다는 뜻이 아닙니다. 지급은 이 시스템 밖에서 합니다.';
const PAID_BY_CARD = '회사 카드로 이미 낸 돈이라 따로 지급하지 않습니다.';
export const ASK_ACCOUNTING = '영수증을 얼마나 보관해야 하는지, 회사 돈으로 처리할 수 있는 항목인지는 세무·회계 담당자가 정합니다.';

const won = (n) => `${n.toLocaleString('ko-KR')}원`;

// 업무 오류. status 는 응답 코드, message 는 화면에 보여 줄 이유다.
export class ExpenseError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const bad = (message, status = 400) => { throw new ExpenseError(status, message); };

const receiptCount = async (db, docId) => (await db.query(
  'SELECT count(*)::int AS n FROM approval_attachments WHERE doc_id = $1', [docId])).rows[0].n;

// 첫 결재자가 승인했는가. 그 뒤로는 영수증을 더 받지 않는다.
const firstApproved = async (db, docId) => (await db.query(
  `SELECT 1 FROM approval_steps WHERE doc_id = $1 AND status = 'approved' LIMIT 1`, [docId])).rowCount > 0;

// 같은 사람이 같은 날 쓴 청구의 건수와 합계. 이 청구를 넣고, 반려·회수된 것은 뺀다.
async function sameDay(db, claim) {
  const { rows } = await db.query(
    `SELECT count(*)::int AS count, sum(amount)::float8 AS total FROM expense_claims
      WHERE user_id = $1 AND spent_on = $2::date AND status <> 'released'`, [claim.user_id, claim.spent_on]);
  return rows[0];
}

// 처리 중인 청구를 끝내고 그 번호를 돌려준다. 바꿀 줄이 없으면 null.
async function decide(client, docId, status) {
  const { rows } = await client.query(
    `UPDATE expense_claims SET status = $2, decided_at = now() WHERE doc_id = $1 AND status = 'pending' RETURNING id`, [docId, status]);
  return rows[0]?.id ?? null;
}

// 이은 카드 결제가 취소됐을 때의 안내. 청구는 저절로 바뀌지 않는다.
const CANCELLED = { full: '승인 취소된 결제입니다.', partial: '일부만 취소된 결제라 확인이 필요합니다.' };
const cannotApprove = (cancel) => `${CANCELLED[cancel]} 이대로는 승인할 수 없습니다. 반려하거나 회수해 주세요.`;

// 양식 EXPENSE
export const expenseEffects = {
  // 결재선을 정하는 금액. 양식의 칸이 바뀌어 금액이 정수가 아니면 0 으로 두고, submitted 가 거절한다.
  lineAmount: (values) => (Number.isInteger(values.amount) ? values.amount : 0),

  writeNotices: [
    '영수증은 올린 다음 문서 화면에서 붙입니다 (JPG, PNG, PDF). 영수증이 없으면 결재자가 승인할 수 없습니다.',
    `금액은 1원부터 ${won(AMOUNT_MAX)}까지, 항목은 ${CATEGORIES.join(', ')} 가운데 하나로 적어 주세요.`,
    ASK_ACCOUNTING,
  ],

  // 카드 결제 번호. 있으면 금액과 쓴 날은 카드 내역의 것이고, 없으면 내 돈으로 쓴 청구다.
  inputKeys: ['card_tx'],

  // 카드로 한 청구를 고쳐서 다시 올리면 늘 같은 결제로 올린다. 회사가 낸 돈이 지급 대기로 바뀌지 않게 한다.
  async inheritInputs(db, { docId }) {
    const payment = await paymentOfDoc(db, docId);
    return payment && { card_tx: String(payment.id) };
  },

  // 올릴 때는 자기 결제인지만 여기서 본다. 청구할 수 있는지는 submitted 가 본다 (이미 올린 것을 다시 보낸 요청은 처음 문서로 가야 한다).
  async fixedValues(db, { userId, inputs, opening }) {
    if (inputs.card_tx === undefined) return null;
    const payment = await ownPayment(db, userId, inputs.card_tx);
    if (opening) mustBeOpen(payment);
    return {
      title: `카드 사용 (${payment.approved_on})`,
      values: { spent_on: payment.approved_on, amount: String(payment.amount) },
      notice: `회사 카드 ${payment.last4} · ${payment.merchant} 결제를 청구합니다. 쓴 날과 금액은 카드 내역에서 가져오며 고칠 수 없습니다.`,
    };
  },

  async sameInputs(client, { docId, inputs }) {
    const payment = await paymentOfDoc(client, docId);
    return payment ? Number(payment.id) === Number(inputs.card_tx) : inputs.card_tx === undefined;
  },

  async submitted(client, { docId, requesterId, values, inputs }) {
    const payment = inputs.card_tx === undefined ? null : await ownPayment(client, requesterId, inputs.card_tx);
    if (payment) mustBeOpen(payment);
    const { spent_on: spentOn, amount, category } = values;
    if (!isDay(spentOn)) bad('쓴 날은 실제로 있는 날짜로 적어 주세요.');
    if (spentOn > await seoulToday(client)) bad('쓴 날은 오늘보다 뒤일 수 없습니다.');
    if (!Number.isInteger(amount) || amount < 1 || amount > AMOUNT_MAX) bad(`금액은 1원부터 ${won(AMOUNT_MAX)}까지 적을 수 있습니다.`);
    if (!CATEGORIES.includes(category)) bad(`항목은 ${CATEGORIES.join(', ')} 가운데 하나로 적어 주세요.`);
    const { rows: [claim] } = await client.query(
      'INSERT INTO expense_claims(doc_id, user_id, spent_on, amount, category) VALUES ($1, $2, $3::date, $4, $5) RETURNING id',
      [docId, requesterId, spentOn, amount, category]);
    if (payment) await linkPayment(client, { paymentId: payment.id, claimId: claim.id });
  },

  // 결제의 취소는 단계 사이에도 들어올 수 있으므로 단계마다 다시 본다.
  // 붙인 영수증은 지울 수 없고 첫 승인 뒤에는 붙일 수도 없으므로, 어느 단계에서 보아도 답이 같다.
  async beforeApprove(client, { docId }) {
    const cancel = (await paymentOfDoc(client, docId))?.cancel;
    if (cancel) bad(cannotApprove(cancel), 409);
    if (await receiptCount(client, docId) === 0) bad('영수증이 없어 승인할 수 없습니다. 올린 사람이 영수증을 붙인 뒤에 승인하거나, 반려해 주세요.', 409);
  },

  async beforeAttach(client, { docId, head }) {
    if (await firstApproved(client, docId)) bad('첫 결재자가 승인한 뒤에는 영수증을 더 붙일 수 없습니다. 붙인 것은 없습니다.', 409);
    const contentType = sniffReceipt(head);
    if (contentType === null) bad('경비 청구에는 JPG, PNG, PDF 파일만 붙일 수 있습니다. 이름이 아니라 파일 앞부분으로 확인합니다.');
    return { contentType };
  },

  async approved(client, { docId }) {
    const status = await paymentOfDoc(client, docId) ? 'confirmed' : 'payable';
    if (await decide(client, docId, status) === null) bad('이어진 청구가 없어 승인할 수 없습니다.', 409);
  },

  async released(client, { docId }) {
    const claimId = await decide(client, docId, 'released');
    if (claimId !== null) await unlinkClaim(client, claimId);
  },

  async detail(db, { docId, isRequester, isApprover }) {
    const { rows } = await db.query(
      `SELECT id, user_id, status, to_char(spent_on, 'YYYY-MM-DD') AS spent_on FROM expense_claims WHERE doc_id = $1`, [docId]);
    const claim = rows[0];
    if (!claim) return null;
    const pending = claim.status === 'pending';
    const receipts = await receiptCount(db, docId);
    const payment = await paymentOfDoc(db, docId);
    const notices = [];
    if (payment?.cancel && claim.status !== 'released') {
      notices.push(pending ? cannotApprove(payment.cancel)
        : `${CANCELLED[payment.cancel]} 이미 승인된 청구라 저절로 바뀌지 않습니다. 경비 담당자에게 알려 주세요.`);
    }
    if (pending && receipts === 0) {
      notices.push(isRequester
        ? '영수증을 붙여 주세요. 아래 첨부에서 JPG, PNG, PDF 를 올립니다. 영수증이 없으면 결재자가 승인할 수 없습니다.'
        : '아직 붙은 영수증이 없습니다. 이대로는 승인할 수 없습니다.');
    }
    // 다른 청구의 건수와 합계는 결재자에게만 알린다. 참조자에게는 보이지 않는다.
    if (isApprover && claim.status !== 'released') {
      const day = await sameDay(db, claim);
      if (day.count > 1) notices.push(`같은 날 청구가 더 있습니다: ${day.count}건, 합계 ${won(day.total)} (이 청구 포함)`);
    }
    if (claim.status === 'payable') notices.push(NOT_PAID);
    if (claim.status === 'confirmed') notices.push(PAID_BY_CARD);
    // 가게 이름은 올린 사람과 결재자에게만 보인다. 참조자에게는 카드로 냈다는 것만 보인다.
    const paidBy = !payment ? '내 돈' : isRequester || isApprover ? `회사 카드 ${payment.last4} · ${payment.merchant}` : '회사 카드';
    return {
      title: '경비 청구',
      rows: [['청구 번호', String(claim.id)], ['상태', STATUS_NAMES[claim.status]], ['낸 방법', paidBy], ['영수증', `${receipts}개`]],
      notices,
      attachClosed: pending && await firstApproved(db, docId) ? '첫 결재자가 승인한 뒤라 영수증을 더 붙일 수 없습니다.' : '',
    };
  },
};

// 부서 예산(78편)이 셀 청구. departmentId 는 올린 때의 부서(문서에 남은 것), docId 면 그 문서의 것만, 둘 다 없으면 모두다. 최근에 올린 것부터.
// 어느 달의 것이고 어느 상태를 세는지는 여기서 거르지 않는다. budgets.js 의 규칙이 정한다.
export async function budgetClaims(db, { departmentId = null, docId = null } = {}) {
  return (await db.query(
    `SELECT c.id, c.doc_id, c.user_id, u.display_name AS user_name, c.category, c.amount::float8 AS amount, c.status,
            d.requester_department_id AS department_id, d.requester_department_name AS department_name,
            to_char(c.spent_on, 'YYYY-MM-DD') AS spent_on, to_char(d.created_at AT TIME ZONE 'Asia/Seoul', 'YYYY-MM-DD') AS submitted_on
       FROM expense_claims c JOIN approval_docs d ON d.id = c.doc_id JOIN users u ON u.id = c.user_id
      WHERE ($1::bigint IS NULL OR d.requester_department_id = $1) AND ($2::bigint IS NULL OR c.doc_id = $2)
      ORDER BY d.created_at DESC, c.id DESC`, [departmentId, docId])).rows;
}

// 내 청구 목록과 지급 대기 합계
export async function expensesOf(db, userId) {
  const { rows } = await db.query(
    `SELECT c.id, c.doc_id, to_char(c.spent_on, 'YYYY-MM-DD') AS spent_on, c.amount::float8 AS amount, c.category, c.status, d.doc_no,
            EXISTS (SELECT 1 FROM card_claim_links l WHERE l.claim_id = c.id) AS by_card,
            (SELECT count(*)::int FROM approval_attachments a WHERE a.doc_id = c.doc_id) AS receipts
       FROM expense_claims c JOIN approval_docs d ON d.id = c.doc_id
      WHERE c.user_id = $1 ORDER BY c.spent_on DESC, c.id DESC`, [userId]);
  return { claims: rows, payable: rows.filter((c) => c.status === 'payable').reduce((sum, c) => sum + c.amount, 0) };
}

// 경비 청구 버튼에 쓸 양식 번호. 양식이 아직 없으면 undefined.
export async function expenseFormId(db) {
  return (await db.query(`SELECT id FROM approval_forms WHERE code = 'EXPENSE'`)).rows[0]?.id;
}
