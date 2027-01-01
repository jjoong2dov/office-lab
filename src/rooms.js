// 회의실 예약: rooms 와 room_bookings 를 읽고 바꾸는 일은 이 파일에만 둔다.
// 겹치는 예약을 마지막에 막는 것은 DB 의 배제 제약이다. 먼저 읽어 보고 정하지 않는다.
// 오늘과 지금은 DB 시계, 한국 시간이다.
import { isDay } from './approval-delegation.js';
import { addDays } from './attendance.js';
import { record } from './audit.js';
import { withTransaction } from './db.js';
import { mustBeOn } from './features.js';
import {
  CLOSE, ENDS, MAX_MINUTES, OPEN, SLOT, STARTS, freeSlots, gaps, nearest, overlaps, toMinutes, toTime,
} from './room-times.js';

export const AHEAD_DAYS = 30;   // 오늘부터 며칠 뒤까지 잡을 수 있나 (그 마지막 날도 된다)
export const TITLE_MAX = 100;
const SUGGESTIONS = 3;          // 겹쳤을 때 알려 줄 비어 있는 시간의 수
const DEFAULT_MINUTES = 60;     // 시작만 정하고 쓰기 화면을 열었을 때 채워 둘 길이

// 업무 오류. status 는 응답 코드, message 는 화면에 보여 줄 말이다. on 은 취소하려던 예약의 날짜.
export class RoomError extends Error {
  constructor(status, message, { on = null } = {}) { super(message); this.status = status; this.on = on; }
}
const bad = (message) => { throw new RoomError(400, message); };

// DB 시계의 한국 날짜와 시각. 잠금을 기다린 뒤에도 맞게 now() 가 아니라 clock_timestamp() 를 읽는다.
export async function roomClock(db) {
  const { rows: [c] } = await db.query(
    `SELECT to_char(t, 'YYYY-MM-DD') AS today, to_char(t, 'HH24:MI') AS now
       FROM (SELECT clock_timestamp() AT TIME ZONE 'Asia/Seoul' AS t OFFSET 0) x`);
  return { ...c, last: addDays(c.today, AHEAD_DAYS) };
}

// 그날 잡을 수 있는 가장 이른 시작 시각. 잡을 수 없는 날이거나 오늘 남은 칸이 없으면 null.
export function firstStart(on, clock) {
  if (on < clock.today || on > clock.last) return null;
  return on === clock.today ? STARTS.find((s) => s > clock.now) ?? null : OPEN;
}

// 그날의 취소되지 않은 예약. 이른 것부터.
async function bookingsOn(db, on, roomId = null) {
  const { rows } = await db.query(
    `SELECT b.id, b.room_id, b.user_id, b.title, u.display_name AS booked_by, u.status = 'left' AS has_left,
            to_char(b.starts_at AT TIME ZONE 'Asia/Seoul', 'HH24:MI') AS start,
            to_char(b.ends_at AT TIME ZONE 'Asia/Seoul', 'HH24:MI') AS "end",
            b.ends_at <= now() AS is_over
       FROM room_bookings b JOIN users u ON u.id = b.user_id
      WHERE b.cancelled_at IS NULL AND ($2::bigint IS NULL OR b.room_id = $2)
        AND b.starts_at >= $1::date::timestamp AT TIME ZONE 'Asia/Seoul'
        AND b.starts_at < ($1::date + 1)::timestamp AT TIME ZONE 'Asia/Seoul'
      ORDER BY b.starts_at`, [on, roomId]);
  return rows;
}

// 여러 사람이 from 부터 to 까지 잡은 예약 (51편의 달력). 이른 것부터. 제목은 읽지 않는다.
export async function bookingsOf(db, userIds, from, to) {
  return (await db.query(
    `SELECT b.user_id, r.name AS room, to_char(b.starts_at AT TIME ZONE 'Asia/Seoul', 'YYYY-MM-DD') AS on_day,
            to_char(b.starts_at AT TIME ZONE 'Asia/Seoul', 'HH24:MI') AS start,
            to_char(b.ends_at AT TIME ZONE 'Asia/Seoul', 'HH24:MI') AS "end"
       FROM room_bookings b JOIN rooms r ON r.id = b.room_id
      WHERE b.cancelled_at IS NULL AND b.user_id = ANY($1::bigint[])
        AND b.starts_at >= $2::date::timestamp AT TIME ZONE 'Asia/Seoul'
        AND b.starts_at < ($3::date + 1)::timestamp AT TIME ZONE 'Asia/Seoul'
      ORDER BY b.starts_at, b.id`, [userIds, from, to])).rows;
}

// 하루 시간표: 회의실마다 예약과 비어 있는 시간대를 시각 순서로. 쓰지 않는 회의실은 그날 예약이 남아 있을 때만 나온다.
export async function dayBoard(db, on, clock) {
  const bookings = await bookingsOn(db, on);
  const { rows: rooms } = await db.query('SELECT id, name, seats, active FROM rooms ORDER BY id');
  const from = firstStart(on, clock);
  return rooms.map((room) => {
    const mine = bookings.filter((b) => b.room_id === room.id);
    const free = room.active && from !== null ? gaps(mine, from) : [];
    return { ...room, bookings: mine, slots: [...mine, ...free].sort((a, b) => (a.start < b.start ? -1 : 1)) };
  }).filter((room) => room.active || room.bookings.length > 0);
}

export async function activeRooms(db) {
  return (await db.query('SELECT id, name, seats FROM rooms WHERE active ORDER BY id')).rows;
}

// 화면과 주소에서 온 번호. 숫자가 아니면 null.
const toId = (v) => (typeof v === 'string' && /^\d{1,15}$/.test(v) ? v : null);

