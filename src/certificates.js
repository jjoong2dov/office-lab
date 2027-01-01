// 재직증명서 (86편): certificates, certificate_counters, certificate_tries 를 읽고 바꾸는 일은 이 파일에만 둔다 (연습 자료를 넣는 sample-certs.js 만 빼고).
// 인터넷으로 확인되는 기간인지는 lookupOpen 하나가 정한다. 화면의 글에 나오는 날수도 LOOKUP_DAYS 에서 온다.
// 내준 때의 이름, 부서, 직책, 입사일은 snapshot 에 굳는다. 증명서는 그것만 보고 그리고, 지금의 직원 정보는 보지 않는다.
// 누가 보고 누를 수 있는지는 policy.js 가 정한다. 기록(audit_events)에 이름, 증명서 번호, 확인 글자는 넣지 않는다. 업무 오류는 TaskError 다.
// 잠그는 순서는 늘 증명서 → 사용자(번호 순서) → 번호를 세는 줄이다. 날은 한국 날짜, 'YYYY-MM-DD' 글자다. 시각은 DB 시계다.
import crypto from 'node:crypto';
import { record } from './audit.js';
import { withTransaction } from './db.js';
import { employed } from './employed.js';
import { isKey } from './orders.js';
import { canIssueCertificate, canManageCertificates, canReadCertificate, canWithdrawCertificate } from './policy.js';
import { TaskError, readText } from './tasks.js';

export const LOOKUP_DAYS = 90;    // 낸 날부터 이만큼까지(그날도) 인터넷으로 확인된다. 증명서가 유효한 기간이 아니다
export const TRY_LIMIT = 10;      // 한 주소에서 이만큼 틀리면 막는다
export const TRY_MINUTES = 10;    // 지난 이만큼 안에 틀린 것만 센다
export const REASON_MAX = 200;
export const ITEMS = { department: '부서', title: '직책', hired: '입사일' };   // 고를 수 있는 항목. 증명서에도 이 순서로 나온다
export const NO_HIRED = '입사일이 없습니다. 경영지원팀에 물어보세요';

// fresh 면 화면을 새 submit_key 로 다시 그린다. hidden 이면 있지만 볼 수 없는 것이다.
const fail = (status, message, more = {}) => { throw Object.assign(new TaskError(status, message), more); };
const isId = (v) => /^\d{1,15}$/.test(String(v));

// ── 규칙 (DB 도 시계도 쓰지 않는다) ─────────────────────
export function lookupOpen(issuedOn, today) {
  return (Date.parse(today) - Date.parse(issuedOn)) / 86400000 <= LOOKUP_DAYS;
}

// '김하늘' → '김*늘', '이설' → '이*', '봄' → '*'
export function maskName(name) {
  const letters = [...name];
  if (letters.length < 2) return '*';
  if (letters.length === 2) return `${letters[0]}*`;
  return `${letters[0]}${'*'.repeat(letters.length - 2)}${letters.at(-1)}`;
}

// 헷갈리는 0 O 1 I L 을 뺀 31자
const LETTERS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const newCode = () => Array.from({ length: 8 }, () => LETTERS[crypto.randomInt(LETTERS.length)]).join('');

// 받은 사람이 넣은 것을 저장한 모양으로. 앞뒤 빈칸, 소문자, 빠진 붙임표는 받아 준다. 모양이 아니면 null.
function readCertNo(text) {
  const m = text.trim().toUpperCase().match(/^C-?(\d{4})-?(\d{4,10})$/);
  return m && `C-${m[1]}-${m[2]}`;
}
function readCode(text) {
  const code = text.trim().toUpperCase();
  return code.length === 8 && [...code].every((c) => LETTERS.includes(c)) ? code : null;
}

// 쉼표로 이은 항목을 정한 순서의 배열로. 빈 글자는 하나도 고르지 않은 것이다.
function readItems(text) {
  const names = text.trim() === '' ? [] : text.split(',').map((s) => s.trim());
  if (!names.every((n) => Object.hasOwn(ITEMS, n))) fail(400, '넣을 항목은 화면의 칸으로 골라 주세요.');
  return Object.keys(ITEMS).filter((n) => names.includes(n));
}

