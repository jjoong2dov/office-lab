// 부서의 달 예산 (78편): dept_budgets, dept_budget_log 를 읽고 쓰는 일은 이 파일에만 둔다 (지난달 연습 자료를 넣는 sample-budget.js 만 빼고).
// 세는 것은 경비 청구뿐이다. 합계를 저장하지 않고 볼 때마다 청구에서 다시 세므로, 반려되면 남은 돈이 저절로 돌아온다.
// 어느 달에서 빼는지는 budgetMonth, 무엇을 어떻게 빼는지는 budgetNumbers 하나가 정한다. 부서 화면, 경비 쓰기 화면, 결재 화면이 모두 이 둘을 거친다.
// 어느 부서에서 빼는지는 문서에 남은 올린 때의 부서다. 예산을 넘어도 막지 않는다.
// 달은 'YYYY-MM' 글자, 날짜는 한국 날짜다. 업무 오류는 TaskError 다. 금액과 까닭은 기록(audit_events)에 넣지 않는다.
import { docsByIds } from './approval-boxes.js';
import { isDay } from './approval-delegation.js';
import { record } from './audit.js';
import { readTx, withTransaction } from './db.js';
import { budgetClaims } from './expenses.js';
import { canReadApproval, canSeeBudget, canSeeBudgetLines, canSetBudget } from './policy.js';
import { toQty, todayInSeoul } from './stock.js';
import { TaskError, readText } from './tasks.js';

export const BUDGET_MAX = 1_000_000_000;   // migrations/078 의 CHECK 와 같은 숫자
export const REASON_MAX = 200;

const fail = (status, message) => { throw new TaskError(status, message); };
const toId = (v) => (/^\d{1,15}$/.test(String(v)) ? Number(v) : null);
const won = (n) => `${n.toLocaleString('ko-KR')}원`;

// ── 규칙 ─────────────────────────────────────
// 여기 있는 것은 DB 도 시계도 쓰지 않는다.
// 청구의 상태마다 어느 쪽에 세는가. 여기 없는 상태(반려·회수)는 세지 않는다.
const COUNTED = { payable: 'approved', confirmed: 'approved', pending: 'pending' };
const isCounted = (claim) => Object.hasOwn(COUNTED, claim.status);

// 이 청구를 어느 달의 예산에서 빼는가: 결재를 올린 날의 달. 쓴 날(spent_on)이 아니다.
export function budgetMonth({ submitted_on: submittedOn }) {
  return submittedOn.slice(0, 7);
}

// amount 는 예산(정하지 않았으면 null), claims 는 [{ status, amount }]. 남은 돈은 음수일 수 있다.
export function budgetNumbers(amount, claims) {
  const sum = { approved: 0, pending: 0 };
  for (const c of claims) if (isCounted(c)) sum[COUNTED[c.status]] += c.amount;
  return { ...sum, left: amount === null ? null : amount - sum.approved - sum.pending };
}

export const isMonth = (v) => typeof v === 'string' && /^\d{4}-\d{2}$/.test(v) && isDay(`${v}-01`);

// n 달 뒤(음수면 앞). 적을 수 없는 달이면 null.
function shiftMonth(month, n) {
  const [y, m] = month.split('-').map(Number);
  const at = y * 12 + (m - 1) + n;
  const text = `${String(Math.floor(at / 12)).padStart(4, '0')}-${String((at % 12) + 1).padStart(2, '0')}`;
  return isMonth(text) ? text : null;
}

// ── 읽기 ─────────────────────────────────────
const currentMonth = async (db) => (await todayInSeoul(db)).slice(0, 7);

// 그 달에 정한 예산: 부서 번호 → { id, amount, rev }
async function budgetsOf(db, month) {
  const { rows } = await db.query(
    'SELECT id, department_id, amount::float8 AS amount, rev FROM dept_budgets WHERE month = $1::date', [`${month}-01`]);
  return new Map(rows.map((b) => [Number(b.department_id), b]));
}

