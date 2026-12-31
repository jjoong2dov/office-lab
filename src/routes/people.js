// 직원 정보 화면: 목록·찾기·내려받기, 한 사람의 상세, 본인이 고치기와 요청, 인사 담당의 처리.
// 어느 칸을 보여 줄지는 여기서 정하지 않는다. people-fields.js 의 표대로 읽어 온 칸만 그린다.
import express from 'express';
import { requireLogin } from '../auth.js';
import { record } from '../audit.js';
import { toCsv } from '../csv-write.js';
import { contentDisposition } from '../file-store.js';
import { headerFields, isVisible, labelOf, visibleFields } from '../people-fields.js';
import {
  CONTACTS, NAME_MAX, PeopleError, REASON_MAX, REQUEST_FIELDS, SEARCH_MIN, countPendingOf, createRequest, decideRequest, findPerson,
  findRequest, listChanges, listOwnRequests, listPending, listPeople, updateContacts, withdrawRequest,
} from '../people.js';
import { listScheduledOf } from '../personnel.js';
import { canDecidePeopleRequest, canManagePeople, canManagePersonnel, canSeeScheduledOrders } from '../policy.js';
import { layout, esc, csrfField, fmtDate, notFound } from '../views.js';
import { passwordCodeSection } from './passwords.js';

const textOf = (v) => (typeof v === 'string' ? v : '');
const STATUS = { pending: ['확인 기다리는 중', ' amber'], accepted: ['받아들임', ''], rejected: ['받아들이지 않음', ' red'], withdrawn: ['거둠', ' gray'] };
const tag = ([label, color]) => `<span class="tag${color}">${label}</span>`;
const orNone = (v) => (v === '' ? '<span class="meta">없음</span>' : esc(v));
const days = (b) => (b === null ? '셀 수 없음' : `${b.remaining}일`);
const LIMITS = `<p class="meta">비상 연락처·주민등록번호·계좌번호는 받지 않습니다. 어느 칸에도 적지 마세요. 퇴사한 사람의 정보를 언제 지울지는 항목마다 달라 이 예제에서 다루지 않습니다.</p>`;
const HR_ALONE = '자기 요청은 자기가 처리하지 못합니다. 인사 담당이 한 명뿐이면 그 사람의 요청은 처리할 사람이 없습니다.';

