// 새 버전 올리기와 코드만 되돌리기 (63편): npm run release -- <폴더>   /   npm run rollback
// 버전 폴더들은 한 폴더(appsDir) 안에 나란히 있고, 그 안의 링크 current 가 지금 것을, previous 가 바로 앞의 것을 가리킨다.
// 서버를 끄고 켜는 것과 입력을 다시 여는 것은 하지 않는다. 사람이 한다.
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { loadEnv } from '../src/db.js';
import { isPaused, waitForWrites, withOps } from '../src/pause.js';
import { STEPS } from '../src/release-steps.js';
import { compareMigrations, migrationFiles, readVersion } from '../src/version.js';
import { runDaily } from './backup-daily.js';
import { migrate } from './migrate.js';

const root = fs.realpathSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..'));
const HEALTH_MS = 20000;

// 폴더의 migrations/ 와 DB 에 적용된 목록을 견준다. → { same, onlyInDb, onlyInCode }
export const sameMigrations = async (folder, client) => compareMigrations(migrationFiles(folder), client);

// ── 폴더와 링크 ──
// 링크가 가리키는 폴더. 링크가 없거나 끊겼으면 null. 링크가 아닌 것이 그 자리에 있으면 오류.
function linked(appsDir, name) {
  const link = path.join(appsDir, name);
  const st = fs.lstatSync(link, { throwIfNoEntry: false });
  if (!st) return null;
  if (!st.isSymbolicLink()) throw new Error(`${name} 이 링크가 아닙니다.`);
  try { return fs.realpathSync(link); } catch { return null; }
}

// 임시 이름으로 만든 뒤 이름을 바꾼다. 링크가 없는 순간이 생기지 않는다.
function setLink(appsDir, name, dir) {
  const tmp = path.join(appsDir, `.${name}.${process.pid}.tmp`);
  fs.rmSync(tmp, { force: true });
  fs.symlinkSync(path.relative(appsDir, dir), tmp);
  try { fs.renameSync(tmp, path.join(appsDir, name)); } catch (e) { fs.rmSync(tmp, { force: true }); throw e; }
}
const dropLink = (appsDir, name) => fs.rmSync(path.join(appsDir, name), { force: true });

function versionOf(dir) {
  const version = readVersion(dir);
  if (typeof version !== 'string' || version === '') throw new Error('package.json 에 version 이 없습니다.');
  return version;
}

function openNew(appsDir, folder) {
  const apps = fs.realpathSync(appsDir);
  const dir = fs.realpathSync(folder);
  if (path.dirname(dir) !== apps) throw new Error('새 폴더는 current 링크와 같은 폴더 바로 안에 있어야 합니다.');
  migrationFiles(dir);   // 없으면 여기서 오류
  const now = linked(apps, 'current');
  if (now === dir) throw new Error('이미 current 가 가리키는 폴더입니다.');
  return { apps, dir, now, version: versionOf(dir) };
}

// ── 새 코드를 다른 포트에 띄워 본다 ──
const freePort = () => new Promise((ok, fail) => {
  const s = net.createServer().once('error', fail);
  s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => ok(port)); });
});

// 새 코드의 서버를 띄워 GET /healthz 가 200 이고 버전이 맞는지 본다. 끝나면 언제나 끈다. → 참/거짓
export async function checkHealth({ folder, version, databaseUrl, filesDir }) {
  const port = await freePort();
  const env = { ...process.env, PORT: String(port), DATABASE_URL: databaseUrl };
  if (filesDir) env.FILES_DIR = filesDir;
  const child = spawn(process.execPath, ['src/server.js'], { cwd: folder, env, stdio: ['ignore', 'ignore', 'inherit'] });
  let gone = false;
  const exited = new Promise((ok) => { for (const e of ['exit', 'error']) child.once(e, () => { gone = true; ok(); }); });
  try {
    for (const deadline = Date.now() + HEALTH_MS; !gone && Date.now() < deadline;) {
      try {
        const res = await fetch(`http://127.0.0.1:${port}/healthz`, { signal: AbortSignal.timeout(5000) });
        const body = await res.json();
        return res.status === 200 && body.ok === true && body.version === version;
      } catch { await new Promise((ok) => { setTimeout(ok, 200); }); }   // 아직 뜨는 중
    }
    return false;
  } finally {
    child.kill();
    const hard = setTimeout(() => child.kill('SIGKILL'), 3000);
    await exited;
    clearTimeout(hard);
  }
}

