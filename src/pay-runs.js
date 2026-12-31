// 월급의 올림·돌려보냄·확정·지급 확인과 정정. pay_runs, pay_slips, pay_slip_lines, pay_run_seen, pay_corrections 에 쓰는 일은 이 파일에만 둔다.
// 견주는 일은 pay-compare.js, 초안은 payroll.js 가 한다. 역할은 경로가 먼저 보고, 누가 올렸는지·누구의 것인지는 여기서 본다.
// 잠금은 pay_run_key 하나다. 올림·결정은 배타, 봤음과 초안에 적는 일(payroll.js)은 공유로 잡는다. 기록에는 금액과 적은 글을 넣지 않는다.
import { isDay, seoulToday } from './approval-delegation.js';
import { record } from './audit.js';
import { withTransaction } from './db.js';
import { DEDUCTIONS } from './pay-calc.js';
import { comparePay } from './pay-compare.js';
import { LABEL_MAX, PayrollError, TEXT_MAX, readAmount, readPayroll, readText } from './payroll.js';
import { canMarkPaySeen } from './policy.js';
import { monthEnd, peopleOf, toId } from './work-checks.js';

const fail = (status, message) => { throw new PayrollError(status, message); };

// 지급일로 적을 수 있는 날: 그달 1일부터 다음 달 말일까지
export function payOnRange(month) {
  const next = new Date(`${month}-01T00:00:00Z`);
  next.setUTCMonth(next.getUTCMonth() + 1);
  return { from: `${month}-01`, to: monthEnd(next.toISOString().slice(0, 7)) };
}

// ── 읽기 ─────────────────────────────────────
const RUN = `SELECT r.id, to_char(r.month, 'YYYY-MM') AS month, r.version, r.status, to_char(r.pay_on, 'YYYY-MM-DD') AS pay_on,
       r.submitted_by, r.submitted_at, s.display_name AS submitter, r.decided_at, d.display_name AS decider, r.return_note,
       to_char(r.paid_on, 'YYYY-MM-DD') AS paid_on, p.display_name AS payer
  FROM pay_runs r JOIN users s ON s.id = r.submitted_by LEFT JOIN users d ON d.id = r.decided_by LEFT JOIN users p ON p.id = r.paid_by`;

// 한 달의 버전. 새것부터. 살아 있는 것(올림·확정)은 있다면 언제나 맨 앞이다.
export const runsOf = async (db, month) => (await db.query(`${RUN} WHERE r.month = $1::date ORDER BY r.version DESC`, [`${month}-01`])).rows;
export const liveOf = (runs) => (runs[0] && runs[0].status !== 'returned' ? runs[0] : null);

// 저장한 명세와 줄. userId 를 주면 그 사람만이다.
export async function slipsOf(db, runId, userId = null) {
  return (await db.query(
    `SELECT s.*, (SELECT json_agg(json_build_object('kind', l.kind, 'code', l.code, 'label', l.label, 'amount', l.amount, 'basis', l.basis) ORDER BY l.line_no)
                    FROM pay_slip_lines l WHERE l.slip_id = s.id) AS lines
       FROM pay_slips s WHERE s.run_id = $1 AND ($2::bigint IS NULL OR s.user_id = $2) ORDER BY s.id`, [runId, userId])).rows
    .map((s) => ({ ...s, lines: s.lines ?? [] }));
}

const CORRECTION = `SELECT c.id, to_char(r.month, 'YYYY-MM') AS month, s.user_id, s.display_name, c.label, c.amount, c.reason, c.created_at, u.display_name AS by,
       to_char(c.settled_on, 'YYYY-MM-DD') AS settled_on, c.settled_how, w.display_name AS settler
  FROM pay_corrections c JOIN pay_slips s ON s.id = c.slip_id JOIN pay_runs r ON r.id = s.run_id
  JOIN users u ON u.id = c.created_by LEFT JOIN users w ON w.id = c.settled_by`;
export const correctionsOf = async (db, slipId) => (await db.query(`${CORRECTION} WHERE c.slip_id = $1 ORDER BY c.id`, [slipId])).rows;
export const openCorrections = async (db) => (await db.query(`${CORRECTION} WHERE c.settled_on IS NULL ORDER BY r.month, c.id`)).rows;
export async function findCorrection(db, rawId) {
  return toId(rawId) === null ? null : (await db.query(`${CORRECTION} WHERE c.id = $1`, [rawId])).rows[0] ?? null;
}

