// 부서 달력 (51편): calendar_entries(외근·바쁨)를 읽고 바꾸는 일은 이 파일에만 둔다.
// 휴가는 leave.js, 회의는 rooms.js 에서 볼 때마다 읽는다. 베껴 저장하지 않으므로 취소하면 여기서도 바로 사라진다.
// 다른 사람에게 보이지 않을 것은 화면에서 가리지 않고 여기서 아예 넣지 않는다.
// 오늘과 지금은 DB 시계, 한국 시간이다. 날짜는 'YYYY-MM-DD', 시각은 'HH:MM' 글자다.
import { isDay } from './approval-delegation.js';
import { addDays } from './attendance.js';
import { record } from './audit.js';
import { withTransaction } from './db.js';
import { employed } from './employed.js';
import { leaveTakenOf } from './leave.js';
import { CLOSE, ENDS, OPEN, SLOT, STARTS } from './room-times.js';
import { bookingsOf, roomClock } from './rooms.js';
import { WORK_RULES } from './work-rules.js';

export const AHEAD_DAYS = 60;   // 오늘부터 며칠 뒤까지 넣을 수 있나 (그 마지막 날도 된다)
export const TITLE_MAX = 100;
export const PARTS = { day: '하루', am: '오전', pm: '오후', half: '반나절' };   // half 는 오전인지 오후인지 모르는 반차

// 업무 오류. status 는 응답 코드, message 는 화면에 보여 줄 말이다. on 은 지우려던 일정의 날짜.
export class CalendarError extends Error {
  constructor(status, message, { on = null } = {}) { super(message); this.status = status; this.on = on; }
}
const bad = (message) => { throw new CalendarError(400, message); };

const same = (a, b) => String(a) === String(b);
const weekday = (day) => new Date(`${day}T00:00:00Z`).getUTCDay();
const isWeekend = (day) => weekday(day) === 0 || weekday(day) === 6;

// 그날이 든 주의 월요일
export const mondayOf = (day) => addDays(day, -((weekday(day) + 6) % 7));
// 월요일부터 금요일까지
export const weekdaysFrom = (monday) => [0, 1, 2, 3, 4].map((n) => addDays(monday, n));
// 그날이 주말이면 다음 월요일
export const nextWeekday = (day) => (isWeekend(day) ? addDays(mondayOf(day), 7) : day);

export async function calendarClock(db) {
  const { today, now } = await roomClock(db);
  return { today, now, last: addDays(today, AHEAD_DAYS) };
}

export async function listDepartments(db) {
  return (await db.query('SELECT id, name FROM departments ORDER BY id')).rows;
}

// 지금 재직 중이고 지금 그 부서인 사람. 지난 주를 볼 때도 같다.
async function peopleIn(db, departmentId) {
  return (await db.query(
    `SELECT u.id, u.display_name AS name FROM users u WHERE u.department_id = $1 AND ${employed('u')} ORDER BY u.id`, [departmentId])).rows;
}

const partOf = (leave) => (leave.days >= 1 ? 'day' : leave.half ?? 'half');

// 놓을 순서. 시각이 없는 쉼은 하루·오전·반나절이 맨 앞이고, 오후는 점심이 끝나는 시각에 놓는다.
const sortKey = (e) => e.start ?? (e.part === 'pm' ? WORK_RULES.breakEnd : '');

