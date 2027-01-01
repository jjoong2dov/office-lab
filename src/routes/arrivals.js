// 들어올 물건 화면 (93편): 볼 것 목록과 발주 하나.
// 상태와 지금 할 수 있는 일은 arrivals.js 가, 누가 볼 수 있는지는 policy.js 가 정한다. 여기서는 그것을 그리기만 한다.
// 기록: 바꾼 일은 arrivals.js 가 남긴다. 거부된 것(403, 볼 수 없는 것의 404)은 여기서 denied 로 남긴다. 화면을 연 것은 남기지 않는다.
// 발주의 단가는 원가라서 여기에 그리지 않는다 (arrivals.js 가 읽지도 않는다).
import crypto from 'node:crypto';
import express from 'express';
import {
  ACTIONS, DUE_DAYS, NOTE_MAX, PROMISE_DAYS, READY_DAYS,
  canDo, changeWait, linkOrder, loadArrival, loadArrivals, setDate,
} from '../arrivals.js';
import { addDays } from '../attendance.js';
import { requireLogin } from '../auth.js';
import { record } from '../audit.js';
import { isKey } from '../orders.js';
import { canSetArrival } from '../policy.js';
import { PO_STATUS } from '../purchase.js';
import { TaskError } from '../tasks.js';
import { layout, esc, csrfField, notFound } from '../views.js';
import { whenText } from './parcels.js';
import { dayText } from './tasks.js';

const pick = (from, names) => Object.fromEntries(names.map((k) => [k, typeof from?.[k] === 'string' ? from[k] : '']));
const errorLine = (text) => (text ? `<p class="error" role="alert">${esc(text)}</p>` : '');
const person = (name, title) => `${esc(name)} ${esc(title)}`;
const num = (n) => n.toLocaleString('ko-KR');
const lostBox = (text) => (text ? `<div class="card"><p class="meta">저장되지 않은, 적던 것입니다.</p><p class="post-body">${esc(text)}</p></div>` : '');

const GUESS = '모두 적어 둔 날로 셈한 예상입니다. 앱은 고객에게 연락하지 않고, 약속한 날도 저절로 바꾸지 않습니다.';
const SHARE = '한 발주를 기다리는 주문이 여럿이면 수량이 모자랄 수 있습니다. 누구 몫인지는 앱이 셈하지 않습니다.';
const READY = `들어오는 날의 ${READY_DAYS}일 뒤에 보낼 수 있는 것으로 셉니다.`;

const stateTag = (w) => ({
  late: `<span class="tag red">약속한 날을 넘길 것 같음 · ${w.late_days}일</span>`,
  ok: '<span class="tag">약속한 날까지 보낼 수 있을 것 같음</span>',
  unknown: '<span class="tag amber">들어올 날부터 물어보세요</span>',
})[w.state];

// 들어올 날과 몇 번 바뀌었는지. 적은 것이 없으면 미정과 다르게 적는다.
function dueText({ due_on: dueOn, dates, changes }, today) {
  const text = dates === 0 ? '<span class="meta">아직 안 적음</span>' : dueOn === null ? '미정' : dayText(dueOn, today.slice(0, 4));
  const passed = dueOn !== null && dueOn < today ? '<br><span class="tag amber">지났는데 아직 안 끝남</span>' : '';
  return `${text}${changes ? ` <span class="meta">(${changes}번 바뀜)</span>` : ''}${passed}`;
}

