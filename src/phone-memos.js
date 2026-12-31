// 대신 받은 전화 (82편): phone_memos, phone_memo_events 를 읽고 바꾸는 일은 이 파일에만 둔다 (연습 자료를 넣는 sample-memos.js 만 빼고).
// 본 것(seen_at)과 다시 건 것(tried)과 마친 것(done)은 따로다. 대신 챙길 사람 차례인지는 backupTurn 하나가 정하고 목록, 홈, 저장이 같이 쓴다.
// 기록(audit_events)에 이름, 번호, 용건은 넣지 않는다. 업무 오류는 TaskError 다. 시각은 DB 시계다.
// 잠그는 순서는 늘 메모 → 사용자(번호 순서)다.
import { isDay } from './approval-delegation.js';
import { record } from './audit.js';
import { readTx, withTransaction, writeWithin } from './db.js';
import { employed } from './employed.js';
import { countInto } from './menu-counts.js';
import { isKey } from './orders.js';
import { openInTx } from './pause.js';
import { TaskError, readText } from './tasks.js';

export const BACKUP_AFTER_MIN = 120;   // 받을 사람이 이만큼(분) 안 보면 대신 챙길 사람에게도 보인다. 딱 이만큼부터다. 화면의 글도 여기서 온다
export const CALLER_MAX = 30;
export const ABOUT_MAX = 200;
export const PHONE_DIGITS = [4, 15];   // 번호에 든 숫자의 수
export const PHONE_MAX = 30;           // '-' 까지 더한 길이
export const CALL_BY_DAYS = 14;        // 언제까지 다시 걸지는 지금부터 이만큼 안
export const KEEP_DAYS = 30;           // 끝난 지 이만큼(24시간씩)이 지나면 이름, 번호, 용건을 지운다
const FORGET_MS = 2000;
const MINUTE = 60000;

// fresh 면 화면을 새 submit_key 로 다시 그린다. hidden 이면 있지만 볼 수 없는 것이다.
const fail = (status, message, more = {}) => { throw Object.assign(new TaskError(status, message), more); };
const isId = (v) => /^\d{1,15}$/.test(String(v));
const CHANGED = '저장하지 않았습니다. 이 화면을 연 뒤에 바뀐 것이 있습니다. 지금 상태와 이력을 확인하고 다시 눌러 주세요.';

// ── 규칙 ─────────────────────────────────────
// 대신 챙길 사람 차례인가. 받을 사람이 퇴사했으면 바로, 아니면 안 본 채 BACKUP_AFTER_MIN 분이 됐을 때다. DB 도 시계도 쓰지 않는다.
export function backupTurn({ seen_at, created_at, to_left }, now) {
  if (to_left) return true;
  if (seen_at) return false;
  return new Date(now) - new Date(created_at) >= BACKUP_AFTER_MIN * MINUTE;
}

export const isOpen = (m) => m.status === 'wait' || m.status === 'tried';
export const isLate = (m) => isOpen(m) && m.call_by !== null && m.call_by < m.now;
// 다시 걸 사람이 아무도 남지 않았나
export const nobodyLeft = (m) => isOpen(m) && m.to_left && m.backup_left;

// 대신 챙길 사람으로서 볼 수 있나. 이미 걸었다고 적은 사람은 차례가 지나도 본다.
// 끝난 메모는 끝난 때로 본다. 차례가 오기 전에 끝난 것이 시간이 흘렀다고 뒤늦게 보이지 않는다.
const isBackup = (me, m) => m.backup_id === me && (m.backup_acted || backupTurn(m, m.closed_at ?? m.now));
const canSee = (me, m) => m.to_id === me || m.created_by === me || isBackup(me, m);
const canCall = (me, m) => m.to_id === me || isBackup(me, m);

// 보이던 것을 받을 사람이 방금 봐서 안 보이게 됐고, 그 전의 화면에서 눌렀나.
const sawBefore = (me, m, rev) => m.backup_id === me && m.seen_at !== null && backupTurn({ ...m, seen_at: null }, m.seen_at)
  && /^[1-9]\d{0,8}$/.test(rev) && Number(rev) < m.rev;