// 하는 일마다: 지금 상태에서 왜 안 되는지(whyNot. 되면 ''. 아니면 409), 누가(can. 아니면 only 로 403), 무엇을 바꾸는지(save).
const STATUS_WHY = {
  asked: '아직 내주지 않은 신청입니다.', issued: '이미 내준 증명서입니다.', revoked: '이미 취소한 증명서입니다.',
  withdrawn: '이미 거둔 신청입니다.', refused: '이미 돌려보낸 신청입니다.',
};
const mustBe = (status) => (c) => (c.status === status ? '' : STATUS_WHY[c.status]);
const readReason = (values) => readText(values.reason, { name: '까닭', max: REASON_MAX });
export const ACTIONS = {
  issue: {
    whyNot: (c) => mustBe('asked')(c)
      || (c.owner_employed ? '' : '신청한 사람이 지금 재직 중이 아니어서 내줄 수 없습니다.')
      || (c.items.includes('hired') && c.now_hired === null ? '고른 입사일이 지금 직원 정보에 없어 내줄 수 없습니다. 입사일을 넣거나 돌려보내 주세요.' : ''),
    can: canIssueCertificate, only: '내주는 것은 경영지원팀만 할 수 있습니다. 본인 것은 다른 경영지원팀 사람이 내줍니다.',
    async save(client, c, values, me) {
      const day = await seoulDayNow(client);
      await client.query(
        `UPDATE certificates SET status = 'issued', cert_no = $2, code = $3, snapshot = $4::jsonb, issued_on = $5::date, issued_by = $6, rev = rev + 1 WHERE id = $1`,
        [c.id, await nextCertNo(client, day), newCode(), JSON.stringify(await snapshotOf(client, c.user_id)), day, me.id]);
    },
  },
  refuse: {
    whyNot: mustBe('asked'),
    can: canIssueCertificate, only: '돌려보내는 것은 경영지원팀만 할 수 있습니다. 본인 것은 다른 경영지원팀 사람이 합니다.',
    save: (client, c, values) => client.query(`UPDATE certificates SET status = 'refused', reason = $2, rev = rev + 1 WHERE id = $1`, [c.id, readReason(values)]),
  },
  withdraw: {
    whyNot: mustBe('asked'),
    can: canWithdrawCertificate, only: '신청을 거두는 것은 본인만 할 수 있습니다.',
    save: (client, c) => client.query(`UPDATE certificates SET status = 'withdrawn', rev = rev + 1 WHERE id = $1`, [c.id]),
  },
  revoke: {
    whyNot: mustBe('issued'),
    can: canIssueCertificate, only: '취소는 경영지원팀만 할 수 있습니다. 본인 것은 다른 경영지원팀 사람이 합니다.',
    save: (client, c, values) => client.query(
      `UPDATE certificates SET status = 'revoked', revoked_at = clock_timestamp(), reason = $2, rev = rev + 1 WHERE id = $1`, [c.id, readReason(values)]),
  },
};
// 화면에 칸을 보일까. 저장할 때와 같은 조건이다.
export const canDo = (kind, user, c) => ACTIONS[kind].whyNot(c) === '' && ACTIONS[kind].can(user, c);

// ── 읽기 ─────────────────────────────────────
// 확인 글자(code)는 목록에 넣지 않는다. 하나를 읽을 때만 more 로 더한다.
const view = (more = '') => `
  SELECT c.id, c.user_id::int AS user_id, c.items, c.status, c.cert_no, c.snapshot, to_char(c.issued_on, 'YYYY-MM-DD') AS issued_on, c.revoked_at, c.reason, c.rev, c.created_at,
         to_char(statement_timestamp() AT TIME ZONE 'Asia/Seoul', 'YYYY-MM-DD') AS today,
         u.display_name AS owner_name, u.title AS owner_title, u.status = 'left' AS owner_left, (${employed('u')}) AS owner_employed,
         to_char(u.hired_on, 'YYYY-MM-DD') AS now_hired, i.display_name AS issuer_name, i.title AS issuer_title${more}
    FROM certificates c JOIN users u ON u.id = c.user_id LEFT JOIN users i ON i.id = c.issued_by`;

const findCertificate = async (db, id) => (await db.query(`${view(', c.code')} WHERE c.id = $1`, [id])).rows[0];

// all 이면 모두(경영지원팀에게만 부른다), 아니면 내 것
export async function listCertificates(db, user, { all = false } = {}) {
  return (await db.query(`${view()} WHERE $1 OR c.user_id = $2 ORDER BY (c.status = 'asked') DESC, c.id DESC`, [all, user.id])).rows;
}

// 홈에 나올 것: 경영지원팀이 내주거나 돌려보낼 신청. 본인 것은 다른 사람이 하므로 뺀다.
export async function listToIssue(db, user) {
  if (!canManageCertificates(user)) return [];
  return (await db.query(`${view()} WHERE c.status = 'asked' ORDER BY c.id`)).rows.filter((c) => canIssueCertificate(user, c));
}

