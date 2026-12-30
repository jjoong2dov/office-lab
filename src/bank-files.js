// 통장 파일: bank_imports, bank_rows 를 읽고 쓰는 일은 이 파일에만 둔다. 입금을 만드는 것은 payments.js 의 addPayment 다.
// 파일의 입금 줄은 새로 넣음·이미 있음·확인 필요 가운데 하나다. 겹칠 수 있는 줄은 지우지도 넣지도 않고 사람이 정한다.
// 가져오기는 한 번에 하나씩 한다(advisory lock). 정할 때 잠그는 순서는 통장 줄 → 입금이다.
import crypto from 'node:crypto';
import { isDay } from './approval-delegation.js';
import { record } from './audit.js';
import { CsvError, readCsvFile } from './csv-read.js';
import { withTransaction } from './db.js';
import { payerKey, suggestPartners } from './payment-suggest.js';
import { PAYER_MAX, PAYMENT_MAX, TEXT_MAX, addPayment, lockPayment, paymentsByIds, paymentsOn } from './payments.js';
import { todayInSeoul } from './stock.js';

export const BANK_MAX_BYTES = 1024 * 1024;
export const BANK_MAX_LINES = 2000;   // 첫 줄(칸 이름)은 세지 않는다
export const BANK_COLUMNS = ['거래일', '거래번호', '보낸이름', '입금액', '출금액', '적요'];
const TX_MAX = 50;
const SHOWN_ERRORS = 20;

// 업무 오류. importId 는 같은 파일을 이미 올렸을 때 그 번호다.
export class BankError extends Error {
  constructor(status, message, { importId = null } = {}) { super(message); this.status = status; this.importId = importId; }
}
const fail = (status, message, options) => { throw new BankError(status, message, options); };

// 파일을 가져올 수 없다. problems 는 [{ line(없으면 null), reason }]. 칸의 값은 넣지 않는다.
export class BankFileError extends Error {
  constructor(problems) { super('통장 파일을 가져올 수 없습니다.'); this.problems = problems; }
}

// ── 파일 읽기 ───────────────────────────────────
const oneLine = (v) => v.replace(/\s+/g, ' ').trim();
// 이름이나 적요에 계좌번호가 섞여 올 수 있다. 숫자가 10개 넘게 이어지면(사이의 - 포함) 끝 네 자리만 남긴다.
const hideAccount = (v) => v.replace(/\d(?:-?\d){9,}/g, (m) => `***${m.replaceAll('-', '').slice(-4)}`);
const okText = (v, max) => [...v].length <= max && !/\p{Cc}/u.test(v);

// 1,000 처럼 세 자리마다 쉼표가 있는 것도 읽는다. 1원부터 PAYMENT_MAX 까지의 정수가 아니면 null.
function toAmount(text) {
  if (!/^(?:\d{1,13}|\d{1,3}(?:,\d{3}){1,4})$/.test(text)) return null;
  const n = BigInt(text.replaceAll(',', ''));
  return n >= 1n && n <= BigInt(PAYMENT_MAX) ? n : null;
}

// 한 줄의 모양을 본다. 맞으면 { row }, 아니면 { reason }. 출금 줄은 이름을 보지 않는다 (저장하지 않는다).
function readRow(cells, today) {
  if (cells.length !== BANK_COLUMNS.length) return { reason: `칸이 ${BANK_COLUMNS.length}개여야 합니다.` };
  const [paidOn, txNo, name, inText, outText, memoText] = cells.map(oneLine);
  if (!isDay(paidOn)) return { reason: '거래일은 실제로 있는 날짜를 YYYY-MM-DD 로 적습니다.' };
  if (paidOn > today) return { reason: '거래일은 오늘까지만 됩니다.' };
  if (!okText(txNo, TX_MAX) || txNo.includes(' ')) return { reason: `거래번호는 빈칸 없이 ${TX_MAX}자까지입니다.` };
  if ((inText === '') === (outText === '')) return { reason: '입금액과 출금액은 한쪽만 적고 다른 쪽은 비워 둡니다.' };
  const amount = toAmount(inText || outText);
  if (amount === null) return { reason: '금액은 1원 이상의 정수여야 합니다.' };
  if (inText === '') return { row: { out: true, paidOn, txNo } };
  const [payerName, memo] = [hideAccount(name), hideAccount(memoText)];
  if (payerName === '' || !okText(payerName, PAYER_MAX)) return { reason: `보낸이름은 1~${PAYER_MAX}자입니다.` };
  if (!okText(memo, TEXT_MAX)) return { reason: `적요는 ${TEXT_MAX}자까지입니다.` };
  return { row: { out: false, paidOn, txNo: txNo || null, payerName, amount, memo } };
}

