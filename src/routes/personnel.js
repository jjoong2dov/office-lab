// 인사 발령 화면. 보는 것도 넣는 것도 인사 담당(canManagePersonnel)만 한다. 아니면 403 이고, 바꾸려던 시도는 denied 로 남긴다.
// 응답 순서: 403 → 404 → 409·400. 날짜가 된 발령의 반영은 여기가 아니라 요청마다 app.js 가 먼저 부른다.
import express from 'express';
import { requireLogin } from '../auth.js';
import { record } from '../audit.js';
import {
  PersonnelError, REASON_MAX, TITLE_MAX, cancelOrder, countWaiting, createOrder, dateRange, findOrderId, findPerson, listDepartments, listOrders,
  listPeople, listScheduledOf, retryOrder, standingBefore,
} from '../personnel.js';
import { isDay } from '../approval-delegation.js';
import { visibleHandovers } from '../handover.js';
import { canManagePersonnel } from '../policy.js';
import { layout, esc, csrfField, fmtDate, notFound } from '../views.js';

const FIELDS = ['user', 'department', 'title', 'effective_on', 'successor', 'becomes_head', 'reason'];
const textOf = (v) => (typeof v === 'string' ? v : '');
const STATUS = { scheduled: ['예정', ' amber'], applied: ['반영됨', ''], cancelled: ['취소', ' gray'], failed: ['실패', ' red'] };
const tag = ([label, color]) => `<span class="tag${color}">${label}</span>`;
const LIMITS = `<p class="meta">오늘이나 지난 날짜로는 넣지 못합니다. 소속을 잘못 적었던 것을 고치는 길은 이 예제에 없습니다. 반영된 발령은 취소하지 못하고, 되돌리려면 새 발령을 넣습니다.</p>`;

