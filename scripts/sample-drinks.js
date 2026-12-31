// 연습용: lee 가 모으는 '오후 커피'. 여덟 가운데 여섯이 음료를 골랐고, han 은 안 마시고, yoon 은 아직 안 골랐다. 83편의 커피 주문 화면에서 쓴다.
//   npm run sample:drinks     없을 때만 넣는다. 이미 있으면 상태도 마감하는 때도 바꾸지 않는다
// 이 명령이 넣은 것은 submit_key 가 아래의 정해진 값이다. 사람이 연 것과 섞이지 않는다.
// 여러 사람이 고른 것처럼 넣으려고 직접 넣는다. 그래서 기록(audit_events)에는 남지 않는다.
import { fileURLToPath } from 'node:url';
import { createPool, loadEnv, withTransaction } from '../src/db.js';
import { employed } from '../src/employed.js';

const KEY = '83000000-0000-4000-8000-000000000001';
const TITLE = '오후 커피';
const OWNER = 'lee';
const LARGE = 500;
const MENU = [['아메리카노', 3000], ['카페라떼', 4000], ['유자차', 4500]];
// [메뉴 줄 번호, 온도, 크기], 'none' 은 안 마심, null 은 아직 안 고름
const PICKS = {
  lee: [1, 'ice', 'regular'], kim: [1, 'ice', 'regular'], seo: [1, 'ice', 'large'], park: [1, 'hot', 'regular'],
  jung: [2, 'hot', 'regular'], moon: [2, 'hot', 'large'], han: 'none', yoon: null,
};

// { title, made }. made 가 false 면 이미 있어 그대로 둔 것이다.
export async function fillDrinks(pool) {
  return withTransaction(pool, async (client) => {
    await client.query('LOCK TABLE drink_rounds IN SHARE ROW EXCLUSIVE MODE');   // 동시에 두 번 돌려도 한 벌만 넣는다
    if ((await client.query('SELECT 1 FROM drink_rounds WHERE submit_key = $1', [KEY])).rowCount) return { title: TITLE, made: false };
    const names = Object.keys(PICKS);
    const { rows } = await client.query(`SELECT u.id, u.username FROM users u WHERE u.username = ANY($1) AND ${employed('u')}`, [names]);
    const id = Object.fromEntries(rows.map((u) => [u.username, u.id]));
    const missing = names.filter((n) => !id[n]);
    if (missing.length) throw new Error(`재직 중인 ${missing.join(', ')} 이 없습니다. 연습 DB 면 npm run db:reset 을 먼저 하세요.`);

    const { rows: [round] } = await client.query(
      `INSERT INTO drink_rounds(title, closes_at, large_extra, created_by, submit_key) VALUES ($1, now() + interval '3 days', $2, $3, $4) RETURNING id`,
      [TITLE, LARGE, id[OWNER], KEY]);
    const menuIds = [];
    for (const [i, [name, price]] of MENU.entries()) {
      menuIds.push((await client.query('INSERT INTO drink_menu(round_id, line_no, name, price) VALUES ($1, $2, $3, $4) RETURNING id', [round.id, i + 1, name, price])).rows[0].id);
    }
    for (const [name, p] of Object.entries(PICKS)) {
      const [lineNo, temp, size] = Array.isArray(p) ? p : [null, null, null];
      const choice = Array.isArray(p) ? 'drink' : p;
      await client.query(
        `INSERT INTO drink_people(round_id, user_id, choice, menu_id, temp, size, chosen_at) VALUES ($1, $2, $3::text, $4, $5, $6, CASE WHEN $3::text IS NOT NULL THEN now() END)`,
        [round.id, id[name], choice, lineNo && menuIds[lineNo - 1], temp, size]);
    }
    return { title: TITLE, made: true };
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  loadEnv();
  const pool = createPool();
  try {
    const d = await fillDrinks(pool);
    console.log(`${d.title}: ${d.made ? '넣었습니다.' : '이미 있어 그대로 두었습니다.'}`);
  } catch (e) {
    console.error(`만들지 못했습니다: ${e.message}`);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}
