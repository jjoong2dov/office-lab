// 매달 하는 일의 화면 (71편). 자기 부서의 것만 보고, 다른 부서의 것은 없는 주소와 같은 404 다.
// 무엇을 할 수 있는지는 policy.js 와 routines.js 가 정한다. 여기서는 그것을 그리기만 한다.
// 기록: 바꾼 일은 routines.js 가 남긴다. 거부된 저장(404, 403)은 여기서 denied 로 남긴다. 없는 번호와 화면을 연 것은 남기지 않는다.
import express from 'express';
import { requireLogin } from '../auth.js';
import { record } from '../audit.js';
import { canManageRoutine } from '../policy.js';
import { plannedDays } from '../routine-days.js';
import {
  AHEAD_DAYS, HOW_MAX, NAME_MAX, NOTE_MAX, PAST_MONTHS, RUN_ACTIONS, UNDO_DAYS,
  changeRoutine, changeRun, createRoutine, isLate, listRoutines, loadRoutine, makeRuns, monthAfter, nextPlanned, ownerChoices, routineOfRun,
} from '../routines.js';
import { todayInSeoul } from '../stock.js';
import { TaskError } from '../tasks.js';
import { layout, esc, fmtDate, csrfField, notFound } from '../views.js';
import { dayText } from './tasks.js';

const RULE_FIELDS = ['name', 'day_no', 'how', 'owner_id'];
const pick = (from, names) => Object.fromEntries(names.map((k) => [k, typeof from?.[k] === 'string' ? from[k] : '']));

const APP_NOTE = '날짜가 되거나 지나도 앱이 알려 주지 않습니다. 앱을 열어야 보입니다. 토요일, 일요일, 회사 쉬는 날이어도 날짜를 옮기지 않습니다.';
const PICK_OWNER = '<span class="tag red">맡은 사람을 정해 주세요</span>';

const options = (pairs, chosen) => pairs.map(([k, label]) => `<option value="${esc(k)}"${String(k) === String(chosen) ? ' selected' : ''}>${esc(label)}</option>`).join('');
const choose = '<option value="">골라 주세요</option>';
const people = (owners) => owners.map((u) => [u.id, `${u.display_name} ${u.title}`]);
const everyMonth = (dayNo) => (dayNo === 31 ? '매달 말일' : `매달 ${dayNo}일${dayNo > 28 ? ' <small>(없는 달은 말일)</small>' : ''}`);
const dayCell = (day, year) => `${dayText(day, year)} (${'일월화수목금토'[new Date(`${day}T00:00:00Z`).getUTCDay()]})`;
const runDay = (x, year) => (x.due_on === x.planned_on ? dayCell(x.due_on, year) : `${dayCell(x.due_on, year)} · 원래 ${dayCell(x.planned_on, year)}`);
const isBehalf = (x) => x.status === 'done' && x.done_by !== x.owner_id;

const STATUS = { open: '할 차례', done: '함', skipped: '건너뜀', off: '그만둠' };
const STATUS_COLOR = { open: ' amber', done: '', skipped: ' gray', off: ' gray' };
const statusTag = (x, today) => (isLate(x, today) ? '<b>안 함</b> <span class="tag red">늦음</span>'
  : `<span class="tag${STATUS_COLOR[x.status]}">${STATUS[x.status]}</span>${isBehalf(x) ? ' <span class="tag gray">대신 함</span>' : ''}`);

// 만들 때와 고칠 때가 같은 칸을 쓴다. gone 은 지금 이 부서의 재직자가 아닌데 맡은 사람으로 적혀 있는 사람 { id, name }.
// textarea 는 첫 줄바꿈 하나를 버리므로 늘 하나를 먼저 넣는다.
const ruleFields = (v, owners, gone = null) => `<label>이름 <input name="name" value="${esc(v.name)}" maxlength="${NAME_MAX}" required></label>
<label>며칠에 하나 <small>(1~31. 29·30·31일이 없는 달은 그달의 마지막 날이고, 31은 늘 말일입니다)</small> <input type="number" name="day_no" value="${esc(v.day_no)}" min="1" max="31" step="1" required></label>
<label>하는 법 <small>(비워도 됩니다. 처음 하는 사람이 보고 할 수 있게 적습니다. 비밀번호는 적지 마세요)</small> <textarea name="how" maxlength="${HOW_MAX}">
${esc(v.how)}</textarea></label>
<label>맡은 사람 <small>(우리 부서)</small> <select name="owner_id" required>${choose}${gone ? options([[gone.id, `${gone.name} (이 부서에 없음)`]], v.owner_id) : ''}${options(people(owners), v.owner_id)}</select></label>`;

