// 연습용: 월급 초안을 볼 수 있게 한 달을 마감까지 만든다. 47편의 월급 화면에서 쓴다.
//   npm run sample:pay              지난달
//   npm run sample:pay -- 2026-11   그달 (지난달까지만)
// 하는 일: 16일에 입사한 서다인 → 출퇴근 기록(45편의 fillMonth) → 남은 확인거리의 답과 결론 → 근무 마감(46편).
//          → 그 앞 달의 확정본(48편의 점검 화면이 견줄 상대. 근무 마감 없이 바로 만든다).
// 두 번 불러도 같다. 이미 마감한 달이면 답과 결론, 마감을 건너뛰고, 앞 달에 올린 것이 있으면 그대로 둔다.
import { fileURLToPath } from 'node:url';
import { isDay, seoulToday } from '../src/approval-delegation.js';
import { addDays } from '../src/attendance.js';
import { hashPassword } from '../src/auth.js';
import { loadEnv, createPool, withTransaction } from '../src/db.js';
import { employed } from '../src/employed.js';
import { createNewUser } from '../src/org.js';
import { calcPay, serviceDays } from '../src/pay-calc.js';
import { insertRun, markConfirmed, runsOf } from '../src/pay-runs.js';
import { canCloseWorkMonth, canDecidePayroll, canDecideWorkCheck, canManagePayroll } from '../src/policy.js';
import { addAnswer, addVerdict, listMonth, peopleOf } from '../src/work-checks.js';
import { closeWorkMonth } from '../src/work-months.js';
import { fillMonth } from './sample-month.js';
import { PASSWORD, PAY_TERMS } from './seed.js';

const DAIN = { username: 'dain', displayName: '서다인', title: '사원', department: '개발팀', day: '16' };

// 서다인이 없으면 만들고, 입사한 달부터의 급여 조건을 넣는다.
async function addDain(pool, month) {
  const passwordHash = await hashPassword(PASSWORD);
  await withTransaction(pool, async (client) => {
    const { rows: [department] } = await client.query('SELECT id FROM departments WHERE name = $1', [DAIN.department]);
    await createNewUser(client, { ...DAIN, passwordHash, departmentId: department.id, startsOn: `${month}-${DAIN.day}` });
    await client.query(
      `INSERT INTO pay_terms(user_id, from_month, base, allowance)
       SELECT id, date_trunc('month', hired_on)::date, $2, $3 FROM users
        WHERE username = $1 AND hired_on IS NOT NULL AND NOT EXISTS (SELECT 1 FROM pay_terms t WHERE t.user_id = users.id)`,
      [DAIN.username, PAY_TERMS.base[DAIN.title], PAY_TERMS.allowance]);
  });
}

// 확인거리에 넣을 결론. 정유나의 두 건 말고는 모두 일한 시간이 아니다.
function verdictOf(check, username) {
  if (username === 'jung' && check.kind === 'late_out') return { verdict: 'worked', start_at: '18:00', end_at: '20:30' };
  if (username === 'jung' && check.kind === 'missing_out') return { verdict: 'fixed', start_at: check.day.in, end_at: '18:05' };
  return { verdict: 'not_worked', start_at: '', end_at: '' };
}

export const usersOf = async (db) => (await db.query(
  `SELECT u.id, u.username, ARRAY(SELECT role FROM user_roles r WHERE r.user_id = u.id) AS roles FROM users u WHERE ${employed('u')} ORDER BY u.id`)).rows;

// month('YYYY-MM')를 채우고 { month, closed(이번에 마감했는가) }를 돌려준다. month 를 주지 않으면 지난달이다.
export async function fillPay(pool, month) {
  const thisMonth = (await seoulToday(pool)).slice(0, 7);
  const target = month ?? addDays(`${thisMonth}-01`, -1).slice(0, 7);
  if (!/^\d{4}-\d{2}$/.test(target) || !isDay(`${target}-01`)) throw new Error('달은 YYYY-MM 으로 적어 주세요.');
  if (target >= thisMonth) throw new Error('지난달까지만 만들 수 있습니다. 끝나지 않은 달은 마감하지 못합니다.');

  await addDain(pool, target);
  await fillMonth(pool, target);

  const users = await usersOf(pool);
  const hr = users.find(canCloseWorkMonth);
  if (!hr) throw new Error('인사 담당이 없어 마감할 수 없습니다.');
  const { checks, closed } = await listMonth(pool, hr, target);
  if (closed) return { month: target, closed: false };

  for (const check of checks.filter((c) => c.state !== 'decided')) {
    const decider = users.find((u) => canDecideWorkCheck(u, check.person));
    if (!decider) throw new Error(`${check.person.display_name}의 확인거리에 결론을 적을 사람이 없습니다.`);
    const name = users.find((u) => u.id === check.userId)?.username;
    if (check.state === 'waiting') {
      await addAnswer(pool, { check, values: { answer: '연습용 답입니다', start_at: '', end_at: '' }, req: { user: { id: check.userId } } });
    }
    await addVerdict(pool, { check, values: { ...verdictOf(check, name), basis: '연습용 결론입니다' }, req: { user: decider } });
  }
  await closeWorkMonth(pool, { month: target, req: { user: hr } });
  return { month: target, closed: true };
}