const txKey = (txNo, paidOn) => `${paidOn} ${txNo}`;

// 파일 내용(Buffer)을 줄로 읽는다. 하나라도 틀리면 BankFileError. today 는 서울의 오늘이다.
export function readBankFile(content, today) {
  let lines;
  try {
    lines = readCsvFile(content, BANK_COLUMNS);
  } catch (e) {
    if (e instanceof CsvError) throw new BankFileError([{ line: e.line, reason: e.message }]);
    throw e;
  }
  const whole = (reason) => { throw new BankFileError([{ line: null, reason }]); };
  if (lines.length === 0) whole('거래가 한 줄도 없습니다.');
  if (lines.length > BANK_MAX_LINES) whole(`한 번에 ${BANK_MAX_LINES.toLocaleString('ko-KR')}줄까지 가져올 수 있습니다. 나눠서 올려 주세요.`);
  const rows = [];
  const problems = [];
  const seen = new Map();   // 거래번호+거래일 → 줄 번호
  for (const { line, cells } of lines) {
    const { row, reason } = readRow(cells, today);
    const key = row?.txNo ? txKey(row.txNo, row.paidOn) : null;
    if (reason) problems.push({ line, reason });
    else if (key !== null && seen.has(key)) problems.push({ line, reason: `${seen.get(key)}번째 줄과 거래번호와 거래일이 같습니다.` });
    else {
      if (key !== null) seen.set(key, line);
      rows.push({ line, ...row });
    }
  }
  if (problems.length > SHOWN_ERRORS) {
    throw new BankFileError([...problems.slice(0, SHOWN_ERRORS), { line: null, reason: `이 밖에 틀린 줄이 ${problems.length - SHOWN_ERRORS}개 더 있습니다.` }]);
  }
  if (problems.length > 0) throw new BankFileError(problems);
  return rows;
}

// ── 같은 돈인가 ──────────────────────────────────
const moneyKey = (paidOn, amount, payerName) => `${paidOn} ${amount} ${payerKey(payerName)}`;

// 이 줄(txNo)과 같은 돈일 수 있는 입금인가. 날짜·이름·금액이 같은 것은 부르는 쪽이 이미 보았다. rowId 는 그 입금에 이어진 통장 줄이다.
//   손으로 적은 입금(rowId 없음): 취소하지 않았으면 그렇다. 취소한 것은 잘못 적은 것이라 견주지 않는다.
//   통장에서 온 입금: 거래번호가 있는 줄이면 다른 거래다. 없는 줄이면 취소한 입금이어도 묻는다 (취소한 돈이 다시 저절로 들어가지 않게).
const maybeSame = (txNo, { cancelled, rowId }) => (rowId === null ? !cancelled : txNo === null);

// 이 날들의 입금을 moneyKey 로 묶는다. 값은 [{ id, payer_name, cancelled, rowId }]
async function moneyOn(db, days) {
  const payments = await paymentsOn(db, days);
  const { rows } = await db.query('SELECT id, payment_id FROM bank_rows WHERE payment_id = ANY($1::bigint[])', [payments.map((p) => p.id)]);
  const rowOf = new Map(rows.map((r) => [r.payment_id, r.id]));
  return Map.groupBy(payments.map((p) => ({ ...p, rowId: rowOf.get(p.id) ?? null })), (p) => moneyKey(p.paid_on, p.amount, p.payer_name));
}

// ── 가져오기 ───────────────────────────────────
const newPayment = (client, { payerName, paidOn, amount, memo, actorId }) => addPayment(client, {
  partnerId: '', payerName, paidOn, amount: String(amount), memo, submitKey: crypto.randomUUID(), actorId,
});
const sum = (list) => list.reduce((n, r) => n + BigInt(r.amount), 0n);