// 하나. 없거나 볼 수 없으면 cert 가 null 이고, 있는데 볼 수 없으면 hidden 이 true 다.
export async function loadCertificate(db, user, id) {
  const cert = isId(id) ? await findCertificate(db, id) : undefined;
  const ok = Boolean(cert) && canReadCertificate(user, cert);
  return { cert: ok ? cert : null, hidden: Boolean(cert) && !ok };
}

// 신청 화면에 쓸 것: 아직 안 끝난 내 신청의 번호나 null, 입사일이 있는지
export async function askState(db, userId) {
  return (await db.query(
    `SELECT (SELECT id FROM certificates WHERE user_id = u.id AND status = 'asked') AS asked, u.hired_on IS NOT NULL AS has_hired FROM users u WHERE u.id = $1`, [userId])).rows[0];
}

// ── 쓰기 ─────────────────────────────────────
const seoulDayNow = async (client) => (await client.query(`SELECT to_char(clock_timestamp() AT TIME ZONE 'Asia/Seoul', 'YYYY-MM-DD') AS day`)).rows[0].day;

// 다음 번호. 낸 해마다 1부터이고, 되돌려지면 번호도 되돌려진다.
export async function nextCertNo(client, day) {
  const year = day.slice(0, 4);
  const { rows: [{ last_no: seq }] } = await client.query(
    `INSERT INTO certificate_counters(year, last_no) VALUES ($1, 1)
     ON CONFLICT (year) DO UPDATE SET last_no = certificate_counters.last_no + 1 RETURNING last_no`, [Number(year)]);
  return `C-${year}-${String(seq).padStart(4, '0')}`;
}

// 지금의 직원 정보. 부르기 전에 그 사람의 줄을 잠근다.
export async function snapshotOf(client, userId) {
  return (await client.query(
    `SELECT u.display_name AS name, d.name AS department, u.title, to_char(u.hired_on, 'YYYY-MM-DD') AS hired
       FROM users u JOIN departments d ON d.id = u.department_id WHERE u.id = $1`, [userId])).rows[0];
}

// 신청하고 번호를 돌려준다. 같은 사람이 같은 submit_key 를 또 보내면 다른 것은 보지 않고 처음 저장한 것의 번호다.
export async function askCertificate(pool, { values, req }) {
  const me = Number(req.user.id);
  const saved = async (db) => {
    if (!isKey(values.submit_key)) return null;
    const { rows: [found] } = await db.query('SELECT id, user_id::int AS user_id FROM certificates WHERE submit_key = $1', [values.submit_key]);
    if (!found) return null;
    return found.user_id === me ? found.id : fail(409, '이 화면의 확인 값은 이미 쓰였습니다. 내용을 확인하고 다시 눌러 주세요.', { fresh: true });
  };
  try {
    return await withTransaction(pool, async (client) => {
      // 내 줄을 혼자 잠근다. 같은 사람의 신청은 한 줄로 서고, 뒤에 온 것은 앞의 결과를 본다. 퇴사나 정보 고치기와도 섞이지 않는다.
      const { rows: [user] } = await client.query(
        `SELECT u.hired_on IS NOT NULL AS has_hired, (${employed('u')}) AS employed FROM users u WHERE u.id = $1 FOR NO KEY UPDATE OF u`, [me]);
      const before = await saved(client);
      if (before !== null) return before;
      const { rowCount } = await client.query(`SELECT 1 FROM certificates WHERE user_id = $1 AND status = 'asked'`, [me]);
      if (rowCount > 0) fail(409, '이미 신청한 것이 있습니다. 그것이 끝나거나 그것을 거둔 다음에 다시 신청할 수 있습니다.');
      if (!user?.employed) fail(403, '재직 중인 사람만 신청할 수 있습니다.');   // 로그인을 확인한 뒤에 퇴사 처리됐다
      if (!isKey(values.submit_key)) fail(400, '화면의 확인 값이 없습니다. 내용을 확인하고 다시 눌러 주세요.', { fresh: true });
      const items = readItems(values.items);
      if (items.includes('hired') && !user.has_hired) fail(400, NO_HIRED);
      const { rows: [{ id }] } = await client.query(
        'INSERT INTO certificates(user_id, items, created_at, submit_key) VALUES ($1, $2, clock_timestamp(), $3) RETURNING id', [me, items, values.submit_key]);
      await record(client, req, { action: 'cert.ask', resourceType: 'certificate', resourceId: id });
      return id;
    });
  } catch (e) {
    // 다른 사람이 같은 키를 동시에 보냈다. UNIQUE 가 하나만 받았다.
    if (e.code === '23505' && e.constraint === 'certificates_submit_key_key') return saved(pool);
    throw e;
  }
}

