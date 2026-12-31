// 회의 화면 (72편): 목록, 새로 적기, 회의 하나와 할 일. 참석자가 아니면 부서장이어도 없는 주소와 같은 404 다.
// 무엇을 할 수 있는지는 policy.js 와 meetings.js 가 정한다. 여기서는 그것을 그리기만 한다.
// 기록: 바꾼 일은 meetings.js 가 남긴다. 거부된 저장(404, 403)은 여기서 denied 로 남긴다. 없는 번호와 화면을 연 것은 남기지 않는다.
import crypto from 'node:crypto';
import express from 'express';
import { isDay } from '../approval-delegation.js';
import { requireLogin } from '../auth.js';
import { record } from '../audit.js';
import {
  ACTIONS_MAX, ACTION_KINDS, BODY_MAX, DECISIONS_MAX, DECISION_MAX, NAME_MAX, NOTES_MAX, NOTE_MAX, PEOPLE_MAX,
  carriedToShow, changeAction, createMeeting, editMeeting, isLateAt, listMeetings, listOpenActions, listSeries, loadMeeting, peopleChoices, whereToSee,
} from '../meetings.js';
import { canEditMeeting } from '../policy.js';
import { todayInSeoul } from '../stock.js';
import { TaskError } from '../tasks.js';
import { layout, esc, fmtDate, csrfField, notFound } from '../views.js';
import { dayText, leftTag } from './tasks.js';

const ROWS = Array.from({ length: ACTIONS_MAX }, (_, i) => i + 1);
const NEW_FIELDS = ['series', 'series_name', 'held_on', 'notes', 'decisions', 'submit_key', ...ROWS.flatMap((n) => [`action_${n}`, `owner_${n}`, `due_${n}`])];
const pick = (from, names) => Object.fromEntries(names.map((k) => [k, typeof from?.[k] === 'string' ? from[k] : '']));
// 화면의 네모 칸은 people 을 사람마다 하나씩 보낸다. 쉼표로 이은 글자 하나로 맞춘다.
const pickPeople = (raw) => [raw ?? ''].flat().filter((v) => typeof v === 'string').join(',');

const options = (pairs, chosen) => pairs.map(([k, label]) => `<option value="${esc(k)}"${String(k) === String(chosen) ? ' selected' : ''}>${esc(label)}</option>`).join('');
const choose = '<option value="">골라 주세요</option>';
const personText = (u) => `${u.display_name} ${u.title}`;

const STATUS = { open: '안 끝남', done: '끝남', dropped: '안 하기로 함' };
const STATUS_COLOR = { open: ' amber', done: '', dropped: ' gray' };
const statusTag = (a) => `<span class="tag${STATUS_COLOR[a.status]}">${STATUS[a.status]}</span>`;
const ownerText = (a) => (a.owner_gone ? `<span class="tag red">맡은 사람 없음</span> <span class="meta">(${esc(a.owner_name)} 퇴사)</span>` : esc(a.owner_name));

const UNSEEN_NOTE = '내가 참석하지 않은 회의에서 나온 일도 여기에 이어집니다. 그 일의 무엇·누가·언제까지·상태는 보이지만, 그 회의의 회의록은 볼 수 없습니다.';
const APP_NOTE = '회의록은 참석자만 봅니다. 부서장도 참석하지 않았으면 볼 수 없습니다. 참석자가 봤다고 해서 내용에 동의한 것은 아닙니다. 적거나 날짜가 지나도 앱이 알려 주지 않고, 맡은 일은 홈에 나옵니다.';

const notesFields = (v) => `<label>나눈 이야기 <small>(비워도 됩니다. ${NOTES_MAX}자까지)</small> <textarea name="notes" maxlength="${NOTES_MAX}">
${esc(v.notes)}</textarea></label>
<label>정한 것 <small>(한 줄에 하나, ${DECISIONS_MAX}줄까지, 한 줄은 ${DECISION_MAX}자까지. 누가 언제까지 할 일은 할 일 칸에 적습니다)</small> <textarea class="short" name="decisions">
${esc(v.decisions)}</textarea></label>`;

