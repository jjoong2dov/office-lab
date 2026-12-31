// 연습용: 만료일을 챙기는 커피 믹스 세 묶음과, 가람문구의 주문 하나. 81편의 곧 만료 화면과 출하에서 쓴다.
//   npm run sample:expiry     품목이 없을 때만 모두 넣는다. 코드가 이미 있으면 재고도 만료일도 주문도 건드리지 않는다
// 들어온 날이 마감한 달이어도 넣는다. 연습 자료라서 그 트랜잭션에서만 마감 트리거를 끈다. 그러면 마감 화면에는 그 달의 숫자가 다르다고 나온다.
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createPool, loadEnv, withTransaction } from '../src/db.js';
import { addLotExpiry } from '../src/expiry.js';
import { addOrder } from '../src/orders.js';
import { addEntry } from '../src/stock.js';

const WAREHOUSE = '본사 창고';
const CUSTOMER = '가람문구';
const ITEM = { code: 'SAMPLE-COFFEE', name: '커피 믹스', unit: '상자' };
const LOTS = [   // expiresIn 이 null 이면 만료일을 모르는 것
  { daysAgo: 40, expiresIn: 60, qty: 20 },
  { daysAgo: 5, expiresIn: 5, qty: 10 },
  { daysAgo: 3, expiresIn: null, qty: 5 },
];
const ORDER = { qty: 8, unitPrice: 12000 };

// { made, orderNo, closed }. made 가 false 면 이미 있어 그대로 둔 것이고, closed 면 마감한 달에 넣은 것이 있다. 모두 한 트랜잭션에서 넣는다.
export async function fillExpiry(pool) {
  return withTransaction(pool, async (client) => {
    await client.query(`SELECT pg_advisory_xact_lock(hashtext('sample-expiry'))`);   // 동시에 두 번 돌려도 한 벌만 넣는다
    if ((await client.query('SELECT 1 FROM items WHERE code = $1', [ITEM.code])).rowCount > 0) return { made: false };
    const idOf = async (sql, value) => (await client.query(sql, [value])).rows[0]?.id;
    const warehouseId = await idOf('SELECT id FROM warehouses WHERE name = $1', WAREHOUSE);
    const partnerId = await idOf('SELECT id FROM partners WHERE name = $1', CUSTOMER);
    const moon = await idOf('SELECT id FROM users WHERE username = $1', 'moon');
    const lee = await idOf('SELECT id FROM users WHERE username = $1', 'lee');
    if (!warehouseId || !partnerId || !moon || !lee) throw new Error(`${WAREHOUSE}, 거래처 ${CUSTOMER}, 재고 담당 moon, 영업팀 lee 가 있어야 합니다. 연습 DB 면 npm run db:reset 을 먼저 하세요.`);
    const day = async (n) => (await client.query(`SELECT to_char((now() AT TIME ZONE 'Asia/Seoul')::date + $1::int, 'YYYY-MM-DD') AS d`, [n])).rows[0].d;

    const closed = (await client.query('SELECT month_closed($1::date) AS yes', [await day(-LOTS[0].daysAgo)])).rows[0].yes;
    if (closed) await client.query('ALTER TABLE stock_entries DISABLE TRIGGER stock_entries_month_open');
    const { rows: [item] } = await client.query('INSERT INTO items(code, name, unit, tracks_expiry) VALUES ($1, $2, $3, true) RETURNING id', [ITEM.code, ITEM.name, ITEM.unit]);
    for (const { daysAgo, expiresIn, qty } of LOTS) {
      const entryId = await addEntry(client, { itemId: item.id, warehouseId, kind: 'in', qty, onDay: await day(-daysAgo), note: '연습 자료', actorId: moon });
      if (expiresIn === null) continue;
      await addLotExpiry(client, { lotId: await idOf('SELECT id FROM stock_lots WHERE entry_id = $1', entryId), expiresOn: await day(expiresIn), actorId: moon });
    }
    if (closed) {
      await client.query('SET CONSTRAINTS ALL IMMEDIATE');   // 미뤄 둔 확인이 남아 있으면 표를 바꿀 수 없다
      await client.query('ALTER TABLE stock_entries ENABLE TRIGGER stock_entries_month_open');
    }
    const orderId = await addOrder(client, {
      partnerId, onDay: await day(0), lines: [{ itemId: item.id, ...ORDER }], actorId: lee, submitKey: crypto.randomUUID(),
    });
    return { made: true, closed, orderNo: (await client.query('SELECT order_no FROM sales_orders WHERE id = $1', [orderId])).rows[0].order_no };
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  loadEnv();
  const pool = createPool();
  try {
    const { made, closed, orderNo } = await fillExpiry(pool);
    if (made) {
      console.log(`${ITEM.name} (${ITEM.code}) 세 묶음과 ${CUSTOMER}의 주문 ${orderNo} 을 넣었습니다.`);
      if (closed) console.log('들어온 날이 마감한 달인 것이 있어, 마감 화면에는 그 달의 숫자가 다르다고 나옵니다.');
    } else console.log(`${ITEM.name} (${ITEM.code}): 이미 있어 그대로 두었습니다.`);
    console.log('moon 으로 /expiry 와 그 주문을 봅니다.');
  } catch (e) {
    console.error(`만들지 못했습니다: ${e.message}`);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}
