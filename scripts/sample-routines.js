// 연습용: 경영지원팀의 매달 하는 일 둘. 석 달 전 1일에 시작했고 지난달 것까지 했는데, 비품 수량 세기의 지난달 것만 안 했다. 71편의 화면에서 쓴다.
//   npm run sample:routines     없는 것만 넣는다. 경영지원팀에 같은 이름의 일이 있으면(그만둔 것도) 넣지 않는다
// 이번 달 것은 넣지 않는다. 홈이나 '매달 하는 일' 을 열 때 앱이 만든다.
// 지난 날에 한 것처럼 넣으려고 직접 넣는다. 그래서 기록(audit_events)에는 남지 않는다.
import { fileURLToPath } from 'node:url';
import { addDays } from '../src/attendance.js';
import { createPool, loadEnv, withTransaction } from '../src/db.js';
import { employed } from '../src/employed.js';
import { plannedDays } from '../src/routine-days.js';
import { insertRuns, monthAfter } from '../src/routines.js';
import { todayInSeoul } from '../src/stock.js';

const DEPARTMENT = '경영지원팀';
const SAMPLES = [
  { name: '비품 수량 세기', dayNo: 31, owner: 'moon', missed: true, how: '1. 창고 선반을 위에서부터 센다.\n2. 센 수량을 비품 표에 적는다.\n3. 모자란 것은 부서장에게 알린다.' },
  { name: '회의실 달력 정리', dayNo: 10, owner: 'han', missed: false, how: '지난 예약 가운데 쓰지 않은 것이 있는지 보고, 다음 달 정기 회의를 넣는다.' },
];

async function insertSample(client, s, { startsOn, lastDay }) {
  const { rows: [who] } = await client.query(
    `SELECT u.id, u.department_id FROM users u JOIN departments d ON d.id = u.department_id WHERE u.username = $1 AND d.name = $2 AND ${employed('u')}`, [s.owner, DEPARTMENT]);
  if (!who) throw new Error(`맡을 사람(${s.owner})이 ${DEPARTMENT}에 재직 중이 아닙니다. 연습 DB 면 npm run db:reset 을 먼저 하세요.`);
  const { rows: [{ id }] } = await client.query(
    `INSERT INTO routines(name, how, day_no, department_id, owner_id, starts_on, created_by, created_at)
     VALUES ($1, $2, $3, $4, $5, $6::date, $5, ($6::date + time '09:00') AT TIME ZONE 'Asia/Seoul') RETURNING id`,
    [s.name, s.how, s.dayNo, who.department_id, who.id, startsOn]);
  const days = plannedDays(s.dayNo, startsOn, lastDay);
  await insertRuns(client, days.map((planned) => ({ id, planned })));
  // 할 날짜의 오후 3시에 한 것으로 적는다
  await client.query(
    `WITH did AS (
       UPDATE routine_runs SET status = 'done', done_by = owner_id, done_at = (due_on + time '15:00') AT TIME ZONE 'Asia/Seoul', rev = rev + 1
        WHERE routine_id = $1 AND planned_on = ANY($2::date[]) RETURNING id, done_by, done_at)
     INSERT INTO routine_run_log(run_id, kind, actor_id, created_at) SELECT id, 'done', done_by, done_at FROM did ORDER BY done_at`,
    [id, s.missed ? days.slice(0, -1) : days]);
}

// [{ name, made }]. made 가 false 면 이미 있어 그대로 둔 것이다.
export async function fillRoutines(pool) {
  return withTransaction(pool, async (client) => {
    await client.query('LOCK TABLE routines IN SHARE ROW EXCLUSIVE MODE');   // 동시에 두 번 돌려도 한 벌만 넣는다
    const month = (await todayInSeoul(client)).slice(0, 7);
    const range = { startsOn: `${monthAfter(month, -3)}-01`, lastDay: addDays(`${month}-01`, -1) };
    const done = [];
    for (const s of SAMPLES) {
      const { rowCount } = await client.query('SELECT 1 FROM routines r JOIN departments d ON d.id = r.department_id WHERE r.name = $1 AND d.name = $2', [s.name, DEPARTMENT]);
      if (rowCount === 0) await insertSample(client, s, range);
      done.push({ name: s.name, made: rowCount === 0 });
    }
    return done;
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  loadEnv();
  const pool = createPool();
  try {
    for (const d of await fillRoutines(pool)) console.log(`${d.name}: ${d.made ? '넣었습니다.' : '이미 있어 그대로 두었습니다.'}`);
  } catch (e) {
    console.error(`만들지 못했습니다: ${e.message}`);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}