// 한 주의 달력. 화면에 내보낼 것만 돌려준다. 해당하지 않는 칸은 키 자체가 없다.
//   [{ user_id, name, days: { 'YYYY-MM-DD': [{ kind, start, end, part, room, title }] } }]
//   off 는 part(PARTS 의 키)만, meeting 은 start·end·room, busy 와 남의 out 은 start·end, 보는 사람 본인의 out 만 title 이 더 있다.
//   withRooms 가 false 면 회의를 읽지 않는다 (회의실을 껐을 때. 98편).
export async function weekBoard(db, viewer, { departmentId, monday, withRooms = true }) {
  const days = weekdaysFrom(monday);
  const [from, to] = [days[0], days.at(-1)];
  const people = await peopleIn(db, departmentId);
  const ids = people.map((p) => p.id);
  const [leaves, bookings, { rows: entries }] = await Promise.all([
    leaveTakenOf(db, ids, from, to),
    withRooms ? bookingsOf(db, ids, from, to) : [],
    // 남의 제목은 DB 에서 읽어 오지도 않는다.
    db.query(
      `SELECT user_id, kind, CASE WHEN user_id = $4 THEN title END AS title,
              to_char(starts_at AT TIME ZONE 'Asia/Seoul', 'YYYY-MM-DD') AS on_day,
              to_char(starts_at AT TIME ZONE 'Asia/Seoul', 'HH24:MI') AS start,
              to_char(ends_at AT TIME ZONE 'Asia/Seoul', 'HH24:MI') AS "end"
         FROM calendar_entries
        WHERE cancelled_at IS NULL AND user_id = ANY($1::bigint[])
          AND starts_at >= $2::date::timestamp AT TIME ZONE 'Asia/Seoul'
          AND starts_at < ($3::date + 1)::timestamp AT TIME ZONE 'Asia/Seoul'
        ORDER BY starts_at, ends_at, id`, [ids, from, to, viewer.id]),
  ]);

  const board = new Map(people.map((p) => [String(p.id), {
    user_id: p.id, name: p.name, days: Object.fromEntries(days.map((d) => [d, []])),
  }]));
  const put = (row, event) => board.get(String(row.user_id)).days[row.on_day]?.push(event);
  for (const l of leaves) put(l, { kind: 'off', part: partOf(l) });
  for (const b of bookings) put(b, { kind: 'meeting', start: b.start, end: b.end, room: b.room });
  for (const e of entries) {
    put(e, { kind: e.kind, start: e.start, end: e.end, ...(e.kind === 'out' && same(e.user_id, viewer.id) ? { title: e.title } : {}) });
  }
  const rows = [...board.values()];
  for (const r of rows) {
    for (const list of Object.values(r.days)) list.sort((a, b) => (sortKey(a) < sortKey(b) ? -1 : sortKey(a) > sortKey(b) ? 1 : 0));
  }
  // 내 줄이 맨 위. 나머지는 번호 순서 그대로다.
  return rows.sort((a, b) => Number(same(b.user_id, viewer.id)) - Number(same(a.user_id, viewer.id)));
}

// 그날 쉬는 사람 [{ name, part }]. 회의실 예약 화면이 쓴다. 결재가 끝난 휴가만이고, 까닭은 읽지 않는다.
export async function offOn(db, departmentId, on) {
  const people = await peopleIn(db, departmentId);
  const leaves = await leaveTakenOf(db, people.map((p) => p.id), on, on);
  return people.flatMap((p) => leaves.filter((l) => same(l.user_id, p.id)).map((l) => ({ name: p.name, part: partOf(l) })));
}

// 본인이 그 주에 넣은 외근·바쁨. 지우는 단추에 쓸 번호가 있다. 본인 것만 읽으므로 제목도 있다.
export async function ownEntries(db, userId, monday) {
  return (await db.query(
    `SELECT id, kind, title, ends_at <= clock_timestamp() AS is_over,
            to_char(starts_at AT TIME ZONE 'Asia/Seoul', 'YYYY-MM-DD') AS on_day,
            to_char(starts_at AT TIME ZONE 'Asia/Seoul', 'HH24:MI') AS start,
            to_char(ends_at AT TIME ZONE 'Asia/Seoul', 'HH24:MI') AS "end"
       FROM calendar_entries
      WHERE cancelled_at IS NULL AND user_id = $1
        AND starts_at >= $2::date::timestamp AT TIME ZONE 'Asia/Seoul'
        AND starts_at < ($2::date + 7)::timestamp AT TIME ZONE 'Asia/Seoul'
      ORDER BY starts_at, ends_at, id`, [userId, monday])).rows;
}

