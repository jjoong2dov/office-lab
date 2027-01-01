// 연습용: 계좌가 바뀌었다는 연락 셋. 모두 moon 이 적었다. 95편의 계좌 변경 확인 화면에서 쓴다.
//   npm run sample:accounts    없는 것만 넣는다. 이미 있으면 상태도 기록도 바꾸지 않는다
// 이 명령이 넣은 것은 submit_key 가 아래의 정해진 값이다. 거래처가 없으면 사는 곳으로 만들고, 파는 곳으로만 있으면 살 수도 있는 곳으로 바꾼다.
// 기록(audit_events)에는 남지 않는다.
import { fileURLToPath } from 'node:url';
import { addAccountChange, addCheckLine } from '../src/account-changes.js';
import { createPool, loadEnv, withTransaction } from '../src/db.js';
import { employed } from '../src/employed.js';

const WRITER = 'moon';
const USERS = [WRITER, 'yoon'];
const keyOf = (n) => `95000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
// checker 는 전부터 알던 연락처로 물어 맞다는 답을 들은 사람
const SAMPLES = [
  { partner: '다온종이', daysAgo: 1, cameBy: 'mail', tail: '4821', checker: null },
  { partner: '나래디자인', daysAgo: 3, cameBy: 'mail', tail: '7730', checker: 'moon' },
  { partner: '가온전시', daysAgo: 5, cameBy: 'paper', tail: '1194', checker: 'yoon' },
];

async function supplierId(client, name) {
  await client.query(
    `INSERT INTO partners(name, kind) VALUES ($1, 'supplier') ON CONFLICT (name) DO UPDATE SET kind = 'both' WHERE partners.kind = 'customer'`, [name]);
  return (await client.query('SELECT id FROM partners WHERE name = $1', [name])).rows[0].id;
}

// [{ partner, made }]. made 가 false 면 이미 있어 그대로 둔 것이다.
export async function fillAccounts(pool) {
  return withTransaction(pool, async (client) => {
    await client.query(`SELECT pg_advisory_xact_lock(hashtext('sample-accounts'))`);   // 동시에 두 번 돌려도 한 벌만 넣는다
    const { rows } = await client.query(`SELECT u.id, u.username FROM users u WHERE u.username = ANY($1) AND ${employed('u')}`, [USERS]);
    const idOf = Object.fromEntries(rows.map((u) => [u.username, u.id]));
    const missing = USERS.filter((n) => !idOf[n]);
    if (missing.length) throw new Error(`재직 중인 ${missing.join(', ')} 이 없습니다. 연습 DB 면 npm run db:reset 을 먼저 하세요.`);
    const done = [];
    for (const [i, s] of SAMPLES.entries()) {
      const submitKey = keyOf(i + 1);
      const made = (await client.query('SELECT 1 FROM account_changes WHERE submit_key = $1', [submitKey])).rowCount === 0;
      if (made) {
        const { rows: [{ day }] } = await client.query(`SELECT to_char((now() AT TIME ZONE 'Asia/Seoul')::date - $1::int, 'YYYY-MM-DD') AS day`, [s.daysAgo]);
        const changeId = await addAccountChange(client, {
          partnerId: await supplierId(client, s.partner), cameBy: s.cameBy, cameOn: day, tail: s.tail, note: '', actorId: idOf[WRITER], submitKey,
        });
        if (s.checker) await addCheckLine(client, { changeId, via: 'known', result: 'yes', note: '지난 명세서에 있던 번호로 담당자에게 물어봄', actorId: idOf[s.checker] });
      }
      done.push({ partner: s.partner, made });
    }
    return done;
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  loadEnv();
  const pool = createPool();
  try {
    for (const d of await fillAccounts(pool)) console.log(`${d.partner}: ${d.made ? '넣었습니다.' : '이미 있어 그대로 두었습니다.'}`);
    console.log('moon 으로 /account-changes 에서 봅니다.');
  } catch (e) {
    console.error(`만들지 못했습니다: ${e.message}`);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}
