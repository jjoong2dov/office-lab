// 매일 도는 백업의 상태 (62편): 표(backup_runs)와 백업 폴더의 last-run.json 을 함께 보고 마지막 것 넷을 고른다.
// 여기서는 읽기만 한다. 돌리고 적는 일은 scripts/backup-daily.js 가 하고, 정해 둔 말과 자물쇠와 파일은 여기 것을 같이 쓴다.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { countNew } from './errors.js';
import { countInto } from './menu-counts.js';
import { canSeeOps } from './policy.js';

export const LATE_HOURS = 24;   // 마지막 성공이 이보다 오래되면 늦은 것이다
const RECENT = 14;              // 화면에 보이는 최근 횟수

export const REASONS = { space: '공간 부족', db: 'DB 에 연결하지 못함', missing: '첨부 파일이 없음', differs: '확인에서 다름', other: '그 밖' };
export const NOT_REMOVED = '오래된 것을 지우지 못했습니다';   // 성공한 줄의 까닭 칸에만 들어간다

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

// 백업 폴더: 준 값 → 환경 변수 BACKUP_DIR → .data/backups. 만들지는 않는다.
// 백업에는 모든 자료가 들어 있으므로, 웹으로 바로 열리는 public/ 안에는 둘 수 없다.
export function resolveBackupDir(given) {
  const dir = path.resolve(root, given || process.env.BACKUP_DIR || '.data/backups');
  const rel = path.relative(path.join(root, 'public'), dir);
  if (rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))) throw new Error('백업 폴더(BACKUP_DIR)는 public/ 안에 둘 수 없습니다.');
  return dir;
}

// ── 자물쇠. 도는 동안 한 연결이 쥐고 있고, 그 연결이 끊기면 DB 가 푼다. ──
const LOCK = [62, 1];
export const tryLock = async (client) => (await client.query('SELECT pg_try_advisory_lock($1::int, $2::int) AS got', LOCK)).rows[0].got;
export const unlock = (client) => client.query('SELECT pg_advisory_unlock($1::int, $2::int)', LOCK);
// 잡아 보지 않고 묻기만 한다. 화면이 잡으면 그 순간 시작한 백업이 건너뛰게 된다.
const isLocked = async (db) => (await db.query(
  `SELECT EXISTS (SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND granted AND objsubid = 2
      AND database = (SELECT oid FROM pg_database WHERE datname = current_database())
      AND classid = $1::int::oid AND objid = $2::int::oid) AS held`, LOCK)).rows[0].held;

// ── last-run.json { at, status, reason }. at 은 시작한 때이고, 표의 started_at 과 같으면 같은 한 번이다. ──
const lastFile = (dir) => path.join(dir, 'last-run.json');

// 없거나 읽을 수 없거나 모르는 모양이면 null.
export function readLast(dir) {
  try {
    const { at, status, reason } = JSON.parse(fs.readFileSync(lastFile(dir), 'utf8'));
    const time = new Date(at);
    const known = status === 'failed' ? Object.values(REASONS).includes(reason) : status === 'ok' && (reason === null || reason === NOT_REMOVED);
    return typeof at === 'string' && !Number.isNaN(time.getTime()) && known ? { at: time, status, reason } : null;
  } catch { return null; }
}

// 임시 파일에 다 쓴 뒤 이름을 바꾼다.
export function writeLast(dir, { at, status, reason }) {
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${lastFile(dir)}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(tmp, `${JSON.stringify({ at: at.toISOString(), status, reason })}\n`);
    fs.renameSync(tmp, lastFile(dir));
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw e;
  }
}

// ── 고르기 ──
// 마지막 성공이 없거나 오래됐는가. DB 도 시계도 쓰지 않는다.
export function isLate(lastOk, now) {
  return !lastOk || now.getTime() - lastOk.getTime() > LATE_HOURS * 3600e3;
}