export function meetingRoutes(pool) {
  const r = express.Router();
  // 참석자만 보는 글이다. 로그아웃한 뒤 브라우저나 중간 서버에 남지 않게 한다.
  r.use('/meetings', requireLogin, (req, res, next) => { res.set('Cache-Control', 'private, no-store'); next(); });

  const denied = (req, action, resourceType, resourceId, detail = {}) => record(pool, req, { action, resourceType, resourceId, result: 'denied', detail });

  // ── 목록 ───────────────────────────────────
  r.get('/meetings', async (req, res) => {
    const [today, meetings] = [await todayInSeoul(pool), await listMeetings(pool, req.user)];
    const row = (m) => `<tr data-meeting="${m.id}" data-left="${m.open_left}"><td data-label="날짜" class="day">${dayText(m.held_on, today.slice(0, 4))}</td>
<td data-label="회의"><a href="/meetings/${m.id}">${esc(m.series_name)}</a></td>
<td data-label="안 끝난 일">${m.open_left ? `<b>${m.open_left}</b>` : '<span class="meta">없음</span>'}</td>
<td data-label="적은 사람">${esc(m.writer_name)}</td>
<td data-label="다음 회의"><a href="/meetings/new?series=${m.series_id}">이어서 적기</a></td></tr>`;
    res.send(layout(req, {
      title: '회의', active: 'meetings',
      body: `<div class="bar"><h1>회의</h1><a class="btn" href="/meetings/new">회의 적기</a></div>
<p class="lead">내가 참석한 회의만 나옵니다. 같은 회의를 이어서 적으면 안 끝난 일이 맨 위에 나옵니다.</p>
${meetings.length ? `<table class="cards"><thead><tr><th>날짜</th><th>회의</th><th>안 끝난 일</th><th>적은 사람</th><th>다음 회의</th></tr></thead><tbody>
${meetings.map(row).join('\n')}
</tbody></table>` : '<div class="card"><p class="meta">참석한 회의가 없습니다.</p></div>'}
<p class="meta">안 끝난 일은 그 회의에서 나온 것과 앞에서 이어진 것 가운데 지금 안 끝난 것의 수입니다. ${APP_NOTE}</p>`,
    }));
  });

  // 이어진 일 하나의 앞부분. 새로 적는 화면과 회의 화면이 같이 쓴다.
  const summary = (a, heldOn, year, when) => `<b>${esc(a.body)}</b> ${statusTag(a)}${isLateAt(a, heldOn) ? ` <span class="tag red">${when} 이미 지난 날짜</span>` : ''}
<p class="meta">${ownerText(a)} · ${dayText(a.due_on, year)}까지${a.times ? ` · ${a.times}번째 이어짐` : ''}${a.times && a.origin_on ? ` · <a href="/meetings/${a.meeting_id}">${dayText(a.origin_on, year)} 회의</a>에서 나옴` : ''}</p>`;

  // ── 새로 적기 ─────────────────────────────────
  // 볼 수 없는 묶음이면 null.
  async function newPage(req, values, error = '') {
    const [today, mine, people] = [await todayInSeoul(pool), await listSeries(pool, req.user), await peopleChoices(pool, req.user)];
    const series = values.series === '' ? null : mine.find((s) => String(s.id) === values.series);
    if (series === undefined) return null;
    const year = today.slice(0, 4);
    const heldOn = isDay(values.held_on) ? values.held_on : today;

    const seriesText = (s) => `${s.name} (${s.creator_name} 만듦, 내가 마지막으로 참석한 날 ${dayText(s.last_on, year)})`;
    const chooser = series || mine.length === 0 ? '' : `<form class="card" method="get" action="/meetings/new"><h2>이어지는 회의이면 먼저 고르세요</h2>
<label>전에 참석한 회의 <select name="series" required>${choose}${options(mine.map((s) => [s.id, seriesText(s)]), '')}</select></label>
<button class="primary">고르고 안 끝난 일 보기</button>
<p class="meta">아래에 새 이름을 적으면, 이름이 같아도 앞 회의와 이어지지 않습니다. 고르면 아래에 적던 것은 지워집니다.</p></form>`;
    let carried = '';
    if (series) {
      const { top } = carriedToShow(await listOpenActions(pool, req.user, series.id), heldOn);
      carried = `<section class="card"><h2>이 회의에 이어질 일 ${top.length}</h2>
${top.length ? `<ul class="own logs">${top.map((a) => `<li data-carried="${a.id}" data-status="${a.status}" data-late="${isLateAt(a, heldOn) ? 1 : 0}">${summary(a, heldOn, year, '회의 날에')}</li>`).join('\n')}</ul>
<p class="meta">저장하면 그때 안 끝난 것이 모두 이어집니다. 다시 적지 마세요. 끝냈거나 날짜를 바꿀 것은 저장한 뒤 회의 화면에서 적습니다.</p>` : '<p class="meta">안 끝난 일이 없습니다.</p>'}
<p class="meta">${UNSEEN_NOTE}</p></section>`;
    }

    const chosen = new Set(values.people.split(',').map((v) => v.trim()));
    const owners = [[req.user.id, `${req.user.displayName} ${req.user.title} (나)`], ...people.map((u) => [u.id, personText(u)])];
    const actionRow = (n) => `<fieldset class="level"><legend>할 일 ${n}</legend>
<label>무엇 <input name="action_${n}" value="${esc(values[`action_${n}`])}" maxlength="${BODY_MAX}"></label>
<label>누가 <small>(참석자 가운데 한 명)</small> <select name="owner_${n}">${choose}${options(owners, values[`owner_${n}`])}</select></label>
<label>언제까지 <input type="date" name="due_${n}" value="${esc(values[`due_${n}`])}"></label></fieldset>`;
    return layout(req, {
      title: '회의 적기', active: 'meetings',
      body: `<p class="meta"><a href="/meetings">회의</a></p><h1>${series ? esc(series.name) : '회의 적기'}</h1>
${error ? `<p class="error" role="alert">${esc(error)}</p>` : ''}
${chooser}${carried}
<form class="card" method="post" action="/meetings">${csrfField(req)}<input type="hidden" name="submit_key" value="${esc(values.submit_key)}" autocomplete="off">
${series ? `<input type="hidden" name="series" value="${series.id}"><p class="meta">${esc(seriesText(series))} · <a href="/meetings/new">다른 회의 적기</a></p>`
    : `<label>새 회의 이름 <small>(${NAME_MAX}자까지. 예: 월요일 영업 회의)</small> <input name="series_name" value="${esc(values.series_name)}" maxlength="${NAME_MAX}" required></label>`}
<label>회의 날짜 <input type="date" name="held_on" value="${esc(values.held_on)}" max="${today}" required></label>
<p><b>참석자</b> <small>(나는 저절로 들어갑니다. 모두 ${PEOPLE_MAX}명까지. 고른 사람은 이 회의록을 볼 수 있고, 저장한 뒤에는 바꿀 수 없습니다)</small></p>
<div class="picks">${people.map((u) => `<label class="check"><input type="checkbox" name="people" value="${u.id}"${chosen.has(String(u.id)) ? ' checked' : ''}> ${esc(personText(u))} <small>${esc(u.department_name)}</small></label>`).join('\n')}</div>
${notesFields(values)}
<h2>새로 할 일</h2>
<p class="meta">무엇, 누가, 언제까지를 모두 적어야 합니다. 여럿이 할 일이면 챙길 한 명을 고르거나 일을 나눠 적습니다. 저장한 뒤에는 무엇을 고칠 수 없습니다.</p>
${ROWS.map(actionRow).join('\n')}
<p class="meta">${APP_NOTE}</p>
<button class="primary">저장</button></form>`,
    });
  }

  // /meetings/:id 보다 먼저 와야 new 를 번호로 읽지 않는다
  r.get('/meetings/new', async (req, res) => {
    const { series = '' } = req.query;
    if (typeof series !== 'string') return notFound(req, res);
    const page = await newPage(req, { ...pick({}, NEW_FIELDS), people: '', series, held_on: await todayInSeoul(pool), submit_key: crypto.randomUUID() });
    if (page === null) return notFound(req, res);
    res.send(page);
  });

  r.post('/meetings', async (req, res) => {
    const values = { ...pick(req.body, NEW_FIELDS), people: pickPeople(req.body?.people) };
    let id;
    try {
      id = await createMeeting(pool, { values, req });
    } catch (e) {
      if (!(e instanceof TaskError)) throw e;
      if (e.status === 404) {
        await denied(req, 'meeting.create', 'meeting', null);
        return notFound(req, res);
      }
      const page = await newPage(req, e.fresh ? { ...values, submit_key: crypto.randomUUID() } : values, e.message);
      if (page === null) return notFound(req, res);
      return res.status(e.status).send(page);
    }
    res.redirect(`/meetings/${id}`);
  });

  // ── 회의 하나 ─────────────────────────────────
  const LOG = { done: '끝남', dropped: '안 하기로 함', due: '날짜를 바꿈', owner: '맡은 사람을 바꿈' };

  // failed 는 방금 하지 못한 일 { kind, actionId(회의록이면 null), values, status, error }. 적던 글을 돌려준다.
  function page(req, { meeting: m, today, people, carried, actions }, failed = null) {
    const year = today.slice(0, 4);
    const isFailed = (kind, actionId = null) => failed?.kind === kind && failed.actionId === actionId;
    const valueOf = (a, kind, name) => (isFailed(kind, a.id) ? failed.values[name] : '');
    const can = (a, kind) => a.status === 'open' && ACTION_KINDS[kind].can(req.user, a) && (kind !== 'owner' || a.owner_gone);

    const form = (a, kind, title, inside, button, style = 'primary') => (!can(a, kind) ? '' : `<details${isFailed(kind, a.id) ? ' open' : ''}><summary>${title}</summary>
<form method="post" action="/meetings/actions/${a.id}/${kind}">${csrfField(req)}<input type="hidden" name="rev" value="${a.rev}" autocomplete="off">
${inside}<button class="${style}">${button}</button></form></details>`);
    const line = (a, kind, label, required = true) => `<label>${label} <input name="note" value="${esc(valueOf(a, kind, 'note'))}" maxlength="${NOTE_MAX}"${required ? ' required' : ''}></label>`;
    const logItem = (l) => `<li data-log="${l.kind}">${LOG[l.kind]}${l.old_on ? ` ${dayText(l.old_on, year)} → ${dayText(l.new_on, year)}` : ''}${l.note ? `: ${esc(l.note)}` : ''} <span class="meta">${esc(l.actor)} · ${esc(fmtDate(l.created_at))}</span></li>`;
    const work = (a) => `${a.log.length ? `<ul>${a.log.map(logItem).join('')}</ul>` : ''}
${form(a, 'owner', '새로 맡을 사람 정하기', `<label>새로 맡을 사람 <select name="owner_id" required>${choose}${options(a.new_owners.map((u) => [u.id, personText(u)]), valueOf(a, 'owner', 'owner_id'))}</select></label>
<p class="meta">내가 적은 회의의 참석자 가운데 재직 중인 사람만 나옵니다.</p>`, '정하기')}
${form(a, 'done', '끝난 것으로 적기', line(a, 'done', '한 줄 <small>(비워도 됩니다)</small>', false), '끝남')}
${form(a, 'due', '날짜 바꾸기', `<label>새 날짜 <input type="date" name="due_on" value="${esc(valueOf(a, 'due', 'due_on'))}" min="${today}" required></label>${line(a, 'due', '까닭')}`, '바꾸기')}
${form(a, 'drop', '안 하기로 하기', `${line(a, 'drop', '까닭')}<p class="meta">되돌릴 수 없습니다.</p>`, '안 하기로 함', 'btn ghost')}`;

    const { top } = carriedToShow(carried, m.held_on);
    const carriedItem = (a) => `<li id="action-${a.id}" data-carried="${a.id}" data-status="${a.status}" data-late="${isLateAt(a, m.held_on) ? 1 : 0}">${summary(a, m.held_on, year, '이 회의 날에')}
${work(a)}</li>`;
    const ownItem = (a) => `<li id="action-${a.id}" data-action="${a.id}" data-status="${a.status}">${summary(a, m.held_on, year, '')}
${work(a)}</li>`;

    // 회의록이 그사이에 바뀌었으면(409) 고치는 칸에는 지금 내용을 두고 적던 글은 따로 보여 준다. 그대로 다시 눌러 남이 고친 것을 덮지 않게 한다.
    const edits = canEditMeeting(req.user, m);
    const inForm = isFailed('edit') && edits && failed.status === 400;
    const shown = !failed || (failed.kind === 'edit' ? inForm : [...carried, ...actions].some((a) => a.id === failed.actionId && can(a, failed.kind)));
    const lost = shown ? '' : ['notes', 'decisions', 'note'].map((k) => failed.values[k]?.trim()).filter(Boolean).map((v) => `<p class="post-body">${esc(v)}</p>`).join('');

    return layout(req, {
      title: m.series_name, active: 'meetings',
      body: `<p class="meta"><a href="/meetings">회의</a></p>
<div class="bar"><h1>${esc(m.series_name)}</h1><a class="btn ghost" href="/meetings/new?series=${m.series_id}">다음 회의 적기</a></div>
<p class="lead">${dayText(m.held_on)}</p>
${failed ? `<p class="error" role="alert">${esc(failed.error)}</p>` : ''}
${lost ? `<div class="card"><p class="meta">저장되지 않은, 적던 글입니다.</p>${lost}</div>` : ''}
<section class="card"><h2>지난 회의에서 이어진 일</h2>
${top.length ? `<ul class="own logs">${top.map(carriedItem).join('\n')}</ul>
<p class="meta">상태와 날짜는 지금의 것입니다. ${UNSEEN_NOTE}</p>` : '<p class="meta">이어진 일이 없습니다.</p>'}</section>
<section class="card"><h2>이 회의에서 나온 할 일</h2>
${actions.length ? `<ul class="own logs">${actions.map(ownItem).join('\n')}</ul>` : '<p class="meta">적은 할 일이 없습니다.</p>'}</section>
<section class="card"><h2>정한 것</h2>
${m.decisions.length ? `<ul>${m.decisions.map((d) => `<li data-decision>${esc(d)}</li>`).join('\n')}</ul>` : '<p class="meta">적은 것이 없습니다.</p>'}</section>
<section class="card"><h2>나눈 이야기</h2>
${m.notes ? `<div class="post-body">${esc(m.notes)}</div>` : '<p class="meta">적은 것이 없습니다.</p>'}</section>
<section class="card"><dl class="fields"><dt>참석자</dt><dd>${people.map((u) => `${esc(personText(u))}${leftTag(u.has_left)}`).join(', ')}</dd>
<dt>적은 사람</dt><dd>${esc(m.writer_name)} · ${esc(fmtDate(m.created_at))}</dd>
${m.edited_at ? `<dt>고친 때</dt><dd>${esc(fmtDate(m.edited_at))}</dd>` : ''}</dl></section>
${edits ? `<details class="card"${isFailed('edit') ? ' open' : ''}><summary>회의록 고치기</summary><form method="post" action="/meetings/${m.id}/edit">${csrfField(req)}<input type="hidden" name="rev" value="${m.rev}" autocomplete="off">
${notesFields(inForm ? failed.values : { notes: m.notes, decisions: m.decisions.join('\n') })}
<p class="meta">참석자와 할 일은 여기서 바꾸지 않습니다. 고친 때가 모두에게 보이고, 고치기 전의 글은 남지 않습니다.</p><button class="primary">고친 것 저장</button></form></details>` : ''}
<p class="meta">${APP_NOTE}</p>`,
    });
  }

  r.get('/meetings/:id', async (req, res) => {
    const found = await loadMeeting(pool, req.user, req.params.id);
    if (!found.meeting) return notFound(req, res);
    res.send(page(req, found));
  });

  r.post('/meetings/:id/edit', async (req, res) => {
    const { id } = req.params;
    const values = pick(req.body, ['notes', 'decisions', 'rev']);
    const { meeting, exists } = await loadMeeting(pool, req.user, id);
    if (!meeting) {
      if (exists) await denied(req, 'meeting.edit', 'meeting', id);
      return notFound(req, res);
    }
    try {
      await editMeeting(pool, { id, values, req });
    } catch (e) {
      if (!(e instanceof TaskError)) throw e;
      if (e.status === 403) await denied(req, 'meeting.edit', 'meeting', id);
      return res.status(e.status).send(page(req, await loadMeeting(pool, req.user, id), { kind: 'edit', actionId: null, values, status: e.status, error: e.message }));
    }
    res.redirect(`/meetings/${meeting.id}`);
  });

  // 끝난 뒤에는 그 할 일이 있는, 내가 볼 수 있는 가장 최근 회의로 간다. 하지 못했을 때도 그 회의를 다시 그린다.
  for (const kind of Object.keys(ACTION_KINDS)) {
    r.post(`/meetings/actions/:id/${kind}`, async (req, res) => {
      const { id } = req.params;
      const values = pick(req.body, ['note', 'rev', 'due_on', 'owner_id']);
      const refuse = () => denied(req, 'meeting.action', 'meeting_action', id, { kind: ACTION_KINDS[kind].log });
      const { seenIn, exists } = await whereToSee(pool, req.user, id);
      if (seenIn === null) {
        if (exists) await refuse();
        return notFound(req, res);
      }
      try {
        await changeAction(pool, { id, kind, values, req });
      } catch (e) {
        if (!(e instanceof TaskError)) throw e;
        if (e.status === 403) await refuse();
        return res.status(e.status).send(page(req, await loadMeeting(pool, req.user, seenIn), { kind, actionId: String(Number(id)), values, status: e.status, error: e.message }));
      }
      res.redirect(`/meetings/${seenIn}#action-${Number(id)}`);
    });
  }

  return r;
}
