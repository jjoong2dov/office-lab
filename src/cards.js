// 카드 내역: cards, card_transactions, card_claim_links 를 읽고 바꾸는 일은 이 파일에만 둔다.
// 가져온 내역은 고치지 않는다. 결제의 상태(청구 안 함, 취소됨 …)는 어디에도 저장하지 않고 볼 때마다 정한다.
// 결제 하나에 살아 있는 연결이 하나뿐인 것은 DB 의 부분 UNIQUE(card_claim_links_one_active)가 지킨다.
// 청구와 잇는 함수는 expenses.js 가 결재를 바꾸는 그 트랜잭션에서 부른다. 여기서 오류를 던지면 결재도 되돌려진다.
import { TODAY, isDay } from './approval-delegation.js';
import { record } from './audit.js';
import { parseCsv, CsvError } from './csv-read.js';
import { withTransaction } from './db.js';

export const CLAIM_DAYS = 30;   // 결제한 날부터 며칠 뒤까지 청구할 수 있나 (그 마지막 날도 된다)
export const IMPORT_MAX_BYTES = 1024 * 1024;
export const IMPORT_MAX_LINES = 2000;   // 첫 줄(칸 이름)은 세지 않는다
export const COLUMNS = ['카드끝4자리', '승인번호', '승인일', '가맹점', '금액', '원승인번호'];
const MERCHANT_MAX = 100;
const APPROVAL_NO_RE = /^[0-9A-Za-z-]{1,30}$/;
const AMOUNT_RE = /^-?\d{1,12}$/;
const SHOWN_ERRORS = 20;

export const STATE_NAMES = {
  open: '청구 안 함', claimed: '청구함', cancelled: '취소됨', cancelled_claimed: '승인 취소된 결제', late: '청구 기한 지남', check: '확인 필요',
};
// 청구할 수 없는 이유. open 만 청구할 수 있다.
const REFUSED = {
  claimed: '이미 청구한 카드 결제입니다. 한 결제는 청구 하나에만 쓸 수 있습니다.',
  cancelled: '승인이 취소된 카드 결제라 청구할 수 없습니다.',
  cancelled_claimed: '승인이 취소된 카드 결제라 청구할 수 없습니다.',
  late: `청구 기한이 지난 카드 결제입니다. 결제한 날부터 ${CLAIM_DAYS}일 안에 청구해야 합니다.`,
  check: '일부만 취소된 카드 결제라 확인이 필요합니다. 이 화면으로는 청구할 수 없습니다.',
};

// 업무 오류. status 는 응답 코드, message 는 화면에 보여 줄 이유, back 은 돌아갈 곳이다.
export class CardError extends Error {
  constructor(status, message, back = '/cards') { super(message); this.status = status; this.back = back; }
}
const bad = (message, status = 400) => { throw new CardError(status, message); };

// 파일을 가져올 수 없다. problems 는 [{ line(없으면 null), reason }]. 칸의 값은 넣지 않는다.
export class ImportError extends Error {
  constructor(problems) { super('카드 파일을 가져올 수 없습니다.'); this.problems = problems; }
}

// 결제(취소 줄이 아닌 것)와 그 상태. 상태의 뜻은 여기 하나뿐이다.
// 취소 줄은 같은 카드에서 원승인번호가 같은 결제에 붙는다. 승인번호는 날이 지나 다시 쓰일 수 있으므로, 취소한 날까지의 결제 가운데 가장 나중 것이다.
//   cancel: 'full' 금액이 같은 취소가 있다, 'partial' 금액이 다른 취소만 있다, null 취소가 없다.
const PAYMENTS = `
  SELECT p.*, CASE
           WHEN p.cancel = 'full' THEN CASE WHEN p.doc_id IS NULL THEN 'cancelled' ELSE 'cancelled_claimed' END
           WHEN p.cancel = 'partial' THEN 'check'
           WHEN p.doc_id IS NOT NULL THEN 'claimed'
           WHEN p.on_day + ${CLAIM_DAYS} < ${TODAY} THEN 'late'
           ELSE 'open' END AS state
    FROM (
      SELECT t.id, c.user_id, c.last4, t.approved_on AS on_day, to_char(t.approved_on, 'YYYY-MM-DD') AS approved_on,
             t.merchant, t.amount::float8 AS amount, d.id AS doc_id, d.doc_no, x.cancelled_amount,
             CASE WHEN x.is_full THEN 'full' WHEN x.cancelled_amount IS NOT NULL THEN 'partial' END AS cancel
        FROM card_transactions t
        JOIN cards c ON c.id = t.card_id
        LEFT JOIN card_claim_links l ON l.transaction_id = t.id AND l.active
        LEFT JOIN expense_claims e ON e.id = l.claim_id
        LEFT JOIN approval_docs d ON d.id = e.doc_id
       CROSS JOIN LATERAL (
         SELECT bool_or(k.amount = -t.amount) AS is_full, sum(-k.amount)::float8 AS cancelled_amount
           FROM card_transactions k
          WHERE k.card_id = t.card_id AND k.amount < 0 AND k.original_approval_no = t.approval_no AND k.approved_on >= t.approved_on
            AND NOT EXISTS (
              SELECT 1 FROM card_transactions n
               WHERE n.card_id = t.card_id AND n.amount > 0 AND n.approval_no = t.approval_no
                 AND n.approved_on > t.approved_on AND n.approved_on <= k.approved_on)) x
       WHERE t.amount > 0) p`;

