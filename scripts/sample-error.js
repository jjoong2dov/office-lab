// 연습용: 오류 기록 세 건. 64편의 운영 화면에서 쓴다. 앱을 고장 내지 않고, /tasks/:id 에서 난 것으로 적기만 한다.
// 돌릴 때마다 새 번호로 세 건을 더한다. 서버 출력에는 이 번호가 없다.
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { loadEnv, createPool, withTransaction } from '../src/db.js';
import { insertReport } from '../src/errors.js';

// 방식, 종류, 겪은 사람, 몇 분 전
const SAMPLES = [['GET', 'db', 'kim', 42], ['GET', 'db', 'lee', 17], ['GET', 'app', 'park', 3]];

export async function addErrors(pool) {
  return withTransaction(pool, async (client) => {
    const codes = [];
    for (const [method, kind, username, ago] of SAMPLES) {
      const { rows: [user] } = await client.query('SELECT id FROM users WHERE username = $1', [username]);
      codes.push(await insertReport(client, {
        at: new Date(Date.now() - ago * 60e3), method, route: '/tasks/:id', kind, userId: user?.id, requestId: crypto.randomUUID(),
      }));
    }
    return codes;
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  loadEnv();
  const pool = createPool();
  try {
    console.log(`연습 기록을 더했습니다: ${(await addErrors(pool)).join(', ')}`);
  } catch (e) {
    console.error(`넣지 못했습니다: ${e.message}`);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}
