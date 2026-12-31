// 회의실 화면: 하루 시간표, 예약 쓰기, 취소. 예약은 회사 안의 모든 사람에게 보인다.
import express from 'express';
import { requireLogin } from '../auth.js';
import { isDay } from '../approval-delegation.js';
import { addDays } from '../attendance.js';
import { record } from '../audit.js';
import { PARTS, offOn } from '../calendar.js';
import {
  AHEAD_DAYS, RoomError, TITLE_MAX, activeRooms, book, cancelBooking, conflictInfo, dayBoard, defaultEnd, firstStart, roomClock,
} from '../rooms.js';
import { CLOSE, ENDS, MAX_MINUTES, OPEN, SLOT, STARTS } from '../room-times.js';
import { layout, esc, csrfField, notFound } from '../views.js';

const WEEKDAYS = '일월화수목금토';
const FIELDS = ['room', 'on', 'start', 'end', 'title'];
// 요청에서 쓰는 칸만, 글자 하나인 것만 읽는다.
const pick = (from) => Object.fromEntries(FIELDS.map((k) => [k, typeof from?.[k] === 'string' ? from[k] : '']));
const newUrl = (fields) => esc(`/rooms/new?${decodeURIComponent(new URLSearchParams(fields).toString())}`);
const dayLabel = (on) => `${on} (${WEEKDAYS[new Date(`${on}T00:00:00Z`).getUTCDay()]})`;
const bookedBy = (b) => `${esc(b.booked_by)}${b.has_left ? ' <span class="tag gray">퇴사</span>' : ''}`;

