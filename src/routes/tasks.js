// 업무 요청 화면 (52편): 목록, 부탁하기, 상세와 처리. 두 사람과 전에 맡았던 사람(56편) 말고는 누구에게나 없는 주소와 같은 404 다.
// 누구 차례이고 무엇을 할 수 있는지는 tasks.js 의 표가 정한다. 여기서는 그것을 그리기만 한다.
// 기록: 바꾼 일은 tasks.js 가 남긴다. 볼 수 없는 사람(404)과 할 수 없는 사람(403)의 시도는 여기서 denied 로 남긴다.
import express from 'express';
import { requireLogin } from '../auth.js';
import { record } from '../audit.js';
import { taskReach } from '../policy.js';
import {
  BODY_MAX, BOXES, KINDS, NOTE_MAX, REOPEN_DAYS, TITLE_MAX, TaskError, assigneeChoices, createTask, isOpen, listTasks, loadTask,
  markSeen, moveTask, movesOf, taskClock, turnOf,
} from '../tasks.js';
import { layout, esc, fmtDate, csrfField, notFound } from '../views.js';

export const STATUS = { waiting: '접수 대기', doing: '하는 중', asking: '답 기다림', done: '끝남', cancelled: '취소' };
const EVENTS = {
  create: '부탁함', accept: '받음', ask: '물어봄', answer: '답함', due: '기한이 바뀜', done: '끝남', reopen: '다시 부탁함', return: '돌려보냄', cancel: '취소함',
  handover: '담당이 바뀜',
};
const SIDES = { assignee: '맡은 사람', requester: '부탁한 사람' };
const NOTES = `<ul class="meta">
<li>부탁한 사람과 맡은 사람, 두 사람만 봅니다. 같은 부서 사람도, 부서장도, 시스템 관리자도 볼 수 없습니다.</li>
<li>부서를 옮기거나 퇴사하는 사람의 남은 일은 다른 사람에게 넘어갈 수 있습니다. 새 담당자는 처음부터의 이력을 봅니다. 그때 부서장과 인사 담당에게는 제목·상대·끝날 날·상태만 보입니다.</li>
<li>메일이나 메신저로 보내지 않습니다. 이 화면과 메뉴의 숫자에서만 알 수 있습니다.</li>
<li>상대가 읽었는지는 알려 주지 않습니다.</li>
</ul>`;

// 요청에서 쓰는 칸만, 글자 하나인 것만 읽는다.
const pick = (from, names) => Object.fromEntries(names.map((k) => [k, typeof from?.[k] === 'string' ? from[k] : '']));
export const leftTag = (left) => (left ? ' <span class="tag gray">퇴사</span>' : '');
const statusText = (t) => (t.returned ? '돌려보냄' : STATUS[t.status]);

// '1월 8일'. year 를 주면 그 해가 아닌 날짜에만 연도를 붙인다.
export const dayText = (day, year) => `${day.slice(0, 4) === year ? '' : `${day.slice(0, 4)}년 `}${Number(day.slice(5, 7))}월 ${Number(day.slice(8))}일`;
const movedText = (e) => (e.old_due.slice(0, 4) === e.new_due.slice(0, 4)
  ? `${dayText(e.old_due, e.old_due.slice(0, 4))} → ${dayText(e.new_due, e.new_due.slice(0, 4))}` : `${dayText(e.old_due)} → ${dayText(e.new_due)}`);

const isLate = (t) => isOpen(t) && t.days_left < 0;
export const leftText = (t) => {
  if (!isOpen(t)) return '';
  if (t.days_left < 0) return ` <span class="tag red">${-t.days_left}일 지남</span>`;
  return t.days_left === 0 ? ' <span class="tag amber">오늘까지</span>' : ` <span class="meta">${t.days_left}일 남음</span>`;
};

const turnWord = (t, me) => { const who = turnOf(t); return who === null ? 'none' : who === Number(me) ? 'me' : 'other'; };
const turnName = (t) => (turnOf(t) === Number(t.requester_id) ? t.requester_name : t.assignee_name);
const nowText = (t) => (isOpen(t) ? `지금: <b>${esc(turnName(t))} 차례</b> (${STATUS[t.status]})` : `지금: ${statusText(t)}`);

