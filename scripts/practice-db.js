// 연습용 DB 인지 확인한다. DB 를 지우거나 가상 자료를 넣는 일(reset, seed, 확인 스크립트)은 모두 이것을 먼저 거친다.
// 주소에 적힌 이름이 아니라, 실제로 연결된 DB 에 이름을 물어서 PRACTICE_DB 와 비교한다.
import { fileURLToPath } from 'node:url';
import { loadEnv, createPool } from '../src/db.js';

export class NotPracticeDbError extends Error {}

// 괜찮으면 연결된 DB 이름을 돌려주고, 아니면 오류를 던진다. 읽기만 한다.
// <PRACTICE_DB>_restore_ 로 시작하는 DB 는 백업 확인이 만드는 것이라 허용한다.
export async function assertPracticeDb(pool) {
  const { rows: [db] } = await pool.query(
    'SELECT current_database() AS name, host(inet_server_addr()) AS host, inet_server_port() AS port');
  const practice = process.env.PRACTICE_DB;
  if (practice && (db.name === practice || db.name.startsWith(`${practice}_restore_`))) return db.name;
  const where = db.host ? `${db.host}:${db.port}` : '이 컴퓨터의 소켓';
  throw new NotPracticeDbError([
    '멈췄습니다. 아무것도 지우거나 넣지 않았습니다.',
    `  지금 연결된 DB: "${db.name}" (${where})`,
    `  PRACTICE_DB: ${practice ? `"${practice}"` : '없음'}`,
    '  지워도 되는 연습용 DB 가 맞을 때만 .env 의 PRACTICE_DB 에 그 DB 이름을 적으세요.',
  ].join('\n'));
}

// 명령으로 돌릴 때: 연습용 DB 인지 먼저 보고 fn 을 부른다. 아니면 안내만 내고 종료 코드 1 로 끝난다.
export async function runOnPracticeDb(fn) {
  loadEnv();
  const pool = createPool();
  try {
    await assertPracticeDb(pool);
    await fn(pool);
  } catch (e) {
    if (!(e instanceof NotPracticeDbError)) throw e;
    console.error(e.message);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}

// npm run check 가 확인 스크립트보다 먼저 부른다.
if (process.argv[1] === fileURLToPath(import.meta.url)) await runOnPracticeDb(async () => {});
