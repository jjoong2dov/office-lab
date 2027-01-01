// 연습용: lee 의 도장 신청 셋. 확인을 기다리는 계약서, 오늘 확인받은 확인서, 허락보다 한 부 더 찍은 신청서. 88편의 도장 화면에서 쓴다.
//   npm run sample:stamps     없는 것만 넣는다. 이미 있으면 상태도 날짜도 바꾸지 않는다
// 이 명령이 넣은 것은 submit_key 가 아래의 정해진 값이다. 사람이 신청한 것과 섞이지 않는다.
// 지난 날에 한 것처럼 넣으려고 직접 넣는다. 그래서 기록(audit_events)에는 남지 않는다.
import { fileURLToPath } from 'node:url';
import { createPool, loadEnv, withTransaction } from '../src/db.js';
import { employed } from '../src/employed.js';
import { nextStampNo } from '../src/stamps.js';

const OWNER = 'lee';
const CHECKER = 'moon';
const keyOf = (n) => `88000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
// 먼저 신청한 것부터 적는다. 번호가 신청한 순서대로 붙는다. 날은 오늘부터 며칠 전인지다.
const SAMPLES = [
  {
    key: keyOf(3), doc: ['전시회 참가 신청서', '최종본', '가온전시', 2], asked: 3, checked: 3, stampOn: 1,
    used: { ago: 1, copies: 3, reason: '보관할 것 1부 더' },
  },
  { key: keyOf(2), doc: ['납품 확인서', '최종본', '나래디자인', 1], asked: 1, checked: 0, stampOn: 0 },
  { key: keyOf(1), doc: ['거래 기본 계약서', '3차 수정본', '가람문구', 2], asked: 0, stampOn: 0 },
];

async function insertSample(client, s, owner, checkerId) {
  // 그날의 그 시각. 아직 안 온 시각이면 지금이다.
  const at = async (ago, time) => (await client.query(
    `SELECT least(now(), ((now() AT TIME ZONE 'Asia/Seoul')::date - $1::int + $2::time) AT TIME ZONE 'Asia/Seoul') AS at`, [ago, time])).rows[0].at;
  const dayOf = async (ago) => (await client.query(`SELECT to_char((now() AT TIME ZONE 'Asia/Seoul')::date - $1::int, 'YYYY-MM-DD') AS day`, [ago])).rows[0].day;
  const askedAt = await at(s.asked, '09:10');
  const checkedAt = s.checked === undefined ? null : await at(s.checked, '10:20');
  const status = s.used ? 'used' : checkedAt ? 'ready' : 'asked';
  const { rows: [{ id }] } = await client.query(
    `INSERT INTO stamp_requests(stamp_no, doc_title, version_label, receiver, copies, stamp_on, department_id, status, checked_by, checked_at,
                                used_copies, used_on, used_by, used_reason, counted_by, rev, created_by, created_at, submit_key)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $13, $15, $16, $17, $18) RETURNING id`,
    [await nextStampNo(client, await dayOf(s.asked)), ...s.doc, await dayOf(s.stampOn), owner.department_id, status, checkedAt && checkerId, checkedAt,
      s.used?.copies ?? null, s.used ? await dayOf(s.used.ago) : null, s.used ? owner.id : null, s.used?.reason ?? null,
      { asked: 1, ready: 2, used: 3 }[status], owner.id, askedAt, s.key]);
  const addEvent = (kind, actorId, when, { copies = null, note = null, doc = [null, null, null] } = {}) => client.query(
    `INSERT INTO stamp_events(request_id, kind, copies, note, doc_title, version_label, receiver, actor_id, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`, [id, kind, copies, note, ...doc, actorId, when]);
  await addEvent('ask', owner.id, askedAt, { copies: s.doc[3], doc: s.doc.slice(0, 3) });
  if (checkedAt) await addEvent('check', checkerId, checkedAt);
  if (s.used) await addEvent('use', owner.id, await at(s.used.ago, '15:30'), { copies: s.used.copies, note: s.used.reason });
}

// [{ title, made }]. made 가 false 면 이미 있어 그대로 둔 것이다.
export async function fillStamps(pool) {
  return withTransaction(pool, async (client) => {
    await client.query('LOCK TABLE stamp_requests IN SHARE ROW EXCLUSIVE MODE');   // 동시에 두 번 돌려도 한 벌만 넣는다
    const { rows } = await client.query(`SELECT u.id, u.username, u.department_id FROM users u WHERE u.username = ANY($1) AND ${employed('u')}`, [[OWNER, CHECKER]]);
    const user = Object.fromEntries(rows.map((u) => [u.username, u]));
    const done = [];
    for (const s of SAMPLES) {
      const made = (await client.query('SELECT 1 FROM stamp_requests WHERE submit_key = $1', [s.key])).rowCount === 0;
      if (made) {
        const missing = [OWNER, CHECKER].filter((n) => !user[n]);
        if (missing.length) throw new Error(`재직 중인 ${missing.join(', ')} 이 없습니다. 연습 DB 면 npm run db:reset 을 먼저 하세요.`);
        await insertSample(client, s, user[OWNER], user[CHECKER].id);
      }
      done.push({ title: s.doc[0], made });
    }
    return done;
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  loadEnv();
  const pool = createPool();
  try {
    for (const d of await fillStamps(pool)) console.log(`${d.title}: ${d.made ? '넣었습니다.' : '이미 있어 그대로 두었습니다.'}`);
  } catch (e) {
    console.error(`만들지 못했습니다: ${e.message}`);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}
