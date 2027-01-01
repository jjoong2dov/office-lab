// 연습용: 내준 재직증명서 셋. seo 가 100일 전, lee 가 45일 전, kim 이 오늘 낸 것. 모두 moon 이 내줬다. 86편의 증명서와 확인 화면에서 쓴다.
//   npm run sample:certs     없는 것만 넣는다. 이미 있으면 바꾸지 않고, 있는 것의 낸 날과 번호와 글자를 다시 찍는다
// 이 명령이 넣은 것은 submit_key 가 아래의 정해진 값이다.
// 지난 날에 낸 것처럼 넣으려고 직접 넣는다. 그래서 기록(audit_events)에는 남지 않고, 적힌 부서와 직책은 그날이 아니라 지금 것이다.
import { fileURLToPath } from 'node:url';
import { newCode, nextCertNo, snapshotOf } from '../src/certificates.js';
import { createPool, loadEnv, withTransaction } from '../src/db.js';
import { employed } from '../src/employed.js';

const ISSUER = 'moon';
const keyOf = (n) => `86000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
// 먼저 낸 것부터 적는다. 번호가 낸 순서대로 붙는다.
const SAMPLES = [
  { title: '100일 전에 낸 것 (seo)', user: 'seo', items: ['department', 'title'], ago: 100 },
  { title: '45일 전에 낸 것 (lee)', user: 'lee', items: ['department', 'hired'], ago: 45 },
  { title: '오늘 낸 것 (kim)', user: 'kim', items: ['department', 'title'], ago: 0 },
];

async function insertSample(client, s, key, userId, issuerId) {
  const snapshot = await snapshotOf(client, userId);
  if (s.items.includes('hired') && snapshot.hired === null) throw new Error(`${s.user} 의 입사일이 없습니다.`);
  const { rows: [{ day }] } = await client.query(`SELECT to_char((now() AT TIME ZONE 'Asia/Seoul')::date - $1::int, 'YYYY-MM-DD') AS day`, [s.ago]);
  await client.query(
    `INSERT INTO certificates(user_id, items, status, cert_no, code, snapshot, issued_on, issued_by, rev, created_at, submit_key)
     VALUES ($1, $2, 'issued', $3, $4, $5::jsonb, $6::date, $7, 2, least(now(), ($6::date + time '09:00') AT TIME ZONE 'Asia/Seoul'), $8)`,
    [userId, s.items, await nextCertNo(client, day), newCode(), JSON.stringify(snapshot), day, issuerId, key]);
}

// [{ title, made, issued_on, cert_no, code, status }]. made 가 false 면 이미 있어 그대로 둔 것이다.
export async function fillCerts(pool) {
  return withTransaction(pool, async (client) => {
    await client.query('LOCK TABLE certificates IN SHARE ROW EXCLUSIVE MODE');   // 동시에 두 번 돌려도 한 벌만 넣는다
    const { rows } = await client.query(
      `SELECT u.id, u.username FROM users u WHERE u.username = ANY($1) AND ${employed('u')} ORDER BY u.id FOR SHARE OF u`, [[ISSUER, ...SAMPLES.map((s) => s.user)]]);
    const id = Object.fromEntries(rows.map((u) => [u.username, u.id]));
    const find = async (key) => (await client.query(
      `SELECT to_char(issued_on, 'YYYY-MM-DD') AS issued_on, cert_no, code, status FROM certificates WHERE submit_key = $1`, [key])).rows[0];
    const done = [];
    for (const [i, s] of SAMPLES.entries()) {
      const key = keyOf(i + 1);
      const before = await find(key);
      if (!before) {
        const missing = [ISSUER, s.user].filter((n) => !id[n]);
        if (missing.length) throw new Error(`재직 중인 ${missing.join(', ')} 이 없습니다. 연습 DB 면 npm run db:reset 을 먼저 하세요.`);
        await insertSample(client, s, key, id[s.user], id[ISSUER]);
      }
      done.push({ title: s.title, made: !before, ...(before ?? await find(key)) });
    }
    return done;
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  loadEnv();
  const pool = createPool();
  try {
    for (const d of await fillCerts(pool)) {
      console.log(`${d.title}: ${d.made ? '넣었습니다.' : '이미 있어 그대로 두었습니다.'}`);
      console.log(`  낸 날 ${d.issued_on} · 번호 ${d.cert_no} · 확인 글자 ${d.code}${d.status === 'revoked' ? ' · 취소한 문서' : ''}`);
    }
  } catch (e) {
    console.error(`만들지 못했습니다: ${e.message}`);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}
