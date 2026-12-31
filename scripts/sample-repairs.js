// 연습용: 수리 접수 다섯. 받아 둔 것, 80,000원이라고 한 것, 150,000원이라고 한 것, 고치는 중인 것(60,000원, 묻지 않음), 돌아온 것. 76편의 수리 접수 화면에서 쓴다.
//   npm run sample:repairs     없는 것만 넣는다. 이미 있으면 날짜도 바꾸지 않는다
// 이 명령이 넣은 것은 submit_key 가 아래의 정해진 값이다. 물건의 이름이 같아도 사람이 넣은 접수와 섞이지 않는다.
// 지난 날에 적은 것처럼 넣으려고 직접 넣는다. 그래서 기록(audit_events)에는 남지 않는다.
import { fileURLToPath } from 'node:url';
import { addDays } from '../src/attendance.js';
import { createPool, loadEnv, withTransaction } from '../src/db.js';
import { repairOwnerOk } from '../src/policy.js';
import { nextRepairNo } from '../src/repairs.js';
import { todayInSeoul } from '../src/stock.js';

const SHOP = '가상수리';
const NOT_ASKED = '고객에게 묻지 않음';
// steps 는 [종류, 오늘에서 며칠, 금액, 덧붙인 말]. 마지막으로 상태가 바뀐 날이 status_since 다.
const SAMPLES = [
  { key: '76000000-0000-4000-8000-000000000001', owner: 'lee', customer: '초록문', last4: '1204', item: '연습: 탁상 라벨기', symptom: '전원이 안 들어옴',
    status: 'here', steps: [['receive', -1]] },
  { key: '76000000-0000-4000-8000-000000000002', owner: 'kim', customer: '별사탕', last4: '3318', item: '연습: 문서 재단기', symptom: '칼날이 중간에서 멈춤',
    status: 'quoting', estimate: 80000, steps: [['receive', -4], ['send', -3, null, SHOP], ['estimate', -1, 80000]] },
  { key: '76000000-0000-4000-8000-000000000003', owner: 'lee', customer: '구름빵', last4: '5072', item: '연습: 제본기', symptom: '누르면 큰 소리가 남',
    status: 'quoting', estimate: 150000, steps: [['receive', -5], ['send', -4, null, SHOP], ['estimate', -1, 150000]] },
  { key: '76000000-0000-4000-8000-000000000004', owner: 'lee', customer: '바다색', last4: '6641', item: '연습: 코팅기', symptom: '뜨거워지지 않음',
    status: 'fixing', estimate: 60000, steps: [['receive', -12], ['send', -11, null, SHOP], ['estimate', -10, 60000], ['fix', -9, 60000, NOT_ASKED]] },
  { key: '76000000-0000-4000-8000-000000000005', owner: 'kim', customer: '느티나무', last4: '8890', item: '연습: 전동 스테이플러', symptom: '심이 끝까지 안 박힘',
    status: 'ready', estimate: 45000, steps: [['receive', -13], ['send', -12, null, SHOP], ['estimate', -11, 45000], ['fix', -10, 45000, NOT_ASKED], ['back', -1]] },
];

async function insertSample(client, s, today) {
  const { rows: [who] } = await client.query(`SELECT u.id FROM users u WHERE u.username = $1 AND ${repairOwnerOk('u')}`, [s.owner]);
  if (!who) throw new Error(`영업팀에 재직 중인 ${s.owner} 이 없습니다. 연습 DB 면 npm run db:reset 을 먼저 하세요.`);
  const quoted = s.steps.find(([kind]) => kind === 'estimate');
  const moved = s.steps.filter(([kind]) => kind !== 'estimate').at(-1);
  // 모두 그날 아침 10시에 적은 것으로 넣는다.
  const { rows: [{ id }] } = await client.query(
    `INSERT INTO repairs(repair_no, customer, phone_last4, item, symptom, received_on, owner_id, status, shop, estimate, estimate_on, status_since, rev, created_by, created_at, submit_key)
     VALUES ($1, $2, $3, $4, $5, $6::date, $7, $8, $9, $10, $11::date, ($12::date + time '10:00') AT TIME ZONE 'Asia/Seoul', $13, $7,
             ($6::date + time '10:00') AT TIME ZONE 'Asia/Seoul', $14) RETURNING id`,
    [await nextRepairNo(client), s.customer, s.last4, s.item, s.symptom, addDays(today, s.steps[0][1]), who.id, s.status, s.status === 'here' ? null : SHOP,
      s.estimate ?? null, quoted ? addDays(today, quoted[1]) : null, addDays(today, moved[1]), s.steps.length, s.key]);
  for (const [kind, n, amount = null, note = null] of s.steps) {
    await client.query(
      `INSERT INTO repair_events(repair_id, kind, amount, note, actor_id, created_at)
       VALUES ($1, $2, $3, $4, $5, ($6::date + time '10:00') AT TIME ZONE 'Asia/Seoul')`, [id, kind, amount, note, who.id, addDays(today, n)]);
  }
}

// [{ title, made }]. made 가 false 면 이미 있어 그대로 둔 것이다.
export async function fillRepairs(pool) {
  return withTransaction(pool, async (client) => {
    await client.query('LOCK TABLE repairs IN SHARE ROW EXCLUSIVE MODE');   // 동시에 두 번 돌려도 한 벌만 넣는다
    const today = await todayInSeoul(client);
    const done = [];
    for (const s of SAMPLES) {
      const { rowCount } = await client.query('SELECT 1 FROM repairs WHERE submit_key = $1', [s.key]);
      if (rowCount === 0) await insertSample(client, s, today);
      done.push({ title: s.item, made: rowCount === 0 });
    }
    return done;
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  loadEnv();
  const pool = createPool();
  try {
    for (const d of await fillRepairs(pool)) console.log(`${d.title}: ${d.made ? '넣었습니다.' : '이미 있어 그대로 두었습니다.'}`);
  } catch (e) {
    console.error(`만들지 못했습니다: ${e.message}`);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}
