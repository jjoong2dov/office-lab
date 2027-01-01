// 회사로 온 택배 (74편): parcels, parcel_events 를 읽고 바꾸는 일은 이 파일에만 둔다 (연습 자료를 넣는 sample-parcels.js 만 빼고).
// 대신 가져간 것(held)과 본인이 받은 것(done)은 다르다. 대신 가져간 사람은 끝낼 수 없고, 받을 사람만 '받았음' 으로 끝낸다.
// 누가 무엇을 할 수 있는지는 policy.js 가 정한다. 기록(audit_events)에 이름, 둔 곳, 까닭은 넣지 않는다. 업무 오류는 TaskError 다.
// 잠그는 순서는 늘 택배 → 사용자(번호 순서)다. 날짜는 한국 날짜, 'YYYY-MM-DD' 글자다.
import { isDay } from './approval-delegation.js';
import { addDays } from './attendance.js';
import { record } from './audit.js';
import { daysUntil } from './contracts.js';
import { readTx, withTransaction } from './db.js';
import { employed } from './employed.js';
import { isOff, mustBeOn } from './features.js';
import { countInto } from './menu-counts.js';
import { isKey } from './orders.js';
import { canGetParcel, canManageParcels, canMoveParcel, canPutBackParcel, canSeeParcel, canTakeParcel } from './policy.js';
import { todayInSeoul } from './stock.js';
import { TaskError, readText } from './tasks.js';

export const PLACE_MAX = 60;
export const REASON_MAX = 200;
export const BACK_DAYS = 7;   // 도착한 날을 며칠 전까지 적을 수 있나
export const OLD_DAYS = 7;    // 도착한 지 이만큼을 넘기면(그다음 날부터) 오래 있음. 위의 것과 숫자만 같고 다른 규칙이다

export const KINDS = { parcel: '택배', mail: '우편', registered: '등기' };

// fresh 면 화면을 새 submit_key 로 다시 그린다.
const fail = (status, message, more = {}) => { throw Object.assign(new TaskError(status, message), more); };
const isId = (v) => /^\d{1,15}$/.test(String(v));

// ── 규칙 ─────────────────────────────────────
// 오래 있는가. DB 도 시계도 쓰지 않는다. 알릴 뿐 아무것도 하지 않는다.
export const isOld = (parcel, today) => parcel.status === 'here' && daysUntil(today, parcel.arrived_on) > OLD_DAYS;

// 하는 일마다: 어느 상태에서(from), 누가(can. 아니면 only 로 403), 무엇이 바뀌는가(set), 무엇을 적는가(text).
// needsOwner 면 받을 사람이 재직 중일 때만 된다. 퇴사했으면 아무도 할 수 없는 일이라 409 다.
export const ACTIONS = {
  take: {
    from: 'here', needsOwner: true, can: canTakeParcel, only: '받을 사람과, 받을 사람과 같은 부서인 사람만 가져갈 수 있습니다.',
    set: (p, me) => (Number(p.owner_id) === me.id ? { status: 'done' } : { status: 'held', holder: me.id }),
  },
  got: {
    from: 'held', needsOwner: true, can: canGetParcel, only: '‘받았음’ 은 받을 사람만 누를 수 있습니다. 대신 가져간 사람은 끝낼 수 없습니다.',
    set: () => ({ status: 'done' }),
  },
  putback: {
    from: 'held', can: canPutBackParcel, only: '다시 두는 것은 가져간 사람만 할 수 있습니다.',
    text: 'place', set: () => ({ status: 'here' }),
  },
  move: {
    from: 'here', can: canMoveParcel, only: '옮긴 곳은 적은 사람, 받을 사람, 경영지원팀만 적을 수 있습니다.',
    text: 'place', set: () => ({ status: 'here' }),
  },
  back: {
    from: 'here', can: canManageParcels, only: '돌려보내는 것은 경영지원팀만 할 수 있습니다.',
    text: 'reason', set: () => ({ status: 'back' }),
  },
};
const TEXTS = { place: { name: '둔 곳', max: PLACE_MAX }, reason: { name: '까닭', max: REASON_MAX } };

