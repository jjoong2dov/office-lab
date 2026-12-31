// 직원 정보: people, people_changes, people_requests 를 읽고 바꾸는 일은 이 파일에만 둔다.
// 누가 어느 칸을 보는지는 people-fields.js, 누가 요청을 처리하는지는 policy.js 가 정한다.
import { seoulToday } from './approval-delegation.js';
import { record } from './audit.js';
import { withTransaction } from './db.js';
import { employed } from './employed.js';
import { balancesOf, isLeaveDay } from './leave.js';
import { lockLeave } from './leave-requests.js';
import { countInto } from './menu-counts.js';
import { FIELD_COLUMNS, labelOf, matches, viewerParams } from './people-fields.js';
import { canDecidePeopleRequest, canManagePeople } from './policy.js';

export const SEARCH_MIN = 2;
export const NAME_MAX = 50;
export const REASON_MAX = 200;

// 업무 오류. 경로가 status 로 답하고 message 를 화면에 보여 준다.
export class PeopleError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const fail = (status, message) => { throw new PeopleError(status, message); };

const toId = (v) => (/^\d{1,15}$/.test(String(v)) ? String(v) : null);
const len = (s) => [...s].length;
const hasControl = (s) => /\p{Cc}/u.test(s);

// ── 읽기 ─────────────────────────────────────
const FROM = 'FROM users u JOIN departments d ON d.id = u.department_id JOIN people p ON p.user_id = u.id';

// 재직 중인 사람과, 보는 사람(viewer)이 볼 수 있는 칸. q 가 있으면 볼 수 있는 칸에서만 찾는다.
export async function listPeople(db, viewer, { q = '' } = {}) {
  const params = viewerParams(viewer);
  if (q !== '') params.push(q);
  return (await db.query(
    `SELECT u.id, ${FIELD_COLUMNS} ${FROM}
      WHERE ${employed('u')}${q === '' ? '' : ` AND ${matches('$6')}`} ORDER BY d.id, u.id`, params)).rows;
}

// 한 사람. 재직 중이 아닌 사람(퇴사했거나 첫날 전)은 인사 담당에게만 있다. 없으면 null.
export async function findPerson(db, viewer, rawId) {
  const id = toId(rawId);
  if (id === null) return null;
  const { rows: [person] } = await db.query(
    `SELECT u.id, u.status, ${employed('u')} AS employed, ${FIELD_COLUMNS} ${FROM}
      WHERE u.id = $6 AND (${employed('u')} OR $4::boolean)`, [...viewerParams(viewer), id]);
  return person ?? null;
}

// 연락처가 바뀐 때. 값은 어디에도 없다.
export async function listChanges(db, userId) {
  return (await db.query(
    `SELECT c.field, c.at, u.display_name AS changed_by FROM people_changes c JOIN users u ON u.id = c.changed_by
      WHERE c.user_id = $1 ORDER BY c.id DESC LIMIT 50`, [userId])).rows;
}

const CURRENT = `CASE r.field WHEN 'display_name' THEN u.display_name ELSE coalesce(to_char(u.hired_on, 'YYYY-MM-DD'), '') END`;

// 한 사람이 올린 요청. 최신순.
export async function listOwnRequests(db, userId) {
  return (await db.query(
    `SELECT r.id, r.field, r.old_value, r.new_value, r.reason, r.status, r.note, r.created_at, r.decided_at, x.display_name AS decided_by
       FROM people_requests r LEFT JOIN users x ON x.id = r.decided_by WHERE r.user_id = $1 ORDER BY r.id DESC LIMIT 50`, [userId])).rows;
}

export async function countPendingOf(db, userId) {
  return (await db.query(`SELECT count(*)::int AS n FROM people_requests WHERE user_id = $1 AND status = 'pending'`, [userId])).rows[0].n;
}

// 처리할 요청 전부. 입사일 요청에는 오늘 기준의 남은 연차를 지금 입사일(before)과 요청한 입사일(after)로 각각 센다. 셀 수 없으면 null.
export async function listPending(db) {
  const { rows } = await db.query(
    `SELECT r.id, r.user_id, r.field, r.old_value, r.new_value, r.reason, r.created_at, ${CURRENT} AS current_value,
            u.display_name, u.title, d.name AS department_name, u.status AS user_status, to_char(u.hired_on, 'YYYY-MM-DD') AS hired_on
       FROM people_requests r JOIN users u ON u.id = r.user_id JOIN departments d ON d.id = u.department_id
      WHERE r.status = 'pending' ORDER BY r.id`);
  const today = await seoulToday(db);
  const dated = rows.filter((r) => r.field === 'hired_on');
  const balances = await balancesOf(db, dated.flatMap((r) => [
    { id: r.user_id, hired_on: r.hired_on }, { id: r.user_id, hired_on: r.new_value }]), today);
  dated.forEach((r, i) => { r.leave = { before: balances[i * 2], after: balances[i * 2 + 1] }; });
  return { today, requests: rows };
}

