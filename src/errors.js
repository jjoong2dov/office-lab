// 예상하지 못한 오류의 번호와 기록 (64편). error_reports 를 읽고 쓰는 일은 이 파일에만 둔다.
// 남기는 것: 번호, 때, 방식, 화면의 모양, 종류, 누구, 앱 버전, 요청 번호.
// 남기지 않는 것: 주소에 든 값과 ? 뒤, 적은 글, 파일 이름, 쿠키, 오류의 원문. 원문은 번호를 앞에 붙여 서버 출력에만 적는다.
import crypto from 'node:crypto';
import pg from 'pg';
import { record } from './audit.js';
import { withTransaction, writeWithin } from './db.js';
import { VERSION } from './version.js';

export const KEEP_DAYS = 30;
export const MEMO_MAX = 200;
export const LIST_MAX = 50;
export const UNKNOWN_ROUTE = '알 수 없음';
export const STATUSES = ['new', 'looking', 'done'];
const SAVE_MS = 2000;            // 연결을 얻고, 적고, 번호가 겹쳐 다시 만드는 것까지 모두 합친 시간

// ── 번호 ──
const LETTERS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';   // 0 O 1 I L 은 없다
const dashed = (s) => `E-${s.slice(0, 4)}-${s.slice(4)}`;

// 겹치는지는 적을 때 본다.
export const newCode = () => dashed(Array.from({ length: 8 }, () => LETTERS[crypto.randomInt(LETTERS.length)]).join(''));

// 사람이 적은 것 → 번호. 소문자, 빈칸, 줄표나 앞의 E- 가 없는 것도 받는다. 번호가 될 수 없으면 null.
export function readCode(text) {
  let s = typeof text === 'string' ? text.slice(0, 100).normalize('NFKC').toUpperCase().replace(/[^\p{L}\p{N}]/gu, '') : '';
  if (s.length === 9 && s[0] === 'E') s = s.slice(1);   // 여덟 자면 E 로 시작해도 번호의 글자다
  return s.length === 8 && [...s].every((c) => LETTERS.includes(c)) ? dashed(s) : null;
}

// ── 화면의 모양 ──
// 앱의 경로에 코드로 적혀 있는 낱말들. 주소에서 온 글자를 남겨도 되는지는 여기에 있는지로 정한다.
const wordsOf = new WeakMap();
function routeWords(app) {
  if (!app?.router) return new Set();
  if (!wordsOf.has(app)) {
    const words = new Set();
    const walk = (stack) => {
      for (const layer of stack ?? []) {
        for (const p of [layer.route?.path].flat()) {
          if (typeof p === 'string') p.split('/').filter((w) => /^[a-z][a-z.-]*$/.test(w)).forEach((w) => words.add(w));
        }
        walk(layer.handle?.stack);
      }
    };
    walk(app.router.stack);
    wordsOf.set(app, words);
  }
  return wordsOf.get(app);
}

