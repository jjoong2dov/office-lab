// 교육 화면 (73편): 목록, 만들기, 교육 하나. 재직자는 누구나 보고 신청한다. 명단과 다른 사람의 순번은 담당에게만 보인다.
// 무엇을 할 수 있는지는 policy.js 와 courses.js 가 정한다. 여기서는 그것을 그리기만 한다.
// 기록: 바꾼 일은 courses.js 가 남긴다. 할 수 없는 저장(403)은 여기서 denied 로 남긴다. 없는 번호와 화면을 연 것은 남기지 않는다.
import express from 'express';
import { requireLogin } from '../auth.js';
import { record } from '../audit.js';
import {
  INFO_MAX, NAME_MAX, PLACE_MAX, REASON_MAX, SEATS_MAX, WAIT_LIMIT,
  addSeats, callOff, cancelMine, createCourse, listCourses, loadCourse, markSeen, signUp,
} from '../courses.js';
import { canCreateCourse, canManageCourse } from '../policy.js';
import { TaskError } from '../tasks.js';
import { layout, esc, fmtDate, csrfField, notFound } from '../views.js';
import { dayText, leftTag } from './tasks.js';

const NEW_FIELDS = ['name', 'held_on', 'place', 'seats', 'wait_max', 'closes_on', 'info'];
const pick = (from, names) => Object.fromEntries(names.map((k) => [k, typeof from?.[k] === 'string' ? from[k] : '']));

const APP_NOTE = '확정되거나 교육이 취소돼도 메일이나 문자는 가지 않습니다. 앱의 홈에만 나옵니다.';
const STATUS = { in: '확정', waiting: '대기', cancelled: '취소' };
const STATUS_COLOR = { in: '', waiting: ' amber', cancelled: ' gray' };
const statusTag = (status, text = STATUS[status]) => `<span class="tag${STATUS_COLOR[status]}">${text}</span>`;
const offTag = (c) => (c.cancelled_at ? ' <span class="tag red">교육 취소됨</span>' : '');
// 담당이 더 바꿀 수 없는 교육인가
const isOver = (c, today) => c.cancelled_at !== null || c.held_on < today;