// 지금 무엇을 하면 되는지. 맡은 사람과 부탁한 사람에게 다른 말을 한다.
function nextText(t, me) {
  const asked = Number(t.requester_id) === Number(me);
  if (t.status === 'waiting') return asked ? '맡은 사람이 받으면 시작합니다.' : '받거나, 까닭을 적고 돌려보내 주세요.';
  if (t.status === 'doing') return asked ? '맡은 사람이 하고 있습니다. 물어보면 내 차례가 됩니다.' : '끝나면 무엇을 어디에 두었는지 적어 주세요. 모르는 것은 물어보면 상대 차례가 됩니다.';
  if (t.status === 'asking') return asked ? '물어본 말에 답을 적어 주세요. 답하면 맡은 사람 차례로 돌아갑니다.' : '부탁한 사람의 답을 기다립니다. 답이 오면 내 차례가 됩니다.';
  if (t.status === 'cancelled') return t.returned ? '맡은 사람이 돌려보냈습니다. 까닭은 아래 이력에 있습니다.' : '부탁한 사람이 거뒀습니다.';
  if (!t.can_reopen) return `끝난 지 ${REOPEN_DAYS}일이 지나 다시 부탁할 수 없습니다.`;
  return asked ? `모자란 것이 있으면 ${esc(fmtDate(t.reopen_until))}까지 다시 부탁할 수 있습니다.` : '부탁한 사람이 다시 부탁하지 않으면 할 일이 없습니다.';
}

// 할 수 있는 일마다의 칸. open 이면 펼쳐 두고, 아니면 눌러서 펼친다.
const FORMS = {
  accept: { title: '받기', button: '받았습니다', open: true, help: '받은 뒤에는 돌려보낼 수 없습니다.' },
  answer: { title: '답하기', button: '답하고 차례 넘기기', open: true, note: '답', lines: true },
  done: { title: '끝내기', button: '끝났습니다', open: true, note: '무엇을 어디에 두었는지 한 줄' },
  ask: { title: '물어보기', button: '물어보고 차례 넘기기', note: '물어볼 말', lines: true, help: '물어볼 말을 적어야 부탁한 사람 차례가 됩니다.' },
  due: { title: '끝날 날 바꾸기', button: '바꾸기', note: '까닭', due: true, help: '바로 바뀌고, 부탁한 사람에게 ‘기한이 바뀜’이 보입니다. 옛 날짜와 까닭은 이력에 남습니다.' },
  reopen: { title: '다시 부탁하기', button: '다시 부탁', note: '까닭', due: true, help: '새 끝날 날을 적습니다. 바로 ‘하는 중’으로 돌아갑니다.' },
  return: { title: '돌려보내기', button: '돌려보내기', note: '까닭', danger: true, help: '이 부탁은 취소되고 다시 살릴 수 없습니다.' },
  cancel: { title: '부탁 거두기', button: '취소', danger: true, help: '취소하면 되돌릴 수 없습니다.' },
};

const dueInput = (value, clock, label = '끝날 날') => `<label>${label} <input type="date" name="due_on" value="${esc(value)}" min="${clock.today}" max="${clock.last}" required></label>`;

