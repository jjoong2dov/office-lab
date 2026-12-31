// 월급 초안: pay_terms, pay_rates, pay_extra_inputs, pay_other_lines 를 읽고 더하는 일은 이 파일에만 둔다.
// 초안은 저장하지 않는다. 볼 때마다 마감한 근무와 여기의 값을 모아 calcPay(pay-calc.js)에 준다.
// 누가 보고 누가 적는지는 policy.js 가 정하고 경로가 먼저 본다. 기록에는 금액과 적은 글을 넣지 않는다.
import { seoulToday } from './approval-delegation.js';
import { record } from './audit.js';
import { withTransaction } from './db.js';
import { DEDUCTIONS, RATE_UNIT, calcPay, serviceDays } from './pay-calc.js';
import { peopleOf, readMonth, toId } from './work-checks.js';
import { closedWorkOf } from './work-months.js';

export const AMOUNT_MAX = 100_000_000;
export const LABEL_MAX = 50;
export const TEXT_MAX = 200;
export const ALREADY_SUBMITTED = '이미 올린 달입니다. 확정 전이면 돌려받은 뒤에 적고, 확정한 뒤면 정정으로 적어 주세요.';

// 업무 오류. 경로가 status 로 답하고 message 를 화면에 보여 준다. openMonth 가 있으면 아직 마감하지 않은 달이다.
export class PayrollError extends Error {
  constructor(status, message, { openMonth = null } = {}) { super(message); this.status = status; this.openMonth = openMonth; }
}
const fail = (status, message, more) => { throw new PayrollError(status, message, more); };

// ── 읽기 ─────────────────────────────────────
const byUser = (rows) => new Map(rows.map((r) => [r.user_id, r]));

// 한 달의 초안. userId 를 주면 그 사람만이고, 없거나 그달에 재직하지 않았으면 null 이다.
//   people: { person, service, term, work, extraInputs(최신순), others(취소한 것도), pay }. pay 는 calcPay 의 결과다.
export async function readPayroll(db, { month: rawMonth, userId = null }) {
  const today = await seoulToday(db);
  const month = readMonth(rawMonth, today), first = `${month}-01`;
  const works = await closedWorkOf(db, month);
  if (!works) fail(409, `${month} 근무를 아직 마감하지 않았습니다. 마감한 달만 계산합니다.`, { openMonth: month });
  if (userId !== null && toId(userId) === null) return null;

  const all = (await peopleOf(db, userId === null ? null : [toId(userId)]))
    .map((p) => ({ person: p, service: serviceDays(month, { hired_on: p.first_on, left_on: p.left_on }) })).filter((p) => p.service.worked > 0);
  if (userId !== null && all.length === 0) return null;
  const ids = all.map((p) => p.person.user_id);

  // 그달에 쓸 것: 시작하는 달이 그달이거나 앞선 것 가운데 가장 나중 것
  const terms = byUser((await db.query(
    `SELECT DISTINCT ON (user_id) user_id, base, allowance, to_char(from_month, 'YYYY-MM') AS from_month
       FROM pay_terms WHERE user_id = ANY($1::bigint[]) AND from_month <= $2::date ORDER BY user_id, from_month DESC`, [ids, first])).rows);
  const rates = Object.fromEntries((await db.query(
    'SELECT DISTINCT ON (code) code, rate FROM pay_rates WHERE from_month <= $1::date ORDER BY code, from_month DESC', [first])).rows.map((r) => [r.code, r.rate]));
  const inputs = Map.groupBy((await db.query(
    `SELECT x.id, x.user_id, x.amount, x.source, x.created_at, u.display_name AS by FROM pay_extra_inputs x JOIN users u ON u.id = x.created_by
      WHERE x.user_id = ANY($1::bigint[]) AND x.month = $2::date ORDER BY x.id DESC`, [ids, first])).rows, (r) => r.user_id);
  const others = Map.groupBy((await db.query(
    `SELECT o.id, o.user_id, o.label, o.amount, o.reason, o.created_at, u.display_name AS by, o.cancelled_at, c.display_name AS cancelled_by
       FROM pay_other_lines o JOIN users u ON u.id = o.created_by LEFT JOIN users c ON c.id = o.cancelled_by
      WHERE o.user_id = ANY($1::bigint[]) AND o.month = $2::date ORDER BY o.id`, [ids, first])).rows, (r) => r.user_id);

  const people = all.map(({ person, service }) => {
    const key = person.user_id;
    const own = { term: terms.get(key) ?? null, work: works.get(key) ?? null, extraInputs: inputs.get(key) ?? [], others: others.get(key) ?? [] };
    const pay = calcPay({
      month, person: { hired_on: person.first_on, left_on: person.left_on }, term: own.term, rates, work: own.work,
      extraInput: own.extraInputs[0] ?? null, others: own.others.filter((o) => o.cancelled_at === null),
    });
    return { person, service, ...own, pay };
  });
  return { month, thisMonth: today.slice(0, 7), people };
}

