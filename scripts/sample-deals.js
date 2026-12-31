// 연습용: 가람문구에 약속한 값 둘. 복사용지 A4 19,500원(석 달 전부터 여섯 달 뒤까지)과 검정 볼펜 650원(여섯 달 전부터 어제까지). 77편의 화면에서 쓴다.
//   npm run sample:deals     없는 것만 넣는다. 이미 있으면 날짜도 바꾸지 않는다
// 이미 있는지는 거래처, 품목, 메모로 본다(그만 쓴 것도 있는 것이다). 사람이 넣은 약속과 기간이 겹쳐도 넣지 않는다.
// 직접 넣는다. 그래서 기록(audit_events)에는 남지 않는다.
import { fileURLToPath } from 'node:url';
import { createPool, loadEnv, withTransaction } from '../src/db.js';
import { partnerOwnerOk } from '../src/policy.js';
import { todayInSeoul } from '../src/stock.js';

const PARTNER = '가람문구';
const WHO = 'lee';
// from 과 to 는 오늘에서 얼마인가 (PostgreSQL 의 interval)
const SAMPLES = [
  { code: 'PAPER-A4', price: 19500, from: '-3 months', to: '6 months', note: '연습: 통화로 약속함, 문 과장' },
  { code: 'PEN-BK', price: 650, from: '-6 months', to: '-1 day', note: '연습: 만나서 약속함, 문 과장' },
];

// [{ title, made }]. made 가 false 면 이미 있어 그대로 둔 것이다.
export async function fillDeals(pool) {
  return withTransaction(pool, async (client) => {
    await client.query('LOCK TABLE partner_prices IN SHARE ROW EXCLUSIVE MODE');   // 동시에 두 번 돌려도 한 벌만 넣는다
    const today = await todayInSeoul(client);
    const { rows: [partner] } = await client.query('SELECT id FROM partners WHERE name = $1', [PARTNER]);
    const { rows: [who] } = await client.query(`SELECT u.id FROM users u WHERE u.username = $1 AND ${partnerOwnerOk('u')}`, [WHO]);
    const done = [];
    for (const s of SAMPLES) {
      const { rows: [item] } = await client.query('SELECT id, name FROM items WHERE code = $1', [s.code]);
      if (!partner || !who || !item) throw new Error(`${PARTNER}, ${s.code}, 영업팀에 재직 중인 ${WHO} 이 모두 있어야 합니다. 연습 DB 면 npm run db:reset 을 먼저 하세요.`);
      const { rowCount } = await client.query(
        `INSERT INTO partner_prices(partner_id, item_id, price, starts_on, ends_on, note, created_by)
         SELECT $1, $2, $3, x.starts_on, x.ends_on, $4, $5
           FROM (SELECT ($6::date + $7::interval)::date AS starts_on, ($6::date + $8::interval)::date AS ends_on) x
          WHERE NOT EXISTS (SELECT 1 FROM partner_prices d WHERE d.partner_id = $1 AND d.item_id = $2
                  AND (d.note = $4 OR (d.stopped_at IS NULL AND d.starts_on <= x.ends_on AND d.ends_on >= x.starts_on)))`,
        [partner.id, item.id, s.price, s.note, who.id, today, s.from, s.to]);
      done.push({ title: `${PARTNER} · ${item.name} ${s.price.toLocaleString('ko-KR')}원`, made: rowCount > 0 });
    }
    return done;
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  loadEnv();
  const pool = createPool();
  try {
    for (const d of await fillDeals(pool)) console.log(`${d.title}: ${d.made ? '넣었습니다.' : '이미 있어 그대로 두었습니다.'}`);
  } catch (e) {
    console.error(`만들지 못했습니다: ${e.message}`);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}