export function routineRoutes(pool) {
  const r = express.Router();
  r.use('/routines', requireLogin);

  const denied = (req, kind, id = null, detail = {}) => record(pool, req, {
    action: `routine.${kind}`, resourceType: kind === 'run' ? 'routine_run' : 'routine', resourceId: id, result: 'denied', detail,
  });

  // ── 목록 ───────────────────────────────────
  r.get('/routines', async (req, res) => {
    let made = true;
    try {
      await makeRuns(pool);
    } catch (e) {   // 만들지 못해도 있는 것은 보여 준다. 까닭은 서버 로그에만 남긴다
      console.error('매달 하는 일의 회차를 만들지 못했습니다.', e);
      made = false;
    }
    const { today, routines } = await listRoutines(pool, req.user);
    const year = today.slice(0, 4);
    const now = today.slice(0, 7);
    const months = Array.from({ length: PAST_MONTHS + 2 }, (_, i) => monthAfter(now, i - PAST_MONTHS));   // 지난 달들, 이번 달, 다음 달

    const runCell = (x) => `<td data-run="${x.id}" data-planned="${x.planned_on}" data-due="${x.due_on}" data-status="${x.status}" data-late="${isLate(x, today) ? 1 : 0}"><a href="/routines/${x.routine_id}#run-${x.id}">${statusTag(x, today)}</a>
<div class="meta">${runDay(x, year)}</div>${x.status === 'open' && !x.owner_ok ? `<div>${PICK_OWNER}</div>` : ''}</td>`;
    // 회차가 없는 달: 시작 전이거나, 그만뒀거나, 아직 만들 때가 안 됐다
    const emptyCell = (t, month) => {
      const next = nextPlanned(t);
      if (next?.startsWith(month)) return `<td><span class="meta">${dayCell(next, year)} 예정</span></td>`;
      const day = plannedDays(t.day_no, `${month}-01`, `${month}-31`)[0];
      return `<td><span class="meta">${day < t.starts_on ? '시작 전' : t.stopped ? '그만둔 뒤' : month > now ? '예정' : '회차 없음'}</span></td>`;
    };
    const row = (t) => `<tr data-routine="${t.id}"><td><a href="/routines/${t.id}"><b>${esc(t.name)}</b></a>${t.stopped ? ' <span class="tag gray">그만둔 일</span>' : ''}
<div class="meta">${everyMonth(t.day_no)} · ${esc(t.owner_name)}</div>${t.owner_ok || t.stopped ? '' : `<div>${PICK_OWNER}</div>`}${t.old_late ? `<div><a href="/routines/${t.id}"><span class="tag red">그 앞에도 안 한 것 ${t.old_late}</span></a></div>` : ''}</td>
${months.map((m) => { const x = t.runs.find((run) => run.planned_on.startsWith(m)); return x ? runCell(x) : emptyCell(t, m); }).join('\n')}</tr>`;
    const monthHead = (m) => `<th>${m.slice(0, 4) === year ? '' : `<small>${m.slice(0, 4)}년</small> `}${Number(m.slice(5))}월${m === now ? ' <small>(이번 달)</small>' : ''}</th>`;

    res.send(layout(req, {
      title: '매달 하는 일', active: 'routines',
      body: `<div class="bar"><h1>매달 하는 일</h1><a class="btn" href="/routines/new">매달 할 일 적기</a></div>
<p class="lead">${esc(req.user.departmentName)}의 것입니다. 한 번 적어 두면 달마다 할 일이 하나씩 생기고, 안 한 달은 ‘안 함’ 으로 남습니다.</p>
${made ? '' : '<p class="error" role="alert">새 회차를 만들지 못했습니다. 아래에 빠진 달이 있을 수 있습니다. 잠시 뒤에 다시 열어 주세요.</p>'}
${routines.length ? `<div class="wide"><table class="runs"><thead><tr><th>하는 일</th>${months.map(monthHead).join('')}</tr></thead><tbody>
${routines.map(row).join('\n')}
</tbody></table></div>` : '<div class="card"><p class="meta">아직 적은 것이 없습니다.</p></div>'}
<p class="meta">할 날짜 ${AHEAD_DAYS}일 앞부터 회차가 생깁니다. ${APP_NOTE}</p>`,
    }));
  });

  // ── 만들기 ──────────────────────────────────
  async function newPage(req, values, error = '') {
    const [owners, today] = [await ownerChoices(pool, req.user.departmentId), await todayInSeoul(pool)];
    return layout(req, {
      title: '매달 할 일 적기', active: 'routines',
      body: `<p class="meta"><a href="/routines">매달 하는 일</a></p><h1>매달 할 일 적기</h1>
${error ? `<p class="error" role="alert">${esc(error)}</p>` : ''}
<form class="card" method="post" action="/routines">${csrfField(req)}${ruleFields(values, owners)}
<label>시작하는 날 <small>(이날부터의 것만 생깁니다)</small> <input type="date" name="starts_on" value="${esc(values.starts_on || (error ? '' : today))}" min="${today}" required></label>
<p class="meta">${APP_NOTE}</p>
<button class="primary">적기</button></form>`,
    });
  }

  // /routines/:id 보다 먼저 와야 new 를 번호로 읽지 않는다
  r.get('/routines/new', async (req, res) => {
    res.send(await newPage(req, { ...pick({}, [...RULE_FIELDS, 'starts_on']), owner_id: String(req.user.id) }));
  });

  r.post('/routines', async (req, res) => {
    const values = pick(req.body, [...RULE_FIELDS, 'starts_on']);
    let id;
    try {
      id = await createRoutine(pool, { values, req });
    } catch (e) {
      if (!(e instanceof TaskError)) throw e;
      return res.status(e.status).send(await newPage(req, values, e.message));
    }
    res.redirect(`/routines/${id}`);
  });

  // ── 한 가지 일 ───────────────────────────────
  const LOG = { done: '한 것으로 적음', undo: '되돌림', skip: '건너뜀', owner: '맡은 사람을 바꿈' };

  // failed 는 방금 하지 못한 일 { kind, runId(규칙이면 null), values, error }. 적던 글을 그 칸에 돌려준다.
  async function page(req, { routine: t, runs, today }, failed = null) {
    const year = today.slice(0, 4);
    const owners = await ownerChoices(pool, t.department_id);
    const isFailed = (kind, runId = null) => failed?.kind === kind && failed.runId === runId;
    const form = (action, rev, inside) => `<form method="post" action="${action}">${csrfField(req)}<input type="hidden" name="rev" value="${rev}" autocomplete="off">
${inside}</form>`;

    // ── 회차 ──
    const can = (x, kind) => RUN_ACTIONS[kind].can(req.user, x) && RUN_ACTIONS[kind].possible(x);
    const runForm = (x, kind, title, inside, button, style = 'primary') => (!can(x, kind) ? '' : `<details${isFailed(kind, x.id) ? ' open' : ''}><summary>${title}</summary>
${form(`/routines/runs/${x.id}/${kind}`, x.rev, `${inside}<button class="${style}">${button}</button>`)}</details>`);
    const noteOf = (x, kind) => (isFailed(kind, x.id) ? failed.values.note : '');
    const line = (x, kind, label, required = false) => `<label>${label} <input name="note" value="${esc(noteOf(x, kind))}" maxlength="${NOTE_MAX}"${required ? ' required' : ''}></label>`;
    const result = (x) => {
      if (x.status === 'done') return `<p>${esc(x.done_name)} · ${esc(fmtDate(x.done_at))}${x.note ? ` · ${esc(x.note)}` : ''}</p>`;
      return x.status === 'skipped' ? `<p>까닭: ${esc(x.note)}</p>` : '';
    };
    // 규칙을 고친 뒤에도 이미 생긴 회차는 만들 때의 이름과 하는 법으로 한다. 지금 규칙과 다를 때만 따로 보여 준다.
    const asMade = (x) => (x.name === t.name && x.how === t.how ? '' : `<details><summary>이 회차가 생길 때의 이름과 하는 법</summary><p><b>${esc(x.name)}</b></p><p class="post-body">${x.how ? esc(x.how) : '하는 법을 적지 않았습니다.'}</p></details>`);
    const history = (x) => (x.log.length === 0 ? '' : `<details><summary>이력 ${x.log.length}</summary><ul>${x.log.map((l) => `<li data-log="${l.kind}">${LOG[l.kind]}${l.note ? `: ${esc(l.note)}` : ''} <span class="meta">${esc(l.actor)} · ${esc(fmtDate(l.created_at))}</span></li>`).join('')}</ul></details>`);
    const runItem = (x) => `<li id="run-${x.id}" data-status="${x.status}"><b>${runDay(x, year)}</b> ${statusTag(x, today)}
<p class="meta">맡은 사람: ${esc(x.owner_name)}${x.status === 'open' && !x.owner_ok ? ` ${PICK_OWNER}` : ''}</p>
${result(x)}${asMade(x)}
${runForm(x, 'done', '한 것으로 적기', line(x, 'done', '한 줄 <small>(비워도 됩니다)</small>'), '했음')}
${runForm(x, 'skip', '이번 달은 건너뛰기', `${line(x, 'skip', '까닭', true)}<p class="meta">건너뛴 것은 되돌릴 수 없습니다.</p>`, '건너뜀', 'btn ghost')}
${runForm(x, 'owner', '이 회차의 맡은 사람 바꾸기', `<label>새로 맡을 사람 <select name="owner_id" required>${choose}${options(people(owners.filter((u) => u.id !== x.owner_id)), isFailed('owner', x.id) ? failed.values.owner_id : '')}</select></label>
<p class="meta">이 회차만 바뀝니다. 앞으로 생길 것은 아래 ‘고치기’ 에서 바꿉니다.</p>`, '바꾸기')}
${runForm(x, 'undo', '잘못 적었으면 되돌리기', `${line(x, 'undo', '까닭 <small>(비워도 됩니다)</small>')}<p class="meta">한 때부터 ${UNDO_DAYS}일 안에만 됩니다. 되돌린 것도 이력에 남습니다.</p>`, '되돌리기', 'btn ghost')}
${history(x)}</li>`;

    // ── 규칙 ──
    const manages = !t.stopped && canManageRoutine(req.user, t);
    const rule = isFailed('edit') ? failed.values : { ...t, day_no: String(t.day_no) };
    const manage = !manages ? '' : `<section class="card"><h2>규칙</h2>
<details${isFailed('edit') ? ' open' : ''}><summary>고치기</summary>${form(`/routines/${t.id}/edit`, t.rev, `<p class="notice">아직 안 생긴 회차부터 바뀝니다. 이미 생긴 회차의 날짜와 맡은 사람은 그대로입니다. 이번 달 회차가 이미 있으면 새 날짜는 다음 달부터입니다.</p>
${ruleFields(rule, owners, t.owner_ok ? null : { id: t.owner_id, name: t.owner_name })}<button class="primary">저장</button>`)}</details>
<details${isFailed('stop') ? ' open' : ''}><summary>그만두기</summary>${form(`/routines/${t.id}/stop`, t.rev, '<p class="notice">앞으로 생기지 않고, 이미 생긴 것 가운데 내일부터의 것은 ‘그만둠’ 이 됩니다. 오늘 것과 지난 것은 남습니다. 다시 시작할 수 없어 새로 적어야 합니다.</p><button class="danger">그만두기</button>')}</details></section>`;

    // 적던 칸이 그사이에 화면에서 없어졌으면 글을 따로 보여 준다.
    const failedRun = failed?.runId ? runs.find((x) => x.id === failed.runId) : null;
    const shown = !failed || (failed.runId ? Boolean(failedRun) && can(failedRun, failed.kind) : manages);
    const lost = shown ? '' : ['name', 'how', 'note'].map((k) => failed.values[k]?.trim()).filter(Boolean).map((v) => `<p class="post-body">${esc(v)}</p>`).join('');
    const next = nextPlanned(t);

    return layout(req, {
      title: t.name, active: 'routines',
      body: `<p class="meta"><a href="/routines">매달 하는 일</a></p>
<h1>${esc(t.name)}${t.stopped ? ' <span class="tag gray">그만둔 일</span>' : ''}</h1>
${failed ? `<p class="error" role="alert">${esc(failed.error)}</p>` : ''}
${lost ? `<div class="card"><p class="meta">저장되지 않은, 적던 글입니다.</p>${lost}</div>` : ''}
${t.owner_ok || t.stopped ? '' : '<p class="notice"><b>맡은 사람을 정해 주세요.</b> 맡은 사람이 퇴사했거나 다른 부서로 옮겼습니다. 저절로 바꾸지 않습니다. 앞으로의 것은 ‘고치기’ 에서, 이미 생긴 회차는 부서장이 그 회차에서 정합니다.</p>'}
<section class="card"><dl class="fields"><dt>언제</dt><dd>${everyMonth(t.day_no)}</dd><dt>맡은 사람</dt><dd>${esc(t.owner_name)}${t.owner_ok || t.stopped ? '' : ` ${PICK_OWNER}`}</dd>
<dt>시작한 날</dt><dd>${dayCell(t.starts_on, year)}</dd><dt>만든 사람</dt><dd>${esc(t.creator_name)}</dd>${t.stopped ? `<dt>그만둔 때</dt><dd>${esc(fmtDate(t.stopped_at))}</dd>` : ''}</dl></section>
<section class="card"><h2>하는 법</h2>${t.how ? `<div class="post-body">${esc(t.how)}</div>` : '<p class="meta">적지 않았습니다.</p>'}</section>
<h2>회차</h2>
${next ? `<p class="meta">다음에 생길 회차: ${dayCell(next, year)}. ${AHEAD_DAYS}일 앞부터, 홈이나 ‘매달 하는 일’ 을 열 때 생깁니다.</p>` : ''}
${runs.length ? `<ul class="card own logs">${runs.map(runItem).join('\n')}</ul>` : '<div class="card"><p class="meta">아직 생긴 회차가 없습니다.</p></div>'}
${manage}
<p class="meta">${APP_NOTE}</p>`,
    });
  }

  r.get('/routines/:id', async (req, res) => {
    const found = await loadRoutine(pool, req.user, req.params.id);
    if (!found.routine) return notFound(req, res);
    res.send(await page(req, found));
  });

  // 규칙과 회차의 저장이 같은 순서로 답한다. change 가 업무 오류를 던지면 지금 내용을 다시 읽어 적던 글과 함께 그린다.
  async function save(req, res, { routineId, runId = null, kind, values, refuse, change }) {
    const { routine, exists } = routineId === null ? {} : await loadRoutine(pool, req.user, routineId);
    if (!routine) {
      if (exists) await refuse();
      return notFound(req, res);
    }
    try {
      await change();
    } catch (e) {
      if (!(e instanceof TaskError)) throw e;
      if (e.status === 404 || e.status === 403) await refuse();
      const now = await loadRoutine(pool, req.user, routineId);   // 그사이에 볼 수 없게 됐을 수도 있어 다시 읽는다
      if (e.status === 404 || !now.routine) return notFound(req, res);
      return res.status(e.status).send(await page(req, now, { kind, runId, values, error: e.message }));
    }
    res.redirect(`/routines/${routineId}${runId === null ? '' : `#run-${runId}`}`);
  }

  for (const kind of Object.keys(RUN_ACTIONS)) {
    r.post(`/routines/runs/:id/${kind}`, async (req, res) => {
      const { id } = req.params;
      const values = pick(req.body, ['note', 'owner_id', 'rev']);
      await save(req, res, {
        routineId: await routineOfRun(pool, id), runId: String(Number(id)), kind, values,
        refuse: () => denied(req, 'run', id, { kind }), change: () => changeRun(pool, { id, kind, values, req }),
      });
    });
  }

  for (const kind of ['edit', 'stop']) {
    r.post(`/routines/:id/${kind}`, async (req, res) => {
      const { id } = req.params;
      const values = pick(req.body, kind === 'edit' ? [...RULE_FIELDS, 'rev'] : ['rev']);
      await save(req, res, { routineId: id, kind, values, refuse: () => denied(req, kind, id), change: () => changeRoutine(pool, { id, kind, values, req }) });
    });
  }

  return r;
}
