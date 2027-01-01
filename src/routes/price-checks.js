// 값 비교 화면 (92편): 목록, 만들기, 비교 하나.
// 총액, 순서, 지금 할 수 있는 일은 price-checks.js 가, 누가 볼 수 있는지는 policy.js 가 정한다. 여기서는 그것을 그리기만 한다.
// 기록: 바꾼 일은 price-checks.js 가 남긴다. 거부된 것(403, 볼 수 없는 것의 404)은 여기서 denied 로 남긴다. 화면을 연 것은 남기지 않는다.
import crypto from 'node:crypto';
import express from 'express';
import { requireLogin } from '../auth.js';
import { record } from '../audit.js';
import { isKey } from '../orders.js';
import { canSeeAllPriceChecks, isPriceCheckOwner } from '../policy.js';
import {
  ACTIONS, NEED_DAYS, PRICE_MAX, QTY_MAX, QUOTES_MAX, REASON_MAX, SPEC_MAX, TITLE_MAX, VAT_MAX, VAT_MODES, VENDOR_MAX,
  canDo, changePriceCheck, createPriceCheck, listPriceChecks, loadPriceCheck, newDays, quoteRows, won,
} from '../price-checks.js';
import { TaskError } from '../tasks.js';
import { layout, esc, csrfField, notFound } from '../views.js';
import { whenText } from './parcels.js';
import { dayText, leftTag } from './tasks.js';

const pick = (from, names) => Object.fromEntries(names.map((k) => [k, typeof from?.[k] === 'string' ? from[k] : '']));
const NEW_FIELDS = ['title', 'spec', 'qty', 'need_on'];
const QUOTE_FIELDS = ['vendor', 'unit_price', 'shipping', 'vat_mode', 'vat', 'arrives_on', 'seen_on'];
const errorLine = (text) => (text ? `<p class="error" role="alert">${esc(text)}</p>` : '');
const person = (name, title) => `${esc(name)} ${esc(title)}`;
const count = (n) => `${n.toLocaleString('ko-KR')}개`;

const SAME = '같은 물건, 같은 규격, 같은 수량만 비교합니다.';
const SCOPE = '원화만 다룹니다. 할인 쿠폰과 묶음 상품은 다루지 않습니다.';
const READERS = '만든 사람과 경영지원팀만 봅니다.';
const OUTSIDE = '앱은 주문하지 않습니다. 고른 뒤의 발주는 따로 합니다.';

const STATUS = { open: ['비교하는 중', 'tag amber'], picked: ['고름', 'tag'], cancelled: ['그만둠', 'tag gray'] };
const statusTag = (c) => `<span class="${STATUS[c.status][1]}">${STATUS[c.status][0]}</span>`;
const EVENTS = { create: '비교를 만들었습니다', quote: '받은 값을 넣었습니다', edit: '받은 값을 고쳤습니다', remove: '받은 값을 뺐습니다', pick: '골랐습니다', cancel: '그만두었습니다' };
const NOTE_LABEL = { edit: '고치기 전: ', remove: '뺀 것: ' };

