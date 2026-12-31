// 방문 손님 화면 (85편): 목록, 적기, 방문 하나, 지울 때가 된 기록. 볼 수 없는 것은 없는 주소와 같은 404 다.
// 누가 보고 무엇을 할 수 있는지는 visits.js 와 policy.js 가 정한다. 여기서는 그것을 그리기만 한다. 며칠인지도 거기서 온다.
// 손님이 직접 쓰는 화면은 없다. 앞 손님의 이름이 보일 수 있어서다.
// 기록: 바꾼 일은 visits.js 가 남긴다. 거부된 저장(403, 볼 수 없는 404)은 여기서 denied 로 남긴다. 화면을 연 것은 남기지 않는다.
import crypto from 'node:crypto';
import express from 'express';
import { addDays } from '../attendance.js';
import { requireLogin } from '../auth.js';
import { record } from '../audit.js';
import { isKey } from '../orders.js';
import { peopleChoices } from '../phone-memos.js';
import { canManageVisits } from '../policy.js';
import { todayInSeoul } from '../stock.js';
import { TaskError } from '../tasks.js';
import { layout, esc, csrfField, notFound } from '../views.js';
import {
  ACTIONS, COMPANY_MAX, KEEP_DAYS, PLAN_DAYS, VISITOR_MAX,
  canDo, changeVisit, createVisit, isMissing, isNoShow, isWalkin, listVisits, loadExpired, loadVisit, purgeExpired,
} from '../visits.js';
import { whenText } from './parcels.js';
import { dayText, leftTag } from './tasks.js';

const NEW_FIELDS = ['visitor', 'company', 'host_id', 'planned_on', 'planned_time', 'walkin', 'submit_key'];
const ACTION_FIELDS = ['rev', 'left_at', 'unknown'];
const pick = (from, names) => Object.fromEntries(names.map((k) => [k, typeof from?.[k] === 'string' ? from[k] : '']));

const KEEP_NOTE = `기준이 되는 날(나간 날, 모르면 확인한 날, 취소한 날, 오지 않았으면 오기로 한 날)부터 ${KEEP_DAYS}일이 지나면 지울 때가 된 기록입니다. 저절로 지우지 않고, 경영지원팀이 보고 지웁니다.
<b>${KEEP_DAYS}일은 이 예제의 숫자이고, 법으로 정한 기간이 아닙니다.</b> 왜 모으는지, 얼마나 두는지 회사가 정해 손님에게 알려야 합니다.
지워도 이미 만든 백업에는 그 백업을 지울 때까지, 꺼내 둔 파일(자료 꺼내기)에는 그 파일을 지울 때까지 남습니다.`;

const BOXES = { today: '오늘', missing: '나간 확인 필요', later: '다른 날 예정', all: '모두' };
const EMPTY = { today: '오늘 올 손님도, 오늘 온 손님도 없습니다.', missing: '나간 확인이 빠진 기록이 없습니다.', later: '다른 날로 적힌 예정이 없습니다.', all: '방문 기록이 없습니다.' };

const localTime = (at) => new Date(at).toLocaleString('sv-SE', { timeZone: 'Asia/Seoul', dateStyle: 'short', timeStyle: 'short' }).replace(' ', 'T');   // 'YYYY-MM-DDTHH:MM'
const yearOf = (v) => v.today.slice(0, 4);
const planText = (v) => [v.planned_on === v.today ? '오늘' : dayText(v.planned_on, yearOf(v)), v.planned_time].filter(Boolean).join(' ');
const hostText = (v) => `${esc(v.host_name)} ${esc(v.host_title)}`;
const hostLeftTag = (v) => (v.host_left ? ' <span class="tag red">만날 사람 퇴사</span>' : '');
const guestText = (v) => `${esc(v.visitor)}${v.company ? ` <small>${esc(v.company)}</small>` : ''}`;
const errorLine = (text) => (text ? `<p class="error" role="alert">${esc(text)}</p>` : '');