export function roomRoutes(pool) {
  const r = express.Router();
  r.use('/rooms', requireLogin);

  r.get('/rooms', async (req, res) => {
    const clock = await roomClock(pool);
    const on = isDay(req.query.on) ? req.query.on : clock.today;
    const isOpen = firstStart(on, clock) !== null;
    const rooms = await dayBoard(pool, on, clock);

    const cancelForm = (b) => `<form method="post" action="/rooms/bookings/${b.id}/cancel">${csrfField(req)}<button class="btn ghost" aria-label="${esc(`${b.start} ${b.title} 취소`)}">취소</button></form>`;
    const booking = (b) => `<li class="booking" data-booking="${b.id}"><b class="time">${b.start}~${b.end}</b>
<div>${esc(b.title)}</div><div class="meta">${bookedBy(b)}</div>
${String(b.user_id) === String(req.user.id) && !b.is_over ? cancelForm(b) : ''}</li>`;
    const free = (room, s) => `<li class="free"><span class="time">${s.start}~${s.end}</span> <span class="meta">비어 있음</span>
<a href="${newUrl({ room: room.id, on, start: s.start })}" aria-label="${esc(`${room.name} ${s.start} 부터 예약`)}">예약</a></li>`;
    const card = (room) => `<section class="card" data-room="${room.id}"><h2>${esc(room.name)} <span class="meta">${room.seats}명</span>${room.active ? '' : ' <span class="tag gray">쓰지 않음</span>'}</h2>
${room.slots.length ? `<ul>${room.slots.map((s) => (s.id ? booking(s) : free(room, s))).join('\n')}</ul>` : '<p class="meta">예약이 없습니다.</p>'}</section>`;
    const link = (day, label) => (isDay(day) ? `<a class="btn ghost" href="/rooms?on=${day}">${label}</a>` : '');

    res.send(layout(req, {
      title: '회의실', active: 'rooms',
      body: `<div class="bar"><h1>회의실</h1><a class="btn" href="${newUrl({ on: isOpen ? on : clock.today })}">예약하기</a></div>
<div class="row">${link(addDays(on, -1), '앞 날')}<b>${dayLabel(on)}</b>${on === clock.today ? '<span class="tag gray">오늘</span>' : ''}${link(addDays(on, 1), '다음 날')}${on === clock.today ? '' : '<a href="/rooms">오늘로</a>'}</div>
${isOpen ? '' : `<p class="notice">이 날에는 새로 예약할 수 있는 시간이 없습니다. 오늘부터 ${AHEAD_DAYS}일 뒤(${clock.last})까지, 아직 시작하지 않은 시각만 예약할 수 있습니다.</p>`}
<div class="rooms">${rooms.map(card).join('\n')}</div>
<p class="meta">시간을 바꾸려면 취소하고 다시 예약합니다. 이미 시작한 회의를 취소하면 예약 전체가 취소됩니다. 남의 예약은 관리자도 취소하지 못합니다.</p>`,
    }));
  });

  // values 는 쓰던 내용. conflict 는 겹쳤을 때만 있다.
  async function form(req, values, { error = '', conflict = null } = {}) {
    const [rooms, clock] = await Promise.all([activeRooms(pool), roomClock(pool)]);
    // 고를 수 없는 값이 들어왔어도 쓰던 값을 그대로 보여 준다.
    const options = (list, value) => {
      const extra = list.some(([v]) => v === value) ? '' : `<option value="${esc(value)}" selected>${esc(value) || '골라 주세요'}</option>`;
      return extra + list.map(([v, label]) => `<option value="${esc(v)}"${v === value ? ' selected' : ''}>${esc(label)}</option>`).join('');
    };
    const times = (list) => list.map((t) => [t, t]);
    const freeLink = (s) => `<a class="btn ghost" data-free="${s.start}" href="${newUrl({ room: values.room, on: values.on, start: s.start, end: s.end })}">${s.start}~${s.end}</a>`;
    const conflictCard = () => `<div class="card" role="alert"><p class="error">${esc(error)}</p>
${conflict.conflicts.length ? `<ul>${conflict.conflicts.map((b) => `<li><b>${b.start}~${b.end}</b> ${esc(b.title)} · ${bookedBy(b)}</li>`).join('')}</ul>`
    : '<p>그사이 그 예약이 취소됐습니다. 다시 예약해 보세요.</p>'}
<h2>같은 길이로 비어 있는 시간</h2>
${conflict.free.length ? `<div class="row">${conflict.free.map(freeLink).join('')}</div>
<p class="meta">알려 드리는 것일 뿐 잡아 둔 것은 아닙니다. 누르면 제목은 다시 적어야 합니다.</p>` : '<p class="meta">이 날에는 같은 길이로 비어 있는 시간이 없습니다.</p>'}</div>`;
    // 그날 쉬는 사람: 내 부서만. 날짜가 아닌 값이 왔으면 보여 줄 것이 없다.
    const off = isDay(values.on) ? await offOn(pool, req.user.departmentId, values.on) : null;
    const offCard = off === null ? '' : `<section class="card"><h2>그날 쉬는 사람 <span class="meta">${dayLabel(values.on)} · ${esc(req.user.departmentName)}</span></h2>
<p data-off-count="${off.length}">${off.length ? off.map((p) => `${esc(p.name)} (${PARTS[p.part]})`).join(', ') : '이 부서에 쉬는 사람이 없습니다'}</p>
<p class="meta">날짜를 바꿨으면 위의 ‘그날 쉬는 사람 보기’를 눌러 주세요. 다른 부서는 <a href="/calendar?week=${values.on}">달력</a>에서 봅니다.</p></section>`;
    const plainError = error ? `<p class="error" role="alert">${esc(error)}</p>` : '';
    return layout(req, {
      title: '회의실 예약', active: 'rooms',
      body: `<p class="meta"><a href="/rooms${isDay(values.on) ? `?on=${values.on}` : ''}">회의실 시간표</a></p>
<h1>회의실 예약</h1>
${conflict ? conflictCard() : plainError}
<form class="card" method="post" action="/rooms/bookings">
${csrfField(req)}
<label>회의실 <select name="room" required>${options(rooms.map((x) => [String(x.id), `${x.name} (${x.seats}명)`]), values.room)}</select></label>
<label>날짜 <input type="date" name="on" value="${esc(values.on)}" min="${clock.today}" max="${clock.last}" required></label>
<label>시작 <select name="start" required>${options(times(STARTS), values.start)}</select></label>
<label>끝 <select name="end" required>${options(times(ENDS), values.end)}</select></label>
<label>제목 <input name="title" value="${esc(values.title)}" maxlength="${TITLE_MAX}" required></label>
<p class="notice">제목은 모두에게 보입니다</p>
<p class="meta">${OPEN}~${CLOSE}, ${SLOT}분 단위로 한 번에 ${MAX_MINUTES / 60}시간까지, ${clock.last} 까지 예약할 수 있습니다.</p>
<div class="row"><button class="primary">예약</button><button class="btn ghost" name="look" value="1" formnovalidate>그날 쉬는 사람 보기</button></div>
</form>
${offCard}`,
    });
  }

  r.get('/rooms/new', async (req, res) => {
    const values = pick(req.query);
    if (!isDay(values.on)) values.on = (await roomClock(pool)).today;
    if (values.end === '') values.end = await defaultEnd(pool, values);
    res.send(await form(req, values));
  });

  r.post('/rooms/bookings', async (req, res) => {
    const values = pick(req.body);
    // 예약하지 않고 쓰던 내용 그대로, 고른 날에 쉬는 사람만 다시 보여 준다. 스크립트를 쓰지 않아서 단추로 묻는다.
    if (req.body?.look === '1') return res.send(await form(req, values));
    try {
      await book(pool, { ...values, userId: req.user.id, req });
    } catch (e) {
      if (!(e instanceof RoomError)) throw e;
      const conflict = e.status === 409 ? await conflictInfo(pool, values) : null;
      return res.status(e.status).send(await form(req, values, { error: e.message, conflict }));
    }
    res.redirect(`/rooms?on=${values.on}`);
  });

  r.post('/rooms/bookings/:id/cancel', async (req, res) => {
    try {
      const on = await cancelBooking(pool, { bookingId: req.params.id, userId: req.user.id, req });
      if (on === null) return notFound(req, res);
      res.redirect(`/rooms?on=${on}`);
    } catch (e) {
      if (!(e instanceof RoomError)) throw e;
      if (e.status === 403) {
        await record(pool, req, { action: 'room.cancel', resourceType: 'room_booking', resourceId: req.params.id, result: 'denied' });
      }
      res.status(e.status).send(layout(req, {
        title: '취소할 수 없음', active: 'rooms',
        body: `<div class="empty"><h1>취소할 수 없습니다</h1><p>${esc(e.message)}</p><p><a href="/rooms?on=${e.on}">시간표로 돌아가기</a></p></div>`,
      }));
    }
  });

  return r;
}