const COLUMNS = 'id, started_at, ended_at, status, reason, size_bytes';
async function readRows(db) {
  const { rows: recent } = await db.query(`SELECT ${COLUMNS} FROM backup_runs ORDER BY started_at DESC, id DESC LIMIT ${RECENT}`);
  const { rows: tops } = await db.query(`SELECT DISTINCT ON (status) ${COLUMNS} FROM backup_runs ORDER BY status, started_at DESC, id DESC`);
  return { recent, tops };
}

// '도는 중' 인데 자물쇠를 가진 것이 없으면 '중간에 멈춤' 으로 보여 준다. 표를 고치는 것은 다음에 도는 백업이다.
// 백업은 끝을 적은 뒤에 자물쇠를 푼다. 그래서 줄 → 자물쇠 → 줄의 순서로 읽어야, 막 끝난 것을 멈춘 것으로 잘못 보이지 않는다.
async function readRuns(db) {
  let read = await readRows(db);
  const running = (r) => [...r.recent, ...r.tops].filter((x) => x.status === 'running').map((x) => x.id);
  const before = running(read);
  if (before.length === 0) return read;
  let live = null;
  if (await isLocked(db)) {
    live = before.reduce((a, b) => (BigInt(a) > BigInt(b) ? a : b));   // 자물쇠는 하나라, 앞의 것은 이미 멈춘 것이다
  } else {
    read = await readRows(db);
    live = running(read).find((x) => !before.includes(x)) ?? null;   // 그사이에 새로 시작한 것
  }
  const fix = (x) => (x.status === 'running' && x.id !== live ? { ...x, status: 'cut' } : x);
  return { recent: read.recent.map(fix), tops: read.tops.map(fix) };
}

// { last: { try, ok, fail, restore }, late, failedSince, notRemoved, runs }. 없는 것은 null.
// try·ok·fail 은 { started_at, ended_at, status, reason }, restore 는 { folder, checked_at }.
// 중간에 멈춘 것도 백업이 안 된 것이므로 fail 에 들어간다.
export async function backupState(db, { now = new Date(), outDir } = {}) {
  const { recent, tops } = await readRuns(db);
  const file = readLast(resolveBackupDir(outDir));
  let all = [...recent, ...tops];
  if (file) {
    const same = (x) => x.started_at.getTime() === file.at.getTime();
    // 표에 끝을 적지 못하고 파일에만 적은 것이면 파일이 맞다.
    if (!all.some((x) => same(x) && ['ok', 'failed'].includes(x.status))) {
      all = [...all.filter((x) => !same(x)), { id: null, started_at: file.at, ended_at: null, status: file.status, reason: file.reason }];
    }
  }
  all.sort((a, b) => b.started_at - a.started_at || Number(b.id ?? 0) - Number(a.id ?? 0));
  const pick = (...statuses) => all.find((x) => statuses.includes(x.status)) ?? null;
  const ok = pick('ok');
  const fail = pick('failed', 'cut');
  const { rows: [restore = null] } = await db.query('SELECT folder, checked_at FROM restore_checks ORDER BY checked_at DESC, id DESC LIMIT 1');
  return {
    last: { try: all[0] ?? null, ok, fail, restore },
    late: isLate(ok && (ok.ended_at ?? ok.started_at), now),
    failedSince: Boolean(ok && fail && fail.started_at > ok.started_at),
    notRemoved: ok?.reason === NOT_REMOVED,
    runs: recent,
  };
}

// 메뉴의 운영 옆 숫자: 백업이 늦었으면 1, 거기에 새 오류의 수(64편)를 더한다. 운영 담당에게만.
export function withBackups(pool, outDir) {
  return async (req, res, next) => {
    if (canSeeOps(req.user)) {
      await countInto(pool, req, 'backups', async (db) => ((await backupState(db, { outDir })).late ? 1 : 0) + await countNew(db));
    }
    next();
  };
}
