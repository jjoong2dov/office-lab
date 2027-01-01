// 연습용: moon 의 복사용지 값 비교 하나와 네 곳에서 받은 값. 92편의 값 비교 화면에서 쓴다.
//   npm run sample:prices    없으면 넣는다. 이미 있으면 상태도 날짜도 바꾸지 않는다
// 이 명령이 넣은 것은 submit_key 가 아래의 정해진 값이다. 사람이 만든 것과 섞이지 않는다.
// 어제 한 것처럼 넣으려고 직접 넣는다. 그래서 기록(audit_events)에는 남지 않는다.
import { fileURLToPath } from 'node:url';
import { createPool, loadEnv, withTransaction } from '../src/db.js';
import { employed } from '../src/employed.js';

const OWNER = 'moon';
const KEY = '92000000-0000-4000-8000-000000000001';
const CHECK = { title: '복사용지', spec: 'A4 80g', qty: 10, needIn: 5 };   // needIn 과 arrivesIn 은 오늘부터 며칠 뒤인지다
const QUOTES = [
  { vendor: '가온상회', unitPrice: 9_000, shipping: 15_000, vatMode: 'extra', vat: 10_500, arrivesIn: 8 },
  { vendor: '나래상사', unitPrice: 10_000, shipping: 0, vatMode: 'extra', vat: 10_000, arrivesIn: 8 },
  { vendor: '다솜문구', unitPrice: 12_000, shipping: 0, vatMode: 'included', vat: null, arrivesIn: 4 },
  { vendor: '라온유통', unitPrice: 8_500, shipping: null, vatMode: 'extra', vat: 8_500, arrivesIn: 3 },
];

async function insertCheck(client, ownerId) {
  const dayOf = async (n) => (await client.query(`SELECT to_char((now() AT TIME ZONE 'Asia/Seoul')::date + $1::int, 'YYYY-MM-DD') AS day`, [n])).rows[0].day;
  const yesterday = async (time) => (await client.query(`SELECT ((now() AT TIME ZONE 'Asia/Seoul')::date - 1 + $1::time) AT TIME ZONE 'Asia/Seoul' AS at`, [time])).rows[0].at;
  const createdAt = await yesterday('10:00');
  // 이력의 줄 수와 rev 가 같아야 한다 (price-checks.js 의 onlyAdded). 만든 것 1, 받은 값 넷.
  const { rows: [{ id }] } = await client.query(
    `INSERT INTO price_checks(title, spec, qty, need_on, rev, created_by, created_at, submit_key) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
    [CHECK.title, CHECK.spec, CHECK.qty, await dayOf(CHECK.needIn), QUOTES.length + 1, ownerId, createdAt, KEY]);
  const addEvent = (kind, note, at) => client.query('INSERT INTO price_check_events(check_id, kind, note, actor_id, created_at) VALUES ($1, $2, $3, $4, $5)', [id, kind, note, ownerId, at]);
  await addEvent('create', null, createdAt);
  for (const [i, q] of QUOTES.entries()) {
    const at = await yesterday(`10:${10 + i}`);
    await client.query(
      `INSERT INTO price_quotes(check_id, vendor, unit_price, shipping, vat_mode, vat, arrives_on, seen_on, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [id, q.vendor, q.unitPrice, q.shipping, q.vatMode, q.vat, await dayOf(q.arrivesIn), await dayOf(-1), at]);
    await addEvent('quote', q.vendor, at);
  }
}

// 넣었으면 true, 이미 있어 그대로 두었으면 false
export async function fillPrices(pool) {
  return withTransaction(pool, async (client) => {
    await client.query('LOCK TABLE price_checks IN SHARE ROW EXCLUSIVE MODE');   // 동시에 두 번 돌려도 하나만 넣는다
    if ((await client.query('SELECT 1 FROM price_checks WHERE submit_key = $1', [KEY])).rowCount > 0) return false;
    const { rows: [owner] } = await client.query(`SELECT u.id FROM users u WHERE u.username = $1 AND ${employed('u')}`, [OWNER]);
    if (!owner) throw new Error(`재직 중인 ${OWNER} 이 없습니다. 연습 DB 면 npm run db:reset 을 먼저 하세요.`);
    await insertCheck(client, owner.id);
    return true;
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  loadEnv();
  const pool = createPool();
  try {
    console.log(`${CHECK.title} 값 비교: ${await fillPrices(pool) ? '넣었습니다.' : '이미 있어 그대로 두었습니다.'}`);
  } catch (e) {
    console.error(`만들지 못했습니다: ${e.message}`);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}
