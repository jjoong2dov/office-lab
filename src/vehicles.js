// 회사 차 운행일지 (75편): vehicles, vehicle_trips, vehicle_trip_fixes 를 읽고 바꾸는 일은 이 파일에만 둔다 (연습 자료를 넣는 sample-vehicles.js 만 빼고).
// 떠날 때 계기판이 앞 기록과 달라도 어느 숫자도 맞춰 고치지 않는다. 두 숫자를 그대로 남기고, 다르다는 것만 보여 준다.
// 누가 무엇을 할 수 있는지는 policy.js 가 정한다. 기록(audit_events)에 가는 곳과 까닭은 넣지 않는다. 업무 오류는 TaskError 다.
// 잠그는 순서는 늘 차 → 사용자다. 운행은 그 차를 잠그고 바꾼다. 날짜는 한국 날짜, 'YYYY-MM-DD' 글자다.
import { record } from './audit.js';
import { readTx, withTransaction } from './db.js';
import { TODAY, employed } from './employed.js';
import { mustBeOn } from './features.js';
import { isKey } from './orders.js';
import { canManageVehicles, canReadTrip, canWriteTrip } from './policy.js';
import { todayInSeoul } from './stock.js';
import { TaskError, readText } from './tasks.js';

export const NAME_MAX = 30;
export const PURPOSE_MAX = 100;
export const REASON_MAX = 200;
export const KM_MAX = 2_000_000;
export const TRIP_KM_MAX = 2_000;   // 한 번에 갈 수 있는 거리. DB 의 CHECK 는 따로다
export const RECENT = 30;           // 차 화면에 보이는 운행
export const GAP_KM = 0;            // 앞 기록보다 이만큼을 넘게 크면 확인할 것이다. 작은 것은 언제나다

// fresh 면 화면을 새 submit_key 로 다시 그린다.
const fail = (status, message, more = {}) => { throw Object.assign(new TaskError(status, message), more); };
const isId = (v) => /^\d{1,15}$/.test(String(v));
export const kmText = (n) => `${n.toLocaleString('ko-KR')}km`;

// ── 규칙 ─────────────────────────────────────
// 확인할 것인가. 숫자 둘만 본다. 이미 확인했는지는 보지 않는다.
export function gapToCheck({ prev_km, start_km }) {
  if (start_km < prev_km) return 'less';
  return start_km - prev_km > GAP_KM ? 'more' : null;
}

// 두 숫자가 다르다는 말. 확인할 것인지와 상관없이 다르면 적는다. 누가 잘못했다고 적지 않는다.
export function gapText({ prev_km, start_km }) {
  if (start_km === prev_km) return '';
  return start_km > prev_km ? `기록 사이에 ${kmText(start_km - prev_km)} 가 비어 있습니다` : `앞 기록보다 ${kmText(prev_km - start_km)} 작습니다`;
}

const isOpen = (t) => t.end_km === null;
export const isUnchecked = (t) => gapToCheck(t) !== null && t.checked_at === null;