const possible = (kind, p) => p.status === ACTIONS[kind].from && !(ACTIONS[kind].needsOwner && p.owner_left);

// 화면에 단추를 보일까. 저장할 때와 같은 조건이다.
export const canDo = (kind, user, parcel) => possible(kind, parcel) && ACTIONS[kind].can(user, parcel);

// 지금 상태에서 왜 안 되는지. 누가 가져갔는지를 여기서 알려 준다.
function whyNot(kind, p) {
  if (p.status === 'done') return `${p.owner_name} 님이 이미 받았습니다.`;
  if (p.status === 'back') return '이미 돌려보냈습니다.';
  if (p.status !== ACTIONS[kind].from) {
    return p.status === 'held' ? `${p.holder_name} 님이 이미 가져갔습니다.` : '아직 아무도 가져가지 않았습니다. 둔 곳에 있습니다.';
  }
  return p.status === 'held' ? '받을 사람이 퇴사했습니다. 가지고 있는 사람이 다시 두면 경영지원팀이 돌려보냅니다.'
    : '받을 사람이 퇴사해 아무도 가져갈 수 없습니다. 경영지원팀이 돌려보냅니다.';
}

// ── 읽기 ─────────────────────────────────────
// 부서는 지금 부서다. taken_at 은 마지막으로 가져간 때, ended_at 은 끝난 때(안 끝났으면 null).
const VIEW = `SELECT * FROM (
  SELECT p.id, p.kind, p.place, to_char(p.arrived_on, 'YYYY-MM-DD') AS arrived_on, p.status, p.rev, p.created_by, p.created_at,
         p.owner_id, o.display_name AS owner_name, o.title AS owner_title, o.department_id AS owner_department_id, d.name AS owner_department, o.status = 'left' AS owner_left,
         p.holder_id, h.display_name AS holder_name, h.title AS holder_title, h.status = 'left' AS holder_left,
         ARRAY(SELECT e.actor_id FROM parcel_events e WHERE e.parcel_id = p.id AND e.kind = 'take') AS taker_ids,
         (SELECT max(e.created_at) FROM parcel_events e WHERE e.parcel_id = p.id AND e.kind = 'take') AS taken_at,
         CASE WHEN p.status IN ('done', 'back') THEN (SELECT max(e.created_at) FROM parcel_events e WHERE e.parcel_id = p.id) END AS ended_at
    FROM parcels p JOIN users o ON o.id = p.owner_id JOIN departments d ON d.id = o.department_id LEFT JOIN users h ON h.id = p.holder_id) v`;
const OPEN = `v.status IN ('here', 'held')`;
const OLDEST = 'ORDER BY v.arrived_on, v.id';

// 내가 받을 것 (목록과 홈)
export const listMyParcels = async (db, user) => (await db.query(`${VIEW} WHERE v.owner_id = $1 AND ${OPEN} ${OLDEST}`, [user.id])).rows;

// 목록 한 칸: mine 내가 받을 것, team 우리 부서에 온 것(내 것 빼고, here 만), all 안 끝난 모든 것. all 을 봐도 되는지는 부르기 전에 canManageParcels 로 본다.
export async function listParcels(pool, user, box) {
  return readTx(pool, async (db) => {
    const today = await todayInSeoul(db);
    if (box === 'mine') return { today, parcels: await listMyParcels(db, user) };
    const { rows } = box === 'team'
      ? await db.query(`${VIEW} WHERE v.owner_department_id = $1 AND v.owner_id <> $2 AND v.status = 'here' ${OLDEST}`, [user.departmentId, user.id])
      : await db.query(`${VIEW} WHERE ${OPEN} ${OLDEST}`);
    return { today, parcels: rows };
  });
}

const findParcel = async (db, id) => (await db.query(`${VIEW} WHERE v.id = $1`, [id])).rows[0];