// 메뉴의 직원 옆 숫자. 인사 담당에게만, 내가 처리할 수 있는 요청(자기 것은 뺀다). withCounts 다음에 온다.
export function withPeople(pool) {
  return async (req, res, next) => {
    if (canManagePeople(req.user)) {
      await countInto(pool, req, 'people', async (db) => (await db.query(
        `SELECT count(*)::int AS n FROM people_requests WHERE status = 'pending' AND user_id <> $1`, [req.user.id])).rows[0].n);
    }
    next();
  };
}

// ── 본인이 바로 고치는 칸 ─────────────────────────────
// 여기 없는 칸은 같이 와도 읽지 않는다. test 는 빈 글자가 아닐 때만 본다.
export const CONTACTS = [
  { name: 'ext', max: 6, test: (v) => /^\d{2,6}$/.test(v), hint: '숫자 2~6자리' },
  { name: 'phone', max: 20, test: (v) => /^\+?\d+(-\d+)*$/.test(v) && v.replace(/\D/g, '').length >= 9, hint: '숫자와 - 로 적습니다. 예: 010-0000-0001' },
  { name: 'email', max: 100, test: (v) => /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/.test(v), hint: '예: 아이디@example.com' },
  { name: 'address', max: 200, test: () => true, hint: '200자까지, 한 줄로' },
];

// 바뀐 칸만 저장하고 기록한다. values 에 없는 칸은 그대로 둔다. 바뀐 칸의 이름을 돌려준다.
export async function updateContacts(pool, { values, req }) {
  const next = {};
  for (const c of CONTACTS) {
    if (values[c.name] === undefined) continue;
    const text = values[c.name].trim();
    if (len(text) > c.max || hasControl(text) || (text !== '' && !c.test(text))) {
      fail(400, `${labelOf(c.name)} 칸을 확인해 주세요. ${c.hint}. 비워 둘 수도 있습니다.`);
    }
    next[c.name] = text;
  }
  return withTransaction(pool, async (client) => {
    const { rows: [now] } = await client.query('SELECT ext, phone, email, address FROM people WHERE user_id = $1 FOR UPDATE', [req.user.id]);
    const changed = Object.keys(next).filter((name) => next[name] !== now[name]);
    if (changed.length === 0) return changed;
    const after = { ...now, ...next };
    await client.query('UPDATE people SET ext = $2, phone = $3, email = $4, address = $5, updated_at = now() WHERE user_id = $1',
      [req.user.id, after.ext, after.phone, after.email, after.address]);
    await client.query(
      'INSERT INTO people_changes(user_id, field, changed_by) SELECT $1, field, $1 FROM unnest($2::text[]) AS field', [req.user.id, changed]);
    await record(client, req, { action: 'people.update', resourceType: 'user', resourceId: req.user.id, detail: { fields: changed } });
    return changed;
  });
}

// ── 요청하고 확인받는 칸 ──────────────────────────────
export const REQUEST_FIELDS = ['display_name', 'hired_on'];

export async function createRequest(pool, { field, value, reason, req }) {
  if (!REQUEST_FIELDS.includes(field)) fail(400, '바꿔 달라고 할 칸을 골라 주세요.');
  const text = value.trim();
  const why = reason.trim();
  if (field === 'display_name' && (text === '' || len(text) > NAME_MAX || hasControl(text))) fail(400, `이름은 1자에서 ${NAME_MAX}자 사이로 한 줄에 적어 주세요.`);
  if (field === 'hired_on') {
    if (!isLeaveDay(text)) fail(400, '입사일은 실제로 있는 날을 YYYY-MM-DD 로 적어 주세요.');
    if (text > await seoulToday(pool)) fail(400, '입사일은 오늘보다 뒤일 수 없습니다.');
  }
  if (why === '' || len(why) > REASON_MAX || hasControl(why)) fail(400, `이유를 1자에서 ${REASON_MAX}자 사이로 한 줄에 적어 주세요.`);
  return withTransaction(pool, async (client) => {
    const { rows: [now] } = await client.query(
      `SELECT CASE $2::text WHEN 'display_name' THEN display_name ELSE coalesce(to_char(hired_on, 'YYYY-MM-DD'), '') END AS value FROM users WHERE id = $1`,
      [req.user.id, field]);
    if (now.value === text) fail(400, '지금 값과 같습니다. 바뀌는 것이 없습니다.');
    // 동시에 둘이 와도 DB 의 부분 UNIQUE 가 하나만 받는다.
    const { rows: [made] } = await client.query(
      `INSERT INTO people_requests(user_id, field, old_value, new_value, reason) VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (user_id, field) WHERE status = 'pending' DO NOTHING RETURNING id`, [req.user.id, field, now.value, text, why]);
    if (!made) fail(409, '아직 처리 안 된 요청이 있습니다. 거둔 다음 다시 요청해 주세요.');
    await record(client, req, { action: 'people.request', resourceType: 'people_request', resourceId: made.id, detail: { field } });
    return made.id;
  });
}