// 한 부서의 한 달: { budget(없으면 null), amount, approved, pending, left, claims(센 청구만) }
function countMonth(budget, claims, { departmentId, month }) {
  const own = claims.filter((c) => Number(c.department_id) === departmentId && budgetMonth(c) === month && isCounted(c));
  const amount = budget?.amount ?? null;
  return { budget: budget ?? null, amount, ...budgetNumbers(amount, own), claims: own };
}

// 쓰기 화면과 결재 화면에 보일 남은 돈. 예산을 정하지 않았으면 null 이고 청구는 읽지도 않는다.
async function budgetLeft(db, { departmentId, month }) {
  const budget = (await budgetsOf(db, month)).get(departmentId);
  if (!budget) return null;
  return countMonth(budget, await budgetClaims(db, { departmentId }), { departmentId, month }).left;
}

// 부서 경비 화면에 보일 것. 볼 수 없는 부서와 없는 부서는 null 이다. month 와 departmentId 를 주지 않으면 이번 달과 내 부서다.
//   lines 는 이 사람이 볼 수 있는 줄, others 는 남의 것 가운데 결재 중인 것을 합친 { count, amount }(부서원에게만, 아니면 null),
//   departments 는 부서마다의 숫자(all 이고 예산을 정하는 사람일 때만, 아니면 null), log 는 바뀐 이력(예산을 정하는 사람에게만).
export async function readBudget(pool, user, { month, departmentId = user.departmentId, all = false } = {}) {
  const id = toId(departmentId);
  if (id === null || !canSeeBudget(user, id)) return null;
  return readTx(pool, async (db) => {
    const { rows: departments } = await db.query('SELECT id::int AS id, name FROM departments ORDER BY id');
    const department = departments.find((d) => d.id === id);
    if (!department) return null;
    const thisMonth = await currentMonth(db);
    const at = month ?? thisMonth;
    const canSet = canSetBudget(user);
    const withAll = all && canSet;
    const budgets = await budgetsOf(db, at);
    const claims = await budgetClaims(db, { departmentId: withAll ? null : id });
    const count = (d) => countMonth(budgets.get(d), claims, { departmentId: d, month: at });
    const shown = count(id);

    const isMine = (c) => Number(c.user_id) === user.id;
    const inside = id === user.departmentId;
    const seesAll = canSeeBudgetLines(user, id);
    const lines = !inside ? [] : seesAll ? shown.claims : shown.claims.filter(isMine);
    const docs = new Map((lines.length ? await docsByIds(db, lines.map((c) => c.doc_id)) : []).map((d) => [d.id, d]));
    const waiting = shown.claims.filter((c) => c.status === 'pending' && !isMine(c));
    const { rows: log } = canSet && shown.budget ? await db.query(
      `SELECT l.old_amount::float8 AS old_amount, l.new_amount::float8 AS new_amount, l.reason, l.created_at, u.display_name AS actor
         FROM dept_budget_log l JOIN users u ON u.id = l.actor_id WHERE l.budget_id = $1 ORDER BY l.id DESC`, [shown.budget.id]) : { rows: [] };
    return {
      ...shown, department, month: at, thisMonth, previous: shiftMonth(at, -1), next: shiftMonth(at, 1),
      inside, seesAll, log,
      lines: lines.map((c) => ({ ...c, canOpen: canReadApproval(user, docs.get(c.doc_id)) })),
      others: inside && !seesAll ? { count: waiting.length, amount: budgetNumbers(null, waiting).pending } : null,
      canChange: canSet && at >= thisMonth,
      departments: withAll ? departments.map((d) => ({ ...d, ...count(d.id) })) : null,
    };
  });
}