// 저장이 끝날 때까지 퇴사, 부서 이동, 정보 고치기와 섞이지 않게 두 사람을 잠근다. 누른 사람이 재직 중이면 그 사람을 돌려준다.
async function lockUsers(client, meId, ownerId) {
  await client.query('SELECT 1 FROM users WHERE id = ANY($1::bigint[]) ORDER BY id FOR SHARE', [[meId, ownerId]]);
  return (await client.query(
    `SELECT u.id::int AS id, d.name AS "departmentName" FROM users u JOIN departments d ON d.id = u.department_id WHERE u.id = $1 AND ${employed('u')}`, [meId])).rows[0];
}

// 증명서 하나에 ACTIONS 의 일을 한다. 줄을 잠그고 나서 읽으므로, 동시에 와도 뒤에 온 것은 앞의 결과를 보고 거절된다.
// 차례대로: 볼 수 없으면 404, 지금 상태에서 안 되면 409, 할 수 없는 사람이면 403, 옛 화면이면 409, 적은 것이 틀리면 400.
export async function changeCertificate(pool, { id, kind, values, req }) {
  const action = ACTIONS[kind];
  await withTransaction(pool, async (client) => {
    const { rows: [row] } = isId(id) ? await client.query('SELECT user_id FROM certificates WHERE id = $1 FOR UPDATE', [id]) : { rows: [] };
    if (!row) fail(404, '없는 증명서입니다.');
    const me = await lockUsers(client, req.user.id, row.user_id);
    const c = await findCertificate(client, id);
    if (!me || !canReadCertificate(me, c)) fail(404, '없는 증명서입니다.', { hidden: true });
    const why = action.whyNot(c);
    if (why) fail(409, why);
    if (!action.can(me, c)) fail(403, action.only);
    if (values.rev !== String(c.rev)) fail(409, '저장하지 않았습니다. 이 화면을 연 뒤에 바뀐 것이 있습니다. 지금 상태를 확인하고 다시 눌러 주세요.');
    await action.save(client, c, values, me);
    await record(client, req, { action: 'cert.event', resourceType: 'certificate', resourceId: c.id, detail: { kind } });
  });
}

// ── 확인 화면 ───────────────────────────────────
// result 는 match, revoked, closed, none, blocked. match 면 낸 날과 가린 이름도 준다. 빈칸이면 400.
// 번호와 글자 가운데 무엇이 틀렸는지는 돌려주는 값에도 기록에도 없다.
export async function verifyCertificate(pool, { certNo, code, ip, req }) {
  if (certNo.trim() === '' || code.trim() === '') fail(400, '번호와 확인 글자를 모두 적어 주세요.');
  return withTransaction(pool, async (client) => {
    // 같은 주소에서 온 것은 한 줄로 세운다. 한꺼번에 많이 보내도 정한 수를 넘겨 맞혀 볼 수 없다.
    await client.query('SELECT pg_advisory_xact_lock(86, hashtext($1))', [ip]);
    await dropOldTries(client);
    const { rows: [{ wrong }] } = await client.query(
      'SELECT count(*)::int AS wrong FROM certificate_tries WHERE ip = $1 AND tried_at > clock_timestamp() - make_interval(mins => $2)', [ip, TRY_MINUTES]);
    if (wrong >= TRY_LIMIT) return { result: 'blocked' };   // 견주지 않는다. 세지도 기록하지도 않는다
    const { rows: [found] } = await client.query(
      `SELECT status, to_char(issued_on, 'YYYY-MM-DD') AS issued_on, snapshot->>'name' AS name, to_char(clock_timestamp() AT TIME ZONE 'Asia/Seoul', 'YYYY-MM-DD') AS today
         FROM certificates WHERE cert_no = $1 AND code = $2`, [readCertNo(certNo), readCode(code)]);
    const result = !found ? 'none' : found.status === 'revoked' ? 'revoked' : lookupOpen(found.issued_on, found.today) ? 'match' : 'closed';
    if (result === 'none') await client.query('INSERT INTO certificate_tries(ip) VALUES ($1)', [ip]);
    await record(client, req, { action: 'cert.verify', detail: { result }, actorId: null });
    return result === 'match' ? { result, issued_on: found.issued_on, name: maskName(found.name) } : { result };
  });
}

const dropOldTries = (db) => db.query(`DELETE FROM certificate_tries WHERE tried_at <= clock_timestamp() - interval '1 day'`);
// 앱을 켤 때 부른다. 던지지 않는다. 확인할 때마다 다시 지우므로 실패해도 된다.
export const tryDropOldTries = (pool) => dropOldTries(pool).catch((e) => console.error(`확인 화면에서 틀린 지난 기록을 지우지 못했습니다: ${e.message}`));
