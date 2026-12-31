// 연습용: 대신 받은 전화 셋. 10분 전, 45분 전, 3시간 전에 적은 것이고 모두 아직 안 봤고 안 걸었다. 82편의 전화 메모 화면에서 쓴다.
//   npm run sample:memos     없는 것만 넣는다. 이미 있으면 상태도 적은 때도 바꾸지 않는다
// 이 명령이 넣은 것은 submit_key 가 아래의 정해진 값이다. 사람이 적은 것과 섞이지 않는다.
// 지난 때에 적은 것처럼 넣으려고 직접 넣는다. 그래서 기록(audit_events)에는 남지 않는다.
import { fileURLToPath } from 'node:url';
import { createPool, loadEnv, withTransaction } from '../src/db.js';
import { employed } from '../src/employed.js';

const [TO, BACKUP, WRITER] = ['kim', 'lee', 'moon'];
// ago 는 몇 분 전에 적었나
const SAMPLES = [
  { key: '82000000-0000-4000-8000-000000000001', ago: 10, caller: '연습: 솔바람', phone: '010-0000-8201', about: '견적서를 다시 받고 싶다고 함' },
  { key: '82000000-0000-4000-8000-000000000002', ago: 45, caller: '연습: 은하수', phone: '010-0000-8202', about: '납품 날짜를 물어봄' },
  { key: '82000000-0000-4000-8000-000000000003', ago: 180, caller: '연습: 달무리', phone: '010-0000-8203', about: '주문 수량을 바꾸고 싶다고 함' },
];

async function insertSample(client, s) {
  const { rows } = await client.query(`SELECT u.id, u.username, u.department_id FROM users u WHERE u.username = ANY($1) AND ${employed('u')}`, [[TO, BACKUP, WRITER]]);
  const [to, backup, writer] = [TO, BACKUP, WRITER].map((name) => rows.find((u) => u.username === name)
    ?? (() => { throw new Error(`재직 중인 ${name} 이 없습니다. 연습 DB 면 npm run db:reset 을 먼저 하세요.`); })());
  if (to.department_id !== backup.department_id) throw new Error(`${TO} 과 ${BACKUP} 의 부서가 다릅니다. 연습 DB 면 npm run db:reset 을 먼저 하세요.`);
  await client.query(
    `WITH made AS (
       INSERT INTO phone_memos(to_id, backup_id, caller, phone, about, created_by, created_at, submit_key)
       VALUES ($1, $2, $3, $4, $5, $6, now() - make_interval(mins => $7), $8) RETURNING id, created_by, created_at)
     INSERT INTO phone_memo_events(memo_id, kind, actor_id, created_at) SELECT id, 'write', created_by, created_at FROM made`,
    [to.id, backup.id, s.caller, s.phone, s.about, writer.id, s.ago, s.key]);
}

// [{ title, made }]. made 가 false 면 이미 있어 그대로 둔 것이다.
export async function fillMemos(pool) {
  return withTransaction(pool, async (client) => {
    await client.query('LOCK TABLE phone_memos IN SHARE ROW EXCLUSIVE MODE');   // 동시에 두 번 돌려도 한 벌만 넣는다
    const done = [];
    for (const s of SAMPLES) {
      const { rowCount } = await client.query('SELECT 1 FROM phone_memos WHERE submit_key = $1', [s.key]);
      if (rowCount === 0) await insertSample(client, s);
      done.push({ title: `${s.ago}분 전 전화 메모`, made: rowCount === 0 });
    }
    return done;
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  loadEnv();
  const pool = createPool();
  try {
    for (const d of await fillMemos(pool)) console.log(`${d.title}: ${d.made ? '넣었습니다.' : '이미 있어 그대로 두었습니다.'}`);
  } catch (e) {
    console.error(`만들지 못했습니다: ${e.message}`);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}
