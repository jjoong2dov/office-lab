// 입사 준비 화면. 보는 것은 로그인한 사람 모두, 넣기·계정·입사·취소는 인사 담당(canManageOnboarding), 할 일은 맡은 부서만 한다.
// 인사 담당이 아닌 사람의 시도는 여기서 denied 로 남긴다. 응답 순서: 403 → 404 → 409 → 400 (할 일은 어느 부서 것인지 알아야 해서 404 가 먼저다).
import crypto from 'node:crypto';
import express from 'express';
import { requireLogin } from '../auth.js';
import { record } from '../audit.js';
import {
  ACCOUNT, NAME_MAX, NOTE_MAX, OnboardingError, TITLE_MAX, USERNAME_PATTERN, cancelOnboarding, changeTask, createAccount, createOnboarding,
  findOnboarding, joinOnboarding, listDepartments, listOpenTasks, listWaiting, startRange,
} from '../onboarding.js';
import { isKey } from '../orders.js';
import { canDoOnboardingTask, canManageOnboarding } from '../policy.js';
import { layout, esc, csrfField, fmtDate, notFound } from '../views.js';

const FIELDS = ['display_name', 'department', 'title', 'starts_on', 'submit_key'];
const textOf = (v) => (typeof v === 'string' ? v : '');
const STATUS = { waiting: ['기다림', ' amber'], joined: ['입사함', ''], cancelled: ['취소', ' gray'] };
const TASK_STATES = { late: ['늦음', ' red'], today: ['오늘까지', ' amber'], open: ['남음', ' gray'], done: ['끝남', ''] };
const tag = ([label, color]) => `<span class="tag${color}">${label}</span>`;
const PRIVATE = '주민등록번호·계좌번호·건강 같은 개인 정보는 적지 마세요.';

function daysText(n) {
  if (n > 0) return `<b>D-${n}</b>`;
  return n === 0 ? '<span class="tag amber">오늘 첫날</span>' : `<span class="tag red">첫날에서 ${-n}일 지남</span>`;
}