// 운행에 하는 일마다: 지금 상태에서 왜 안 되는지(whyNot. 되면 ''), 아니면 only 로 403. 저장은 save 가 한다.
export const ACTIONS = {
  end: {
    can: canWriteTrip, only: '돌아온 계기판은 탄 사람과 경영지원팀만 적을 수 있습니다.',
    whyNot: (t) => (isOpen(t) ? '' : '이미 돌아온 것으로 적었습니다.'),
    async save(client, t, values, me, today) {
      const km = readEnd(t, values.end_km);
      await client.query('UPDATE vehicle_trips SET end_km = $2, in_on = $3::date, ended_by = $4, rev = rev + 1 WHERE id = $1', [t.id, km, today, me.id]);
    },
  },
  fix: {
    can: canWriteTrip, only: '돌아온 계기판은 탄 사람과 경영지원팀만 고칠 수 있습니다.',
    whyNot(t, today) {
      if (isOpen(t)) return '아직 돌아온 계기판을 적지 않았습니다.';
      if (t.has_later) return '그 뒤에 이 차를 탄 기록이 있어 고칠 수 없습니다.';
      return t.in_on === today ? '' : '돌아온 것을 적은 날에만 고칠 수 있습니다.';
    },
    async save(client, t, values, me) {
      const km = readEnd(t, values.end_km);
      const reason = readText(values.reason, { name: '까닭', max: REASON_MAX });
      if (km === t.end_km) fail(400, '지금과 같은 숫자입니다. 바뀐 것이 없어 저장하지 않았습니다.');
      await client.query('UPDATE vehicle_trips SET end_km = $2, rev = rev + 1 WHERE id = $1', [t.id, km]);
      await client.query(
        'INSERT INTO vehicle_trip_fixes(trip_id, old_km, new_km, reason, actor_id, created_at) VALUES ($1, $2, $3, $4, $5, clock_timestamp())',
        [t.id, t.end_km, km, reason, me.id]);
    },
  },
  check: {
    can: canManageVehicles, only: '‘확인함’ 은 경영지원팀만 적을 수 있습니다.',
    whyNot: (t) => (gapToCheck(t) === null ? '확인할 것이 아닙니다.' : t.checked_at === null ? '' : '이미 확인한 것입니다.'),
    async save(client, t, values, me) {
      const note = readText(values.note, { name: '확인한 것', max: REASON_MAX });
      await client.query(
        'UPDATE vehicle_trips SET checked_by = $2, checked_at = clock_timestamp(), check_note = $3, rev = rev + 1 WHERE id = $1', [t.id, me.id, note]);
    },
  },
};

// 화면에 칸을 보일까. 저장할 때와 같은 조건이다.
export const canDo = (kind, user, trip, today) => ACTIONS[kind].can(user, trip) && ACTIONS[kind].whyNot(trip, today) === '';

function readKm(raw, name) {
  const text = raw.trim();
  const km = /^\d{1,7}$/.test(text) ? Number(text) : NaN;
  if (!(km <= KM_MAX)) fail(400, `‘${name}’ 칸은 0부터 ${KM_MAX.toLocaleString('ko-KR')}까지의 숫자로만 적어 주세요. 쉼표와 소수는 쓰지 않습니다.`);
  return km;
}

function readEnd(trip, raw) {
  const km = readKm(raw, '돌아왔을 때 계기판');
  if (km < trip.start_km) fail(400, `돌아왔을 때 계기판이 떠날 때(${kmText(trip.start_km)})보다 작습니다.`);
  if (km - trip.start_km > TRIP_KM_MAX) fail(400, `떠날 때(${kmText(trip.start_km)})보다 ${kmText(TRIP_KM_MAX)} 넘게 큽니다. 숫자를 다시 보세요.`);
  return km;
}

// ── 읽기 ─────────────────────────────────────
// prev_km 은 앞 기록의 끝: 마지막으로 끝난 운행의 돌아온 계기판, 없으면 처음 계기판이다.
const VEHICLE = `
  SELECT v.id, v.name, v.stopped_at IS NOT NULL AS stopped,
         coalesce((SELECT t.end_km FROM vehicle_trips t WHERE t.vehicle_id = v.id AND t.end_km IS NOT NULL ORDER BY t.id DESC LIMIT 1), v.start_km) AS prev_km
    FROM vehicles v`;

const TRIP = `
  SELECT t.id, t.vehicle_id, v.name AS vehicle_name, t.driver_id, d.display_name AS driver_name, d.title AS driver_title, d.status = 'left' AS driver_left,
         to_char(t.out_on, 'YYYY-MM-DD') AS out_on, to_char(t.in_on, 'YYYY-MM-DD') AS in_on, t.start_km, t.prev_km, t.end_km, t.gap_reason, t.purpose,
         t.ended_by, e.display_name AS ended_name, t.checked_at, t.check_note, c.display_name AS checked_name, t.rev, t.created_at,
         EXISTS (SELECT 1 FROM vehicle_trips n WHERE n.vehicle_id = t.vehicle_id AND n.id > t.id) AS has_later
    FROM vehicle_trips t JOIN vehicles v ON v.id = t.vehicle_id JOIN users d ON d.id = t.driver_id
    LEFT JOIN users e ON e.id = t.ended_by LEFT JOIN users c ON c.id = t.checked_by`;