// month 의 앞 달 확정본을 바로 만든다. 그달의 근무는 마감하지 않으므로 근무 시간은 모르는 것으로 둔다.
// 김하늘은 고정 수당 150,000 에 추가 수당 50,000 이다. 이번 달은 고정 수당이 200,000 이라 항목은 달라졌는데 실수령액은 같다.
// { month(앞 달), made(이번에 만들었는가), why(만들지 않은 까닭) }를 돌려준다.
const KIM = { username: 'kim', allowance: 150000, extra: 50000 };
export async function fillPreviousRun(pool, month) {
  const target = addDays(`${month}-01`, -1).slice(0, 7), first = `${target}-01`;
  return withTransaction(pool, async (client) => {
    await client.query('SELECT pg_advisory_xact_lock(pay_run_key())');
    if ((await runsOf(client, target)).length > 0) return { month: target, made: false, why: '이미 있습니다' };

    const users = await usersOf(client);
    const manager = users.find(canManagePayroll), approver = users.find((u) => canDecidePayroll(u) && u.id !== manager?.id);
    if (!manager || !approver) throw new Error('급여 담당과 급여 확정 담당이 따로 있어야 앞 달 확정본을 만들 수 있습니다.');
    const kim = users.find((u) => u.username === KIM.username)?.id;
    const terms = new Map((await client.query(
      'SELECT DISTINCT ON (user_id) user_id, base, allowance FROM pay_terms WHERE from_month <= $1::date ORDER BY user_id, from_month DESC', [first])).rows.map((t) => [t.user_id, t]));
    const rates = Object.fromEntries((await client.query(
      'SELECT DISTINCT ON (code) code, rate FROM pay_rates WHERE from_month <= $1::date ORDER BY code, from_month DESC', [first])).rows.map((r) => [r.code, r.rate]));

    const slips = (await peopleOf(client)).map((person) => ({ person, days: { hired_on: person.first_on, left_on: person.left_on } }))
      .filter(({ days }) => serviceDays(target, days).worked > 0).map(({ person, days }) => {
        const own = terms.get(person.user_id) ?? null, isKim = person.user_id === kim;
        const pay = calcPay({
          month: target, person: days, term: own && isKim ? { ...own, allowance: KIM.allowance } : own, rates, work: { extra: 0, absent: 0 },
          extraInput: isKim ? { amount: KIM.extra, source: '연습용 금액' } : null, others: [],
        });
        return { person, pay, work: null };
      });
    if (slips.length === 0 || slips.some((s) => s.pay.blocks.length > 0)) return { month: target, made: false, why: '그달에 쓸 급여 조건이나 요율이 없습니다' };
    const run = await insertRun(client, { month: target, payOn: `${target}-25`, slips, req: { user: manager } });
    await markConfirmed(client, { run: { ...run, month: target }, req: { user: approver } });
    return { month: target, made: true, why: null };
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  loadEnv();
  const pool = createPool();
  try {
    const made = await fillPay(pool, process.argv[2]);
    console.log(`${made.month}: ${made.closed ? '근무를 마감했습니다' : '이미 마감한 달입니다'}. choi 로 /payroll?month=${made.month} 에서 봅니다.`);
    const before = await fillPreviousRun(pool, made.month);
    console.log(`${before.month}: ${before.made ? '견줄 확정본을 만들었습니다' : `확정본을 만들지 않았습니다 (${before.why})`}.`);
  } catch (e) {
    console.error(`만들지 못했습니다: ${e.message}`);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}
