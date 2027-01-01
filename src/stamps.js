// 회사 도장 (88편): stamp_requests, stamp_events, stamp_counters 를 읽고 바꾸는 일은 이 파일에만 둔다 (연습 자료를 넣는 sample-stamps.js 만 빼고).
// 찍어도 되는지는 mayStamp, 허락과 다른지는 isMismatch 하나가 정한다. 화면, 홈, 저장이 같이 쓴다.
// 허락한 것(copies)과 실제로 찍었다고 적은 것(used_copies)은 따로다. ready 라고 해서 찍은 것이 아니다.
// 누가 보고 누를 수 있는지는 policy.js 가 정한다. 기록(audit_events)에 서류 이름, 받는 곳, 까닭은 넣지 않는다. 업무 오류는 TaskError 다.
// 잠그는 순서는 늘 신청 → 사용자다. 날은 한국 날짜, 'YYYY-MM-DD' 글자다. 시각은 DB 시계다.
import { isDay } from './approval-delegation.js';
import { formatDocNo } from './approval-number.js';
import { addDays } from './attendance.js';
import { record } from './audit.js';
import { readTx, withTransaction } from './db.js';
import { TODAY, employed } from './employed.js';
import { countInto } from './menu-counts.js';
import { isKey } from './orders.js';
import { canCheckStamp, canManageStamps, canReadStamp, canReviewStamp, canSeeTeamStamps, canUseStamp, isStampOwner } from './policy.js';
import { todayInSeoul } from './stock.js';
import { TaskError, readText } from './tasks.js';

export const TITLE_MAX = 80;
export const VERSION_MAX = 20;
export const RECEIVER_MAX = 60;
export const COPIES_MAX = 20;
export const USED_MAX = 50;
export const AHEAD_DAYS = 30;      // 찍을 날은 오늘부터 이만큼 안
export const REASON_MAX = 200;

// fresh 면 화면을 새 submit_key 로 다시 그린다. hidden 이면 있지만 볼 수 없는 것이다.
const fail = (status, message, more = {}) => { throw Object.assign(new TaskError(status, message), more); };
const isId = (v) => /^\d{1,15}$/.test(String(v));

// ── 규칙 (DB 도 시계도 쓰지 않는다) ─────────────────────
// 허락을 다 받았나. 지금 규칙에서는 도장 담당의 확인(checked)만 본다. 부서장의 승인(head_approved)은 받기만 하고 보지 않는다.
export function mayStamp({ checked, head_approved }) {
  return checked === true;
}

// 허락한 부수와 실제로 찍었다고 적은 부수가 다른가
export function isMismatch({ status, copies, used_copies: used }) {
  return status === 'used' && used !== copies;
}

// 지금 이 신청으로 찍어도 되나. 이 예제에는 부서장의 승인이 없다.
export const canStampNow = (s) => s.status === 'ready' && mayStamp({ checked: s.checked_by !== null, head_approved: false });
export const needsReview = (s) => isMismatch(s) && s.reviewed_by === null;
// 찍기로 한 날이 지났는데 찍었다는 말이 없나. 저절로 그만두지 않는다.
export const isOverdue = (s) => s.status === 'ready' && s.stamp_on < s.today;

const DOC = ['doc_title', 'version_label', 'receiver', 'copies'];   // 바뀌면 다시 확인받는 것

// ── 하는 일 ───────────────────────────────────
// 하는 일마다: 지금 상태에서 왜 안 되는지(whyNot. 되면 ''. 아니면 409), 누가(can. 아니면 only 로 403), 무엇이 바뀌고(set) 이력에 무엇이 남는지(event).
// save 는 잠근 신청을 받고, 바꿀 것을 돌려주기만 한다. 틀린 값은 400.
const STATUS_WHY = {
  asked: '아직 확인받지 않은 신청입니다.', ready: '확인은 받았지만 아직 찍었다고 적지 않은 신청입니다.', used: '이미 찍었다고 적은 신청입니다.',
  refused: '돌려보낸 신청입니다.', cancelled: '그만둔 신청입니다.',
};
const onlyIn = (...statuses) => (s) => (statuses.includes(s.status) ? '' : STATUS_WHY[s.status]);
const readReason = (values) => readText(values.reason, { name: '까닭', max: REASON_MAX });
const CLEAR_REVIEW = { reviewed_by: null, reviewed_at: null };

