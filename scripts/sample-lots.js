// 연습용: 다온종이에서 세 번 산 핸드크림과, 그것을 나눠 받은 lee 의 주문 셋. 94편의 묶음 찾기 화면에서 쓴다.
//   npm run sample:lots    품목이 없을 때만 모두 넣는다. 코드가 이미 있으면 입고도 출하도 올린 것도 건드리지 않는다
// 마감한 달에 걸리면 아무것도 넣지 않고 멈춘다. 없는 거래처는 만든다. 기록(audit_events)에는 남지 않는다.
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createPool, loadEnv, withTransaction } from '../src/db.js';
import { employed } from '../src/employed.js';
import { addLotCheck } from '../src/lot-checks.js';
import { addOrder, addShipment } from '../src/orders.js';
import { addPurchaseOrder, addReceipt } from '../src/purchase.js';

const WAREHOUSE = '본사 창고';
const ITEM = { code: 'SAMPLE-CREAM', name: '핸드크림', unit: '개' };
const SUPPLIER = '다온종이';
const LOTS = [{ daysAgo: 20, qty: 10 }, { daysAgo: 15, qty: 10 }, { daysAgo: 10, qty: 10 }];   // 산 날과 받은 날이 같다
const COST = 4_000;
const SHIPPED_AGO = 5;   // 주문한 날도 같다
const ORDERS = [{ customer: '가람문구', qty: 8 }, { customer: '나래디자인', qty: 8 }, { customer: '가온전시', qty: 10 }];
const PRICE = 9_000;
const CHECK = { lot: 1, reason: '뚜껑이 새는 것이 있음' };   // LOTS 의 둘째 묶음

// 올린 것의 번호, 이미 있어 그대로 두었으면 null. 모두 한 트랜잭션에서 넣는다.
export async function fillLots(pool) {
  return withTransaction(pool, async (client) => {
    await client.query(`SELECT pg_advisory_xact_lock(hashtext('sample-lots'))`);   // 동시에 두 번 돌려도 한 벌만 넣는다
    if ((await client.query('SELECT 1 FROM items WHERE code = $1', [ITEM.code])).rowCount > 0) return null;
    const userId = async (name) => {
      const { rows: [user] } = await client.query(`SELECT u.id FROM users u WHERE u.username = $1 AND ${employed('u')}`, [name]);
      if (!user) throw new Error(`재직 중인 ${name} 이 없습니다. 연습 DB 면 npm run db:reset 을 먼저 하세요.`);
      return user.id;
    };
    const partnerId = async (name, kind) => {
      await client.query('INSERT INTO partners(name, kind) VALUES ($1, $2) ON CONFLICT (name) DO NOTHING', [name, kind]);
      return (await client.query('SELECT id FROM partners WHERE name = $1', [name])).rows[0].id;
    };
    const openDay = async (daysAgo) => {
      const { rows: [{ day, closed }] } = await client.query(
        `SELECT to_char(d, 'YYYY-MM-DD') AS day, month_closed(d) AS closed FROM (SELECT (now() AT TIME ZONE 'Asia/Seoul')::date - $1::int AS d) x`, [daysAgo]);
      if (closed) throw new Error(`${daysAgo}일 전인 ${day} 은 이미 마감한 달입니다. 마감한 달에는 입고와 출하를 넣을 수 없어 하나도 넣지 않았습니다.`);
      return day;
    };
    const [moon, lee] = [await userId('moon'), await userId('lee')];
    const { rows: [warehouse] } = await client.query('SELECT id FROM warehouses WHERE name = $1', [WAREHOUSE]);
    if (!warehouse) throw new Error(`${WAREHOUSE}가 없습니다. 연습 DB 면 npm run db:reset 을 먼저 하세요.`);

    const { rows: [item] } = await client.query('INSERT INTO items(code, name, unit) VALUES ($1, $2, $3) RETURNING id', [ITEM.code, ITEM.name, ITEM.unit]);
    const supplierId = await partnerId(SUPPLIER, 'supplier');
    const lotIds = [];
    for (const { daysAgo, qty } of LOTS) {
      const onDay = await openDay(daysAgo);
      const purchaseId = await addPurchaseOrder(client, { docId: null, partnerId: supplierId, itemId: item.id, qty, unitPrice: COST, onDay });
      const receiptId = await addReceipt(client, {
        purchase: { id: purchaseId, item_id: item.id, remaining: qty }, warehouseId: warehouse.id, onDay, qty, note: '연습 자료', actorId: moon, submitKey: crypto.randomUUID(),
      });
      lotIds.push((await client.query('SELECT l.id FROM stock_lots l JOIN stock_entries e ON e.id = l.entry_id WHERE e.receipt_id = $1', [receiptId])).rows[0].id);
    }
    const shippedOn = await openDay(SHIPPED_AGO);
    for (const { customer, qty } of ORDERS) {
      const orderId = await addOrder(client, {
        partnerId: await partnerId(customer, 'customer'), onDay: shippedOn, lines: [{ itemId: item.id, qty, unitPrice: PRICE }], actorId: lee, submitKey: crypto.randomUUID(),
      });
      await addShipment(client, { orderId, warehouseId: warehouse.id, onDay: shippedOn, qtys: { 1: String(qty) }, actorId: moon, submitKey: crypto.randomUUID() });
    }
    return addLotCheck(client, { lotId: lotIds[CHECK.lot], reason: CHECK.reason, actorId: moon, submitKey: crypto.randomUUID() });
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  loadEnv();
  const pool = createPool();
  try {
    const id = await fillLots(pool);
    console.log(id === null ? `${ITEM.name} (${ITEM.code}): 이미 있어 그대로 두었습니다.` : `${ITEM.name} (${ITEM.code}) 세 묶음과 출하 셋을 넣고 둘째 묶음을 올렸습니다: /lot-checks/${id}`);
    console.log('moon 으로 /lot-checks 에서 봅니다.');
  } catch (e) {
    console.error(`만들지 못했습니다: ${e.message}`);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}