// 하는 일마다: 지금 상태에서 왜 안 되는지(whyNot. 되면 ''. 아니면 409), 누가(can. 아니면 only 로 403).
const closed = (m) => (isOpen(m) ? '' : m.status === 'done' ? '이미 용건을 마친 메모입니다.' : '적은 사람이 거둔 메모입니다.');
const ONLY_CALL = '다시 건 것은 받을 사람과, 차례가 된 대신 챙길 사람만 적을 수 있습니다.';
export const ACTIONS = {
  seen: { whyNot: (m) => closed(m) || (m.seen_at ? '이미 본 것으로 적혀 있습니다.' : ''), can: (me, m) => m.to_id === me, only: '‘봤음’ 은 받을 사람만 누를 수 있습니다.' },
  tried: { whyNot: closed, can: canCall, only: ONLY_CALL },
  done: { whyNot: closed, can: canCall, only: ONLY_CALL },
  drop: { whyNot: closed, can: (me, m) => m.created_by === me, only: '거두는 것은 적은 사람만 할 수 있습니다.' },
};
// 화면에 단추를 보일까. 저장할 때와 같은 조건이다.
export const canDo = (kind, user, m) => ACTIONS[kind].whyNot(m) === '' && ACTIONS[kind].can(user.id, m);

// ── 읽기 ─────────────────────────────────────
// 글을 지울 때가 됐나 (SQL 조건). 지우는 것과 읽는 것이 같이 쓴다. 아직 못 지웠어도 화면에는 나오지 않는다.
const EXPIRED = `coalesce(m.closed_at < now() - make_interval(hours => ${KEEP_DAYS * 24}), false)`;
const text = (name) => `CASE WHEN NOT ${EXPIRED} THEN m.${name} END AS ${name}`;

const VIEW = `SELECT * FROM (
  SELECT m.id, ${text('caller')}, ${text('phone')}, ${text('about')}, m.call_by, m.status, m.tries, m.last_try_at, m.seen_at, m.closed_at, m.rev, m.created_at, clock_timestamp() AS now,
         m.to_id::int AS to_id, t.display_name AS to_name, t.title AS to_title, t.status = 'left' AS to_left,
         m.backup_id::int AS backup_id, b.display_name AS backup_name, b.title AS backup_title, b.status = 'left' AS backup_left,
         m.created_by::int AS created_by, w.display_name AS writer_name, w.title AS writer_title,
         EXISTS (SELECT 1 FROM phone_memo_events e WHERE e.memo_id = m.id AND e.actor_id = m.backup_id AND e.kind IN ('tried', 'done')) AS backup_acted
    FROM phone_memos m JOIN users t ON t.id = m.to_id JOIN users b ON b.id = m.backup_id JOIN users w ON w.id = m.created_by) v`;
const OPEN = `v.status IN ('wait', 'tried')`;
// 안 끝난 것 먼저: 기한이 이른 것, 기한이 없으면 뒤로, 먼저 적은 것. 끝난 것은 최근에 끝난 것부터.
const ORDER = `ORDER BY NOT ${OPEN}, v.closed_at DESC, v.call_by NULLS LAST, v.created_at, v.id`;

const findMemo = async (db, id) => (await db.query(`${VIEW} WHERE v.id = $1`, [id])).rows[0];

// 목록 한 칸: mine 내게 온 것, backup 내가 대신 챙길 것(때가 된 것만), sent 내가 적은 것
const BOX_COLUMN = { mine: 'to_id', backup: 'backup_id', sent: 'created_by' };
export async function listMemos(db, user, box) {
  const { rows } = await db.query(`${VIEW} WHERE v.${BOX_COLUMN[box]} = $1 ${ORDER}`, [user.id]);
  return box === 'backup' ? rows.filter((m) => isBackup(user.id, m)) : rows;
}

// 내가 지금 다시 걸 것 (홈과 메뉴의 숫자)
export async function listMyCalls(db, user) {
  return (await db.query(`${VIEW} WHERE (v.to_id = $1 OR v.backup_id = $1) AND ${OPEN} ${ORDER}`, [user.id])).rows.filter((m) => canCall(user.id, m));
}

// 하나와 이력(먼저 적은 것부터). 없거나 볼 수 없으면 null.
export async function loadMemo(pool, user, id) {
  if (!isId(id)) return null;
  return readTx(pool, async (db) => {
    const memo = await findMemo(db, id);
    if (!memo || !canSee(user.id, memo)) return null;
    const { rows: events } = await db.query(
      `SELECT e.id, e.kind, e.created_at, u.display_name AS actor, u.title AS actor_title
         FROM phone_memo_events e JOIN users u ON u.id = e.actor_id WHERE e.memo_id = $1 ORDER BY e.id`, [id]);
    return { memo, events };
  });
}

// 고를 수 있는 재직자. 나도 들어 있다 (받을 사람은 될 수 없지만 대신 챙길 사람은 될 수 있다).
export async function peopleChoices(db) {
  return (await db.query(
    `SELECT u.id::int AS id, u.display_name, u.title, d.name AS department_name FROM users u JOIN departments d ON d.id = u.department_id
      WHERE ${employed('u')} ORDER BY d.id, u.display_name, u.id`)).rows;
}