export function personnelRoutes(pool) {
  const r = express.Router();
  // 아직 알리지 않은 인사가 들어 있다. 로그아웃한 뒤 브라우저나 중간 서버에 남지 않게 한다.
  r.use('/personnel', requireLogin, (req, res, next) => { res.set('Cache-Control', 'private, no-store'); next(); });

  // 인사 담당이면 true. 아니면 403 으로 답하고, action 이 있으면 거부로 기록한다.
  async function onlyHr(req, res, action = null, id = null) {
    if (canManagePersonnel(req.user)) return true;
    if (action) await record(pool, req, { action, resourceType: 'personnel_order', resourceId: id, result: 'denied' });
    res.status(403).send(layout(req, {
      title: '할 수 없음',
      body: '<div class="empty"><h1>할 수 없습니다</h1><p>인사 발령은 인사 담당만 보고 넣습니다.</p><p><a href="/">홈으로</a></p></div>',
    }));
    return false;
  }

  // ── 목록 ───────────────────────────────────
  async function listPage(req, error = '') {
    const { scheduled, rest } = await listOrders(pool);
    const handovers = await visibleHandovers(pool, req.user, [...scheduled, ...rest].map((o) => o.user_id));
    const failed = rest.filter((o) => o.status === 'failed').length;
    const button = (o, path, label, kind) => `<form class="inline" method="post" action="/personnel/${o.id}/${path}">${csrfField(req)}<button class="btn ${kind}" aria-label="${esc(o.display_name)} ${o.effective_on} 발령 ${label}">${label}</button></form>`;
    const successor = (o) => {
      if (o.successor_mode === 'person') return esc(o.successor_name);
      return o.successor_mode === 'vacant' ? '비워 두기' : '<span class="meta">-</span>';
    };
    const state = (o) => {
      if (o.status === 'applied') return `<br><span class="meta">${fmtDate(o.applied_at)}</span>`;
      if (o.status === 'cancelled') return `<br><span class="meta">${esc(o.cancelled_by)} · ${fmtDate(o.cancelled_at)}</span>`;
      return o.status === 'failed' ? `<br><span class="reason">${esc(o.fail_reason)}</span>` : '';
    };
    const row = (o) => `<tr id="order-${o.id}" data-order="${o.id}" data-status="${o.status}"><td class="day" data-label="날짜">${o.effective_on}${o.status === 'scheduled' ? `<br><b>${o.days_left > 0 ? `D-${o.days_left}` : '오늘'}</b>` : ''}</td>
<td data-label="누구"><a href="/people/${o.user_id}">${esc(o.display_name)}</a>${o.user_status === 'left' ? ' <span class="tag gray">퇴사</span>' : ''}</td>
<td data-label="발령">${esc(o.from.department)} ${esc(o.from.title)} → <b>${esc(o.to_department)} ${esc(o.to_title)}</b>${o.becomes_head ? ' <span class="tag">부서장으로</span>' : ''}<br><span class="meta">${esc(o.reason)} · ${esc(o.created_by)}</span></td>
<td data-label="후임">${successor(o)}</td><td data-label="상태">${tag(STATUS[o.status])}${state(o)}</td>
<td data-label="하기"><div class="row">${o.status === 'failed' ? button(o, 'retry', '다시 시도', '') : ''}${['scheduled', 'failed'].includes(o.status) ? button(o, 'cancel', '취소', 'ghost') : ''}${handovers.has(Number(o.user_id)) ? `<a class="btn ghost" href="/handover?user=${o.user_id}" aria-label="${esc(o.display_name)} 남은 일 넘기기">남은 일 넘기기</a>` : ''}</div></td></tr>`;
    const table = (orders) => `<table class="cards"><thead><tr><th>날짜</th><th>누구</th><th>발령</th><th>후임</th><th>상태</th><th></th></tr></thead><tbody>
${orders.map(row).join('\n')}
</tbody></table>`;
    return layout(req, {
      title: '인사 발령', active: 'personnel',
      body: `<div class="bar"><h1>인사 발령</h1><a class="btn" href="/personnel/new">발령 넣기</a></div>
${error ? `<p class="error" role="alert">${esc(error)}</p>` : ''}
${failed > 0 ? `<p class="notice">반영하지 못한 발령이 ${failed}건 있습니다. 까닭을 보고 취소하거나 다시 시도하세요.</p>` : ''}
<h2>예정</h2>
${scheduled.length === 0 ? '<div class="card"><p class="meta">예정된 발령이 없습니다.</p></div>' : table(scheduled)}
<p class="meta">그날이 되면 누가 화면을 여는 순간 반영됩니다. 늦게 반영돼도 소속 이력의 날짜는 발령 날짜입니다.</p>
<h2>지난 발령</h2>
${rest.length === 0 ? '<div class="card"><p class="meta">아직 없습니다.</p></div>' : table(rest)}
${LIMITS}`,
    });
  }

  r.get('/personnel', async (req, res) => {
    if (!await onlyHr(req, res)) return;
    res.send(await listPage(req));
  });

  // ── 넣기 ───────────────────────────────────
  // 먼저 사람을 고르고(주소에 user 가 붙는다), 그 사람의 지금을 본 다음 나머지를 적는다. 스크립트를 쓰지 않는다.
  async function pickPage(req, error = '') {
    const people = await listPeople(pool);
    return layout(req, {
      title: '발령 넣기', active: 'personnel',
      body: `<p class="meta"><a href="/personnel">인사 발령</a></p>
<h1>발령 넣기</h1>
${error ? `<p class="error" role="alert">${esc(error)}</p>` : ''}
<form class="card" method="get" action="/personnel/new">
<label>누구 <small>(퇴사한 사람과 첫날 전인 사람은 나오지 않습니다)</small> <select name="user" required><option value="">골라 주세요</option>${people.map((p) => `<option value="${p.id}">${esc(p.display_name)} ${esc(p.title)} (${esc(p.department_name)})</option>`).join('')}</select></label>
<button class="primary">다음</button></form>
${LIMITS}`,
    });
  }

  async function formPage(req, person, values, error = '') {
    const [departments, people, waiting, orders, range] = await Promise.all([
      listDepartments(pool), listPeople(pool), countWaiting(pool, person.id), listScheduledOf(pool, person.id), dateRange(pool)]);
    // 앞서 예정된 발령이 있고 날짜를 적었으면, 후임을 고를 부서는 그날 바로 전의 소속이다.
    const at = standingBefore(person, orders, isDay(values.effective_on) ? values.effective_on : range.first);
    const candidates = people.filter((p) => String(p.department_id) === String(at.department_id) && String(p.id) !== String(person.id));
    const option = (value, label, chosen) => `<option value="${esc(value)}"${String(value) === chosen ? ' selected' : ''}>${esc(label)}</option>`;
    const successor = at.is_head || values.successor !== ''
      ? `<label>${esc(at.department_name)}의 후임 <small>(${at.is_head ? '지금 부서장이라 다른 부서로 옮기면 반드시 고르고, 직급만 바뀌면 고르지 않습니다' : '그날 부서장이 아니면 고르지 않습니다'})</small>
<select name="successor">${option('', '고르지 않음', values.successor)}${option('vacant', '비워 두기 (부서장 없음)', values.successor)}${candidates.map((p) => option(p.id, `${p.display_name} ${p.title}`, values.successor)).join('')}</select></label>
<p class="meta">비워 두면 그 부서장의 승인이 필요한 새 결재를 올릴 수 없습니다.</p>`
      : '<input type="hidden" name="successor" value="">';
    return layout(req, {
      title: '발령 넣기', active: 'personnel',
      body: `<p class="meta"><a href="/personnel">인사 발령</a> · <a href="/personnel/new">다른 사람 고르기</a></p>
<h1>${esc(person.display_name)} 발령 넣기</h1>
${error ? `<p class="error" role="alert">${esc(error)}</p>` : ''}
<section class="card"><dl class="fields"><dt>지금 소속</dt><dd>${esc(person.department_name)} ${esc(person.title)}</dd>
<dt>지금 부서장인가</dt><dd>${person.is_head ? `<span class="tag amber">${esc(person.department_name)}의 부서장</span>` : '아닙니다'}</dd>
<dt>이 사람 앞에 기다리는 결재</dt><dd><b data-waiting="${waiting.now}">${waiting.now}건</b>${waiting.later > 0 ? ` <span class="meta">아직 차례가 안 온 것 ${waiting.later}건</span>` : ''}</dd></dl>
<p class="meta">이미 올린 결재는 옮긴 뒤에도 이 사람에게 그대로 남습니다. 반영된 뒤에 새로 올리는 문서는 후임에게 갑니다.</p></section>
${orders.length === 0 ? '' : `<p class="notice">이미 예정된 발령이 있습니다: ${orders.map((o) => `${o.effective_on} ${esc(o.to_department)} ${esc(o.to_title)}`).join(', ')}. 그 뒤의 날짜로 넣으면 그 발령 다음의 소속에서 이어집니다.</p>`}
<form class="card" method="post" action="/personnel">${csrfField(req)}<input type="hidden" name="user" value="${person.id}">
<label>부서 <small>(그대로면 지금 부서를 둡니다)</small> <select name="department" required>${departments.map((d) => option(d.id, `${d.name} (부서장 ${d.head_name ?? '없음'})`, values.department)).join('')}</select></label>
<label>직급 <input name="title" value="${esc(values.title)}" maxlength="${TITLE_MAX}" autocomplete="off" required></label>
<label>날짜 <small>(내일부터 ${range.last} 까지)</small> <input type="date" name="effective_on" value="${esc(values.effective_on)}" min="${range.first}" max="${range.last}" required></label>
${successor}
<label class="check"><input type="checkbox" name="becomes_head" value="1"${values.becomes_head === '1' ? ' checked' : ''}> 그 부서의 부서장이 됩니다 (지금 부서장이 있으면 바뀝니다)</label>
<label>이유 <small>(인사 담당에게만 보입니다. 건강이나 징계 같은 개인 사정은 적지 마세요)</small> <input name="reason" value="${esc(values.reason)}" maxlength="${REASON_MAX}" autocomplete="off" required></label>
<button class="primary">넣기</button></form>
<p class="meta">넣으면 본인의 직원 정보 화면에 예정된 발령으로 보입니다. 넣은 뒤에는 고칠 수 없고, 취소하고 다시 넣습니다.</p>
${LIMITS}`,
    });
  }

  r.get('/personnel/new', async (req, res) => {
    if (!await onlyHr(req, res)) return;
    const user = textOf(req.query.user);
    if (user === '') return res.send(await pickPage(req));
    const person = await findPerson(pool, user);
    if (!person) return res.status(400).send(await pickPage(req, '재직 중인 사람을 골라 주세요. 퇴사한 사람과 첫날 전인 사람은 발령할 수 없습니다.'));
    const blank = Object.fromEntries(FIELDS.map((k) => [k, '']));
    res.send(await formPage(req, person, { ...blank, department: String(person.department_id), title: person.title }));
  });

  r.post('/personnel', async (req, res) => {
    if (!await onlyHr(req, res, 'personnel.create')) return;
    const values = Object.fromEntries(FIELDS.map((k) => [k, textOf(req.body?.[k])]));
    try {
      await createOrder(pool, { values, req });
    } catch (e) {
      if (!(e instanceof PersonnelError)) throw e;
      const person = await findPerson(pool, values.user);
      return res.status(e.status).send(person ? await formPage(req, person, values, e.message) : await pickPage(req, e.message));
    }
    res.redirect('/personnel');
  });

  // ── 취소, 다시 시도 ─────────────────────────────
  for (const [action, run] of [['cancel', cancelOrder], ['retry', retryOrder]]) {
    r.post(`/personnel/:id/${action}`, async (req, res) => {
      const id = await findOrderId(pool, req.params.id);
      if (!await onlyHr(req, res, id === null ? null : `personnel.${action}`, id)) return;
      if (id === null) return notFound(req, res);
      try {
        await run(pool, { id, req });
      } catch (e) {
        if (!(e instanceof PersonnelError)) throw e;
        return res.status(e.status).send(await listPage(req, e.message));
      }
      res.redirect('/personnel');
    });
  }

  return r;
}
