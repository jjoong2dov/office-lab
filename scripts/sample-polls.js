// 연습용: lee 가 연 '봄 전시회 준비 회의'. 후보 닷새에 여덟 명이 모두 답했고, 날마다 안 되는 사람이 있다. 87편의 날짜 모으기 화면에서 쓴다.
//   npm run sample:polls     없을 때만 넣는다. 이미 있으면 상태도 날짜도 바꾸지 않는다
// 이 명령이 넣은 것은 submit_key 가 아래의 정해진 값이다. 사람이 연 것과 섞이지 않는다.
// 여러 사람이 답한 것처럼 넣으려고 직접 넣는다. 그래서 기록(audit_events)에는 남지 않는다.
import { fileURLToPath } from 'node:url';
import { createPool, loadEnv, withTransaction } from '../src/db.js';
import { employed } from '../src/employed.js';

const KEY = '87000000-0000-4000-8000-000000000001';
const TITLE = '봄 전시회 준비 회의';
const OWNER = 'lee';
const PEOPLE = ['lee', 'kim', 'seo', 'park', 'jung', 'moon', 'han', 'yoon'];
const MUST = ['lee', 'seo', 'park'];
const CLOSES_IN = 5;   // 며칠 뒤
const FIRST_IN = 7;
// 첫째 날부터 차례로, 그날 안 되는 사람
const CANNOT = [['seo'], ['kim', 'jung'], ['park', 'moon'], ['han'], ['lee']];

// { title, made }. made 가 false 면 이미 있어 그대로 둔 것이다.
export async function fillPolls(pool) {
  return withTransaction(pool, async (client) => {
    await client.query('LOCK TABLE date_polls IN SHARE ROW EXCLUSIVE MODE');   // 동시에 두 번 돌려도 한 벌만 넣는다
    if ((await client.query('SELECT 1 FROM date_polls WHERE submit_key = $1', [KEY])).rowCount) return { title: TITLE, made: false };
    const { rows } = await client.query(`SELECT u.id, u.username FROM users u WHERE u.username = ANY($1) AND ${employed('u')}`, [PEOPLE]);
    const id = Object.fromEntries(rows.map((u) => [u.username, u.id]));
    const missing = PEOPLE.filter((n) => !id[n]);
    if (missing.length) throw new Error(`재직 중인 ${missing.join(', ')} 이 없습니다. 연습 DB 면 npm run db:reset 을 먼저 하세요.`);

    const { rows: [{ today }] } = await client.query(`SELECT to_char((now() AT TIME ZONE 'Asia/Seoul')::date, 'YYYY-MM-DD') AS today`);
    const { rows: [poll] } = await client.query(
      'INSERT INTO date_polls(title, closes_on, created_by, submit_key) VALUES ($1, $2::date + $3::int, $4, $5) RETURNING id', [TITLE, today, CLOSES_IN, id[OWNER], KEY]);
    for (const i of CANNOT.keys()) {
      await client.query('INSERT INTO date_poll_days(poll_id, day) VALUES ($1, $2::date + $3::int)', [poll.id, today, FIRST_IN + i]);
    }
    for (const name of PEOPLE) {
      await client.query('INSERT INTO date_poll_people(poll_id, user_id, must, answered_at) VALUES ($1, $2, $3, now())', [poll.id, id[name], MUST.includes(name)]);
      for (const [i, cannot] of CANNOT.entries()) {
        await client.query('INSERT INTO date_poll_answers(poll_id, user_id, day, ok) VALUES ($1, $2, $3::date + $4::int, $5)', [poll.id, id[name], today, FIRST_IN + i, !cannot.includes(name)]);
      }
    }
    // 날짜와 사람을 다 넣은 뒤에 적는다. 이 뒤에는 DB 트리거가 더 받지 않는다.
    await client.query(`INSERT INTO date_poll_events(poll_id, kind, actor_id) VALUES ($1, 'open', $2)`, [poll.id, id[OWNER]]);
    return { title: TITLE, made: true };
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  loadEnv();
  const pool = createPool();
  try {
    const d = await fillPolls(pool);
    console.log(`${d.title}: ${d.made ? '넣었습니다.' : '이미 있어 그대로 두었습니다.'}`);
  } catch (e) {
    console.error(`만들지 못했습니다: ${e.message}`);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}
