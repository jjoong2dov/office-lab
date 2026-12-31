// 연습용: 한 달의 월급을 확정과 지급 확인까지 하고, 한지민을 오늘 퇴사 처리한다. 49편의 명세서 화면에서 쓴다.
//   npm run sample:payslips              지난달
//   npm run sample:payslips -- 2026-11   그달
// sample:pay 를 같은 달로 먼저 부른다. 명세서 제공은 하지 않는다. 화면에서 눌러 본다.
// 두 번 불러도 같다. 이미 올렸거나 확정한 달이면 남은 일만 한다.
import { fileURLToPath } from 'node:url';
import { seoulToday } from '../src/approval-delegation.js';
import { addDays } from '../src/attendance.js';
import { loadEnv, createPool } from '../src/db.js';
import { offboardUser } from '../src/org.js';
import { confirmRun, liveOf, markPaid, markSeen, readReview, runsOf, submitRun } from '../src/pay-runs.js';
import { addExtra, readPayroll } from '../src/payroll.js';
import { canDecidePayroll, canManagePayroll, canMarkPaySeen } from '../src/policy.js';
import { usersOf } from './sample-pay.js';

const EXTRA = { username: 'jung', amount: '50000', source: '연습용 금액' };
const LEAVER = 'han';

export async function fillPayslips(pool, month) {
  const target = month ?? addDays(`${(await seoulToday(pool)).slice(0, 7)}-01`, -1).slice(0, 7);
  const day = `${target}-25`;
  const users = await usersOf(pool);
  const live = async () => liveOf(await runsOf(pool, target));
  const manager = users.find(canManagePayroll);
  if (!manager) throw new Error('급여 담당이 없습니다.');

  if (!await live()) {
    const jung = users.find((u) => u.username === EXTRA.username);
    const one = jung && (await readPayroll(pool, { month: target, userId: jung.id }))?.people[0];
    if (one && one.extraInputs.length === 0) await addExtra(pool, { month: target, one, values: EXTRA, req: { user: manager } });
    await submitRun(pool, { month: target, values: { pay_on: day }, req: { user: manager } });
  }

  let run = await live();
  if (run.status === 'submitted') {
    const version = String(run.version);
    const approver = users.find((u) => canDecidePayroll(u) && u.id !== run.submitted_by);
    if (!approver) throw new Error('올린 사람이 아닌 급여 확정 담당이 없습니다.');
    for (const c of (await readReview(pool, run)).changed.filter((x) => !x.seen)) {
      const viewer = users.find((u) => canMarkPaySeen(u, { userId: c.user_id, approver: c.approver }, run));
      if (!viewer) throw new Error(`${c.slip.display_name}의 달라진 것을 볼 사람이 없습니다.`);
      await markSeen(pool, { month: target, userId: c.user_id, values: { version }, req: { user: viewer } });
    }
    await confirmRun(pool, { month: target, values: { version }, req: { user: approver } });
    run = await live();
  }
  if (run.paid_on === null) await markPaid(pool, { month: target, values: { paid_on: day }, req: { user: manager } });

  const { rows: [leaver] } = await pool.query('SELECT id, status FROM users WHERE username = $1', [LEAVER]);
  if (leaver?.status === 'active') await offboardUser(pool, { userId: leaver.id });
  return { month: target };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  loadEnv();
  const pool = createPool();
  try {
    const { month } = await fillPayslips(pool, process.argv[2]);
    console.log(`${month}: 월급을 확정하고 지급 확인까지 했습니다. 한지민은 퇴사 처리했습니다. choi 로 /payroll/${month}/delivery 에서 명세서를 제공합니다.`);
  } catch (e) {
    console.error(`만들지 못했습니다: ${e.message}`);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}