const findVehicle = async (db, id) => (await db.query(`${VEHICLE} WHERE v.id = $1`, [id])).rows[0];
const findTrip = async (db, id) => (await db.query(`${TRIP} WHERE t.id = $1`, [id])).rows[0];
const openTrip = async (db, vehicleId) => (await db.query(`${TRIP} WHERE t.vehicle_id = $1 AND t.end_km IS NULL`, [vehicleId])).rows[0] ?? null;

// 볼 수 없는 사람에게는 숫자만 넘긴다. 이름, 날짜, 가는 곳, 까닭은 화면을 그리는 쪽에 가지도 않는다.
function seenBy(user, trip) {
  if (trip === null || canReadTrip(user, trip)) return trip;
  const { id, vehicle_id, start_km, prev_km, end_km } = trip;
  return { id, vehicle_id, start_km, prev_km, end_km, secret: true };
}

// 마지막 계기판: 지금 타고 있으면 떠날 때 적은 것, 아니면 앞 기록의 끝
const withOpen = (vehicle, open) => ({ ...vehicle, open, last_km: open ? open.start_km : vehicle.prev_km });

// 모든 차와, 경영지원팀에게만 확인할 것. 아니면 gaps 는 null 이다.
export async function listVehicles(pool, user) {
  return readTx(pool, async (db) => {
    const { rows: vehicles } = await db.query(`${VEHICLE} ORDER BY v.stopped_at IS NOT NULL, v.name, v.id`);
    const { rows: open } = await db.query(`${TRIP} WHERE t.end_km IS NULL`);
    const gaps = canManageVehicles(user)
      ? (await db.query(`${TRIP} WHERE t.start_km <> t.prev_km AND t.checked_at IS NULL ORDER BY t.id`)).rows.filter(isUnchecked) : null;
    return {
      today: await todayInSeoul(db), gaps,
      vehicles: vehicles.map((v) => withOpen(v, seenBy(user, open.find((t) => t.vehicle_id === v.id) ?? null))),
    };
  });
}

// 차 하나와 최근 운행. 없으면 null.
export async function loadVehicle(pool, user, id) {
  if (!isId(id)) return null;
  return readTx(pool, async (db) => {
    const vehicle = await findVehicle(db, id);
    if (!vehicle) return null;
    const trips = (await db.query(`${TRIP} WHERE t.vehicle_id = $1 ORDER BY t.id DESC LIMIT ${RECENT}`, [id])).rows.map((t) => seenBy(user, t));
    const { rows: fixes } = await db.query(
      `SELECT f.trip_id, f.old_km, f.new_km, f.reason, u.display_name AS actor FROM vehicle_trip_fixes f JOIN users u ON u.id = f.actor_id
        WHERE f.trip_id = ANY($1::bigint[]) ORDER BY f.id`, [trips.filter((t) => !t.secret).map((t) => t.id)]);
    return { vehicle: withOpen(vehicle, trips.find(isOpen) ?? null), trips, fixes, today: await todayInSeoul(db) };
  });
}

// 이 운행이 어느 차의 것인가. 없으면 null.
export async function vehicleOfTrip(db, tripId) {
  if (!isId(tripId)) return null;
  return (await db.query('SELECT vehicle_id FROM vehicle_trips WHERE id = $1', [tripId])).rows[0]?.vehicle_id ?? null;
}

// 홈: 내가 탔고 어제나 그 앞에 떠났는데 안 돌아온 것
export const listMyLateTrips = async (db, user) => (await db.query(
  `${TRIP} WHERE t.driver_id = $1 AND t.end_km IS NULL AND t.out_on < ${TODAY} ORDER BY t.out_on, t.id`, [user.id])).rows;