const STATUS_NAMES = { accepted: '받아들인', rejected: '받아들이지 않은', withdrawn: '본인이 거둔' };
const lockRequest = async (client, id) => (await client.query(
  'SELECT id, user_id, field, old_value, new_value, status FROM people_requests WHERE id = $1 FOR UPDATE', [id])).rows[0];
const mustBePending = (request) => { if (request.status !== 'pending') fail(409, `이미 ${STATUS_NAMES[request.status]} 요청입니다.`); };

// 본인이 거둔다. 남의 요청이거나 없으면 null (둘을 가르지 않는다).
export async function withdrawRequest(pool, { id: rawId, req }) {
  const id = toId(rawId);
  if (id === null) return null;
  return withTransaction(pool, async (client) => {
    const request = await lockRequest(client, id);
    if (!request || Number(request.user_id) !== req.user.id) return null;
    mustBePending(request);
    await client.query(`UPDATE people_requests SET status = 'withdrawn', decided_by = $2, decided_at = now() WHERE id = $1`, [request.id, req.user.id]);
    return request.id;
  });
}

// 처리할 수 있는지 보기 위한 요청. 없으면 null.
export async function findRequest(db, rawId) {
  const id = toId(rawId);
  if (id === null) return null;
  return (await db.query('SELECT id, user_id, status FROM people_requests WHERE id = $1', [id])).rows[0] ?? null;
}

// 인사 담당의 처리. action 은 accept 나 reject. 할 수 있는 사람인지는 경로가 먼저 보고 거부를 기록한다.
// 잠그는 순서: 요청 → 사용자 → 연차. 연차 잠금은 휴가 신청처럼 맨 마지막에 잡는다.
export async function decideRequest(pool, { id, action, note, req }) {
  await withTransaction(pool, async (client) => {
    const request = await lockRequest(client, id);
    if (!canDecidePeopleRequest(req.user, request)) fail(403, '이 요청을 처리할 수 없습니다.');
    mustBePending(request);
    const text = note.trim();
    if (len(text) > REASON_MAX || hasControl(text)) fail(400, `메모는 ${REASON_MAX}자까지 한 줄로 적어 주세요.`);
    if (action === 'reject' && text === '') fail(400, '받아들이지 않는 이유를 적어 주세요. 요청한 사람이 봅니다.');

    if (action === 'accept') {
      const { rows: [now] } = await client.query(
        `SELECT display_name, coalesce(to_char(hired_on, 'YYYY-MM-DD'), '') AS hired_on FROM users WHERE id = $1 FOR NO KEY UPDATE`, [request.user_id]);
      if (now[request.field] !== request.old_value) {
        fail(409, '요청한 뒤에 지금 값이 달라져 받아들일 수 없습니다. 받아들이지 않음으로 처리하고, 필요하면 다시 요청받으세요.');
      }
      if (request.field === 'hired_on') {
        await lockLeave(client, request.user_id);   // 같은 때 올라온 휴가 신청이 옛 입사일로 연차를 세지 않게
        await client.query('UPDATE users SET hired_on = $2::date WHERE id = $1', [request.user_id, request.new_value]);
      } else {
        await client.query('UPDATE users SET display_name = $2 WHERE id = $1', [request.user_id, request.new_value]);
      }
    }
    await client.query(
      'UPDATE people_requests SET status = $2, note = $3, decided_by = $4, decided_at = now() WHERE id = $1',
      [request.id, action === 'accept' ? 'accepted' : 'rejected', text === '' ? null : text, req.user.id]);
    await record(client, req, {
      action: `people.${action}`, resourceType: 'people_request', resourceId: request.id, detail: { field: request.field, user_id: Number(request.user_id) },
    });
  });
}
