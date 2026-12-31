// 방문 손님 (85편): visits, visit_purges 를 읽고 바꾸는 일은 이 파일에만 둔다 (연습 자료를 넣는 sample-visits.js 만 빼고).
// 나간 확인이 빠졌는지는 isMissing, 지울 때가 됐는지는 isExpired 하나가 정한다. 목록, 홈, 메뉴의 숫자, 저장이 같이 쓴다.
// 앱은 손님이 어디 있는지 모른다. 나간 때를 모르면 모른다고 적고, 지어내지 않는다.
// 누가 보고 누를 수 있는지는 policy.js 가 정한다. 기록(audit_events)에 손님 이름과 소속은 넣지 않는다. 업무 오류는 TaskError 다.
// 잠그는 순서는 늘 방문(번호 순서) → 사용자(번호 순서)다. 날은 한국 날짜, 'YYYY-MM-DD' 글자다. 시각은 DB 시계다.
import { isDay } from './approval-delegation.js';
import { addDays } from './attendance.js';
import { record } from './audit.js';
import { readTx, withTransaction } from './db.js';
import { employed } from './employed.js';
import { countInto } from './menu-counts.js';
import { isKey } from './orders.js';
import { canCancelVisit, canManageVisits, canReadVisit, canReceiveVisit } from './policy.js';
import { TaskError, readText } from './tasks.js';

export const KEEP_DAYS = 90;    // 기준이 되는 날부터 이만큼이 지나면(그다음 날부터) 지울 때가 된 기록이다. 화면의 글도 여기서 온다
export const PLAN_DAYS = 60;    // 오기로 한 날은 오늘부터 이만큼 안
export const VISITOR_MAX = 30;
export const COMPANY_MAX = 30;
const RECENT_PURGES = 10;

// fresh 면 화면을 새 submit_key 로 다시 그린다. hidden 이면 있지만 볼 수 없는 것이다.
const fail = (status, message, more = {}) => { throw Object.assign(new TaskError(status, message), more); };
const isId = (v) => /^\d{1,15}$/.test(String(v));
const isTime = (v) => /^([01]\d|2[0-3]):[0-5]\d$/.test(v);

// ── 규칙 ─────────────────────────────────────
// 지울 때가 됐나. 날은 모두 'YYYY-MM-DD' 글자이고 left_on 은 나간 때를 모르면 null 이다. DB 도 시계도 쓰지 않는다.
// in 은 언제나 아니다. 나간 확인이 먼저다.
export function isExpired({ status, planned_on, left_on, closed_on }, today) {
  const from = { out: left_on ?? closed_on, cancel: closed_on, planned: planned_on }[status];
  return Boolean(from) && (Date.parse(today) - Date.parse(from)) / 86400000 > KEEP_DAYS;
}

// 나간 확인이 빠졌나: 온 날이 지났는데 아직 in 이다. 오늘 온 것은 아니다.
export const isMissing = (v) => v.status === 'in' && v.arrived_on < v.today;
// 오기로 한 날이 지났는데 왔다고도 취소했다고도 적지 않았나
export const isNoShow = (v) => v.status === 'planned' && v.planned_on < v.today;
export const isToday = (v) => (v.status === 'planned' ? v.planned_on === v.today : v.arrived_on === v.today);
// 예정 없이 와서 바로 적은 것인가
export const isWalkin = (v) => v.arrived_at !== null && Number(v.arrived_at) === Number(v.created_at);