// DB 를 보지 않고 알 수 있는 규칙. 저장할 제목을 돌려준다 (바쁨은 null).
function checkInput({ kind, on, start, end, title }) {
  if (kind !== 'out' && kind !== 'busy') bad('외근과 바쁨만 넣을 수 있습니다. 휴가는 휴가 신청에서, 회의는 회의실 예약에서 저절로 나옵니다.');
  const text = title.trim();
  if (kind === 'busy' && text !== '') bad('‘바쁨’에는 이유를 적지 않습니다. 적은 글은 저장하지 않았습니다. 시간만 넣어 주세요.');
  if (!isDay(on)) bad('날짜는 실제로 있는 날로 적어 주세요.');
  if (isWeekend(on)) bad('달력은 월요일부터 금요일까지만 보여 줍니다. 주말에는 넣을 수 없습니다.');
  if (!STARTS.includes(start) || !ENDS.includes(end)) bad(`시작과 끝은 ${OPEN} 부터 ${CLOSE} 사이에서 ${SLOT}분 단위로 골라 주세요.`);
  if (end <= start) bad('끝나는 시각은 시작하는 시각보다 늦어야 합니다.');
  if (kind === 'busy') return null;
  if (text === '' || [...text].length > TITLE_MAX) bad(`외근의 업무 제목은 1자에서 ${TITLE_MAX}자 사이로 적어 주세요.`);
  if (/\p{Cc}/u.test(text)) bad('제목에 쓸 수 없는 글자가 있습니다. 한 줄로 적어 주세요.');
  return text;
}

// 본인의 외근이나 바쁨을 넣는다. 규칙에 안 맞으면 CalendarError(400).
export async function createEntry(pool, { kind, on, start, end, title, req }) {
  const text = checkInput({ kind, on, start, end, title });
  await withTransaction(pool, async (client) => {
    const clock = await calendarClock(client);
    if (on < clock.today || on > clock.last) bad(`오늘(${clock.today})부터 ${clock.last} 까지만 넣을 수 있습니다.`);
    // 끝난 것은 지울 수 없으므로, 잘못 넣고 못 지우는 일이 없게 넣을 때도 막는다.
    if (on === clock.today && end <= clock.now) bad('이미 끝난 시간은 넣을 수 없습니다.');
    const { rows: [made] } = await client.query(
      `INSERT INTO calendar_entries(user_id, kind, title, starts_at, ends_at)
       VALUES ($1, $2, $3, ($4::date + $5::time) AT TIME ZONE 'Asia/Seoul', ($4::date + $6::time) AT TIME ZONE 'Asia/Seoul')
       RETURNING id`, [req.user.id, kind, text, on, start, end]);
    // 종류와 제목은 기록에 넣지 않는다.
    await record(client, req, { action: 'calendar.create', resourceType: 'calendar_entry', resourceId: made.id });
  });
}

// 지운다(cancelled_at). 일정의 날짜를 돌려준다. 없거나 남의 것이면 null, 이미 지웠거나 끝났으면 CalendarError(409).
export async function cancelEntry(pool, { entryId, req }) {
  if (!/^\d{1,15}$/.test(entryId)) return null;
  const result = await withTransaction(pool, async (client) => {
    const { rows: [e] } = await client.query(
      `SELECT id, user_id, cancelled_at IS NOT NULL AS is_cancelled,
              to_char(starts_at AT TIME ZONE 'Asia/Seoul', 'YYYY-MM-DD') AS on_day
         FROM calendar_entries WHERE id = $1 FOR UPDATE`, [entryId]);
    if (!e) return null;
    if (!same(e.user_id, req.user.id)) return { denied: true };
    if (e.is_cancelled) throw new CalendarError(409, '이미 지운 일정입니다.', { on: e.on_day });
    const { rowCount } = await client.query(
      'UPDATE calendar_entries SET cancelled_at = clock_timestamp() WHERE id = $1 AND ends_at > clock_timestamp()', [e.id]);
    if (rowCount === 0) throw new CalendarError(409, '이미 지난 일정은 지울 수 없습니다.', { on: e.on_day });
    await record(client, req, { action: 'calendar.cancel', resourceType: 'calendar_entry', resourceId: e.id });
    return { on: e.on_day };
  });
  if (result?.denied) {
    await record(pool, req, { action: 'calendar.cancel', resourceType: 'calendar_entry', resourceId: entryId, result: 'denied' });
    return null;
  }
  return result?.on ?? null;
}
