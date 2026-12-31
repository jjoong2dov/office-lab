// 하루치 백업: node scripts/backup-daily.js   (DATABASE_URL, FILES_DIR, BACKUP_DIR 을 읽는다)
// 시간을 재지 않는다. 컴퓨터의 예약 기능(cron)이 부른다. README 의 '매일 도는 백업' 을 본다.
// 한 벌을 만들고 → 다시 읽어 확인하고 → 성공으로 적고 → 그 뒤에만 오래된 것을 지운다.
// 결과는 표(backup_runs)와 백업 폴더의 last-run.json 에 적는다. DB 에 연결하지 못한 날은 파일에만 남고, 다음에 연결되면 표로 옮긴다.
// 자세한 오류 글은 이 명령의 출력에만 쓰고, 거기서도 비밀번호와 접속 주소는 가린다.
import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import { fileURLToPath } from 'node:url';
import { loadEnv } from '../src/db.js';
import { NOT_REMOVED, REASONS, readLast, resolveBackupDir, tryLock, unlock, writeLast } from '../src/backup-status.js';
import { removeOldReports } from '../src/errors.js';
import { backup } from './backup.js';
import { checkBackup } from './restore.js';

export const KEEP = 7;

// 오류 글에서 접속 주소와 그 조각을 가린다.
function clean(text, databaseUrl) {
  const hide = [databaseUrl];
  try {
    const u = new URL(databaseUrl);
    hide.push(u.password, decodeURIComponent(u.password), u.host, u.hostname, u.searchParams.get('host'), u.searchParams.get('password'));
  } catch { /* 주소로 읽을 수 없으면 통째로만 가린다 */ }
  let out = String(text).replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, '***');
  for (const s of hide.filter(Boolean).sort((a, b) => b.length - a.length)) out = out.replaceAll(s, '***');
  return out;
}

class DiffersError extends Error {}