// 파일을 가져오고 bank_imports 의 번호를 돌려준다. 입금, 줄, 기록이 한 트랜잭션이다.
export async function importBankFile(pool, { content, req }) {
  const rows = readBankFile(content, await todayInSeoul(pool));
  const hash = crypto.createHash('sha256').update(content).digest('hex');
  const deposits = rows.filter((r) => !r.out);
  return withTransaction(pool, async (client) => {
    // 겹치는 파일을 동시에 올리면 뒤의 것이 기다렸다가, 앞의 것이 넣은 줄을 보고 나눈다. DB 의 UNIQUE 가 한 번 더 막는다.
    await client.query(`SELECT pg_advisory_xact_lock(hashtextextended('bank-import', 0))`);
    const { rows: [before] } = await client.query('SELECT id FROM bank_imports WHERE file_hash = $1', [hash]);
    if (before) fail(409, '똑같은 파일을 이미 올렸습니다. 아무것도 넣지 않았습니다.', { importId: before.id });

    const { rows: known } = await client.query(
      `SELECT b.tx_no, to_char(b.paid_on, 'YYYY-MM-DD') AS paid_on, b.payer_name, b.amount
         FROM bank_rows b JOIN unnest($1::text[], $2::date[]) AS f(tx_no, paid_on) ON (b.tx_no, b.paid_on) = (f.tx_no, f.paid_on)`,
      [deposits.map((r) => r.txNo), deposits.map((r) => r.paidOn)]);
    const byTx = new Map(known.map((b) => [txKey(b.tx_no, b.paid_on), b]));
    const money = await moneyOn(client, [...new Set(deposits.map((r) => r.paidOn))]);

    // 먼저 나누고, 그다음에 넣는다. 거래번호가 있는 줄을 먼저 본다. 파일의 순서와 관계없이 번호 없는 쪽이 확인 필요가 된다.
    const [added, check, same, differs] = [[], [], [], []];
    for (const r of [...deposits.filter((x) => x.txNo !== null), ...deposits.filter((x) => x.txNo === null)]) {
      const old = r.txNo === null ? undefined : byTx.get(txKey(r.txNo, r.paidOn));
      if (old) {
        same.push(r);
        if (BigInt(old.amount) !== r.amount || old.payer_name !== r.payerName) differs.push(r.line);
        continue;
      }
      const key = moneyKey(r.paidOn, r.amount, r.payerName);
      if (!money.has(key)) money.set(key, []);
      if (money.get(key).some((p) => maybeSame(r.txNo, p))) check.push(r);
      else {
        added.push(r);
        money.get(key).push({ cancelled: false, rowId: 'new' });   // 이 파일의 뒤 줄이 볼 수 있게
      }
    }

    const outCount = rows.length - deposits.length;
    const { rows: [{ id }] } = await client.query(
      `INSERT INTO bank_imports(file_hash, row_count, in_total, out_count, same_count, same_total, differs, imported_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
      [hash, rows.length, String(sum(deposits)), outCount, same.length, String(sum(same)), differs.sort((a, b) => a - b), req.user.id]);
    const put = (r, paymentId) => client.query(
      `INSERT INTO bank_rows(import_id, line_no, tx_no, paid_on, payer_name, amount, memo, payment_id) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [id, r.line, r.txNo, r.paidOn, r.payerName, String(r.amount), r.memo, paymentId]);
    for (const r of added.sort((a, b) => a.line - b.line)) await put(r, (await newPayment(client, { ...r, actorId: req.user.id })).id);
    for (const r of check) await put(r, null);
    await record(client, req, {
      action: 'bank.import', resourceType: 'bank_import', resourceId: id,
      detail: { added: added.length, same: same.length, check: check.length, out: outCount, differs: differs.length },
    });
    return id;
  });
}

// ── 읽기 ─────────────────────────────────────
const toId = (v) => (/^\d{1,15}$/.test(String(v)) ? String(v) : null);
const ROWS = `SELECT b.id, b.import_id, b.line_no, b.tx_no, to_char(b.paid_on, 'YYYY-MM-DD') AS paid_on, b.payer_name, b.amount, b.memo,
            coalesce(b.payment_id, s.payment_id) AS payment_id, b.payment_id IS NULL AND b.decided IS NULL AS pending, b.decided, u.display_name AS decider
       FROM bank_rows b LEFT JOIN bank_rows s ON s.id = b.same_row_id LEFT JOIN users u ON u.id = b.decided_by`;

// 최근에 올린 파일. pending 은 아직 정하지 않은 줄의 수다. 정할 줄이 남은 것은 오래됐어도 나온다.
export async function listImports(db) {
  return (await db.query(
    `SELECT * FROM (
       SELECT i.id, i.created_at, u.display_name AS importer, i.row_count,
              (SELECT count(*)::int FROM bank_rows b WHERE b.import_id = i.id AND b.payment_id IS NULL AND b.decided IS NULL) AS pending,
              row_number() OVER (ORDER BY i.id DESC) AS nth
         FROM bank_imports i JOIN users u ON u.id = i.imported_by) x
      WHERE nth <= 20 OR pending > 0 ORDER BY id DESC`)).rows;
}

// 이 입금에 이어진 통장 줄. 손으로만 적은 입금이면 undefined.
export async function bankRowOf(db, paymentId) {
  return (await db.query('SELECT import_id, line_no, tx_no FROM bank_rows WHERE payment_id = $1', [paymentId])).rows[0];
}

export async function findRow(db, id) {
  return toId(id) === null ? undefined : (await db.query(`${ROWS} WHERE b.id = $1`, [id])).rows[0];
}

