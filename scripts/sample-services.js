// 연습용: 맡은 사람이 moon 인 '가온 그림판' 10자리. 준 자리 여덟, 그 가운데 하나는 퇴사한 오가람의 것이다. 89편의 유료 프로그램 화면에서 쓴다.
//   npm run sample:services     없을 때만 넣는다. 이미 있으면 자리도 답도 바꾸지 않는다
// 지난 날에 한 것처럼 넣으려고 직접 넣는다. 그래서 기록(audit_events)에는 남지 않는다.
import { fileURLToPath } from 'node:url';
import { NO_PASSWORD } from '../src/auth.js';
import { createPool, loadEnv, withTransaction } from '../src/db.js';
import { employed } from '../src/employed.js';
import { createNewUser } from '../src/org.js';
import { won } from '../src/services.js';

const KEY = '89000000-0000-4000-8000-000000000001';
const NAME = '가온 그림판';
const OWNER = 'moon';
const SEATS = 10;
const PRICE = 22000;
const CHANGEABLE_IN = 40;   // 며칠 뒤
const ASSIGNED_AGO = 200;   // 아래는 모두 며칠 전
const ASKED_AGO = 2;
const ANSWERED_AGO = 1;
const LEAVER = { username: 'sample.left', displayName: '오가람', title: '사원', department: '영업팀', startedAgo: 400, leftAgo: 95 };
// 누구, 답: 며칠 전에 마지막으로 썼나. 'never' 는 받은 뒤로 안 씀, null 은 아직 답 없음
const HOLDERS = [['kim', 1], ['lee', 75], ['seo', 120], ['park', 10], ['jung', null], ['han', 'never'], ['yoon', 3], [LEAVER.username, null]];

// 퇴사한 사람. 비밀번호가 없어 들어올 수 없다. 이미 있으면 그대로 쓴다.
async function leaverId(client, dayOf) {
  const { rows: [found] } = await client.query('SELECT id FROM users WHERE username = $1', [LEAVER.username]);
  if (found) return found.id;
  const { rows: [dept] } = await client.query('SELECT id FROM departments WHERE name = $1', [LEAVER.department]);
  if (!dept) throw new Error(`${LEAVER.department} 이 없습니다. 연습 DB 면 npm run db:reset 을 먼저 하세요.`);
  const id = await createNewUser(client, {
    username: LEAVER.username, passwordHash: NO_PASSWORD, displayName: LEAVER.displayName, title: LEAVER.title, departmentId: dept.id, startsOn: await dayOf(LEAVER.startedAgo),
  });
  const leftOn = await dayOf(LEAVER.leftAgo);
  await client.query(`UPDATE users SET status = 'left', left_on = $2::date WHERE id = $1`, [id, leftOn]);
  await client.query('UPDATE org_assignments SET ends_on = $2::date WHERE user_id = $1 AND ends_on IS NULL', [id, leftOn]);
  return id;
}

// 넣었으면 true, 이미 있어 그대로 두었으면 false
export async function fillServices(pool) {
  return withTransaction(pool, async (client) => {
    await client.query('LOCK TABLE services IN SHARE ROW EXCLUSIVE MODE');   // 동시에 두 번 돌려도 한 벌만 넣는다
    if ((await client.query('SELECT 1 FROM services WHERE submit_key = $1 OR name = $2', [KEY, NAME])).rowCount > 0) return false;
    const dayOf = async (ago) => (await client.query(`SELECT to_char((now() AT TIME ZONE 'Asia/Seoul')::date - $1::int, 'YYYY-MM-DD') AS day`, [ago])).rows[0].day;
    const at = async (ago, time) => (await client.query(`SELECT ($1::date + $2::time) AT TIME ZONE 'Asia/Seoul' AS at`, [await dayOf(ago), time])).rows[0].at;

    const names = [OWNER, ...HOLDERS.map(([username]) => username).filter((u) => u !== LEAVER.username)];
    const { rows } = await client.query(`SELECT u.id, u.username FROM users u WHERE u.username = ANY($1) AND ${employed('u')}`, [names]);
    const idOf = Object.fromEntries(rows.map((u) => [u.username, u.id]));
    const missing = names.filter((u) => !idOf[u]);
    if (missing.length) throw new Error(`재직 중인 ${missing.join(', ')} 이 없습니다. 연습 DB 면 npm run db:reset 을 먼저 하세요.`);
    idOf[LEAVER.username] = await leaverId(client, dayOf);

    const [madeAt, askedAt, answeredAt] = [await at(ASSIGNED_AGO, '09:30'), await at(ASKED_AGO, '10:00'), await at(ANSWERED_AGO, '14:00')];
    const { rows: [service] } = await client.query(
      `INSERT INTO services(name, seats, seat_price, owner_id, changeable_on, asked_at, rev, created_by, created_at, submit_key)
       VALUES ($1, $2, $3, $4, $5::date, $6, $7, $4, $8, $9) RETURNING id`,
      [NAME, SEATS, PRICE, idOf[OWNER], await dayOf(-CHANGEABLE_IN), askedAt, 2 + HOLDERS.length, madeAt, KEY]);   // rev: 넣기, 자리마다 한 번, 물어보기
    const addEvent = (kind, actorId, when, { seatId = null, note = null } = {}) => client.query(
      'INSERT INTO service_events(service_id, seat_id, kind, note, actor_id, created_at) VALUES ($1, $2, $3, $4, $5, $6)', [service.id, seatId, kind, note, actorId, when]);

    await addEvent('create', idOf[OWNER], madeAt, { note: `산 자리 ${SEATS}개, 한 자리 ${won(PRICE)}` });
    const answers = [];
    for (const [username, answer] of HOLDERS) {
      const usedOn = typeof answer === 'number' ? await dayOf(answer) : null;
      const { rows: [seat] } = await client.query(
        `INSERT INTO service_seats(service_id, user_id, assigned_on, last_used_on, never_used, answered_at)
         VALUES ($1, $2, $3::date, $4::date, $5, $6) RETURNING id`,
        [service.id, idOf[username], await dayOf(ASSIGNED_AGO), usedOn, answer === 'never', answer === null ? null : answeredAt]);
      await addEvent('assign', idOf[OWNER], madeAt, { seatId: seat.id });
      if (answer !== null) answers.push([idOf[username], { seatId: seat.id, note: usedOn === null ? '받은 뒤로 안 씀' : `마지막으로 쓴 날 ${usedOn}` }]);
    }
    await addEvent('ask', idOf[OWNER], askedAt, { note: `${HOLDERS.length - 1}명에게` });
    for (const [userId, more] of answers) await addEvent('answer', userId, answeredAt, more);
    return true;
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  loadEnv();
  const pool = createPool();
  try {
    console.log(`${NAME}: ${await fillServices(pool) ? '넣었습니다.' : '이미 있어 그대로 두었습니다.'}`);
  } catch (e) {
    console.error(`만들지 못했습니다: ${e.message}`);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}