// ── 쓰기 ─────────────────────────────────────
// 차의 줄을 잠근다. 같은 차의 떠남, 돌아옴, 고침, 확인, 사용 중지가 여기서 차례를 선다. 읽는 것은 잠근 다음이다.
async function lockVehicle(client, id) {
  const { rowCount } = isId(id) ? await client.query('SELECT 1 FROM vehicles WHERE id = $1 FOR UPDATE', [id]) : { rowCount: 0 };
  if (rowCount === 0) fail(404, '없는 차입니다.');
  return findVehicle(client, id);
}

// 저장이 끝날 때까지 퇴사나 부서 이동과 섞이지 않게 잠그고 다시 읽은 나. 기다리는 사이에 퇴사 처리됐으면 403.
async function lockMe(client, req) {
  await client.query('SELECT 1 FROM users WHERE id = $1 FOR SHARE', [req.user.id]);
  const { rows: [me] } = await client.query(
    `SELECT u.id::int AS id, d.name AS "departmentName" FROM users u JOIN departments d ON d.id = u.department_id WHERE u.id = $1 AND ${employed('u')}`, [req.user.id]);
  return me ?? fail(403, '재직 중인 사람만 할 수 있습니다.');
}

export async function createVehicle(pool, { values, req }) {
  try {
    return await withTransaction(pool, async (client) => {
      await mustBeOn(client, 'vehicles');
      if (!canManageVehicles(await lockMe(client, req))) fail(403, '차는 경영지원팀만 넣을 수 있습니다.');
      const name = readText(values.name, { name: '부르는 이름', max: NAME_MAX });
      const startKm = readKm(values.start_km, '처음 계기판');
      const { rows: [{ id }] } = await client.query('INSERT INTO vehicles(name, start_km) VALUES ($1, $2) RETURNING id', [name, startKm]);
      await record(client, req, { action: 'vehicle.create', resourceType: 'vehicle', resourceId: id });
      return id;
    });
  } catch (e) {
    if (e.code === '23505' && e.constraint === 'vehicles_name_key') fail(409, '같은 이름의 차가 이미 있습니다.');
    throw e;
  }
}

export async function stopVehicle(pool, { id, req }) {
  await withTransaction(pool, async (client) => {
    const vehicle = await lockVehicle(client, id);
    const me = await lockMe(client, req);
    if (vehicle.stopped) fail(409, '이미 사용 중지한 차입니다.');
    if (await openTrip(client, id)) fail(409, '타고 있는 차는 사용 중지할 수 없습니다. 돌아온 계기판을 먼저 적어 주세요.');
    if (!canManageVehicles(me)) fail(403, '사용 중지는 경영지원팀만 할 수 있습니다.');
    await client.query('UPDATE vehicles SET stopped_at = clock_timestamp() WHERE id = $1', [id]);
    await record(client, req, { action: 'vehicle.stop', resourceType: 'vehicle', resourceId: id });
  });
}

