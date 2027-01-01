// 출장비 (91편): trips, trip_costs, trip_events, trip_counters 를 읽고 바꾸는 일은 이 파일에만 둔다 (연습 자료를 넣는 sample-trips.js 만 빼고).
// 얼마를 돌려주거나 더 받는지는 settle 하나가 정한다. 화면과 확정이 같이 쓴다. 확정한 것은 다시 세지 않고 그때 넣어 둔 것을 보인다.
// 쓴 돈, 증빙, 회사가 인정한 돈은 서로 다르다. 증빙이 없다고 저절로 인정 안 함이 되지 않는다. 앱은 돈을 보내거나 받지 않는다.
// 누가 보고 누를 수 있는지는 policy.js 가 정한다. 기록(audit_events)에 어디, 까닭, 금액은 넣지 않는다. 업무 오류는 TaskError 다.
// 기록의 대상은 business_trip 이다. 회사 차의 운행(75편)이 trip 을 쓰고 있어 나눈다.
// 잠그는 순서는 늘 출장 → 사용자 → 번호를 세는 줄이다. 날은 한국 날짜, 'YYYY-MM-DD' 글자다. 시각은 DB 시계다.
import { isDay } from './approval-delegation.js';
import { addDays } from './attendance.js';
import { record } from './audit.js';
import { readTx, withTransaction } from './db.js';
import { employed } from './employed.js';
import { countInto } from './menu-counts.js';
import { isKey } from './orders.js';
import { canHandleTripMoney, canManageTripMoney, canReadTripMoney, isTripOwner } from './policy.js';
import { todayInSeoul } from './stock.js';
import { TaskError, readText } from './tasks.js';

export const PLACE_MAX = 40;
export const PURPOSE_MAX = 100;
export const NOTE_MAX = 60;
export const REASON_MAX = 200;
export const MONEY_MAX = 5_000_000;
export const START_DAYS = 90;     // 가는 날은 오늘부터 앞뒤로 이만큼까지
export const SEND_DAYS = 7;       // 홈의 기한: 오는 날부터 이만큼 뒤
export const KINDS = { ride: '교통', stay: '잠', meal: '밥', etc: '그 밖' };
export const DECISIONS = { wait: '아직 안 정함', yes: '인정', no: '인정 안 함' };

// fresh 면 화면을 새 submit_key 로 다시 그린다. hidden 이면 있지만 볼 수 없는 것이다.
const fail = (status, message, more = {}) => { throw Object.assign(new TaskError(status, message), more); };
const isId = (v) => /^\d{1,15}$/.test(String(v));
export const won = (n) => `${Number(n).toLocaleString('ko-KR')}원`;

// ── 규칙 (DB 도 시계도 쓰지 않는다) ─────────────────────
// 인정 안 함이 아닌 줄을 모두 셈에 넣는다. 아직 안 정한 줄도, 증빙이 없는 줄도 들어간다.
// held 는 셈에서 빼고 확인을 기다리는 돈이다. 지금 규칙에서는 늘 0 이다.
export function settle({ advance, costs }) {
  const sum = (list) => list.reduce((n, c) => n + c.amount, 0);
  const spent = sum(costs);
  const counted = sum(costs.filter((c) => c.decision !== 'no'));
  const diff = advance - counted;
  return { spent, counted, held: 0, diff: Math.abs(diff), way: diff > 0 ? 'back' : diff < 0 ? 'more' : 'even' };
}

// 쓴 돈을 적을 수 있는 날: 가는 날 하루 앞부터 오는 날 하루 뒤까지, 오늘까지. last 가 first 보다 앞이면 아직 적을 날이 없다.
export function costDays(trip, today) {
  const last = addDays(trip.to_on, 1);
  return { first: addDays(trip.from_on, -1), last: last < today ? last : today };
}

const costText = (c) => `${c.spent_on} ${KINDS[c.kind]} ${won(c.amount)}`;

// ── 읽기 ─────────────────────────────────────
const TRIPS = `
  SELECT t.id, t.trip_no, t.user_id::int AS user_id, t.place, t.purpose, to_char(t.from_on, 'YYYY-MM-DD') AS from_on, to_char(t.to_on, 'YYYY-MM-DD') AS to_on,
         t.advance::int AS advance, to_char(t.advance_on, 'YYYY-MM-DD') AS advance_on, t.status, t.settled, t.settled_at, t.rev, t.created_at,
         u.display_name AS owner_name, u.title AS owner_title, u.status = 'left' AS owner_left, s.display_name AS settler_name, s.title AS settler_title
    FROM trips t JOIN users u ON u.id = t.user_id LEFT JOIN users s ON s.id = t.settled_by`;
