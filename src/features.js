// 쓰는 업무만 켜기 (98편): features, feature_events 를 읽고 바꾸는 일은 이 파일에만 둔다.
// 끌 수 있는 것의 목록은 아래의 FEATURES 하나다. 메뉴(views.js), 주소(routes/features.js), 홈(todos.js), 숫자(parcels.js), 달력이 모두 이것을 읽는다.
// 끄기는 지우기가 아니다. 업무의 표는 남은 일을 세느라 읽기만 한다. 켜져 있는지는 요청마다 DB 에서 읽는다.
// 잠그는 순서는 늘 features 줄 → 그 업무의 줄 → 사용자다. 기록(audit_events)에 까닭은 넣지 않는다. 업무 오류는 TaskError 다.
import { record } from './audit.js';
import { readTx, withTransaction } from './db.js';
import { employed } from './employed.js';
import { canManageUsers } from './policy.js';
import { TaskError, readText } from './tasks.js';

export const REASON_MAX = 200;
export const EVENTS_MAX = 20;   // 화면에 보이는 이력

const fail = (status, message) => { throw new TaskError(status, message); };
const counter = (sql) => async (db) => (await db.query(sql)).rows[0].n;

// key 이름, menu 메뉴의 key, path 주소의 앞부분, home 홈의 종류(todos.js 의 sourceKey. 없으면 null), what 무엇이 남은 일인지, left 남은 일을 세는 함수.
// 잠금을 기다린 뒤에도 맞게, 지금은 now() 가 아니라 clock_timestamp() 로 읽는다.
export const FEATURES = [
  {
    key: 'rooms', label: '회의실', menu: 'rooms', path: '/rooms', home: null, what: '아직 안 끝난 예약',
    left: counter('SELECT count(*)::int AS n FROM room_bookings WHERE cancelled_at IS NULL AND ends_at > clock_timestamp()'),
  },
  {
    key: 'vehicles', label: '회사 차', menu: 'vehicles', path: '/vehicles', home: 'trip', what: '돌아온 것을 안 적은 운행',
    left: counter('SELECT count(*)::int AS n FROM vehicle_trips WHERE end_km IS NULL'),
  },
  {
    key: 'courses', label: '교육', menu: 'courses', path: '/courses', home: 'course', what: '오늘이나 그 뒤에 여는 교육',
    left: counter("SELECT count(*)::int AS n FROM courses WHERE cancelled_at IS NULL AND held_on >= (clock_timestamp() AT TIME ZONE 'Asia/Seoul')::date"),
  },
  {
    key: 'parcels', label: '택배', menu: 'parcels', path: '/parcels', home: 'parcel', what: '받을 사람이 아직 못 받은 것',
    left: counter("SELECT count(*)::int AS n FROM parcels WHERE status IN ('here', 'held')"),
  },
];
export const findFeature = (key) => FEATURES.find((f) => f.key === key);

// ── 규칙 ─────────────────────────────────────
// 끌 수 있는가. 남은 일의 수만 본다.
export const canTurnOff = (left) => left === 0;

// off 는 꺼진 업무 이름의 Set 이다 (req.featuresOff). 로그인하지 않은 요청에는 없다.
export const isOff = (off, key) => Boolean(off?.has(key));
// 그 메뉴나 홈의 종류가 꺼진 업무의 것인가. part 는 'menu' 나 'home'.
export const hiddenBy = (off, part, value) => FEATURES.some((f) => f[part] === value && isOff(off, f.key));

// ── 읽기 ─────────────────────────────────────
export async function readOff(db) {
  return new Set((await db.query("SELECT key FROM features WHERE state = 'off'")).rows.map((r) => r.key));
}