// 급여 조건 전부와 고를 수 있는 사람. 사람마다 최신순.
export async function listTerms(db) {
  const { rows } = await db.query(
    `SELECT t.user_id, to_char(t.from_month, 'YYYY-MM') AS from_month, t.base, t.allowance, t.created_at, u.display_name AS by
       FROM pay_terms t LEFT JOIN users u ON u.id = t.created_by ORDER BY t.from_month DESC`);
  const terms = Map.groupBy(rows, (r) => r.user_id);
  return { thisMonth: (await seoulToday(db)).slice(0, 7), people: (await peopleOf(db)).map((person) => ({ person, terms: terms.get(person.user_id) ?? [] })) };
}

export async function listRates(db) {
  const { rows } = await db.query(
    `SELECT r.code, to_char(r.from_month, 'YYYY-MM') AS from_month, r.rate, r.created_at, u.display_name AS by
       FROM pay_rates r LEFT JOIN users u ON u.id = r.created_by ORDER BY r.from_month DESC`);
  return { thisMonth: (await seoulToday(db)).slice(0, 7), codes: Object.keys(DEDUCTIONS).map((code) => ({ code, rates: rows.filter((r) => r.code === code) })) };
}

// ── 적기. values 는 화면에서 온 글자 그대로다 ───────────────────
export function readText(raw, name, max) {
  const text = raw.trim();
  if (text === '' || [...text].length > max || /\p{Cc}/u.test(text)) fail(400, `${name} 1자에서 ${max}자 사이로 한 줄에 적어 주세요.`);
  return text;
}

// 원 단위 정수. 2,400,000 처럼 쉼표를 넣어도 된다. 빈칸은 0 이 아니라 오류다.
export function readAmount(raw, name, { min = 0, signed = false } = {}) {
  const text = raw.trim();
  const m = text.match(/^([+-]?)(\d{1,3}(?:,\d{3})+|\d{1,10})$/);
  const size = m ? Number(m[2].replaceAll(',', '')) : NaN;
  if (!m || (!signed && m[1] !== '') || size < min || size > AMOUNT_MAX) {
    fail(400, `${name} ${signed ? '0이 아닌, 더하거나 뺄 금액을 ' : `${min}원부터 `}${AMOUNT_MAX.toLocaleString('ko-KR')}원까지의 정수로 적어 주세요.${signed ? ' 빼려면 -80000 처럼 적습니다.' : ''}`);
  }
  return m[1] === '-' ? -size : size;
}

function readFromMonth(raw) {
  if (!/^20\d{2}-(0[1-9]|1[0-2])$/.test(raw)) fail(400, '시작하는 달은 2027-02 모양으로 적어 주세요.');
  return `${raw}-01`;
}

export async function addTerm(pool, { values, req }) {
  const from = readFromMonth(values.from_month);
  const base = readAmount(values.base, '기본급은', { min: 1 }), allowance = readAmount(values.allowance, '고정 수당은');
  await withTransaction(pool, async (client) => {
    const id = toId(values.user);
    if (id === null || (await client.query('SELECT 1 FROM users WHERE id = $1', [id])).rowCount === 0) fail(400, '누구의 급여 조건인지 골라 주세요.');
    const { rowCount } = await client.query(
      `INSERT INTO pay_terms(user_id, from_month, base, allowance, created_by) VALUES ($1, $2::date, $3, $4, $5)
       ON CONFLICT (user_id, from_month) DO NOTHING`, [id, from, base, allowance, req.user.id]);
    if (rowCount === 0) fail(409, '그달에 시작하는 급여 조건이 이미 있습니다. 적은 것은 바꾸지 못하니 다른 달로 더해 주세요.');
    await record(client, req, { action: 'payroll.terms', resourceType: 'user', resourceId: id, detail: { from_month: values.from_month } });
  });
}

