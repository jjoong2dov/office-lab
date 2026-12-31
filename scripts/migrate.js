// migrations/ 의 번호 붙은 SQL 을 순서대로, 한 번씩만 적용한다.
// 명령(npm run db:migrate)으로는 입력을 멈춘 동안에만 한다 (63편). 처음 만드는 빈 DB 는 그냥 된다.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadEnv, createPool } from '../src/db.js';
import { isPaused, waitForWrites, withOps } from '../src/pause.js';

const ownDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'migrations');

// dir: 다른 버전 폴더의 migrations/ 를 적용할 때 (63편). 실패하면 오류의 applied 에 그 전까지 적용한 것이 있다.
export async function migrate(pool, { dir = ownDir } = {}) {
  await pool.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
    name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`);
  const done = new Set((await pool.query('SELECT name FROM schema_migrations')).rows.map((r) => r.name));
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
  const applied = [];
  for (const f of files) {
    if (done.has(f)) continue;
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(fs.readFileSync(path.join(dir, f), 'utf8'));
      await client.query('INSERT INTO schema_migrations(name) VALUES ($1)', [f]);
      await client.query('COMMIT');
      applied.push(f);
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {});   // 연결이 끊겼으면 DB 가 되돌린다. 원래 오류를 가리지 않는다
      throw Object.assign(new Error(`${f} 적용 실패: ${e.message}`), { applied });
    } finally {
      client.release();
    }
  }
  return applied;
}

// 멈춤을 보고 적용한다. 표가 하나도 없는 DB 는 멈출 것이 없어 그냥 한다.
// app_pause 가 아직 없는 DB(62편까지)는 멈출 방법이 없으므로, 서버를 끄라고 알리고 한다.
async function migrateWhilePaused(pool) {
  return withOps(pool, async (client) => {
    const { rows: [db] } = await client.query(
      `SELECT to_regclass('public.app_pause') IS NOT NULL AS can_pause,
              EXISTS (SELECT 1 FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind IN ('r', 'p') AND relname <> 'schema_migrations') AS used`);
    if (db.can_pause) {
      if (!await isPaused(client)) throw new Error('입력을 멈추지 않아 하지 않았습니다. 먼저 npm run pause -- "까닭" 을 하세요.');
      await waitForWrites(client);
    } else if (db.used) console.log('멈춤 기능이 아직 없는 DB 라 멈췄는지 보지 않습니다. 앱이 떠 있으면 저장과 겹칠 수 있습니다.');
    return migrate(pool);
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  loadEnv();
  const pool = createPool();
  try {
    const applied = await migrateWhilePaused(pool);
    console.log(applied.length ? `적용: ${applied.join(', ')}` : '새로 적용할 것이 없습니다.');
  } catch (e) {
    console.error(e.message);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}