const COSTS = `
  SELECT c.id, c.trip_id, to_char(c.spent_on, 'YYYY-MM-DD') AS spent_on, c.kind, c.amount::int AS amount, c.note, c.proof, c.decision, c.decision_reason,
         d.display_name AS decider_name, d.title AS decider_title
    FROM trip_costs c LEFT JOIN users d ON d.id = c.decided_by`;

const costsOf = async (db, id) => (await db.query(`${COSTS} WHERE c.trip_id = $1 ORDER BY c.spent_on, c.id`, [id])).rows;
// 보일 숫자. 확정했으면 그때 넣어 둔 것이고, 아니면 지금 센 것이다. advance 도 같이 들어 있다.
const sumOf = (trip, costs) => (trip.status === 'settled' ? trip.settled : { ...settle({ advance: trip.advance, costs }), advance: trip.advance });

// all 이면 모두(경영지원팀에게만 부른다)이고 정산할 것이 위다. 아니면 내 것.
export async function listTrips(pool, user, { all = false } = {}) {
  return readTx(pool, async (db) => {
    const { rows: trips } = await db.query(`${TRIPS} WHERE $1::boolean OR t.user_id = $2 ORDER BY ($1::boolean AND t.status = 'sent') DESC, t.id DESC`, [all, user.id]);
    const { rows: costs } = await db.query(`${COSTS} WHERE c.trip_id = ANY($1::bigint[])`, [trips.map((t) => t.id)]);
    const byTrip = Map.groupBy(costs, (c) => c.trip_id);
    return { today: await todayInSeoul(db), trips: trips.map((t) => ({ ...t, sum: sumOf(t, byTrip.get(t.id) ?? []) })) };
  });
}

// 하나와 줄, 이력. 없거나 볼 수 없으면 found 가 null 이고, 있는데 볼 수 없으면 hidden 이 true 다.
export async function loadTrip(pool, user, id) {
  if (!isId(id)) return { found: null, hidden: false };
  return readTx(pool, async (db) => {
    const { rows: [trip] } = await db.query(`${TRIPS} WHERE t.id = $1`, [id]);
    if (!trip || !canReadTripMoney(user, trip)) return { found: null, hidden: Boolean(trip) };
    const costs = await costsOf(db, id);
    const { rows: events } = await db.query(
      `SELECT e.kind, e.note, e.created_at, a.display_name AS actor, a.title AS actor_title
         FROM trip_events e JOIN users a ON a.id = e.actor_id WHERE e.trip_id = $1 ORDER BY e.id`, [id]);
    return { found: { today: await todayInSeoul(db), trip, costs, sum: sumOf(trip, costs), events }, hidden: false };
  });
}

// 홈에 나올 것. turn 은 settle(경영지원팀이 정산할 것. 자기 것은 뺀다)이나 send(오는 날이 지났는데 아직 안 낸 내 것)다.
export async function listMyTripTodos(db, user) {
  const today = await todayInSeoul(db);
  const { rows } = await db.query(
    `SELECT x.*, (SELECT max(e.created_at) FROM trip_events e WHERE e.trip_id = x.id AND e.kind = 'send') AS sent_at
       FROM (${TRIPS}) x WHERE (x.status = 'sent' AND $3::boolean) OR (x.status = 'open' AND x.user_id = $1 AND x.to_on < $2) ORDER BY x.id`,
    [user.id, today, canManageTripMoney(user)]);
  return rows.filter((t) => t.status === 'open' || canHandleTripMoney(user, t)).map((t) => ({ ...t, turn: t.status === 'open' ? 'send' : 'settle' }));
}

// 메뉴의 출장비 옆 숫자: 경영지원팀이 정산할 것. 홈에 나오는 것과 같다.
export function withTrips(pool) {
  return async (req, res, next) => {
    if (req.user && canManageTripMoney(req.user)) {
      await countInto(pool, req, 'trips', async (db) => (await listMyTripTodos(db, req.user)).filter((t) => t.turn === 'settle').length);
    }
    next();
  };
}

// ── 쓰기 ─────────────────────────────────────
// 다음 번호. 적은 해마다 1부터이고, 되돌려지면 번호도 되돌려진다.
export async function nextTripNo(client, day) {
  const year = day.slice(0, 4);
  const { rows: [{ last_no: seq }] } = await client.query(
    `INSERT INTO trip_counters(year, last_no) VALUES ($1, 1)
     ON CONFLICT (year) DO UPDATE SET last_no = trip_counters.last_no + 1 RETURNING last_no`, [Number(year)]);
  return `T-${year}-${String(seq).padStart(4, '0')}`;
}