export function withMemos(pool) {
  return async (req, res, next) => {
    if (req.user) await countInto(pool, req, 'memos', async (db) => (await listMyCalls(db, req.user)).length);
    next();
  };
}

// ── 지우기 ───────────────────────────────────
// 끝난 지 오래된 것의 이름, 번호, 용건을 지우고 지운 수를 돌려준다. 저절로 하는 일이라 기록에 누구라고 적지 않는다.
// 입력을 멈춘 동안에는(63편) 지우지 않는다. 함께 열어도 같은 줄을 두 번 세지 않는다.
export async function forgetOld(pool) {
  return writeWithin(pool, FORGET_MS, async (db) => {
    const { rowCount: waiting } = await db.query(`SELECT 1 FROM phone_memos m WHERE m.caller IS NOT NULL AND ${EXPIRED} LIMIT 1`);
    if (waiting === 0 || !await openInTx(db)) return 0;
    const { rowCount: count } = await db.query(
      `UPDATE phone_memos m SET caller = NULL, phone = NULL, about = NULL, rev = rev + 1 WHERE m.caller IS NOT NULL AND ${EXPIRED}`);
    if (count > 0) await record(db, null, { action: 'memo.forget', resourceType: 'memo', detail: { count } });
    return count;
  });
}

// 목록을 열 때와 앱을 켤 때 부른다. 던지지 않는다. 실패하면 다음에 다시 한다.
export const tryForgetMemos = (pool) => forgetOld(pool).catch((e) => console.error(`전화 메모의 지난 글을 지우지 못했습니다: ${e.message}`));

// ── 쓰기 ─────────────────────────────────────
// 저장이 끝날 때까지 퇴사나 부서 이동과 섞이지 않게 잠그고, 그 가운데 재직자를 { 번호: 부서 번호 } 로 돌려준다.
async function lockEmployed(client, ids) {
  await client.query('SELECT 1 FROM users WHERE id = ANY($1::bigint[]) ORDER BY id FOR SHARE', [ids]);
  const { rows } = await client.query(`SELECT u.id, u.department_id FROM users u WHERE u.id = ANY($1::bigint[]) AND ${employed('u')}`, [ids]);
  return new Map(rows.map((u) => [Number(u.id), u.department_id]));
}

const addEvent = (client, id, kind, actorId) => client.query(
  'INSERT INTO phone_memo_events(memo_id, kind, actor_id, created_at) VALUES ($1, $2, $3, clock_timestamp())', [id, kind, actorId]);

function readPhone(raw) {
  const phone = raw.trim();
  const digits = phone.replaceAll('-', '').length;
  const [min, max] = PHONE_DIGITS;
  if (!/^[0-9-]+$/.test(phone) || phone.length > PHONE_MAX || digits < min || digits > max) {
    fail(400, `다시 걸 번호는 숫자와 - 만 적어 주세요. 숫자는 ${min}~${max}개입니다.`);
  }
  return phone;
}

// 'YYYY-MM-DDTHH:MM'(한국 시간) → Date. 비었으면 null.
function readCallBy(raw) {
  if (raw === '') return null;
  const [day, time, ...rest] = raw.split('T');
  if (rest.length || !isDay(day) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time ?? '')) fail(400, '언제까지 다시 걸지는 실제로 있는 날짜와 시각으로 적어 주세요.');
  return new Date(`${day}T${time}:00+09:00`);
}

