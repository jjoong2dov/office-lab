// 연습용: 들어올 날이 한 번 미뤄진 머그컵 발주 하나와, 그것을 기다리는 lee 의 주문 둘. 93편의 들어올 물건 화면에서 쓴다.
//   npm run sample:arrivals    품목이 없을 때만 모두 넣는다. 코드가 이미 있으면 발주도 주문도 날짜도 건드리지 않는다
// 발주는 결재를 거치지 않은 처음 자료로 넣는다 (doc_id 가 없다). 거래처가 없으면 만든다. 기록(audit_events)에는 남지 않는다.
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { addDate, addWait } from '../src/arrivals.js';
import { createPool, loadEnv, withTransaction } from '../src/db.js';
import { employed } from '../src/employed.js';
import { addOrder } from '../src/orders.js';
import { addPurchaseOrder } from '../src/purchase.js';

const ITEM = { code: 'SAMPLE-MUG', name: '사은품 머그컵', unit: '개' };
const PURCHASE = { supplier: '다온종이', qty: 50, unitPrice: 4_000 };
const DATES = [   // dueIn 과 promisedIn 은 오늘부터 며칠 뒤인지다
  { dueIn: 4, reason: null },
  { dueIn: 8, reason: '공장 사정으로 늦어진다고 함' },
];
const ORDERS = [
  { customer: '가람문구', qty: 20, unitPrice: 6_000, promisedIn: 7 },
  { customer: '나래디자인', qty: 10, unitPrice: 6_000, promisedIn: 12 },
];

// 넣었으면 true, 이미 있어 그대로 두었으면 false. 모두 한 트랜잭션에서 넣는다.
export async function fillArrivals(pool) {
  return withTransaction(pool, async (client) => {
    await client.query(`SELECT pg_advisory_xact_lock(hashtext('sample-arrivals'))`);   // 동시에 두 번 돌려도 한 벌만 넣는다
    if ((await client.query('SELECT 1 FROM items WHERE code = $1', [ITEM.code])).rowCount > 0) return false;
    const userId = async (name) => {
      const { rows: [user] } = await client.query(`SELECT u.id FROM users u WHERE u.username = $1 AND ${employed('u')}`, [name]);
      if (!user) throw new Error(`재직 중인 ${name} 이 없습니다. 연습 DB 면 npm run db:reset 을 먼저 하세요.`);
      return user.id;
    };
    const partnerId = async (name, kind) => {
      await client.query('INSERT INTO partners(name, kind) VALUES ($1, $2) ON CONFLICT (name) DO NOTHING', [name, kind]);
      return (await client.query('SELECT id FROM partners WHERE name = $1', [name])).rows[0].id;
    };
    const dayOf = async (n) => (await client.query(`SELECT to_char((now() AT TIME ZONE 'Asia/Seoul')::date + $1::int, 'YYYY-MM-DD') AS day`, [n])).rows[0].day;
    const [moon, lee, today] = [await userId('moon'), await userId('lee'), await dayOf(0)];

    const { rows: [item] } = await client.query('INSERT INTO items(code, name, unit) VALUES ($1, $2, $3) RETURNING id', [ITEM.code, ITEM.name, ITEM.unit]);
    const purchaseId = await addPurchaseOrder(client, {
      docId: null, partnerId: await partnerId(PURCHASE.supplier, 'supplier'), itemId: item.id, qty: PURCHASE.qty, unitPrice: PURCHASE.unitPrice, onDay: today,
    });
    const [first, ...later] = DATES;
    await addDate(client, { purchaseId, dueOn: await dayOf(first.dueIn), reason: first.reason, actorId: moon });
    for (const { customer, qty, unitPrice, promisedIn } of ORDERS) {
      const orderId = await addOrder(client, {
        partnerId: await partnerId(customer, 'customer'), onDay: today, lines: [{ itemId: item.id, qty, unitPrice }], actorId: lee, submitKey: crypto.randomUUID(),
      });
      await addWait(client, { purchaseId, orderId, promisedOn: await dayOf(promisedIn), actorId: lee, submitKey: crypto.randomUUID() });
    }
    for (const { dueIn, reason } of later) await addDate(client, { purchaseId, dueOn: await dayOf(dueIn), reason, actorId: moon });
    return true;
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  loadEnv();
  const pool = createPool();
  try {
    console.log(`${ITEM.name} (${ITEM.code}) 발주와 주문 둘: ${await fillArrivals(pool) ? '넣었습니다.' : '이미 있어 그대로 두었습니다.'}`);
    console.log('lee 로 /arrivals 에서 봅니다.');
  } catch (e) {
    console.error(`만들지 못했습니다: ${e.message}`);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}
