// 연습용: 회의실에 내일(이도윤)과 모레(김하늘) 예약 하나씩, 그리고 sample-vehicles 의 회사 차와 끝난 운행. 98편의 쓰는 업무 화면에서 쓴다.
//   npm run sample:features     아직 안 끝난 같은 예약과 같은 이름의 차가 있으면 넣지 않는다
// 직접 넣으므로 기록(audit_events)에는 남지 않는다. 회의실이 꺼져 있으면 넣지 않는다.
import { fileURLToPath } from 'node:url';
import { createPool, loadEnv, withTransaction } from '../src/db.js';
import { employed } from '../src/employed.js';
import { mustBeOn } from '../src/features.js';
import { fillVehicles } from './sample-vehicles.js';

// 이튿날 다시 돌려도 두 예약이 겹치지 않게 시각을 다르게 둔다.
const BOOKINGS = [
  { username: 'lee', after: 1, start: '10:00', end: '11:00', title: '연습: 거래처 방문 준비' },
  { username: 'kim', after: 2, start: '14:00', end: '15:00', title: '연습: 견적 살펴보기' },
];

// 그 시간에 비어 있는 첫 회의실에 넣는다. 없으면 아무것도 넣지 않는다.
const INSERT = `
  INSERT INTO room_bookings(room_id, user_id, title, starts_at, ends_at)
  SELECT r.id, $1, $2, t.starts_at, t.ends_at
    FROM rooms r, (SELECT (day + $4::time) AT TIME ZONE 'Asia/Seoul' AS starts_at, (day + $5::time) AT TIME ZONE 'Asia/Seoul' AS ends_at
                     FROM (SELECT (clock_timestamp() AT TIME ZONE 'Asia/Seoul')::date + $3::int AS day) d) t
   WHERE r.active AND NOT EXISTS (
           SELECT 1 FROM room_bookings x WHERE x.room_id = r.id AND x.cancelled_at IS NULL
              AND tstzrange(x.starts_at, x.ends_at, '[)') && tstzrange(t.starts_at, t.ends_at, '[)'))
   ORDER BY r.id LIMIT 1`;

// [{ title, made }]. made 가 false 면 이미 있어 그대로 둔 것이다.
export async function fillBookings(pool) {
  return withTransaction(pool, async (client) => {
    await mustBeOn(client, 'rooms');
    await client.query('LOCK TABLE room_bookings IN SHARE ROW EXCLUSIVE MODE');   // 동시에 두 번 돌려도 한 벌만 넣는다
    const done = [];
    for (const b of BOOKINGS) {
      const { rows: [u] } = await client.query(`SELECT u.id, u.display_name FROM users u WHERE u.username = $1 AND ${employed('u')}`, [b.username]);
      if (!u) throw new Error(`재직 중인 ${b.username} 이 없습니다. 연습 DB 면 npm run db:reset 을 먼저 하세요.`);
      const { rowCount: has } = await client.query(
        'SELECT 1 FROM room_bookings WHERE user_id = $1 AND title = $2 AND cancelled_at IS NULL AND ends_at > clock_timestamp()', [u.id, b.title]);
      if (has === 0) {
        const { rowCount: made } = await client.query(INSERT, [u.id, b.title, b.after, b.start, b.end]);
        if (made === 0) throw new Error(`${b.after}일 뒤 ${b.start}에 비어 있는 회의실이 없습니다.`);
      }
      done.push({ title: `회의실 예약 ${u.display_name} ‘${b.title}’`, made: has === 0 });
    }
    return done;
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  loadEnv();
  const pool = createPool();
  try {
    const done = [...await fillBookings(pool), ...await fillVehicles(pool)];
    for (const d of done) console.log(`${d.title}: ${d.made ? '넣었습니다.' : '이미 있어 그대로 두었습니다.'}`);
    console.log('choi 로 /admin/features 에서 봅니다.');
  } catch (e) {
    console.error(`만들지 못했습니다: ${e.message}`);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}