export function arrivalRoutes(pool) {
  const r = express.Router();
  r.use('/arrivals', requireLogin, (req, res, next) => { res.set('Cache-Control', 'private, no-store'); next(); });

  const denied = (req, action, resourceType, resourceId, detail = {}) => record(pool, req, { action, resourceType, resourceId, result: 'denied', detail });

  // ── 이어 둔 주문의 표 ─────────────────────────────
  // failed 는 방금 하지 못한 일 { id, kind, values }. 적던 것을 그 칸에 돌려준다.
  function waitTable(req, waits, today, failed = null) {
    const year = today.slice(0, 4);
    const row = (w) => {
      const back = (kind) => (failed?.id === w.id && failed.kind === kind ? failed.values : null);
      const form = (kind, summary, inner) => (canDo(kind, req.user, w)
        ? `<details${back(kind) ? ' open' : ''}><summary>${summary}</summary><form method="post" action="/arrivals/waits/${w.id}/${kind}">${csrfField(req)}<input type="hidden" name="rev" value="${w.rev}" autocomplete="off">${inner}</form></details>` : '');
      const contact = w.contacted
        ? `<span class="tag">연락함</span><br>${esc(w.contacted_note)}<br><span class="meta">${person(w.contacter_name, w.contacter_title)} · ${whenText(w.contacted_at, year)}</span>`
        : '<span class="tag amber">연락 필요</span>';
      return `<tr id="wait-${w.id}" data-wait="${w.id}" data-state="${w.state}" data-contacted="${w.contacted ? 1 : 0}"><td class="reason" data-label="주문"><a href="/orders/${w.order_id}">${esc(w.order_no)}</a><br>${esc(w.partner_name)}</td>
<td data-label="기다리는 것"><a href="/arrivals/${w.purchase_order_id}">${esc(w.item_name)}</a><br><span class="meta">아직 안 보낸 ${num(w.left_qty)}${esc(w.unit)}</span></td>
<td data-label="약속한 날"><b>${dayText(w.promised_on, year)}</b></td><td data-label="들어올 날">${dueText(w, today)}</td>
<td data-label="보낼 수 있는 날">${w.ready_on === null ? '모름' : dayText(w.ready_on, year)}<br>${stateTag(w)}</td>
<td data-label="연락">${contact}
${form('contact', w.contacted ? '연락한 것 더 적기' : '연락함', `<label>무엇이라고 알렸는지 <small>(${NOTE_MAX}자까지)</small> <input name="note" value="${esc(back('contact')?.note)}" maxlength="${NOTE_MAX}" autocomplete="off" required></label><button class="primary">연락함</button>`)}
${form('promise', '약속한 날 고치기', `<label>고객과 새로 정한 날 <input type="date" name="promised_on" value="${esc(back('promise')?.promised_on)}" min="${today}" max="${addDays(today, PROMISE_DAYS)}" required></label>
<label>까닭 <small>(${NOTE_MAX}자까지)</small> <input name="reason" value="${esc(back('promise')?.reason)}" maxlength="${NOTE_MAX}" autocomplete="off" required></label><button>고치기</button><p class="meta">고치면 다시 ‘연락 필요’ 가 됩니다.</p>`)}
${form('unlink', '끊기', '<p class="meta">이 발주를 기다리지 않게 합니다. 주문은 그대로 있습니다.</p><button class="danger">끊기</button>')}</td></tr>`;
    };
    return `<table class="cards"><thead><tr><th>주문</th><th>기다리는 것</th><th>약속한 날</th><th>들어올 날</th><th>보낼 수 있는 날</th><th>연락</th></tr></thead><tbody>
${waits.map(row).join('\n')}
</tbody></table>`;
  }

  // ── 볼 것 목록 ─────────────────────────────────
  async function listPage(req, failed = null) {
    const { today, waits, purchases } = await loadArrivals(pool, req.user);
    // 그사이에 끊었거나 끝나서 칸이 없어졌으면 적던 것만이라도 돌려준다
    const target = waits.find((w) => w.id === failed?.id);
    const v = failed?.values;
    const lost = failed && !(target && canDo(failed.kind, req.user, target)) ? [v.promised_on, v.reason, v.note].filter(Boolean).join(' · ') : '';
    const poRow = (p) => `<tr data-po="${p.id}"><td class="doc-no" data-label="발주"><a href="/arrivals/${p.id}">${esc(p.po_no)}</a></td><td data-label="품목">${esc(p.item_name)}</td><td data-label="공급처">${esc(p.partner_name)}</td><td class="num" data-label="아직 안 온 것">${num(p.remaining)}${esc(p.unit)}</td><td data-label="들어올 날">${dueText(p, today)}</td></tr>`;
    return layout(req, {
      title: '들어올 물건', active: 'arrivals',
      body: `<h1>들어올 물건</h1>
${errorLine(failed?.error)}
${lostBox(lost)}
<p class="notice">${GUESS} ${READY}</p>
<h2>물건을 기다리는 주문</h2>
${waits.length ? waitTable(req, waits, today, failed) : '<div class="card"><p class="meta">이어 둔 주문이 없습니다. 아래에서 발주를 열어 기다리는 주문을 이어 주세요.</p></div>'}
<p class="meta">약속한 날이 빠른 것부터입니다. ${SHARE}</p>
<h2>끝나지 않은 발주</h2>
${purchases.length ? `<table class="cards"><thead><tr><th>발주</th><th>품목</th><th>공급처</th><th>아직 안 온 것</th><th>들어올 날</th></tr></thead><tbody>
${purchases.map(poRow).join('\n')}
</tbody></table>` : '<div class="card"><p class="meta">끝나지 않은 발주가 없습니다.</p></div>'}
<p class="meta">발주를 열면 들어올 날을 적고(재고 담당), 기다리는 주문을 이을 수 있습니다.</p>`,
    });
  }

  r.get('/arrivals', async (req, res) => { res.send(await listPage(req)); });

  // ── 발주 하나 ─────────────────────────────────
  // failed 는 방금 하지 못한 일 { form: 'date'|'link', values, error, fresh }.
  const EVENTS = { link: '이었습니다', promise: '약속한 날을 고쳤습니다', contact: '고객에게 연락했습니다', unlink: '끊었습니다' };
  function purchasePage(req, { today, purchase: p, dates, waits, ended, events, orders }, failed = null) {
    const year = today.slice(0, 4);
    const open = p.status === 'open';
    const may = canSetArrival(req.user);
    const showDate = open && may;
    const showLink = open && (may || orders.length > 0);
    const typed = (form) => (failed?.form === form ? failed.values : {});
    const [d, l] = [typed('date'), typed('link')];
    const orderNo = orders.find((o) => String(o.id) === l.order_id)?.order_no;
    const lost = failed && !(failed.form === 'date' ? showDate : showLink) ? [d.due_on, d.reason, l.promised_on].filter(Boolean).join(' · ') : '';
    const isNew = dates.length === 0;

    const dateForm = showDate ? `<section class="card"><h2>${isNew ? '들어올 날 적기' : '들어올 날이 바뀌었을 때'}</h2>
<form method="post" action="/arrivals/${p.id}/dates">${csrfField(req)}<input type="hidden" name="last_id" value="${esc(p.last_id)}" autocomplete="off">
<label>들어올 날 <small>(오늘부터 ${DUE_DAYS}일 안. <b>모르면 비워 두면 ‘미정’</b> 입니다)</small> <input type="date" name="due_on" value="${esc(d.due_on)}" min="${today}" max="${addDays(today, DUE_DAYS)}"></label>
<label>까닭 <small>(${NOTE_MAX}자까지${isNew ? '. 처음에는 비워도 됩니다' : ''})</small> <input name="reason" value="${esc(d.reason)}" maxlength="${NOTE_MAX}" autocomplete="off"${isNew ? '' : ' required'}></label>
<p class="meta">적으면 아래 주문의 ‘연락함’ 이 모두 풀리고 다시 ‘연락 필요’ 가 됩니다. 앞에 적은 날은 지워지지 않습니다.</p>
<button class="primary">적기</button></form></section>` : open ? '<p class="meta">들어올 날은 재고 담당이 적습니다.</p>' : '';

    const option = (o) => `<option value="${o.id}"${String(o.id) === l.order_id ? ' selected' : ''}>${esc(o.order_no)} · ${esc(o.partner_name)} · 아직 안 보낸 ${num(o.left_qty)}${esc(p.unit)}</option>`;
    const linkForm = showLink ? `<section class="card"><h2>기다리는 주문 잇기</h2>
<form method="post" action="/arrivals/${p.id}/waits">${csrfField(req)}<input type="hidden" name="submit_key" value="${!failed?.fresh && isKey(l.submit_key) ? l.submit_key : crypto.randomUUID()}" autocomplete="off">
<label>주문 <small>(${esc(p.item_name)}이(가) 든, 끝나지 않은 주문${may ? '' : ' 가운데 내가 만든 것'})</small> <select name="order_id" required><option value="">골라 주세요</option>${orders.map(option).join('')}</select></label>
${l.order_id && !orderNo ? '<p class="meta">골랐던 주문은 지금 이을 수 있는 것이 아닙니다.</p>' : ''}${orders.length ? '' : '<p class="meta">지금 이을 수 있는 주문이 없습니다.</p>'}
<label>고객에게 약속한 날 <small>(오늘부터 ${PROMISE_DAYS}일 안)</small> <input type="date" name="promised_on" value="${esc(l.promised_on)}" min="${today}" max="${addDays(today, PROMISE_DAYS)}" required></label>
<button class="primary">잇기</button></form></section>` : open ? '<p class="meta">주문은 재고 담당이나 그 주문을 만든 사람이 잇습니다. 지금 이을 수 있는 내 주문이 없습니다.</p>' : '';

    const dateLine = (x) => `<li data-date="${x.due_on ?? ''}"><b>${x.due_on === null ? '미정' : dayText(x.due_on, year)}</b> <span class="meta">${person(x.actor, x.actor_title)} · ${whenText(x.created_at, year)}에 적음</span>${x.reason ? `<p class="meta">${esc(x.reason)}</p>` : ''}</li>`;
    const eventLine = (e) => `<li data-event="${e.kind}"><b>${esc(e.order_no)}</b> ${EVENTS[e.kind]} <span class="meta">${person(e.actor, e.actor_title)} · ${whenText(e.created_at, year)}</span>${e.day || e.note ? `<p class="meta">${[e.day && `약속한 날 ${dayText(e.day, year)}`, e.note && esc(e.note)].filter(Boolean).join(' · ')}</p>` : ''}</li>`;

    return layout(req, {
      title: `${p.po_no} 들어올 날`, active: 'arrivals',
      body: `<p class="meta"><a href="/arrivals">들어올 물건</a></p>
<h1>${esc(p.item_name)} <span class="tag${open ? ' amber' : ' gray'}">${PO_STATUS[p.status]}</span></h1>
${errorLine(failed?.error)}
${lostBox(lost)}
<section class="card"><dl class="fields"><dt>발주</dt><dd><a href="/purchases/${p.id}">${esc(p.po_no)}</a> <span class="meta">${dayText(p.ordered_on, year)}에 주문</span></dd><dt>공급처</dt><dd>${esc(p.partner_name)}</dd><dt>수량</dt><dd>${num(p.qty)}${esc(p.unit)} <span class="meta">아직 안 온 것 ${num(p.remaining)}${esc(p.unit)}</span></dd>
<dt>들어올 날</dt><dd>${open ? dueText(p, today) : '<span class="meta">끝난 발주라 더 적지 않습니다</span>'}</dd></dl></section>
<h2>적은 들어올 날</h2>
${dates.length ? `<ul class="card own logs">${dates.map(dateLine).join('\n')}</ul>` : '<div class="card"><p class="meta">아직 적은 날이 없습니다.</p></div>'}
${dateForm}
<h2>기다리는 주문</h2>
${waits.length ? waitTable(req, waits, today) : '<div class="card"><p class="meta">이어 둔 주문이 없습니다.</p></div>'}
${ended.length ? `<p class="meta">${open ? '주문이' : '발주나 주문이'} 끝나서 목록에서 빠진 것: ${ended.map((w) => `<a href="/orders/${w.order_id}">${esc(w.order_no)}</a>`).join(', ')}</p>` : ''}
<p class="notice">${SHARE} ${GUESS} ${READY}</p>
${linkForm}
${events.length ? `<h2>주문을 잇고 연락한 이력</h2>
<ul class="card own logs">${events.map(eventLine).join('\n')}</ul>` : ''}`,
    });
  }

  r.get('/arrivals/:id', async (req, res) => {
    const found = await loadArrival(pool, req.user, req.params.id);
    if (!found) return notFound(req, res);
    res.send(purchasePage(req, found));
  });

  // 발주 하나에 하는 일. work 는 보여 줄 발주의 번호를 돌려준다. 못 했으면 그 화면을 적던 것과 함께 다시 그린다.
  async function onPurchase(req, res, { form, action, values, work }) {
    let to;
    try {
      to = await work();
    } catch (e) {
      if (!(e instanceof TaskError)) throw e;
      if (e.status === 403) await denied(req, action, 'purchase_order', req.params.id);
      const found = e.status === 404 ? null : await loadArrival(pool, req.user, req.params.id);
      if (!found) return notFound(req, res);
      return res.status(e.status).send(purchasePage(req, found, { form, values, error: e.message, fresh: e.fresh }));
    }
    res.redirect(`/arrivals/${to}`);
  }

  r.post('/arrivals/:id/dates', (req, res) => {
    const values = pick(req.body, ['due_on', 'reason', 'last_id']);
    return onPurchase(req, res, {
      form: 'date', action: 'arrival.date', values,
      work: async () => { await setDate(pool, { purchaseId: req.params.id, values, req }); return Number(req.params.id); },
    });
  });

  r.post('/arrivals/:id/waits', (req, res) => {
    const values = pick(req.body, ['order_id', 'promised_on', 'submit_key']);
    return onPurchase(req, res, { form: 'link', action: 'arrival.link', values, work: () => linkOrder(pool, { purchaseId: req.params.id, values, req }) });
  });

  for (const kind of Object.keys(ACTIONS)) {
    r.post(`/arrivals/waits/:id/${kind}`, async (req, res) => {
      const { id } = req.params;
      const values = pick(req.body, ['rev', 'promised_on', 'reason', 'note']);
      try {
        await changeWait(pool, { id, kind, values, req });
      } catch (e) {
        if (!(e instanceof TaskError)) throw e;
        if (e.hidden || e.status === 403) await denied(req, 'arrival.event', 'po_wait', id, { kind });
        if (e.status === 404) return notFound(req, res);
        return res.status(e.status).send(await listPage(req, { id: Number(id), kind, values, error: e.message }));
      }
      res.redirect('/arrivals');
    });
  }

  return r;
}
