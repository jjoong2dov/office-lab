// 연습용: 부족한 품목 셋. 박스 테이프는 오는 중인 것이 없고, 토너는 20일 전에, 종이컵은 5일 전에 주문한 20개가 오는 중이다. 79편의 다시 주문할 것 화면에서 쓴다.
//   npm run sample:reorder     없는 품목만 넣는다. 코드가 이미 있으면 그 품목의 재고도 발주도 건드리지 않는다
// 발주는 결재를 거치지 않은 처음 자료로 넣는다 (doc_id 가 없다).
import { fileURLToPath } from 'node:url';
import { createPool, loadEnv, withTransaction } from '../src/db.js';
import { addPurchaseOrder } from '../src/purchase.js';
import { addOpeningEntry } from '../src/stock.js';

const WAREHOUSE = '본사 창고';
const SUPPLIER = '다온종이';
const [LOW_AT, FILL_TO, STOCK, ORDERED] = [10, 30, 4, 20];
const ITEMS = [
  { code: 'SAMPLE-TAPE', name: '박스 테이프', daysAgo: null },
  { code: 'SAMPLE-TONER', name: '연습용 토너', daysAgo: 20, unitPrice: 50000 },
  { code: 'SAMPLE-CUP', name: '종이컵', daysAgo: 5, unitPrice: 3000 },
];

// [{ name, made }]. made 가 false 면 이미 있어 그대로 둔 것이다. 셋을 한 트랜잭션에서 넣는다.
export async function fillReorder(pool) {
  return withTransaction(pool, async (client) => {
    await client.query(`SELECT pg_advisory_xact_lock(hashtext('sample-reorder'))`);   // 동시에 두 번 돌려도 한 벌만 넣는다
    const { rows: [warehouse] } = await client.query('SELECT id FROM warehouses WHERE name = $1', [WAREHOUSE]);
    const { rows: [partner] } = await client.query('SELECT id FROM partners WHERE name = $1', [SUPPLIER]);
    const { rows: [actor] } = await client.query(`SELECT id FROM users WHERE username = 'moon'`);
    if (!warehouse || !partner || !actor) throw new Error(`${WAREHOUSE}, 거래처 ${SUPPLIER}, 재고 담당 moon 이 있어야 합니다. 연습 DB 면 npm run db:reset 을 먼저 하세요.`);
    const dayBefore = async (n) => (await client.query(`SELECT to_char((now() AT TIME ZONE 'Asia/Seoul')::date - $1::int, 'YYYY-MM-DD') AS d`, [n])).rows[0].d;
    const done = [];
    for (const { code, name, daysAgo, unitPrice } of ITEMS) {
      const { rows: [item] } = await client.query(
        'INSERT INTO items(code, name, unit, low_at, fill_to) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (code) DO NOTHING RETURNING id', [code, name, '개', LOW_AT, FILL_TO]);
      if (item) {
        await addOpeningEntry(client, { itemId: item.id, warehouseId: warehouse.id, qty: STOCK, onDay: await dayBefore(0), actorId: actor.id });
        if (daysAgo !== null) {
          await addPurchaseOrder(client, { docId: null, partnerId: partner.id, itemId: item.id, qty: ORDERED, unitPrice, onDay: await dayBefore(daysAgo) });
        }
      }
      done.push({ name: `${name} (${code})`, made: Boolean(item) });
    }
    return done;
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  loadEnv();
  const pool = createPool();
  try {
    for (const d of await fillReorder(pool)) console.log(`${d.name}: ${d.made ? '넣었습니다.' : '이미 있어 그대로 두었습니다.'}`);
    console.log('moon 으로 /reorder 에서 봅니다.');
  } catch (e) {
    console.error(`만들지 못했습니다: ${e.message}`);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}
