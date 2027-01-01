// 부서 달력 화면 (51편): 한 주 보기, 외근·바쁨 넣기와 지우기. 재직자는 누구나 모든 부서를 본다.
// 무엇이 보이는지는 calendar.js 의 weekBoard 가 정한다. 여기서는 받은 것을 그리기만 한다.
import express from 'express';
import { requireLogin } from '../auth.js';
import { isDay } from '../approval-delegation.js';
import { addDays } from '../attendance.js';
import {
  AHEAD_DAYS, CalendarError, PARTS, TITLE_MAX, calendarClock, cancelEntry, createEntry, listDepartments, mondayOf, nextWeekday,
  ownEntries, weekBoard, weekdaysFrom,
} from '../calendar.js';
import { isOff } from '../features.js';
import { holidayNames } from '../leave.js';
import { CLOSE, ENDS, OPEN, SLOT, STARTS } from '../room-times.js';
import { layout, esc, csrfField, notFound } from '../views.js';

const WEEKDAYS = '일월화수목금토';
const KINDS = { off: '쉼', meeting: '회의', out: '외근', busy: '바쁨' };
const FIELDS = ['kind', 'on', 'start', 'end', 'title'];
const BUSY_NOTE = '개인 일은 ‘바쁨’으로 시간만 공유됩니다. 이유를 적는 칸은 없습니다.';

// 요청에서 쓰는 칸만, 글자 하나인 것만 읽는다.
const pick = (from) => Object.fromEntries(FIELDS.map((k) => [k, typeof from?.[k] === 'string' ? from[k] : '']));
const dayLabel = (day) => `${Number(day.slice(5, 7))}/${Number(day.slice(8))} (${WEEKDAYS[new Date(`${day}T00:00:00Z`).getUTCDay()]})`;

function eventBox(e) {
  const what = e.kind === 'off' ? `${KINDS.off} · ${PARTS[e.part]}` : `<span class="time">${e.start}~${e.end}</span> ${KINDS[e.kind]}`;
  const more = e.room ?? e.title;
  return `<div class="ev" data-kind="${e.kind}">${what}${more === undefined ? '' : ` · ${esc(more)}`}</div>`;
}

