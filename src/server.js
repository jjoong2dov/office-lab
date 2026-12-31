import { loadEnv, createPool } from './db.js';
import { createApp } from './app.js';

loadEnv();
const pool = createPool();
pool.on('error', (e) => console.error(`쉬던 DB 연결이 끊겼습니다: ${e.message}`));   // 듣는 곳이 없으면 서버가 꺼져 오류 화면도 못 보여 준다
const port = Number(process.env.PORT || 3000);
createApp(pool).listen(port, '127.0.0.1', () => {
  console.log(`예제상사 사내 시스템: http://127.0.0.1:${port}`);
});