// express 가 고른 경로가 있으면 그것. 없으면(경로를 고르기 전에 났으면) 숫자 자리를 :id 로 바꾸고, 모르는 글자가 하나라도 있으면 '알 수 없음'.
export function routeShape(req) {
  const path = req.route?.path;
  if (typeof path === 'string' && path.startsWith('/')) return path;
  const parts = String(req.originalUrl ?? req.url ?? '').split(/[?#]/)[0].split('/').filter(Boolean)
    .map((p) => (/^\d+$/.test(p) ? ':id' : p));
  const words = routeWords(req.app);
  return parts.every((p) => p === ':id' || words.has(p)) ? `/${parts.join('/')}` : UNKNOWN_ROUTE;
}

// ── 종류 ──
// 이 앱이 네트워크로 연결하는 곳은 DB 뿐이라, 연결 오류는 DB 로 본다.
const NETWORK = ['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'ENOTFOUND', 'EAI_AGAIN', 'EPIPE', 'EHOSTUNREACH', 'ENETUNREACH'];
const PG_TEXT = /^(connection terminated|timeout exceeded when trying to connect|client has encountered a connection error|client was closed|cannot use a pool after)/i;
export function kindOf(err) {
  if (err instanceof pg.DatabaseError || NETWORK.includes(err?.code) || PG_TEXT.test(err?.message ?? '')) return 'db';
  if (typeof err?.syscall === 'string' && /^E[A-Z0-9]+$/.test(err.code ?? '')) return 'file';
  return 'app';
}

// ── 적기 ──
// 앱의 묶음마다 오류만 적는 작은 묶음을 따로 둔다. 앱의 연결이 모두 막힌 것이 오류의 까닭일 때도 적을 수 있고,
// 시간이 지난 기다림은 묶음이 줄에서 뺀다(connectionTimeoutMillis). 그래서 포기한 것이 뒤에 쌓이지 않는다.
const reportPools = new WeakMap();
function reportPoolOf(pool) {
  let own = reportPools.get(pool);
  if (!own) {
    own = new pg.Pool({ ...pool.options, password: pool.options.password, max: 2, connectionTimeoutMillis: SAVE_MS });
    own.on('error', (e) => console.error(`오류를 적는 연결이 끊겼습니다: ${e.message}`));
    reportPools.set(pool, own);
    const end = pool.end.bind(pool);
    pool.end = async (...args) => { await own.end(); return end(...args); };   // 앱의 묶음을 닫으면 같이 닫는다
  }
  return own;
}

// 한 건을 넣고 번호를 준다. 겹치면 다시 만든다. onTry 는 넣어 보기 전에 그 번호로 부른다.
export async function insertReport(db, r, onTry = () => {}) {
  for (;;) {
    const code = newCode();
    onTry(code);
    const { rowCount } = await db.query(
      `INSERT INTO error_reports(code, happened_at, method, route, kind, user_id, version, request_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT (code) DO NOTHING`,
      [code, r.at, r.method, r.route, r.kind, r.userId ?? null, VERSION, r.requestId]);
    if (rowCount === 1) return code;
  }
}

// → { code, saved, at }. 던지지 않는다. DB 에 적지 못해도 번호를 주고, 서버 출력에는 늘 남긴다.
export async function reportError(pool, req, err) {
  const at = new Date();
  let code = newCode();
  let why = null;
  try {
    if (err && typeof err === 'object') delete err.body;   // 본문을 읽다 난 오류에는 보낸 내용이 통째로 붙어 온다 (59편)
    const report = { at, method: req.method, route: routeShape(req), kind: kindOf(err), userId: req.user?.id, requestId: req.requestId };
    await writeWithin(reportPoolOf(pool), SAVE_MS, (db) => insertReport(db, report, (c) => { code = c; }));
  } catch (e) { why = e?.message || e?.code || '모름'; }
  console.error(`${code}${why === null ? '' : ` (표에 적지 못함: ${why})`}`, err);
  return { code, saved: why === null, at };
}

// ── 보기 ──
// 아직 지우지 않았어도 지난 것은 어디에도 나오지 않는다.
const FRESH = `e.happened_at > now() - interval '${KEEP_DAYS} days'`;
const SELECT = `SELECT e.id, e.code, e.happened_at, e.method, e.route, e.kind, e.version, e.request_id, e.status, e.memo, e.rev, u.display_name
  FROM error_reports e LEFT JOIN users u ON u.id = e.user_id WHERE ${FRESH}`;

export const removeOldReports = (db) => db.query(`DELETE FROM error_reports WHERE happened_at <= now() - interval '${KEEP_DAYS} days'`);
export const listReports = async (db) => (await db.query(`${SELECT} ORDER BY e.happened_at DESC, e.id DESC LIMIT ${LIST_MAX}`)).rows;
export const findReport = async (db, code) => (await db.query(`${SELECT} AND e.code = $1`, [code])).rows[0] ?? null;
export const countNew = async (db) => (await db.query(`SELECT count(*)::int AS n FROM error_reports e WHERE e.status = 'new' AND ${FRESH}`)).rows[0].n;

// ── 표시 바꾸기 ──
export class ReportError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

export async function changeReport(pool, req, code, { status, memo, rev }) {
  await withTransaction(pool, async (client) => {
    const { rows: [row] } = await client.query(`SELECT e.id, e.rev FROM error_reports e WHERE e.code = $1 AND ${FRESH} FOR UPDATE`, [code]);
    if (!row) throw new ReportError(404, '없는 오류 번호입니다.');
    if (String(row.rev) !== rev) throw new ReportError(409, '보고 있는 사이에 다른 사람이 바꿨습니다. 아래의 지금 것을 보고 다시 저장해 주세요.');
    if (!STATUSES.includes(status)) throw new ReportError(400, '표시를 골라 주세요.');
    const text = typeof memo === 'string' ? memo.trim() : '';
    if ([...text].length > MEMO_MAX || /[\p{Cc}\u2028\u2029]/u.test(text)) throw new ReportError(400, `메모는 ${MEMO_MAX}자까지 한 줄로 적어 주세요.`);
    await client.query('UPDATE error_reports SET status = $2, memo = $3, rev = rev + 1 WHERE id = $1', [row.id, status, text || null]);
    await record(client, req, { action: 'error.status', resourceType: 'error', resourceId: row.id, detail: { status } });
  });
}