// 하는 일마다: 지금 상태에서 왜 안 되는지(whyNot. 되면 ''. 아니면 409), 누가(can. 아니면 only 로 403), 무엇을 바꾸는지(save).
const ended = (v) => ({ out: '이미 나간 것을 확인한 방문입니다.', cancel: '이미 취소한 방문입니다.' }[v.status] ?? '');
export const ACTIONS = {
  in: {
    whyNot: (v) => ended(v) || (v.status === 'in' ? '이미 왔다고 적은 방문입니다.'
      : v.planned_on === v.today ? '' : '‘왔음’ 은 오기로 한 그날에만 누를 수 있습니다. 다른 날에 왔으면 경영지원팀이 ‘지금 옴’ 으로 새로 적습니다.'),
    can: canReceiveVisit, only: '‘왔음’ 은 만날 사람과 경영지원팀만 누를 수 있습니다.',
    save: (client, v, values, me) => client.query(
      `UPDATE visits SET status = 'in', arrived_at = clock_timestamp(), arrived_by = $2, rev = rev + 1 WHERE id = $1`, [v.id, me.id]),
  },
  out: {
    whyNot: (v) => ended(v) || (v.status === 'planned' ? '아직 왔다고 적지 않은 방문입니다.' : ''),
    can: canReceiveVisit, only: '‘나감’ 은 만날 사람과 경영지원팀만 누를 수 있습니다.',
    async save(client, v, values, me) {
      const { at, unknown } = readLeft(v, values);
      // 화면의 때는 분까지다. 온 것과 같은 분이면 온 때보다 앞서지 않게 맞춘다.
      await client.query(
        `UPDATE visits SET status = 'out', left_unknown = $2, left_at = CASE WHEN NOT $2 THEN greatest(coalesce($3::timestamptz, clock_timestamp()), arrived_at) END,
                closed_at = clock_timestamp(), closed_by = $4, rev = rev + 1 WHERE id = $1`, [v.id, unknown, at, me.id]);
    },
  },
  cancel: {
    whyNot: (v) => ended(v) || (v.status === 'in' ? '이미 온 손님입니다. 취소할 수 없습니다.' : ''),
    can: canCancelVisit, only: '취소는 적은 사람, 만날 사람, 경영지원팀만 할 수 있습니다.',
    save: (client, v, values, me) => client.query(
      `UPDATE visits SET status = 'cancel', closed_at = clock_timestamp(), closed_by = $2, rev = rev + 1 WHERE id = $1`, [v.id, me.id]),
  },
};
// 화면에 칸을 보일까. 저장할 때와 같은 조건이다.
export const canDo = (kind, user, v) => ACTIONS[kind].whyNot(v) === '' && ACTIONS[kind].can(user, v);

// 나간 때. { at: 적은 때나 null(지금), unknown }
function readLeft(v, { left_at: raw, unknown }) {
  if (!['', '1'].includes(unknown)) fail(400, '나간 때를 모르는지는 화면의 단추로 적어 주세요.');
  if (unknown === '1') return raw === '' ? { at: null, unknown: true } : fail(400, '나간 때와 ‘모름’ 을 함께 보낼 수 없습니다. 하나만 적어 주세요.');
  if (raw === '') return isMissing(v) ? fail(400, '온 날이 지났습니다. 만날 사람에게 물어보고 나간 때를 적거나, 모르면 ‘모름’ 을 눌러 주세요.') : { at: null, unknown: false };
  const [day, time, ...rest] = raw.split('T');
  if (rest.length || !isDay(day) || !isTime(time ?? '')) fail(400, '나간 때는 실제로 있는 날짜와 시각으로 적어 주세요.');
  const at = new Date(`${day}T${time}:00+09:00`);
  if (at < Math.floor(v.arrived_at / 60000) * 60000) fail(400, '나간 때가 온 때보다 앞섭니다.');
  if (at > v.now) fail(400, '아직 오지 않은 때는 적을 수 없습니다.');
  return { at, unknown: false };
}

// ── 읽기 ─────────────────────────────────────
// today 와 now 는 그 문장을 시작한 때의 DB 시계다. 한 목록의 줄은 모두 같은 오늘을 본다.
const seoulDay = (at) => `to_char(${at} AT TIME ZONE 'Asia/Seoul', 'YYYY-MM-DD')`;
const VIEW = `
  SELECT v.id, v.visitor, v.company, to_char(v.planned_on, 'YYYY-MM-DD') AS planned_on, to_char(v.planned_time, 'HH24:MI') AS planned_time,
         v.status, v.arrived_at, v.left_at, v.left_unknown, v.closed_at, v.rev, v.created_at, statement_timestamp() AS now, ${seoulDay('statement_timestamp()')} AS today,
         ${seoulDay('v.arrived_at')} AS arrived_on, ${seoulDay('v.left_at')} AS left_on, ${seoulDay('v.closed_at')} AS closed_on,
         v.host_id::int AS host_id, h.display_name AS host_name, h.title AS host_title, h.status = 'left' AS host_left,
         v.created_by::int AS created_by, w.display_name AS writer_name, w.title AS writer_title,
         a.display_name AS arrived_name, a.title AS arrived_title, c.display_name AS closed_name, c.title AS closed_title
    FROM visits v JOIN users h ON h.id = v.host_id JOIN users w ON w.id = v.created_by
    LEFT JOIN users a ON a.id = v.arrived_by LEFT JOIN users c ON c.id = v.closed_by`;

