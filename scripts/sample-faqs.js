// 연습용: moon 이 맡은 답 셋. 97편의 자주 묻는 답 화면에서 쓴다. 마지막으로 확인한 때가 2달, 8달, 14달 전이다.
//   npm run sample:faqs    이미 있는 것은 넣지 않는다. 그사이에 고치거나 확인하거나 내린 것도 그대로 둔다
// 이 명령이 넣은 것은 submit_key 가 아래의 정해진 값이다. 적은 때도 지난 날로 넣는다. 기록(audit_events)에는 남지 않는다.
import { fileURLToPath } from 'node:url';
import { createPool, loadEnv, withTransaction } from '../src/db.js';
import { employed } from '../src/employed.js';
import { addFaq, addMonths, addVersion } from '../src/faqs.js';
import { todayInSeoul } from '../src/stock.js';

const OWNER = 'moon';
const MADE_UP = '(연습용으로 지어낸 답입니다. 실제 회사의 규칙이 아닙니다.)';
const FAQS = [
  { ago: 2, question: '휴가 신청은 어떻게 하나요?', body: '왼쪽 메뉴의 연차에서 날짜를 골라 올립니다.\n부서장이 승인하면 끝입니다.' },
  { ago: 8, question: '출장비는 언제까지 내나요?', body: '돌아온 날부터 7일 안에 출장비 화면에서 냅니다.' },
  { ago: 14, question: '회의실 예약은 며칠 전까지 되나요?', body: '쓰는 날 하루 전까지 회의실 화면에서 예약합니다.' },
];
const keyOf = (n) => `97000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

// [{ id, question, on, made }]. made 가 false 면 이미 있어 그대로 둔 것이다.
export async function fillFaqs(pool) {
  return withTransaction(pool, async (client) => {
    await client.query(`SELECT pg_advisory_xact_lock(hashtext('sample-faqs'))`);   // 동시에 두 번 돌려도 한 벌만 넣는다
    const { rows: [owner] } = await client.query(`SELECT u.id FROM users u WHERE u.username = $1 AND ${employed('u')}`, [OWNER]);
    if (!owner) throw new Error(`재직 중인 ${OWNER} 가 없습니다. 연습 DB 면 npm run db:reset 을 먼저 하세요.`);
    const today = await todayInSeoul(client);
    const out = [];
    for (const [i, { ago, question: q, body }] of FAQS.entries()) {
      const question = `연습: ${q}`;
      const on = addMonths(today, -ago);
      const { rows: [old] } = await client.query('SELECT id::int AS id FROM faqs WHERE submit_key = $1', [keyOf(i + 1)]);
      if (old) {
        out.push({ id: old.id, question, on, made: false });
        continue;
      }
      const at = `${on}T10:00:00+09:00`;
      const id = await addFaq(client, { question, ownerId: owner.id, actorId: owner.id, submitKey: keyOf(i + 1), at });
      await addVersion(client, { faqId: id, version: 1, body: `${body}\n${MADE_UP}`, fromOn: on, basis: '연습용으로 지어냄', actorId: owner.id, createdOn: on, at });
      out.push({ id, question, on, made: true });
    }
    return out;
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  loadEnv();
  const pool = createPool();
  try {
    for (const { id, question, on, made } of await fillFaqs(pool)) console.log(`/faqs/${id} ${question} ${made ? `${on}에 확인한 것으로 넣었습니다.` : '이미 있어 그대로 두었습니다.'}`);
    console.log('moon 으로 /faqs 와 /faqs?box=recheck 에서 봅니다.');
  } catch (e) {
    console.error(`만들지 못했습니다: ${e.message}`);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}