// 저장이 끝날 때까지 퇴사나 부서 이동과 섞이지 않게 내 줄을 잠그고 다시 읽는다. 재직 중이 아니면 undefined.
async function lockMe(client, req) {
  await client.query('SELECT 1 FROM users WHERE id = $1 FOR SHARE', [req.user.id]);
  return (await client.query(
    `SELECT u.id::int AS id, d.name AS "departmentName" FROM users u JOIN departments d ON d.id = u.department_id WHERE u.id = $1 AND ${employed('u')}`, [req.user.id])).rows[0];
}

const addEvent = (client, { tripId, kind, note = null, actorId }) => client.query(
  'INSERT INTO trip_events(trip_id, kind, note, actor_id, created_at) VALUES ($1, $2, $3, $4, clock_timestamp())', [tripId, kind, note, actorId]);

function readWon(raw, { name, min }) {
  const text = raw.trim();
  const n = /^\d{1,7}$/.test(text) ? Number(text) : -1;
  if (n < min || n > MONEY_MAX) fail(400, `‘${name}’ 칸은 ${min}원부터 ${won(MONEY_MAX)}까지의 숫자로 적어 주세요.`);
  return n;
}

// 출장을 적고 id 를 돌려준다. 같은 사람이 같은 submit_key 를 또 보내면 다른 것은 보지 않고 처음 저장한 것의 id 다.
export async function createTrip(pool, { values, req }) {
  const saved = async () => {
    if (!isKey(values.submit_key)) return null;
    const { rows: [found] } = await pool.query('SELECT id, user_id::int AS user_id FROM trips WHERE submit_key = $1', [values.submit_key]);
    if (!found) return null;
    return found.user_id === Number(req.user.id) ? found.id : fail(409, '이 화면의 확인 값은 이미 쓰였습니다. 내용을 확인하고 다시 눌러 주세요.', { fresh: true });
  };
  const before = await saved();
  if (before !== null) return before;
  if (!isKey(values.submit_key)) fail(400, '화면의 확인 값이 없습니다. 내용을 확인하고 다시 눌러 주세요.', { fresh: true });
  const place = readText(values.place, { name: '어디', max: PLACE_MAX });
  const purpose = readText(values.purpose, { name: '무슨 일로', max: PURPOSE_MAX });
  const { from_on: from, to_on: to } = values;
  if (!isDay(from) || !isDay(to)) fail(400, '가는 날과 오는 날은 실제로 있는 날로 적어 주세요.');
  if (to < from) fail(400, '오는 날은 가는 날보다 앞설 수 없습니다.');

  try {
    return await withTransaction(pool, async (client) => {
      const me = await lockMe(client, req);
      if (!me) fail(403, '재직 중인 사람만 적을 수 있습니다.');   // 로그인을 확인한 뒤에 퇴사 처리됐다
      const today = await todayInSeoul(client);
      const [first, last] = [addDays(today, -START_DAYS), addDays(today, START_DAYS)];
      if (from < first || from > last) fail(400, `가는 날은 ${first}부터 ${last}까지로 적어 주세요.`);
      const { rows: [{ id }] } = await client.query(
        `INSERT INTO trips(trip_no, user_id, place, purpose, from_on, to_on, created_at, submit_key)
         VALUES ($1, $2, $3, $4, $5::date, $6::date, clock_timestamp(), $7) RETURNING id`,
        [await nextTripNo(client, today), me.id, place, purpose, from, to, values.submit_key]);
      await addEvent(client, { tripId: id, kind: 'create', actorId: me.id });
      await record(client, req, { action: 'trip.create', resourceType: 'business_trip', resourceId: id });
      return id;
    });
  } catch (e) {
    // 같은 키가 동시에 왔다. UNIQUE 가 하나만 받았다.
    if (e.code === '23505' && e.constraint === 'trips_submit_key_key') return saved();
    throw e;
  }
}