const findVisit = async (db, id) => (await db.query(`${VIEW} WHERE v.id = $1`, [id])).rows[0];
// 볼 수 있는 것만: 경영지원팀은 모두, 나머지는 만날 사람이거나 적은 사람인 것. policy.js 의 canReadVisit 과 같은 규칙이다.
const seenRows = async (db, user, where, order) => (await db.query(
  `${VIEW} WHERE ($1 OR v.host_id = $2 OR v.created_by = $2) AND ${where} ORDER BY ${order}`, [canManageVisits(user), user.id])).rows;

export const listMissing = async (db, user) => (await seenRows(db, user, `v.status = 'in'`, 'v.arrived_at, v.id')).filter(isMissing);

// 목록의 칸마다 무엇을 읽는지. all 은 경영지원팀에게만 부른다.
const BOX_ROWS = {
  today: async (db, user) => (await seenRows(db, user, `(v.planned_on = ${seoulDay('statement_timestamp()')}::date OR v.arrived_at > statement_timestamp() - interval '2 days')`,
    'v.planned_time NULLS LAST, v.id')).filter((v) => v.status !== 'cancel' && isToday(v)),
  missing: listMissing,
  later: async (db, user) => (await seenRows(db, user, `v.status = 'planned'`, 'v.planned_on, v.planned_time NULLS LAST, v.id')).filter((v) => !isToday(v)),
  all: (db, user) => seenRows(db, user, 'true', 'coalesce(v.arrived_at, v.planned_on::timestamp AT TIME ZONE \'Asia/Seoul\') DESC, v.id DESC'),
};
export const listVisits = (db, user, box) => BOX_ROWS[box](db, user);

// 홈에 나올 것: 만날 사람에게 오늘 올 것과 나간 확인이 빠진 것, 경영지원팀에게는 빠진 것 모두. 한 건이 두 번 나오지 않는다.
export async function listMyVisits(db, user) {
  const isHost = (v) => v.host_id === Number(user.id);
  return (await seenRows(db, user, `v.status IN ('planned', 'in')`, 'v.id'))
    .filter((v) => (v.status === 'planned' ? isHost(v) && isToday(v) : isMissing(v) && (isHost(v) || canManageVisits(user))));
}

// 메뉴의 숫자: 내가 볼 수 있는 것 가운데 나간 확인이 빠진 것
export function withVisits(pool) {
  return async (req, res, next) => {
    if (req.user) await countInto(pool, req, 'visits', async (db) => (await listMissing(db, req.user)).length);
    next();
  };
}

// 하나. 없거나 볼 수 없으면 null.
export async function loadVisit(db, user, id) {
  const visit = isId(id) ? await findVisit(db, id) : undefined;
  return visit && canReadVisit(user, visit) ? visit : null;
}

const listExpired = async (db) => (await db.query(`${VIEW} WHERE v.status <> 'in' ORDER BY v.id`)).rows.filter((v) => isExpired(v, v.today));
const idsOf = (rows) => rows.map((v) => v.id).join(',');

// 지울 때가 된 기록과, 그 번호를 이은 글자(지우는 양식의 ids), 앞서 지운 기록. 경영지원팀에게만 부른다.
export async function loadExpired(pool) {
  return readTx(pool, async (db) => {
    const visits = await listExpired(db);
    const { rows: purges } = await db.query(
      `SELECT p.id, p.count, p.created_at, u.display_name AS actor, u.title AS actor_title
         FROM visit_purges p JOIN users u ON u.id = p.actor_id ORDER BY p.id DESC LIMIT ${RECENT_PURGES}`);
    return { visits, ids: idsOf(visits), purges };
  });
}