// ── 결재의 화면에 ──────────────────────────────────
// approval-effects.js 에 경비 양식의 것으로 등록한다. 표시는 { name, value, text } 이고, 보일 것이 없으면 null 이다.
export const budgetEffects = {
  // 쓰는 사람의 지금 부서, 이번 달. 쓰고 있는 금액은 빼지 않았다.
  async writeMark(db, { user }) {
    const today = await todayInSeoul(db);
    const left = await budgetLeft(db, { departmentId: user.departmentId, month: budgetMonth({ submitted_on: today, spent_on: today }) });
    return left === null ? null : { name: 'budget-left', value: left, text: `이번 달 남은 경비 ${won(left)}` };
  },
  // 그 문서를 올린 달과 올린 때의 부서. 이 문서의 금액은 결재 중인 돈에 이미 들어 있으므로 또 빼지 않는다.
  async decideMark(db, { docId }) {
    const [claim] = await budgetClaims(db, { docId });
    if (!claim) return null;
    const month = budgetMonth(claim);
    const left = await budgetLeft(db, { departmentId: Number(claim.department_id), month });
    if (left === null) return null;
    const where = `${claim.department_name} ${month} 경비`;
    return {
      name: 'budget-left', value: left,
      text: left < 0 ? `${where}: 이 문서까지 넣어 예산보다 ${won(-left)} 많습니다` : `${where}: 이 문서까지 빼고 ${won(left)} 남습니다`,
    };
  },
};

// ── 쓰기 ─────────────────────────────────────
// 예산을 정하거나 바꾼다. 차례대로: 정할 수 없는 사람이면 403, 부서·달·금액·rev 의 모양이 틀리면 400, 지난달이면 409, rev 가 다르면 409, 까닭이 틀리면 400.
// { departmentId, month } 를 돌려준다.
export async function setBudget(pool, { values, req }) {
  if (!canSetBudget(req.user)) fail(403, '예산은 경영지원팀 부서장만 정할 수 있습니다.');
  const { month } = values;
  const departmentId = toId(values.department_id);
  if (departmentId === null) fail(400, '부서를 골라 주세요.');
  if (!isMonth(month)) fail(400, '달은 2027-01 처럼 적어 주세요.');
  const amount = toQty(values.amount);
  if (!(amount >= 0 && amount <= BUDGET_MAX)) fail(400, `예산은 0원부터 ${won(BUDGET_MAX)} 사이의 정수를 쉼표 없이 적어 주세요.`);
  if (!/^\d{1,9}$/.test(values.rev)) fail(400, '화면을 새로 연 다음 다시 정해 주세요.');
  const rev = Number(values.rev);

  return withTransaction(pool, async (client) => {
    const { rowCount: known } = await client.query('SELECT 1 FROM departments WHERE id = $1 FOR KEY SHARE', [departmentId]);
    if (known === 0) fail(400, '부서를 골라 주세요.');
    const { rows: [old] } = await client.query(
      'SELECT id, amount::float8 AS amount, rev FROM dept_budgets WHERE department_id = $1 AND month = $2::date FOR UPDATE', [departmentId, `${month}-01`]);
    if (month < await currentMonth(client)) fail(409, '지난달과 그 앞의 예산은 정하거나 바꿀 수 없습니다.');
    if (rev !== (old?.rev ?? 0)) fail(409, '그사이 예산이 바뀌었습니다. 지금 금액을 확인하고 다시 정해 주세요.');
    const reason = !old && values.reason.trim() === '' ? null : readText(values.reason, { name: '까닭', max: REASON_MAX });

    // 처음 정하는 것은 잠글 줄이 없다. 두 사람이 동시에 넣으면 뒤의 것이 앞의 것을 기다렸다가 아무 줄도 넣지 못한다.
    const { rows: [saved] } = old
      ? await client.query('UPDATE dept_budgets SET amount = $2, rev = rev + 1 WHERE id = $1 RETURNING id', [old.id, amount])
      : await client.query(
        'INSERT INTO dept_budgets(department_id, month, amount) VALUES ($1, $2::date, $3) ON CONFLICT (department_id, month) DO NOTHING RETURNING id',
        [departmentId, `${month}-01`, amount]);
    if (!saved) fail(409, '그사이 다른 사람이 예산을 정했습니다. 지금 금액을 확인하고 다시 정해 주세요.');
    await client.query(
      'INSERT INTO dept_budget_log(budget_id, old_amount, new_amount, reason, actor_id) VALUES ($1, $2, $3, $4, $5)',
      [saved.id, old?.amount ?? null, amount, reason, req.user.id]);
    await record(client, req, { action: 'budget.set', resourceType: 'dept_budget', resourceId: saved.id, detail: { department_id: departmentId, month } });
    return { departmentId, month };
  });
}