// 한 건과 이력. 없거나 볼 수 없으면 null.
export async function loadParcel(pool, user, id) {
  if (!isId(id)) return null;
  return readTx(pool, async (db) => {
    const parcel = await findParcel(db, id);
    if (!canSeeParcel(user, parcel)) return null;
    const { rows: events } = await db.query(
      `SELECT e.id, e.kind, e.place, e.reason, e.actor_id, e.created_at, u.display_name AS actor, u.title AS actor_title
         FROM parcel_events e JOIN users u ON u.id = e.actor_id WHERE e.parcel_id = $1 ORDER BY e.id`, [id]);
    return { parcel, events, today: await todayInSeoul(db) };
  });
}

// 받을 사람으로 고를 수 있는 사람: 재직자. 자기도 들어 있다.
export async function ownerChoices(db) {
  return (await db.query(
    `SELECT u.id, u.display_name, u.title, d.name AS department_name FROM users u JOIN departments d ON d.id = u.department_id
      WHERE ${employed('u')} ORDER BY d.id, u.display_name, u.id`)).rows;
}

// 메뉴의 숫자: 내가 받을 here 와 held
export function withParcels(pool) {
  return async (req, res, next) => {
    if (req.user && !isOff(req.featuresOff, 'parcels')) {
      await countInto(pool, req, 'parcels', async (db) => (await db.query(
        `SELECT count(*)::int AS n FROM parcels WHERE owner_id = $1 AND status IN ('here', 'held')`, [req.user.id])).rows[0].n);
    }
    next();
  };
}

// ── 쓰기 ─────────────────────────────────────
// 저장이 끝날 때까지 퇴사나 부서 이동과 섞이지 않게 사용자 줄을 잠근다. 서로 물리지 않게 번호 순서다.
const lockUsers = (client, ids) => client.query('SELECT 1 FROM users WHERE id = ANY($1::bigint[]) ORDER BY id FOR SHARE', [ids]);

const isEmployed = async (client, id) => (await client.query(`SELECT 1 FROM users u WHERE u.id = $1 AND ${employed('u')}`, [id])).rowCount > 0;

const addEvent = (client, { id, kind, place = null, reason = null, actorId }) => client.query(
  'INSERT INTO parcel_events(parcel_id, kind, place, reason, actor_id, created_at) VALUES ($1, $2, $3, $4, $5, clock_timestamp())',
  [id, kind, place, reason, actorId]);

// 도착한 것을 적고 번호를 돌려준다. 같은 사람이 같은 submit_key 를 또 보내면 내용이 달라도 처음 저장한 것의 번호다.
export async function createParcel(pool, { values, req }) {
  const me = req.user.id;
  if (!isKey(values.submit_key)) fail(400, '화면의 확인 값이 없습니다. 내용을 확인하고 다시 눌러 주세요.', { fresh: true });
  const saved = async () => {
    const { rows: [found] } = await pool.query('SELECT id, created_by FROM parcels WHERE submit_key = $1', [values.submit_key]);
    if (!found) return null;
    return Number(found.created_by) === me ? found.id : fail(409, '이 화면의 확인 값은 이미 쓰였습니다. 내용을 확인하고 다시 눌러 주세요.', { fresh: true });
  };
  const before = await saved();
  if (before !== null) return before;

  const noOwner = () => fail(400, '받을 사람을 다시 골라 주세요. 재직자여야 합니다.');
  if (!isId(values.owner_id)) noOwner();
  if (!Object.hasOwn(KINDS, values.kind)) fail(400, '종류를 골라 주세요.');
  const place = readText(values.place, TEXTS.place);
  if (!isDay(values.arrived_on)) fail(400, '도착한 날은 실제로 있는 날로 적어 주세요.');

  try {
    return await withTransaction(pool, async (client) => {
      await mustBeOn(client, 'parcels');
      const today = await todayInSeoul(client);
      const first = addDays(today, -BACK_DAYS);
      if (values.arrived_on > today || values.arrived_on < first) fail(400, `도착한 날은 ${first}부터 오늘(${today})까지로 적어 주세요.`);
      await lockUsers(client, [values.owner_id, me]);
      if (!await isEmployed(client, values.owner_id)) noOwner();
      if (!await isEmployed(client, me)) fail(403, '재직 중인 사람만 적을 수 있습니다.');   // 로그인을 확인한 뒤에 퇴사 처리됐다
      const { rows: [{ id }] } = await client.query(
        `INSERT INTO parcels(owner_id, kind, place, arrived_on, created_by, created_at, submit_key)
         VALUES ($1, $2, $3, $4::date, $5, clock_timestamp(), $6) RETURNING id`, [values.owner_id, values.kind, place, values.arrived_on, me, values.submit_key]);
      await addEvent(client, { id, kind: 'arrive', place, actorId: me });
      await record(client, req, { action: 'parcel.create', resourceType: 'parcel', resourceId: id });
      return id;
    });
  } catch (e) {
    // 같은 키가 동시에 왔다. UNIQUE 가 하나만 받았다.
    if (e.code === '23505' && e.constraint === 'parcels_submit_key_key') return saved();
    throw e;
  }
}

