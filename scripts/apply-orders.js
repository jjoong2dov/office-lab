// 날짜가 된 인사 발령을 반영한다: npm run orders:apply
// 앱이 요청마다 하는 일과 같다. 돌리지 않아도 누가 화면을 열면 반영된다. 입력을 멈춘 동안에는 하지 않는다 (63편).
import { loadEnv, createPool } from '../src/db.js';
import { isPaused } from '../src/pause.js';
import { applyDueWhileOpen } from '../src/personnel.js';

loadEnv();
const pool = createPool();
try {
  const { paused, applied } = await applyDueWhileOpen(pool);
  if (paused || await isPaused(pool)) console.log('입력을 멈춘 동안이라 반영하지 않았습니다. 다시 연 뒤에 하세요.');
  else console.log(applied.length ? `반영한 발령: ${applied.join(', ')}` : '반영한 발령이 없습니다.');
  const { rows } = await pool.query(`SELECT id, fail_reason FROM personnel_orders WHERE status = 'failed' ORDER BY id`);
  for (const o of rows) console.log(`실패로 남아 있는 발령 ${o.id}: ${o.fail_reason}`);
} catch (e) {
  console.error(`반영하지 못했습니다: ${e.message}`);
  process.exitCode = 1;
} finally {
  await pool.end();
}
