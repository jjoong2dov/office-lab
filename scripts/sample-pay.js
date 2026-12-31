// 연습용: 월급 초안을 볼 수 있게 한 달을 마감까지 만든다. 47편의 월급 화면에서 쓴다.
//   npm run sample:pay              지난달
//   npm run sample:pay -- 2026-11   그달 (지난달까지만)
// 하는 일: 16일에 입사한 서다인 → 출퇴근 기록(45편의 fillMonth) → 남은 확인거리의 답과 결론 → 근무 마감(46편).
// 두 번 불러도 같다. 이미 마감한 달이면 답과 결론, 마감을 건너뛴다.
import { fileURLToPath } from 'node:url';
import { isDay, seoulToday } from '../src/approval-delegation.js';
import { addDays } from '../src/attendance.js';
import { hashPassword } from '../src/auth.js';
import { loadEnv, createPool, withTransaction } from '../src/db.js';
import { employed } from '../src/employed.js';
import { createNewUser } from '../src/org.js';
import { canCloseWorkMonth, canDecideWorkCheck } from '../src/policy.js';
import { addAnswer, addVerdict, listMonth } from '../src/work-checks.js';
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

// month('YYYY-MM')를 채우고 { month, closed(이번에 마감했는가) }를 돌려준다. month 를 주지 않으면 지난달이다.
export async function fillPay(pool, month) {
  const thisMonth = (await seoulToday(pool)).slice(0, 7);
  const target = month ?? addDays(`${thisMonth}-01`, -1).slice(0, 7);
  if (!/^\d{4}-\d{2}$/.test(target) || !isDay(`${target}-01`)) throw new Error('달은 YYYY-MM 으로 적어 주세요.');
  if (target >= thisMonth) throw new Error('지난달까지만 만들 수 있습니다. 끝나지 않은 달은 마감하지 못합니다.');

  await addDain(pool, target);
  await fillMonth(pool, target);

  const { rows: users } = await pool.query(
    `SELECT u.id, u.username, ARRAY(SELECT role FROM user_roles r WHERE r.user_id = u.id) AS roles FROM users u WHERE ${employed('u')} ORDER BY u.id`);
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

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  loadEnv();
  const pool = createPool();
  try {
    const made = await fillPay(pool, process.argv[2]);
    console.log(`${made.month}: ${made.closed ? '근무를 마감했습니다' : '이미 마감한 달입니다'}. choi 로 /payroll?month=${made.month} 에서 봅니다.`);
  } catch (e) {
    console.error(`만들지 못했습니다: ${e.message}`);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}