export function priceCheckRoutes(pool) {
  const r = express.Router();
  r.use('/price-checks', requireLogin, (req, res, next) => { res.set('Cache-Control', 'private, no-store'); next(); });

  const denied = (req, action, resourceId = null, detail = {}) => record(pool, req, { action, resourceType: 'price_check', resourceId, result: 'denied', detail });

  // ── 목록 ───────────────────────────────────
  r.get('/price-checks', async (req, res) => {
    const all = canSeeAllPriceChecks(req.user);
    const { today, checks } = await listPriceChecks(pool, req.user);
    const year = today.slice(0, 4);
    const row = (c) => `<tr data-check="${c.id}" data-status="${c.status}"><td class="reason" data-label="무엇"><a href="/price-checks/${c.id}">${esc(c.title)}</a><br><span class="meta">${esc(c.spec)}</span></td>
<td class="num" data-label="몇 개">${count(c.qty)}</td><td data-label="필요한 날">${dayText(c.need_on, year)}</td>${all ? `<td data-label="만든 사람">${person(c.owner_name, c.owner_title)}${leftTag(c.owner_left)}</td>` : ''}
<td class="num" data-label="받은 값">${count(c.quotes)}</td><td data-label="지금">${statusTag(c)}${c.picked_vendor ? ` ${esc(c.picked_vendor)}` : ''}</td></tr>`;
    res.send(layout(req, {
      title: '값 비교', active: 'price-checks',
      body: `<div class="bar"><h1>값 비교</h1><a class="btn" href="/price-checks/new">비교 만들기</a></div>
${checks.length ? `<table class="cards"><thead><tr><th>무엇</th><th>몇 개</th><th>필요한 날</th>${all ? '<th>만든 사람</th>' : ''}<th>받은 값</th><th>지금</th></tr></thead><tbody>
${checks.map(row).join('\n')}
</tbody></table>` : `<div class="card"><p class="meta">${all ? '만든 비교가 없습니다.' : '내가 만든 비교가 없습니다.'}</p></div>`}
<p class="meta">여러 곳에서 받은 값을 배송비와 부가세까지 더한 총액과 도착하는 날로 견줍니다. ${READERS}</p>`,
    }));
  });

  // ── 만들기 ──────────────────────────────────
  async function newPage(req, values, { error = '', fresh = false } = {}) {
    const { first, last } = await newDays(pool);
    return layout(req, {
      title: '비교 만들기', active: 'price-checks',
      body: `<p class="meta"><a href="/price-checks">값 비교</a></p><h1>비교 만들기</h1>
<p class="notice"><b>${SAME}</b> ${SCOPE}</p>
${errorLine(error)}
<form class="card" method="post" action="/price-checks">${csrfField(req)}<input type="hidden" name="submit_key" value="${!fresh && isKey(values.submit_key) ? values.submit_key : crypto.randomUUID()}" autocomplete="off">
<label>무엇 <small>(${TITLE_MAX}자까지)</small> <input name="title" value="${esc(values.title)}" maxlength="${TITLE_MAX}" autocomplete="off" required></label>
<label>규격 <small>(${SPEC_MAX}자까지. 크기, 무게, 한 상자에 몇 개인지)</small> <input name="spec" value="${esc(values.spec)}" maxlength="${SPEC_MAX}" autocomplete="off" required></label>
<label>몇 개 <small>(1~${QTY_MAX.toLocaleString('ko-KR')}. 단가를 매기는 단위로 셉니다)</small> <input type="number" name="qty" value="${esc(values.qty)}" min="1" max="${QTY_MAX}" step="1" required></label>
<label>필요한 날 <small>(오늘부터 ${NEED_DAYS}일 뒤까지)</small> <input type="date" name="need_on" value="${esc(values.need_on)}" min="${first}" max="${last}" required></label>
<p class="meta">만든 뒤에는 이 네 칸을 고칠 수 없습니다. 다르면 그만두고 새로 만듭니다. ${READERS}</p>
<button class="primary">만들기</button></form>`,
    });
  }

  // new 는 /price-checks/:id 보다 먼저 와야 번호로 읽지 않는다
  r.get('/price-checks/new', async (req, res) => { res.send(await newPage(req, pick({}, NEW_FIELDS))); });

  r.post('/price-checks', async (req, res) => {
    const values = pick(req.body, [...NEW_FIELDS, 'submit_key']);
    let id;
    try {
      id = await createPriceCheck(pool, { values, req });
    } catch (e) {
      if (!(e instanceof TaskError)) throw e;
      if (e.status === 403) await denied(req, 'price_check.create');
      return res.status(e.status).send(await newPage(req, values, { error: e.message, fresh: e.fresh }));
    }
    res.redirect(`/price-checks/${id}`);
  });

  // ── 비교 하나 ─────────────────────────────────
  // failed 는 방금 하지 못한 일 { kind, quoteId, values, error }. 적던 것을 돌려준다.
  function page(req, { today, yearAgo, check: c, quotes, events }, failed = null) {
    const year = today.slice(0, 4);
    const day = (d) => dayText(d, year);
    const mine = isPriceCheckOwner(req.user, c);
    const may = (kind, quote = null) => canDo(kind, req.user, { check: c, quotes, quote });
    const back = (kind, quoteId = null) => (failed?.kind === kind && failed.quoteId === quoteId ? failed.values : null);
    const form = (path, inner) => `<form method="post" action="/price-checks/${c.id}/${path}">${csrfField(req)}<input type="hidden" name="rev" value="${c.rev}" autocomplete="off">${inner}</form>`;

    const quoteInputs = (v) => `<label>파는 곳 <small>(${VENDOR_MAX}자까지)</small> <input name="vendor" value="${esc(v.vendor)}" maxlength="${VENDOR_MAX}" autocomplete="off" required></label>
<label>단가 <small>(원, 하나 값)</small> <input type="number" name="unit_price" value="${esc(v.unit_price)}" min="1" max="${PRICE_MAX}" step="1" required></label>
<label>배송비 <small>(원, 모두 합쳐서. 무료면 0, <b>모르면 비워 둡니다</b>)</small> <input type="number" name="shipping" value="${esc(v.shipping)}" min="0" max="${PRICE_MAX}" step="1"></label>
<label>부가세 <select name="vat_mode" required><option value="">고르세요</option>${Object.entries(VAT_MODES).map(([k, label]) => `<option value="${k}"${v.vat_mode === k ? ' selected' : ''}>${label}</option>`).join('')}</select></label>
<label>따로 붙는 세액 <small>(원. ‘따로 붙음’ 일 때만, 견적에 적힌 그대로)</small> <input type="number" name="vat" value="${esc(v.vat)}" min="0" max="${VAT_MAX}" step="1"></label>
<label>도착하는 날 <small>(모르면 비워 둡니다)</small> <input type="date" name="arrives_on" value="${esc(v.arrives_on)}" min="${yearAgo}"></label>
<label>언제 받은 값 <small>(1년 전부터 오늘까지)</small> <input type="date" name="seen_on" value="${esc(v.seen_on)}" min="${yearAgo}" max="${today}" required></label>`;

    const actions = (q) => {
      const pickTyped = back('pick', q.id);
      const editTyped = back('edit', q.id);
      return `${may('pick', q) ? `<details${pickTyped ? ' open' : ''}><summary>고름</summary>${form('pick', `<input type="hidden" name="quote_id" value="${q.id}"><label>까닭 <small>(${REASON_MAX}자까지)</small> <input name="reason" value="${esc(pickTyped?.reason)}" maxlength="${REASON_MAX}" autocomplete="off" required></label><button class="primary">이곳으로 고름</button><p class="meta">고르면 끝납니다. 값을 더 넣거나 바꿀 수 없습니다.</p>`)}</details>` : ''}
${may('edit', q) ? `<details${editTyped ? ' open' : ''}><summary>고치기</summary>${form(`quotes/${q.id}/edit`, `${quoteInputs(editTyped ?? q)}<button class="primary">고치기</button>`)}</details>` : ''}
${may('remove', q) ? form(`quotes/${q.id}/remove`, '<button>빼기</button>') : ''}`;
    };

    const arrival = (q) => (q.on_time === null ? '모름<br><span class="tag amber">도착일을 물어보세요</span>'
      : `${day(q.arrives_on)}<br>${q.on_time ? '<span class="meta">필요한 날까지 온다고 함</span>' : `<span class="tag red">필요한 날보다 ${q.lateDays}일 늦음</span>`}`);
    const canAct = mine && c.status === 'open';
    const row = (q) => `<tr data-quote="${q.id}" data-rank="${q.rank}" data-total="${q.total ?? ''}" data-on-time="${q.on_time === null ? '' : q.on_time ? 1 : 0}"${q.id === c.picked_id ? ' class="now"' : ''}>
<td class="reason" data-label="파는 곳"><b>${esc(q.vendor)}</b>${q.id === c.picked_id ? ' <span class="tag">고른 곳</span>' : ''}<br><span class="meta">${day(q.seen_on)}에 받음</span></td>
<td class="num" data-label="단가">${won(q.unit_price)}${q.lowUnit ? '<br><span class="tag gray">단가가 제일 쌈</span>' : ''}</td>
<td class="num" data-label="배송비">${q.shipping === null ? '모름' : q.shipping === 0 ? '무료' : won(q.shipping)}</td>
<td class="num" data-label="부가세">${q.vat_mode === 'extra' ? `따로 ${won(q.vat)}` : '들어 있음'}</td>
<td class="num" data-label="총액">${q.total === null ? '<b>모름</b><br><span class="tag amber">배송비를 물어보세요</span>' : `<b>${won(q.total)}</b>`}${q.lowTotal ? '<br><span class="tag">총액이 제일 작음</span>' : ''}</td>
<td data-label="도착하는 날">${arrival(q)}</td>${canAct ? `<td data-label="하는 일">${actions(q)}</td>` : ''}</tr>`;

    const addTyped = back('quotes');
    const addPart = may('quotes')
      ? `<section class="card"><h2>받은 값 넣기</h2>${form('quotes', `${quoteInputs(addTyped ?? { seen_on: today })}<button class="primary">넣기</button>`)}</section>`
      : canAct ? `<p class="meta">${esc(ACTIONS.quotes.whyNot({ check: c, quotes }))}</p>` : '';
    const cancelPart = may('cancel') ? `<details class="card"><summary>그만두기</summary><p class="meta">그만두면 다시 열 수 없습니다. 넣은 값은 그대로 남습니다.</p>${form('cancel', '<button class="danger">그만두기</button>')}</details>` : '';
    const pickedQuote = quotes.find((q) => q.id === c.picked_id);

    // 그사이에 상태가 바뀌어 칸이 없어졌으면 적던 것만이라도 돌려준다
    const failedQuote = quotes.find((q) => q.id === failed?.quoteId) ?? null;
    const hasForm = failed && (failed.quoteId === null ? failed.kind !== 'pick' : failedQuote !== null) && may(failed.kind, failedQuote);
    const v = failed?.values;
    const lost = failed && !hasForm ? [v.vendor, v.unit_price && `단가 ${v.unit_price}`, v.shipping && `배송비 ${v.shipping}`, VAT_MODES[v.vat_mode] && `부가세 ${VAT_MODES[v.vat_mode]}`, v.vat && `세액 ${v.vat}`,
      v.arrives_on && `도착 ${v.arrives_on}`, v.seen_on && `받은 날 ${v.seen_on}`, v.reason && `까닭 ${v.reason}`].filter(Boolean).join(' · ') : '';
    const event = (e) => `<li data-event="${e.kind}"><b>${person(e.actor, e.actor_title)}</b> ${EVENTS[e.kind]} <span class="meta">${whenText(e.created_at, year)}</span>${e.note ? `<p class="meta">${NOTE_LABEL[e.kind] ?? ''}${esc(e.note)}</p>` : ''}</li>`;

    return layout(req, {
      title: `${c.title} 값 비교`, active: 'price-checks',
      body: `<p class="meta"><a href="/price-checks">값 비교</a></p>
<h1>${esc(c.title)} ${statusTag(c)}</h1>
${errorLine(failed?.error)}
${lost ? `<div class="card"><p class="meta">저장되지 않은, 적던 것입니다.</p><p class="post-body">${esc(lost)}</p></div>` : ''}
<section class="card"><dl class="fields"><dt>규격</dt><dd>${esc(c.spec)}</dd><dt>몇 개</dt><dd>${count(c.qty)}</dd><dt>필요한 날</dt><dd>${day(c.need_on)}</dd><dt>만든 사람</dt><dd>${person(c.owner_name, c.owner_title)}${leftTag(c.owner_left)}</dd>
${pickedQuote ? `<dt>고른 곳</dt><dd><b>${esc(pickedQuote.vendor)}</b></dd><dt>까닭</dt><dd>${esc(c.pick_reason)}</dd>` : ''}</dl></section>
<p class="notice"><b>${SAME}</b> ${SCOPE}</p>
<h2>받은 값</h2>
${quotes.length ? `<table class="cards"><thead><tr><th>파는 곳</th><th>단가</th><th>배송비</th><th>부가세</th><th>총액</th><th>도착하는 날</th>${canAct ? '<th>하는 일</th>' : ''}</tr></thead><tbody>
${quoteRows(quotes, c).map(row).join('\n')}
</tbody></table>` : '<div class="card"><p class="meta">아직 받은 값이 없습니다.</p></div>'}
<p class="meta">총액은 단가 × ${count(c.qty)} + 배송비 + 따로 붙는 부가세입니다. 총액이 작은 것부터 놓고, 같으면 도착이 빠른 것이 먼저입니다. 배송비를 모르면 총액도 모르므로 맨 아래에 둡니다.</p>
<p class="meta">제일 싸다는 표시는 총액을 아는 것끼리만 견준 것입니다. 단가는 부가세가 든 것과 안 든 것이 섞여 있을 수 있으니 총액으로 봐 주세요.</p>
${mine ? '' : '<p class="meta">값을 넣고 고르는 것은 만든 사람만 합니다.</p>'}
${addPart}
${cancelPart}
<p class="notice">${OUTSIDE} 받은 값이 지금도 그대로인지는 앱이 모릅니다.</p>
<h2>이력</h2>
<ul class="card own logs">${events.map(event).join('\n')}</ul>
<p class="meta">받은 값은 비교 하나에 ${QUOTES_MAX}개까지입니다. ${READERS}</p>`,
    });
  }

  r.get('/price-checks/:id', async (req, res) => {
    const { found, hidden } = await loadPriceCheck(pool, req.user, req.params.id);
    if (found) return res.send(page(req, found));
    if (hidden) await denied(req, 'price_check.event', req.params.id, { kind: 'open' });
    notFound(req, res);
  });

  for (const [kind, { ofQuote, event }] of Object.entries(ACTIONS)) {
    r.post(ofQuote ? `/price-checks/:id/quotes/:quoteId/${kind}` : `/price-checks/:id/${kind}`, async (req, res) => {
      const { id, quoteId = null } = req.params;
      const values = pick(req.body, ['rev', ...QUOTE_FIELDS, 'quote_id', 'reason']);
      try {
        await changePriceCheck(pool, { id, kind, quoteId, values, req });
      } catch (e) {
        if (!(e instanceof TaskError)) throw e;
        if (e.hidden || e.status === 403) await denied(req, 'price_check.event', id, { kind: event });
        const { found } = e.status === 404 ? { found: null } : await loadPriceCheck(pool, req.user, id);
        if (!found) return notFound(req, res);
        const target = kind === 'pick' ? values.quote_id : quoteId;
        return res.status(e.status).send(page(req, found, { kind, quoteId: target === null ? null : Number(target), values, error: e.message }));
      }
      res.redirect(`/price-checks/${Number(id)}`);
    });
  }

  return r;
}