function reasonOf(e) {
  const code = String(e?.code ?? '');
  const text = String(e?.message ?? '');
  if (e instanceof DiffersError) return REASONS.differs;
  if (['ENOSPC', 'EDQUOT', '53100'].includes(code) || /no space left|disk quota exceeded|남은 공간이 없/i.test(text)) return REASONS.space;
  if (code === 'ATTACHMENT_MISSING') return REASONS.missing;
  if (e?.syscall === 'connect' || /^(08|28|57P0|3D000|53300)/.test(code) || ['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'ENOTFOUND', 'EAI_AGAIN'].includes(code)
    || /connection to server|connection terminated|server closed the connection|client has encountered a connection error|not queryable/i.test(text)) return REASONS.db;
  return REASONS.other;
}

async function connect(databaseUrl) {
  if (!databaseUrl) throw new Error('DATABASE_URL 이 없습니다.');
  const client = new pg.Client({ connectionString: databaseUrl, connectionTimeoutMillis: 10000, keepAlive: true });
  client.on('error', () => {});   // 도는 중에 끊기면 다음 질의가 오류를 낸다. 여기서 프로그램이 죽으면 실패를 적지 못한다
  await client.connect();
  return client;
}

// 파일에만 있던 실패를 표에 옮긴다. 시작만 적고 끝을 못 적은 줄이 있으면 그 줄을 고친다. 이미 표에 있으면 아무것도 하지 않는다.
// 성공은 옮기지 않는다: 표에 적은 뒤에야 파일에 적으므로 표에만 없을 수 없다 (DB 를 새로 만든 때 말고는).
async function importLast(client, dir) {
  const last = readLast(dir);
  if (last?.status !== 'failed') return;
  const { rowCount } = await client.query(`UPDATE backup_runs SET status = 'failed', reason = $2 WHERE started_at = $1 AND status IN ('running', 'cut')`, [last.at, last.reason]);
  if (rowCount > 0) return;
  await client.query(
    `INSERT INTO backup_runs(started_at, status, reason) SELECT $1::timestamptz, 'failed', $2::text
      WHERE NOT EXISTS (SELECT 1 FROM backup_runs WHERE started_at = $1::timestamptz AND status = 'failed')`, [last.at, last.reason]);
}

// 만든 것을 다시 읽어 확인하고 크기를 준다. 복원할 때 먼저 하는 확인과 같다.
async function checkMade(made) {
  try {
    await checkBackup(made);
    return ['db.dump', 'files.tar.gz', 'manifest.json'].reduce((n, f) => n + fs.statSync(path.join(made, f)).size, 0);
  } catch (e) { throw new DiffersError(e.message); }
}

const isFolder = (p) => fs.lstatSync(p, { throwIfNoEntry: false })?.isDirectory() ?? false;

// 표에 성공으로 적힌 폴더 가운데 새것 keep 벌만 남긴다. 표에 없는 폴더는 보지도 않는다.
// 이미 없는 폴더(사람이 지웠거나 다른 백업 폴더의 것)는 세지 않는다. 세면 실제로 남는 것이 keep 보다 적어진다.
async function removeOld(client, dir, keep, say) {
  const { rows } = await client.query(`SELECT id, folder FROM backup_runs WHERE status = 'ok' AND removed_at IS NULL ORDER BY id DESC`);
  let allGone = true;
  for (const r of rows.filter((x) => isFolder(path.join(dir, x.folder))).slice(keep)) {
    try {
      fs.rmSync(path.join(dir, r.folder), { recursive: true });
      await client.query('UPDATE backup_runs SET removed_at = now() WHERE id = $1', [r.id]);
    } catch (e) {
      allGone = false;
      say(`${NOT_REMOVED}: ${r.folder} (${e.message})`);
    }
  }
  return allGone;
}

// 30일이 지난 오류 기록을 지운다 (64편). 백업이 됐는지와 상관없고, 못 지워도 백업의 결과를 바꾸지 않는다.
async function removeErrors(client, say) {
  try {
    await client.query(`SET lock_timeout = '5s'`);
    await removeOldReports(client);
  } catch (e) {
    if (e.code !== '42P01') say(`지난 오류 기록을 지우지 못했습니다: ${e.message}`);   // 표가 없으면 64편 앞의 DB 다
  }
}

// → { status: 'ok'|'failed'|'skipped', reason, folder }. folder 는 이름만. 실패해도 던지지 않는다 (잘못 부른 것만 던진다).
export async function runDaily({ databaseUrl, filesDir, outDir, keep = KEEP, backupFn = backup }) {
  if (!Number.isInteger(keep) || keep < 1) throw new Error('남길 수(keep)는 1 이상의 정수여야 합니다.');
  const dir = resolveBackupDir(outDir);
  const startedAt = new Date();
  const say = (text) => console.error(clean(text, databaseUrl));
  const saveFile = (status, reason) => {
    try { writeLast(dir, { at: startedAt, status, reason }); } catch (e) { say(`last-run.json 을 쓰지 못했습니다: ${e.message}`); }
  };

  let client;
  try { client = await connect(databaseUrl); } catch (e) {
    say(`${REASONS.db} (${e.code || e.message})`);
    saveFile('failed', REASONS.db);
    return { status: 'failed', reason: REASONS.db, folder: null };
  }

  let id = null;
  let folder = null;
  let locked = false;
  try {
    locked = await tryLock(client);
    if (!locked) {   // 파일은 건드리지 않는다. 지금 도는 것이 쓴다
      await client.query(`INSERT INTO backup_runs(started_at, ended_at, status) VALUES ($1::timestamptz, greatest(now(), $1::timestamptz), 'skipped')`, [startedAt]);
      return { status: 'skipped', reason: null, folder: null };
    }
    await importLast(client, dir);   // '중간에 멈춤' 으로 고치기 전에. 파일에 까닭이 있으면 그것이 맞다
    await client.query(`UPDATE backup_runs SET status = 'cut' WHERE status = 'running'`);
    id = (await client.query(`INSERT INTO backup_runs(started_at, status) VALUES ($1, 'running') RETURNING id`, [startedAt])).rows[0].id;

    folder = path.basename(await backupFn({ databaseUrl, filesDir, outDir: dir }));
    const size = await checkMade(path.join(dir, folder));
    await client.query(
      `UPDATE backup_runs SET status = 'ok', ended_at = greatest(now(), started_at), folder = $2, size_bytes = $3 WHERE id = $1`, [id, folder, size]);
  } catch (e) {
    const reason = reasonOf(e);
    say(`백업하지 못했습니다 (${reason}): ${e.message}`);
    try {
      // 확인에서 걸린 폴더는 지우지 않고 이름을 적어 둔다. 실패한 날은 아무것도 지우지 않는다.
      await client.query(
        `UPDATE backup_runs SET status = 'failed', ended_at = greatest(now(), started_at), reason = $2, folder = $3 WHERE id = $1`, [id, reason, folder]);
      if (locked) await importLast(client, dir);
    } catch (e2) { say(`결과를 표에 적지 못했습니다: ${e2.message}`); }
    saveFile('failed', reason);
    if (locked) await removeErrors(client, say);
    await close(client, locked);
    return { status: 'failed', reason, folder };
  } finally {
    if (!locked) await close(client, false);
  }

  // 여기부터는 이미 성공이다. 뒷정리가 막혀도 실패로 바꾸지 않는다.
  let reason = null;
  try {
    if (!await removeOld(client, dir, keep, say)) reason = NOT_REMOVED;
  } catch (e) {
    reason = NOT_REMOVED;
    say(`${NOT_REMOVED}: ${e.message}`);
  }
  try {
    if (reason) await client.query('UPDATE backup_runs SET reason = $2 WHERE id = $1', [id, reason]);
    await importLast(client, dir);   // 도는 사이에 DB 에 연결하지 못한 다른 것이 파일에 적었을 수 있다
  } catch (e) { say(`결과를 표에 마저 적지 못했습니다: ${e.message}`); }
  saveFile('ok', reason);
  await removeErrors(client, say);
  await close(client, true);
  return { status: 'ok', reason, folder };
}

// 연결을 끊는 것만으로는 DB 가 조금 늦게 풀 수 있어, 자물쇠를 먼저 푼다.
async function close(client, locked) {
  if (locked) await unlock(client).catch(() => {});
  await client.end().catch(() => {});
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  loadEnv();
  process.env.LC_ALL = 'C';   // pg_dump 와 tar 의 오류 글을 영어로 받아야 까닭을 고를 수 있다
  const databaseUrl = process.env.DATABASE_URL;
  try {
    const r = await runDaily({ databaseUrl, filesDir: process.env.FILES_DIR, outDir: process.env.BACKUP_DIR });
    const name = { ok: '성공', failed: '실패', skipped: '건너뜀 (앞의 것이 아직 돌고 있습니다)' }[r.status];
    console.log([new Date().toISOString(), name, r.reason, r.folder].filter(Boolean).join(' · '));
    if (r.status === 'failed' || r.reason) process.exitCode = 1;
  } catch (e) {
    console.error(clean(`백업을 시작하지 못했습니다: ${e.message}`, databaseUrl));
    process.exitCode = 1;
  }
}