const STATUS_WHY = {
  open: '아직 쓰는 중인 출장입니다. 본인이 낸 다음에 할 수 있습니다.',
  sent: '이미 낸 출장입니다. 더 적거나 뺄 것이 있으면 경영지원팀에 되돌려 달라고 하세요.',
  settled: '이미 정산을 확정한 출장입니다. 아무것도 바꿀 수 없습니다.',
};
const mustBe = (status) => ({ trip }) => (trip.status === status ? '' : STATUS_WHY[trip.status]);
const owner = { can: isTripOwner, only: '본인만 할 수 있습니다.' };
const support = { can: canHandleTripMoney, only: '경영지원팀만 할 수 있습니다. 자기 출장은 다른 경영지원팀 사람이 합니다.' };
const setStatus = (client, trip, status) => client.query('UPDATE trips SET status = $2 WHERE id = $1', [trip.id, status]);

// 하는 일마다: 지금 상태에서 왜 안 되는지(whyNot. 되면 ''. 아니면 409), 누가(can. 아니면 only 로 403), 하는 일(work). work 는 이력에 남길 글이나 null 을 돌려준다.
// c 는 { trip, costs, cost, today, me }. 모두 출장의 줄을 잠근 다음에 읽은 것이다. event 는 이력과 기록에 적는 종류다.
export const ACTIONS = {
  advance: {
    event: 'advance', ...support,
    whyNot: ({ trip }) => (trip.status === 'settled' ? STATUS_WHY.settled : ''),
    async work(client, { trip, today }, values) {
      const amount = readWon(values.amount, { name: '미리 준 돈', min: 0 });
      if (amount > 0 && (!isDay(values.on) || values.on > today)) fail(400, `언제 줬는지는 오늘(${today})까지로 적어 주세요.`);
      const { rowCount: again } = await client.query(`SELECT 1 FROM trip_events WHERE trip_id = $1 AND kind = 'advance' LIMIT 1`, [trip.id]);
      await client.query('UPDATE trips SET advance = $2, advance_on = $3::date WHERE id = $1', [trip.id, amount, amount > 0 ? values.on : null]);   // 0원이면 준 적이 없으니 날도 없다
      return again ? `앞에 적은 금액 ${won(trip.advance)}${trip.advance_on ? ` (${trip.advance_on}에 줌)` : ''}` : null;
    },
  },
  costs: {
    event: 'cost', ...owner, adds: true,
    whyNot: mustBe('open'),
    async work(client, { trip, today }, values) {
      const { first, last } = costDays(trip, today);
      const on = values.spent_on;
      if (last < first) fail(400, `아직 쓴 돈을 적을 수 있는 날이 아닙니다. ${first}부터 적을 수 있습니다.`);
      if (!isDay(on) || on < first || on > last) fail(400, `쓴 날은 ${first}부터 ${last}까지로 적어 주세요.`);
      if (!Object.hasOwn(KINDS, values.kind)) fail(400, '무엇에 썼는지 골라 주세요.');
      const amount = readWon(values.amount, { name: '금액', min: 1 });
      const note = values.note.trim() === '' ? '' : readText(values.note, { name: '설명', max: NOTE_MAX });
      if (!['', '1'].includes(values.proof)) fail(400, '증빙이 있는지 다시 골라 주세요.');
      await client.query(
        'INSERT INTO trip_costs(trip_id, spent_on, kind, amount, note, proof, created_at) VALUES ($1, $2::date, $3, $4, $5, $6, clock_timestamp())',
        [trip.id, on, values.kind, amount, note, values.proof === '1']);
      return null;
    },
  },
  remove: {
    event: 'uncost', ...owner, ofCost: true,
    whyNot: (c) => mustBe('open')(c) || (c.cost.decision === 'wait' ? '' : '경영지원팀이 이미 정한 줄은 뺄 수 없습니다.'),
    async work(client, { cost }) {
      await client.query('DELETE FROM trip_costs WHERE id = $1', [cost.id]);
      return costText(cost);
    },
  },
  send: {
    event: 'send', ...owner,
    whyNot: (c) => mustBe('open')(c) || (c.today < c.trip.to_on ? `오는 날(${c.trip.to_on})부터 낼 수 있습니다.` : ''),
    async work(client, { trip }) {
      await setStatus(client, trip, 'sent');
      return null;
    },
  },
  back: {
    event: 'back', ...support,
    whyNot: mustBe('sent'),
    async work(client, { trip }, values) {
      const reason = readText(values.reason, { name: '까닭', max: REASON_MAX });
      await setStatus(client, trip, 'open');
      return reason;
    },
  },
  decide: {
    event: 'decide', ...support, ofCost: true,
    whyNot: mustBe('sent'),
    async work(client, { cost, me }, values) {
      if (!['yes', 'no'].includes(values.decision)) fail(400, '‘인정’ 이나 ‘인정 안 함’ 을 골라 주세요.');
      const reason = values.decision === 'no' ? readText(values.reason, { name: '까닭', max: REASON_MAX }) : null;
      await client.query('UPDATE trip_costs SET decision = $2, decision_reason = $3, decided_by = $4 WHERE id = $1', [cost.id, values.decision, reason, me.id]);
      return `${costText(cost)} · ${DECISIONS[values.decision]}${reason ? `: ${reason}` : ''}`;
    },
  },
  settle: {
    event: 'settle', ...support,
    whyNot(c) {
      const waiting = c.costs.filter((x) => x.decision === 'wait').length;
      return mustBe('sent')(c) || (waiting ? `아직 정하지 않은 줄이 ${waiting}개 있습니다. 모두 정한 다음에 확정할 수 있습니다.` : '');
    },
    async work(client, { trip, costs, me }) {
      await client.query(
        `UPDATE trips SET status = 'settled', settled = $2::jsonb, settled_by = $3, settled_at = clock_timestamp() WHERE id = $1`,
        [trip.id, JSON.stringify(sumOf(trip, costs)), me.id]);
      return null;
    },
  },
};
// 화면에 칸을 보일까. 저장할 때와 같은 조건이다.
export const canDo = (kind, user, c) => ACTIONS[kind].whyNot(c) === '' && ACTIONS[kind].can(user, c.trip);