// 견줄 상대: 앞선 달 가운데 가장 가까운 확정본. 이미 정해진 것은 정할 때의 상대를 그대로 쓴다(그 뒤에 확정된 앞 달은 보지 않는다).
async function previousOf(db, run) {
  return (await db.query(
    `${RUN} JOIN pay_runs me ON me.id = $1
      WHERE r.status = 'confirmed' AND r.month < me.month AND (me.decided_at IS NULL OR r.decided_at <= me.decided_at) ORDER BY r.month DESC LIMIT 1`, [run.id])).rows[0] ?? null;
}

// 그 월급을 올릴 때 쓰인 급여 조건과 요율. 올린 뒤에 지난달로 적은 것이 섞이지 않게 올린 때까지 적힌 것만 본다.
async function valuesAt(db, run, ids) {
  const at = [`${run.month}-01`, run.id];
  const terms = (await db.query(
    `SELECT DISTINCT ON (user_id) user_id, base, allowance FROM pay_terms
      WHERE from_month <= $1::date AND created_at <= (SELECT submitted_at FROM pay_runs WHERE id = $2) AND user_id = ANY($3::bigint[])
      ORDER BY user_id, from_month DESC`, [...at, ids])).rows;
  const rates = (await db.query(
    `SELECT DISTINCT ON (code) code, rate FROM pay_rates
      WHERE from_month <= $1::date AND created_at <= (SELECT submitted_at FROM pay_runs WHERE id = $2) ORDER BY code, from_month DESC`, at)).rows;
  return { terms: new Map(terms.map((t) => [t.user_id, t])), rates: new Map(rates.map((r) => [r.code, r.rate])) };
}

// 점검에 쓰는 모든 것. changed 의 한 줄: comparePay 의 결과 + slip(이번 것이 없으면 지난 것), gone, approver(확정 담당인가), seen.
export async function readReview(db, run) {
  const prev = await previousOf(db, run);
  const slips = await slipsOf(db, run.id), prevSlips = prev ? await slipsOf(db, prev.id) : null;
  const now = new Map(slips.map((s) => [s.user_id, s])), old = new Map((prevSlips ?? []).map((s) => [s.user_id, s]));
  const ids = [...new Set([...now.keys(), ...old.keys()])];

  const facts = { month: run.month, prev_month: prev?.month ?? null, rates_changed: [], people: {} };
  if (prev) {
    const [a, b] = [await valuesAt(db, prev, ids), await valuesAt(db, run, ids)];
    facts.rates_changed = Object.keys(DEDUCTIONS).filter((c) => a.rates.has(c) && b.rates.has(c) && a.rates.get(c) !== b.rates.get(c));
    for (const p of await peopleOf(db, ids)) {
      const [x, y] = [a.terms.get(p.user_id), b.terms.get(p.user_id)];
      facts.people[p.user_id] = { hired_on: p.first_on, left_on: p.left_on, terms_changed: x && y ? ['base', 'allowance'].filter((c) => x[c] !== y[c]) : [] };
    }
  }

  // 본 뒤에 견줄 상대가 바뀌었으면(그사이 앞 달이 확정됐으면) 본 것으로 치지 않는다.
  const seen = new Map((await db.query(
    `SELECT v.user_id, v.seen_at, u.display_name AS by FROM pay_run_seen v JOIN users u ON u.id = v.seen_by
      WHERE v.run_id = $1 AND ($2::bigint IS NULL OR v.seen_at > (SELECT decided_at FROM pay_runs WHERE id = $2))`, [run.id, prev?.id ?? null])).rows.map((v) => [v.user_id, v]));
  const approvers = new Set((await db.query(
    `SELECT user_id FROM user_roles WHERE role = 'payroll_approver' AND user_id = ANY($1::bigint[])`, [ids])).rows.map((r) => r.user_id));
  const changed = comparePay(prevSlips, slips, facts).map((c) => ({
    ...c, slip: now.get(c.user_id) ?? old.get(c.user_id), gone: !now.has(c.user_id), added: prev !== null && !old.has(c.user_id),
    approver: approvers.has(c.user_id), seen: seen.get(c.user_id) ?? null,
  }));
  return { run, prev, slips, prevSlips, changed };
}

// ── 올림과 결정 ─────────────────────────────────
// 잠근 다음에 그달의 버전들을 읽어 준다. 아래의 문장들은 먼저 온 일이 모두 저장된 뒤의 값을 읽는다.
const holding = (pool, month, fn, lock = 'pg_advisory_xact_lock') => withTransaction(pool, async (client) => {
  await client.query(`SELECT ${lock}(pay_run_key())`);
  return fn(client, await runsOf(client, month));
});
const audit = (db, req, action, run) => record(db, req, {
  action, resourceType: 'pay_run', resourceId: run.id, detail: { month: run.month, version: run.version },
});