export function courseRoutes(pool) {
  const r = express.Router();
  // 담당의 화면에는 명단이 있다. 로그아웃한 뒤 브라우저나 중간 서버에 남지 않게 한다.
  r.use('/courses', requireLogin, (req, res, next) => { res.set('Cache-Control', 'private, no-store'); next(); });

  const denied = (req, action, id = null) => record(pool, req, { action, resourceType: 'course', resourceId: id, result: 'denied' });

  // ── 목록 ───────────────────────────────────
  r.get('/courses', async (req, res) => {
    const past = req.query.box === 'past';
    const { today, courses } = await listCourses(pool, req.user, { past });
    const year = today.slice(0, 4);
    const row = (c) => `<tr data-course="${c.id}" data-seats="${c.seats}" data-in="${c.in_count}" data-waiting="${c.waiting_count}" data-mine="${c.mine}">
<td data-label="날짜" class="day">${dayText(c.held_on, year)}</td>
<td data-label="교육"><a href="/courses/${c.id}">${esc(c.name)}</a>${offTag(c)}<div class="meta">${esc(c.place)}</div></td>
<td data-label="확정">${c.in_count} / ${c.seats}명</td><td data-label="대기">${c.waiting_count} / ${c.wait_max}명</td>
<td data-label="신청 마감" class="day">${dayText(c.closes_on, year)}${!past && c.closes_on < today ? ' <span class="tag gray">마감</span>' : ''}</td>
<td data-label="나">${c.mine === 'none' ? '<span class="meta">신청 안 함</span>' : statusTag(c.mine)}</td></tr>`;
    const tab = (on, href, label) => `<a class="btn${on ? '' : ' ghost'}" href="${href}"${on ? ' aria-current="page"' : ''}>${label}</a>`;
    res.send(layout(req, {
      title: '교육', active: 'courses',
      body: `<div class="bar"><h1>교육</h1>${canCreateCourse(req.user) ? '<a class="btn" href="/courses/new">교육 만들기</a>' : ''}</div>
<p class="lead">확정된 사람이 취소하면 대기 1번이 바로 확정됩니다.</p>
<div class="row tabs">${tab(!past, '/courses', '앞으로의 교육')}${tab(past, '/courses?box=past', '지난 것과 취소된 것')}</div>
${courses.length ? `<table class="cards"><thead><tr><th>날짜</th><th>교육</th><th>확정</th><th>대기</th><th>신청 마감</th><th>나</th></tr></thead><tbody>
${courses.map(row).join('\n')}
</tbody></table>` : `<div class="card"><p class="meta">${past ? '지나거나 취소된 교육이 없습니다.' : '앞으로의 교육이 없습니다.'}</p></div>`}
<p class="meta">${APP_NOTE}</p>`,
    }));
  });

  // ── 만들기 ─────────────────────────────────
  const refuseNew = (req, res) => res.status(403).send(layout(req, {
    title: '할 수 없음', active: 'courses',
    body: '<div class="empty"><h1>할 수 없습니다</h1><p>교육은 경영지원팀만 만들 수 있습니다.</p><p><a href="/courses">교육으로</a></p></div>',
  }));

  const newPage = (req, v, error = '') => layout(req, {
    title: '교육 만들기', active: 'courses',
    body: `<p class="meta"><a href="/courses">교육</a></p><h1>교육 만들기</h1>
${error ? `<p class="error" role="alert">${esc(error)}</p>` : ''}
<form class="card" method="post" action="/courses">${csrfField(req)}
<label>이름 <input name="name" value="${esc(v.name)}" maxlength="${NAME_MAX}" required></label>
<label>날짜 <input type="date" name="held_on" value="${esc(v.held_on)}" required></label>
<label>장소 <input name="place" value="${esc(v.place)}" maxlength="${PLACE_MAX}" required></label>
<label>정원 <small>(1~${SEATS_MAX}명. 만든 뒤에는 늘리기만 됩니다)</small> <input type="number" name="seats" value="${esc(v.seats)}" min="1" max="${SEATS_MAX}" required></label>
<label>대기 인원 <small>(0~${WAIT_LIMIT}명. 0이면 대기를 받지 않습니다)</small> <input type="number" name="wait_max" value="${esc(v.wait_max)}" min="0" max="${WAIT_LIMIT}" required></label>
<label>신청 마감일 <small>(이날까지 받습니다. 교육 날짜와 같거나 그 앞)</small> <input type="date" name="closes_on" value="${esc(v.closes_on)}" required></label>
<label>안내 <small>(비워도 됩니다. ${INFO_MAX}자까지)</small> <textarea name="info" maxlength="${INFO_MAX}">
${esc(v.info)}</textarea></label>
<p class="meta">만들면 바로 신청을 받고, 만든 사람이 담당이 됩니다. 정원을 늘리는 것 말고는 만든 뒤에 고칠 수 없습니다.</p>
<button class="primary">만들기</button></form>`,
  });

  // /courses/:id 보다 먼저 와야 new 를 번호로 읽지 않는다
  r.get('/courses/new', (req, res) => {
    if (!canCreateCourse(req.user)) return refuseNew(req, res);
    res.send(newPage(req, pick({}, NEW_FIELDS)));
  });

  r.post('/courses', async (req, res) => {
    const values = pick(req.body, NEW_FIELDS);
    let id;
    try {
      id = await createCourse(pool, { values, req });
    } catch (e) {
      if (!(e instanceof TaskError)) throw e;
      if (e.status === 403) {
        await denied(req, 'course.create');
        return refuseNew(req, res);
      }
      return res.status(e.status).send(newPage(req, values, e.message));
    }
    res.redirect(`/courses/${id}`);
  });

  // ── 교육 하나 ─────────────────────────────────
  // 지금 내가 할 수 있는 것: 신청이나 취소 단추, 아니면 왜 없는지
  function mineAction(req, { course: c, mine, today }) {
    if (isOver(c, today)) return '';
    const post = (what, button) => `<form method="post" action="/courses/${c.id}/${what}">${csrfField(req)}${button}</form>`;
    if (mine) {
      if (c.held_on === today) return '<p class="meta">취소는 교육 전날까지만 됩니다. 못 가면 담당에게 직접 연락해 주세요.</p>';
      const after = mine.status === 'waiting' ? '뒤의 순번이 하나씩 당겨집니다.' : '대기자가 있으면 1번이 바로 확정됩니다.';
      return `<details><summary>신청 취소하기</summary><p class="meta">${after} 되돌릴 수 없고, 다시 신청하면 맨 뒤입니다. 까닭은 묻지 않습니다.</p>
${post('cancel', '<button class="danger">신청 취소</button>')}</details>`;
    }
    if (c.closes_on < today) return '<p class="meta">신청이 마감됐습니다.</p>';
    if (c.in_count < c.seats && c.waiting_count === 0) return post('signup', '<button class="primary">신청하기</button>');
    if (c.waiting_count < c.wait_max) return post('signup', '<button class="primary">대기로 신청하기</button>');
    return '<p class="meta">자리와 대기가 모두 찼습니다.</p>';
  }

  function mineSection(req, found) {
    const { course: c, mine } = found;
    const waiting = mine?.status === 'waiting';
    const state = mine ? `<b>${waiting ? `대기 ${mine.place}번` : '확정'}</b>` : '신청하지 않았습니다.';
    return `<section class="card"><h2>내 신청</h2>
<p data-mine="${mine?.status ?? 'none'}"${waiting ? ` data-place="${mine.place}"` : ''}>${state}${mine && c.cancelled_at ? ' <span class="meta">(교육이 취소되기 전)</span>' : ''}</p>
${waiting && !isOver(c, found.today) ? '<p class="meta">자리가 나면 묻지 않고 바로 확정됩니다. 못 가게 됐으면 미리 취소해 주세요.</p>' : ''}
${mineAction(req, found)}
<p class="meta">${APP_NOTE}</p></section>`;
  }

  const personText = (s) => `${esc(s.display_name)} ${esc(s.title)}${leftTag(s.has_left)}`;

  const EVENTS = {
    signup: (e) => `${esc(e.who)} 신청`,
    cancel: (e) => `${esc(e.who)} 취소${e.by_self ? '' : ' (퇴사 처리)'}`,
    promote: (e) => `${esc(e.who)} 대기에서 확정 · ${e.cause_kind === 'seats' ? '정원을 늘려서' : `${esc(e.cause_who)} 님이 취소해서`}`,
    seats: (e) => `${esc(e.actor)} 정원을 늘림`,
    off: (e) => `${esc(e.actor)} 교육을 취소함`,
  };

  function rosterRow(s, place) {
    const seen = s.seen_at ? `봤음 <span class="meta">${esc(fmtDate(s.seen_at))}</span>` : '<span class="meta">알릴 것 없음</span>';
    return `<tr data-signup="${s.id}" data-status="${s.status}" data-seen="${s.unseen ? 0 : 1}"><td data-label="상태">${statusTag(s.status, s.status === 'waiting' ? `대기 ${place}번` : STATUS[s.status])}</td>
<td data-label="이름">${personText(s)}<div class="meta">${esc(s.department_name)}</div></td><td data-label="신청한 때">${esc(fmtDate(s.created_at))}</td>
<td data-label="대기에서 확정된 때">${s.promoted_at ? esc(fmtDate(s.promoted_at)) : '<span class="meta">-</span>'}</td><td data-label="봤음">${s.unseen ? '<span class="tag red">아직 안 봄</span>' : seen}</td></tr>`;
  }

  // 담당에게만: 아직 안 본 사람, 정원 늘리기와 교육 취소, 명단, 이력
  function ownerSection(req, { course: c, roster, events, today }, failed) {
    const unseen = roster.filter((s) => s.unseen);
    const waiting = roster.filter((s) => s.status === 'waiting');
    const value = (kind, name) => (failed?.kind === kind ? failed.values[name] : '');
    const form = (kind, title, inside) => `<details${failed?.kind === kind ? ' open' : ''}><summary>${title}</summary>
<form method="post" action="/courses/${c.id}/${kind}">${csrfField(req)}<input type="hidden" name="rev" value="${c.rev}" autocomplete="off">
${inside}</form></details>`;
    const seatsForm = c.seats >= SEATS_MAX ? '' : form('seats', '정원 늘리기', `<label>새 정원 <small>(지금 ${c.seats}명, ${SEATS_MAX}명까지)</small> <input type="number" name="seats" value="${esc(value('seats', 'seats'))}" min="${c.seats + 1}" max="${SEATS_MAX}" required></label>
<p class="meta">늘어난 만큼 대기자가 순서대로 바로 확정됩니다. 다시 줄일 수 없습니다.</p><button class="primary">늘리기</button>`);
    const offForm = form('off', '교육 취소하기', `<label>까닭 <small>(모두에게 보입니다)</small> <input name="reason" value="${esc(value('off', 'reason'))}" maxlength="${REASON_MAX}" required></label>
<p class="notice">되돌릴 수 없습니다. 신청은 그대로 남고, 새 신청도 취소도 받지 않습니다.</p><button class="danger">교육 취소</button>`);

    return `<section class="card" data-unseen="${unseen.length}"><h2>${c.cancelled_at ? '교육이 취소된 것을' : '확정됐는데'} 아직 안 본 사람 ${unseen.length}</h2>
${unseen.length ? `<ul>${unseen.map((s) => `<li>${personText(s)} <span class="meta">${esc(s.department_name)}</span></li>`).join('')}</ul>
<p class="notice">앱을 안 여는 사람은 모릅니다. <b>담당이 직접 연락해 주세요.</b></p>` : '<p class="meta">없습니다. 본인이 이 교육 화면을 열면 본 것으로 적힙니다.</p>'}</section>
${isOver(c, today) ? '' : `<section class="card"><h2>담당이 하는 일</h2>
${seatsForm}
${offForm}</section>`}
<section class="card"><h2>명단</h2>
${roster.length ? `<table class="cards"><thead><tr><th>상태</th><th>이름</th><th>신청한 때</th><th>대기에서 확정된 때</th><th>봤음</th></tr></thead><tbody>
${roster.map((s) => rosterRow(s, waiting.indexOf(s) + 1)).join('\n')}
</tbody></table>` : '<p class="meta">아직 신청한 사람이 없습니다.</p>'}
<p class="meta">명단은 담당에게만 보입니다.</p></section>
${events.length ? `<details class="card"><summary>이력</summary><ul class="own logs">${events.map((e) => `<li data-event="${e.kind}">${EVENTS[e.kind](e)} <span class="meta">${esc(fmtDate(e.created_at))}</span></li>`).join('\n')}</ul></details>` : ''}`;
  }

  // failed 는 방금 하지 못한 일 { kind, values, error }. 적던 글을 돌려준다.
  function page(req, found, failed = null) {
    const { course: c, today } = found;
    const year = today.slice(0, 4);
    const manages = canManageCourse(req.user, c);
    // 까닭을 적는 칸이 이 화면에 없으면 적던 글을 따로 보여 준다.
    const lost = failed?.kind === 'off' && (!manages || isOver(c, today)) ? failed.values.reason.trim() : '';
    return layout(req, {
      title: c.name, active: 'courses',
      body: `<p class="meta"><a href="/courses">교육</a></p>
<h1>${esc(c.name)}${offTag(c)}</h1>
${failed ? `<p class="error" role="alert">${esc(failed.error)}</p>` : ''}
${lost ? `<div class="card"><p class="meta">저장되지 않은, 적던 글입니다.</p><p class="post-body">${esc(lost)}</p></div>` : ''}
${c.cancelled_at ? `<p class="notice"><b>교육이 취소됐습니다.</b> ${esc(c.cancel_reason)} <span class="meta">${esc(fmtDate(c.cancelled_at))}</span></p>` : ''}
${mineSection(req, found)}
<section class="card"><dl class="fields"><dt>날짜</dt><dd><b>${dayText(c.held_on, year)}</b></dd><dt>장소</dt><dd>${esc(c.place)}</dd>
<dt>신청 마감일</dt><dd>${dayText(c.closes_on, year)}까지</dd><dt>확정</dt><dd>${c.in_count} / ${c.seats}명</dd><dt>대기</dt><dd>${c.waiting_count} / ${c.wait_max}명</dd>
<dt>담당</dt><dd>${esc(c.owner_name)}${leftTag(c.owner_left)}</dd></dl>
${c.info ? `<div class="post-body">${esc(c.info)}</div>` : ''}</section>
${manages ? ownerSection(req, found, failed) : ''}`,
    });
  }

  r.get('/courses/:id', async (req, res) => {
    const found = await loadCourse(pool, req.user, req.params.id);
    if (!found) return notFound(req, res);
    await markSeen(pool, found);
    res.send(page(req, found));
  });

  const WORKS = { signup: signUp, cancel: cancelMine, seats: addSeats, off: callOff };
  for (const [kind, work] of Object.entries(WORKS)) {
    r.post(`/courses/:id/${kind}`, async (req, res) => {
      const { id } = req.params;
      const values = pick(req.body, ['seats', 'reason', 'rev']);
      try {
        await work(pool, { id, values, req });
      } catch (e) {
        if (!(e instanceof TaskError)) throw e;
        if (e.status === 404) return notFound(req, res);
        if (e.status === 403) await denied(req, `course.${kind}`, id);
        return res.status(e.status).send(page(req, await loadCourse(pool, req.user, id), { kind, values, error: e.message }));
      }
      res.redirect(`/courses/${Number(id)}`);
    });
  }

  return r;
}
