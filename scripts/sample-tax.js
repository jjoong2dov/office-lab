// 연습용: 가람문구에 볼펜을 보낸 출하 넷과 세금계산서 기록 둘. 90편의 세금계산서 기록 화면에서 쓴다.
//   npm run sample:tax     없을 때만 넣는다. 이미 있으면 출하도 기록도 바꾸지 않는다
// 이 명령이 넣은 것은 submit_key 가 아래의 정해진 값이다. 사람이 넣은 것과 섞이지 않는다. 감사 기록(audit_events)에는 남지 않는다.
// 마감한 달에 걸리면 아무것도 넣지 않고 멈춘다. 판매로 적는 일은 하지 않으므로 판매 화면에는 아직 안 적은 출하로 나온다.
import { fileURLToPath } from 'node:url';
import { createPool, loadEnv, withTransaction } from '../src/db.js';
import { taxOf } from '../src/dues.js';
import { employed } from '../src/employed.js';
import { addOrder, addShipment } from '../src/orders.js';
import { runningBalance } from '../src/stock-balance.js';
import { addEntry, itemEntries } from '../src/stock.js';
import { addTaxRecord } from '../src/tax-records.js';

const CUSTOMER = '가람문구';
const WAREHOUSE = '본사 창고';
const ITEM = 'PEN-BK';
const SELLER = 'lee';
const SHIPPER = 'moon';   // 내보내고, 세금계산서 기록도 적는다
const PRICE = 700;
const keyOf = (kind, n) => `90000000-0000-4000-800${kind}-${String(n).padStart(12, '0')}`;   // kind: 0 주문, 1 출하, 2 기록
// 먼저 보낸 것부터. vatOff 는 적은 세액이 셈한 것과 얼마나 다른지. 없으면 기록을 적지 않는다.
const SAMPLES = [
  { daysAgo: 20, qty: 30, vatOff: 0, tail: 'A1B2' },
  { daysAgo: 15, qty: 20, vatOff: -100, tail: 'C3D4' },
  { daysAgo: 7, qty: 10 },
  { daysAgo: 1, qty: 10 },
];

// 넣었으면 [{ day, id }], 이미 있어 그대로 두었으면 null. 모두 한 트랜잭션에서 넣는다.
export async function fillTax(pool) {
  return withTransaction(pool, async (client) => {
    await client.query(`SELECT pg_advisory_xact_lock(hashtext('sample-tax'))`);   // 동시에 두 번 돌려도 한 벌만 넣는다
    const keys = SAMPLES.map((_, i) => keyOf(0, i + 1));
    if ((await client.query('SELECT 1 FROM sales_orders WHERE submit_key = ANY($1::uuid[])', [keys])).rowCount > 0) return null;
    const idOf = async (sql, value) => (await client.query(sql, [value])).rows[0]?.id;
    const userOf = (username) => idOf(`SELECT u.id FROM users u WHERE u.username = $1 AND ${employed('u')}`, username);
    const partnerId = await idOf('SELECT id FROM partners WHERE name = $1', CUSTOMER);
    const warehouseId = await idOf('SELECT id FROM warehouses WHERE name = $1', WAREHOUSE);
    const itemId = await idOf('SELECT id FROM items WHERE code = $1', ITEM);
    const seller = await userOf(SELLER);
    const shipper = await userOf(SHIPPER);
    if (!partnerId || !warehouseId || !itemId || !seller || !shipper) {
      throw new Error(`거래처 ${CUSTOMER}, ${WAREHOUSE}, 품목 ${ITEM}, 재직 중인 ${SELLER} 와 ${SHIPPER} 이 있어야 합니다. 연습 DB 면 npm run db:reset 을 먼저 하세요.`);
    }

    const plan = [];
    for (const s of SAMPLES) {
      const { rows: [{ day, closed }] } = await client.query(
        `SELECT to_char(d, 'YYYY-MM-DD') AS day, month_closed(d) AS closed FROM (SELECT (now() AT TIME ZONE 'Asia/Seoul')::date - $1::int AS d) x`, [s.daysAgo]);
      if (closed) throw new Error(`${s.daysAgo}일 전인 ${day} 은 이미 마감한 달입니다. 마감한 달에는 출하를 넣을 수 없어 하나도 넣지 않았습니다.`);
      plan.push({ ...s, day });
    }

    // 넷을 모두 보냈을 때 가장 모자라는 수량만큼, 처음 보내는 날에 들어온 것으로 적는다
    await client.query('SELECT 1 FROM items WHERE id = $1 FOR UPDATE', [itemId]);
    const now = (await itemEntries(client, itemId, warehouseId)).map((e) => ({ id: Number(e.id), on: e.on_day, qty: e.qty }));
    const outs = plan.map((s, i) => ({ id: Number.MAX_SAFE_INTEGER - plan.length + i, on: s.day, qty: -s.qty }));
    const lowest = Math.min(...runningBalance([...now, ...outs]).map((l) => l.balance));
    if (lowest < 0) await addEntry(client, { itemId, warehouseId, kind: 'in', qty: -lowest, onDay: plan[0].day, note: '연습 자료', actorId: shipper });

    const made = [];
    for (const [i, s] of plan.entries()) {
      const orderId = await addOrder(client, { partnerId, onDay: s.day, lines: [{ itemId, qty: s.qty, unitPrice: PRICE }], actorId: seller, submitKey: keyOf(0, i + 1) });
      const shipmentId = await addShipment(client, { orderId, warehouseId, onDay: s.day, qtys: { 1: String(s.qty) }, actorId: shipper, submitKey: keyOf(1, i + 1) });
      if (s.vatOff !== undefined) {
        const supply = s.qty * PRICE;
        await addTaxRecord(client, { shipmentId, issuedOn: s.day, supply, vat: Number(taxOf(supply)) + s.vatOff, tail: s.tail, actorId: shipper, submitKey: keyOf(2, i + 1) });
      }
      made.push({ day: s.day, id: shipmentId });
    }
    return made;
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  loadEnv();
  const pool = createPool();
  try {
    const made = await fillTax(pool);
    if (made) for (const s of made) console.log(`${s.day} 에 보낸 출하를 넣었습니다: /tax-records/${s.id}`);
    else console.log(`${CUSTOMER}의 연습용 출하: 이미 있어 그대로 두었습니다.`);
    console.log('moon 으로 /tax-records 를 봅니다.');
  } catch (e) {
    console.error(`만들지 못했습니다: ${e.message}`);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}