// 잠근 뒤에 다시 읽은 나. 기다리는 사이에 부서가 바뀌었을 수 있다. 퇴사 처리됐으면 undefined.
const meNow = async (client, id) => (await client.query(
  `SELECT u.id::int AS id, u.department_id AS "departmentId", d.name AS "departmentName"
     FROM users u JOIN departments d ON d.id = u.department_id WHERE u.id = $1 AND ${employed('u')}`, [id])).rows[0];

// 택배 하나에 ACTIONS 의 일을 한다. 차례대로: 볼 수 없으면 404, 지금 상태에서 안 되면 409, 할 수 없는 사람이면 403, 옛 화면이면 409, 틀린 값이면 400.
// 줄을 잠그고 나서 다시 읽는다. 동시에 와도 뒤에 온 것은 앞의 결과를 보고 거절된다.
// 한 뒤에도 이 사람이 볼 수 있는지를 돌려준다 (부서를 옮긴 사람이 다시 두면 더는 볼 수 없다).
export async function changeParcel(pool, { id, kind, values, req }) {
  const action = ACTIONS[kind];
  const missing = () => fail(404, '없는 택배입니다.');
  const before = isId(id) ? await findParcel(pool, id) : undefined;
  if (!before) missing();
  if (!canSeeParcel(req.user, before)) fail(404, '없는 택배입니다.', { hidden: true });
  return withTransaction(pool, async (client) => {
    await client.query('SELECT 1 FROM parcels WHERE id = $1 FOR UPDATE', [id]);
    await lockUsers(client, [before.owner_id, req.user.id]);
    const [p, me] = [await findParcel(client, id), await meNow(client, req.user.id)];
    // 누를 때는 보이던 것을 기다리는 사이에 다른 사람이 끝냈으면, 이제 볼 수 없는 사람에게도 404 가 아니라 누가 가져갔는지 409 로 답한다.
    if (!canSeeParcel(me, { ...p, status: before.status })) fail(404, '없는 택배입니다.', { hidden: true });
    if (!possible(kind, p)) fail(409, whyNot(kind, p));
    if (!action.can(me, p)) fail(403, action.only);
    if (values.rev !== String(p.rev)) fail(409, '저장하지 않았습니다. 이 화면을 연 뒤에 바뀐 것이 있습니다. 아래의 지금 상태를 확인하고 다시 눌러 주세요.');
    const text = action.text ? { [action.text]: readText(values[action.text], TEXTS[action.text]) } : {};
    const { status, holder = null } = action.set(p, me);
    await client.query('UPDATE parcels SET status = $2, holder_id = $3, place = coalesce($4, place), rev = rev + 1 WHERE id = $1', [id, status, holder, text.place ?? null]);
    await addEvent(client, { id, kind, ...text, actorId: me.id });
    await record(client, req, { action: 'parcel.event', resourceType: 'parcel', resourceId: id, detail: { kind } });
    return canSeeParcel(me, await findParcel(client, id));
  });
}
