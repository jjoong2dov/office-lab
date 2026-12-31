// 연습용: 비품을 빌려 간 사람 둘. 55편의 비품 화면에서 쓴다.
//   이도윤이 NB-02 를 6일 전에 빌려 이틀 전까지 돌려주기로 했고 아직 쓰는 중(늦음). 정유나가 PJ-01 을 어제부터 내일까지 쓰는 중.
// 지난 날짜의 예약은 화면으로 만들 수 없어 직접 넣는다. 그래서 기록(audit_events)에는 남지 않는다.
// 그 비품에 끝나지 않은 대여나 예약이 이미 있으면 그대로 둔다. 여러 번 불러도 된다.
import { fileURLToPath } from 'node:url';
import { TODAY } from '../src/employed.js';
import { loadEnv, createPool, withTransaction } from '../src/db.js';

// 비품, 빌린 사람, 시작하는 날과 돌려줄 날(오늘에서 며칠)
const LOANS = [['NB-02', 'lee', -6, -2], ['PJ-01', 'jung', -1, 1]];

export async function fillAssets(pool) {
  return withTransaction(pool, async (client) => {
    const { rows: [admin] } = await client.query(`SELECT user_id AS id FROM user_roles WHERE role = 'asset_admin' ORDER BY user_id LIMIT 1`);
    if (!admin) throw new Error('비품 담당이 없습니다. npm run db:seed 를 먼저 돌려 주세요.');
    const done = [];
    for (const [code, username, from, due] of LOANS) {
      const { rows: [asset] } = await client.query('SELECT id FROM assets WHERE code = $1 AND active FOR NO KEY UPDATE', [code]);
      const { rows: [user] } = await client.query(`SELECT id FROM users WHERE username = $1 AND status = 'active'`, [username]);
      const busy = asset && (await client.query(
        `SELECT 1 FROM asset_loans WHERE asset_id = $1 AND status IN ('booked', 'out', 'returning') LIMIT 1`, [asset.id])).rowCount > 0;
      if (!asset || !user || busy) {
        done.push({ code, username, made: false });
        continue;
      }
      // 전날 오후 4시에 예약하고, 시작하는 날 아침 9시에 내준 것으로 한다.
      const { rows: [loan] } = await client.query(
        `INSERT INTO asset_loans(asset_id, user_id, from_on, due_on, created_at)
         VALUES ($1, $2, ${TODAY} + $3::int, ${TODAY} + $4::int, (${TODAY} + $3::int + time '09:00') AT TIME ZONE 'Asia/Seoul' - interval '17 hours')
         RETURNING id`, [asset.id, user.id, from, due]);
      await client.query(
        `UPDATE asset_loans SET status = 'out', handed_by = $2, handed_at = (from_on + time '09:00') AT TIME ZONE 'Asia/Seoul' WHERE id = $1`,
        [loan.id, admin.id]);
      done.push({ code, username, made: true });
    }
    return done;
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  loadEnv();
  const pool = createPool();
  try {
    for (const d of await fillAssets(pool)) {
      console.log(d.made ? `${d.code}: ${d.username} 이(가) 쓰는 중으로 넣었습니다.`
        : `${d.code}: 끝나지 않은 대여나 예약이 이미 있거나, 비품이나 사람이 없어 그대로 두었습니다.`);
    }
  } catch (e) {
    console.error(`만들지 못했습니다: ${e.message}`);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}