export function onboardingRoutes(pool) {
  const r = express.Router();
  r.use('/onboarding', requireLogin);

  // 인사 담당이면 true. 아니면 403 으로 답하고, action 이 있으면 거부로 기록한다.
  async function onlyHr(req, res, action = null, id = null) {
    if (canManageOnboarding(req.user)) return true;
    if (action) await record(pool, req, { action, resourceType: 'onboarding', resourceId: id, result: 'denied' });
    res.status(403).send(layout(req, {
      title: '할 수 없음', active: 'onboarding',
      body: '<div class="empty"><h1>할 수 없습니다</h1><p>입사 예정자를 넣고 계정을 만들고 취소하는 것은 인사 담당만 합니다.</p><p><a href="/onboarding">입사 준비로</a></p></div>',
    }));
    return false;
  }

  r.get('/onboarding', async (req, res) => {
    const mine = req.query.mine === '1';
    const [people, tasks] = await Promise.all([listWaiting(pool), listOpenTasks(pool, { departmentId: mine ? req.user.departmentId : null })]);
    const person = (o) => `<tr data-onboarding="${o.id}" data-left="${o.tasks_left}"><td data-label="이름"><a href="/onboarding/${o.id}">${esc(o.display_name)}</a> ${esc(o.title)}</td>
<td data-label="부서">${esc(o.department_name)}</td><td class="day" data-label="첫날">${o.starts_on}</td><td data-label="남은 날">${daysText(o.days_left)}</td>
<td data-label="안 끝난 일">${o.tasks_left === 0 ? '<span class="tag">모두 끝남</span>' : `${o.tasks_left}건`}</td></tr>`;
    const task = (t) => `<tr data-task="${t.id}" data-due="${t.due_on}" data-state="${t.state}"><td class="day" data-label="끝낼 날">${t.due_on} ${tag(TASK_STATES[t.state])}</td>
<td data-label="할 일">${esc(t.label)}</td><td data-label="누구"><a href="/onboarding/${t.onboarding_id}">${esc(t.display_name)}</a>${t.status === 'joined' ? ' <span class="tag">입사함</span>' : ''}</td>
<td data-label="맡은 부서">${esc(t.department_name)}</td></tr>`;
    res.send(layout(req, {
      title: '입사 준비', active: 'onboarding',
      body: `<div class="bar"><h1>입사 준비</h1>${canManageOnboarding(req.user) ? '<a class="btn" href="/onboarding/new">입사 예정자 넣기</a>' : ''}</div>
<h2>기다리는 사람</h2>
${people.length === 0 ? '<div class="card"><p class="meta">기다리는 사람이 없습니다.</p></div>' : `<table class="cards"><thead><tr><th>이름</th><th>부서</th><th>첫날</th><th>남은 날</th><th>안 끝난 일</th></tr></thead><tbody>
${people.map(person).join('\n')}
</tbody></table>`}
<p class="meta">첫날에 오지 않으면 인사 담당이 취소합니다. 로그인은 날짜만 보고 열리므로, 취소하기 전까지는 열려 있습니다.</p>
<h2>안 끝난 일</h2>
<div class="row tabs"><a class="btn${mine ? ' ghost' : ''}" href="/onboarding">모두</a><a class="btn${mine ? '' : ' ghost'}" href="/onboarding?mine=1">${esc(req.user.departmentName)}이 맡은 것</a></div>
${tasks.length === 0 ? '<div class="card"><p class="meta">안 끝난 일이 없습니다.</p></div>' : `<table class="cards"><thead><tr><th>끝낼 날</th><th>할 일</th><th>누구</th><th>맡은 부서</th></tr></thead><tbody>
${tasks.map(task).join('\n')}
</tbody></table>`}
<p class="meta">입사한 뒤에도 안 끝난 일은 여기에 계속 남습니다. 메뉴의 숫자는 우리 부서가 맡은 일 가운데 끝낼 날이 됐거나 지난 것입니다.</p>`,
    }));
  });

  // ── 넣기 ───────────────────────────────────
  async function newPage(req, values, error = '') {
    const [departments, range] = await Promise.all([listDepartments(pool), startRange(pool)]);
    const options = departments.map((d) => `<option value="${d.id}"${String(d.id) === values.department ? ' selected' : ''}>${esc(d.name)}</option>`).join('');
    return layout(req, {
      title: '입사 예정자 넣기', active: 'onboarding',
      body: `<p class="meta"><a href="/onboarding">입사 준비</a></p>
<h1>입사 예정자 넣기</h1>
${error ? `<p class="error" role="alert">${esc(error)}</p>` : ''}
<form class="card" method="post" action="/onboarding">${csrfField(req)}<input type="hidden" name="submit_key" value="${esc(isKey(values.submit_key) ? values.submit_key : crypto.randomUUID())}" autocomplete="off">
<p class="notice">주민등록번호·계좌번호는 어느 칸에도 적지 마세요. 서류 사본도 넣지 않습니다. 서류는 받았는지만 표시합니다.</p>
<label>이름 <small>(번호나 계좌는 적지 않습니다)</small> <input name="display_name" value="${esc(values.display_name)}" maxlength="${NAME_MAX}" autocomplete="off" required></label>
<label>입사할 부서 <select name="department" required><option value="">골라 주세요</option>${options}</select></label>
<label>직급 <small>(번호나 계좌는 적지 않습니다)</small> <input name="title" value="${esc(values.title)}" maxlength="${TITLE_MAX}" required></label>
<label>첫날 <small>(${range.last} 까지)</small> <input type="date" name="starts_on" value="${esc(values.starts_on)}" min="${range.first}" max="${range.last}" required></label>
<p class="meta">넣으면 부서마다 할 일이 생깁니다. 이름과 부서, 첫날은 로그인한 모든 직원에게 보이고, 넣은 다음에는 고칠 수 없습니다. 틀렸으면 취소하고 다시 넣습니다.</p>
<button class="primary">넣기</button></form>`,
    });
  }

  r.get('/onboarding/new', async (req, res) => {
    if (!await onlyHr(req, res)) return;
    res.send(await newPage(req, Object.fromEntries(FIELDS.map((k) => [k, '']))));
  });

  r.post('/onboarding', async (req, res) => {
    if (!await onlyHr(req, res, 'onboarding.create')) return;
    const values = Object.fromEntries(FIELDS.map((k) => [k, textOf(req.body?.[k])]));
    let id;
    try {
      id = await createOnboarding(pool, { values, req });
    } catch (e) {
      if (!(e instanceof OnboardingError)) throw e;
      return res.status(e.status).send(await newPage(req, { ...values, submit_key: e.newKey ? '' : values.submit_key }, e.message));
    }
    res.redirect(`/onboarding/${id}`);
  });

  // ── 상세 ───────────────────────────────────
  // password 는 계정을 만든 바로 그 응답에서만 준다.
  function detailPage(req, o, { error = '', username = '', password = null } = {}) {
    const hr = canManageOnboarding(req.user);
    const waiting = o.status === 'waiting';
    const action = (t) => {
      if (o.status === 'cancelled') return '';
      if (t.code === ACCOUNT) return t.state === 'done' ? '' : '<span class="meta">인사 담당이 계정을 만들면 끝납니다</span>';
      if (!canDoOnboardingTask(req.user, t)) return '';
      if (t.state !== 'done') return `<form method="post" action="/onboarding/tasks/${t.id}/done">${csrfField(req)}<button class="primary" aria-label="${esc(t.label)} 끝냄">끝냄</button></form>`;
      return `<details><summary>되돌리기</summary><form method="post" action="/onboarding/tasks/${t.id}/undo">${csrfField(req)}
<label>이유 <small>(모두에게 보입니다. ${PRIVATE})</small> <input name="note" maxlength="${NOTE_MAX}" required></label><button class="danger">되돌리기</button></form></details>`;
    };
    const row = (t) => `<tr data-task="${t.id}" data-due="${t.due_on}" data-state="${t.state}"><td data-label="할 일">${esc(t.label)}</td><td data-label="맡은 부서">${esc(t.department_name)}</td>
<td class="day" data-label="끝낼 날">${t.due_on}</td><td data-label="상태">${tag(TASK_STATES[t.state])}${t.state === 'done' ? `<br><span class="meta">${esc(t.done_by)} · ${fmtDate(t.done_at)}</span>` : ''}</td>
<td data-label="하기">${action(t)}</td></tr>`;
    const logRow = (l) => `<tr><td class="day" data-label="때">${fmtDate(l.at)}</td><td data-label="할 일">${esc(l.label)}</td><td data-label="한 일">${l.action === 'done' ? '끝냄' : '되돌림'}</td>
<td data-label="누가">${esc(l.by_name)}</td><td class="reason" data-label="이유">${esc(l.note)}</td></tr>`;
    const takeBack = o.status === 'cancelled' ? o.tasks.filter((t) => t.state === 'done') : [];

    let account = '아직 없습니다';
    if (o.user_id !== null) {
      if (o.user_status === 'left') account = '막았습니다. 로그인할 수 없습니다';
      else account = o.days_left > 0 ? `만들었습니다. 로그인은 ${o.starts_on} 부터 열립니다` : '만들었습니다. 로그인이 열려 있습니다';
      if (hr) account += ` <span class="meta">아이디 ${esc(o.username)}</span>`;
    }
    const accountForm = `<form class="card" method="post" action="/onboarding/${o.id}/account">${csrfField(req)}<h2>계정 만들기</h2>
<label>아이디 <small>(영문 소문자로 시작, 소문자와 숫자로 3~20자. 한 번 쓴 아이디는 다시 쓰지 않습니다)</small> <input name="username" value="${esc(username)}" pattern="${USERNAME_PATTERN}" maxlength="20" autocapitalize="none" autocomplete="off" required></label>
<p class="meta">처음 비밀번호는 다음 화면에서 한 번만 보여 줍니다. 새 직원이 로그인한 뒤 내 정보에서 바꿀 수 있지만, 꼭 바꾸게 하지는 않습니다.</p>
<button class="primary">계정 만들기</button></form>`;
    const joinForm = o.days_left <= 0 && o.user_id !== null
      ? `<form method="post" action="/onboarding/${o.id}/join">${csrfField(req)}<p class="meta">준비가 안 끝났어도 됩니다. 안 끝난 일은 목록에 계속 남습니다. 입사함으로 바꾸면 되돌리지 않습니다.</p><button class="primary">입사함으로 바꾸기</button></form>`
      : '<p class="meta">첫날이 되고 계정이 있으면 입사함으로 바꿀 수 있습니다.</p>';
    const hrPart = !hr || !waiting ? '' : `${o.user_id === null ? accountForm : ''}
<div class="card"><h2>입사</h2>${joinForm}</div>
<form class="card" method="post" action="/onboarding/${o.id}/cancel">${csrfField(req)}<h2>취소</h2>
<p class="meta">첫날에 오지 않으면 여기서 취소합니다. 로그인은 날짜만 보고 열리므로, 취소하기 전까지는 첫날부터 열려 있습니다. 취소하면 계정을 막고, 되돌리지 않습니다.</p>
<label>이유 <small>(인사 담당에게만 보입니다. ${PRIVATE})</small> <input name="note" maxlength="${NOTE_MAX}" required></label><button class="danger">취소하기</button></form>`;

    return layout(req, {
      title: `${o.display_name} 입사 준비`, active: 'onboarding',
      body: `<p class="meta"><a href="/onboarding">입사 준비</a></p>
<h1>${esc(o.display_name)} ${esc(o.title)}</h1>
${error ? `<p class="error" role="alert">${esc(error)}</p>` : ''}
${password === null ? '' : `<div class="card" role="status"><h2>처음 비밀번호</h2>
<p class="what"><code data-first-password>${esc(password)}</code></p>
<p class="notice">지금 한 번만 보입니다. 이 화면을 떠나면 다시 볼 수 없습니다. 잃어버리면 첫날부터 직원 정보에서 비밀번호 번호를 줄 수 있습니다. 아이디는 <b>${esc(o.username)}</b> 입니다. 본인에게 직접 전해 주세요.</p>
<p class="meta">이 비밀번호로는 ${o.starts_on} 부터 로그인할 수 있습니다. 새 직원이 내 정보에서 바꿀 수 있지만, 꼭 바꾸게 하지는 않습니다.</p></div>`}
<section class="card"><dl class="fields"><dt>상태</dt><dd>${tag(STATUS[o.status])}${waiting ? ` ${daysText(o.days_left)}` : ` <span class="meta">${esc(o.closer)} · ${fmtDate(o.closed_at)}</span>`}</dd>
<dt>부서</dt><dd>${esc(o.department_name)}</dd><dt>첫날</dt><dd>${o.starts_on}</dd><dt>계정</dt><dd>${account}</dd>
<dt>넣은 사람</dt><dd>${esc(o.creator)} <span class="meta">${fmtDate(o.created_at)}</span></dd>
${o.cancel_note !== null && hr ? `<dt>취소한 이유</dt><dd>${esc(o.cancel_note)}</dd>` : ''}</dl></section>
${o.status !== 'cancelled' ? '' : `<section class="card" data-take-back><h2>거둬들일 것</h2>
${takeBack.length === 0 ? '<p class="meta">끝낸 일이 없어 거둬들일 것이 없습니다.</p>' : `<p class="meta">취소하기 전에 이미 끝낸 일입니다. 건넨 물건이나 서류가 있으면 거둬들이세요. 거뒀는지는 이 화면이 모릅니다.</p>
<ul>${takeBack.map((t) => `<li>${esc(t.label)} <span class="meta">${esc(t.department_name)} · ${esc(t.done_by)}${t.code === ACCOUNT ? ' · 계정은 이미 막았습니다' : ''}</span></li>`).join('')}</ul>`}</section>`}
<h2>할 일</h2>
<table class="cards"><thead><tr><th>할 일</th><th>맡은 부서</th><th>끝낼 날</th><th>상태</th><th></th></tr></thead><tbody>
${o.tasks.map(row).join('\n')}
</tbody></table>
<p class="notice">끝냈다고 표시해도 실제 의무가 끝난 것은 아닙니다. 근로계약서처럼 법으로 정한 일은 담당자가 따로 확인하세요. 서류는 받았는지만 표시하고, 사본이나 번호는 넣지 않습니다.</p>
${hrPart}
<h2>기록</h2>
${o.log.length === 0 ? '<div class="card"><p class="meta">아직 없습니다.</p></div>' : `<table class="cards"><thead><tr><th>때</th><th>할 일</th><th>한 일</th><th>누가</th><th>이유</th></tr></thead><tbody>
${o.log.map(logRow).join('\n')}
</tbody></table>`}`,
    });
  }

  r.get('/onboarding/:id', async (req, res) => {
    const o = await findOnboarding(pool, req.params.id);
    if (!o) return notFound(req, res);
    res.send(detailPage(req, o));
  });

  // 업무 오류는 그 사람의 상세에 까닭을 붙여 답한다.
  async function refuse(req, res, id, e, more = {}) {
    if (!(e instanceof OnboardingError)) throw e;
    res.status(e.status).send(detailPage(req, await findOnboarding(pool, id), { error: e.message, ...more }));
  }

  for (const [path, action] of [['done', 'done'], ['undo', 'undone']]) {
    r.post(`/onboarding/tasks/:id/${path}`, async (req, res) => {
      let id;
      try {
        id = await changeTask(pool, { taskId: req.params.id, action, note: textOf(req.body?.note), req });
      } catch (e) {
        return refuse(req, res, e.onboardingId, e);
      }
      if (id === null) return notFound(req, res);
      res.redirect(`/onboarding/${id}`);
    });
  }

  // 인사 담당이 한 사람에게 하는 일. 권한과 있는 사람인지를 먼저 본다. 있는 사람에게 한 거부만 기록한다.
  const onPerson = (name, handle) => r.post(`/onboarding/:id/${name}`, async (req, res) => {
    const o = await findOnboarding(pool, req.params.id);
    if (!await onlyHr(req, res, o ? `onboarding.${name}` : null, o?.id)) return;
    if (!o) return notFound(req, res);
    await handle(req, res, o.id);
  });

  onPerson('account', async (req, res, id) => {
    const username = textOf(req.body?.username).trim();
    res.set('Cache-Control', 'no-store');   // 비밀번호가 든 화면이 브라우저나 중간 서버에 남지 않게
    let password;
    try {
      password = await createAccount(pool, { id, username, req });
    } catch (e) {
      return refuse(req, res, id, e, { username });
    }
    res.send(detailPage(req, await findOnboarding(pool, id), { password }));
  });

  onPerson('join', async (req, res, id) => {
    try {
      await joinOnboarding(pool, { id, req });
    } catch (e) {
      return refuse(req, res, id, e);
    }
    res.redirect(`/onboarding/${id}`);
  });

  onPerson('cancel', async (req, res, id) => {
    try {
      await cancelOnboarding(pool, { id, note: textOf(req.body?.note), req });
    } catch (e) {
      return refuse(req, res, id, e);
    }
    res.redirect(`/onboarding/${id}`);
  });

  return r;
}
