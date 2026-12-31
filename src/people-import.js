// 직원 명단 옮기기 (58편): 명단 파일 읽기와 확인, people_imports 와 people_import_rows 를 읽고 쓰는 일은 이 파일에만 둔다.
// 위쪽의 parseRoster 와 checkRoster 는 DB 도 시계도 쓰지 않는다. 미리 보기와 넣기가 같은 checkRoster 로 본다.
// 계정과 소속 이력을 만드는 것은 org.js 의 createNewUser 다.
// 잠그는 순서는 올린 명단 → 넣기 전체(advisory lock) → 부서(번호순)다.
import { isDay } from './approval-delegation.js';
import { record } from './audit.js';
import { NO_PASSWORD } from './auth.js';
import { CsvError, parseCsv } from './csv-read.js';
import { withTransaction } from './db.js';
import { NAME_MAX, TITLE_MAX, USERNAME_PATTERN } from './onboarding.js';
import { createNewUser } from './org.js';
import { todayInSeoul } from './stock.js';

export const ROSTER_MAX_BYTES = 1024 * 1024;
export const ROSTER_MAX_LINES = 500;   // 첫 줄(칸 이름)과 빈 줄은 세지 않는다
export const KEEP_MINUTES = 30;

// 칸. key 는 people_import_rows 의 칸 이름이다.
const COLUMNS = [
  { key: 'username', label: '아이디' },
  { key: 'display_name', label: '이름' },
  { key: 'title', label: '직함' },
  { key: 'department_name', label: '부서' },
  { key: 'starts_on_text', label: '첫날' },
];
export const ROSTER_COLUMNS = COLUMNS.map((c) => c.label);

// 파일 전체를 받을 수 없다. message 는 화면에 보여 줄 말이다.
export class RosterError extends Error {}

// 업무 오류. status 는 응답 코드다.
export class ImportError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

// ── 파일 읽기 (순수 함수) ─────────────────────────────
// 엑셀의 'CSV UTF-8' 이면 UTF-8, 그냥 'CSV' 면 EUC-KR 이다. 한글 칸 이름이 있는 EUC-KR 파일은 UTF-8 로 읽히지 않으므로 차례로 해 본다.
function decode(buffer) {
  for (const encoding of ['utf-8', 'euc-kr']) {
    try {
      const text = new TextDecoder(encoding, { fatal: true }).decode(buffer);
      if (!text.includes('\0')) return text;   // NUL 이 있으면 글자 파일이 아니다 (엑셀 파일을 그대로 올린 것 등)
    } catch { /* 다음 것으로 */ }
  }
  throw new RosterError('읽을 수 없는 파일입니다. 엑셀에서 CSV UTF-8 이나 CSV 로 저장해 올려 주세요.');
}

const quote = (names) => names.map((n) => `'${[...n].slice(0, 30).join('')}'`).join(', ');

// 첫 줄에서 칸마다 몇 번째인지 찾는다.
function readHead(cells) {
  const names = cells.map((c) => c.trim());
  while (names.length > 0 && names.at(-1) === '') names.pop();   // 엑셀이 오른쪽에 붙인 빈 칸
  if (names.length === 0) throw new RosterError(`첫 줄에 칸 이름이 없습니다. 첫 줄은 ${ROSTER_COLUMNS.join(',')} 이어야 합니다.`);
  const missing = ROSTER_COLUMNS.filter((c) => !names.includes(c));
  const twice = ROSTER_COLUMNS.filter((c) => names.indexOf(c) !== names.lastIndexOf(c));
  const unknown = [...new Set(names.filter((n) => !ROSTER_COLUMNS.includes(n)))];
  const problems = [
    missing.length > 0 && `빠진 칸: ${quote(missing)}.`,
    twice.length > 0 && `두 번 있는 칸: ${quote(twice)}.`,
    unknown.length > 0 && `모르는 칸: ${quote(unknown.slice(0, 10))}. 비밀번호·역할·월급은 이 파일로 받지 않습니다.`,
  ].filter(Boolean);
  if (problems.length > 0) throw new RosterError(`${problems.join(' ')} 첫 줄은 ${ROSTER_COLUMNS.join(',')} 이어야 합니다 (순서는 바뀌어도 됩니다).`);
  return names;
}

