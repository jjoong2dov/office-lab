// DB 를 비우고 처음부터 다시 만든다 (migrate + seed). 예제 전용 DB 에서만 쓴다.
import { fileURLToPath } from 'node:url';
import { migrate } from './migrate.js';
import { seed } from './seed.js';
import { assertPracticeDb, runOnPracticeDb } from './practice-db.js';

export async function reset(pool) {
  await assertPracticeDb(pool);   // 지우기 전에 먼저 본다
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await migrate(pool);
  await seed(pool);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await runOnPracticeDb(async (pool) => {
    await reset(pool);
    console.log('DB 를 처음 상태로 되돌렸습니다.');
  });
}