// 적고 번호를 돌려준다. 같은 사람이 같은 submit_key 를 또 보내면 다른 것은 보지 않고 처음 저장한 것의 번호다.
export async function createMemo(pool, { values, req }) {
  const me = req.user.id;
  if (!isKey(values.submit_key)) fail(400, '화면의 확인 값이 없습니다. 내용을 확인하고 다시 눌러 주세요.', { fresh: true });
  const saved = async () => {
    const { rows: [found] } = await pool.query('SELECT id, created_by::int AS created_by FROM phone_memos WHERE submit_key = $1', [values.submit_key]);
    if (!found) return null;
    return found.created_by === me ? found.id : fail(409, '이 화면의 확인 값은 이미 쓰였습니다. 내용을 확인하고 다시 눌러 주세요.', { fresh: true });
  };
  const before = await saved();
  if (before !== null) return before;

  const [to, backup] = [values.to_id, values.backup_id].map((v) => (isId(v) ? Number(v) : 0));
  if (to === me) fail(400, '나에게는 적을 수 없습니다. 받을 사람을 다시 골라 주세요.');
  if (to === backup) fail(400, '대신 챙길 사람은 받을 사람과 다른 사람이어야 합니다.');
  const caller = readText(values.caller, { name: '전화한 사람', max: CALLER_MAX });
  const phone = readPhone(values.phone);
  const about = readText(values.about, { name: '무슨 일로', max: ABOUT_MAX, lines: true });
  const callBy = readCallBy(values.call_by);

  try {
    return await withTransaction(pool, async (client) => {
      const working = await lockEmployed(client, [to, backup, me]);
      if (!working.has(me)) fail(403, '재직 중인 사람만 적을 수 있습니다.');   // 로그인을 확인한 뒤에 퇴사 처리됐다
      if (!working.has(to)) fail(400, '받을 사람을 다시 골라 주세요. 재직자여야 합니다.');
      if (!working.has(backup) || working.get(backup) !== working.get(to)) fail(400, '대신 챙길 사람은 받을 사람과 같은 부서의 재직자로 골라 주세요.');
      const { rows: [{ now }] } = await client.query('SELECT clock_timestamp() AS now');
      if (callBy && (callBy <= now || callBy - now > CALL_BY_DAYS * 24 * 60 * MINUTE)) fail(400, `언제까지 다시 걸지는 지금부터 ${CALL_BY_DAYS}일 안의 때로 적어 주세요.`);
      const { rows: [{ id }] } = await client.query(
        `INSERT INTO phone_memos(to_id, backup_id, caller, phone, about, call_by, created_by, created_at, submit_key)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`, [to, backup, caller, phone, about, callBy, me, now, values.submit_key]);
      await addEvent(client, id, 'write', me);
      await record(client, req, { action: 'memo.create', resourceType: 'memo', resourceId: id });
      return id;
    });
  } catch (e) {
    // 같은 키가 동시에 왔다. UNIQUE 가 하나만 받았다.
    if (e.code === '23505' && e.constraint === 'phone_memos_submit_key_key') return saved();
    throw e;
  }
}

// 메모 하나에 ACTIONS 의 일을 한다. 차례대로: 볼 수 없으면 404, 지금 상태에서 안 되면 409, 할 수 없는 사람이면 403, 옛 화면이면 409.
// 줄을 잠그고 나서 다시 읽는다. 기다리는 사이에 바뀌었으면 (그래서 더는 볼 수 없게 됐어도) 409 다.
export async function changeMemo(pool, { id, kind, values, req }) {
  const action = ACTIONS[kind];
  const me = req.user.id;
  const before = isId(id) ? await findMemo(pool, id) : undefined;
  if (!before) fail(404, '없는 메모입니다.');
  if (!canSee(me, before)) {
    if (sawBefore(me, before, values.rev)) fail(409, '저장하지 않았습니다. 받을 사람이 그 사이에 확인했습니다. 이제 받을 사람이 챙깁니다.');
    fail(404, '없는 메모입니다.', { hidden: true });
  }
  await withTransaction(pool, async (client) => {
    await client.query('SELECT 1 FROM phone_memos WHERE id = $1 FOR UPDATE', [id]);
    const working = await lockEmployed(client, [before.to_id, before.backup_id, me]);
    if (!working.has(me)) fail(404, '없는 메모입니다.', { hidden: true });   // 로그인을 확인한 뒤에 퇴사 처리됐다
    const m = await findMemo(client, id);
    const why = action.whyNot(m);
    if (why) fail(409, why);
    if (m.rev !== before.rev) fail(409, CHANGED);
    if (!action.can(me, m)) fail(403, action.only);
    if (values.rev !== String(m.rev)) fail(409, CHANGED);
    // 받을 사람이 걸었다고 적으면 본 것이기도 하다. 대신 챙길 사람이 적은 것은 받을 사람이 본 것이 아니다.
    await client.query(
      `UPDATE phone_memos SET status = CASE WHEN $2::text = 'seen' THEN status ELSE $2::text END, rev = rev + 1,
              tries = tries + CASE WHEN $2::text = 'tried' THEN 1 ELSE 0 END,
              last_try_at = CASE WHEN $2::text = 'tried' THEN clock_timestamp() ELSE last_try_at END,
              seen_at = CASE WHEN $2::text IN ('seen', 'tried', 'done') AND to_id = $3 THEN coalesce(seen_at, clock_timestamp()) ELSE seen_at END,
              closed_at = CASE WHEN $2::text IN ('done', 'drop') THEN clock_timestamp() END WHERE id = $1`, [id, kind, me]);
    await addEvent(client, id, kind, me);
    await record(client, req, { action: 'memo.event', resourceType: 'memo', resourceId: id, detail: { kind } });
  });
}