function statusTag(v) {
  if (isMissing(v)) return '<span class="tag red">나간 확인 필요</span>';
  if (isNoShow(v)) return '<span class="tag amber">안 온 것으로 보임</span>';
  return { planned: '<span class="tag">오기로 함</span>', in: '<span class="tag">왔음</span>', out: '<span class="tag gray">나간 것을 확인함</span>', cancel: '<span class="tag gray">취소</span>' }[v.status];
}
const leftText = (v) => (v.status !== 'out' ? '' : v.left_unknown ? '모름' : whenText(v.left_at, yearOf(v)));

// 지금을 한 문장으로. 손님이 어디 있는지는 앱이 모르므로 적지 않는다.
function nowText(v) {
  const when = (at) => whenText(at, yearOf(v));
  if (isNoShow(v)) return `안 온 것으로 보임: ${planText(v)}에 오기로 했는데 왔다고 적은 것이 없습니다`;
  if (isMissing(v)) return `나간 확인 필요: ${when(v.arrived_at)}에 왔고, 나간 것을 적지 않았습니다`;
  return {
    planned: () => `${planText(v)}에 오기로 했습니다`,
    in: () => `오늘 ${localTime(v.arrived_at).slice(11)}에 왔고, 나간 것은 아직 적지 않았습니다`,
    out: () => (v.left_unknown ? `나간 것을 확인했습니다. 나간 때는 모름 (${when(v.closed_at)} 확인)` : `${when(v.left_at)}에 나갔습니다`),
    cancel: () => `안 오기로 했습니다 (${when(v.closed_at)} 취소)`,
  }[v.status]();
}

