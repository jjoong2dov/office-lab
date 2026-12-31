// 자료 전부 꺼내기 (65편): 누가 언제 만들었고 어디까지 됐는지. exports 표와 반출 폴더를 고치는 일은 이 파일에만 둔다.
// 묶음의 내용은 export-bundle.js 가 만든다. 까닭(reason)은 표에만 두고 기록(audit_events)에는 넣지 않는다.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { record } from './audit.js';
import { verifyPassword } from './auth.js';
import { withTransaction } from './db.js';
import { ExportError, buildBundle } from './export-bundle.js';
import { whileOpen } from './pause.js';

export const KEEP_HOURS = 24;
export const REASON_MAX = 200;
export const LIST_MAX = 50;
const CUT = '만드는 중에 앱이 꺼졌습니다';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

// 업무 오류. status 는 응답 코드, message 는 화면에 보여 줄 말이다.
export class ExportRequestError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const fail = (status, message) => { throw new ExportRequestError(status, message); };

// ── 폴더 ──
// 링크를 모두 푼 실제 자리. 아직 없는 부분은 이름 그대로 붙인다.
function realPlace(dir) {
  if (fs.existsSync(dir)) return fs.realpathSync(dir);
  const parent = path.dirname(dir);
  return parent === dir ? dir : path.join(realPlace(parent), path.basename(dir));
}
function isInside(parent, dir) {
  const rel = path.relative(realPlace(parent), realPlace(dir));
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

// 앱의 계정만 읽는 폴더로 만든다. 도는 중에 지워졌을 수 있어 만들 때마다 부른다.
const makeDir = (dir) => fs.mkdirSync(dir, { recursive: true, mode: 0o700 });

// 반출 폴더: createApp 에 준 값 → 환경 변수 EXPORT_DIR → .data/exports. 없으면 만든다. 두면 안 되는 곳이면 오류를 던져 앱이 켜지지 않는다.
export function prepareExportDir(given, filesDir) {
  const dir = path.resolve(root, given || process.env.EXPORT_DIR || '.data/exports');
  if (isInside(path.join(root, 'public'), dir)) throw new Error('반출 폴더(EXPORT_DIR)는 public/ 안에 둘 수 없습니다.');
  if (isInside(filesDir, dir)) throw new Error('반출 폴더(EXPORT_DIR)는 첨부 폴더(FILES_DIR)와 같거나 그 안에 둘 수 없습니다.');
  makeDir(dir);
  // 이미 있던 폴더의 권한은 말없이 바꾸지 않는다. 다른 데 쓰던 폴더일 수 있다.
  if (process.platform !== 'win32' && (fs.statSync(dir).mode & 0o077) !== 0) {
    throw new Error(`반출 폴더(EXPORT_DIR)를 다른 계정도 볼 수 있습니다. 이 앱만 쓰는 폴더인지 보고 chmod 700 을 하세요: ${dir}`);
  }
  return dir;
}

export const fileNameOf = (key) => `${key}.tar.gz`;
const OUR_NAME = /^([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.tar\.gz(?:\.partial-\w+)?$/;   // 묶음과, 만드는 동안의 임시 폴더

// ── 자물쇠. 만드는 동안 한 연결이 쥐고 있고, 앱이 꺼져 그 연결이 끊기면 DB 가 푼다. ──
const LOCK = [65, 1];
const isLocked = async (db) => (await db.query(
  `SELECT EXISTS (SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND granted AND objsubid = 2
      AND database = (SELECT oid FROM pg_database WHERE datname = current_database())
      AND classid = $1::int::oid AND objid = $2::int::oid) AS held`, LOCK)).rows[0].held;

const markCut = (db, ids) => db.query(
  `UPDATE exports SET status = 'failed', ended_at = greatest(clock_timestamp(), started_at), fail_reason = $2 WHERE status = 'running' AND id = ANY($1)`, [ids, CUT]);

// ── 뒷정리 ── 화면을 열 때와 앱이 켜질 때 부른다.
// 멈춘 것을 실패로 적고, 지난 것을 지난 것으로 적고, 쓰지 않는 파일을 지운다.
export async function tidy(pool, dir) {
  // 줄 → 자물쇠의 순서로 본다. 끝난 것은 끝을 적은 뒤에 자물쇠를 풀므로, 자물쇠가 없는데도 만드는 중이면 멈춘 것이다.
  const { rows: running } = await pool.query(`SELECT id FROM exports WHERE status = 'running'`);
  if (running.length > 0 && !await isLocked(pool)) await markCut(pool, running.map((r) => r.id));
  await pool.query(`UPDATE exports SET status = 'expired' WHERE status = 'ready' AND expires_at <= now()`);

  // 폴더 → 표의 순서로 본다. 파일은 줄을 넣은 뒤에 생기므로, 방금 시작한 것을 모르는 파일로 보지 않는다.
  const names = await fs.promises.readdir(dir).catch((e) => { if (e.code === 'ENOENT') return []; throw e; });
  const { rows } = await pool.query('SELECT storage_key::text AS key, status FROM exports WHERE storage_key IS NOT NULL');
  const status = new Map(rows.map((r) => [r.key, r.status]));
  for (const name of names) {
    const [, key] = name.match(OUR_NAME) ?? [];
    if (!key || ['running', 'ready'].includes(status.get(key))) continue;
    const file = path.join(dir, name);
    // 표에 없는 묶음(DB 를 새로 만들었거나 다른 DB 의 것)은 하루가 지난 뒤에 지운다
    if (!status.has(key)) {
      const st = await fs.promises.stat(file).catch(() => null);
      if (!st || Date.now() - st.mtimeMs < KEEP_HOURS * 3600e3) continue;
    }
    await fs.promises.rm(file, { recursive: true, force: true });
  }
}

// 앱이 켜질 때. 입력을 멈춘 동안에는 하지 않는다. 안 되어도 앱은 켠다 (화면을 열 때 다시 한다).
export function tidyAtStart(pool, dir) {
  whileOpen(pool, () => tidy(pool, dir)).catch((e) => console.error(`꺼낸 자료의 뒷정리를 하지 못했습니다: ${e.message}`));
}

// ── 읽기 ──
// 아직 지난 것으로 적지 못했어도 지난 것은 지난 것으로 보인다.
export async function listExports(db) {
  const { rows } = await db.query(
    `SELECT e.id, e.requested_by, e.reason, e.started_at, e.fail_reason, e.size_bytes, e.sha256, e.tables, e.files, e.expires_at, u.display_name,
            CASE WHEN e.status = 'ready' AND e.expires_at <= now() THEN 'expired' ELSE e.status END AS status
       FROM exports e JOIN users u ON u.id = e.requested_by ORDER BY e.id DESC LIMIT ${LIST_MAX}`);
  return rows;
}

// 받을 수 있는 것인지까지 본다(live). 누구 것인지는 policy.js 의 canDownloadExport 가 본다.
export async function findExport(db, id) {
  if (!/^\d{1,15}$/.test(id)) return null;
  const { rows: [x] } = await db.query(
    `SELECT id, requested_by, storage_key::text AS storage_key, tables, files, status = 'ready' AND expires_at > now() AS live,
            to_char(started_at AT TIME ZONE 'Asia/Seoul', 'YYYY-MM-DD') AS on_day FROM exports WHERE id = $1`, [id]);
  return x ?? null;
}

// ── 만들기 ──
function readReason(raw) {
  const text = typeof raw === 'string' ? raw.replace(/\s+/g, ' ').trim() : '';
  if (text === '') fail(400, '까닭을 적어 주세요.');
  if ([...text].length > REASON_MAX) fail(400, `까닭은 ${REASON_MAX}자까지 적을 수 있습니다.`);
  if (/\p{Cc}/u.test(text)) fail(400, '까닭에 쓸 수 없는 글자가 있습니다.');
  return text;
}

// 시작만 하고 돌아온다. 만드는 일은 뒤에서 돈다. 안 되면 ExportRequestError 이고 아무것도 만들지 않는다.
export async function startExport(pool, { reason: rawReason, password, req, dir, filesDir }) {
  const reason = readReason(rawReason);
  const { rows: [user] } = await pool.query('SELECT password_hash FROM users WHERE id = $1', [req.user.id]);
  if (typeof password !== 'string' || !await verifyPassword(password, user.password_hash)) fail(400, '지금 비밀번호가 맞지 않습니다.');

  // 자물쇠는 앱의 묶음이 아닌 따로 연 연결이 쥔다. 오래 걸려도 다른 사람의 연결이 줄지 않는다.
  const holder = new pg.Client({ connectionString: pool.options.connectionString });
  holder.on('error', (e) => console.error(`자료를 꺼내는 중에 잠금 연결이 끊겼습니다: ${e.message}`));
  const key = crypto.randomUUID();
  let id;
  try {
    await holder.connect();
    const { rows: [{ got }] } = await holder.query('SELECT pg_try_advisory_lock($1::int, $2::int) AS got', LOCK);
    if (!got) fail(409, '이미 만들고 있습니다. 끝난 뒤에 다시 해 주세요.');
    id = await withTransaction(pool, async (client) => {
      const { rows: old } = await client.query(`SELECT id FROM exports WHERE status = 'running'`);   // 자물쇠를 얻었으니 모두 멈춘 것이다
      await markCut(client, old.map((r) => r.id));
      const { rows: [made] } = await client.query(
        `INSERT INTO exports(requested_by, reason, started_at, status, storage_key) VALUES ($1, $2, clock_timestamp(), 'running', $3) RETURNING id`,
        [req.user.id, reason, key]);
      await record(client, req, { action: 'export.request', resourceType: 'export', resourceId: made.id });
      return made.id;
    });
  } catch (e) {
    await holder.end().catch(() => {});
    throw e;
  }
  work(pool, { id, key, req, dir, filesDir })
    .catch((e) => console.error(`꺼내기 ${id} 의 결과를 적지 못했습니다.`, e))   // 만드는 중으로 남고, 다음에 화면을 열 때 실패로 적힌다
    .finally(() => holder.end().catch(() => {}));
  return id;
}

async function work(pool, { id, key, req, dir, filesDir }) {
  const outFile = path.join(dir, fileNameOf(key));
  try {
    makeDir(dir);
    const { tables, files, sha256, size } = await buildBundle({ databaseUrl: pool.options.connectionString, filesDir, outFile });
    await withTransaction(pool, async (client) => {
      const { rowCount } = await client.query(
        `UPDATE exports SET status = 'ready', ended_at = clock_timestamp(), expires_at = clock_timestamp() + make_interval(hours => $2),
                size_bytes = $3, sha256 = $4, tables = $5, files = $6 WHERE id = $1 AND status = 'running'`, [id, KEEP_HOURS, size, sha256, tables, files]);
      if (rowCount === 0) throw new ExportError(CUT);   // 자물쇠를 잃어 그사이에 실패로 적혔다
      await record(client, req, { action: 'export.ready', resourceType: 'export', resourceId: id, detail: { tables, files } });
    });
  } catch (e) {
    await fs.promises.rm(outFile, { force: true });
    let why = '예상하지 못한 오류입니다. 까닭은 서버 출력에 있습니다';
    if (e instanceof ExportError) why = e.message;
    else if (e.code === 'ENOSPC') why = '디스크에 공간이 부족합니다';
    console.error(`꺼내기 ${id} 을 만들지 못했습니다.`, e);
    await pool.query(`UPDATE exports SET status = 'failed', ended_at = clock_timestamp(), fail_reason = $2 WHERE id = $1 AND status = 'running'`, [id, why]);
  }
}
