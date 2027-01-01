// 업무 자료와 첨부를 한 묶음(.tar.gz)으로 꺼내고, 묶음만 가지고 확인한다 (65편).
// 사람이 엑셀로 열어 보는 것이다. 이 묶음으로 이 프로그램을 되살릴 수 없다 (그것은 scripts/backup.js 다).
// 누가 언제 만드는지는 여기서 모른다. 그것은 exports.js 가 한다.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import zlib from 'node:zlib';
import pg from 'pg';
import { parseCsv } from './csv-read.js';
import { BOM, looksLikeFormula, quoteCell, toCsv } from './csv-write.js';
import { TABLE_NOTES } from './export-tables.js';
import { TarError, packTar, readTar } from './tar.js';

// ── 무엇을 빼나 ──────────────────────────────
// 빼는 표와 칸은 여기에만 적는다. 까닭은 건수.csv 에 그대로 나간다. 여기에 없는 표는 저절로 들어간다.
export const LEFT_OUT = {
  tables: {
    sessions: '지금 로그인한 것의 열쇠라 업무 자료가 아니다',
    password_resets: '비밀번호를 다시 정하는 번호의 해시가 있다',
    login_pauses: '틀린 로그인의 수이고 곧 지워진다',
    app_secrets: '앱만 알아야 하는 비밀 값이다',
    certificate_tries: '증명서 확인 화면에서 틀린 사람의 인터넷 주소이고 하루가 지나면 지워진다',
    error_reports: '그때 그 서버의 오류 기록이라 업무 자료가 아니다',
    people_import_rows: '올려 둔 명단의 미리 보기라 아직 직원 자료가 아니고 곧 지워진다',
  },
  columns: {
    'users.password_hash': '비밀번호의 해시다',
    'certificates.code': '증명서를 확인하는 글자다. 번호와 함께 새면 누구나 낸 기록을 볼 수 있다',
  },
};

// 이름은 비밀 같지만 살펴보고 넣기로 한 칸과 까닭.
const LOOKED_AND_KEPT = {
  'bank_imports.file_hash': '올린 통장 파일이 앞의 것과 같은지 보는 지문이다. 비밀번호나 열쇠가 아니다',
};
const SENSITIVE = /hash|secret|token|password/i;

// 파일을 가진 표. 표에 storage_key 칸이 있는데 여기에 없으면 꺼내지 않는다 (첨부가 말없이 빠지지 않게).
const FILE_TABLES = {
  attachments: `SELECT '글' AS kind, a.post_id::text AS owner, p.title, NULL AS version, a.storage_key::text AS key, a.original_name, a.size_bytes, NULL AS sha256
                  FROM attachments a JOIN posts p ON p.id = a.post_id ORDER BY a.id`,
  approval_attachments: `SELECT '결재' AS kind, a.doc_id::text AS owner, d.title, NULL AS version, a.storage_key::text AS key, a.original_name, a.size_bytes, NULL AS sha256
                  FROM approval_attachments a JOIN approval_docs d ON d.id = a.doc_id ORDER BY a.id`,
  library_files: `SELECT '자료실' AS kind, f.doc_id::text AS owner, d.title, f.version, f.storage_key::text AS key, f.original_name, f.size_bytes, f.sha256
                  FROM library_files f JOIN library_docs d ON d.id = f.doc_id ORDER BY f.id`,
};
const NOT_FILES = ['exports'];   // storage_key 는 있지만 첨부가 아니라 묶음 자신이다

// 까닭을 화면에 그대로 보여 줘도 되는 오류. 사용자가 적은 글자나 접속 정보는 넣지 않는다.
export class ExportError extends Error {}