// 내 카드의 결제 목록. 최근 것이 위다.
export async function paymentsOf(db, userId) {
  return (await db.query(`${PAYMENTS} WHERE p.user_id = $1 ORDER BY p.on_day DESC, p.id DESC`, [userId])).rows;
}

// 이 사람 카드의 결제 한 건. 없는 것과 남의 것은 같은 말로 거절한다. 청구할 수 있는지는 보지 않는다.
export async function ownPayment(db, userId, rawId) {
  const row = typeof rawId === 'string' && /^\d{1,15}$/.test(rawId)
    ? (await db.query(`${PAYMENTS} WHERE p.id = $1 AND p.user_id = $2`, [rawId, userId])).rows[0] : undefined;
  return row ?? bad('청구할 수 없는 카드 결제입니다. 카드 내역에서 다시 골라 주세요.');
}

export function mustBeOpen(payment) {
  if (payment.state !== 'open') bad(REFUSED[payment.state]);
}

// 청구에 잇는다. 동시에 온 다른 청구가 먼저 이었으면 DB 의 부분 UNIQUE 에 걸려 줄이 생기지 않는다.
export async function linkPayment(client, { paymentId, claimId }) {
  const { rowCount } = await client.query(
    `INSERT INTO card_claim_links(transaction_id, claim_id) VALUES ($1, $2)
     ON CONFLICT (transaction_id) WHERE active DO NOTHING`, [paymentId, claimId]);
  if (rowCount === 0) bad(REFUSED.claimed);
}

// 반려·회수된 청구의 연결을 푼다. 줄은 남는다.
export async function unlinkClaim(client, claimId) {
  await client.query('UPDATE card_claim_links SET active = false WHERE claim_id = $1 AND active', [claimId]);
}

// 이 청구 문서에 이은 결제. 풀린 연결도 찾는다. 카드로 한 청구가 아니면 null.
export async function paymentOfDoc(db, docId) {
  return (await db.query(
    `${PAYMENTS} WHERE p.id = (SELECT l.transaction_id FROM card_claim_links l JOIN expense_claims e ON e.id = l.claim_id WHERE e.doc_id = $1)`,
    [docId])).rows[0] ?? null;
}

const oneLine = (v) => v.replace(/\s+/g, ' ').trim();

// 한 줄의 모양을 본다. 맞으면 { row }, 아니면 { reason }. reason 에 칸의 값을 넣지 않는다 (카드번호 전체가 들어 있을 수 있다).
function readRow(cells) {
  if (cells.length !== COLUMNS.length) return { reason: `칸이 ${COLUMNS.length}개여야 합니다.` };
  const [last4, approvalNo, approvedOn, merchant, amount, original] = cells.map(oneLine);
  if (!/^\d{4}$/.test(last4)) return { reason: '카드 칸에는 끝 네 자리 숫자만 적습니다.' };
  if (!APPROVAL_NO_RE.test(approvalNo)) return { reason: '승인번호는 숫자·영문·- 로 30자까지입니다.' };
  if (!isDay(approvedOn)) return { reason: '승인일은 실제로 있는 날짜를 YYYY-MM-DD 로 적습니다.' };
  if (merchant === '' || [...merchant].length > MERCHANT_MAX || merchant.includes('\0')) return { reason: `가맹점은 1~${MERCHANT_MAX}자입니다.` };
  if (!AMOUNT_RE.test(amount) || Number(amount) === 0) return { reason: '금액은 0 이 아닌 정수를 쉼표 없이 적습니다.' };
  if (original !== '' && !APPROVAL_NO_RE.test(original)) return { reason: '원승인번호는 숫자·영문·- 로 30자까지입니다.' };
  if (Number(amount) < 0 && original === '') return { reason: '승인 취소(음수 금액)에는 원승인번호가 있어야 합니다.' };
  if (Number(amount) > 0 && original !== '') return { reason: '원승인번호는 승인 취소(음수 금액)에만 적습니다.' };
  return { row: { last4, approvalNo, approvedOn, merchant, amount: Number(amount), original: original || null } };
}

