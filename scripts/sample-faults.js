// 연습용: 기계 둘과 고장 신고 두 건. 84편의 고장 신고 화면에서 쓴다.
//   M-01 의 종이 걸림은 다섯 명이 겪는 안 끝난 것, M-02 의 종이 걸림은 3일 전에 고쳤다고 한 것이다.
//   npm run sample:faults     없는 것만 넣는다. 기계는 번호로, 신고는 그 기계의 종이 걸림이 하나라도 있는지로 본다
// 지난 날짜로 여러 사람이 신고한 것처럼 넣으려고 직접 넣는다. 그래서 기록(audit_events)에는 남지 않는다.
import { fileURLToPath } from 'node:url';
import { createPool, loadEnv, withTransaction } from '../src/db.js';
import { employed } from '../src/employed.js';

const MANAGER = 'moon';
const SYMPTOM = 'jam';
// people 은 신고한 순서. since 는 처음 신고한 때, fixed 는 고쳤다고 한 때(지금부터 거꾸로)
const SAMPLES = [
  { code: 'M-01', name: '2층 프린터', place: '2층 복도', people: ['kim', 'lee', 'seo', 'park', 'jung'], since: '2 hours', fixed: null },
  { code: 'M-02', name: '3층 복합기', place: '3층 회의실 앞', people: ['kim'], since: '4 days', fixed: '3 days', fixNote: '걸린 종이를 빼고 안쪽을 닦음' },
];

// [{ code, made }]. made 가 false 면 신고가 이미 있어 그대로 둔 것이다.
export async function fillFaults(pool) {
  return withTransaction(pool, async (client) => {
    await client.query('LOCK TABLE machines, faults IN SHARE ROW EXCLUSIVE MODE');   // 동시에 두 번 돌려도 한 벌만 넣는다
    const names = [...new Set([MANAGER, ...SAMPLES.flatMap((s) => s.people)])];
    const { rows } = await client.query(`SELECT u.id, u.username FROM users u WHERE u.username = ANY($1) AND ${employed('u')}`, [names]);
    const id = Object.fromEntries(rows.map((u) => [u.username, u.id]));
    const missing = names.filter((n) => !id[n]);
    if (missing.length) throw new Error(`재직 중인 ${missing.join(', ')} 이 없습니다. 연습 DB 면 npm run db:reset 을 먼저 하세요.`);

    const out = [];
    for (const s of SAMPLES) {
      await client.query(
        `INSERT INTO machines(code, name, place, created_by, created_at) VALUES ($1, $2, $3, $4, now() - interval '30 days') ON CONFLICT (code) DO NOTHING`, [s.code, s.name, s.place, id[MANAGER]]);
      const { rows: [machine] } = await client.query('SELECT id FROM machines WHERE code = $1', [s.code]);
      const made = (await client.query('SELECT 1 FROM faults WHERE machine_id = $1 AND symptom = $2 LIMIT 1', [machine.id, SYMPTOM])).rowCount === 0;
      out.push({ code: s.code, made });
      if (!made) continue;

      const { rows: [fault] } = await client.query(
        `INSERT INTO faults(machine_id, symptom, status, fixed_at, fix_note, created_by, created_at)
         VALUES ($1, $2, CASE WHEN $3::interval IS NULL THEN 'open' ELSE 'fixed' END, now() - $3::interval, $4, $5, now() - $6::interval) RETURNING id`,
        [machine.id, SYMPTOM, s.fixed, s.fixNote ?? null, id[s.people[0]], s.since]);
      for (const [i, name] of s.people.entries()) {
        const at = [s.since, i * 10];   // 10분마다 한 명
        await client.query(
          `INSERT INTO fault_people(fault_id, user_id, joined_at, told) VALUES ($1, $2, now() - $3::interval + make_interval(mins => $4), $5)`, [fault.id, id[name], ...at, s.fixed !== null]);
        await client.query(
          `INSERT INTO fault_events(fault_id, kind, actor_id, created_at) VALUES ($1, $2, $3, now() - $4::interval + make_interval(mins => $5))`,
          [fault.id, i === 0 ? 'report' : 'join', id[name], ...at]);
      }
      if (s.fixed !== null) {
        await client.query(
          `INSERT INTO fault_events(fault_id, kind, note, actor_id, created_at) VALUES ($1, 'fix', $2, $3, now() - $4::interval)`, [fault.id, s.fixNote, id[MANAGER], s.fixed]);
      }
      await client.query('UPDATE faults SET rev = $2 WHERE id = $1', [fault.id, s.people.length + (s.fixed === null ? 0 : 1)]);
    }
    return out;
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  loadEnv();
  const pool = createPool();
  try {
    for (const f of await fillFaults(pool)) console.log(`${f.code} 의 종이 걸림: ${f.made ? '넣었습니다.' : '이미 있어 그대로 두었습니다.'}`);
  } catch (e) {
    console.error(`만들지 못했습니다: ${e.message}`);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}