const LIST = '첨부/목록.csv';
const COUNTS = '건수.csv';
const SUMS = '확인.txt';
const GUIDE = '설명서.md';
const LIST_HEAD = ['저장 이름', '원래 파일 이름', '어디의 것', '번호', '제목', '버전', '크기', 'sha256'];
const COUNTS_HEAD = ['종류', '이름', '몇 줄', "앞에 ' 를 붙인 칸", '까닭'];
const KIND = { table: '표', file: '첨부', noTable: '뺀 표', noColumn: '뺀 칸' };

const quote = (name) => `"${name.replace(/"/g, '""')}"`;
const FETCH = 200;   // 한 번에 읽는 줄. 사이사이에 다른 사람의 요청이 돈다

// ── 표 읽기 ──────────────────────────────────
// 표와 칸, 순서를 정할 기본 키. 빼는 것과 모르는 비밀 칸을 여기서 가린다.
async function readTables(client) {
  const { rows } = await client.query(
    `SELECT c.relname AS name,
            json_agg(json_build_object('name', a.attname, 'type', CASE WHEN t.typbasetype <> 0 THEN t.typbasetype ELSE t.oid END::regtype::text) ORDER BY a.attnum) AS columns,
            (SELECT array_agg(k.attname::text ORDER BY x.n) FROM pg_index i CROSS JOIN LATERAL unnest(i.indkey::int2[]) WITH ORDINALITY x(attnum, n)
               JOIN pg_attribute k ON k.attrelid = i.indrelid AND k.attnum = x.attnum WHERE i.indrelid = c.oid AND i.indisprimary) AS key
       FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped JOIN pg_type t ON t.oid = a.atttypid
      WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p')
      GROUP BY c.oid, c.relname ORDER BY c.relname COLLATE "C"`);
  const has = new Set(rows.flatMap((t) => [t.name, ...t.columns.map((c) => `${t.name}.${c.name}`)]));
  const gone = [...Object.keys(LEFT_OUT.tables), ...Object.keys(LEFT_OUT.columns)].filter((n) => !has.has(n));
  // 이름이 바뀌어 빼는 규칙에서 벗어났을 수 있다
  if (gone.length > 0) throw new ExportError(`빼기로 한 것이 DB 에 없습니다: ${gone.join(', ')}. 이름이 바뀌었는지 보고 src/export-bundle.js 의 LEFT_OUT 을 고쳐 주세요.`);

  const tables = rows.filter((t) => !(t.name in LEFT_OUT.tables));
  const unknown = tables.flatMap((t) => t.columns.map((c) => `${t.name}.${c.name}`))
    .filter((n) => SENSITIVE.test(n.slice(n.indexOf('.') + 1)) && !(n in LEFT_OUT.columns) && !(n in LOOKED_AND_KEPT));
  if (unknown.length > 0) throw new ExportError(`비밀일 수 있는 칸을 넣을지 뺄지 정하지 않았습니다: ${unknown.join(', ')}. src/export-bundle.js 에 적어 주세요.`);
  const noFiles = tables.filter((t) => t.columns.some((c) => c.name === 'storage_key') && !(t.name in FILE_TABLES) && !NOT_FILES.includes(t.name));
  if (noFiles.length > 0) throw new ExportError(`첨부가 있는 것 같은데 어떻게 꺼낼지 정하지 않은 표입니다: ${noFiles.map((t) => t.name).join(', ')}. src/export-bundle.js 의 FILE_TABLES 에 적어 주세요.`);
  const odd = tables.filter((t) => /[/\\:*?"<>|\p{Cc}]/u.test(t.name));
  if (odd.length > 0) throw new ExportError('파일 이름으로 쓸 수 없는 표 이름이 있습니다.');
  return tables.map((t) => ({ ...t, columns: t.columns.filter((c) => !(`${t.name}.${c.name}` in LEFT_OUT.columns)) }));
}

// 외래 키: { 표: [{ columns, to, toColumns }] }. 뺀 표나 칸으로 이어지는 것은 넣지 않는다.
async function readLinks(client, tables) {
  const { rows } = await client.query(
    `SELECT f.relname AS name, t.relname AS to,
            (SELECT array_agg(a.attname::text ORDER BY x.n) FROM unnest(c.conkey) WITH ORDINALITY x(k, n) JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = x.k) AS columns,
            (SELECT array_agg(a.attname::text ORDER BY x.n) FROM unnest(c.confkey) WITH ORDINALITY x(k, n) JOIN pg_attribute a ON a.attrelid = c.confrelid AND a.attnum = x.k) AS to_columns
       FROM pg_constraint c JOIN pg_class f ON f.oid = c.conrelid JOIN pg_class t ON t.oid = c.confrelid
      WHERE c.contype = 'f' AND c.connamespace = 'public'::regnamespace ORDER BY f.relname, c.conkey, c.oid`);
  const inside = new Set(tables.flatMap((t) => t.columns.map((c) => `${t.name}.${c.name}`)));
  const ok = rows.filter((r) => r.columns.every((c) => inside.has(`${r.name}.${c}`)) && r.to_columns.every((c) => inside.has(`${r.to}.${c}`)));
  return Map.groupBy(ok, (r) => r.name);
}

const NUMBERS = ['smallint', 'integer', 'bigint', 'numeric', 'real', 'double precision'];
// DB 가 준 글자 그대로 적는다. 큰 숫자를 JS 의 숫자로 바꾸면 끝자리가 달라진다. 시각만 엑셀이 날짜로 읽는 모양으로 바꾼다.
const asText = ({ name, type }) => (type === 'timestamp with time zone'
  ? `CASE WHEN isfinite(${quote(name)}) THEN to_char(${quote(name)}, 'YYYY-MM-DD HH24:MI:SS') ELSE ${quote(name)}::text END`
  : `${quote(name)}::text`);

// 표 하나를 CSV 파일로. → { rows(DB 에서 센 것), marked(앞에 ' 를 붙인 칸) }
async function dumpTable(client, table, file) {
  const name = quote(table.name);
  const numeric = table.columns.map((c) => NUMBERS.includes(c.type));
  let marked = 0;
  const cell = (v, i) => {
    if (v === null) return '';
    if (numeric[i] || !looksLikeFormula(v)) return quoteCell(v);
    marked += 1;
    return quoteCell(`'${v}`);
  };
  await client.query(`DECLARE dump NO SCROLL CURSOR FOR SELECT ${table.columns.map(asText).join(', ')} FROM ${name} t
    ${table.key ? `ORDER BY ${table.key.map((k) => `t.${quote(k)}`).join(', ')}` : ''}`);   // t. 가 없으면 글자로 바꾼 칸의 순서(1, 10, 2)가 된다
  async function* lines() {
    yield `${BOM}${table.columns.map((c) => quoteCell(c.name)).join(',')}\r\n`;
    for (;;) {
      const { rows } = await client.query({ text: `FETCH ${FETCH} FROM dump`, rowMode: 'array' });
      if (rows.length === 0) return;
      yield rows.map((r) => `${r.map(cell).join(',')}\r\n`).join('');
    }
  }
  await pipeline(Readable.from(lines()), fs.createWriteStream(file, { flags: 'wx', mode: 0o600 }));
  await client.query('CLOSE dump');
  const { rows: [{ n }] } = await client.query(`SELECT count(*) AS n FROM ${name}`);
  return { rows: Number(n), marked };
}

// ── 설명서 ──────────────────────────────────
function guide(tables, links, takenAt) {
  const link = (l) => `${l.columns.map((c) => `\`${c}\``).join(', ')} → \`${l.to}\` 의 ${l.to_columns.map((c) => `\`${c}\``).join(', ')}`;
  return `# 꺼낸 자료의 설명서

