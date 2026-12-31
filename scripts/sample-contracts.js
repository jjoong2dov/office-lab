// 연습용: 표시마다 계약 하나씩과, 사흘 전에 '봤음' 을 누른 것 하나. 69편의 계약 화면에서 쓴다. 맡은 사람은 moon 이다.
//   npm run sample:contracts                없는 것만 넣는다
//   npm run sample:contracts -- --refresh   없는 것을 넣고, 이 명령이 넣었던 것은 날짜만 오늘을 기준으로 다시 맞춘다
// 이 명령이 넣은 것은 이력의 첫 줄(create)에 sample 표시가 있다. 이름이 비슷해도 사람이 넣은 계약은 건드리지 않는다.
// 지난 날짜의 '봤음' 은 화면으로 만들 수 없어 직접 넣는다. 그래서 기록(audit_events)에는 남지 않는다.
import { fileURLToPath } from 'node:url';
import { addDays } from '../src/attendance.js';
import { createPool, loadEnv, withTransaction } from '../src/db.js';
import { employed } from '../src/employed.js';
import { todayInSeoul } from '../src/stock.js';

const OWNER = 'moon';
const BASIS = '제7조 2항';
// ends, notice, seen 은 오늘에서 며칠인가. notice 가 null 이면 비워 둔다.
const SAMPLES = [
  { key: 'unknown', name: '연습: 정수기 렌털', other: '가상정수', kind: 'rental', ends: 60, notice: null },
  { key: 'over', name: '연습: 창고 임대', other: '가상부동산', kind: 'lease', ends: 20, notice: -5 },
  { key: 'decide', name: '연습: 3층 복사기 렌털', other: '가상렌털', kind: 'rental', ends: 50, notice: 20 },
  { key: 'tell', name: '연습: 화상회의 구독', other: '가상회의', kind: 'subscription', ends: 40, notice: 10, decision: 'stop', reason: '쓰는 사람이 없음' },
  { key: 'ended', name: '연습: 승강기 유지보수', other: '가상승강기', kind: 'service', ends: -3, notice: -33, decision: 'keep', reason: '계속 필요함' },
  { key: 'seen', name: '연습: 2층 복합기 렌털', other: '가상렌털', kind: 'rental', ends: 50, notice: 20, seen: -3 },
];

async function insertSample(client, s, dates, ownerId) {
  const decided = Boolean(s.decision);
  const basis = dates.notice_on === null ? null : BASIS;
  const { rows: [made] } = await client.query(
    `INSERT INTO contracts(name, other_side, kind, ends_on, notice_on, basis, owner_id, seen_on, decision, decided_by, decided_at, decide_reason, created_by)
     VALUES ($1, $2, $3, $4::date, $5::date, $6, $7, $8::date, $9, $10, $11, $12, $7) RETURNING id`,
    [s.name, s.other, s.kind, dates.ends_on, dates.notice_on, basis, ownerId, dates.seen_on,
      s.decision ?? null, decided ? ownerId : null, decided ? new Date() : null, s.reason ?? null]);
  const cells = {
    sample: s.key, name: s.name, other_side: s.other, kind: s.kind, ...dates, basis, owner_id: ownerId,
    decision: s.decision ?? null, decided_by: decided ? ownerId : null, decide_reason: s.reason ?? null,
  };
  const filled = Object.fromEntries(Object.entries(cells).filter(([, v]) => v !== null));
  await client.query(`INSERT INTO contract_events(contract_id, kind, new, actor_id) VALUES ($1, 'create', $2::jsonb, $3)`, [made.id, JSON.stringify(filled), ownerId]);
}

// 날짜만 맞춘다. 그사이에 바꾼 이름, 정한 것, 통지한 것은 그대로 둔다. 근거를 비웠으면 통지기한을 적을 수 없어 다시 채운다.
async function moveSample(client, old, dates) {
  const next = { ...dates, basis: dates.notice_on === null ? old.basis : old.basis ?? BASIS };
  const changed = Object.keys(next).filter((k) => next[k] !== old[k]);
  if (changed.length === 0) return false;
  await client.query(
    'UPDATE contracts SET ends_on = $2::date, notice_on = $3::date, seen_on = $4::date, basis = $5, rev = rev + 1 WHERE id = $1',
    [old.id, next.ends_on, next.notice_on, next.seen_on, next.basis]);
  const side = (from) => JSON.stringify(Object.fromEntries(changed.map((k) => [k, from[k]])));
  await client.query(`INSERT INTO contract_events(contract_id, kind, old, new, actor_id) VALUES ($1, 'edit', $2::jsonb, $3::jsonb, $4)`,
    [old.id, side(old), side(next), old.created_by]);
  return true;
}

// [{ name, did }]. did 는 made(넣음), kept(이미 있어 그대로), moved(날짜를 맞춤), closed(끝내서 못 맞춤).
export async function fillContracts(pool, { refresh = false } = {}) {
  return withTransaction(pool, async (client) => {
    await client.query('LOCK TABLE contracts IN SHARE ROW EXCLUSIVE MODE');   // 동시에 두 번 돌려도 한 벌만 넣는다
    const today = await todayInSeoul(client);
    const at = (n) => (n === null || n === undefined ? null : addDays(today, n));
    const { rows: [owner] } = await client.query(`SELECT u.id FROM users u WHERE u.username = $1 AND ${employed('u')}`, [OWNER]);
    const done = [];
    for (const s of SAMPLES) {
      const dates = { ends_on: at(s.ends), notice_on: at(s.notice), seen_on: at(s.seen) };
      const { rows: [old] } = await client.query(
        `SELECT c.id, c.name, c.basis, c.closed_at, c.created_by, to_char(c.ends_on, 'YYYY-MM-DD') AS ends_on,
                to_char(c.notice_on, 'YYYY-MM-DD') AS notice_on, to_char(c.seen_on, 'YYYY-MM-DD') AS seen_on
           FROM contracts c JOIN contract_events e ON e.contract_id = c.id
          WHERE e.kind = 'create' AND e.new ->> 'sample' = $1 ORDER BY c.id LIMIT 1`, [s.key]);
      if (!old) {
        if (!owner) throw new Error(`맡을 사람(${OWNER})이 재직 중이 아닙니다. 연습 DB 면 npm run db:reset 을 먼저 하세요.`);
        await insertSample(client, s, dates, owner.id);
        done.push({ name: s.name, did: 'made' });
      } else if (refresh && old.closed_at !== null) {
        done.push({ name: old.name, did: 'closed' });
      } else {
        done.push({ name: old.name, did: refresh && await moveSample(client, old, dates) ? 'moved' : 'kept' });
      }
    }
    return done;
  });
}

const SAID = { made: '넣었습니다.', kept: '이미 있어 그대로 두었습니다.', moved: '날짜를 오늘을 기준으로 다시 맞췄습니다.', closed: '끝낸 계약이라 날짜를 맞추지 못했습니다.' };

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  loadEnv();
  const pool = createPool();
  try {
    for (const d of await fillContracts(pool, { refresh: process.argv.includes('--refresh') })) console.log(`${d.name}: ${SAID[d.did]}`);
  } catch (e) {
    console.error(`만들지 못했습니다: ${e.message}`);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}
