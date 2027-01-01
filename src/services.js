// 유료 프로그램의 자리 (89편): services, service_seats, service_events 를 읽고 바꾸는 일은 이 파일에만 둔다 (연습 자료를 넣는 sample-services.js 만 빼고).
// 왜 다시 볼 자리인지는 seatReason 하나가 정한다. 화면, 홈, 저장이 같이 쓴다. 답이 없는 것은 안 쓴다는 뜻이 아니다.
// 앱은 실제로 썼는지 모르고, 그 프로그램의 계정이나 요금을 바꾸지 않는다. 저절로 거두지도 않는다.
// 누가 보고 누를 수 있는지는 policy.js 가 정한다. 기록(audit_events)에 이름, 값, 까닭은 넣지 않는다. 업무 오류는 TaskError 다.
// 잠그는 순서는 늘 프로그램 → 사용자다. 날은 한국 날짜, 'YYYY-MM-DD' 글자다. 시각은 DB 시계다.
import { isDay } from './approval-delegation.js';
import { addDays } from './attendance.js';
import { record } from './audit.js';
import { readTx, withTransaction } from './db.js';
import { employed } from './employed.js';
import { UNKNOWN, countInto } from './menu-counts.js';
import { isKey } from './orders.js';
import { canManageServices, serviceOwnerOk } from './policy.js';
import { todayInSeoul } from './stock.js';
import { TaskError, readText } from './tasks.js';

export const IDLE_DAYS = 90;    // 마지막으로 쓴 날부터 이만큼을 넘으면(91일째부터) 오래 안 씀
export const KEEP_DAYS = 30;    // '그대로 둠' 이 가는 날. 적은 날을 넣어 센다
export const NAME_MAX = 40;
export const SEATS_MAX = 500;
export const PRICE_MAX = 1000000;
export const REASON_MAX = 100;

// fresh 면 화면을 새 submit_key 로 다시 그린다. hidden 이면 있지만 볼 수 없는 것이다.
const fail = (status, message, more = {}) => { throw Object.assign(new TaskError(status, message), more); };
const isId = (v) => /^\d{1,15}$/.test(String(v));
export const won = (n) => `${Number(n).toLocaleString('ko-KR')}원`;

// ── 규칙 (DB 도 시계도 쓰지 않는다) ─────────────────────
export const daysSince = (day, today) => (Date.parse(today) - Date.parse(day)) / 86400000;

// 이 자리를 왜 다시 봐야 하나: 'left'(퇴사한 사람), 'idle'(오래 안 씀), null. 퇴사가 먼저라 한 자리는 한 번만 센다.
export function seatReason({ has_left: hasLeft, last_used_on: lastUsedOn, never_used: neverUsed, assigned_on: assignedOn, answered }, today) {
  if (hasLeft) return 'left';
  if (!answered) return null;
  const from = neverUsed ? assignedOn : lastUsedOn;
  return from !== null && daysSince(from, today) > IDLE_DAYS ? 'idle' : null;
}

// '그대로 둠' 이 아직 가는가. 적을 때 본 까닭과 지금 까닭이 다르면(오래 안 씀 → 퇴사) 쓰지 않는다.
const isKept = (seat, why, today) => why !== null && seat.kept_why === why && seat.kept_until >= today;

// 프로그램 하나를 센다. 빈자리는 산 자리에서 준 자리를 뺀 수다. '그대로 둠' 도 세고 돈에서도 빼지 않는다.
function countSeats(service, seats) {
  const of = (why) => seats.filter((s) => s.why === why).length;
  const counts = { given: seats.length, left: of('left'), idle: of('idle'), empty: service.seats - seats.length };
  const review = counts.left + counts.idle + counts.empty;
  return { ...counts, review, cost: review * service.seat_price, unanswered: seats.filter((s) => !s.has_left && !s.answered).length };
}

