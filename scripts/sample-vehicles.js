// 연습용: 회사 차 둘. '업무용 1호' 에 끝난 운행 여섯(앞 기록과의 차이는 없음, 3km 큼, 40km 큼, 5km 큼, 1km 작음, 없음), '업무용 2호' 는 운행 없이. 75편의 회사 차 화면에서 쓴다.
//   npm run sample:vehicles     없는 차만 넣는다. 같은 이름의 차가 이미 있으면 그 차에는 아무것도 하지 않는다
// 화면에서는 오늘 떠난 것만 적을 수 있어서 직접 넣는다. 그래서 기록(audit_events)에는 남지 않는다.
import { fileURLToPath } from 'node:url';
import { addDays } from '../src/attendance.js';
import { createPool, loadEnv, withTransaction } from '../src/db.js';
import { employed } from '../src/employed.js';
import { todayInSeoul } from '../src/stock.js';

// gap 은 앞 기록의 끝보다 얼마나 큰가, km 는 얼마나 갔나. 여섯 날 전부터 하루에 하나씩, 어제까지다.
const VEHICLES = [
  {
    name: '업무용 1호', startKm: 12_000, trips: [
      { driver: 'lee', gap: 0, km: 32, purpose: '거래처 방문' },
      { driver: 'kim', gap: 3, km: 18, purpose: '은행', reason: '주차 자리를 옮긴 듯함' },
      { driver: 'jung', gap: 40, km: 55, purpose: '장비 받으러 감', reason: '모름' },
      { driver: 'lee', gap: 5, km: 24, purpose: '거래처에 견본 전달', reason: '세차하고 옴' },
      { driver: 'kim', gap: -1, km: 41, purpose: '전시장 답사', reason: '앞의 숫자가 1km 크게 적힌 듯함' },
      { driver: 'jung', gap: 0, km: 12, purpose: '우체국' },
    ],
  },
  { name: '업무용 2호', startKm: 8_500, trips: [] },
];

async function insertVehicle(client, v, today) {
  const { rows: [{ id }] } = await client.query(
    `INSERT INTO vehicles(name, start_km, created_at) VALUES ($1, $2, ($3::date + time '09:00') AT TIME ZONE 'Asia/Seoul') RETURNING id`,
    [v.name, v.startKm, addDays(today, -v.trips.length - 1)]);
  let prev = v.startKm;
  for (const [i, t] of v.trips.entries()) {
    const { rows: [u] } = await client.query(`SELECT u.id FROM users u WHERE u.username = $1 AND ${employed('u')}`, [t.driver]);
    if (!u) throw new Error(`재직 중인 ${t.driver} 이 없습니다. 연습 DB 면 npm run db:reset 을 먼저 하세요.`);
    const start = prev + t.gap;
    await client.query(
      `INSERT INTO vehicle_trips(vehicle_id, driver_id, out_on, start_km, prev_km, gap_reason, purpose, in_on, end_km, ended_by, created_at, submit_key)
       VALUES ($1, $2, $3::date, $4, $5, $6, $7, $3::date, $8, $2, ($3::date + time '10:00') AT TIME ZONE 'Asia/Seoul', gen_random_uuid())`,
      [id, u.id, addDays(today, i - v.trips.length), start, prev, t.reason ?? null, t.purpose, start + t.km]);
    prev = start + t.km;
  }
}

// [{ title, made }]. made 가 false 면 이미 있어 그대로 둔 것이다.
export async function fillVehicles(pool) {
  return withTransaction(pool, async (client) => {
    await client.query('LOCK TABLE vehicles IN SHARE ROW EXCLUSIVE MODE');   // 동시에 두 번 돌려도 한 벌만 넣는다
    const today = await todayInSeoul(client);
    const done = [];
    for (const v of VEHICLES) {
      const { rowCount } = await client.query('SELECT 1 FROM vehicles WHERE name = $1', [v.name]);
      if (rowCount === 0) await insertVehicle(client, v, today);
      done.push({ title: `${v.name} (운행 ${v.trips.length}건)`, made: rowCount === 0 });
    }
    return done;
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  loadEnv();
  const pool = createPool();
  try {
    for (const d of await fillVehicles(pool)) console.log(`${d.title}: ${d.made ? '넣었습니다.' : '이미 있어 그대로 두었습니다.'}`);
  } catch (e) {
    console.error(`만들지 못했습니다: ${e.message}`);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}
