// 연습용: 답하기로 한 날을 넘긴 문의 둘, 오늘까지인 것 하나, 고객을 기다리는 것 하나. 70편의 고객 문의 화면에서 쓴다. 맡은 사람은 lee 와 kim 이다.
//   npm run sample:inquiries     없는 것만 넣는다. 이미 있으면 날짜도 바꾸지 않는다
// 이 명령이 넣은 것은 submit_key 가 아래의 정해진 값이다. 제목이 같아도 사람이 넣은 문의와 섞이지 않는다.
// 지난 날에 적은 것처럼 넣으려고 직접 넣는다. 그래서 기록(audit_events)에는 남지 않는다.
import { fileURLToPath } from 'node:url';
import { addDays } from '../src/attendance.js';
import { createPool, loadEnv, withTransaction } from '../src/db.js';
import { nextInquiryNo } from '../src/inquiries.js';
import { inquiryOwnerOk } from '../src/policy.js';
import { todayInSeoul } from '../src/stock.js';

// received, by, answered 는 오늘에서 며칠인가. answer 가 있으면 답하고 고객을 기다리는 것이다.
const SAMPLES = [
  { key: '70000000-0000-4000-8000-000000000001', title: '연습: 토너가 기계에 안 맞음', partner: '가람문구', owner: 'lee', received: -4, by: -3, said: '지난주에 받은 토너가 기계에 안 들어갑니다. 바꿔 주실 수 있나요?' },
  { key: '70000000-0000-4000-8000-000000000002', title: '연습: 명함 용지 두께', partner: '나래디자인', owner: 'kim', received: -2, by: -1, said: '명함 용지를 더 두꺼운 것으로 바꿀 수 있는지 알고 싶습니다.' },
  { key: '70000000-0000-4000-8000-000000000003', title: '연습: 이번 달 배송 요일', partner: '가람문구', owner: 'lee', received: 0, by: 0, said: '이번 달에는 무슨 요일에 오시나요? 오늘 안으로 알려 주세요.' },
  { key: '70000000-0000-4000-8000-000000000004', title: '연습: 색지 재고', partner: '나래디자인', owner: 'kim', received: -3, by: -1, said: '파란 색지 200장이 있나요?', answer: '파란 색지가 있다고 전화로 말씀드렸습니다. 수량을 정해서 알려 주시기로 했습니다.', answered: -1 },
];

async function insertSample(client, s, today) {
  const { rows: [who] } = await client.query(
    `SELECT u.id AS owner_id, p.id AS partner_id FROM users u, partners p
      WHERE u.username = $1 AND ${inquiryOwnerOk('u')} AND p.name = $2 AND p.kind <> 'supplier'`, [s.owner, s.partner]);
  if (!who) throw new Error(`맡을 사람(${s.owner})이나 거래처(${s.partner})가 없습니다. 연습 DB 면 npm run db:reset 을 먼저 하세요.`);
  const at = (n) => addDays(today, n);
  // 오늘 것은 지금, 지난 것은 그날 아침 10시에 적은 것으로 넣는다.
  const add = (id, kind, body, n, answeredOn = null) => client.query(
    `INSERT INTO inquiry_events(inquiry_id, kind, body, answered_on, actor_id, created_at)
     VALUES ($1, $2, $3, $4::date, $5, least(now(), ($6::date + time '10:00') AT TIME ZONE 'Asia/Seoul'))`, [id, kind, body, answeredOn, who.owner_id, at(n)]);
  const { rows: [{ id }] } = await client.query(
    `INSERT INTO inquiries(inquiry_no, partner_id, title, received_on, answer_by, owner_id, turn, rev, created_by, submit_key)
     VALUES ($1, $2, $3, $4::date, $5::date, $6, $7, $8, $6, $9) RETURNING id`,
    [await nextInquiryNo(client), who.partner_id, s.title, at(s.received), at(s.by), who.owner_id, s.answer ? 'theirs' : 'ours', s.answer ? 2 : 1, s.key]);
  await add(id, 'said', s.said, s.received);
  if (s.answer) await add(id, 'answer', s.answer, s.answered, at(s.answered));
}

// [{ title, made }]. made 가 false 면 이미 있어 그대로 둔 것이다.
export async function fillInquiries(pool) {
  return withTransaction(pool, async (client) => {
    await client.query('LOCK TABLE inquiries IN SHARE ROW EXCLUSIVE MODE');   // 동시에 두 번 돌려도 한 벌만 넣는다
    const today = await todayInSeoul(client);
    const done = [];
    for (const s of SAMPLES) {
      const { rowCount } = await client.query('SELECT 1 FROM inquiries WHERE submit_key = $1', [s.key]);
      if (rowCount === 0) await insertSample(client, s, today);
      done.push({ title: s.title, made: rowCount === 0 });
    }
    return done;
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  loadEnv();
  const pool = createPool();
  try {
    for (const d of await fillInquiries(pool)) console.log(`${d.title}: ${d.made ? '넣었습니다.' : '이미 있어 그대로 두었습니다.'}`);
  } catch (e) {
    console.error(`만들지 못했습니다: ${e.message}`);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}