// ── 읽기 ─────────────────────────────────────
// owner_gone: 맡은 사람이 퇴사했거나 경영지원팀이 아니다. 그러면 그 사람 홈에 갈 것이 경영지원팀 모두에게 간다.
const SERVICES = `
  SELECT v.id, v.name, v.seats, v.seat_price::int AS seat_price, v.owner_id::int AS owner_id, to_char(v.changeable_on, 'YYYY-MM-DD') AS changeable_on,
         v.asked_at, v.rev, v.created_at, o.display_name AS owner_name, o.title AS owner_title, o.status = 'left' AS owner_left, NOT ${serviceOwnerOk('o')} AS owner_gone
    FROM services v JOIN users o ON o.id = v.owner_id`;

// 안 거둔 자리. asked 는 이 자리를 준 뒤로 물어본 적이 있고 그 뒤로 아직 답이 없는가.
// 준 때는 이력에서 읽는다. assigned_on 은 몇 해 전으로 옮겨 적을 수 있어, 물어본 뒤에 적은 자리인지 알 수 없다.
const SEATS = `
  SELECT s.id, s.service_id, v.name AS service_name, v.asked_at, s.user_id::int AS user_id, u.display_name, u.title, d.name AS department_name,
         u.status = 'left' AS has_left, to_char(u.left_on, 'YYYY-MM-DD') AS left_on, to_char(s.assigned_on, 'YYYY-MM-DD') AS assigned_on,
         to_char(s.last_used_on, 'YYYY-MM-DD') AS last_used_on, s.never_used, s.answered_at, s.answered_at IS NOT NULL AS answered,
         to_char(s.kept_until, 'YYYY-MM-DD') AS kept_until, s.kept_reason, s.kept_why,
         v.asked_at IS NOT NULL AND (s.answered_at IS NULL OR s.answered_at < v.asked_at)
           AND EXISTS (SELECT 1 FROM service_events e WHERE e.seat_id = s.id AND e.kind = 'assign' AND e.created_at <= v.asked_at) AS asked
    FROM service_seats s JOIN services v ON v.id = s.service_id JOIN users u ON u.id = s.user_id JOIN departments d ON d.id = u.department_id
   WHERE s.released_on IS NULL`;

const judge = (today) => (seat) => {
  const why = seatReason(seat, today);
  return { ...seat, why, kept: isKept(seat, why, today) };
};

// 다시 볼 자리(퇴사가 먼저) → 그대로 둠 → 나머지. 같으면 이름 순서.
const rank = (s) => (s.why === null ? 3 : s.kept ? 2 : s.why === 'left' ? 0 : 1);
const sortSeats = (seats) => [...seats].sort((a, b) => rank(a) - rank(b) || a.display_name.localeCompare(b.display_name, 'ko') || Number(a.id) - Number(b.id));

// 프로그램 모두. 볼 수 있는 사람인지는 부르기 전에 본다.
export async function listServices(pool) {
  return readTx(pool, async (db) => {
    const today = await todayInSeoul(db);
    const { rows: services } = await db.query(`${SERVICES} ORDER BY v.name, v.id`);
    const seats = (await db.query(SEATS)).rows.map(judge(today));
    return { today, services: services.map((v) => ({ ...v, ...countSeats(v, seats.filter((s) => s.service_id === v.id)) })) };
  });
}

// 하나와 안 거둔 자리, 이력(먼저 적은 것부터), 자리를 줄 수 있는 사람. 없거나 볼 수 없으면 null.
export async function loadService(pool, user, id) {
  if (!isId(id) || !canManageServices(user)) return null;
  return readTx(pool, async (db) => {
    const today = await todayInSeoul(db);
    const { rows: [service] } = await db.query(`${SERVICES} WHERE v.id = $1`, [id]);
    if (!service) return null;
    const seats = sortSeats((await db.query(`${SEATS} AND s.service_id = $1`, [id])).rows.map(judge(today)));
    const { rows: events } = await db.query(
      `SELECT e.kind, e.note, e.created_at, a.display_name AS actor, a.title AS actor_title, u.display_name AS holder, u.title AS holder_title
         FROM service_events e JOIN users a ON a.id = e.actor_id LEFT JOIN service_seats s ON s.id = e.seat_id LEFT JOIN users u ON u.id = s.user_id
        WHERE e.service_id = $1 ORDER BY e.id`, [id]);
    const { rows: people } = await db.query(
      `SELECT u.id::int AS id, u.display_name, u.title, d.name AS department_name FROM users u JOIN departments d ON d.id = u.department_id
        WHERE ${employed('u')} AND NOT EXISTS (SELECT 1 FROM service_seats s WHERE s.service_id = $1 AND s.user_id = u.id AND s.released_on IS NULL)
        ORDER BY d.id, u.display_name, u.id`, [id]);
    return { today, service: { ...service, ...countSeats(service, seats) }, seats, events, people };
  });
}

