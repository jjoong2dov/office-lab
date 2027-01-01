// 연습용: lee 의 부산 출장 하나. 미리 준 돈 100,000원, 쓴 돈 셋(하나는 증빙 없음), 다 적었다고 낸 것. 91편의 출장비 화면에서 쓴다.
//   npm run sample:trips     없으면 넣는다. 이미 있으면 상태도 날짜도 바꾸지 않는다
// 이 명령이 넣은 것은 submit_key 가 아래의 정해진 값이다. 사람이 적은 것과 섞이지 않는다.
// 지난 날에 한 것처럼 넣으려고 직접 넣는다. 그래서 기록(audit_events)에는 남지 않는다.
import { fileURLToPath } from 'node:url';
import { createPool, loadEnv, withTransaction } from '../src/db.js';
import { employed } from '../src/employed.js';
import { nextTripNo } from '../src/trips.js';

const OWNER = 'lee';
const SUPPORT = 'moon';
const KEY = '91000000-0000-4000-8000-000000000001';
const TRIP = { place: '부산', purpose: '전시회 준비', from: 5, to: 4, advance: 100_000, advanceAgo: 6 };   // 날은 오늘부터 며칠 전인지다
const COSTS = [
  { ago: 5, kind: 'ride', amount: 48_000, note: '', proof: true },
  { ago: 5, kind: 'meal', amount: 12_000, note: '', proof: true },
  { ago: 4, kind: 'ride', amount: 20_000, note: '택시', proof: false },
];

async function insertTrip(client, ownerId, supportId) {
  const dayOf = async (ago) => (await client.query(`SELECT to_char((now() AT TIME ZONE 'Asia/Seoul')::date - $1::int, 'YYYY-MM-DD') AS day`, [ago])).rows[0].day;
  const at = async (ago, time) => (await client.query(`SELECT ((now() AT TIME ZONE 'Asia/Seoul')::date - $1::int + $2::time) AT TIME ZONE 'Asia/Seoul' AS at`, [ago, time])).rows[0].at;
  const createdAt = await at(7, '09:10');
  // 이력의 줄 수와 rev 가 같아야 한다 (trips.js 의 onlyAdded). 적은 것 1, 미리 준 돈 1, 쓴 돈 셋, 낸 것 1.
  const { rows: [{ id }] } = await client.query(
    `INSERT INTO trips(trip_no, user_id, place, purpose, from_on, to_on, advance, advance_on, status, rev, created_at, submit_key)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'sent', $9, $10, $11) RETURNING id`,
    [await nextTripNo(client, await dayOf(7)), ownerId, TRIP.place, TRIP.purpose, await dayOf(TRIP.from), await dayOf(TRIP.to),
      TRIP.advance, await dayOf(TRIP.advanceAgo), COSTS.length + 3, createdAt, KEY]);
  const addEvent = (kind, actorId, when) => client.query('INSERT INTO trip_events(trip_id, kind, actor_id, created_at) VALUES ($1, $2, $3, $4)', [id, kind, actorId, when]);
  await addEvent('create', ownerId, createdAt);
  await addEvent('advance', supportId, await at(TRIP.advanceAgo, '10:20'));
  for (const [i, c] of COSTS.entries()) {
    const when = await at(3, `09:${30 + i}`);
    await client.query('INSERT INTO trip_costs(trip_id, spent_on, kind, amount, note, proof, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7)',
      [id, await dayOf(c.ago), c.kind, c.amount, c.note, c.proof, when]);
    await addEvent('cost', ownerId, when);
  }
  await addEvent('send', ownerId, await at(3, '09:40'));
}

// 넣었으면 true, 이미 있어 그대로 두었으면 false
export async function fillTrips(pool) {
  return withTransaction(pool, async (client) => {
    await client.query('LOCK TABLE trips IN SHARE ROW EXCLUSIVE MODE');   // 동시에 두 번 돌려도 하나만 넣는다
    if ((await client.query('SELECT 1 FROM trips WHERE submit_key = $1', [KEY])).rowCount > 0) return false;
    const { rows } = await client.query(`SELECT u.id, u.username FROM users u WHERE u.username = ANY($1) AND ${employed('u')}`, [[OWNER, SUPPORT]]);
    const idOf = Object.fromEntries(rows.map((u) => [u.username, u.id]));
    const missing = [OWNER, SUPPORT].filter((n) => !idOf[n]);
    if (missing.length) throw new Error(`재직 중인 ${missing.join(', ')} 이 없습니다. 연습 DB 면 npm run db:reset 을 먼저 하세요.`);
    await insertTrip(client, idOf[OWNER], idOf[SUPPORT]);
    return true;
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  loadEnv();
  const pool = createPool();
  try {
    console.log(`${TRIP.place} 출장: ${await fillTrips(pool) ? '넣었습니다.' : '이미 있어 그대로 두었습니다.'}`);
  } catch (e) {
    console.error(`만들지 못했습니다: ${e.message}`);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}