export function peopleRoutes(pool) {
  const r = express.Router();
  // 사람마다 다른 화면이고 개인 정보가 들어 있다. 로그아웃한 뒤 브라우저나 중간 서버에 남지 않게 한다.
  r.use(['/people', '/people.csv'], requireLogin, (req, res, next) => { res.set('Cache-Control', 'private, no-store'); next(); });

  // ── 목록·찾기·내려받기 ─────────────────────────────
  // 찾을 말. 한 글자면 찾지 않고 알려 준다. NUL 은 DB 가 받지 못하므로 뺀다.
  function readQuery(req) {
    const q = textOf(req.query.q).replaceAll('\0', '').trim().slice(0, 100);
    return { q, short: q !== '' && [...q].length < SEARCH_MIN };
  }

  r.get('/people', async (req, res) => {
    const { q, short } = readQuery(req);
    const people = short ? [] : await listPeople(pool, req.user, { q });
    const headers = headerFields(people);
    const cell = (p, f) => {
      if (!isVisible(p, f)) return '<td></td>';
      const value = f.name === 'display_name' ? `<a href="/people/${p.id}">${esc(p.display_name)}</a>` : orNone(p[f.name]);
      return `<td data-field="${f.name}" data-label="${f.label}">${value}</td>`;
    };
    const none = short ? `${SEARCH_MIN}글자부터 찾을 수 있습니다.` : '찾은 사람이 없습니다.';
    res.send(layout(req, {
      title: '직원', active: 'people',
      body: `<div class="bar"><h1>직원</h1><div class="row"><a class="btn ghost" href="/people/me">내 정보</a>${canManagePeople(req.user) ? '<a class="btn ghost" href="/people/requests">처리할 요청</a><a class="btn ghost" href="/people/import">명단 올리기</a>' : ''}
${people.length === 0 ? '' : `<a class="btn ghost" href="/people.csv${q === '' ? '' : `?q=${esc(encodeURIComponent(q))}`}">CSV 내려받기</a>`}</div></div>
<form class="row search" method="get" action="/people"><input type="search" name="q" value="${esc(q)}" maxlength="100" aria-label="찾을 말" placeholder="${SEARCH_MIN}글자부터"><button class="primary">찾기</button>${q === '' ? '' : '<a href="/people">모두 보기</a>'}</form>
<p class="meta">내가 볼 수 있는 칸만 나오고, 찾기도 그 칸에서만 합니다.</p>
${people.length === 0 ? `<div class="card"><p class="meta">${none}</p></div>` : `<div class="wide"><table class="cards people"><thead><tr>${headers.map((f) => `<th>${f.label}</th>`).join('')}</tr></thead><tbody>
${people.map((p) => `<tr data-person="${p.id}">${headers.map((f) => cell(p, f)).join('')}</tr>`).join('\n')}
</tbody></table></div>`}
${LIMITS}`,
    }));
  });

  r.get('/people.csv', async (req, res) => {
    const { q, short } = readQuery(req);
    const people = short ? [] : await listPeople(pool, req.user, { q });
    const headers = headerFields(people);
    // 남의 개인 칸이 든 파일을 받을 때만 남긴다. 몇 명의 것인지만 넣는다.
    const others = people.filter((p) => p.can_personal && Number(p.id) !== req.user.id).length;
    if (others > 0) await record(pool, req, { action: 'people.view_personal', resourceType: 'user', detail: { csv: true, people: others } });
    res.set({
      'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': contentDisposition('직원.csv'), 'X-Content-Type-Options': 'nosniff',
    });
    res.send(toCsv([headers.map((f) => f.label), ...people.map((p) => headers.map((f) => (isVisible(p, f) ? p[f.name] : '')))]));
  });

  // ── 처리할 요청 (인사 담당) ────────────────────────────
  function refuseHr(req, res) {
    res.status(403).send(layout(req, {
      title: '할 수 없음', active: 'people',
      body: '<div class="empty"><h1>할 수 없습니다</h1><p>이름과 입사일 요청은 인사 담당만 보고 처리합니다.</p><p><a href="/people">직원으로</a></p></div>',
    }));
  }

  async function sendRequests(req, res, { status = 200, error = '', openId = null, note = '' } = {}) {
    const { today, requests } = await listPending(pool);
    const card = (q) => {
      const label = labelOf(q.field);
      const moved = q.current_value !== q.old_value;
      const mine = !canDecidePeopleRequest(req.user, q);
      const leave = q.leave
        ? `<tr><th scope="row">남은 연차 <small>(${today} 기준)</small></th><td data-leave="before">${days(q.leave.before)}</td><td data-leave="after"><b>${days(q.leave.after)}</b></td></tr>
<tr><th scope="row">그 연차의 한 해</th><td>${q.leave.before ? `${q.leave.before.periodStart} ~ ${q.leave.before.periodEnd}` : '-'}</td><td>${q.leave.after ? `${q.leave.after.periodStart} ~ ${q.leave.after.periodEnd}` : '-'}</td></tr>`
        : '<tr><th scope="row">남은 연차</th><td colspan="2">달라지지 않습니다</td></tr>';
      const kept = String(q.id) === String(openId) ? note : '';
      return `<section class="card" id="request-${q.id}" data-request="${q.id}"><h2><a href="/people/${q.user_id}">${esc(q.display_name)}</a> ${esc(q.title)} · ${label}</h2>
<p class="meta">${esc(q.department_name)} · ${fmtDate(q.created_at)} 요청${q.user_status === 'left' ? ' <span class="tag gray">퇴사</span>' : ''}</p>
<table><thead><tr><th></th><th>지금</th><th>요청한 값</th></tr></thead><tbody>
<tr><th scope="row">${label}</th><td>${orNone(q.current_value)}</td><td><b>${esc(q.new_value)}</b></td></tr>
${leave}</tbody></table>
<p>이유: ${esc(q.reason)}</p>
${moved ? `<p class="notice">요청할 때의 값은 ${orNone(q.old_value)} 이었습니다. 그 뒤에 지금 값이 달라져 받아들일 수 없습니다.</p>` : ''}
${mine ? `<p class="notice">내 요청입니다. ${HR_ALONE}</p>` : `${moved ? '' : `<form method="post" action="/people/requests/${q.id}/accept">${csrfField(req)}<button class="primary">받아들이기</button></form>`}
<details class="reject"${kept ? ' open' : ''}><summary>받아들이지 않기</summary><form method="post" action="/people/requests/${q.id}/reject">${csrfField(req)}
<label>이유 <small>(요청한 사람이 봅니다)</small> <input name="note" value="${esc(kept)}" maxlength="${REASON_MAX}" required></label><button class="danger">받아들이지 않기</button></form></details>`}</section>`;
    };
    res.status(status).send(layout(req, {
      title: '처리할 요청', active: 'people',
      body: `<p class="meta"><a href="/people">직원</a></p>
<h1>처리할 요청</h1>
${error ? `<p class="error" role="alert">${esc(error)}</p>` : ''}
<p class="meta">받아들이면 바로 바뀝니다. 입사일이 바뀌면 연차의 한 해와 발생 일수가 달라집니다. 이름이 바뀌어도 이미 끝난 문서와 글에 적힌 옛 이름은 고치지 않습니다. ${HR_ALONE}</p>
${requests.length === 0 ? '<div class="card"><p class="meta">처리할 요청이 없습니다.</p></div>' : requests.map(card).join('\n')}`,
    }));
  }

  r.get('/people/requests', async (req, res) => {
    if (!canManagePeople(req.user)) return refuseHr(req, res);
    await sendRequests(req, res);
  });

  for (const action of ['accept', 'reject']) {
    r.post(`/people/requests/:id/${action}`, async (req, res) => {
      const request = await findRequest(pool, req.params.id);
      const denied = () => record(pool, req, { action: `people.${action}`, resourceType: 'people_request', resourceId: request.id, result: 'denied' });
      if (!canManagePeople(req.user)) {
        if (request) await denied();
        return refuseHr(req, res);
      }
      if (!request) return notFound(req, res);
      if (!canDecidePeopleRequest(req.user, request)) {
        await denied();
        return sendRequests(req, res, { status: 403, error: HR_ALONE });
      }
      const note = textOf(req.body?.note);
      try {
        await decideRequest(pool, { id: request.id, action, note, req });
      } catch (e) {
        if (!(e instanceof PeopleError)) throw e;
        return sendRequests(req, res, { status: e.status, error: e.message, openId: request.id, note });
      }
      res.redirect('/people/requests');
    });
  }

  // ── 상세 ───────────────────────────────────
  // contacts, request 는 틀려서 되돌려 줄 때 쓰던 내용이다.
  async function sendPerson(req, res, person, { status = 200, error = '', contacts = null, request = null } = {}) {
    const self = Number(person.id) === req.user.id;
    const hr = canManagePeople(req.user);
    if (person.can_personal && !self) await record(pool, req, { action: 'people.view_personal', resourceType: 'user', resourceId: person.id });
    const [changes, own, pending, orders] = await Promise.all([
      person.can_personal ? listChanges(pool, person.id) : [], self ? listOwnRequests(pool, person.id) : [], hr && !self ? countPendingOf(pool, person.id) : 0,
      canSeeScheduledOrders(req.user, person.id) ? listScheduledOf(pool, person.id) : []]);
    // 볼 수 없는 사람에게는 아무것도 나오지 않는다. 적은 이유와 후임은 본인에게도 보이지 않는다 (인사 발령 화면에만 있다).
    const scheduled = orders.length === 0 ? '' : `<section class="card" data-scheduled><h2>예정된 발령</h2>
<ul>${orders.map((o) => `<li>${o.effective_on} 부터 <b>${esc(o.to_department)} ${esc(o.to_title)}</b>${o.becomes_head ? ' (부서장)' : ''}</li>`).join('')}</ul>
<p class="meta">본인과 인사 담당에게만 보입니다. 그날이 되기 전에 취소될 수 있습니다.${canManagePersonnel(req.user) ? ' <a href="/personnel">인사 발령</a>' : ''}</p></section>`;

    const editForm = () => `<form class="card" id="edit" method="post" action="/people/me">${csrfField(req)}<h2>고치기</h2>
<p class="meta">저장하면 바로 바뀝니다. 옛 값은 남지 않고, 언제 어느 칸이 바뀌었는지만 남습니다.</p>
${CONTACTS.map((c) => `<label>${labelOf(c.name)} <small>(${c.hint})</small> <input name="${c.name}" value="${esc(contacts?.[c.name] ?? person[c.name])}" maxlength="${c.max}" autocomplete="off"></label>`).join('\n')}
<button class="primary">저장</button></form>`;
    const requestForm = () => `<form class="card" id="request" method="post" action="/people/me/requests">${csrfField(req)}<h2>이름·입사일 바꿔 달라고 하기</h2>
<p class="meta">인사 담당이 확인하고 받아들이면 바뀝니다. 입사일은 연차 계산에 쓰입니다. 부서와 직급은 여기서 바꾸지 않습니다.${hr ? ` ${HR_ALONE}` : ''}</p>
<label>칸 <select name="field" required><option value="">골라 주세요</option>${REQUEST_FIELDS.map((f) => `<option value="${f}"${request?.field === f ? ' selected' : ''}>${labelOf(f)}</option>`).join('')}</select></label>
<label>바꿀 값 <small>(입사일은 2025-03-03 모양으로)</small> <input name="value" value="${esc(request?.value ?? '')}" maxlength="${NAME_MAX}" autocomplete="off" required></label>
<label>이유 <small>(인사 담당이 봅니다. 주민등록번호 같은 것은 적지 마세요)</small> <input name="reason" value="${esc(request?.reason ?? '')}" maxlength="${REASON_MAX}" required></label>
<button class="primary">요청하기</button></form>`;
    const ownRow = (q) => `<tr data-request="${q.id}"><td data-label="칸">${labelOf(q.field)}</td><td data-label="바꿀 값">${orNone(q.old_value)} → <b>${esc(q.new_value)}</b><br><span class="meta">${esc(q.reason)}</span></td>
<td data-label="상태">${tag(STATUS[q.status])}<br><span class="meta">${fmtDate(q.decided_at ?? q.created_at)}${q.decided_by && q.status !== 'withdrawn' ? ` · ${esc(q.decided_by)}` : ''}${q.note ? ` · ${esc(q.note)}` : ''}</span></td>
<td data-label="하기">${q.status === 'pending' ? `<form class="inline" method="post" action="/people/requests/${q.id}/withdraw">${csrfField(req)}<button class="btn ghost">거두기</button></form>` : ''}</td></tr>`;

    const state = person.employed ? '' : ` ${person.status === 'left' ? '<span class="tag gray">퇴사</span>' : '<span class="tag amber">첫날 전</span>'}`;
    res.status(status).send(layout(req, {
      title: `${person.display_name} 직원 정보`, active: 'people',
      body: `<p class="meta"><a href="/people">직원</a></p>
<div class="bar"><h1>${esc(person.display_name)} ${esc(person.title)}${state}</h1><div class="row">${self ? '<a class="btn" href="#edit">고치기</a><a class="btn ghost" href="/me/password">내 비밀번호 바꾸기</a><a class="btn ghost" href="/me/sessions">내 로그인</a>' : ''}${hr ? `<a class="btn ghost" href="/people/requests">처리할 요청${pending > 0 ? ` ${pending}건` : ''}</a>` : ''}</div></div>
${error ? `<p class="error" role="alert">${esc(error)}</p>` : ''}
<section class="card"><dl class="fields">${visibleFields(person).map((f) => `<dt>${f.label}</dt><dd data-field="${f.name}">${orNone(person[f.name])}</dd>`).join('\n')}</dl></section>
${person.can_personal && !self ? '<p class="meta">이 화면을 연 것은 기록에 남습니다. 연락처는 본인만 고칩니다.</p>' : ''}
${scheduled}
${hr ? passwordCodeSection(req, person) : ''}
${self ? `${editForm()}
${requestForm()}
<h2>내 요청</h2>
${own.length === 0 ? '<div class="card"><p class="meta">아직 없습니다.</p></div>' : `<table class="cards"><thead><tr><th>칸</th><th>바꿀 값</th><th>상태</th><th></th></tr></thead><tbody>
${own.map(ownRow).join('\n')}
</tbody></table>`}` : ''}
${person.can_personal ? `<section class="card" data-changes><h2>바뀐 때</h2>
${changes.length === 0 ? '<p class="meta">아직 없습니다.</p>' : `<ul>${changes.map((c) => `<li>${labelOf(c.field)} <span class="meta">${fmtDate(c.at)} · ${esc(c.changed_by)}</span></li>`).join('')}</ul>`}</section>
${LIMITS}` : ''}`,
    }));
  }

  const me = (req) => findPerson(pool, req.user, req.user.id);
  const toMe = (req, res) => res.redirect(`/people/${req.user.id}`);

  r.get('/people/me', toMe);

  r.post('/people/me', async (req, res) => {
    const values = Object.fromEntries(CONTACTS.filter((c) => req.body?.[c.name] !== undefined).map((c) => [c.name, textOf(req.body[c.name])]));
    try {
      await updateContacts(pool, { values, req });
    } catch (e) {
      if (!(e instanceof PeopleError)) throw e;
      return sendPerson(req, res, await me(req), { status: e.status, error: e.message, contacts: values });
    }
    toMe(req, res);
  });

  r.post('/people/me/requests', async (req, res) => {
    const request = Object.fromEntries(['field', 'value', 'reason'].map((k) => [k, textOf(req.body?.[k])]));
    try {
      await createRequest(pool, { ...request, req });
    } catch (e) {
      if (!(e instanceof PeopleError)) throw e;
      return sendPerson(req, res, await me(req), { status: e.status, error: e.message, request });
    }
    toMe(req, res);
  });

  r.post('/people/requests/:id/withdraw', async (req, res) => {
    let id;
    try {
      id = await withdrawRequest(pool, { id: req.params.id, req });
    } catch (e) {
      if (!(e instanceof PeopleError)) throw e;
      return sendPerson(req, res, await me(req), { status: e.status, error: e.message });
    }
    if (id === null) return notFound(req, res);
    toMe(req, res);
  });

  r.get('/people/:id', async (req, res) => {
    const person = await findPerson(pool, req.user, req.params.id);
    if (!person) return notFound(req, res);
    await sendPerson(req, res, person);
  });

  return r;
}