function readCopies(raw, name, max) {
  const text = raw.trim();
  const n = /^\d{1,3}$/.test(text) ? Number(text) : 0;
  if (n < 1 || n > max) fail(400, `‘${name}’ 칸은 1부터 ${max}까지의 숫자로 적어 주세요.`);
  return n;
}
const readDoc = (values) => ({
  doc_title: readText(values.doc_title, { name: '서류 이름', max: TITLE_MAX }),
  version_label: readText(values.version_label, { name: '몇 번째 것인지', max: VERSION_MAX }),
  receiver: readText(values.receiver, { name: '받는 곳', max: RECEIVER_MAX }),
  copies: readCopies(values.copies, '부수', COPIES_MAX),
});
function checkStampOn(day, today) {
  const last = addDays(today, AHEAD_DAYS);
  if (!isDay(day) || day < today || day > last) fail(400, `찍을 날은 오늘(${today})부터 ${AHEAD_DAYS}일 안(${last})으로 적어 주세요.`);
}

export const ACTIONS = {
  change: {
    whyNot: onlyIn('asked', 'ready'),
    can: isStampOwner, only: '신청한 사람만 고칠 수 있습니다.',
    save(s, values, { today }) {
      const doc = readDoc(values);
      const moved = values.stamp_on !== s.stamp_on;
      if (moved) checkStampOn(values.stamp_on, today);   // 그대로 두면 이미 지난 날이어도 받는다
      const docChanged = DOC.some((k) => doc[k] !== s[k]);
      if (!moved && !docChanged) fail(400, '지금과 같습니다. 바뀐 것이 없어 저장하지 않았습니다.');
      return {
        set: { ...doc, stamp_on: values.stamp_on, ...(docChanged ? { status: 'asked', checked_by: null, checked_at: null } : {}) },
        event: { ...doc, note: moved ? `찍을 날 ${s.stamp_on} → ${values.stamp_on}` : null },
      };
    },
  },
  check: {
    whyNot: onlyIn('asked'),
    can: canCheckStamp, only: '확인은 경영지원팀만 할 수 있습니다. 자기 신청은 다른 경영지원팀 사람이 확인합니다.',
    save: (s, values, { me, now }) => ({ set: { status: 'ready', checked_by: me.id, checked_at: now } }),
  },
  refuse: {
    whyNot: onlyIn('asked'),
    can: canCheckStamp, only: '돌려보내는 것은 경영지원팀만 할 수 있습니다. 자기 신청은 다른 경영지원팀 사람이 합니다.',
    save: (s, values) => ({ set: { status: 'refused' }, event: { note: readReason(values) } }),
  },
  cancel: {
    whyNot: onlyIn('asked', 'ready'),
    can: isStampOwner, only: '신청한 사람만 그만둘 수 있습니다.',
    save: () => ({ set: { status: 'cancelled' } }),
  },
  use: {
    whyNot: (s) => (canStampNow(s) ? '' : STATUS_WHY[s.status]),
    can: canUseStamp, only: '찍었다고 적는 것은 신청한 사람과 경영지원팀만 할 수 있습니다.',
    save(s, values, { me, today }) {
      const used = readCopies(values.used_copies, '실제로 찍은 부수', USED_MAX);
      const on = values.used_on;
      if (!isDay(on) || on < s.checked_on || on > today) fail(400, `찍은 날은 확인받은 날(${s.checked_on})부터 오늘(${today})까지로 적어 주세요.`);
      const differs = isMismatch({ status: 'used', copies: s.copies, used_copies: used });
      if (differs && values.reason.trim() === '') fail(400, `허락한 부수(${s.copies}부)와 다릅니다. 왜 다른지 까닭을 적어 주세요.`);
      const reason = differs ? readReason(values) : null;   // 같으면 적은 까닭은 저장하지 않는다
      return { set: { status: 'used', used_copies: used, used_on: on, used_by: me.id, used_reason: reason, counted_by: me.id }, event: { copies: used, note: reason } };
    },
  },
  // 앞에 적은 수는 이력에 남는다. 새 수가 허락과 다르면 다시 살펴봐야 하고, 같으면 살펴볼 것이 없다. 어느 쪽이든 앞의 '봤음' 은 풀린다.
  fix: {
    whyNot: onlyIn('used'),
    can: canManageStamps, only: '바로잡는 것은 경영지원팀만 할 수 있습니다.',
    save(s, values, { me }) {
      const used = readCopies(values.used_copies, '새 부수', USED_MAX);
      const reason = readReason(values);
      if (used === s.used_copies) fail(400, '지금 적힌 부수와 같습니다. 바뀐 것이 없어 저장하지 않았습니다.');
      return { set: { used_copies: used, used_reason: reason, counted_by: me.id, ...CLEAR_REVIEW }, event: { copies: used, note: reason } };
    },
  },
  review: {
    whyNot: (s) => onlyIn('used')(s) || (!isMismatch(s) ? '허락한 부수와 같아 살펴볼 것이 없습니다.' : needsReview(s) ? '' : '이미 살펴본 것입니다.'),
    can: canReviewStamp, only: '살펴보는 것은 경영지원팀만 할 수 있습니다. 마지막으로 부수를 적은 사람이 아닌 다른 사람이 합니다.',
    save: (s, values, { me, now }) => ({ set: { reviewed_by: me.id, reviewed_at: now } }),
  },
};
// 화면에 칸을 보일까. 저장할 때와 같은 조건이다.
export const canDo = (kind, user, s) => ACTIONS[kind].whyNot(s) === '' && ACTIONS[kind].can(user, s);

