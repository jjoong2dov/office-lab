// 연습용: 재직 중인 사람 모두에게 한 달치 출퇴근 기록을 넣고, 확인할 것 몇 가지를 일부러 섞는다. 45편의 근무 확인에서 쓴다.
//   npm run sample:month              지난달
//   npm run sample:month -- 2026-11   그달
// 이미 기록이나 휴가가 있는 날은 건드리지 않아 두 번 불러도 같다. 무작위 값은 쓰지 않는다. 오늘과 앞날에는 넣지 않는다.
import { fileURLToPath } from 'node:url';
import { isDay, seoulToday } from '../src/approval-delegation.js';
import { addDays } from '../src/attendance.js';
import { loadEnv, createPool, withTransaction } from '../src/db.js';
import { employed } from '../src/employed.js';
import { leaveDays } from '../src/leave-days.js';
import { holidaysBetween, leaveTakenOf } from '../src/leave.js';

// 일부러 넣는 것: 누가, 그달의 몇 번째 평일(쉬는 날은 빼고 센다)에. in·out 을 적으면 그 시각이고 null 이면 찍지 않은 것이다.
const PLANTED = [
  { username: 'jung', nth: 3, out: null },
  { username: 'moon', nth: 5, in: null, out: null },
  { username: 'jung', nth: 8, out: '20:40' },
  { username: 'han', nth: 10, out: '13:04', leave: { days: -0.5, half: 'pm', reason: '오후 반차' } },
  { username: 'choi', nth: 12, in: '10:02', out: '11:47', leave: { days: -1, half: null, reason: '휴가' } },
];

const two = (n) => String(n).padStart(2, '0');

// month('YYYY-MM')의 기록을 넣고 { month, punches, leaves }(새로 넣은 수)를 돌려준다. month 를 주지 않으면 지난달이다.
export async function fillMonth(pool, month) {
  return withTransaction(pool, async (client) => {
    const today = await seoulToday(client);
    const target = month ?? addDays(`${today.slice(0, 7)}-01`, -1).slice(0, 7);
    if (!/^\d{4}-\d{2}$/.test(target) || !isDay(`${target}-01`)) throw new Error('달은 YYYY-MM 으로 적어 주세요.');
    const first = `${target}-01`;
    const last = addDays(`${addDays(first, 31).slice(0, 7)}-01`, -1);
    const workdays = leaveDays(first, last, await holidaysBetween(client, first, last));

    const { rows: users } = await client.query(
      `SELECT u.id, u.username, to_char(coalesce(u.hired_on, u.starts_on), 'YYYY-MM-DD') AS first_on FROM users u WHERE ${employed('u')} ORDER BY u.id`);
    const { rows: punched } = await client.query(
      `SELECT DISTINCT user_id, to_char(work_on, 'YYYY-MM-DD') AS day FROM attendance_punches WHERE work_on BETWEEN $1::date AND $2::date`, [first, last]);
    const taken = new Set([
      ...punched.map((p) => `${p.user_id}:${p.day}`),
      ...(await leaveTakenOf(client, users.map((u) => u.id), first, last)).map((l) => `${l.user_id}:${l.on_day}`),
    ]);

    let punches = 0, leaves = 0;
    for (const [i, day] of workdays.entries()) {
      if (day >= today) break;
      for (const u of users) {
        if (taken.has(`${u.id}:${day}`) || (u.first_on !== null && day < u.first_on)) continue;
        const seed = Number(u.id) * 7 + (i + 1) * 11;
        const plan = {
          in: `08:${45 + (seed % 15)}`, out: `18:${two(seed % 21)}`,   // 08:45~08:59, 18:00~18:20
          ...PLANTED.find((p) => p.username === u.username && p.nth === i + 1),
        };
        if (plan.leave) {
          await client.query(
            `INSERT INTO leave_entries(user_id, kind, on_day, days, reason, half) VALUES ($1, 'use', $2::date, $3, $4, $5)`,
            [u.id, day, plan.leave.days, plan.leave.reason, plan.leave.half]);
          leaves += 1;
        }
        for (const kind of ['in', 'out']) {
          if (plan[kind] === null) continue;
          punches += (await client.query(
            `INSERT INTO attendance_punches(user_id, work_on, kind, punched_at)
             VALUES ($1, $2::date, $3, ($2::date + $4::time) AT TIME ZONE 'Asia/Seoul') ON CONFLICT DO NOTHING`, [u.id, day, kind, plan[kind]])).rowCount;
        }
      }
    }
    return { month: target, punches, leaves };
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  loadEnv();
  const pool = createPool();
  try {
    const made = await fillMonth(pool, process.argv[2]);
    console.log(`${made.month}: 출퇴근 기록 ${made.punches}개, 휴가 ${made.leaves}개를 넣었습니다. /work-checks?month=${made.month} 에서 봅니다.`);
  } catch (e) {
    console.error(`넣지 못했습니다: ${e.message}`);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}
