// 연습용: 예정인 인사 발령의 날짜를 오늘(한국 날짜)로 당긴다. 반영은 하지 않는다. 그다음 아무 화면이나 열거나 npm run orders:apply 를 돌리면 반영된다.
// 한 사람에게 같은 날 발령은 하나뿐이라, 예정이 여럿인 사람은 가장 가까운 것만 당긴다. 오늘 날짜의 발령이 이미 있는 사람도 당기지 않는다.
import { TODAY } from '../src/employed.js';
import { loadEnv, createPool } from '../src/db.js';

loadEnv();
const pool = createPool();
try {
  const { rows: pulled } = await pool.query(
    `UPDATE personnel_orders o SET effective_on = ${TODAY}
      WHERE o.id IN (SELECT DISTINCT ON (user_id) id FROM personnel_orders WHERE status = 'scheduled' AND effective_on > ${TODAY} ORDER BY user_id, effective_on)
        AND NOT EXISTS (SELECT 1 FROM personnel_orders t WHERE t.user_id = o.user_id AND t.effective_on = ${TODAY} AND t.status <> 'cancelled')
      RETURNING o.id`);
  const { rows: left } = await pool.query(
    `SELECT id, to_char(effective_on, 'YYYY-MM-DD') AS day FROM personnel_orders WHERE status = 'scheduled' AND effective_on > ${TODAY} ORDER BY effective_on, id`);
  console.log(pulled.length ? `오늘로 당긴 발령: ${pulled.map((o) => o.id).join(', ')} (아직 반영하지 않았습니다. 아무 화면이나 열어 보세요)` : '오늘로 당긴 발령이 없습니다.');
  for (const o of left) console.log(`그대로 둔 발령 ${o.id} (${o.day}): 그 사람에게 오늘 날짜의 발령이 이미 있습니다.`);
} catch (e) {
  console.error(`당기지 못했습니다: ${e.message}`);
  process.exitCode = 1;
} finally {
  await pool.end();
}