// ── 읽기 ─────────────────────────────────────
// asked_since 는 마지막으로 신청하거나 고친 때, counted_at 은 마지막으로 부수를 적은 때다.
const VIEW = `
  SELECT s.id, s.stamp_no, s.doc_title, s.version_label, s.receiver, s.copies, to_char(s.stamp_on, 'YYYY-MM-DD') AS stamp_on,
         s.department_id::int AS department_id, d.name AS department_name, s.status, s.rev, s.created_by::int AS created_by, s.created_at,
         s.checked_by::int AS checked_by, s.checked_at, to_char(s.checked_at AT TIME ZONE 'Asia/Seoul', 'YYYY-MM-DD') AS checked_on,
         s.used_copies, to_char(s.used_on, 'YYYY-MM-DD') AS used_on, s.used_by::int AS used_by, s.used_reason, s.counted_by::int AS counted_by,
         s.reviewed_by::int AS reviewed_by, s.reviewed_at, to_char(clock_timestamp() AT TIME ZONE 'Asia/Seoul', 'YYYY-MM-DD') AS today,
         o.display_name AS owner_name, o.title AS owner_title, o.status = 'left' AS owner_left, k.display_name AS checker_name, k.title AS checker_title,
         w.display_name AS user_name, w.title AS user_title, c.display_name AS counter_name, c.title AS counter_title, v.display_name AS reviewer_name, v.title AS reviewer_title,
         (SELECT max(e.created_at) FROM stamp_events e WHERE e.request_id = s.id AND e.kind IN ('ask', 'change')) AS asked_since,
         (SELECT max(e.created_at) FROM stamp_events e WHERE e.request_id = s.id AND e.kind IN ('use', 'fix')) AS counted_at
    FROM stamp_requests s JOIN users o ON o.id = s.created_by JOIN departments d ON d.id = s.department_id
    LEFT JOIN users k ON k.id = s.checked_by LEFT JOIN users w ON w.id = s.used_by LEFT JOIN users c ON c.id = s.counted_by LEFT JOIN users v ON v.id = s.reviewed_by`;

const findStamp = async (db, id) => (await db.query(`${VIEW} WHERE s.id = $1`, [id])).rows[0];

// 안 살펴본 '허락과 다름'. needsReview 를 SQL 로 적은 것이다. 하나를 바꾸면 같이 바꾼다.
const TO_REVIEW = `(s.status = 'used' AND s.used_copies <> s.copies AND s.reviewed_by IS NULL)`;

