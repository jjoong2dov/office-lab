// 연습용: 방문 여섯. 오늘 14:00 예정, 오늘 온 것, 어제 와서 나간 확인이 빠진 것, 45일 전에 나간 것, 45일 전에 취소한 것, 100일 전에 나간 것. 85편의 방문 손님 화면에서 쓴다.
//   npm run sample:visits     없는 것만 넣는다. 이미 있으면 상태도 때도 바꾸지 않는다
// 이 명령이 넣은 것은 submit_key 가 아래의 정해진 값이다. 화면에서 지운 것은 없는 것이므로, 다시 돌리면 다시 들어간다.
// 지난 날에 온 것처럼 넣으려고 직접 넣는다. 그래서 기록(audit_events)에는 남지 않는다.
import { fileURLToPath } from 'node:url';
import { createPool, loadEnv, withTransaction } from '../src/db.js';
import { employed } from '../src/employed.js';

const HOSTS = ['lee', 'park'];
const keyOf = (n) => `85000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
// ago 는 며칠 전의 방문인가. planned 는 오기로 한 때, arrived 와 left 는 온 때와 나간 때(한국 시각)다.
// arrived 가 'now' 면 한 시간 전이다. 자정에서 한 시간이 안 지났으면 오늘 0시로 해서 어제 온 것이 되지 않게 한다.
const SAMPLES = [
  { title: '오늘 14:00에 올 손님', host: 'lee', visitor: '연습: 솔바람', company: '가람문구', ago: 0, planned: '14:00', status: 'planned' },
  { title: '오늘 온 손님', host: 'park', visitor: '연습: 은하수', company: '나루전자', ago: 0, planned: null, status: 'in', arrived: 'now' },
  { title: '어제 와서 나간 확인이 빠진 것', host: 'lee', visitor: '연습: 달무리', company: '', ago: 1, planned: '15:00', status: 'in', arrived: '15:05' },
  { title: '45일 전에 나간 것', host: 'park', visitor: '연습: 물안개', company: '다온상사', ago: 45, planned: '10:00', status: 'out', arrived: '10:02', left: '11:30' },
  { title: '45일 전에 취소한 것', host: 'lee', visitor: '연습: 새벽별', company: '가람문구', ago: 45, planned: '16:00', status: 'cancel' },
  { title: '100일 전에 나간 것', host: 'park', visitor: '연습: 꽃샘', company: '', ago: 100, planned: '13:30', status: 'out', arrived: '13:28', left: '14:40' },
];

// 만날 사람이 스스로 적고, 왔음과 나감과 취소도 스스로 누른 것으로 한다. 적은 때는 오기로 한 날의 전날 09:00, 취소한 때는 그날 09:00 이다.
async function insertSample(client, s, key, hostId) {
  await client.query(
    `WITH d AS (SELECT (now() AT TIME ZONE 'Asia/Seoul')::date - $4::int AS day),
          t AS (SELECT day, (day - 1 + time '09:00') AT TIME ZONE 'Asia/Seoul' AS written, (day + time '09:00') AT TIME ZONE 'Asia/Seoul' AS cancelled,
                       CASE WHEN $7::text = 'now' THEN greatest(now() - interval '1 hour', day::timestamp AT TIME ZONE 'Asia/Seoul')
                            WHEN $7::text IS NOT NULL THEN (day + $7::text::time) AT TIME ZONE 'Asia/Seoul' END AS arrived,
                       (day + $8::text::time) AT TIME ZONE 'Asia/Seoul' AS went FROM d)
     INSERT INTO visits(visitor, company, host_id, planned_on, planned_time, status, arrived_at, arrived_by, left_at, closed_at, closed_by, rev, created_by, created_at, submit_key)
     SELECT $1, $2, $3::bigint, day, $5::time, $6::text, arrived, CASE WHEN arrived IS NOT NULL THEN $3::bigint END, went,
            CASE $6::text WHEN 'out' THEN went WHEN 'cancel' THEN cancelled END, CASE WHEN $6::text IN ('out', 'cancel') THEN $3::bigint END,
            CASE $6::text WHEN 'planned' THEN 1 WHEN 'out' THEN 3 ELSE 2 END, $3::bigint, written, $9 FROM t`,
    [s.visitor, s.company, hostId, s.ago, s.planned, s.status, s.arrived === 'now' ? 'now' : s.arrived ?? null, s.left ?? null, key]);
}

// [{ title, made }]. made 가 false 면 이미 있어 그대로 둔 것이다.
export async function fillVisits(pool) {
  return withTransaction(pool, async (client) => {
    await client.query('LOCK TABLE visits IN SHARE ROW EXCLUSIVE MODE');   // 동시에 두 번 돌려도 한 벌만 넣는다
    const { rows } = await client.query(`SELECT u.id, u.username FROM users u WHERE u.username = ANY($1) AND ${employed('u')}`, [HOSTS]);
    const id = Object.fromEntries(rows.map((u) => [u.username, u.id]));
    const missing = HOSTS.filter((n) => !id[n]);
    if (missing.length) throw new Error(`재직 중인 ${missing.join(', ')} 이 없습니다. 연습 DB 면 npm run db:reset 을 먼저 하세요.`);
    const done = [];
    for (const [i, s] of SAMPLES.entries()) {
      const key = keyOf(i + 1);
      const { rowCount } = await client.query('SELECT 1 FROM visits WHERE submit_key = $1', [key]);
      if (rowCount === 0) await insertSample(client, s, key, id[s.host]);
      done.push({ title: s.title, made: rowCount === 0 });
    }
    return done;
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  loadEnv();
  const pool = createPool();
  try {
    for (const d of await fillVisits(pool)) console.log(`${d.title}: ${d.made ? '넣었습니다.' : '이미 있어 그대로 두었습니다.'}`);
  } catch (e) {
    console.error(`만들지 못했습니다: ${e.message}`);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}