// 한 버전을 저장한다. slips: [{ person(peopleOf 의 한 사람), pay(calcPay 의 결과), work }]. 연습용 자료도 이것을 쓴다.
export async function insertRun(client, { month, payOn, slips, req }) {
  const { rows: [run] } = await client.query(
    `INSERT INTO pay_runs(month, version, pay_on, submitted_by)
     SELECT $1::date, coalesce(max(version), 0) + 1, $2::date, $3 FROM pay_runs WHERE month = $1::date RETURNING id, version`, [`${month}-01`, payOn, req.user.id]);
  for (const { person, pay, work } of slips) {
    const { rows: [slip] } = await client.query(
      `INSERT INTO pay_slips(run_id, user_id, display_name, staff_no, department_name, title, gross, deduct, net, work_minutes, extra_minutes)
       SELECT $1, p.user_id, $3, p.staff_no, $4, $5, $6, $7, $8, $9, $10 FROM people p WHERE p.user_id = $2 RETURNING id`,
      [run.id, person.user_id, person.display_name, person.department_name, person.title, pay.gross, pay.deduct, pay.net, work?.regular ?? null, work?.extra ?? null]);
    const column = (key) => pay.lines.map((l) => l[key]);
    await client.query(
      `INSERT INTO pay_slip_lines(slip_id, line_no, kind, code, label, amount, basis)
       SELECT $1, n, kind, code, label, amount, basis
         FROM unnest($2::text[], $3::text[], $4::text[], $5::int[], $6::text[]) WITH ORDINALITY AS l(kind, code, label, amount, basis, n)`,
      [slip.id, ...['kind', 'code', 'label', 'amount', 'basis'].map(column)]);
  }
  await audit(client, req, 'payroll.submit', { id: run.id, month, version: run.version });
  return run;
}

export async function markConfirmed(client, { run, req }) {
  await client.query(`UPDATE pay_runs SET status = 'confirmed', decided_by = $2, decided_at = clock_timestamp() WHERE id = $1`, [run.id, req.user.id]);
  await audit(client, req, 'payroll.confirm', run);
}

export async function submitRun(pool, { month, values, req }) {
  const { from, to } = payOnRange(month), payOn = values.pay_on;
  if (!isDay(payOn) || payOn < from || payOn > to) fail(400, `지급일은 ${from} 부터 ${to} 사이의 날로 적어 주세요.`);
  await holding(pool, month, async (client, runs) => {
    const live = liveOf(runs);
    if (live) fail(409, live.status === 'confirmed' ? '이미 확정한 달입니다.' : '이미 올린 달입니다. 고치려면 급여 확정 담당이 먼저 돌려보내야 합니다.');
    const { people } = await readPayroll(client, { month });
    if (people.length === 0) fail(409, '그달에 재직한 사람이 없습니다.');
    const blocked = people.filter((p) => p.pay.blocks.length > 0);
    if (blocked.length > 0) fail(409, `계산이 끝나지 않은 사람이 있어 올리지 않았습니다: ${blocked.map((p) => p.person.display_name).join(', ')}`);
    await insertRun(client, { month, payOn, slips: people, req });
  });
}

// 결정을 기다리는 버전. 화면을 연 뒤 새 버전이 올라왔으면 오류다.
function waiting(runs) {
  const run = runs[0];
  if (run?.status !== 'submitted') fail(409, run?.status === 'confirmed' ? '이미 확정한 달입니다.' : '올린 월급이 없습니다. 급여 담당이 먼저 올려야 합니다.');
  return run;
}
function checkVersion(run, version) {
  if (version !== String(run.version)) fail(409, `그사이 새로 올라왔습니다. 지금은 ${run.version}번째로 올린 것입니다. 아래의 새 내용을 다시 봐 주세요.`);
}

// 달라진 사람을 봤다고 적는다. 달라진 사람이 아니면 false.
export async function markSeen(pool, { month, userId, values, req }) {
  return holding(pool, month, async (client, runs) => {
    const run = waiting(runs);
    const { prev, changed } = await readReview(client, run);
    const one = changed.find((c) => c.user_id === toId(userId));
    if (!one) return false;
    if (!canMarkPaySeen(req.user, { userId: one.user_id, approver: one.approver }, run)) {
      fail(403, one.user_id === String(req.user.id) ? '자기 월급은 자기가 봤다고 할 수 없습니다.' : '올린 사람이 아닌 급여 확정 담당이 누릅니다. 급여 담당은 급여 확정 담당의 것만 누릅니다.');
    }
    checkVersion(run, values.version);
    // 먼저 본 사람을 남긴다. 견줄 상대가 바뀌어 다시 보는 때만 바꾼다.
    await client.query(
      `INSERT INTO pay_run_seen(run_id, user_id, seen_by) VALUES ($1, $2, $3)
       ON CONFLICT (run_id, user_id) DO UPDATE SET seen_by = excluded.seen_by, seen_at = excluded.seen_at
        WHERE pay_run_seen.seen_at <= (SELECT decided_at FROM pay_runs WHERE id = $4)`, [run.id, one.user_id, req.user.id, prev?.id ?? null]);
    return true;
  }, 'pg_advisory_xact_lock_shared');
}