// 목록의 종류마다 누가 볼 수 있고(can) 무엇이 나오는지(where). $1 은 나, $2 는 내 부서다.
export const BOXES = {
  mine: { label: '내가 신청한 것', can: () => true, where: 's.created_by = $1 AND $2::bigint IS NOT NULL' },
  team: { label: '우리 부서 것', can: canSeeTeamStamps, where: 's.department_id = $2 AND $1::bigint IS NOT NULL' },
  all: { label: '모두', can: canManageStamps, where: '$1::bigint IS NOT NULL AND $2::bigint IS NOT NULL' },
  diff: { label: '허락과 다름', can: canManageStamps, where: `${TO_REVIEW} AND $1::bigint IS NOT NULL AND $2::bigint IS NOT NULL` },
};
// 볼 수 있는 사람인지는 부르기 전에 BOXES 의 can 으로 본다. 최근 것부터다.
export const listStamps = async (db, user, box) => (await db.query(`${VIEW} WHERE ${BOXES[box].where} ORDER BY s.id DESC`, [user.id, user.departmentId])).rows;

// 홈에 나올 것. turn 은 check(확인하기), review(다른 것 살펴보기), use(찍고 적기). 한 신청은 한 줄이다.
export async function listMyStamps(db, user) {
  const { rows } = await db.query(
    `${VIEW} WHERE (s.status = 'ready' AND s.created_by = $1) OR ($2::boolean AND (s.status = 'asked' OR ${TO_REVIEW})) ORDER BY s.id`, [user.id, canManageStamps(user)]);
  return rows.map((s) => ({ ...s, turn: ['check', 'review', 'use'].find((kind) => canDo(kind, user, s)) })).filter((s) => s.turn);
}

export function withStamps(pool) {
  return async (req, res, next) => {
    if (req.user) await countInto(pool, req, 'stamps', async (db) => (await listMyStamps(db, req.user)).length);
    next();
  };
}

// 하나와 이력(먼저 적은 것부터). 없거나 볼 수 없으면 null.
export async function loadStamp(pool, user, id) {
  if (!isId(id)) return null;
  return readTx(pool, async (db) => {
    const stamp = await findStamp(db, id);
    if (!stamp || !canReadStamp(user, stamp)) return null;
    const { rows: events } = await db.query(
      `SELECT e.kind, e.copies, e.note, e.doc_title, e.version_label, e.receiver, e.created_at, u.display_name AS actor, u.title AS actor_title
         FROM stamp_events e JOIN users u ON u.id = e.actor_id WHERE e.request_id = $1 ORDER BY e.id`, [id]);
    return { stamp, events };
  });
}

// ── 쓰기 ─────────────────────────────────────
// 다음 번호. 신청한 해마다 1부터이고, 되돌려지면 번호도 되돌려진다.
export async function nextStampNo(client, day) {
  const year = day.slice(0, 4);
  const { rows: [{ last_no: seq }] } = await client.query(
    `INSERT INTO stamp_counters(year, last_no) VALUES ($1, 1)
     ON CONFLICT (year) DO UPDATE SET last_no = stamp_counters.last_no + 1 RETURNING last_no`, [Number(year)]);
  return formatDocNo({ code: 'S', year, seq });
}

const addEvent = (client, id, kind, actorId, { copies = null, note = null, doc_title: title = null, version_label: version = null, receiver = null } = {}) => client.query(
  `INSERT INTO stamp_events(request_id, kind, copies, note, doc_title, version_label, receiver, actor_id, created_at)
   VALUES ($1, $2, $3, $4, $5, $6, $7, $8, clock_timestamp())`, [id, kind, copies, note, title, version, receiver, actorId]);

// 누른 사람의 지금 부서와 부서장인지. 저장이 끝날 때까지 퇴사나 부서 이동과 섞이지 않게 줄을 잠근다. 재직 중이 아니면 undefined.
async function lockMe(client, req) {
  await client.query('SELECT 1 FROM users WHERE id = $1 FOR SHARE', [req.user.id]);
  return (await client.query(
    `SELECT u.id::int AS id, u.department_id::int AS "departmentId", d.name AS "departmentName",
            EXISTS (SELECT 1 FROM department_heads h WHERE h.user_id = u.id AND h.department_id = u.department_id
                       AND h.starts_on <= ${TODAY} AND (h.ends_on IS NULL OR h.ends_on > ${TODAY})) AS "isHead"
       FROM users u JOIN departments d ON d.id = u.department_id WHERE u.id = $1 AND ${employed('u')}`, [req.user.id])).rows[0];
}