// 맡을 수 있는 사람: 경영지원팀 재직자
export async function ownerChoices(db) {
  return (await db.query(`SELECT u.id::int AS id, u.display_name, u.title FROM users u WHERE ${serviceOwnerOk('u')} ORDER BY u.display_name, u.id`)).rows;
}

// 내가 가진 자리. 값은 읽지 않는다.
export async function listMySeats(db, user) {
  const today = await todayInSeoul(db);
  const { rows: seats } = await db.query(`${SEATS} AND s.user_id = $1 ORDER BY v.name, s.id`, [user.id]);
  return { today, seats };
}

// 홈에 나올 것. turn 은 answer(내가 답할 것), left(내가 챙길 퇴사한 사람의 자리. '그대로 둠' 은 뺀다).
export async function listMySeatTodos(db, user) {
  const { today, seats } = await listMySeats(db, user);
  const mine = seats.filter((s) => s.asked).map((s) => ({ ...s, turn: 'answer' }));
  if (!canManageServices(user)) return mine;
  const { rows } = await db.query(
    `${SEATS} AND u.status = 'left' AND EXISTS (SELECT 1 FROM users o WHERE o.id = v.owner_id AND (o.id = $1 OR NOT ${serviceOwnerOk('o')})) ORDER BY s.id`, [user.id]);
  return [...mine, ...rows.map(judge(today)).filter((s) => s.why === 'left' && !s.kept).map((s) => ({ ...s, turn: 'left' }))];
}

// 이 사람이 지금 가진 자리의 수
export async function countSeatsOf(db, userId) {
  return (await db.query('SELECT count(*)::int AS n FROM service_seats WHERE user_id = $1 AND released_on IS NULL', [userId])).rows[0].n;
}

// 메뉴: 유료 프로그램 옆 숫자(퇴사한 사람의 자리 모두. '그대로 둠' 도 센다)와, 내 자리를 보일지. 세지 못했으면 보인다.
export function withServices(pool) {
  return async (req, res, next) => {
    if (req.user) {
      await countInto(pool, req, 'my_seats', (db) => countSeatsOf(db, req.user.id));
      req.user.hasSeats = req.counts.my_seats === UNKNOWN || req.counts.my_seats > 0;
      if (canManageServices(req.user)) {
        await countInto(pool, req, 'services', async (db) => (await db.query(
          `SELECT count(*)::int AS n FROM service_seats s JOIN users u ON u.id = s.user_id WHERE s.released_on IS NULL AND u.status = 'left'`)).rows[0].n);
      }
    }
    next();
  };
}

// ── 쓰기 ─────────────────────────────────────
function readNumber(raw, { name, min, max }) {
  const text = raw.trim();
  const n = /^\d{1,7}$/.test(text) ? Number(text) : -1;
  if (n < min || n > max) fail(400, `‘${name}’ 칸은 ${min.toLocaleString('ko-KR')}부터 ${max.toLocaleString('ko-KR')}까지의 숫자로 적어 주세요.`);
  return n;
}
function readFields(values) {
  const seats = readNumber(values.seats, { name: '산 자리 수', min: 1, max: SEATS_MAX });
  const price = readNumber(values.seat_price, { name: '한 자리의 한 달 값', min: 0, max: PRICE_MAX });
  if (!isId(values.owner_id)) fail(400, '맡은 사람을 골라 주세요.');
  const day = values.changeable_on.trim();
  if (day !== '' && !isDay(day)) fail(400, '자리를 줄일 수 있는 날은 실제로 있는 날로 적거나 비워 주세요.');
  return { seats, seat_price: price, owner_id: Number(values.owner_id), changeable_on: day || null };
}