// 쓰기 화면에 채워 둘 끝 시각: 시작에서 한 시간. 그 전에 다음 예약이 있으면 거기까지.
export async function defaultEnd(db, { room, on, start }) {
  if (!STARTS.includes(start)) return '';
  const wanted = toTime(Math.min(toMinutes(start) + DEFAULT_MINUTES, toMinutes(CLOSE)));
  if (toId(room) === null || !isDay(on)) return wanted;
  const gap = gaps(await bookingsOn(db, on, room), start)[0];
  return gap?.start === start && gap.end < wanted ? gap.end : wanted;
}

// DB 를 보지 않고 알 수 있는 규칙. 맞으면 다듬은 제목을 돌려준다.
function checkInput({ on, start, end, title }) {
  if (!isDay(on)) bad('날짜는 실제로 있는 날로 적어 주세요.');
  if (!STARTS.includes(start) || !ENDS.includes(end)) bad(`시작과 끝은 ${OPEN} 부터 ${CLOSE} 사이에서 ${SLOT}분 단위로 골라 주세요.`);
  if (end <= start) bad('끝나는 시각은 시작하는 시각보다 늦어야 합니다.');
  if (toMinutes(end) - toMinutes(start) > MAX_MINUTES) bad(`한 번에 ${MAX_MINUTES / 60}시간까지만 예약할 수 있습니다.`);
  const text = title.trim();
  if (text === '' || [...text].length > TITLE_MAX) bad(`제목은 1자에서 ${TITLE_MAX}자 사이로 적어 주세요.`);
  if (/\p{Cc}/u.test(text)) bad('제목에 쓸 수 없는 글자가 있습니다. 한 줄로 적어 주세요.');
  return text;
}

// 예약한다. 규칙에 안 맞으면 RoomError(400), 겹치면 RoomError(409).
export async function book(pool, { userId, room, on, start, end, title, req }) {
  const text = checkInput({ on, start, end, title });
  try {
    await withTransaction(pool, async (client) => {
      await mustBeOn(client, 'rooms');
      // 회의실 줄을 잠가 같은 회의실의 예약을 차례로 넣는다. 겹침을 막는 것은 아래의 배제 제약이고, 이 잠금은
      // 동시에 들어온 겹치는 줄끼리 서로를 기다리다 교착(40P01)으로 끊기는 일을 막는다.
      const found = toId(room) !== null
        && (await client.query('SELECT 1 FROM rooms WHERE id = $1 AND active FOR NO KEY UPDATE', [room])).rowCount > 0;
      if (!found) bad('예약할 수 있는 회의실을 골라 주세요.');

      const clock = await roomClock(client);
      if (on < clock.today || on > clock.last) bad(`오늘(${clock.today})부터 ${clock.last} 까지만 예약할 수 있습니다.`);
      const first = firstStart(on, clock);
      if (first === null || start < first) bad('이미 시작한 시각은 예약할 수 없습니다.');

      const { rows: [made] } = await client.query(
        `INSERT INTO room_bookings(room_id, user_id, title, starts_at, ends_at)
         VALUES ($1, $2, $3, ($4::date + $5::time) AT TIME ZONE 'Asia/Seoul', ($4::date + $6::time) AT TIME ZONE 'Asia/Seoul')
         RETURNING id`, [room, userId, text, on, start, end]);
      await record(client, req, { action: 'room.book', resourceType: 'room_booking', resourceId: made.id });
    });
  } catch (e) {
    if (e.code === '23P01') throw new RoomError(409, '그 시간에 이미 다른 예약이 있습니다.');
    throw e;
  }
}

// 겹쳤을 때 보여 줄 것: 겹친 예약과, 그날 같은 길이로 비어 있는 시간. 알려 줄 뿐 잡아 두지 않는다.
export async function conflictInfo(db, { room, on, start, end }) {
  const [bookings, clock] = await Promise.all([bookingsOn(db, on, room), roomClock(db)]);
  const first = firstStart(on, clock);
  const free = first === null ? []
    : freeSlots(bookings, toMinutes(end) - toMinutes(start)).filter((s) => s.start >= first);
  return {
    conflicts: bookings.filter((b) => overlaps(b, { start, end })),
    free: nearest(free, start, SUGGESTIONS),
  };
}

// 취소한다. 예약의 날짜를 돌려준다. 없으면 null. 남의 것은 403, 이미 취소했거나 끝났으면 409.
export async function cancelBooking(pool, { bookingId, userId, req }) {
  if (toId(bookingId) === null) return null;
  return withTransaction(pool, async (client) => {
    const { rows: [b] } = await client.query(
      `SELECT id, user_id, cancelled_at IS NOT NULL AS is_cancelled,
              to_char(starts_at AT TIME ZONE 'Asia/Seoul', 'YYYY-MM-DD') AS on_day
         FROM room_bookings WHERE id = $1 FOR UPDATE`, [bookingId]);
    if (!b) return null;
    const refuse = (status, message) => { throw new RoomError(status, message, { on: b.on_day }); };
    if (String(b.user_id) !== String(userId)) refuse(403, '예약한 사람만 취소할 수 있습니다. 급하면 예약한 사람에게 부탁해 주세요.');
    if (b.is_cancelled) refuse(409, '이미 취소한 예약입니다.');
    const { rowCount } = await client.query(
      'UPDATE room_bookings SET cancelled_at = clock_timestamp() WHERE id = $1 AND ends_at > clock_timestamp()', [b.id]);
    if (rowCount === 0) refuse(409, '이미 끝난 예약은 취소할 수 없습니다.');
    await record(client, req, { action: 'room.cancel', resourceType: 'room_booking', resourceId: b.id });
    return b.on_day;
  });
}