// 올린 파일 하나의 결과. 없으면 null. 건수는 지금의 것이다: 정한 줄은 새로 넣음이나 이미 있음으로 옮겨 간다.
//   pending: 확인 필요한 줄과 같은 돈일 수 있는 입금(maybe). done: 입금에 이어진 줄과 그 입금(payment), 거래처 후보(suggest).
export async function findImport(db, id) {
  if (toId(id) === null) return null;
  const { rows: [file] } = await db.query(
    'SELECT i.*, u.display_name AS importer FROM bank_imports i JOIN users u ON u.id = i.imported_by WHERE i.id = $1', [id]);
  if (!file) return null;
  const { rows } = await db.query(`${ROWS} WHERE b.import_id = $1 ORDER BY b.line_no`, [id]);
  const pending = rows.filter((r) => r.pending);
  const same = rows.filter((r) => r.decided === 'same_payment');
  const added = rows.filter((r) => !r.pending && r.decided !== 'same_payment');
  const money = pending.length === 0 ? new Map() : await moneyOn(db, [...new Set(pending.map((r) => r.paid_on))]);
  const payments = new Map((await paymentsByIds(db, rows.filter((r) => !r.pending).map((r) => r.payment_id))).map((p) => [p.id, p]));
  const suggest = await suggestPartners(db, [...payments.values()]);
  return {
    ...file,
    count: { added: added.length, same: file.same_count + same.length, check: pending.length },
    total: { added: sum(added), same: BigInt(file.same_total) + sum(same), check: sum(pending) },
    pending: pending.map((r) => ({ ...r, maybe: (money.get(moneyKey(r.paid_on, r.amount, r.payer_name)) ?? []).filter((p) => maybeSame(r.tx_no, p)) })),
    done: rows.filter((r) => !r.pending).map((r) => ({ ...r, payment: payments.get(r.payment_id), suggest: suggest.get(r.payment_id) })),
  };
}

// ── 확인 필요한 줄을 정하기 ────────────────────────────
// 줄을 잠그고 돌려준다. 동시에 누르면 뒤의 것은 여기서 기다렸다가 409 를 받는다.
async function lockRow(client, id) {
  if (toId(id) === null || (await client.query('SELECT 1 FROM bank_rows WHERE id = $1 FOR UPDATE', [id])).rowCount === 0) fail(404, '없는 줄입니다.');
  const row = await findRow(client, id);
  if (!row.pending) fail(409, '이미 정한 줄입니다. 다시 바꿀 수 없습니다.');
  return row;
}

async function decide(client, req, row, { decided, paymentId = null, sameRowId = null }) {
  await client.query(
    'UPDATE bank_rows SET decided = $2, payment_id = $3, same_row_id = $4, decided_by = $5, decided_at = now() WHERE id = $1',
    [row.id, decided, paymentId, sameRowId, req.user.id]);
  await record(client, req, { action: 'bank.decide', resourceType: 'bank_row', resourceId: row.id, detail: { decided } });
}

// 같은 돈: 새로 만들지 않고 있던 입금에 잇는다. 그 입금이 이미 다른 줄에 이어져 있으면, 거래번호가 없는 줄만 "그 줄과 같다"고 적는다.
export async function decideSame(pool, { id, paymentId, req }) {
  await withTransaction(pool, async (client) => {
    const row = await lockRow(client, id);
    if (toId(paymentId) === null) fail(400, '어느 입금과 같은 돈인지 골라 주세요.');
    const payment = await lockPayment(client, paymentId);
    if (moneyKey(row.paid_on, row.amount, row.payer_name) !== moneyKey(payment.paid_on, payment.amount, payment.payer_name)) {
      fail(409, '날짜나 이름, 금액이 다른 입금입니다.');
    }
    const { rows: [linked] } = await client.query('SELECT id FROM bank_rows WHERE payment_id = $1', [payment.id]);
    if (!maybeSame(row.tx_no, { cancelled: payment.cancelled, rowId: linked?.id ?? null })) {
      fail(409, linked ? '이미 다른 통장 거래에 이어진 입금입니다. 한 입금은 통장 거래 하나에만 이어집니다.' : '취소한 입금입니다.');
    }
    await decide(client, req, row, { decided: 'same_payment', ...(linked ? { sameRowId: linked.id } : { paymentId: payment.id }) });
  });
}

// 다른 돈: 새 입금을 만든다. 거래처는 비워 둔다.
export async function decideNew(pool, { id, req }) {
  await withTransaction(pool, async (client) => {
    const row = await lockRow(client, id);
    const { id: paymentId } = await newPayment(client, { payerName: row.payer_name, paidOn: row.paid_on, amount: row.amount, memo: row.memo, actorId: req.user.id });
    await decide(client, req, row, { decided: 'new', paymentId });
  });
}