// 저장이 끝날 때까지 퇴사나 부서 이동과 섞이지 않게 줄을 잠그고 본다.
async function checkOwner(client, userId) {
  const { rowCount } = await client.query(`SELECT 1 FROM users u WHERE u.id = $1 AND ${serviceOwnerOk('u')} FOR SHARE OF u`, [userId]);
  if (rowCount === 0) fail(400, '맡은 사람을 다시 골라 주세요. 재직 중인 경영지원팀 사람만 맡을 수 있습니다.');
}
// 잠근 뒤에 다시 읽은 나. 재직 중이 아니면 undefined.
async function lockMe(client, req) {
  await client.query('SELECT 1 FROM users WHERE id = $1 FOR SHARE', [req.user.id]);
  return (await client.query(
    `SELECT u.id::int AS id, d.name AS "departmentName" FROM users u JOIN departments d ON d.id = u.department_id WHERE u.id = $1 AND ${employed('u')}`, [req.user.id])).rows[0];
}

const addEvent = (client, { serviceId, seatId = null, kind, note = null, actorId }) => client.query(
  'INSERT INTO service_events(service_id, seat_id, kind, note, actor_id, created_at) VALUES ($1, $2, $3, $4, $5, clock_timestamp())', [serviceId, seatId, kind, note, actorId]);

// 프로그램을 넣고 id 를 돌려준다. 같은 사람이 같은 submit_key 를 또 보내면 다른 것은 보지 않고 처음 저장한 것의 id 다.
export async function createService(pool, { values, req }) {
  const saved = async () => {
    if (!isKey(values.submit_key)) return null;
    const { rows: [found] } = await pool.query('SELECT id, created_by::int AS created_by FROM services WHERE submit_key = $1', [values.submit_key]);
    if (!found) return null;
    return found.created_by === Number(req.user.id) ? found.id : fail(409, '이 화면의 확인 값은 이미 쓰였습니다. 내용을 확인하고 다시 눌러 주세요.', { fresh: true });
  };
  const before = await saved();
  if (before !== null) return before;
  const onlySupport = '유료 프로그램을 넣는 것은 경영지원팀만 할 수 있습니다.';
  if (!canManageServices(req.user)) fail(403, onlySupport);
  if (!isKey(values.submit_key)) fail(400, '화면의 확인 값이 없습니다. 내용을 확인하고 다시 눌러 주세요.', { fresh: true });
  const name = readText(values.name, { name: '이름', max: NAME_MAX });
  const f = readFields(values);

  try {
    return await withTransaction(pool, async (client) => {
      const me = await lockMe(client, req);
      if (!canManageServices(me)) fail(403, onlySupport);   // 로그인을 확인한 뒤에 부서를 옮겼거나 퇴사 처리됐다
      await checkOwner(client, f.owner_id);
      const { rows: [{ id }] } = await client.query(
        `INSERT INTO services(name, seats, seat_price, owner_id, changeable_on, created_by, created_at, submit_key)
         VALUES ($1, $2, $3, $4, $5::date, $6, clock_timestamp(), $7) RETURNING id`,
        [name, f.seats, f.seat_price, f.owner_id, f.changeable_on, me.id, values.submit_key]);
      await addEvent(client, { serviceId: id, kind: 'create', note: `산 자리 ${f.seats}개, 한 자리 ${won(f.seat_price)}`, actorId: me.id });
      await record(client, req, { action: 'service.create', resourceType: 'service', resourceId: id });
      return id;
    });
  } catch (e) {
    if (e.code !== '23505') throw e;
    // 같은 키가 동시에 왔으면 이름도 같아 어느 UNIQUE 가 먼저 막았는지 알 수 없다. 키부터 본다.
    const id = await saved();
    if (id !== null) return id;
    return fail(400, '같은 이름의 프로그램이 이미 있습니다.');
  }
}

