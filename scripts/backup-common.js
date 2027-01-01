// 백업·복원·대조가 같이 쓰는 것: pg 도구 실행, 표 목록과 행 수·내용 지문, 파일 sha256.
import crypto from 'node:crypto';
import fs from 'node:fs';
import { spawn } from 'node:child_process';

// 백업 목록표(manifest)의 형식 번호. 형식을 바꾸면 올린다.
export const MANIFEST_VERSION = 1;

// 표 구조만 백업하고 내용은 넣지 않는 표: 로그인 세션, 명단 미리 보기의 줄(58편. 넣기 전의 이름과 아이디이고 곧 지울 것이다),
// 비밀번호를 다시 정하는 번호(59편. 오래된 백업을 되살렸을 때 옛 번호가 살아나지 않게),
// 틀린 로그인의 수와 그것에 쓰는 비밀 값(60편. 비밀 값은 앱이 새로 만든다),
// 증명서 확인 화면에서 틀린 것(86편. 인터넷 주소가 있고 하루가 지나면 지울 것이다),
// 매일 도는 백업의 결과와 복원 확인(62편. 자기 자신을 적는 표라 되살리면 옛 상태가 지금 것처럼 보인다),
// 멈춤과 올리기의 결과(63편. 멈춘 채로 백업하므로, 넣으면 되살린 것도 멈춘 채로 열린다),
// 오류 번호의 기록(64편. 그때 그 서버의 것이라 되살린 곳에서는 뜻이 없다),
// 꺼낸 묶음의 기록(65편. 묶음 파일은 백업하지 않으므로 되살린 곳에는 받을 것이 없다).
// backup.js 의 pg_dump 와 아래 SKIP_TABLES 가 모두 이 목록을 쓴다. 표가 늘면 여기에만 더한다.
export const NO_DATA_TABLES = ['sessions', 'people_import_rows', 'password_resets', 'login_pauses', 'app_secrets', 'certificate_tries', 'backup_runs', 'restore_checks', 'app_pause', 'releases', 'error_reports', 'exports'];

// 행 수·내용을 남기지 않는 표: migration 기록(따로 목록으로 남긴다)과 내용을 백업하지 않는 표.
export const SKIP_TABLES = ['schema_migrations', ...NO_DATA_TABLES];

// 첨부 파일의 디스크 이름은 서버가 만든 UUID 뿐이다. 이 모양이 아니면 백업·복원에서 다루지 않는다.
export const STORAGE_KEY = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// pg_dump·pg_restore 에 넘길 접속 정보. 비밀번호는 명령줄(다른 사람도 ps 로 볼 수 있다)에 싣지 않고 환경 변수로 넘긴다.
export function pgToolArgs(databaseUrl) {
  const u = new URL(databaseUrl);
  const env = { ...process.env };
  if (u.password) env.PGPASSWORD = decodeURIComponent(u.password);
  u.password = '';
  return { dbArg: `--dbname=${u.toString()}`, env };
}

// 외부 명령을 돌린다. 실패하면 stderr 를 붙여 오류를 던진다.
export function run(cmd, args, { env, cwd } = {}) {
  return new Promise((ok, fail) => {
    let child;
    try {
      child = spawn(cmd, args, { env: env || process.env, cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) { fail(e); return; }
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('error', (e) => fail(new Error(`${cmd} 를 실행하지 못했습니다: ${e.message}`)));
    child.on('close', (code) => {
      if (code === 0) ok(out);
      else fail(new Error(`${cmd} 실패 (종료 코드 ${code}): ${err.trim()}`));
    });
  });
}

export function sha256File(file) {
  return new Promise((ok, fail) => {
    const h = crypto.createHash('sha256');
    fs.createReadStream(file).on('error', fail).on('data', (d) => h.update(d)).on('end', () => ok(h.digest('hex')));
  });
}

// 내용 지문을 어느 서버·세션에서 계산해도 같게: 시간대·날짜 모양·실수 자릿수를 고정한다.
export async function fixSessionFormat(client) {
  await client.query(`SET TimeZone = 'UTC'; SET DateStyle = 'ISO, YMD'; SET IntervalStyle = 'postgres'; SET extra_float_digits = 1`);
}

// public 의 표마다 행 수와 내용 지문(md5). SKIP_TABLES 는 뺀다.
// 지문은 행을 글자로 바꿔 정렬(C 정렬)한 뒤 이어 붙인 것의 md5 다. 행 수가 같아도 내용이 바뀌면 다르게 나온다.
export async function tableStats(client) {
  const { rows } = await client.query(
    `SELECT c.relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind IN ('r','p') ORDER BY c.relname COLLATE "C"`);
  const out = {};
  for (const { name } of rows) {
    if (SKIP_TABLES.includes(name)) continue;
    const q = `"${name.replace(/"/g, '""')}"`;
    const r = (await client.query(
      `SELECT count(*) AS n, coalesce(md5(string_agg(t::text, E'\\n' ORDER BY t::text COLLATE "C")), '') AS digest FROM ${q} t`)).rows[0];
    out[name] = { rows: Number(r.n), md5: r.digest };
  }
  return out;
}

export async function migrationNames(client) {
  const { rows } = await client.query(
    `SELECT name FROM schema_migrations ORDER BY name COLLATE "C"`);
  return rows.map((r) => r.name);
}

// 파일을 가진 줄 전부: 글의 첨부(attachments), 결재 첨부(approval_attachments), 자료실의 모든 버전(library_files). 백업과 대조가 같은 목록을 쓴다.
// 파일을 두는 표가 늘면 여기에 더한다. id 는 문제를 알릴 때 쓰는 이름이다 (결재 첨부는 "결재 3", 자료실은 "자료실 3 v2" 처럼).
// sha256 은 DB 에 적어 둔 내용 지문이다. 자료실에만 있고 나머지는 NULL 이다.
// 앞 편의 백업에는 뒤의 두 표가 없을 수 있다. 있어야 하는데 없는 것은 대조의 표 비교가 잡는다.
const FILE_TABLES = [
  ['attachments', 'SELECT id::text AS id, storage_key::text AS key, size_bytes, NULL AS sha256 FROM attachments ORDER BY attachments.id'],
  ['approval_attachments', `SELECT '결재 ' || a.id AS id, a.storage_key::text AS key, a.size_bytes, NULL AS sha256 FROM approval_attachments a ORDER BY a.id`],
  ['library_files', `SELECT '자료실 ' || f.doc_id || ' v' || f.version AS id, f.storage_key::text AS key, f.size_bytes, f.sha256 FROM library_files f ORDER BY f.id`],
];
export async function attachmentRows(client) {
  const out = [];
  for (const [table, sql] of FILE_TABLES) {
    const { rows: [{ has }] } = await client.query('SELECT to_regclass($1) IS NOT NULL AS has', [`public.${table}`]);
    if (has || table === 'attachments') out.push(...(await client.query(sql)).rows);
  }
  return out;
}
