// 연습용: 새해 선물세트와 그 구성품 셋. 낱개는 본사 창고에 있고 세트는 아직 하나도 만들지 않았다. 80편의 세트 화면에서 쓴다.
//   npm run sample:bundles     없는 품목만 넣는다. 코드가 이미 있으면 그 품목의 재고도 구성도 건드리지 않는다
import { fileURLToPath } from 'node:url';
import { addBundle } from '../src/bundles.js';
import { createPool, loadEnv, withTransaction } from '../src/db.js';
import { addOpeningEntry, todayInSeoul } from '../src/stock.js';

const WAREHOUSE = '본사 창고';
const SET = { code: 'SAMPLE-SET', name: '새해 선물세트' };
const PARTS = [
  { code: 'SAMPLE-NOTE', name: '수첩', need: 1, stock: 30, lowAt: null },
  { code: 'SAMPLE-GPEN', name: '고급 볼펜', need: 2, stock: 34, lowAt: 10 },
  { code: 'SAMPLE-BOX', name: '선물 상자', need: 1, stock: 25, lowAt: null },
];

// [{ name, made }]. made 가 false 면 이미 있어 그대로 둔 것이다. 모두 한 트랜잭션에서 넣는다.
export async function fillBundles(pool) {
  return withTransaction(pool, async (client) => {
    await client.query(`SELECT pg_advisory_xact_lock(hashtext('sample-bundles'))`);   // 동시에 두 번 돌려도 한 벌만 넣는다
    const { rows: [warehouse] } = await client.query('SELECT id FROM warehouses WHERE name = $1', [WAREHOUSE]);
    const { rows: [actor] } = await client.query(`SELECT id FROM users WHERE username = 'moon'`);
    if (!warehouse || !actor) throw new Error(`${WAREHOUSE}, 재고 담당 moon 이 있어야 합니다. 연습 DB 면 npm run db:reset 을 먼저 하세요.`);
    const done = [];
    // 품목의 번호와 새로 넣었는지. 이미 있으면 그 품목의 번호다.
    const addItem = async ({ code, name, lowAt = null }) => {
      const { rows: [made] } = await client.query(
        'INSERT INTO items(code, name, unit, low_at) VALUES ($1, $2, $3, $4) ON CONFLICT (code) DO NOTHING RETURNING id', [code, name, '개', lowAt]);
      done.push({ name: `${name} (${code})`, made: Boolean(made) });
      return { made: Boolean(made), id: made?.id ?? (await client.query('SELECT id FROM items WHERE code = $1', [code])).rows[0].id };
    };
    const parts = [];
    for (const p of PARTS) {
      const { id, made } = await addItem(p);
      if (made) await addOpeningEntry(client, { itemId: id, warehouseId: warehouse.id, qty: p.stock, onDay: await todayInSeoul(client), actorId: actor.id });
      parts.push({ itemId: id, need: p.need });
    }
    const set = await addItem(SET);
    if (set.made) await addBundle(client, { bundleId: set.id, parts });
    return done;
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  loadEnv();
  const pool = createPool();
  try {
    for (const d of await fillBundles(pool)) console.log(`${d.name}: ${d.made ? '넣었습니다.' : '이미 있어 그대로 두었습니다.'}`);
    console.log('lee 로 /bundles 에서 보고, moon 으로 만듭니다.');
  } catch (e) {
    console.error(`만들지 못했습니다: ${e.message}`);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}