// 하는 일마다: 지금 상태에서 왜 안 되는지(whyNot. 되면 ''. 아니면 409)와 하는 일(work). work 는 이력에 남길 것을 돌려준다. 틀린 값은 400.
// c 는 { service, seats(안 거둔 것), seat, today }. 모두 줄을 잠근 다음에 읽은 것이다.
const seatOpen = ({ seat }) => (seat.released_on === null ? '' : '이미 거둔 자리입니다.');
export const ACTIONS = {
  edit: {
    whyNot: () => '',
    async work(client, { service: v, seats }, values) {
      const f = readFields(values);
      if (f.owner_id !== v.owner_id) await checkOwner(client, f.owner_id);   // 퇴사한 사람이 맡은 채로도 다른 칸은 고칠 수 있다
      if (f.seats < seats.length) fail(409, `지금 준 자리가 ${seats.length}개입니다. 그보다 적게는 고칠 수 없습니다. 먼저 자리를 거둬 주세요.`);
      const changes = [
        f.seats !== v.seats && `산 자리 ${v.seats}개 → ${f.seats}개`,
        f.seat_price !== v.seat_price && `한 자리 ${won(v.seat_price)} → ${won(f.seat_price)}`,
        f.owner_id !== v.owner_id && '맡은 사람 바꿈',
        f.changeable_on !== v.changeable_on && `줄일 수 있는 날 ${v.changeable_on ?? '없음'} → ${f.changeable_on ?? '없음'}`,
      ].filter(Boolean);
      if (changes.length === 0) fail(400, '지금과 같습니다. 바뀐 것이 없어 저장하지 않았습니다.');
      await client.query('UPDATE services SET seats = $2, seat_price = $3, owner_id = $4, changeable_on = $5::date WHERE id = $1',
        [v.id, f.seats, f.seat_price, f.owner_id, f.changeable_on]);
      return { note: changes.join(', ') };
    },
  },
  assign: {
    whyNot: ({ service, seats }) => (seats.length < service.seats ? '' : `산 자리 ${service.seats}개를 모두 주었습니다. 빈자리가 없습니다.`),
    async work(client, { service, seats, today }, values) {
      const on = values.assigned_on;
      if (!isDay(on) || on > today) fail(400, `받은 날은 오늘(${today})까지로 적어 주세요.`);
      const { rowCount } = isId(values.user_id)
        ? await client.query(`SELECT 1 FROM users u WHERE u.id = $1 AND ${employed('u')} FOR SHARE`, [values.user_id]) : { rowCount: 0 };
      if (rowCount === 0) fail(400, '자리를 줄 사람을 다시 골라 주세요. 재직 중인 사람에게만 줄 수 있습니다.');
      if (seats.some((s) => s.user_id === Number(values.user_id))) fail(409, '이미 이 프로그램의 자리를 가진 사람입니다.');
      const { rows: [{ id }] } = await client.query(
        'INSERT INTO service_seats(service_id, user_id, assigned_on) VALUES ($1, $2, $3::date) RETURNING id', [service.id, values.user_id, on]);
      return { seatId: id };
    },
  },
  ask: {
    whyNot: ({ seats }) => (seats.some((s) => !s.has_left) ? '' : '자리를 가진 재직자가 없어 물어볼 사람이 없습니다.'),
    async work(client, { service, seats }) {
      await client.query('UPDATE services SET asked_at = clock_timestamp() WHERE id = $1', [service.id]);
      return { note: `${seats.filter((s) => !s.has_left).length}명에게` };
    },
  },
  release: {
    ofSeat: true,
    whyNot: seatOpen,
    async work(client, { seat, today }) {
      await client.query('UPDATE service_seats SET released_on = $2::date WHERE id = $1', [seat.id, today]);
      return {};
    },
  },
  keep: {
    ofSeat: true,
    whyNot: (c) => seatOpen(c) || (c.seat.why === null ? '다시 볼 자리가 아니라 적을 것이 없습니다.' : ''),
    async work(client, { seat, today }, values) {
      const reason = readText(values.reason, { name: '까닭', max: REASON_MAX });
      await client.query('UPDATE service_seats SET kept_until = $2::date, kept_reason = $3, kept_why = $4 WHERE id = $1',
        [seat.id, addDays(today, KEEP_DAYS - 1), reason, seat.why]);
      return { note: reason };
    },
  },
};