// ── 쓰기 ─────────────────────────────────────
// 저장이 끝날 때까지 퇴사나 부서 이동과 섞이지 않게 잠그고, 그 가운데 재직자를 { 번호: { id, departmentName } } 로 돌려준다.
async function lockEmployed(client, ids) {
  await client.query('SELECT 1 FROM users WHERE id = ANY($1::bigint[]) ORDER BY id FOR SHARE', [ids]);
  const { rows } = await client.query(
    `SELECT u.id::int AS id, d.name AS "departmentName" FROM users u JOIN departments d ON d.id = u.department_id WHERE u.id = ANY($1::bigint[]) AND ${employed('u')}`, [ids]);
  return new Map(rows.map((u) => [u.id, u]));
}

const ONLY_WALKIN = '‘지금 옴’ 은 경영지원팀만 적을 수 있습니다. 오기로 한 손님이면 예정으로 적어 주세요.';

// 적고 번호를 돌려준다. 같은 사람이 같은 submit_key 를 또 보내면 다른 것은 보지 않고 처음 저장한 것의 번호다.
export async function createVisit(pool, { values, req }) {
  const me = Number(req.user.id);
  const saved = async () => {
    if (!isKey(values.submit_key)) return null;
    const { rows: [found] } = await pool.query('SELECT id, created_by::int AS created_by FROM visits WHERE submit_key = $1', [values.submit_key]);
    if (!found) return null;
    return found.created_by === me ? found.id : fail(409, '이 화면의 확인 값은 이미 쓰였습니다. 내용을 확인하고 다시 눌러 주세요.', { fresh: true });
  };
  const before = await saved();
  if (before !== null) return before;

  const walkin = values.walkin === '1';
  if (walkin && !canManageVisits(req.user)) fail(403, ONLY_WALKIN);
  if (!isKey(values.submit_key)) fail(400, '화면의 확인 값이 없습니다. 내용을 확인하고 다시 눌러 주세요.', { fresh: true });
  if (!['', '1'].includes(values.walkin)) fail(400, '‘지금 옴’ 은 화면의 칸으로 골라 주세요.');
  const visitor = readText(values.visitor, { name: '손님 이름', max: VISITOR_MAX });
  const company = values.company.trim() === '' ? '' : readText(values.company, { name: '소속', max: COMPANY_MAX });
  const host = isId(values.host_id) ? Number(values.host_id) : 0;
  if (!walkin) {
    if (!isDay(values.planned_on)) fail(400, '오기로 한 날은 실제로 있는 날로 적어 주세요.');
    if (values.planned_time !== '' && !isTime(values.planned_time)) fail(400, '오기로 한 때는 00:00 부터 23:59 까지로 적거나 비워 주세요.');
  }

  try {
    return await withTransaction(pool, async (client) => {
      const working = await lockEmployed(client, [me, host]);
      if (!working.has(me)) fail(403, '재직 중인 사람만 적을 수 있습니다.');   // 로그인을 확인한 뒤에 퇴사 처리됐다
      if (walkin && !canManageVisits(working.get(me))) fail(403, ONLY_WALKIN);
      if (!working.has(host)) fail(400, '만날 사람을 다시 골라 주세요. 재직자여야 합니다.');
      const { rows: [clock] } = await client.query(
        `SELECT t AS now, ${seoulDay('t')} AS today, to_char(t AT TIME ZONE 'Asia/Seoul', 'HH24:MI') AS time FROM (SELECT clock_timestamp() AS t) c`);
      if (!walkin && (values.planned_on < clock.today || values.planned_on > addDays(clock.today, PLAN_DAYS))) {
        fail(400, `오기로 한 날은 오늘(${clock.today})부터 ${PLAN_DAYS}일 안으로 적어 주세요.`);
      }
      const plan = walkin ? [clock.today, clock.time] : [values.planned_on, values.planned_time || null];
      const { rows: [{ id }] } = await client.query(
        `INSERT INTO visits(visitor, company, host_id, planned_on, planned_time, status, arrived_at, arrived_by, created_by, created_at, submit_key)
         VALUES ($1, $2, $3, $4::date, $5::time, $6, $7, $8, $9, $10, $11) RETURNING id`,
        [visitor, company, host, ...plan, ...(walkin ? ['in', clock.now, me] : ['planned', null, null]), me, clock.now, values.submit_key]);
      await record(client, req, { action: 'visit.create', resourceType: 'visit', resourceId: id });
      return id;
    });
  } catch (e) {
    // 같은 키가 동시에 왔다. UNIQUE 가 하나만 받았다.
    if (e.code === '23505' && e.constraint === 'visits_submit_key_key') return saved();
    throw e;
  }
}