// 파일 내용(Buffer)을 줄로 읽는다. 하나라도 틀리면 ImportError. 줄 번호는 파일의 줄이다 (첫 줄이 1).
export function readCardFile(content) {
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(content);
  } catch {
    throw new ImportError([{ line: null, reason: 'UTF-8 로 저장한 CSV 파일이 아닙니다.' }]);
  }
  let parsed;
  try {
    parsed = parseCsv(text);
  } catch (e) {
    if (e instanceof CsvError) throw new ImportError([{ line: e.line, reason: e.message }]);
    throw e;
  }
  const [head, ...body] = parsed;
  if (!head || head.length !== COLUMNS.length || head.some((c, i) => c.trim() !== COLUMNS[i])) {
    throw new ImportError([{ line: 1, reason: `첫 줄은 ${COLUMNS.join(',')} 이어야 합니다.` }]);
  }
  const height = (cells) => 1 + cells.reduce((n, c) => n + c.split('\n').length - 1, 0);   // 따옴표 안의 줄바꿈까지 센 줄 수
  const rows = [];
  const problems = [];
  let line = 1 + height(head);
  for (const cells of body) {
    if (cells.length > 1 || cells[0].trim() !== '') {   // 빈 줄은 건너뛴다
      const { row, reason } = readRow(cells);
      if (row) rows.push({ line, ...row });
      else problems.push({ line, reason });
    }
    line += height(cells);
  }
  if (rows.length + problems.length > IMPORT_MAX_LINES) {
    throw new ImportError([{ line: null, reason: `한 번에 ${IMPORT_MAX_LINES.toLocaleString('ko-KR')}줄까지 가져올 수 있습니다. 나눠서 올려 주세요.` }]);
  }
  if (problems.length > SHOWN_ERRORS) {
    const more = problems.length - SHOWN_ERRORS;
    throw new ImportError([...problems.slice(0, SHOWN_ERRORS), { line: null, reason: `이 밖에 틀린 줄이 ${more}개 더 있습니다.` }]);
  }
  if (problems.length > 0) throw new ImportError(problems);
  return rows;
}

// 한 줄을 넣는다. 'added', 'same', 또는 넣지 않은 이유(글).
async function putRow(client, cardId, r) {
  if (r.amount < 0) {
    const original = await client.query(
      `SELECT 1 FROM card_transactions WHERE card_id = $1 AND amount > 0 AND approval_no = $2 AND approved_on <= $3::date LIMIT 1`,
      [cardId, r.original, r.approvedOn]);
    if (original.rowCount === 0) return { reason: '취소의 원래 결제를 찾지 못했습니다.' };
  }
  const { rowCount } = await client.query(
    `INSERT INTO card_transactions(card_id, approval_no, approved_on, merchant, amount, original_approval_no)
     VALUES ($1, $2, $3::date, $4, $5, $6) ON CONFLICT (card_id, approval_no, approved_on) DO NOTHING`,
    [cardId, r.approvalNo, r.approvedOn, r.merchant, r.amount, r.original]);
  if (rowCount > 0) return 'added';
  const { rows: [{ same }] } = await client.query(
    `SELECT merchant = $4 AND amount = $5 AND original_approval_no IS NOT DISTINCT FROM $6 AS same
       FROM card_transactions WHERE card_id = $1 AND approval_no = $2 AND approved_on = $3::date`,
    [cardId, r.approvalNo, r.approvedOn, r.merchant, r.amount, r.original]);
  return same ? 'same' : { reason: '이미 있는 결제인데 금액이나 가맹점, 원승인번호가 다릅니다. 있던 것을 바꾸지 않았습니다.' };
}

// 파일을 가져온다. 넣는 것과 기록이 한 트랜잭션이다. { added, same, skipped: [{ line, reason }] }
export async function importCards(pool, { content, req }) {
  const rows = readCardFile(content);
  return withTransaction(pool, async (client) => {
    // 겹치는 파일을 동시에 가져오면 서로의 줄을 기다리다 멈출 수 있어 한 번에 하나씩 한다.
    await client.query(`SELECT pg_advisory_xact_lock(hashtextextended('card-import', 0))`);
    const cards = new Map((await client.query('SELECT id, last4 FROM cards')).rows.map((c) => [c.last4, c.id]));
    const out = { added: 0, same: 0, skipped: [] };
    // 결제를 먼저, 취소를 나중에 넣는다. 파일에서 취소가 앞에 있어도 원래 결제를 찾는다.
    for (const r of [...rows.filter((x) => x.amount > 0), ...rows.filter((x) => x.amount < 0)]) {
      const done = cards.has(r.last4) ? await putRow(client, cards.get(r.last4), r) : { reason: '등록되지 않은 카드입니다.' };
      if (typeof done === 'string') out[done] += 1;
      else out.skipped.push({ line: r.line, reason: done.reason });
    }
    out.skipped.sort((a, b) => a.line - b.line);
    await record(client, req, { action: 'card.import', detail: { added: out.added, same: out.same, skipped: out.skipped.length } });
    return out;
  });
}