// 올린 파일(Buffer)을 줄로. rows 는 [{ line, username, display_name, title, department_name, starts_on_text }] 이고 칸은 앞뒤 빈칸을 뗀 글자다.
// line 은 엑셀에서 보이는 줄 번호다 (첫 줄이 1). 칸 안에 줄바꿈이 있어도 엑셀에서는 한 줄이므로 파일의 줄이 아니라 표의 줄을 센다.
// 모든 칸이 빈 줄은 건너뛰고 skipped 로 센다. 파일 전체를 받을 수 없으면 RosterError.
export function parseRoster(buffer) {
  let table;
  try {
    table = parseCsv(decode(buffer));
  } catch (e) {
    if (e instanceof CsvError) throw new RosterError(`메모장으로 열었을 때의 ${e.line}번째 줄을 읽을 수 없습니다. ${e.message}`);
    throw e;
  }
  const names = readHead(table[0] ?? []);
  const at = COLUMNS.map((c) => [c.key, names.indexOf(c.label)]);
  const rows = [];
  let skipped = 0;
  for (const [i, raw] of table.entries()) {
    if (i === 0) continue;
    const cells = raw.map((c) => c.trim());
    if (cells.every((c) => c === '')) { skipped += 1; continue; }
    if (cells.slice(names.length).some((c) => c !== '')) {
      throw new RosterError(`${i + 1}번째 줄에 칸 이름보다 많은 칸이 있습니다. 쉼표가 들어간 칸은 큰따옴표로 감싸야 합니다.`);
    }
    rows.push({ line: i + 1, ...Object.fromEntries(at.map(([key, n]) => [key, cells[n] ?? ''])) });
  }
  if (rows.length === 0) throw new RosterError('명단이 한 줄도 없습니다.');
  if (rows.length > ROSTER_MAX_LINES) throw new RosterError(`한 번에 ${ROSTER_MAX_LINES}줄까지 올릴 수 있습니다. 이 파일은 ${rows.length}줄입니다. 나눠서 올려 주세요.`);
  return { rows, skipped };
}

// ── 줄 확인 (순수 함수) ───────────────────────────────
const USERNAME_RE = new RegExp(`^${USERNAME_PATTERN}$`);
const DAY_RES = [/^(\d{4})-(\d{1,2})-(\d{1,2})$/, /^(\d{4})\/(\d{1,2})\/(\d{1,2})$/, /^(\d{4})\. ?(\d{1,2})\. ?(\d{1,2})\.?$/];