// 신청하고 id 를 돌려준다. 같은 사람이 같은 submit_key 를 또 보내면 다른 것은 보지 않고 처음 저장한 것의 id 다.
export async function askStamp(pool, { values, req }) {
  const saved = async () => {
    if (!isKey(values.submit_key)) return null;
    const { rows: [found] } = await pool.query('SELECT id, created_by::int AS created_by FROM stamp_requests WHERE submit_key = $1', [values.submit_key]);
    if (!found) return null;
    return found.created_by === Number(req.user.id) ? found.id : fail(409, '이 화면의 확인 값은 이미 쓰였습니다. 내용을 확인하고 다시 눌러 주세요.', { fresh: true });
  };
  const before = await saved();
  if (before !== null) return before;
  if (!isKey(values.submit_key)) fail(400, '화면의 확인 값이 없습니다. 내용을 확인하고 다시 눌러 주세요.', { fresh: true });
  const doc = readDoc(values);

  try {
    return await withTransaction(pool, async (client) => {
      const me = await lockMe(client, req);
      if (!me) fail(403, '재직 중인 사람만 신청할 수 있습니다.');   // 로그인을 확인한 뒤에 퇴사 처리됐다
      const today = await todayInSeoul(client);
      checkStampOn(values.stamp_on, today);
      const { rows: [{ id }] } = await client.query(
        `INSERT INTO stamp_requests(stamp_no, doc_title, version_label, receiver, copies, stamp_on, department_id, created_by, created_at, submit_key)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, clock_timestamp(), $9) RETURNING id`,
        [await nextStampNo(client, today), doc.doc_title, doc.version_label, doc.receiver, doc.copies, values.stamp_on, me.departmentId, me.id, values.submit_key]);
      await addEvent(client, id, 'ask', me.id, doc);
      await record(client, req, { action: 'stamp.create', resourceType: 'stamp', resourceId: id });
      return id;
    });
  } catch (e) {
    // 같은 키가 동시에 왔다. UNIQUE 가 하나만 받았고, 이쪽은 번호까지 되돌려졌다.
    if (e.code === '23505' && e.constraint === 'stamp_requests_submit_key_key') return saved();
    throw e;
  }
}

// 신청 하나에 ACTIONS 의 일을 한다. 줄을 잠그고 나서 읽으므로, 동시에 와도 뒤에 온 것은 앞의 결과를 보고 거절된다.
// 차례대로: 볼 수 없으면 404, 지금 상태에서 안 되면 409, 할 수 없는 사람이면 403, 옛 화면이면 409, 적은 것이 틀리면 400.
export async function changeStamp(pool, { id, kind, values, req }) {
  const action = ACTIONS[kind];
  await withTransaction(pool, async (client) => {
    const { rowCount } = isId(id) ? await client.query('SELECT 1 FROM stamp_requests WHERE id = $1 FOR UPDATE', [id]) : { rowCount: 0 };
    if (rowCount === 0) fail(404, '없는 신청입니다.');
    const me = await lockMe(client, req);
    const s = await findStamp(client, id);
    if (!me || !canReadStamp(me, s)) fail(404, '없는 신청입니다.', { hidden: true });
    const why = action.whyNot(s);
    if (why) fail(409, why);
    if (!action.can(me, s)) fail(403, action.only);
    if (values.rev !== String(s.rev)) fail(409, '저장하지 않았습니다. 이 화면을 연 뒤에 바뀐 것이 있습니다. 지금 상태와 이력을 확인하고 다시 눌러 주세요.');
    const { rows: [{ now }] } = await client.query('SELECT clock_timestamp() AS now');
    const { set, event } = action.save(s, values, { me, now, today: s.today });
    const next = { ...s, ...set };
    await client.query(
      `UPDATE stamp_requests SET doc_title = $2, version_label = $3, receiver = $4, copies = $5, stamp_on = $6::date, status = $7, checked_by = $8, checked_at = $9,
              used_copies = $10, used_on = $11::date, used_by = $12, used_reason = $13, counted_by = $14, reviewed_by = $15, reviewed_at = $16, rev = rev + 1 WHERE id = $1`,
      [s.id, next.doc_title, next.version_label, next.receiver, next.copies, next.stamp_on, next.status, next.checked_by, next.checked_at,
        next.used_copies, next.used_on, next.used_by, next.used_reason, next.counted_by, next.reviewed_by, next.reviewed_at]);
    await addEvent(client, s.id, kind, me.id, event);
    await record(client, req, { action: 'stamp.event', resourceType: 'stamp', resourceId: s.id, detail: { kind } });
  });
}