${takenAt} (한국 시간)의 자료다. 모든 표를 이 한 시점에서 읽었다.

**이 묶음은 백업이 아니다.** 사람이 엑셀로 열어 보는 것이다. 이 묶음으로 이 프로그램을 되살릴 수 없고, 다른 프로그램에 바로 들어간다는 뜻도 아니다.
모든 부서의 글, 월급, 연락처가 들어 있다. 아무나 볼 수 있는 곳에 두지 않는다.

## 들어 있는 것

- \`자료/<표 이름>.csv\`: 표마다 하나. 첫 줄은 칸 이름이다.
- \`첨부/<저장 이름>\`: 글·결재에 붙인 파일과 자료실의 모든 버전. 저장 이름에는 확장자가 없다. \`${LIST}\` 에서 원래 파일 이름과 어느 글·결재·문서의 것인지 찾는다.
- \`${COUNTS}\`: 표마다 몇 줄인지, 첨부가 몇 개인지, 빼놓은 표와 칸과 그 까닭.
- \`${SUMS}\`: 이 파일을 뺀 모든 파일의 자리와 sha256.

## 빠지거나 바뀌지 않았는지 보기

- 이 프로그램의 코드가 있는 컴퓨터에서: \`npm run export:verify -- <묶음 파일>\`
- 리눅스에서 푼 폴더에서: \`sha256sum -c ${SUMS}\` (목록에 없는 파일이 끼어든 것은 이것으로 알 수 없다)
- 누가 일부러 고치고 \`${SUMS}\` 까지 고친 것은 묶음만으로 알 수 없다. 묶음 전체의 sha256 을 \`자료 꺼내기\` 화면의 것과 견준다.

## 읽을 때 알아 둘 것

- 시각은 모두 **한국 시간**이고 초까지 적었다(초 아래는 버렸다). 다만 JSON 칸 안에 적힌 시각은 적힌 그대로다.
- **앞에 붙인 작은따옴표**: \`=\`, \`+\`, \`-\`, \`@\`, 탭, 줄바꿈으로 시작하는 글자는 엑셀이 계산식으로 읽을 수 있어 앞에 \`'\` 를 붙였다. 원래 글자에는 없는 것이다. DB 에서 숫자인 칸은 음수여도 그대로 두었다. 표마다 몇 칸에 붙였는지는 \`${COUNTS}\` 에 있다. **엑셀에서 다시 저장하면 이 표시가 사라질 수 있다.** 그러면 다음에 열 때 계산식으로 읽힐 수 있다.
- 빈칸은 값이 없는 것과 빈 글자를 가리지 않는다.
- 엑셀은 \`0012\` 의 앞자리 0 을 떼거나, \`1-2\` 를 날짜로 바꿔 보여 주거나, 열다섯 자리가 넘는 숫자의 끝을 0 으로 바꿀 수 있다. 원래 값은 CSV 파일에 있다. 엑셀의 데이터 가져오기에서 그 칸을 텍스트로 고르면 그대로 보인다.
- 엑셀 한 장에는 1,048,576줄까지만 보인다.

## 표와 이어지는 칸

이어지는 칸은 DB 의 외래 키에서 만들었다.

${tables.map((t) => [`### ${t.name}`, '', TABLE_NOTES[t.name] ?? '설명이 아직 없습니다.', '', ...(links.get(t.name) ?? []).map((l) => `- ${link(l)}`)].join('\n').trimEnd()).join('\n\n')}
`;
}

// ── 만들기 ──────────────────────────────────
// 지나가는 바이트의 sha256 을 done 에 준다.
async function* hashing(body, done) {
  const h = crypto.createHash('sha256');
  for await (const chunk of body) { h.update(chunk); yield chunk; }
  done(h.digest('hex'));
}

export async function sha256File(file) {
  let sha;
  for await (const _ of hashing(fs.createReadStream(file), (x) => { sha = x; })) { /* 읽기만 한다 */ }
  return sha;
}

const fileNote = (a) => `${a.kind} ${a.owner}${a.version === null ? '' : ` v${a.version}`} 의 ${a.key}`;

// 첨부가 디스크에 있고 크기가 같은가.
async function checkFiles(filesDir, files) {
  for (const a of files) {
    const st = await fs.promises.lstat(path.join(filesDir, a.key)).catch((e) => { if (e.code === 'ENOENT') return null; throw e; });
    if (!st?.isFile()) throw new ExportError(`첨부 파일이 디스크에 없습니다: ${fileNote(a)}`);
    if (st.size !== Number(a.size_bytes)) throw new ExportError(`첨부 파일의 크기가 DB 와 다릅니다: ${fileNote(a)}`);
  }
}

// 한 묶음을 만들어 outFile 에 둔다. → { tables, files, sha256, size }
// 만드는 동안의 것은 모두 outFile 옆의 폴더(<outFile>.partial-…)에 있고, 다시 읽어 맞을 때만 outFile 이 생긴다. 실패하면 아무것도 남지 않는다.
export async function buildBundle({ databaseUrl, filesDir, outFile }) {
  if (fs.existsSync(outFile)) throw new ExportError('같은 이름의 묶음이 이미 있습니다.');
  const work = await fs.promises.mkdtemp(`${outFile}.partial-`);   // mkdtemp 는 700 으로 만든다
  const client = new pg.Client({ connectionString: databaseUrl });
  client.on('error', () => {});   // 도는 중에 끊기면 다음 질의가 오류를 낸다. 여기서 프로그램이 죽지 않게 한다
  try {
    await client.connect();
    // 1. 모든 표를 한 시점에서 읽는다 (7편과 같다)
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    await client.query(`SET LOCAL TimeZone = 'Asia/Seoul'; SET LOCAL DateStyle = 'ISO, YMD'; SET LOCAL IntervalStyle = 'postgres'; SET LOCAL extra_float_digits = 1`);
    const { rows: [{ at }] } = await client.query(`SELECT to_char(now(), 'YYYY-MM-DD HH24:MI:SS') AS at`);
    const tables = await readTables(client);
    const links = await readLinks(client, tables);
    const files = [];
    for (const name of Object.keys(FILE_TABLES)) files.push(...(await client.query(FILE_TABLES[name])).rows);
    await checkFiles(filesDir, files);   // 없는 것이 있으면 표를 다 읽기 전에 그만둔다
    const counts = [];
    for (const [i, t] of tables.entries()) {
      const { rows, marked } = await dumpTable(client, t, path.join(work, `${i}.csv`));
      counts.push([KIND.table, t.name, rows, marked, '']);
    }
    await client.query('COMMIT');

    // 2. 묶는다. sha256 은 묶음에 들어가는 바이트로 셈한다
    const sums = [];
    const entry = (name, size, body) => ({ name, size, body: hashing(body, (sha) => sums.push([sha, name])) });
    const fromText = (name, s) => { const b = Buffer.from(s); return entry(name, b.length, Readable.from([b])); };
    async function* entries() {
      yield fromText(GUIDE, guide(tables, links, at));
      for (const [i, t] of tables.entries()) {
        const file = path.join(work, `${i}.csv`);
        yield entry(`자료/${t.name}.csv`, (await fs.promises.stat(file)).size, fs.createReadStream(file));
        await fs.promises.rm(file);
      }
      const list = [];
      for (const a of files) {
        yield entry(`첨부/${a.key}`, Number(a.size_bytes), fs.createReadStream(path.join(filesDir, a.key)));
        const [sha] = sums.at(-1);
        if (a.sha256 !== null && a.sha256 !== sha) throw new ExportError(`첨부 파일의 내용이 DB 에 적힌 sha256 과 다릅니다: ${fileNote(a)}`);
        list.push([a.key, a.original_name, a.kind, Number(a.owner), a.title, a.version ?? '', Number(a.size_bytes), sha]);
      }
      const marked = list.flat().filter((v) => typeof v === 'string' && looksLikeFormula(v)).length;
      yield fromText(LIST, toCsv([LIST_HEAD, ...list]));
      yield fromText(COUNTS, toCsv([COUNTS_HEAD, ...counts, [KIND.file, '첨부', files.length, marked, ''],
        ...Object.entries(LEFT_OUT.tables).map(([n, why]) => [KIND.noTable, n, '', '', why]),
        ...Object.entries(LEFT_OUT.columns).map(([n, why]) => [KIND.noColumn, n, '', '', why])]));
      yield fromText(SUMS, sums.map(([sha, name]) => `${sha}  ${name}\n`).join(''));
    }
    const made = path.join(work, 'bundle.tar.gz');
    await pipeline(packTar(entries()), zlib.createGzip(), fs.createWriteStream(made, { flags: 'wx', mode: 0o600 }));

    // 3. 다시 읽어 확인한다. 건수.csv 의 수는 DB 에서 센 것이라, 이것으로 DB 와도 견준다
    const { ok, problems } = await verifyBundle(made);
    if (!ok) throw new ExportError(`만든 묶음을 다시 읽어 보니 맞지 않습니다: ${problems[0]}${problems.length > 1 ? ` 외 ${problems.length - 1}가지` : ''}`);
    const result = { tables: tables.length, files: files.length, sha256: await sha256File(made), size: (await fs.promises.stat(made)).size };
    await fs.promises.rename(made, outFile);
    return result;
  } finally {
    await client.end().catch(() => {});   // 실패했으면 읽기 트랜잭션도 이때 끝난다
    await fs.promises.rm(work, { recursive: true, force: true });
  }
}

// ── 확인하기 ──────────────────────────────────
// CSV 의 줄을 센다. 따옴표 안의 줄바꿈은 세지 않는다. 첫 줄(칸 이름)도 뺀다.
function rowCounter() {
  let rows = 0;
  let quoted = false;
  let open = false;   // 줄바꿈으로 끝나지 않은 줄이 있는가
  return {
    add(chunk) {
      for (const b of chunk) {
        if (b === 0x22) quoted = !quoted;
        if (b === 0x0a && !quoted) { rows += 1; open = false; } else open = true;
      }
    },
    count: () => (quoted ? null : rows + (open ? 1 : 0) - 1),
  };
}

const KEPT_MAX = 256 * 1024 * 1024;   // 통째로 읽는 세 파일(확인, 건수, 첨부 목록)의 한계

// 묶음만 가지고 확인.txt 와 건수.csv, 첨부 목록을 맞춰 본다. DB 도 쓰지 않고 디스크에 풀지도 않는다. → { ok, problems }
export async function verifyBundle(file) {
  const problems = [];
  const found = new Map();   // 자리 → { sha, size, rows }
  const kept = new Map();
  const raw = fs.createReadStream(file);
  const unzipped = zlib.createGunzip();
  raw.on('error', (e) => unzipped.destroy(e));
  try {
    for await (const e of readTar(raw.pipe(unzipped))) {
      const name = e.name.normalize('NFC').replace(/^(\.\/)+/, '').replace(/\/$/, '');   // 맥은 한글을 풀어 적는다
      if (e.type === 'dir') continue;
      if (e.type !== 'file') { problems.push(`파일이 아닌 것이 들어 있습니다: ${name}`); continue; }
      if (found.has(name)) problems.push(`같은 자리의 파일이 두 번 들어 있습니다: ${name}`);
      const got = { size: e.size };
      const rows = /^자료\/.+\.csv$/.test(name) ? rowCounter() : null;
      const keep = [SUMS, COUNTS, LIST].includes(name) ? [] : null;
      if (keep && e.size > KEPT_MAX) throw new TarError(`${name} 이 너무 큽니다.`);
      for await (const chunk of hashing(e.body, (sha) => { got.sha = sha; })) { rows?.add(chunk); keep?.push(chunk); }
      if (rows) got.rows = rows.count();
      if (keep) kept.set(name, Buffer.concat(keep).toString('utf8'));
      found.set(name, got);
    }
  } catch (e) {
    problems.push(`묶음을 끝까지 읽지 못했습니다: ${e.message}`);
    return { ok: false, problems };
  } finally {
    raw.destroy();
    unzipped.destroy();
  }
  checkSums(found, kept.get(SUMS), problems);
  checkCounts(found, kept.get(COUNTS), problems);
  checkList(found, kept.get(LIST), problems);
  return { ok: problems.length === 0, problems };
}

function checkSums(found, text, problems) {
  if (text === undefined) { problems.push(`${SUMS} 가 없습니다.`); return; }
  const listed = new Set();
  for (const line of text.split(/\r?\n/).filter((l) => l !== '')) {
    const [, sha, name] = line.match(/^([0-9a-f]{64}) {2}(.+)$/) ?? [];
    if (!name) { problems.push(`${SUMS} 에 읽을 수 없는 줄이 있습니다.`); continue; }
    if (listed.has(name)) problems.push(`${SUMS} 에 같은 자리가 두 번 있습니다: ${name}`);
    listed.add(name);
    if (!found.has(name)) problems.push(`파일이 빠졌습니다: ${name}`);
    else if (found.get(name).sha !== sha) problems.push(`내용이 다릅니다: ${name}`);
  }
  for (const name of found.keys()) if (name !== SUMS && !listed.has(name)) problems.push(`${SUMS} 에 없는 파일이 있습니다: ${name}`);
}

function readTable(name, text, head, problems) {
  if (text === undefined) { problems.push(`${name} 가 없습니다.`); return []; }
  try {
    const [first, ...rows] = parseCsv(text);
    if (first?.join() === head.join()) return rows;
  } catch { /* 아래에서 알린다 */ }
  problems.push(`${name} 를 읽을 수 없습니다.`);
  return [];
}

const attached = (found) => [...found.keys()].filter((n) => n.startsWith('첨부/') && n !== LIST);

function checkCounts(found, text, problems) {
  const rows = readTable(COUNTS, text, COUNTS_HEAD, problems);
  if (rows.length === 0) return;
  const counted = new Set();
  for (const [kind, name, n] of rows) {
    if (kind === KIND.table) {
      const file = `자료/${name}.csv`;
      counted.add(file);
      const got = found.get(file);
      if (!got) problems.push(`${COUNTS} 에 있는 표가 없습니다: ${file}`);
      else if (got.rows === null) problems.push(`따옴표가 닫히지 않았습니다: ${file}`);
      else if (String(got.rows) !== n) problems.push(`줄 수가 다릅니다: ${file} (${COUNTS} ${n}, 파일 ${got.rows})`);
    } else if (kind === KIND.file && String(attached(found).length) !== n) {
      problems.push(`첨부의 수가 다릅니다 (${COUNTS} ${n}, 파일 ${attached(found).length})`);
    }
  }
  if (!rows.some(([kind]) => kind === KIND.file)) problems.push(`${COUNTS} 에 첨부의 수가 없습니다.`);
  for (const name of found.keys()) if (name.startsWith('자료/') && !counted.has(name)) problems.push(`${COUNTS} 에 없는 표가 있습니다: ${name}`);
}

function checkList(found, text, problems) {
  const listed = new Set();
  for (const cells of readTable(LIST, text, LIST_HEAD, problems)) {
    const name = `첨부/${cells[0]}`;
    listed.add(name);
    const got = found.get(name);
    if (!got) problems.push(`${LIST} 에 있는 파일이 없습니다: ${name}`);
    else if (got.sha !== cells[7] || String(got.size) !== cells[6]) problems.push(`${LIST} 에 적힌 크기나 sha256 과 다릅니다: ${name}`);
  }
  if (text !== undefined) for (const name of attached(found)) if (!listed.has(name)) problems.push(`${LIST} 에 없는 첨부가 있습니다: ${name}`);
}