export function calendarRoutes(pool) {
  const r = express.Router();
  r.use('/calendar', requireLogin);

  r.get('/calendar', async (req, res) => {
    const [clock, departments] = await Promise.all([calendarClock(pool), listDepartments(pool)]);
    const dept = departments.find((d) => String(d.id) === req.query.dept) ?? departments.find((d) => String(d.id) === String(req.user.departmentId));
    const thisMonday = mondayOf(clock.today);
    const monday = isDay(req.query.week) ? mondayOf(req.query.week) : thisMonday;
    const days = weekdaysFrom(monday);
    const withRooms = !isOff(req.featuresOff, 'rooms');
    const [board, holidays, mine] = await Promise.all([
      weekBoard(pool, req.user, { departmentId: dept.id, monday, withRooms }),
      holidayNames(pool, days[0], days.at(-1)),
      ownEntries(pool, req.user.id, monday),
    ]);

    const away = (day) => board.filter((p) => p.days[day].some((e) => e.kind === 'off')).length;
    const today = (day) => (day === clock.today ? ' class="today"' : '');
    const head = (day) => `<th scope="col" data-day="${day}" data-away="${away(day)}"${today(day)}>${dayLabel(day)}${day === clock.today ? ' <span class="tag">오늘</span>' : ''}
${holidays.has(day) ? `<div class="holiday">${esc(holidays.get(day))}</div>` : ''}<div class="meta">쉼 ${away(day)}명</div></th>`;
    const row = (p) => `<tr><th scope="row">${esc(p.name)}${String(p.user_id) === String(req.user.id) ? ' <span class="tag gray">나</span>' : ''}</th>
${days.map((day) => `<td${today(day)}>${p.days[day].map(eventBox).join('')}</td>`).join('')}</tr>`;
    const weekLink = (day, label) => (isDay(day) ? `<a class="btn ghost" href="/calendar?dept=${dept.id}&amp;week=${day}">${label}</a>` : '');
    const cancelForm = (e) => `<form class="inline" method="post" action="/calendar/${e.id}/cancel">${csrfField(req)}<button class="btn ghost" aria-label="${dayLabel(e.on_day)} ${e.start} ${KINDS[e.kind]} 지우기">지우기</button></form>`;
    const own = (e) => `<li class="row"><span>${dayLabel(e.on_day)} <span class="time">${e.start}~${e.end}</span> ${KINDS[e.kind]}${e.title === null ? '' : ` · ${esc(e.title)}`}</span>${e.is_over ? '<span class="meta">지남</span>' : cancelForm(e)}</li>`;
    const newOn = nextWeekday(monday > clock.today ? monday : clock.today);

    res.send(layout(req, {
      title: '달력', active: 'calendar',
      body: `<div class="bar"><h1>${esc(dept.name)} 달력</h1><a class="btn" href="/calendar/new?on=${newOn}">외근·바쁨 넣기</a></div>
<form class="row search" method="get" action="/calendar"><input type="hidden" name="week" value="${monday}">
<select name="dept" aria-label="부서">${departments.map((d) => `<option value="${d.id}"${d.id === dept.id ? ' selected' : ''}>${esc(d.name)}</option>`).join('')}</select><button class="btn ghost">부서 보기</button></form>
<div class="row weeks">${weekLink(addDays(monday, -7), '앞 주')}<b>${monday} ~ ${days.at(-1)}</b>${weekLink(addDays(monday, 7), '다음 주')}${monday === thisMonday ? '<span class="tag gray">이번 주</span>' : `<a href="/calendar?dept=${dept.id}">이번 주로</a>`}</div>
<div class="wide"><table class="week"><thead><tr><th scope="col">이름</th>${days.map(head).join('\n')}</tr></thead>
<tbody>${board.length ? board.map(row).join('\n') : '<tr><td colspan="6" class="meta">지금 이 부서에 있는 사람이 없습니다.</td></tr>'}</tbody></table></div>
<section class="card"><h2>이 주에 내가 넣은 것</h2>
${mine.length ? `<ul class="own">${mine.map(own).join('\n')}</ul>` : '<p class="meta">넣은 외근이나 바쁨이 없습니다.</p>'}</section>
<p class="notice">${BUSY_NOTE}</p>
<ul class="meta">
<li>쉼은 결재가 끝난 것만 나옵니다. 까닭과 종류는 나오지 않습니다. 오전인지 오후인지 모르면 ‘반나절’입니다.</li>${withRooms ? '\n<li>회의는 회의실을 예약한 사람의 줄에만 나옵니다. 누가 참석하는지는 이 달력이 모릅니다.</li>' : ''}
<li>외근의 업무 제목은 적은 본인에게만 보입니다.</li>
<li>지금 이 부서에 있는 사람만 나옵니다. 지난 주를 열어도 그때의 소속으로 보여 주지 않습니다.</li>
<li>주말은 보여 주지 않습니다. 반복 일정과 휴대폰 달력 연결은 없습니다.</li>
</ul>`,
    }));
  });

  // 외근과 바쁨의 칸을 따로 둔다. 바쁨에는 이유를 적을 칸이 없어야 하기 때문이다. 쓰던 날짜와 시각은 두 쪽에 다 채운다.
  async function form(req, values, error = '') {
    const clock = await calendarClock(pool);
    // 고를 수 없는 값이 들어왔어도 쓰던 값을 그대로 보여 준다.
    const options = (list, value) => (list.includes(value) ? '' : `<option value="${esc(value)}" selected>${esc(value) || '골라 주세요'}</option>`)
      + list.map((t) => `<option value="${t}"${t === value ? ' selected' : ''}>${t}</option>`).join('');
    const when = `<label>날짜 <input type="date" name="on" value="${esc(values.on)}" min="${clock.today}" max="${clock.last}" required></label>
<label>시작 <select name="start" required>${options(STARTS, values.start)}</select></label>
<label>끝 <select name="end" required>${options(ENDS, values.end)}</select></label>`;
    return layout(req, {
      title: '외근·바쁨 넣기', active: 'calendar',
      body: `<p class="meta"><a href="/calendar${isDay(values.on) ? `?week=${values.on}` : ''}">달력</a></p>
<h1>외근·바쁨 넣기</h1>
${error ? `<p class="error" role="alert">${esc(error)}</p>` : ''}
<p class="meta">${OPEN}~${CLOSE}, ${SLOT}분 단위로 하루 안의 시간을 넣습니다. 오늘부터 ${AHEAD_DAYS}일 뒤(${clock.last})까지, 월요일부터 금요일까지입니다. 반복 일정은 없습니다.</p>
<form class="card" method="post" action="/calendar">
<h2>외근</h2>
${csrfField(req)}<input type="hidden" name="kind" value="out">
${when}
<label>업무 제목 <input name="title" value="${esc(values.title)}" maxlength="${TITLE_MAX}" required></label>
<p class="meta">제목은 나에게만 보입니다. 다른 사람에게는 ‘외근’과 시간만 나옵니다.</p>
<div class="row"><button class="primary">외근 넣기</button></div>
</form>
<form class="card" method="post" action="/calendar">
<h2>바쁨</h2>
${csrfField(req)}<input type="hidden" name="kind" value="busy">
${when}
<p class="notice">${BUSY_NOTE}</p>
<div class="row"><button class="primary">바쁨 넣기</button></div>
</form>`,
    });
  }

  r.get('/calendar/new', async (req, res) => {
    const on = isDay(req.query.on) ? req.query.on : nextWeekday((await calendarClock(pool)).today);
    res.send(await form(req, { ...pick({}), on }));
  });

  r.post('/calendar', async (req, res) => {
    const values = pick(req.body);
    try {
      await createEntry(pool, { ...values, req });
    } catch (e) {
      if (!(e instanceof CalendarError)) throw e;
      return res.status(e.status).send(await form(req, values, e.message));
    }
    res.redirect(`/calendar?week=${values.on}`);
  });

  r.post('/calendar/:id/cancel', async (req, res) => {
    try {
      const on = await cancelEntry(pool, { entryId: req.params.id, req });
      if (on === null) return notFound(req, res);
      res.redirect(`/calendar?week=${on}`);
    } catch (e) {
      if (!(e instanceof CalendarError)) throw e;
      res.status(e.status).send(layout(req, {
        title: '지울 수 없음', active: 'calendar',
        body: `<div class="empty"><h1>지울 수 없습니다</h1><p>${esc(e.message)}</p><p><a href="/calendar?week=${e.on}">달력으로 돌아가기</a></p></div>`,
      }));
    }
  });

  return r;
}