// 프로그램 하나에 ACTIONS 의 일을 한다. 줄을 잠그고 나서 읽으므로, 동시에 와도 뒤에 온 것은 앞의 결과를 보고 거절된다.
// 차례대로: 볼 수 없으면 404, 지금 상태에서 안 되면 409, 옛 화면이면 409, 적은 것이 틀리면 400.
export async function changeService(pool, { id, kind, seatId = null, values, req }) {
  const action = ACTIONS[kind];
  await withTransaction(pool, async (client) => {
    const { rowCount } = isId(id) ? await client.query('SELECT 1 FROM services WHERE id = $1 FOR UPDATE', [id]) : { rowCount: 0 };
    if (rowCount === 0) fail(404, '없는 프로그램입니다.');
    const me = await lockMe(client, req);
    if (!canManageServices(me)) fail(404, '없는 프로그램입니다.', { hidden: true });
    const today = await todayInSeoul(client);
    const { rows: [service] } = await client.query(`${SERVICES} WHERE v.id = $1`, [id]);
    const seats = (await client.query(`${SEATS} AND s.service_id = $1`, [id])).rows.map(judge(today));
    let seat = null;
    if (action.ofSeat) {
      const { rows: [found] } = isId(seatId)
        ? await client.query(`SELECT id, to_char(released_on, 'YYYY-MM-DD') AS released_on FROM service_seats WHERE id = $1 AND service_id = $2`, [seatId, id]) : { rows: [] };
      if (!found) fail(404, '없는 자리입니다.');
      seat = { ...found, ...seats.find((s) => s.id === found.id) };
    }
    const c = { service, seats, seat, today };
    const why = action.whyNot(c);
    if (why) fail(409, why);
    if (values.rev !== String(service.rev)) fail(409, '저장하지 않았습니다. 이 화면을 연 뒤에 바뀐 것이 있습니다. 지금 상태와 이력을 확인하고 다시 눌러 주세요.');
    const { note = null, seatId: made = seat?.id ?? null } = await action.work(client, c, values);
    await client.query('UPDATE services SET rev = rev + 1 WHERE id = $1', [id]);
    await addEvent(client, { serviceId: id, seatId: made, kind, note, actorId: me.id });
    await record(client, req, { action: 'service.event', resourceType: 'service', resourceId: id, detail: { kind } });
  });
}

// 내 자리에 답한다. 물어보지 않았어도 된다. 프로그램 줄을 잠가, 동시에 두 번 답하면 나중 것이 남는다.
// rev 는 보지도 올리지도 않는다. 올리면 여럿이 답하는 동안 경영지원팀의 화면이 계속 옛것이 된다.
export async function answerSeat(pool, { seatId, values, req }) {
  await withTransaction(pool, async (client) => {
    const { rows: [at] } = isId(seatId) ? await client.query('SELECT service_id FROM service_seats WHERE id = $1', [seatId]) : { rows: [] };
    if (!at) fail(404, '없는 자리입니다.');
    await client.query('SELECT 1 FROM services WHERE id = $1 FOR UPDATE', [at.service_id]);
    const me = await lockMe(client, req);
    const { rows: [seat] } = await client.query(`${SEATS} AND s.id = $1`, [seatId]);   // 거둔 자리면 없다
    if (!me || !seat || seat.user_id !== me.id) fail(404, '없는 자리입니다.', { hidden: true });
    const today = await todayInSeoul(client);
    const on = values.last_used_on.trim();
    if (!['', '1'].includes(values.never)) fail(400, '답을 다시 골라 주세요.');
    const never = values.never === '1';
    if (never === (on !== '')) fail(400, '마지막으로 쓴 날을 적거나 ‘받은 뒤로 안 씀’ 을 누르거나, 둘 가운데 하나만 답해 주세요.');
    if (!never && (!isDay(on) || on < seat.assigned_on || on > today)) fail(400, `마지막으로 쓴 날은 자리를 받은 날(${seat.assigned_on})부터 오늘(${today})까지로 적어 주세요.`);
    await client.query('UPDATE service_seats SET last_used_on = $2::date, never_used = $3, answered_at = clock_timestamp() WHERE id = $1', [seat.id, never ? null : on, never]);
    await addEvent(client, { serviceId: seat.service_id, seatId: seat.id, kind: 'answer', note: never ? '받은 뒤로 안 씀' : `마지막으로 쓴 날 ${on}`, actorId: me.id });
    await record(client, req, { action: 'service.event', resourceType: 'service', resourceId: seat.service_id, detail: { kind: 'answer' } });
  });
}
