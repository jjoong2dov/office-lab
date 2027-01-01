// 연습용: lee 가 만든 '연습: 박 손님' 의 수업 10회. 96편의 횟수권 화면에서 쓴다. 남은 횟수는 3 이다.
//   npm run sample:passes    이미 있으면 넣지 않는다. 그사이에 적은 줄도 그대로 둔다
// 이 명령이 넣은 것은 submit_key 가 아래의 정해진 값이다. 적은 때도 지난 날로 넣는다. 기록(audit_events)에는 남지 않는다.
import { fileURLToPath } from 'node:url';
import { createPool, loadEnv, withTransaction } from '../src/db.js';
import { employed } from '../src/employed.js';
import { addEntry, addPass } from '../src/passes.js';

const WRITER = 'lee';
const BOUGHT = 40;
// 며칠 전에 썼는지, 그날 취소했는지, 그날 돌려줬는지
const USES = [
  { ago: 38 }, { ago: 33 }, { ago: 28, cancelled: true, givenBack: true }, { ago: 24 }, { ago: 19 }, { ago: 14, cancelled: true }, { ago: 9 }, { ago: 4 },
];
const keyOf = (n) => `96000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

// { id, made }. made 가 false 면 이미 있어 그대로 둔 것이다.
export async function fillPasses(pool) {
  return withTransaction(pool, async (client) => {
    await client.query(`SELECT pg_advisory_xact_lock(hashtext('sample-passes'))`);   // 동시에 두 번 돌려도 한 벌만 넣는다
    const { rows: [old] } = await client.query('SELECT id::int AS id FROM passes WHERE submit_key = $1', [keyOf(0)]);
    if (old) return { id: old.id, made: false };
    const { rows: [lee] } = await client.query(`SELECT u.id, u.department_id FROM users u WHERE u.username = $1 AND ${employed('u')}`, [WRITER]);
    if (!lee) throw new Error(`재직 중인 ${WRITER} 가 없습니다. 연습 DB 면 npm run db:reset 을 먼저 하세요.`);
    const dayAgo = async (n) => (await client.query(`SELECT to_char((now() AT TIME ZONE 'Asia/Seoul')::date - $1::int, 'YYYY-MM-DD') AS d`, [n])).rows[0].d;
    const bought = await dayAgo(BOUGHT);
    const passId = await addPass(client, {
      holder: '연습: 박 손님', tail: '3307', what: '수업 10회', total: 10, boughtOn: bought,
      departmentId: lee.department_id, actorId: lee.id, submitKey: keyOf(0), at: `${bought}T10:00:00+09:00`,
    });
    let n = 0;
    for (const { ago, cancelled, givenBack } of USES) {
      const onDay = await dayAgo(ago);
      const add = (kind, delta, refId, time) => {
        n += 1;
        return addEntry(client, { passId, kind, onDay, delta, refId, actorId: lee.id, submitKey: keyOf(n), at: `${onDay}T${time}:00+09:00` });
      };
      const use = await add('use', -1, null, '10:00');
      const cancel = cancelled ? await add('cancel', 0, use, '11:00') : null;
      if (givenBack) await add('giveback', 1, cancel, '11:10');
    }
    return { id: passId, made: true };
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  loadEnv();
  const pool = createPool();
  try {
    const { id, made } = await fillPasses(pool);
    console.log(`연습: 박 손님의 수업 10회: ${made ? '넣었습니다.' : '이미 있어 그대로 두었습니다.'}`);
    console.log(`lee 로 /passes/${id} 와 /passes?box=cancels 에서 봅니다.`);
  } catch (e) {
    console.error(`만들지 못했습니다: ${e.message}`);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}