// 떠난다. 차의 번호를 돌려준다. 같은 사람이 같은 submit_key 를 또 보내면 다른 것은 보지 않고 처음 저장한 것의 차다.
export async function startTrip(pool, { vehicleId, values, req }) {
  const saved = async (db) => {
    if (!isKey(values.submit_key)) return null;
    const { rows: [found] } = await db.query('SELECT vehicle_id, driver_id FROM vehicle_trips WHERE submit_key = $1', [values.submit_key]);
    if (!found) return null;
    return Number(found.driver_id) === req.user.id ? found.vehicle_id : fail(409, '이 화면의 확인 값은 이미 쓰였습니다. 내용을 확인하고 다시 눌러 주세요.', { fresh: true });
  };
  const before = await saved(pool);
  if (before !== null) return before;

  try {
    return await withTransaction(pool, async (client) => {
      await mustBeOn(client, 'vehicles');
      const vehicle = await lockVehicle(client, vehicleId);
      const again = await saved(client);   // 같은 키가 동시에 와서 앞의 것을 기다렸다
      if (again !== null) return again;
      const me = await lockMe(client, req);
      if (vehicle.stopped) fail(409, '사용 중지한 차입니다.');
      const open = await openTrip(client, vehicleId);
      if (open) fail(409, Number(open.driver_id) === me.id ? '이미 이 차를 타고 있습니다.' : '다른 사람이 타고 있습니다. 떠난 것으로 적지 않았습니다.');
      if (!isKey(values.submit_key)) fail(400, '화면의 확인 값이 없습니다. 내용을 확인하고 다시 눌러 주세요.', { fresh: true });

      const trip = { prev_km: vehicle.prev_km, start_km: readKm(values.start_km, '떠날 때 계기판') };
      const purpose = readText(values.purpose, { name: '가는 곳과 일', max: PURPOSE_MAX });
      const differs = trip.start_km !== trip.prev_km;
      if (differs && values.gap_reason.trim() === '') {
        fail(400, `앞 기록의 끝은 ${kmText(trip.prev_km)}, 떠날 때는 ${kmText(trip.start_km)} 입니다. ${gapText(trip)}. 맞으면 까닭을 적고 다시 눌러 주세요.`, { askReason: true });
      }
      const reason = differs ? readText(values.gap_reason, { name: '까닭', max: REASON_MAX }) : null;
      // 까닭은 화면에서 본 차이에 대한 것이다. 그사이 앞 기록이 바뀌었으면 새 숫자를 보고 다시 누르게 한다.
      if (differs && values.prev_km !== '' && values.prev_km !== String(trip.prev_km)) {
        fail(409, `이 화면을 연 뒤에 앞 기록의 끝이 ${kmText(trip.prev_km)} 로 바뀌었습니다. ${gapText(trip)}. 숫자와 까닭을 다시 보고 눌러 주세요.`, { askReason: true });
      }
      const { rows: [{ id }] } = await client.query(
        `INSERT INTO vehicle_trips(vehicle_id, driver_id, out_on, start_km, prev_km, gap_reason, purpose, created_at, submit_key)
         VALUES ($1, $2, $3::date, $4, $5, $6, $7, clock_timestamp(), $8) RETURNING id`,
        [vehicleId, me.id, await todayInSeoul(client), trip.start_km, trip.prev_km, reason, purpose, values.submit_key]);
      await record(client, req, { action: 'trip.start', resourceType: 'trip', resourceId: id });
      return vehicle.id;
    });
  } catch (e) {
    // 같은 키가 다른 차로 동시에 왔다. UNIQUE 가 하나만 받았다.
    if (e.code === '23505' && e.constraint === 'vehicle_trips_submit_key_key') return saved(pool);
    throw e;
  }
}

// 운행 하나에 ACTIONS 의 일을 한다. 차례대로: 없으면 404, 지금 상태에서 안 되면 409, 할 수 없는 사람이면 403, 옛 화면이면 409, 틀린 값이면 400.
export async function changeTrip(pool, { id, kind, values, req }) {
  const action = ACTIONS[kind];
  await withTransaction(pool, async (client) => {
    await lockVehicle(client, await vehicleOfTrip(client, id));
    const me = await lockMe(client, req);
    const [trip, today] = [await findTrip(client, id), await todayInSeoul(client)];
    const why = action.whyNot(trip, today);
    if (why) fail(409, why);
    if (!action.can(me, trip)) fail(403, action.only);
    if (values.rev !== String(trip.rev)) fail(409, '저장하지 않았습니다. 이 화면을 연 뒤에 바뀐 것이 있습니다. 지금 숫자를 확인하고 다시 눌러 주세요.');
    await action.save(client, trip, values, me, today);
    await record(client, req, { action: `trip.${kind}`, resourceType: 'trip', resourceId: id });
  });
}