// ── 결과를 표에 적기 ──
// 적지 못해도 이미 한 일의 결과를 바꾸지 않는다.
async function note(db, { version, dir, action, step, ok }) {
  try {
    await db.query('INSERT INTO releases(version, folder_name, action, step, ok) VALUES ($1, $2, $3, $4, $5)', [version, path.basename(dir), action, step, ok]);
  } catch (e) { console.error(`결과를 표에 적지 못했습니다: ${e.message}`); }
}

function openPool(databaseUrl) {
  if (!databaseUrl) throw new Error('DATABASE_URL 이 없습니다.');
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 3, connectionTimeoutMillis: 10000, keepAlive: true });
  pool.on('error', () => {});   // 쉬던 연결이 끊긴 것. 다음 질의가 다시 연결한다
  return pool;
}

// ── 올리기 ──
// → { ok, step, reason }. step 은 마지막으로 하던 단계(STEPS)다. 실패하면 그 뒤는 하지 않고, 입력은 멈춘 채로 둔다. 던지지 않는다.
export async function release({ appsDir, folder, databaseUrl, filesDir, outDir, waitMs = 10000, backupFn = runDaily, healthFn = checkHealth }) {
  let step = 'folder';
  let applied = null;   // ③ 에서 적용한 것. null 이면 ③ 까지 가지 못했다
  let pool;
  try {
    const { apps, dir, now, version } = openNew(appsDir, folder);
    pool = openPool(databaseUrl);
    step = 'paused';
    return await withOps(pool, async (client) => {
      const mustBePaused = async () => {
        if (!await isPaused(client)) throw new Error('입력을 멈추지 않았습니다. 먼저 npm run pause -- "까닭" 을 하세요.');
      };
      const work = async () => {
        await mustBePaused();
        await waitForWrites(client, waitMs);

        step = 'backup';
        const made = await backupFn({ databaseUrl, filesDir, outDir });
        if (made?.status !== 'ok') throw new Error(made?.status === 'skipped' ? '앞의 백업이 아직 돌고 있어 새로 만들지 못했습니다.' : `백업하지 못했습니다: ${made?.reason ?? '까닭 모름'}`);

        step = 'migrate';
        await mustBePaused();   // 백업은 오래 걸린다. 그사이 연결이 끊겨 잠금을 잃었으면 여기서 오류가 난다
        const { onlyInDb } = await sameMigrations(dir, client);
        if (onlyInDb.length) throw new Error(`DB 에는 있는데 새 코드에는 없는 migration 이 있습니다: ${onlyInDb.join(', ')}`);
        applied = [];
        try { applied = await migrate(pool, { dir: path.join(dir, 'migrations') }); } catch (e) { applied = e.applied ?? []; throw e; }

        step = 'health';
        if (!await healthFn({ folder: dir, version, databaseUrl, filesDir })) throw new Error('새 코드를 띄웠지만 /healthz 가 되지 않습니다.');

        step = 'switch';
        await mustBePaused();
        const before = linked(apps, 'previous');
        if (now) setLink(apps, 'previous', now); else dropLink(apps, 'previous');
        try { setLink(apps, 'current', dir); } catch (e) {
          if (before) setLink(apps, 'previous', before); else dropLink(apps, 'previous');
          throw e;
        }
        return { ok: true, step, reason: null };
      };
      const out = await work().catch((e) => ({ ok: false, step, reason: withApplied(e.message, applied) }));
      await note(pool, { version, dir, action: 'release', ...out });
      return out;
    });
  } catch (e) {
    return { ok: false, step, reason: e.message };
  } finally {
    await pool?.end();
  }
}

function withApplied(message, applied) {
  if (applied === null) return message;
  return `${message} (${applied.length ? `이미 적용한 migration 은 되돌리지 않았습니다: ${applied.join(', ')}` : '새로 적용한 migration 은 없습니다'})`;
}