export function visitRoutes(pool) {
  const r = express.Router();
  // 손님의 이름이 들어 있다. 로그아웃한 뒤 브라우저나 중간 서버에 남지 않게 한다.
  r.use('/visits', requireLogin, (req, res, next) => { res.set('Cache-Control', 'private, no-store'); next(); });

  const denied = (req, action, resourceId = null, detail = {}) => record(pool, req, { action, resourceType: 'visit', resourceId, result: 'denied', detail });
  const refuse = (req, res, text) => res.status(403).send(layout(req, {
    title: '할 수 없습니다', active: 'visits', body: `<div class="empty"><h1>할 수 없습니다</h1><p>${text}</p><p><a href="/visits">방문 손님으로</a></p></div>`,
  }));

  // ── 목록 ───────────────────────────────────
  const rowStart = (v) => `<tr data-visit="${v.id}" data-status="${v.status}" data-missing="${isMissing(v) ? 1 : 0}">`;
  r.get('/visits', async (req, res) => {
    const manages = canManageVisits(req.user);
    const box = typeof req.query.box === 'string' && Object.hasOwn(BOXES, req.query.box) ? req.query.box : 'today';
    if (box === 'all' && !manages) return refuse(req, res, '방문 기록 모두는 경영지원팀만 볼 수 있습니다.');
    const visits = await listVisits(pool, req.user, box);
    const tabs = Object.entries(BOXES).filter(([key]) => key !== 'all' || manages)
      .map(([key, label]) => `<a class="btn${key === box ? '' : ' ghost'}" href="/visits?box=${key}"${key === box ? ' aria-current="page"' : ''}>${label}</a>`).join('');
    const row = (v) => `${rowStart(v)}<td class="reason" data-label="손님"><a href="/visits/${v.id}">${guestText(v)}</a></td><td data-label="만날 사람">${hostText(v)}${hostLeftTag(v)}</td>
<td data-label="오기로 한 때">${isWalkin(v) ? '예정 없이 옴' : planText(v)}</td><td data-label="온 때">${v.arrived_at ? whenText(v.arrived_at, yearOf(v)) : ''}</td>
<td data-label="나간 때">${leftText(v)}</td><td data-label="지금">${statusTag(v)}</td></tr>`;
    res.send(layout(req, {
      title: '방문 손님', active: 'visits',
      body: `<div class="bar"><h1>방문 손님</h1><span class="row">${manages ? '<a class="btn ghost" href="/visits/expired">지울 때가 된 기록</a>' : ''}<a class="btn" href="/visits/new">손님 적기</a></span></div>
<div class="row tabs">${tabs}</div>
${visits.length ? `<table class="cards"><thead><tr><th>손님</th><th>만날 사람</th><th>오기로 한 때</th><th>온 때</th><th>나간 때</th><th>지금</th></tr></thead><tbody>
${visits.map(row).join('\n')}
</tbody></table>` : `<div class="card"><p class="meta">${EMPTY[box]}</p></div>`}
<p class="meta">${manages ? '' : '내가 만날 손님과 내가 적은 손님만 보입니다. '}‘나간 확인 필요’ 는 온 날이 지났는데 나간 것을 적지 않은 기록입니다. 손님이 어디 있는지는 앱이 모릅니다. 만날 사람에게 물어보고 적어 주세요.</p>
<p class="meta">${KEEP_NOTE}</p>`,
    }));
  });

  // ── 적기 ───────────────────────────────────
  async function newPage(req, values, { error = '', fresh = false } = {}) {
    const people = await peopleChoices(pool);
    const today = await todayInSeoul(pool);
    const key = !fresh && isKey(values.submit_key) ? values.submit_key : crypto.randomUUID();
    const options = people.map((u) => `<option value="${u.id}"${String(u.id) === values.host_id ? ' selected' : ''}>${esc(`${u.department_name} · ${u.display_name} ${u.title}`)}</option>`).join('');
    return layout(req, {
      title: '손님 적기', active: 'visits',
      body: `<p class="meta"><a href="/visits">방문 손님</a></p><h1>손님 적기</h1>
${errorLine(error)}
<form class="card" method="post" action="/visits">${csrfField(req)}<input type="hidden" name="submit_key" value="${key}" autocomplete="off">
<p class="notice">신분증 번호, 전화번호, 방문 목적은 적지 마세요. 이름과 소속만 적습니다.</p>
<label>손님 이름 <input name="visitor" value="${esc(values.visitor)}" maxlength="${VISITOR_MAX}" autocomplete="off" required></label>
<label>소속 <small>(없으면 비워 둡니다)</small> <input name="company" value="${esc(values.company)}" maxlength="${COMPANY_MAX}" autocomplete="off"></label>
<label>만날 사람 <select name="host_id" required><option value="">골라 주세요</option>${options}</select></label>
<label>오기로 한 날 <small>(오늘부터 ${PLAN_DAYS}일 안)</small> <input type="date" name="planned_on" value="${esc(values.planned_on)}" min="${today}" max="${addDays(today, PLAN_DAYS)}" required></label>
<label>오기로 한 때 <small>(모르면 비워 둡니다)</small> <input type="time" name="planned_time" value="${esc(values.planned_time)}"></label>
${canManageVisits(req.user) ? `<label class="check"><input type="checkbox" name="walkin" value="1"${values.walkin === '1' ? ' checked' : ''}> 지금 옴 <small>(예정 없이 온 손님. 위의 날과 때는 쓰지 않고 지금으로 적습니다)</small></label>` : ''}
<p class="meta">적은 뒤에는 고칠 수 없습니다. 잘못 적었으면 취소하고 다시 적습니다. 만날 사람, 적은 사람, 경영지원팀만 봅니다.</p>
<p class="meta">${KEEP_NOTE}</p>
<button class="primary">적기</button></form>`,
    });
  }

  // new 와 expired 는 /visits/:id 보다 먼저 와야 번호로 읽지 않는다
  r.get('/visits/new', async (req, res) => {
    res.send(await newPage(req, { ...pick({}, NEW_FIELDS), host_id: String(req.user.id), planned_on: await todayInSeoul(pool) }));
  });

  r.post('/visits', async (req, res) => {
    const values = pick(req.body, NEW_FIELDS);
    let id;
    try {
      id = await createVisit(pool, { values, req });
    } catch (e) {
      if (!(e instanceof TaskError)) throw e;
      if (e.status === 403) await denied(req, 'visit.create');
      return res.status(e.status).send(await newPage(req, values, { error: e.message, fresh: e.fresh }));
    }
    res.redirect(`/visits/${id}`);
  });

  // ── 지울 때가 된 기록 ──────────────────────────────
  const ONLY_SUPPORT = '지울 때가 된 기록은 경영지원팀만 보고 지울 수 있습니다.';
  const WHY = { out: (v) => (v.left_on ? '나간 날' : '나간 것을 확인한 날 (나간 때는 모름)'), cancel: () => '취소한 날', planned: () => '오기로 한 날 (안 온 것으로 보임)' };
  async function expiredPage(req, error = '') {
    const { visits, ids, purges } = await loadExpired(pool);
    const from = (v) => ({ out: v.left_on ?? v.closed_on, cancel: v.closed_on, planned: v.planned_on }[v.status]);
    const row = (v) => `${rowStart(v)}<td class="reason" data-label="손님"><a href="/visits/${v.id}">${guestText(v)}</a></td><td data-label="만날 사람">${hostText(v)}${hostLeftTag(v)}</td>
<td data-label="기준이 되는 날">${dayText(from(v), yearOf(v))}</td><td class="reason" data-label="무슨 날">${WHY[v.status](v)}</td></tr>`;
    return layout(req, {
      title: '지울 때가 된 기록', active: 'visits',
      body: `<p class="meta"><a href="/visits">방문 손님</a></p><h1>지울 때가 된 기록</h1>
${errorLine(error)}
<p class="what" data-expired="${visits.length}">${visits.length ? `지울 때가 된 기록이 ${visits.length}건 있습니다` : '지울 때가 된 기록이 없습니다'}</p>
${visits.length ? `<table class="cards"><thead><tr><th>손님</th><th>만날 사람</th><th>기준이 되는 날</th><th>무슨 날</th></tr></thead><tbody>
${visits.map(row).join('\n')}
</tbody></table>
<form class="card" method="post" action="/visits/expired">${csrfField(req)}<input type="hidden" name="ids" value="${ids}" autocomplete="off">
<p class="notice">위의 ${visits.length}건이 정말 없어집니다. 되돌릴 수 없습니다. 남는 것은 몇 건을 언제 누가 지웠는지뿐입니다.</p>
<button class="danger">지우기</button></form>` : ''}
<p class="meta">${KEEP_NOTE}</p>
<p class="meta">나간 확인이 빠진 기록은 오래돼도 여기에 나오지 않습니다. <a href="/visits?box=missing">나간 확인 필요</a>에서 먼저 확인해 주세요.</p>
${purges.length ? `<h2>지운 기록 <small class="meta">(최근 것부터)</small></h2>
<ul class="card own logs">${purges.map((p) => `<li data-purge="${p.id}"><b>${esc(p.actor)} ${esc(p.actor_title)}</b> ${p.count}건 지움 <span class="meta">${whenText(p.created_at, '')}</span></li>`).join('\n')}</ul>` : ''}`,
    });
  }

  r.get('/visits/expired', async (req, res) => {
    if (!canManageVisits(req.user)) return refuse(req, res, ONLY_SUPPORT);
    res.send(await expiredPage(req));
  });

  r.post('/visits/expired', async (req, res) => {
    try {
      await purgeExpired(pool, { ids: pick(req.body, ['ids']).ids, req });
    } catch (e) {
      if (!(e instanceof TaskError)) throw e;
      if (e.status === 403) {
        await denied(req, 'visit.purge');
        return refuse(req, res, ONLY_SUPPORT);
      }
      return res.status(e.status).send(await expiredPage(req, e.message));
    }
    res.redirect('/visits/expired');
  });

  // ── 방문 하나 ─────────────────────────────────
  // failed 는 방금 하지 못한 일 { values, error }. 적던 나간 때를 돌려준다.
  function page(req, v, failed = null) {
    const when = (at) => whenText(at, yearOf(v));
    const form = (kind, inner) => `<form method="post" action="/visits/${v.id}/${kind}">${csrfField(req)}<input type="hidden" name="rev" value="${v.rev}" autocomplete="off">${inner}</form>`;
    const missing = isMissing(v);

    const arrive = !canDo('in', req.user, v) ? '' : `<section class="card">${form('in', '<button class="primary">왔음</button>')}<p class="meta">누른 때가 온 때로 남습니다.</p></section>`;
    const leave = !canDo('out', req.user, v) ? '' : `<section class="card"><h2>${missing ? '나간 확인하기' : '나감'}</h2>
${missing ? '<p>만날 사람에게 물어보고 적어 주세요. 모르는 때를 지어내지 않습니다.</p>' : form('out', '<button class="primary">지금 나감</button>')}
${form('out', `<label>나간 때를 알면 <input type="datetime-local" name="left_at" value="${esc(failed?.values.left_at)}" min="${localTime(v.arrived_at)}" max="${localTime(v.now)}" required></label><button${missing ? ' class="primary"' : ''}>이때 나감</button>`)}
${form('out', '<input type="hidden" name="unknown" value="1"><button>나간 때 모름</button>')}
<p class="meta">‘나간 때 모름’ 은 나간 것은 확인했지만 때를 모를 때 누릅니다. 누가 언제 확인했는지 남고, 되돌릴 수 없습니다.</p></section>`;
    const cancel = !canDo('cancel', req.user, v) ? '' : `<details class="card"><summary>취소하기</summary><p class="meta">안 오기로 했거나 잘못 적었을 때 누릅니다. 되돌릴 수 없습니다.</p>${form('cancel', '<button class="danger">취소</button>')}</details>`;

    // 누가 언제 했는지. 방문의 칸에 남은 것을 그대로 적는다.
    const logs = [
      ['write', v.writer_name, v.writer_title, isWalkin(v) ? '지금 옴으로 적음' : '예정을 적음', v.created_at],
      v.arrived_at && !isWalkin(v) && ['in', v.arrived_name, v.arrived_title, '왔음', v.arrived_at],
      v.status === 'out' && ['out', v.closed_name, v.closed_title, v.left_unknown ? '나간 것을 확인함 · 나간 때 모름' : '나간 것을 확인함', v.closed_at],
      v.status === 'cancel' && ['cancel', v.closed_name, v.closed_title, '취소', v.closed_at],
    ].filter(Boolean);

    return layout(req, {
      title: '방문 손님', active: 'visits',
      body: `<p class="what" data-now="${v.status}" data-missing="${missing ? 1 : 0}">${nowText(v)}</p>
<p class="meta"><a href="/visits">방문 손님</a></p>
<h1>${esc(v.visitor)}</h1>
${errorLine(failed?.error)}
${arrive}${leave}
<section class="card"><dl class="fields"><dt>소속</dt><dd>${v.company ? esc(v.company) : '<span class="meta">없음</span>'}</dd>
<dt>만날 사람</dt><dd>${hostText(v)}${leftTag(v.host_left)}</dd>
<dt>오기로 한 때</dt><dd>${isWalkin(v) ? '예정 없이 옴' : planText(v)}</dd>
<dt>온 때</dt><dd>${v.arrived_at ? when(v.arrived_at) : '<span class="meta">적은 것이 없음</span>'}</dd>
<dt>나간 때</dt><dd>${leftText(v) || '<span class="meta">적은 것이 없음</span>'}</dd></dl></section>
${cancel}
<h2>이력</h2>
<ul class="card own logs">${logs.map(([kind, name, title, text, at]) => `<li data-event="${kind}"><b>${esc(name)} ${esc(title)}</b> ${text} <span class="meta">${when(at)}</span></li>`).join('\n')}</ul>
<p class="meta">만날 사람, 적은 사람, 경영지원팀만 봅니다. 손님이 어디 있는지는 앱이 모릅니다.</p>`,
    });
  }

  r.get('/visits/:id', async (req, res) => {
    const visit = await loadVisit(pool, req.user, req.params.id);
    if (!visit) return notFound(req, res);
    res.send(page(req, visit));
  });

  for (const kind of Object.keys(ACTIONS)) {
    r.post(`/visits/:id/${kind}`, async (req, res) => {
      const { id } = req.params;
      const values = pick(req.body, ACTION_FIELDS);
      try {
        await changeVisit(pool, { id, kind, values, req });
      } catch (e) {
        if (!(e instanceof TaskError)) throw e;
        if (e.status === 403 || e.hidden) await denied(req, 'visit.event', id, { kind });
        const visit = e.status === 404 ? null : await loadVisit(pool, req.user, id);
        if (!visit) return notFound(req, res);
        return res.status(e.status).send(page(req, visit, { values, error: e.message }));
      }
      res.redirect(`/visits/${Number(id)}`);
    });
  }

  return r;
}