// 첫날로 적은 글자를 YYYY-MM-DD 로. 모르는 모양이거나 없는 날짜면 null.
export function readDay(text) {
  const m = DAY_RES.map((re) => text.match(re)).find(Boolean);
  if (!m) return null;
  const day = `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  return isDay(day) ? day : null;
}

// 1년 뒤의 같은 날. 2월 29일이면 2월 28일이다 (DB 의 + interval '1 year' 와 같다).
function yearAfter(day) {
  const same = `${String(Number(day.slice(0, 4)) + 1).padStart(4, '0')}${day.slice(4)}`;
  return isDay(same) ? same : `${same.slice(0, 4)}-02-28`;
}

function textProblem(value, max, label) {
  if (value === '') return `${label} 비어 있습니다.`;
  if ([...value].length > max || /\p{Cc}/u.test(value)) return `${label} ${max}자까지 한 줄로 적습니다.`;
  return null;
}

const SHOWN_LINES = 5;
function lineList(lines) {
  const more = lines.length - SHOWN_LINES;
  return `${lines.slice(0, SHOWN_LINES).join(', ')}번째 줄${more > 0 ? ` 외 ${more}줄` : ''}`;
}

// 줄마다 { line, values, problems }. rows 는 parseRoster 의 것, departments 와 usernames 는 지금 있는 이름과 아이디, today 는 YYYY-MM-DD.
// values 는 저장할 값 { username, displayName, title, departmentName, startsOn } 이고, 첫날을 읽지 못하면 startsOn 은 null 이다.
// problems 가 비어 있어야 넣을 수 있는 줄이다. 까닭에는 적힌 값을 넣지 않는다.
export function checkRoster(rows, { departments, usernames, today }) {
  const known = new Set(departments);
  const taken = new Set(usernames);
  const last = yearAfter(today);
  const linesOf = Map.groupBy(rows, (r) => r.username);
  return rows.map((r) => {
    const problems = [];
    const add = (p) => { if (p) problems.push(p); };

    if (r.username === '') add('아이디가 비어 있습니다.');
    else {
      if (!USERNAME_RE.test(r.username)) add('아이디는 영문 소문자로 시작하고, 소문자와 숫자로 3자에서 20자까지입니다.');
      if (taken.has(r.username)) add('이미 있는 아이디입니다. 퇴사한 사람의 아이디도 다시 쓰지 않습니다.');
      const others = linesOf.get(r.username).filter((o) => o !== r).map((o) => o.line);
      if (others.length > 0) add(`${lineList(others)}과 아이디가 같습니다.`);
    }
    add(textProblem(r.display_name, NAME_MAX, '이름은'));
    add(textProblem(r.title, TITLE_MAX, '직함은'));
    if (r.department_name === '') add('부서가 비어 있습니다.');
    else if (!known.has(r.department_name)) add('없는 부서입니다. 지금 있는 부서의 이름과 똑같이 적어야 합니다.');

    const startsOn = readDay(r.starts_on_text);
    if (r.starts_on_text === '') add('첫날이 비어 있습니다.');
    else if (startsOn === null) add('첫날은 실제로 있는 날을 2027-01-04 모양으로 적습니다.');
    else if (startsOn > last) add(`첫날은 오늘부터 1년 뒤(${last})까지입니다.`);

    return {
      line: r.line,
      values: { username: r.username, displayName: r.display_name, title: r.title, departmentName: r.department_name, startsOn },
      problems,
    };
  });
}

// ── 읽기 ─────────────────────────────────────
const toId = (v) => (/^\d{1,15}$/.test(String(v)) ? String(v) : null);

// 지난 미리 보기를 닫는다. 줄 내용은 DB 트리거가 지운다. 지금 넣는 중이라 잠긴 것은 기다리지 않고 다음에 닫는다.
export async function clearExpired(pool) {
  await pool.query(
    `UPDATE people_imports SET status = 'expired', closed_at = now()
      WHERE id IN (SELECT id FROM people_imports WHERE status = 'preview' AND expires_at <= now() FOR UPDATE SKIP LOCKED)`);
}

// 앞서 넣은 기록. 최신순. 올린 사람이 누구든 인사 담당에게 모두 보인다.
export async function listDone(db) {
  return (await db.query(
    `SELECT i.id, i.total, i.closed_at, i.uploaded_by, u.display_name AS uploader
       FROM people_imports i JOIN users u ON u.id = i.uploaded_by
      WHERE i.status = 'done' ORDER BY i.closed_at DESC, i.id DESC LIMIT 50`)).rows;
}

// 이 사람이 올린 명단 한 건과 줄. 남의 것이거나 없으면 null. 줄은 틀린 것부터이고, 끝난 것은 줄이 없다.
export async function findImport(db, { id: rawId, userId }) {
  const id = toId(rawId);
  if (id === null) return null;
  const { rows: [found] } = await db.query(
    `SELECT id, status, total, bad, skipped, created_at, expires_at, closed_at FROM people_imports WHERE id = $1 AND uploaded_by = $2`, [id, userId]);
  if (!found) return null;
  const { rows } = await db.query(
    `SELECT line_no, username, display_name, title, department_name, starts_on_text, problems
       FROM people_import_rows WHERE import_id = $1 ORDER BY cardinality(problems) = 0, line_no`, [id]);
  return { ...found, rows };
}

// 지금의 DB 로 줄을 확인한다. departments 는 [{ id, name }]
async function checkNow(db, rows, departments) {
  const { rows: users } = await db.query('SELECT username FROM users WHERE username = ANY($1::text[])', [rows.map((r) => r.username)]);
  return checkRoster(rows, {
    departments: departments.map((d) => d.name), usernames: users.map((u) => u.username), today: await todayInSeoul(db),
  });
}

// ── 올리기 ────────────────────────────────────
// 파일 내용(Buffer)으로 미리 보기를 만들고 번호를 돌려준다. 직원은 만들지 않는다. 받을 수 없는 파일이면 RosterError.
export async function createImport(pool, { content, userId }) {
  const { rows, skipped } = parseRoster(content);
  return withTransaction(pool, async (client) => {
    const { rows: departments } = await client.query('SELECT id, name FROM departments');
    const checked = await checkNow(client, rows, departments);
    const { rows: [made] } = await client.query(
      `INSERT INTO people_imports(uploaded_by, expires_at, total, bad, skipped)
       VALUES ($1, now() + make_interval(mins => $2), $3, $4, $5) RETURNING id`,
      [userId, KEEP_MINUTES, rows.length, checked.filter((c) => c.problems.length > 0).length, skipped]);
    await client.query(
      `INSERT INTO people_import_rows(import_id, line_no, username, display_name, title, department_name, starts_on_text, problems)
       SELECT $1, r.line, r.username, r.display_name, r.title, r.department_name, r.starts_on_text, r.problems
         FROM jsonb_to_recordset($2::jsonb)
           AS r(line int, username text, display_name text, title text, department_name text, starts_on_text text, problems text[])`,
      [made.id, JSON.stringify(rows.map((r, i) => ({ ...r, problems: checked[i].problems })))]);
    return made.id;
  });
}

// ── 넣기와 그만두기 ───────────────────────────────
// 자기 미리 보기를 잠근다. 없거나 남의 것이면 null, 이미 넣었거나 그만둔 것은 그대로 돌려주고, 30분이 지났으면 409.
async function lockMine(client, { id: rawId, userId }) {
  const id = toId(rawId);
  if (id === null) return null;
  const { rows: [found] } = await client.query(
    'SELECT id, status, total, bad, expires_at FROM people_imports WHERE id = $1 AND uploaded_by = $2 FOR UPDATE', [id, userId]);
  if (!found) return null;
  if (found.status === 'done' || found.status === 'dropped') return found;
  // 잠금을 기다린 뒤의 때를 보도록 now() 가 아니라 clock_timestamp() 다.
  const { rows: [{ over }] } = await client.query('SELECT $1::timestamptz <= clock_timestamp() AS over', [found.expires_at]);
  if (found.status === 'expired' || over) throw new ImportError(409, `올린 지 ${KEEP_MINUTES}분이 지나 쓸 수 없습니다. 파일을 다시 올려 주세요.`);
  return found;
}

const CHANGED = '미리 본 뒤에 부서나 아이디가 달라졌습니다. 아무도 넣지 않았습니다. 파일을 고쳐 다시 올려 주세요.';

// 모두 넣거나 아무도 넣지 않는다. 없거나 남의 것이면 null. 이미 넣었으면 아무것도 하지 않고 돌아온다. 넣을 수 없으면 ImportError(409).
export async function applyImport(pool, { id, req }) {
  const result = await withTransaction(pool, async (client) => {
    const found = await lockMine(client, { id, userId: req.user.id });
    if (!found || found.status === 'done') return found;
    if (found.status === 'dropped') throw new ImportError(409, '그만둔 명단입니다. 파일을 다시 올려 주세요.');
    if (found.bad > 0) throw new ImportError(409, '틀린 줄이 있어 넣을 수 없습니다. 엑셀에서 고쳐 다시 올려 주세요.');

    // 명단은 한 번에 하나씩 넣는다. 아이디가 겹치는 두 명단을 함께 넣을 때 서로를 기다리며 멈추지 않게 한다.
    await client.query(`SELECT pg_advisory_xact_lock(hashtextextended('people-import', 0))`);
    const { rows } = await client.query(
      `SELECT line_no AS line, username, display_name, title, department_name, starts_on_text
         FROM people_import_rows WHERE import_id = $1 ORDER BY line_no`, [found.id]);
    // 백업에는 줄 내용이 없다. 복원한 DB 에 남은 미리 보기는 넣을 것이 없다.
    if (rows.length !== found.total) throw new ImportError(409, '명단의 내용이 남아 있지 않습니다. 파일을 다시 올려 주세요.');

    // 확인하고 저장을 끝낼 때까지 부서의 이름이 바뀌거나 지워지지 않게 잠근다.
    const { rows: departments } = await client.query(
      'SELECT id, name FROM departments WHERE name = ANY($1::text[]) ORDER BY id FOR SHARE', [rows.map((r) => r.department_name)]);
    const checked = await checkNow(client, rows, departments);
    const bad = checked.filter((c) => c.problems.length > 0);
    if (bad.length > 0) {
      // 어느 줄이 왜 틀렸는지 미리 보기에 남긴다. 그래서 오류를 던져 되돌리지 않고, 저장한 뒤에 409 로 알린다.
      await client.query(
        `UPDATE people_import_rows t SET problems = r.problems
           FROM jsonb_to_recordset($2::jsonb) AS r(line int, problems text[]) WHERE t.import_id = $1 AND t.line_no = r.line`,
        [found.id, JSON.stringify(bad.map(({ line, problems }) => ({ line, problems })))]);
      await client.query('UPDATE people_imports SET bad = $2 WHERE id = $1', [found.id, bad.length]);
      return { changed: true };
    }

    const departmentId = new Map(departments.map((d) => [d.name, d.id]));
    for (const { values } of checked) {
      const userId = await createNewUser(client, {
        username: values.username, passwordHash: NO_PASSWORD, displayName: values.displayName, title: values.title,
        departmentId: departmentId.get(values.departmentName), startsOn: values.startsOn,
      });
      // 확인한 바로 뒤에 입사 준비 화면이 같은 아이디를 만들었다. 앞에 넣은 사람까지 모두 되돌린다.
      if (userId === null) throw new ImportError(409, '넣는 사이에 같은 아이디가 생겼습니다. 아무도 넣지 않았습니다. 다시 눌러 어느 줄인지 확인해 주세요.');
    }
    await client.query(`UPDATE people_imports SET status = 'done', closed_at = now() WHERE id = $1`, [found.id]);
    await record(client, req, { action: 'people.import', resourceType: 'people_import', resourceId: found.id, detail: { total: found.total } });
    return found;
  });
  if (result?.changed) throw new ImportError(409, CHANGED);
  return result;
}

// 그만둔다. 없거나 남의 것이면 null. 이미 넣었거나 그만둔 것이면 아무것도 하지 않고 돌아온다.
export async function dropImport(pool, { id, req }) {
  return withTransaction(pool, async (client) => {
    const found = await lockMine(client, { id, userId: req.user.id });
    if (!found || found.status !== 'preview') return found;
    await client.query(`UPDATE people_imports SET status = 'dropped', closed_at = now() WHERE id = $1`, [found.id]);
    await record(client, req, { action: 'people.import_drop', resourceType: 'people_import', resourceId: found.id });
    return found;
  });
}