export async function confirmRun(pool, { month, values, req }) {
  await holding(pool, month, async (client, runs) => {
    const run = waiting(runs);
    if (run.submitted_by === String(req.user.id)) fail(403, '올린 사람은 확정하지 못합니다. 다른 급여 확정 담당이 해야 합니다.');
    checkVersion(run, values.version);
    const left = (await readReview(client, run)).changed.filter((c) => !c.seen);
    if (left.length > 0) fail(409, `아직 보지 않은 사람이 ${left.length}명 있어 확정하지 않았습니다: ${left.map((c) => c.slip.display_name).join(', ')}`);
    await markConfirmed(client, { run, req });
  });
}

export async function returnRun(pool, { month, values, req }) {
  await holding(pool, month, async (client, runs) => {
    const run = waiting(runs);
    checkVersion(run, values.version);
    const note = readText(values.note, '돌려보내는 까닭을', TEXT_MAX);
    await client.query(
      `UPDATE pay_runs SET status = 'returned', decided_by = $2, decided_at = clock_timestamp(), return_note = $3 WHERE id = $1`, [run.id, req.user.id, note]);
    await audit(client, req, 'payroll.return', run);
  });
}

// 실제로 있었던 날. 그달 1일부터 오늘까지.
export async function readPastDay(db, raw, name, month) {
  const today = await seoulToday(db);
  if (!isDay(raw) || raw < `${month}-01` || raw > today) fail(400, `${name} ${month}-01 부터 오늘(${today})까지의 날로 적어 주세요.`);
  return raw;
}

export async function markPaid(pool, { month, values, req }) {
  await holding(pool, month, async (client, runs) => {
    const run = runs[0];
    if (run?.status !== 'confirmed') fail(409, '아직 확정하지 않은 달입니다. 확정한 다음에 적습니다.');
    if (run.paid_on !== null) fail(409, `지급 확인을 이미 적었습니다 (${run.paid_on}).`);
    const day = await readPastDay(client, values.paid_on, '보낸 날은', month);
    await client.query('UPDATE pay_runs SET paid_on = $2::date, paid_by = $3 WHERE id = $1', [run.id, day, req.user.id]);
    await audit(client, req, 'payroll.paid', run);
  });
}

// ── 정정 ─────────────────────────────────────
// 확정본은 그대로 두고 옆에 붙인다. 다음 달 월급에는 들어가지 않는다.
export async function addCorrection(pool, { month, run, slip, values, req }) {
  if (run?.status !== 'confirmed') fail(409, '확정한 달에만 정정을 붙입니다. 확정 전이면 돌려받아 다시 올려 주세요.');
  const label = readText(values.label, '이름을', LABEL_MAX);
  const amount = readAmount(values.amount, '금액은', { min: 1, signed: true });
  const reason = readText(values.reason, '이유를', TEXT_MAX);
  await withTransaction(pool, async (client) => {
    const { rows: [made] } = await client.query(
      'INSERT INTO pay_corrections(slip_id, label, amount, reason, created_by) VALUES ($1, $2, $3, $4, $5) RETURNING id', [slip.id, label, amount, reason, req.user.id]);
    await record(client, req, { action: 'payroll.correct', resourceType: 'user', resourceId: slip.user_id, detail: { month, correction_id: Number(made.id) } });
  });
}

export async function settleCorrection(pool, { correction, values, req }) {
  await withTransaction(pool, async (client) => {
    if (correction.settled_on !== null) fail(409, '이미 처리한 정정입니다.');
    const day = await readPastDay(client, values.settled_on, '처리한 날은', correction.month);
    const how = readText(values.settled_how, '처리한 방법을', TEXT_MAX);
    const { rowCount } = await client.query(
      'UPDATE pay_corrections SET settled_on = $2::date, settled_how = $3, settled_by = $4 WHERE id = $1 AND settled_on IS NULL', [correction.id, day, how, req.user.id]);
    if (rowCount === 0) fail(409, '이미 처리한 정정입니다.');
    await record(client, req, { action: 'payroll.settle', resourceType: 'user', resourceId: correction.user_id, detail: { month: correction.month, correction_id: Number(correction.id) } });
  });
}
