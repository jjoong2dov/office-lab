// 연습용: 회사로 온 것 셋. kim 의 등기와 택배(오늘 도착), lee 의 택배(9일 전 도착이라 오래 있음). 적은 사람은 moon 이다. 74편의 택배 화면에서 쓴다.
//   npm run sample:parcels     없는 것만 넣는다. 이미 있으면 상태도 날짜도 바꾸지 않는다
// 이 명령이 넣은 것은 submit_key 가 아래의 정해진 값이다. 사람이 적은 것과 섞이지 않는다.
// 화면에서는 7일 전까지만 적을 수 있어서 직접 넣는다. 그래서 기록(audit_events)에는 남지 않는다.
import { fileURLToPath } from 'node:url';
import { addDays } from '../src/attendance.js';
import { createPool, loadEnv, withTransaction } from '../src/db.js';
import { employed } from '../src/employed.js';
import { KINDS } from '../src/parcels.js';
import { todayInSeoul } from '../src/stock.js';

const WRITER = 'moon';
// arrived 는 오늘에서 며칠인가
const SAMPLES = [
  { key: '74000000-0000-4000-8000-000000000001', owner: 'kim', kind: 'registered', place: '1층 안내실 서랍', arrived: 0 },
  { key: '74000000-0000-4000-8000-000000000002', owner: 'kim', kind: 'parcel', place: '1층 안내실 둘째 선반', arrived: 0 },
  { key: '74000000-0000-4000-8000-000000000003', owner: 'lee', kind: 'parcel', place: '2층 복사기 옆', arrived: -9 },
];

async function insertSample(client, s, today) {
  const find = async (username) => {
    const { rows: [u] } = await client.query(`SELECT u.id FROM users u WHERE u.username = $1 AND ${employed('u')}`, [username]);
    if (!u) throw new Error(`재직 중인 ${username} 이 없습니다. 연습 DB 면 npm run db:reset 을 먼저 하세요.`);
    return u.id;
  };
  const [owner, writer] = [await find(s.owner), await find(WRITER)];
  // 오늘 것은 지금, 지난 것은 그날 아침 10시에 적은 것으로 넣는다.
  await client.query(
    `WITH made AS (
       INSERT INTO parcels(owner_id, kind, place, arrived_on, created_by, created_at, submit_key)
       VALUES ($1, $2, $3, $4::date, $5, CASE WHEN $6 THEN now() ELSE ($4::date + time '10:00') AT TIME ZONE 'Asia/Seoul' END, $7) RETURNING id, place, created_by, created_at)
     INSERT INTO parcel_events(parcel_id, kind, place, actor_id, created_at) SELECT id, 'arrive', place, created_by, created_at FROM made`,
    [owner, s.kind, s.place, addDays(today, s.arrived), writer, s.arrived === 0, s.key]);
}

// [{ title, made }]. made 가 false 면 이미 있어 그대로 둔 것이다.
export async function fillParcels(pool) {
  return withTransaction(pool, async (client) => {
    await client.query('LOCK TABLE parcels IN SHARE ROW EXCLUSIVE MODE');   // 동시에 두 번 돌려도 한 벌만 넣는다
    const today = await todayInSeoul(client);
    const done = [];
    for (const s of SAMPLES) {
      const { rowCount } = await client.query('SELECT 1 FROM parcels WHERE submit_key = $1', [s.key]);
      if (rowCount === 0) await insertSample(client, s, today);
      done.push({ title: `${s.owner} 의 ${KINDS[s.kind]}`, made: rowCount === 0 });
    }
    return done;
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  loadEnv();
  const pool = createPool();
  try {
    for (const d of await fillParcels(pool)) console.log(`${d.title}: ${d.made ? '넣었습니다.' : '이미 있어 그대로 두었습니다.'}`);
  } catch (e) {
    console.error(`만들지 못했습니다: ${e.message}`);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}
