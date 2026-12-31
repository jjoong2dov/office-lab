// 입력을 멈추고 연다: npm run pause -- "새 버전을 올립니다"   /   npm run resume
import { loadEnv, createPool } from '../src/db.js';
import { pause, resume } from '../src/pause.js';

loadEnv();
const [mode, ...words] = process.argv.slice(2);
const pool = createPool();
try {
  if (mode === 'on') {
    await pause(pool, { reason: words.join(' ') });
    console.log('이제 멈췄습니다');
  } else if (mode === 'off') {
    await resume(pool);
    console.log('입력을 다시 열었습니다');
  } else throw new Error('사용법: npm run pause -- "까닭"  /  npm run resume');
} catch (e) {
  console.error(e.code === '42P01' ? 'app_pause 표가 없습니다. 63편 앞의 DB 입니다. 먼저 npm run db:migrate 를 하세요.' : `하지 못했습니다: ${e.message}`);
  process.exitCode = 1;
} finally {
  await pool.end();
}