export function taskRoutes(pool) {
  const r = express.Router();
  r.use('/tasks', requireLogin);

  r.get('/tasks', async (req, res) => {
    const me = req.user.id;
    const box = typeof req.query.box === 'string' && Object.hasOwn(BOXES, req.query.box) ? req.query.box : 'turn';
    const [clock, all] = await Promise.all([taskClock(pool), listTasks(pool, me)]);
    const tab = ([key, b]) => {
      const inBox = all.filter((t) => b.has(t, me));
      const news = inBox.filter((t) => t.news.length > 0).length;
      return `<a class="btn${key === box ? '' : ' ghost'}" href="/tasks?box=${key}"${key === box ? ' aria-current="page"' : ''}>${b.label} ${inBox.length}${news ? ` · 새 소식 ${news}` : ''}</a>`;
    };
    const rows = all.filter((t) => BOXES[box].has(t, me));
    const row = (t) => `<tr data-task="${t.id}" data-status="${t.status}" data-turn="${turnWord(t, me)}" data-late="${isLate(t) ? 1 : 0}" data-news="${t.news.length ? 1 : 0}">
<td data-label="제목"><a href="/tasks/${t.id}">${esc(t.title)}</a>${t.news.length ? ` <span class="tag amber">새 소식</span> <span class="meta">${[...new Set(t.news)].map((k) => EVENTS[k]).join(', ')}</span>` : ''}</td>
<td data-label="지금">${nowText(t)}</td>
<td data-label="끝날 날" class="day">${dayText(t.due, clock.today.slice(0, 4))}${leftText(t)}</td>
<td data-label="부탁한 사람">${esc(t.requester_name)}${leftTag(t.requester_left)}</td>
<td data-label="맡은 사람">${esc(t.assignee_name)}${leftTag(t.assignee_left)}</td></tr>`;
    res.send(layout(req, {
      title: '업무 요청', active: 'tasks',
      body: `<div class="bar"><h1>업무 요청</h1><div class="row"><a class="btn ghost" href="/handover">남은 일 넘기기</a><a class="btn" href="/tasks/new">부탁하기</a></div></div>
<div class="row tabs">${Object.entries(BOXES).map(tab).join('')}</div>
${rows.length ? `<table class="cards"><thead><tr><th>제목</th><th>지금</th><th>끝날 날</th><th>부탁한 사람</th><th>맡은 사람</th></tr></thead><tbody>
${rows.map(row).join('\n')}
</tbody></table>` : `<div class="card"><p class="meta">${box === 'turn' ? '지금 내 차례인 일이 없습니다.' : '여기에 놓인 일이 없습니다.'}</p></div>`}
${NOTES}`,
    }));
  });

  async function newPage(req, values, error = '') {
    const [clock, people] = await Promise.all([taskClock(pool), assigneeChoices(pool, req.user.id)]);
    return layout(req, {
      title: '부탁하기', active: 'tasks',
      body: `<p class="meta"><a href="/tasks">업무 요청</a></p>
<h1>부탁하기</h1>
<p class="lead">허락을 받는 일은 승인 요청이나 결재로 올립니다. 여기서는 다른 사람에게 일을 부탁합니다.</p>
<form class="card" method="post" action="/tasks">
${csrfField(req)}
${error ? `<p class="error" role="alert">${esc(error)}</p>` : ''}
<label>맡을 사람 <select name="assignee" required><option value="">고르세요</option>
${people.map((p) => `<option value="${p.id}"${String(p.id) === values.assignee ? ' selected' : ''}>${esc(p.display_name)} ${esc(p.title)} (${esc(p.department_name)})</option>`).join('\n')}
</select></label>
<label>제목 <input name="title" value="${esc(values.title)}" maxlength="${TITLE_MAX}" required></label>
<label>부탁할 내용 <textarea name="body" maxlength="${BODY_MAX}" required>
${esc(values.body)}</textarea></label>
${dueInput(values.due_on, clock)}
<p class="meta">부탁한 뒤에는 제목·내용·맡을 사람을 고칠 수 없습니다. 고치려면 취소하고 새로 부탁합니다. 끝날 날은 맡은 사람이 까닭을 적고 바꿀 수 있습니다.</p>
<div class="row"><button class="primary">부탁하기</button><a class="btn ghost" href="/tasks">그만두기</a></div>
</form>
${NOTES}`,
    });
  }

  const NEW_FIELDS = ['assignee', 'title', 'body', 'due_on'];
  r.get('/tasks/new', async (req, res) => { res.send(await newPage(req, pick({}, NEW_FIELDS))); });

  r.post('/tasks', async (req, res) => {
    const values = pick(req.body, NEW_FIELDS);
    try {
      res.redirect(`/tasks/${await createTask(pool, { values, req })}`);
    } catch (e) {
      if (!(e instanceof TaskError)) throw e;
      res.status(e.status).send(await newPage(req, values, e.message));
    }
  });

  const event = (e) => `<li data-event="${e.kind}"><b>${EVENTS[e.kind]}</b>${e.old_due ? ` ${movedText(e)}` : ''}${e.side ? ` ${SIDES[e.side]} ${esc(e.from_name)} → ${esc(e.to_name)}` : ''} <span class="meta">${esc(e.actor_name)} · ${esc(fmtDate(e.created_at))}</span>${e.note === null ? '' : `<div class="post-body">${esc(e.note)}</div>`}</li>`;
  const history = (events) => `<section class="card"><h2>이력</h2><ul class="own">${events.map(event).join('\n')}</ul></section>`;

  // 전에 맡았던 사람의 화면. 지금의 상태·끝날 날·두 사람은 넘긴 뒤에 바뀌었을 수 있으므로 보여 주지 않는다. 처리하는 칸도 없다.
  function showPast(req, res, task, until, status, failed) {
    const events = task.events.filter((e) => Number(e.id) <= until);
    const last = events.at(-1);
    res.status(status).send(layout(req, {
      title: task.title, active: 'tasks',
      body: `<p class="meta"><a href="/tasks">업무 요청</a> · <a href="/handover">남은 일 넘기기</a></p>
<h1>${esc(task.title)}</h1>
<p class="notice" data-turn="none">${esc(fmtDate(last.created_at))} 에 ${esc(last.to_name)} 님에게 넘어간 일입니다. 그때까지의 이력만 볼 수 있고 처리할 수는 없습니다.</p>
${failed ? `<p class="error" role="alert">${esc(failed.error)}</p>` : ''}
${failed && failed.values.note.trim() !== '' ? `<div class="card"><p class="meta">저장되지 않은, 적던 글입니다.</p><p class="post-body">${esc(failed.values.note)}</p></div>` : ''}
<div class="card post-body">${esc(task.body)}</div>
${history(events)}
${NOTES}`,
    }));
  }

  // 상세를 보여 주고, 보여 준 이력까지 봤다고 적는다. failed 는 방금 하지 못한 일 { kind, values, error }.
  async function show(req, res, task, status = 200, failed = null) {
    const reach = taskReach(req.user, task);
    if (!reach) return notFound(req, res);   // 처리하는 사이에 넘어가 더 볼 수 없게 됐다
    if (reach.until !== null) return showPast(req, res, task, reach.until, status, failed);
    const me = req.user.id;
    const clock = await taskClock(pool);
    const year = clock.today.slice(0, 4);
    const kinds = movesOf(task, me).map((m) => m.kind);
    const moved = task.events.findLast((e) => e.kind === 'due');
    const question = task.events.findLast((e) => e.kind === 'ask');

    const form = (kind) => {
      const f = FORMS[kind];
      const values = failed?.kind === kind ? failed.values : { note: '', due_on: '' };
      const note = !f.note ? '' : f.lines
        ? `<label>${f.note} <textarea class="short" name="note" maxlength="${NOTE_MAX}" required>\n${esc(values.note)}</textarea></label>`
        : `<label>${f.note} <input name="note" value="${esc(values.note)}" maxlength="${NOTE_MAX}" required></label>`;
      const inside = `<form method="post" action="/tasks/${task.id}/${kind}">${csrfField(req)}
${kind === 'answer' ? `<blockquote class="post-body">${esc(question.note)}</blockquote>` : ''}
${f.due ? dueInput(values.due_on, clock, '새 끝날 날') : ''}${note}
${f.help ? `<p class="meta">${f.help}</p>` : ''}
<button class="${f.danger ? 'danger' : 'primary'}">${f.button}</button></form>`;
      return f.open ? `<section class="card"><h2>${f.title}</h2>${inside}</section>`
        : `<details class="card"${failed?.kind === kind ? ' open' : ''}><summary>${f.title}</summary>${inside}</details>`;
    };
    // 그 일의 칸이 없어졌으면(403·409) 적던 글을 따로 돌려준다.
    const lost = failed && !kinds.includes(failed.kind) && failed.values.note.trim() !== ''
      ? `<div class="card"><p class="meta">저장되지 않은, 적던 글입니다.</p><p class="post-body">${esc(failed.values.note)}</p></div>` : '';

    const gone = Number(me) === Number(task.requester_id) ? task.assignee_left : task.requester_left;
    const goneText = Number(me) === Number(task.requester_id)
      ? '맡은 사람이 퇴사했습니다. 넘겨지기를 기다리는 중입니다. 급하면 취소하고 다른 사람에게 새로 부탁할 수 있습니다.'
      : '부탁한 사람이 퇴사했습니다. 그 부서의 동료에게 넘겨지기를 기다리는 중입니다.';

    const turn = turnWord(task, me);
    const page = layout(req, {
      title: task.title, active: 'tasks',
      body: `<p class="meta"><a href="/tasks">업무 요청</a></p>
<h1>${esc(task.title)}</h1>
<p class="${turn === 'me' ? 'notice' : 'ok'}" data-turn="${turn}">${nowText(task)}. ${nextText(task, me)}</p>
${failed ? `<p class="error" role="alert">${esc(failed.error)}</p>` : ''}${lost}
${isOpen(task) && gone ? `<p class="error">${goneText}</p>` : ''}
<div class="card"><dl class="fields">
<dt>끝날 날</dt><dd><b data-due="${task.due}">${dayText(task.due, year)}</b>${leftText(task)}${moved ? ` <span class="tag amber">기한이 바뀜</span> <span class="meta">${movedText(moved)}</span>` : ''}</dd>
<dt>부탁한 사람</dt><dd>${esc(task.requester_name)}${leftTag(task.requester_left)}</dd>
<dt>맡은 사람</dt><dd>${esc(task.assignee_name)}${leftTag(task.assignee_left)}</dd>
<dt>부탁한 때</dt><dd>${esc(fmtDate(task.created_at))}</dd>
</dl></div>
<div class="card post-body">${esc(task.body)}</div>
${kinds.map(form).join('\n')}
${history(task.events)}
${NOTES}`,
    });
    await markSeen(pool, task, me);
    res.status(status).send(page);
  }

  // 볼 수 있는 일이면 돌려준다. 아니면 거부를 기록하고(없는 번호는 기록하지 않는다) 404 로 답한 뒤 null.
  async function findTask(req, res, action) {
    const task = await loadTask(pool, req.params.id, req.user.id);
    if (taskReach(req.user, task)) return task;
    if (task) await record(pool, req, { action, resourceType: 'task', resourceId: task.id, result: 'denied' });
    notFound(req, res);
    return null;
  }

  r.get('/tasks/:id', async (req, res) => {
    const task = await findTask(req, res, 'task.read');
    if (task) await show(req, res, task);
  });

  for (const kind of KINDS) {
    r.post(`/tasks/:id/${kind}`, async (req, res) => {
      const action = `task.${kind}`;
      const task = await findTask(req, res, action);
      if (!task) return;
      const values = pick(req.body, ['note', 'due_on']);
      if (taskReach(req.user, task).until !== null) {
        await record(pool, req, { action, resourceType: 'task', resourceId: task.id, result: 'denied' });
        return show(req, res, task, 403, { kind, values, error: '다른 사람에게 넘어간 일이라 처리할 수 없습니다.' });
      }
      try {
        await moveTask(pool, { taskId: task.id, kind, values, req });
      } catch (e) {
        if (!(e instanceof TaskError)) throw e;
        if (e.status === 403) await record(pool, req, { action, resourceType: 'task', resourceId: task.id, result: 'denied' });
        // 그사이에 바뀌었을 수 있으므로 다시 읽어 지금 상태를 보여 준다.
        return show(req, res, await loadTask(pool, req.params.id, req.user.id), e.status, { kind, values, error: e.message });
      }
      res.redirect(`/tasks/${task.id}`);
    });
  }

  return r;
}