export async function addRate(pool, { values, req }) {
  if (!Object.hasOwn(DEDUCTIONS, values.code)) fail(400, '어느 공제의 요율인지 골라 주세요.');
  const from = readFromMonth(values.from_month);
  if (!/^\d{1,2}(\.\d{1,2})?$/.test(values.percent.trim())) fail(400, '요율은 0 이상 100 미만으로, 소수 둘째 자리까지 적어 주세요. 예: 4.5');
  const rate = (Math.round(Number(values.percent) * 100) / RATE_UNIT).toFixed(4);
  await withTransaction(pool, async (client) => {
    const { rowCount } = await client.query(
      'INSERT INTO pay_rates(code, from_month, rate, created_by) VALUES ($1, $2::date, $3, $4) ON CONFLICT (code, from_month) DO NOTHING',
      [values.code, from, rate, req.user.id]);
    if (rowCount === 0) fail(409, '그달에 시작하는 요율이 이미 있습니다. 적은 것은 바꾸지 못하니 다른 달로 더해 주세요.');
    await record(client, req, { action: 'payroll.rates', resourceType: 'pay_rate', detail: { code: values.code, from_month: values.from_month } });
  });
}

const audit = (db, req, action, month, person, detail = {}) => record(db, req, {
  action, resourceType: 'user', resourceId: person.user_id, detail: { month, ...detail },
});

// 이미 올렸거나 확정한 달에는 초안의 값을 적지 못한다 (48편). 진행 중인 올림이 있으면 끝난 다음에 본다.
async function holdDraft(client, month) {
  await client.query('SELECT pg_advisory_xact_lock_shared(pay_run_key())');
  const { rowCount } = await client.query(`SELECT 1 FROM pay_runs WHERE month = $1::date AND status IN ('submitted', 'confirmed')`, [`${month}-01`]);
  if (rowCount > 0) fail(409, ALREADY_SUBMITTED);
}

// 정한 시간 밖 수당. 고치지 않고 덧붙이며 가장 나중 것이 쓰인다. one 은 readPayroll 의 한 사람이다.
export async function addExtra(pool, { month, one: { person, work, extraInputs }, values, req }) {
  // 적은 뒤에 근무 정정으로 0분이 됐으면 0원으로 다시 적을 수 있어야 한다.
  if (!(work?.extra > 0) && extraInputs.length === 0) fail(409, '확인된 정한 시간 밖의 시간이 없습니다. 다른 까닭의 금액은 기타 줄로 적어 주세요.');
  const amount = readAmount(values.amount, '수당 금액은');
  const source = readText(values.source, '어디서 계산했는지(0원이면 그 이유)를', TEXT_MAX);
  await withTransaction(pool, async (client) => {
    await holdDraft(client, month);
    await client.query('INSERT INTO pay_extra_inputs(user_id, month, amount, source, created_by) VALUES ($1, $2::date, $3, $4, $5)',
      [person.user_id, `${month}-01`, amount, source, req.user.id]);
    await audit(client, req, 'payroll.extra', month, person);
  });
}

export async function addOther(pool, { month, one: { person }, values, req }) {
  const label = readText(values.label, '이름을', LABEL_MAX);
  const amount = readAmount(values.amount, '금액은', { min: 1, signed: true });
  const reason = readText(values.reason, '이유를', TEXT_MAX);
  await withTransaction(pool, async (client) => {
    await holdDraft(client, month);
    const { rows: [made] } = await client.query(
      'INSERT INTO pay_other_lines(user_id, month, label, amount, reason, created_by) VALUES ($1, $2::date, $3, $4, $5, $6) RETURNING id',
      [person.user_id, `${month}-01`, label, amount, reason, req.user.id]);
    await audit(client, req, 'payroll.other', month, person, { line_id: Number(made.id) });
  });
}

// 기타 줄을 취소한다. 그 사람 그달의 줄이 아니면 false. 동시에 눌러도 한 번만 된다.
export async function cancelOther(pool, { month, one: { person, others }, lineId, req }) {
  const line = others.find((o) => o.id === toId(lineId));
  if (!line) return false;
  await withTransaction(pool, async (client) => {
    await holdDraft(client, month);
    const { rowCount } = await client.query(
      'UPDATE pay_other_lines SET cancelled_by = $2, cancelled_at = now() WHERE id = $1 AND cancelled_at IS NULL', [line.id, req.user.id]);
    if (rowCount === 0) fail(409, '이미 취소한 줄입니다.');
    await audit(client, req, 'payroll.other', month, person, { line_id: Number(line.id), cancelled: true });
  });
  return true;
}