// 켜고 끄는 화면: 목록의 순서대로 지금 상태와 남은 일, 그리고 최근 이력
export async function listFeatures(pool) {
  return readTx(pool, async (db) => {
    const { rows } = await db.query(
      'SELECT f.key, f.state, f.reason, f.rev, f.changed_at, u.display_name AS changed_name FROM features f LEFT JOIN users u ON u.id = f.changed_by');
    const features = [];
    for (const f of FEATURES) features.push({ ...f, ...rows.find((r) => r.key === f.key), left: await f.left(db) });
    const { rows: events } = await db.query(
      `SELECT e.key, e.kind, e.reason, e.created_at, u.display_name AS actor FROM feature_events e JOIN users u ON u.id = e.actor_id
        ORDER BY e.id DESC LIMIT ${EVENTS_MAX}`);
    return { features, events };
  });
}

// ── 쓰기 ─────────────────────────────────────
// 저장하려는데 그사이에 꺼졌다. 경로가 받지 않고 routes/features.js 의 closedError 가 닫힌 주소와 같은 404 로 답한다.
export class FeatureOffError extends Error {
  constructor(key) { super('지금 쓰지 않는 업무입니다'); this.key = key; }
}

// 남은 일을 늘릴 수 있는 저장이 트랜잭션의 맨 앞에서 부른다. 저장이 끝날 때까지 끄는 쪽이 기다린다.
export async function mustBeOn(client, key) {
  const { rows: [f] } = await client.query('SELECT state FROM features WHERE key = $1 FOR SHARE', [key]);
  if (f?.state !== 'on') throw new FeatureOffError(key);
}

// 켜거나 끈다. 차례대로: 관리자가 아니거나 없는 이름이면 404, 모르는 상태면 400, 이미 그 상태이거나 옛 화면이거나 남은 일이 있으면 409, 까닭이 틀리면 400.
export async function turnFeature(pool, { key, values, req }) {
  const feature = findFeature(key) ?? fail(404, '없는 업무입니다.');
  await withTransaction(pool, async (client) => {
    // 하던 저장이 끝나기를 여기서 기다린다. 그래서 아래의 남은 일에는 막 저장한 것도 들어 있다.
    const { rows: [now] } = await client.query('SELECT state, rev FROM features WHERE key = $1 FOR UPDATE', [key]);
    await client.query('SELECT 1 FROM users WHERE id = $1 FOR SHARE', [req.user.id]);
    const { rows: [me] } = await client.query(
      `SELECT u.id, ARRAY(SELECT role FROM user_roles WHERE user_id = u.id) AS roles FROM users u WHERE u.id = $1 AND ${employed('u')}`, [req.user.id]);
    if (!now || !canManageUsers(me)) fail(404, '없는 업무입니다.');

    const { state } = values;
    if (state !== 'on' && state !== 'off') fail(400, '켤지 끌지를 골라 주세요.');
    if (state === now.state) fail(409, state === 'on' ? '이미 켜져 있습니다.' : '이미 꺼져 있습니다.');
    if (values.rev !== String(now.rev)) fail(409, '저장하지 않았습니다. 이 화면을 연 뒤에 바뀐 것이 있습니다. 지금 상태를 확인하고 다시 눌러 주세요.');
    if (state === 'off') {
      const left = await feature.left(client);
      if (!canTurnOff(left)) fail(409, `끄지 않았습니다. 남은 일 ${left}건(${feature.what})이 있습니다. 남은 일을 끝내면 끌 수 있습니다.`);
    }
    const reason = state === 'on' && values.reason.trim() === '' ? null : readText(values.reason, { name: '까닭', max: REASON_MAX });

    await client.query(
      'UPDATE features SET state = $2, reason = $3, rev = rev + 1, changed_by = $4, changed_at = clock_timestamp() WHERE key = $1',
      [key, state, state === 'off' ? reason : null, req.user.id]);
    await client.query(
      'INSERT INTO feature_events(key, kind, reason, actor_id, created_at) VALUES ($1, $2, $3, $4, clock_timestamp())', [key, state, reason, req.user.id]);
    await record(client, req, { action: `feature.${state}`, resourceType: 'feature', detail: { key } });
  });
}