// 방문 하나에 ACTIONS 의 일을 한다. 줄을 잠그고 나서 읽으므로, 동시에 와도 뒤에 온 것은 앞의 결과를 보고 거절된다.
// 차례대로: 볼 수 없으면 404, 지금 상태에서 안 되면 409, 할 수 없는 사람이면 403, 옛 화면이면 409, 적은 것이 틀리면 400.
export async function changeVisit(pool, { id, kind, values, req }) {
  const action = ACTIONS[kind];
  await withTransaction(pool, async (client) => {
    const { rowCount } = isId(id) ? await client.query('SELECT 1 FROM visits WHERE id = $1 FOR UPDATE', [id]) : { rowCount: 0 };
    if (rowCount === 0) fail(404, '없는 방문입니다.');
    const me = (await lockEmployed(client, [req.user.id])).get(Number(req.user.id));
    const v = await findVisit(client, id);
    if (!me || !canReadVisit(me, v)) fail(404, '없는 방문입니다.', { hidden: true });
    const why = action.whyNot(v);
    if (why) fail(409, why);
    if (!action.can(me, v)) fail(403, action.only);
    if (values.rev !== String(v.rev)) fail(409, '저장하지 않았습니다. 이 화면을 연 뒤에 바뀐 것이 있습니다. 지금 상태를 확인하고 다시 눌러 주세요.');
    await action.save(client, v, values, me);
    await record(client, req, { action: 'visit.event', resourceType: 'visit', resourceId: v.id, detail: { kind } });
  });
}

// 지울 때가 된 기록을 지운다. ids 는 누르기 전에 본 것이다. 지금 지울 것과 하나라도 다르면 아무것도 지우지 않는다.
export async function purgeExpired(pool, { ids, req }) {
  const only = '방문 기록은 경영지원팀만 지울 수 있습니다.';
  if (!canManageVisits(req.user)) fail(403, only);
  await withTransaction(pool, async (client) => {
    // 먼저 잠그고 다시 읽는다. 기다리는 사이에 다른 사람이 지웠거나 바꾼 것은 다시 읽을 때 빠진다.
    await client.query('SELECT 1 FROM visits WHERE id = ANY($1::bigint[]) ORDER BY id FOR UPDATE', [(await listExpired(client)).map((v) => v.id)]);
    const me = (await lockEmployed(client, [req.user.id])).get(Number(req.user.id));
    if (!canManageVisits(me)) fail(403, only);
    const now = await listExpired(client);
    if (now.length === 0) fail(409, '지금은 지울 때가 된 기록이 없습니다. 아무것도 지우지 않았습니다.');
    const changed = () => fail(409, '지우지 않았습니다. 화면을 연 뒤에 지울 것이 달라졌습니다. 아래가 지금 지울 것입니다. 다시 보고 눌러 주세요.');
    if (ids !== idsOf(now)) changed();
    const { rowCount: count } = await client.query('DELETE FROM visits WHERE id = ANY($1::bigint[])', [now.map((v) => v.id)]);
    if (count !== now.length) changed();
    await client.query('INSERT INTO visit_purges(count, before_day, actor_id, created_at) VALUES ($1, $2::date, $3, clock_timestamp())', [count, addDays(now[0].today, -KEEP_DAYS), me.id]);
    await record(client, req, { action: 'visit.purge', resourceType: 'visit', detail: { count } });
  });
}