// 이 화면을 연 뒤에 줄을 더하기만 했는가. 줄 더하기끼리는 서로 막지 않는다.
// rev 는 이력이 한 줄 늘 때마다 1 씩 늘므로, 그 차이만큼의 마지막 이력이 모두 'cost' 인지 본다.
async function onlyAdded(client, trip, rev) {
  const seen = /^\d{1,9}$/.test(rev) ? Number(rev) : 0;
  if (seen < 1 || seen >= trip.rev) return false;
  return (await client.query(
    `SELECT bool_and(x.kind = 'cost') AS ok FROM (SELECT kind FROM trip_events WHERE trip_id = $1 ORDER BY id DESC LIMIT $2) x`, [trip.id, trip.rev - seen])).rows[0].ok;
}

// 출장 하나에 ACTIONS 의 일을 한다. 줄을 잠그고 나서 읽으므로, 동시에 와도 뒤에 온 것은 앞의 결과를 보고 거절된다.
// 차례대로: 볼 수 없으면 404, 지금 상태에서 안 되면 409, 할 수 없는 사람이면 403, 옛 화면이면 409, 적은 것이 틀리면 400.
export async function changeTrip(pool, { id, kind, costId = null, values, req }) {
  const action = ACTIONS[kind];
  const stale = () => fail(409, '저장하지 않았습니다. 이 화면을 연 뒤에 바뀐 것이 있습니다. 지금 상태와 이력을 확인하고 다시 눌러 주세요.');
  await withTransaction(pool, async (client) => {
    const { rowCount } = isId(id) ? await client.query('SELECT 1 FROM trips WHERE id = $1 FOR UPDATE', [id]) : { rowCount: 0 };
    if (rowCount === 0) fail(404, '없는 출장입니다.');
    const me = await lockMe(client, req);
    const { rows: [trip] } = await client.query(`${TRIPS} WHERE t.id = $1`, [id]);
    if (!me || !canReadTripMoney(me, trip)) fail(404, '없는 출장입니다.', { hidden: true });
    const costs = await costsOf(client, id);
    const isFresh = values.rev === String(trip.rev);
    const cost = action.ofCost ? costs.find((c) => isId(costId) && Number(c.id) === Number(costId)) : null;
    if (action.ofCost && !cost) {
      if (!isFresh) stale();   // 옛 화면이면 그사이에 뺀 줄일 수 있다
      fail(404, '없는 줄입니다.');
    }
    const c = { trip, costs, cost, today: await todayInSeoul(client), me };
    const why = action.whyNot(c);
    if (why) fail(409, why);
    if (!action.can(me, trip)) fail(403, action.only);
    if (!isFresh && !(action.adds && await onlyAdded(client, trip, values.rev))) stale();
    await client.query('UPDATE trips SET rev = rev + 1 WHERE id = $1', [id]);   // 확정하면 더 바꿀 수 없으므로 하는 일보다 먼저 올린다
    const note = await action.work(client, c, values);
    await addEvent(client, { tripId: trip.id, kind: action.event, note, actorId: me.id });
    await record(client, req, { action: 'trip.event', resourceType: 'business_trip', resourceId: trip.id, detail: { kind: action.event } });
  });
}
