// 여러 번 틀리면 잠깐 멈춤 (60편). login_pauses 와 app_secrets 는 이 파일만 쓴다.
// 있는 아이디인지는 여기서 보지 않는다. 없는 아이디도 똑같이 세고 똑같이 멈춘다.
// 아이디는 그대로 저장하지 않고, 서버에만 있는 값으로 만든 HMAC 으로 바꿔 둔다.
import crypto from 'node:crypto';
import { PAUSE_MINUTES, WRONG_LIMIT, WRONG_WINDOW_MINUTES } from './auth.js';

export const PAUSED_MESSAGE = `여러 번 틀려 잠깐 멈췄습니다. ${PAUSE_MINUTES}분 뒤에 다시 해 주세요.`;
const SECRET = 'login_pause_key';

// 없으면 한 번 만든다. 동시에 만들어도 먼저 들어간 하나만 남고 모두 그것을 쓴다.
async function secret(db) {
  const read = async () => (await db.query('SELECT value FROM app_secrets WHERE name = $1', [SECRET])).rows[0]?.value;
  const found = await read();
  if (found) return found;
  await db.query('INSERT INTO app_secrets(name, value) VALUES ($1, $2) ON CONFLICT (name) DO NOTHING',
    [SECRET, crypto.randomBytes(32).toString('hex')]);
  return read();
}

export async function pauseKey(db, username) {
  return crypto.createHmac('sha256', await secret(db)).update(username).digest('hex');
}

// 지금 멈춰 있는가. 로그인을 받아들이는 트랜잭션 안에서는 lock 으로 불러, 동시에 세고 있는 것이 끝나기를 기다린 뒤에 본다.
export async function isPaused(db, key, { lock = false } = {}) {
  const { rows: [row] } = await db.query(
    `SELECT paused_until > clock_timestamp() AS paused FROM login_pauses WHERE key_hash = $1${lock ? ' FOR SHARE' : ''}`, [key]);
  return row?.paused === true;
}

// 틀린 것을 하나 센다. 줄을 잠근 채 세므로 동시에 틀려도 빠뜨리지 않는다. 트랜잭션 안에서 부른다.
// 돌려주는 값: 'counted'(세기만 함), 'started'(이번 것으로 멈춤), 'already'(이미 멈춰 있어 아무것도 고치지 않음).
export async function countWrong(client, key) {
  await client.query(
    'INSERT INTO login_pauses(key_hash, wrong, first_wrong_at) VALUES ($1, 1, clock_timestamp()) ON CONFLICT (key_hash) DO UPDATE SET wrong = login_pauses.wrong + 1 WHERE login_pauses.paused_until IS NULL',
    [key]);   // 충돌한 줄은 WHERE 에 맞지 않아도 잠긴다
  const { rows: [row] } = await client.query(
    `SELECT wrong, paused_until > clock_timestamp() AS paused,
            paused_until IS NOT NULL OR first_wrong_at <= clock_timestamp() - make_interval(mins => $2) AS over
       FROM login_pauses WHERE key_hash = $1`, [key, WRONG_WINDOW_MINUTES]);
  if (row.paused) return 'already';
  if (row.over) {   // 풀렸거나 10분이 지났으면 이번 것부터 새로 센다
    await client.query('UPDATE login_pauses SET wrong = 1, first_wrong_at = clock_timestamp(), paused_until = NULL WHERE key_hash = $1', [key]);
    row.wrong = 1;
  }
  if (row.wrong < WRONG_LIMIT) return 'counted';
  await client.query('UPDATE login_pauses SET paused_until = clock_timestamp() + make_interval(mins => $2) WHERE key_hash = $1', [key, PAUSE_MINUTES]);
  return 'started';
}

// 풀렸거나 센 지 오래된 줄을 지운다. 아무 아이디나 넣어 줄을 쌓아 두지 못하게. 다른 요청이 잡고 있는 줄은 건너뛴다.
export async function dropOldPauses(pool) {
  await pool.query(
    `DELETE FROM login_pauses WHERE key_hash IN (
       SELECT key_hash FROM login_pauses
        WHERE CASE WHEN paused_until IS NULL THEN first_wrong_at <= now() - make_interval(mins => $1) ELSE paused_until <= now() END
        FOR UPDATE SKIP LOCKED)`, [WRONG_WINDOW_MINUTES]);
}

// 번호로 새 비밀번호를 정한 사람의 멈춤과 센 것을 지운다. 비밀번호를 바꾸는 트랜잭션 안에서 부른다.
export async function clearPause(client, username) {
  await client.query('DELETE FROM login_pauses WHERE key_hash = $1', [await pauseKey(client, username)]);
}
