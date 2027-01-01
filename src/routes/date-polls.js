// 날짜 모으기 화면 (87편): 목록, 열기, 모음 하나. 답할 사람이 아니면 없는 주소와 같은 404 다.
// 어느 날짜가 남는지와 무엇을 할 수 있는지는 date-polls.js 가 정한다. 여기서는 그것을 그리기만 한다.
// 기록: 바꾼 일은 date-polls.js 가 남긴다. 거부된 저장(404, 403)은 여기서 denied 로 남긴다. 없는 번호와 화면을 연 것은 남기지 않는다.
import crypto from 'node:crypto';
import express from 'express';
import { record } from '../audit.js';
import { requireLogin } from '../auth.js';
import {
  AHEAD_DAYS, DAYS, MUST_GONE, OWNER_ACTIONS, PEOPLE_MAX, REASON_MAX, TITLE_MAX,
  answer, canAnswer, canDo, createPoll, isLeft, listPolls, loadPoll, mustGone, newChoices, ownerAction,
} from '../date-polls.js';
import { isOff } from '../features.js';
import { isKey } from '../orders.js';
import { TaskError } from '../tasks.js';
import { layout, esc, csrfField, notFound } from '../views.js';
import { whenText } from './parcels.js';
import { dayText, leftTag } from './tasks.js';

const WEEKDAYS = '일월화수목금토';
const pick = (from, names) => Object.fromEntries(names.map((k) => [k, typeof from?.[k] === 'string' ? from[k] : '']));
// 화면은 날짜 칸과 네모 칸을 하나씩 보낸다. 쉼표로 이은 글자 하나로 맞춘다.
const joined = (raw) => [raw ?? ''].flat().filter((v) => typeof v === 'string').join(',');
const listOf = (text) => text.split(',').map((v) => v.trim()).filter(Boolean);
const nameOf = (u) => `${esc(u.display_name)} ${esc(u.title)}`;
const dayLabel = (day, today) => `${dayText(day, today.slice(0, 4))} (${WEEKDAYS[new Date(`${day}T00:00:00Z`).getUTCDay()]})`;

const readNew = (body) => ({ ...pick(body, ['title', 'closes_on', 'submit_key']), days: joined(body?.days), people: joined(body?.people), must: joined(body?.must) });
const readOwner = (body) => ({ ...pick(body, ['rev', 'day', 'reason']), must: joined(body?.must) });
// day_YYYY-MM-DD 칸만 모은다. { 'YYYY-MM-DD': 보낸 값 }
const readAnswer = (body) => Object.fromEntries(Object.entries(body ?? {}).filter(([k]) => k.startsWith('day_')).map(([k, v]) => [k.slice(4), v]));

const STATUS = { open: '답하는 중', closed: '답하기 끝남', decided: '정함', cancelled: '그만둠' };
const STATUS_COLOR = { open: '', closed: ' amber', decided: ' gray', cancelled: ' gray' };
const statusTag = (p) => `<span class="tag${STATUS_COLOR[p.status]}">${STATUS[p.status]}</span>`;
const MUST_TAG = ' <span class="tag">꼭 와야 함</span>';
const personText = (p) => `${nameOf(p)}${p.must ? MUST_TAG : ''}`;
const stateText = (d) => ({ ok: '모두 됨', wait: '아직 답을 기다림', out: `빠짐 · ${d.no}명 안 됨` }[d.state]);
const STATE_COLOR = { ok: '', wait: ' amber', out: ' gray' };
const EVENTS = { open: '열었습니다', must: '꼭 와야 하는 사람을 바꿨습니다', close: '답하기를 먼저 끝냈습니다', decide: '날짜를 정했습니다', cancel: '그만두었습니다' };