// ── 코드만 되돌리기 ──
// current 를 previous 로 바꾼다. 자료는 건드리지 않는다 (releases 에 한 줄을 적기만 한다). → { ok, step, reason }
// 한 번 되돌리면 previous 를 지운다. 두 번 돌려도 이상했던 버전으로 다시 가지 않는다.
export async function rollback({ appsDir, databaseUrl }) {
  let step = 'folder';
  let pool;
  try {
    const apps = fs.realpathSync(appsDir);
    pool = openPool(databaseUrl);
    return await withOps(pool, async (client) => {
      const now = linked(apps, 'current');   // 잠금을 얻은 뒤에 읽는다. 그 전에는 다른 올리기가 바꿀 수 있다
      const dir = linked(apps, 'previous');
      if (!now) throw new Error('current 링크가 없습니다.');
      if (!dir || dir === now) throw new Error('되돌릴 앞 폴더가 없습니다.');
      const version = versionOf(dir);
      const work = async () => {
        step = 'compare';
        const { same, onlyInDb, onlyInCode } = await sameMigrations(dir, client);
        if (!same) {
          const parts = [onlyInDb.length && `DB 에만 있음: ${onlyInDb.join(', ')}`, onlyInCode.length && `앞 버전에만 있음: ${onlyInCode.join(', ')}`].filter(Boolean);
          throw new Error(`앞 버전과 DB 의 migration 이 달라 되돌리지 않았습니다. ${parts.join(' / ')}`);
        }
        step = 'switch';
        setLink(apps, 'current', dir);
        dropLink(apps, 'previous');
        return { ok: true, step, reason: null };
      };
      const out = await work().catch((e) => ({ ok: false, step, reason: e.message }));
      await note(pool, { version, dir, action: 'rollback', ...out });
      return out;
    });
  } catch (e) {
    return { ok: false, step, reason: e.message };
  } finally {
    await pool?.end();
  }
}

// ── 명령 ──
// 파일과 백업이 버전 폴더 안에 있으면 새 버전에서는 보이지 않는다. 올리기 전에 막는다.
function sharedDir(name, fallback) {
  const dir = path.resolve(root, process.env[name] || fallback);
  const rel = path.relative(root, fs.existsSync(dir) ? fs.realpathSync(dir) : dir);
  if (!rel.startsWith('..') && !path.isAbsolute(rel)) throw new Error(`${name} 이 버전 폴더 안에 있습니다. 새 버전에서는 안 보이게 되므로, 버전 폴더 밖으로 옮기고 전체 경로로 적어 주세요.`);
  return dir;
}

async function main(arg) {
  loadEnv();
  process.env.LC_ALL = 'C';   // 백업이 실패한 까닭을 고르는 데 쓴다 (backup-daily.js)
  const databaseUrl = process.env.DATABASE_URL;
  const appsDir = process.env.APPS_DIR || path.dirname(root);
  const back = arg === '--rollback';
  if (!arg) throw new Error('사용법: npm run release -- <새 코드가 있는 폴더>  /  npm run rollback');
  const r = back ? await rollback({ appsDir, databaseUrl })
    : await release({ appsDir, folder: path.resolve(process.env.INIT_CWD || process.cwd(), arg), databaseUrl, filesDir: sharedDir('FILES_DIR', '.data/files'), outDir: sharedDir('BACKUP_DIR', '.data/backups') });
  if (!r.ok) {
    console.error(`'${STEPS[r.step]}' 에서 멈췄습니다: ${r.reason}`);
    console.error(`current 는 바꾸지 않았습니다.${back ? '' : ' 입력을 멈췄다면 멈춘 채로 있습니다. 여는 것은 npm run resume 입니다.'}`);
    process.exitCode = 1;
    return;
  }
  console.log(`current 를 ${path.basename(fs.realpathSync(path.join(appsDir, 'current')))} 로 바꿨습니다.${back ? ' 자료는 그대로입니다.' : ''}`);
  console.log('이제 서버를 다시 켜세요');
  if (!back) console.log('입력은 멈춘 채로 있습니다. 새 버전을 확인한 뒤 npm run resume 으로 여세요.');
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { await main(process.argv[2]); } catch (e) { console.error(`하지 못했습니다: ${e.message}`); process.exitCode = 1; }
}