export function datePollRoutes(pool) {
  const r = express.Router();
  r.use('/polls', requireLogin, (req, res, next) => { res.set('Cache-Control', 'private, no-store'); next(); });

  // ── 목록 ───────────────────────────────────
  r.get('/polls', async (req, res) => {
    const polls = await listPolls(pool, req.user);
    const mineText = (p) => (p.answered ? '답함' : p.status === 'open' ? '<span class="tag amber">아직 답 안 함</span>' : '답 안 함');
    const row = (p) => `<tr data-poll="${p.id}" data-status="${p.status}" data-mine="${p.answered ? 1 : 0}"><td class="reason" data-label="제목"><a href="/polls/${p.id}">${esc(p.title)}</a></td>
<td data-label="여는 사람">${esc(p.owner_name)} ${esc(p.owner_title)}${leftTag(p.owner_left)}</td><td data-label="답하는 날">${dayLabel(p.closes_on, p.today)}까지</td>
<td data-label="지금">${statusTag(p)}${p.decided_day ? ` <b>${dayLabel(p.decided_day, p.today)}</b>` : ''}</td><td data-label="내 답">${mineText(p)}</td></tr>`;
    res.send(layout(req, {
      title: '날짜 모으기', active: 'polls',
      body: `<div class="bar"><h1>날짜 모으기</h1><a class="btn" href="/polls/new">날짜 모으기 열기</a></div>
${polls.length ? `<table class="cards"><thead><tr><th>제목</th><th>여는 사람</th><th>답하는 날</th><th>지금</th><th>내 답</th></tr></thead><tbody>
${polls.map(row).join('\n')}
</tbody></table>` : '<div class="card"><p class="meta">내가 답할 날짜 모으기가 없습니다.</p></div>'}
<p class="meta">내가 답할 사람인 것만 최근 것부터 나옵니다.</p>`,
    }));
  });

  // ── 열기 ───────────────────────────────────
  async function newPage(req, values, { error = '', fresh = false } = {}) {
    const { people, today, last } = await newChoices(pool);
    const me = Number(req.user.id);
    const chosen = new Set(listOf(values.people));
    const must = new Set(listOf(values.must));
    const days = listOf(values.days);
    const [min, max] = DAYS;
    const key = !fresh && isKey(values.submit_key) ? values.submit_key : crypto.randomUUID();
    const check = (name, id, on, label) => `<label class="check"><input type="checkbox" name="${name}" value="${id}"${on ? ' checked' : ''}> ${label}</label>`;
    const person = (u) => `<tr><td data-label="이름">${nameOf(u)} <small>${esc(u.department_name)}</small></td>
<td data-label="답할 사람">${u.id === me ? '나 (저절로 들어감)' : check('people', u.id, chosen.has(String(u.id)), '답할 사람')}</td><td data-label="꼭 와야 하는 사람">${check('must', u.id, must.has(String(u.id)), '꼭 와야 함')}</td></tr>`;
    const dayInput = (_, i) => `<label>날짜 ${i + 1} <input type="date" name="days" value="${esc(days[i] ?? '')}" min="${today}" max="${last}"${i < min ? ' required' : ''}></label>`;
    return layout(req, {
      title: '날짜 모으기 열기', active: 'polls',
      body: `<p class="meta"><a href="/polls">날짜 모으기</a></p><h1>날짜 모으기 열기</h1>
${error ? `<p class="error" role="alert">${esc(error)}</p>` : ''}
<form class="card" method="post" action="/polls">${csrfField(req)}<input type="hidden" name="submit_key" value="${key}" autocomplete="off">
<label>제목 <small>(${TITLE_MAX}자까지)</small> <input name="title" value="${esc(values.title)}" maxlength="${TITLE_MAX}" placeholder="봄 전시회 준비 회의" required></label>
<p><b>날짜 후보</b> <small>(${min}~${max}개. 오늘부터 ${AHEAD_DAYS}일 안. 남는 칸은 비워 둡니다)</small></p>
<div class="picks">${Array.from({ length: Math.max(max, days.length) }, dayInput).join('\n')}</div>
<label>언제까지 답할지 <small>(오늘부터 첫 날짜 후보까지. 그날까지 답할 수 있습니다)</small> <input type="date" name="closes_on" value="${esc(values.closes_on)}" min="${today}" max="${last}" required></label>
<p><b>답할 사람과 꼭 와야 하는 사람</b> <small>(나까지 모두 ${PEOPLE_MAX}명까지. 꼭 와야 하는 사람은 한 명부터)</small></p>
<table class="cards"><thead><tr><th>이름</th><th>답할 사람</th><th>꼭 와야 하는 사람</th></tr></thead><tbody>
${people.map(person).join('\n')}
</tbody></table>
<p class="meta">꼭 와야 하는 사람이 누구인지는 답할 사람 모두에게 보입니다. 연 뒤에는 날짜와 답할 사람을 바꿀 수 없습니다. 틀렸으면 그만두고 다시 엽니다. 메일이나 문자는 가지 않습니다. 답할 사람이 앱을 열어야 보입니다.</p>
<button class="primary">열기</button></form>`,
    });
  }

  // /polls/:id 보다 먼저 와야 new 를 번호로 읽지 않는다
  r.get('/polls/new', async (req, res) => res.send(await newPage(req, readNew({}))));

  r.post('/polls', async (req, res) => {
    const values = readNew(req.body);
    let id;
    try {
      id = await createPoll(pool, { values, req });
    } catch (e) {
      if (!(e instanceof TaskError)) throw e;
      return res.status(e.status).send(await newPage(req, values, { error: e.message, fresh: e.fresh }));
    }
    res.redirect(`/polls/${id}`);
  });

  // ── 모음 하나 ─────────────────────────────────
  // failed 는 방금 하지 못한 일 { kind, values, error }. 적던 것을 돌려준다.
  function page(req, { poll: p, states, people, mine, events }, failed = null) {
    const label = (day) => dayLabel(day, p.today);
    const left = states.filter(isLeft);
    const here = people.filter((u) => !u.has_left);
    const waiting = here.filter((u) => u.answers === null);
    const active = p.status === 'open' || p.status === 'closed';
    const back = (kind) => (failed?.kind === kind ? failed.values : null);
    const start = (kind) => `<form method="post" action="/polls/${p.id}/${kind}">${csrfField(req)}`;
    const rev = `<input type="hidden" name="rev" value="${p.rev}" autocomplete="off">`;
    const pastTag = (day) => (day < p.today ? ' <span class="tag gray">지난 날짜</span>' : '');

    const leftLine = `<p data-left="${left.length}">${left.length
      ? `<b>남는 날짜 ${left.length}개</b>: ${left.map((d) => `${label(d.day)} ${stateText(d)}`).join(', ')}` : '<b>모두 되는 날이 없습니다</b>'}</p>`;

    const decided = p.status !== 'decided' ? '' : `<section class="card"><h2>정한 날: ${label(p.decided_day)}</h2>
${p.decided_reason ? `<p>안 되는 사람이 있는 날로 정한 까닭: ${esc(p.decided_reason)}</p>` : ''}
<p class="notice">날짜만 정했습니다. 회의실이나 일정이 잡힌 것은 아닙니다.</p>
${isOff(req.featuresOff, 'rooms') ? '' : `<p><a class="btn" href="/rooms?on=${p.decided_day}">회의실 예약하러 가기</a></p>`}</section>`;

    const row = (d) => {
      const no = here.filter((u) => u.answers?.[d.day] === false);
      return `<tr data-day="${d.day}" data-state="${d.state}" data-no="${d.no}"><td data-label="날짜"><b>${label(d.day)}</b>${d.day === p.decided_day ? ' <span class="tag">정한 날</span>' : pastTag(d.day)}</td>
<td data-label="상태"><span class="tag${STATE_COLOR[d.state]}">${stateText(d)}</span></td><td data-label="답">됨 ${d.yes} · 안 됨 ${d.no} · 기다림 ${d.waiting}</td>
<td class="reason" data-label="안 되는 사람">${no.map(personText).join(', ') || '없음'}</td></tr>`;
    };

    const given = back('answer') ?? Object.fromEntries(Object.entries(mine.answers ?? {}).map(([day, ok]) => [day, ok ? 'yes' : 'no']));
    const radio = (day, value, text) => `<label class="check"><input type="radio" name="day_${day}" value="${value}"${given[day] === value ? ' checked' : ''} required> ${text}</label>`;
    const answerForm = !canAnswer(p) ? '' : `<section class="card"><h2>${mine.answers ? '내 답 바꾸기' : '내 답'}</h2>
<p class="notice"><b>이름이 보이는 투표입니다.</b> 누가 어느 날짜에 안 되는지 답할 사람 모두에게 이름으로 보입니다. 안 되는 까닭은 묻지 않습니다.</p>
${start('answer')}${states.map((d) => `<fieldset class="level"><legend>${label(d.day)}</legend>${radio(d.day, 'yes', '됨')}${radio(d.day, 'no', '안 됨')}</fieldset>`).join('\n')}
<button class="primary">${mine.answers ? '답 바꾸기' : '답하기'}</button></form>
<p class="meta">모든 날짜에 답해야 합니다. ${label(p.closes_on)}까지, 먼저 끝나기 전이면 몇 번이든 바꿀 수 있습니다.</p></section>`;

    const person = (u) => `<li>${personText(u)}${leftTag(u.has_left)} <span class="meta">${u.has_left ? '세지 않음' : u.answers ? '답함' : '답 안 함'}</span></li>`;

    // 여는 사람의 일
    const can = (kind) => canDo(kind, req.user, p, people);
    const mustNow = new Set(back('must') ? listOf(back('must').must) : here.filter((u) => u.must).map((u) => String(u.id)));
    const pickDay = (d) => `<label class="check"><input type="radio" name="day" value="${d.day}"${back('decide')?.day === d.day ? ' checked' : ''} required> ${label(d.day)} · ${stateText(d)}${pastTag(d.day)}</label>`;
    const owner = [
      can('decide') ? `<section class="card"><h2>날짜 정하기</h2>${start('decide')}${rev}${states.map(pickDay).join('\n')}
<label>빠진 날짜로 정하는 까닭 <small>(${REASON_MAX}자까지. 빠진 날짜를 고를 때만 적습니다. 남는 날짜면 저장하지 않습니다)</small> <input name="reason" value="${esc(back('decide')?.reason ?? '')}" maxlength="${REASON_MAX}" placeholder="못 오는 사람에게 따로 알리기로 함"></label>
<p class="notice">까닭은 답할 사람 모두에게 보입니다. 누가 왜 못 오는지 같은 남의 사정은 적지 마세요.</p>
<button class="primary">이 날로 정하기</button></form>
<p class="meta">정하면 끝입니다. 되돌릴 수 없고, 답도 바꿀 수 없습니다.${waiting.length ? ` 아직 답 안 한 사람이 ${waiting.length}명 있습니다.` : ''}</p></section>` : '',
      can('must') ? `<details class="card"${back('must') || mustGone(people) ? ' open' : ''}><summary>꼭 와야 하는 사람 바꾸기</summary>${start('must')}${rev}
<div class="picks">${here.map((u) => `<label class="check"><input type="checkbox" name="must" value="${u.id}"${mustNow.has(String(u.id)) ? ' checked' : ''}> ${nameOf(u)}</label>`).join('\n')}</div>
<p class="meta">한 명은 있어야 합니다. 바꾼 사람과 때가 이력에 남습니다.</p><button class="primary">바꾸기</button></form></details>` : '',
      can('close') ? `<details class="card"><summary>답하기 먼저 끝내기</summary>${start('close')}${rev}
<p class="meta">누르지 않아도 ${label(p.closes_on)}이 지나면 끝납니다. 끝내면 다시 열 수 없고, 남는 날짜는 그대로 보입니다.</p><button>먼저 끝내기</button></form></details>` : '',
      can('cancel') ? `<details class="card"><summary>그만두기</summary>${start('cancel')}${rev}
<p class="meta">날짜를 정하지 않고 끝냅니다. 되돌릴 수 없고, 모두의 홈에서 사라집니다.</p><button class="danger">그만두기</button></form></details>` : '',
    ].join('\n');
    // 그 사이에 할 수 없게 됐으면 적던 까닭만이라도 돌려준다.
    const lost = failed?.kind === 'decide' && !can('decide') && failed.values.reason.trim() ? failed.values.reason : '';

    return layout(req, {
      title: p.title, active: 'polls',
      body: `<p class="meta"><a href="/polls">날짜 모으기</a></p>
<h1>${esc(p.title)} ${statusTag(p)}</h1>
${failed ? `<p class="error" role="alert">${esc(failed.error)}</p>` : ''}
${lost ? `<div class="card"><p class="meta">저장되지 않은, 적던 까닭입니다.</p><p class="post-body">${esc(lost)}</p></div>` : ''}
${leftLine}
<p class="meta">여는 사람 ${esc(p.owner_name)} ${esc(p.owner_title)}${leftTag(p.owner_left)} · 답하는 날 ${label(p.closes_on)}까지</p>
${active && mustGone(people) ? `<p class="notice"><b>${MUST_GONE}.</b> 꼭 와야 하는 사람이 모두 퇴사했습니다. 여는 사람이 다시 정하기 전에는 날짜를 정할 수 없습니다.</p>` : ''}
${active && p.owner_left ? '<p class="notice">여는 사람이 퇴사해 날짜를 정할 사람이 없습니다. 필요하면 새로 열어 주세요.</p>' : ''}
${p.status === 'cancelled' ? '<p class="notice"><b>그만둔 것입니다.</b> 날짜를 정하지 않았습니다.</p>' : ''}
${decided}
<section class="card"><h2>날짜마다</h2>
<table class="cards"><thead><tr><th>날짜</th><th>상태</th><th>답</th><th>안 되는 사람</th></tr></thead><tbody>
${states.map(row).join('\n')}
</tbody></table>
${waiting.length ? `<p class="notice">${p.status === 'open' ? '아직 답 안 한 사람' : '답하지 않고 끝난 사람'} ${waiting.length}명: ${waiting.map(personText).join(', ')}. 되는 것으로 치지 않습니다.</p>` : ''}
${p.status === 'decided' ? '<p class="meta">이 표는 지금 재직 중인 사람으로 셉니다. 정한 뒤에 퇴사한 사람이 있으면 정할 때와 다를 수 있습니다. 정한 날은 바뀌지 않습니다.</p>' : ''}</section>
${answerForm}
${owner}
<section class="card"><h2>답할 사람 ${here.length}명</h2><ul>${people.map(person).join('\n')}</ul></section>
<h2>이력</h2>
<ul class="card own logs">${events.map((e) => `<li data-event="${e.kind}"><b>${esc(e.actor)} ${esc(e.actor_title)}</b> ${EVENTS[e.kind]} <span class="meta">${whenText(e.created_at, p.today.slice(0, 4))}</span></li>`).join('\n')}</ul>`,
    });
  }

  r.get('/polls/:id', async (req, res) => {
    const found = await loadPoll(pool, req.user, req.params.id);
    if (!found) return notFound(req, res);
    res.send(page(req, found));
  });

  const DO = { answer: [readAnswer, answer], ...Object.fromEntries(OWNER_ACTIONS.map((kind) => [kind, [readOwner, (p, given) => ownerAction(p, { ...given, kind })]])) };
  for (const [kind, [read, run]] of Object.entries(DO)) {
    r.post(`/polls/:id/${kind}`, async (req, res) => {
      const { id } = req.params;
      const values = read(req.body);
      try {
        await run(pool, { id, values, req });
      } catch (e) {
        if (!(e instanceof TaskError)) throw e;
        if (e.status === 403 || e.hidden) await record(pool, req, { action: 'poll.event', resourceType: 'poll', resourceId: id, result: 'denied', detail: { kind } });
        const found = e.status === 404 ? null : await loadPoll(pool, req.user, id);
        if (!found) return notFound(req, res);
        return res.status(e.status).send(page(req, found, { kind, values, error: e.message }));
      }
      res.redirect(`/polls/${Number(id)}`);
    });
  }

  return r;
}
