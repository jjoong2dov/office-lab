// 견적 화면 (67편). 보는 것은 영업팀과 경영지원팀(canReadQuotes), 만들고 고치고 보내는 것은 영업팀(canManageQuotes)이다.
// 응답 순서: 404(볼 수 없음, 없는 번호) → 403 → 400 → 409. 거부된 저장은 여기서 denied 로 남긴다.
// 금액은 저장된 것을 그대로 그린다. 셈하는 곳은 quote-calc.js 하나다.
// 단가 칸을 채우는 것(fill_prices)은 partner-prices.js 의 fillRows 다. 빈 칸에만 넣고 저장하지 않는다 (77편).
import crypto from 'node:crypto';
import express from 'express';
import { requireLogin } from '../auth.js';
import { record } from '../audit.js';
import { currentPrices } from '../costs.js';
import { listPartners, selectableItems } from '../items.js';
import { LINES_MAX, OrderError, PRICE_MAX, isKey } from '../orders.js';
import { fillRows, priceBook } from '../partner-prices.js';
import { canApproveQuote, canManageOrders, canManageQuotes, canReadQuotes, canSendBackQuote } from '../policy.js';
import {
  AGREED_HOW, AGREED_NOTE_MAX, BACK_REASON_MAX, DISCOUNT_FREE, DISCOUNT_MAX, QUOTE_ACTS, QUOTE_STATUS, VALID_DAYS, WORDS_MAX,
  canOrder, createQuote, editQuote, isOpenVersion, listQuotes, loadQuote, needsApproval, noOrderText, orderQuote,
} from '../quotes.js';
import { QTY_MAX } from '../stock.js';
import { TaskError } from '../tasks.js';
import { layout, esc, csrfField, fmtDate, notFound } from '../views.js';
import { FILL_NOTE, NO_PARTNER_TEXT, TWICE_TEXT, differsText, priceFromText } from './deals.js';

const FORM_FIELDS = ['partner', 'valid_until', 'discount', 'words', 'submit_key'];
// 요청에서 쓰는 칸만, 글자 하나인 것만 읽는다.
const pick = (from, fields) => Object.fromEntries(fields.map((k) => [k, typeof from?.[k] === 'string' ? from[k] : '']));
const ROW_NUMBERS = Array.from({ length: LINES_MAX }, (_, i) => i + 1);
const pickRows = (from) => ROW_NUMBERS.map((n) => {
  const v = pick(from, [`item_${n}`, `qty_${n}`, `price_${n}`]);
  return { item: v[`item_${n}`], qty: v[`qty_${n}`], price: v[`price_${n}`] };
});
// 저장된 차수 → 고치는 칸의 값
const formOf = (v) => ({
  values: { partner: v.partner_id, valid_until: v.valid_until, discount: String(v.discount), words: v.words ?? '', submit_key: '' },
  rows: ROW_NUMBERS.map((_, i) => (v.lines[i] ? { item: v.lines[i].item_id, qty: String(v.lines[i].qty), price: String(v.lines[i].list_price) } : { item: '', qty: '', price: '' })),
});

const num = (n) => n.toLocaleString('ko-KR');
const errorLine = (error) => (error ? `<p class="error" role="alert">${esc(error)}</p>` : '');
const options = (list, value) => list.map(([v, label]) => `<option value="${esc(v)}"${String(v) === value ? ' selected' : ''}>${esc(label)}</option>`).join('');
const choose = '<option value="">골라 주세요</option>';
const TAG_STYLE = { draft: ' amber', asking: ' amber', approved: '', sent: '', replaced: ' gray' };
const statusTag = (v) => `<span class="tag${TAG_STYLE[v.status]}">${QUOTE_STATUS[v.status]}</span>`;
const expiredTag = (v) => (v.expired ? ' <span class="tag red">유효 날짜 지남</span>' : '');
const TAX_NOTE = '품목은 모두 세금이 붙는 것으로 칩니다(연습용).';
const RULE_NOTE = `할인한 단가와 세금은 원 아래를 버립니다. ${TAX_NOTE}`;
const FREE_NOTE = `${DISCOUNT_FREE}% 를 넘으면 부서장 확인이 필요합니다`;

export function quoteRoutes(pool) {
  const r = express.Router();
  r.use('/quotes', requireLogin, (req, res, next) => (canReadQuotes(req.user) ? next() : hidden(req, res)));

  // 볼 수 없는 사람. 저장하려던 것이면 거부를 남기고, 있는 번호인지는 알려 주지 않는다.
  async function hidden(req, res) {
    if (req.method === 'POST') await record(pool, req, { action: 'quote.write', resourceType: 'quote', result: 'denied' });
    notFound(req, res);
  }

  const denied = (req, what, quote = null, ver = null) => record(pool, req, {
    action: `quote.${what}`, resourceType: 'quote', resourceId: quote?.id ?? null, result: 'denied', detail: quote ? { quote_id: Number(quote.id), ver } : {},
  });
  const isKnown = (e) => e instanceof OrderError || e instanceof TaskError;
  const forbidden = (req, res) => res.status(403).send(layout(req, {
    title: '할 수 없음', active: 'quotes',
    body: '<div class="empty"><h1>할 수 없습니다</h1><p>견적은 영업팀만 만들고 고치고 보낼 수 있습니다.</p><p><a href="/quotes">견적으로</a></p></div>',
  }));

  // ?ver= 나 숨은 칸 ver 가 가리키는 차수. 비었으면 가장 큰 차수, 없는 것이면 null.
  const versionOf = (quote, ver) => (ver === undefined || ver === '' ? quote.versions.at(-1) : quote.versions.find((v) => String(v.ver) === ver) ?? null);

  // ── 목록 ───────────────────────────────────
  r.get('/quotes', async (req, res) => {
    const quotes = await listQuotes(pool);
    const row = (q) => `<tr data-quote="${q.quote_id}" data-ver="${q.ver}" data-status="${q.status}"><td class="doc-no" data-label="번호"><a href="/quotes/${q.quote_id}">${esc(q.quote_no)}</a></td><td data-label="거래처">${esc(q.partner_name)}</td>
<td data-label="지금 차수">${q.ver}차 ${statusTag(q)}</td><td data-label="거래처가 가진 것">${q.sent_ver === null ? '<span class="meta">아직 없음</span>' : `${q.sent_ver}차`}</td>
<td class="day" data-label="유효 날짜">${q.valid_until}${expiredTag(q)}</td><td class="num" data-label="합계">${num(q.total)}원</td></tr>`;
    res.send(layout(req, {
      title: '견적', active: 'quotes',
      body: `<div class="bar"><h1>견적</h1>${canManageQuotes(req.user) ? '<a class="btn" href="/quotes/new">견적 만들기</a>' : ''}</div>
${quotes.length ? `<table class="cards"><thead><tr><th>번호</th><th>거래처</th><th>지금 차수</th><th>거래처가 가진 것</th><th>유효 날짜</th><th class="num">합계</th></tr></thead><tbody>
${quotes.map(row).join('\n')}
</tbody></table>
<p class="meta">거래처와 유효 날짜, 합계는 가장 큰 차수의 것입니다. 새 차수를 보낼 때까지 거래처는 앞에 보낸 차수를 갖고 있습니다.</p>` : '<div class="card"><p class="meta">견적이 없습니다.</p></div>'}`,
    }));
  });

  // ── 적는 칸. 새로 만들 때(quote 없음)와 고칠 때가 같다 ──
  // fill 이면 빈 단가 칸을 채워 보여 준다. 그때 rev 는 화면이 갖고 있던 것 그대로다. 지금 것으로 바꾸면 그사이 바뀐 것을 모르고 덮어쓴다.
  async function formPage(req, { values, rows: sent, error = '', quote = null, version = null, fill = false }) {
    const wasSent = quote !== null && quote.versions.some((v) => !isOpenVersion(v));
    const [partners, items, book] = await Promise.all([
      listPartners(pool), selectableItems(pool), priceBook(pool, req.user, wasSent ? quote.partner_id : values.partner)]);
    const { today, prices } = book;
    const rows = fillRows(sent, book, { fill });
    const marks = version === null || version.status === 'draft';   // '다름' 은 적는 중인 차수에만
    const twice = Number(values.discount) > 0 && rows.some((v) => v.deal !== null && v.deal.price === Number(v.price));
    const customers = partners.filter((p) => p.id === quote?.partner_id || (p.stopped_at === null && p.kind !== 'supplier'));
    const itemOptions = items.map((i) => [i.id, `${i.code} ${i.name} (${i.unit})${prices.has(i.id) ? ` · ${num(prices.get(i.id))}원` : ''}`]);
    // 이 차수에 이미 있던 품목은 그사이 사용 중지됐어도 그대로 둘 수 있다.
    for (const l of version?.lines ?? []) if (!items.some((i) => i.id === l.item_id)) itemOptions.push([l.item_id, `${l.code} ${l.item_name} (${l.unit}) · 사용 중지`]);
    const closed = version !== null && !isOpenVersion(version);
    const row = (v, i) => {
      const n = i + 1;
      const differs = marks && v.price.trim() !== '' ? differsText(v.deal, Number(v.price)) : '';
      return `<tr data-price-from="${v.from}"><td data-label="품목"><select name="item_${n}" aria-label="${n}번째 줄 품목">${choose}${options(itemOptions, v.item)}</select></td>
<td data-label="수량"><input type="number" name="qty_${n}" value="${esc(v.qty)}" min="1" max="${QTY_MAX}" step="1" aria-label="${n}번째 줄 수량"></td>
<td data-label="단가(원)"><input type="number" name="price_${n}" value="${esc(v.price)}" min="1" max="${PRICE_MAX}" step="1" aria-label="${n}번째 줄 단가">${priceFromText(v, today, { asked: fill && book.partnerId !== null })}${differs}</td></tr>`;
    };
    const title = quote ? `${quote.quote_no} ${version.ver}차 고치기` : '견적 만들기';
    const hiddenCells = quote
      ? `<input type="hidden" name="ver" value="${version.ver}"><input type="hidden" name="rev" value="${fill ? esc(values.rev) : version.rev}" autocomplete="off">`
      : `<input type="hidden" name="submit_key" value="${esc(isKey(values.submit_key) ? values.submit_key : crypto.randomUUID())}" autocomplete="off">`;
    // 한 번이라도 보낸 견적의 거래처는 바꿀 수 없다.
    const partnerCell = wasSent
      ? `<input type="hidden" name="partner" value="${quote.partner_id}"><p>거래처 <b>${esc(version.partner_name)}</b> <span class="meta">보낸 적이 있는 견적이라 바꿀 수 없습니다.</span></p>`
      : `<label>거래처 <select name="partner" required>${choose}${options(customers.map((p) => [p.id, p.name]), values.partner)}</select></label>`;
    return layout(req, {
      title, active: 'quotes',
      body: `<p class="meta"><a href="/quotes">견적</a>${quote ? ` · <a href="/quotes/${quote.id}?ver=${version.ver}">${esc(quote.quote_no)} ${version.ver}차의 지금 내용</a>` : ''}</p>
<h1>${esc(title)}</h1>
${errorLine(error)}
${fill && book.partnerId === null ? `<p class="notice">${NO_PARTNER_TEXT}</p>` : ''}
${twice && !closed ? TWICE_TEXT : ''}
${version && ['asking', 'approved'].includes(version.status) ? `<p class="notice">지금 ‘${QUOTE_STATUS[version.status]}’ 입니다. 저장하면 바뀐 것이 없어도 적는 중으로 돌아가고, 확인은 없어집니다.</p>` : ''}
<form class="card" method="post" action="${quote ? `/quotes/${quote.id}/edit` : '/quotes'}">${csrfField(req)}${hiddenCells}
${partnerCell}
<label>유효 날짜 <small>(이날까지. 오늘부터 ${VALID_DAYS}일 안)</small> <input type="date" name="valid_until" value="${esc(values.valid_until)}" min="${today}" required></label>
<label>할인(%) <small>(${FREE_NOTE})</small> <input type="number" name="discount" value="${esc(values.discount)}" min="0" max="${DISCOUNT_MAX}" step="1" required></label>
<table class="cards lines"><thead><tr><th>품목 (지금 판매가)</th><th>수량</th><th>단가(원, 할인 전)</th></tr></thead><tbody>
${rows.map(row).join('\n')}
</tbody></table>
${closed ? '' : `<p><button class="btn ghost" name="fill_prices" value="1" formnovalidate>단가 넣기</button> <span class="meta">${FILL_NOTE}</span></p>`}
<p class="meta">쓰지 않는 줄은 비워 둡니다. 저장하면 할인한 단가와 세금, 합계가 나옵니다. ${RULE_NOTE}</p>
<label>거래처에 보일 말 <small>(${WORDS_MAX}자까지, 비워도 됩니다)</small> <textarea class="short" name="words" maxlength="${WORDS_MAX}">
${esc(values.words)}</textarea></label>
${closed ? '<p class="notice">이 차수는 이제 고칠 수 없습니다. 적던 내용은 저장되지 않았습니다.</p>' : '<button class="primary">저장</button>'}</form>`,
    });
  }

  // /quotes/:id 보다 먼저 와야 new 를 번호로 읽지 않는다
  r.get('/quotes/new', async (req, res) => {
    if (!canManageQuotes(req.user)) return forbidden(req, res);
    res.send(await formPage(req, { values: { ...pick({}, FORM_FIELDS), discount: '0' }, rows: pickRows({}) }));
  });

  r.post('/quotes', async (req, res) => {
    if (!canManageQuotes(req.user)) {
      await denied(req, 'create');
      return forbidden(req, res);
    }
    const values = pick(req.body, FORM_FIELDS);
    const rows = pickRows(req.body);
    if (req.body?.fill_prices === '1') return res.send(await formPage(req, { values, rows, fill: true }));
    let id;
    try {
      id = await createQuote(pool, { values, rows, req });
    } catch (e) {
      if (!isKnown(e)) throw e;
      return res.status(e.status).send(await formPage(req, { values: { ...values, submit_key: e.newKey ? '' : values.submit_key }, rows, error: e.message }));
    }
    res.redirect(`/quotes/${id}`);
  });

  // ── 한 견적 ─────────────────────────────────
  const hiddenOf = (req, v) => `${csrfField(req)}<input type="hidden" name="ver" value="${v.ver}"><input type="hidden" name="rev" value="${v.rev}" autocomplete="off">`;

  // 이 차수에 지금 할 수 있는 일. failed 는 막힌 일의 { what, values }. 적던 것을 그대로 보여 준다.
  function actions(req, quote, v, failed) {
    const at = (what) => `method="post" action="/quotes/${quote.id}/${what}"`;
    const tried = (what, name, otherwise = '') => esc(failed?.what === what ? failed.values[name] : otherwise);
    const out = [];
    if (canManageQuotes(req.user) && isOpenVersion(v)) {
      out.push(`<p><a class="btn ghost" href="/quotes/${quote.id}/edit?ver=${v.ver}">고치기</a></p>`);
      if (needsApproval(v) && v.status === 'draft') {
        out.push(`<form ${at('ask')}>${hiddenOf(req, v)}<p>할인이 ${DISCOUNT_FREE}% 를 넘어 부서장의 확인이 있어야 보낼 수 있습니다.</p><button class="primary">부서장 확인 요청</button></form>`);
      } else if (needsApproval(v) && v.status === 'asking') {
        out.push('<p class="meta">부서장의 확인을 기다리고 있습니다. 확인되면 보낸 것으로 기록할 수 있습니다. 앱이 부서장에게 알리지는 않습니다.</p>');
      } else if (!quote.order) {
        out.push(`<form ${at('send')}>${hiddenOf(req, v)}
<p class="notice"><b>앱이 보낸 것이 아닙니다.</b> 인쇄 화면을 메일 등으로 직접 보낸 다음, 보낸 날을 적습니다. 기록하면 이 차수는 고칠 수 없습니다.</p>
<label>보낸 날 <input type="date" name="sent_on" value="${tried('send', 'sent_on', quote.today)}" min="${v.made_on}" max="${quote.today}" required></label>
<button class="primary">보낸 것으로 기록</button></form>`);
      }
    }
    if (v.status === 'asking' && canSendBackQuote(req.user)) {
      out.push(canApproveQuote(req.user, quote, v)
        ? `<form ${at('approve')}>${hiddenOf(req, v)}<p>할인 <b>${v.discount}%</b>, 합계 <b>${num(v.total)}원</b>. 확인은 지금 보이는 이 내용에만 됩니다.</p><button class="primary">확인</button></form>`
        : '<p class="notice">자기가 만들었거나 마지막으로 고친 견적은 스스로 확인할 수 없습니다.</p>');
      out.push(`<details${failed?.what === 'back' ? ' open' : ''}><summary>돌려보내기</summary><form ${at('back')}>${hiddenOf(req, v)}
<label>까닭 <input name="reason" value="${tried('back', 'reason')}" maxlength="${BACK_REASON_MAX}" required></label><button class="danger">돌려보내기</button></form></details>`);
    }
    if (v.status === 'sent') {
      const open = quote.versions.find(isOpenVersion);
      if (open) out.push(`<p class="meta">다음 차수를 적고 있습니다: <a href="/quotes/${quote.id}?ver=${open.ver}">${open.ver}차</a>. 보낼 때까지는 이 차수가 지금 견적입니다.</p>`);
      else if (canManageQuotes(req.user) && !quote.order) {
        out.push(`<form ${at('revise')}>${hiddenOf(req, v)}<p class="meta">이 차수를 그대로 옮겨 ${v.ver + 1}차를 만듭니다. 이 차수는 그대로 남고, ${v.ver + 1}차를 보낼 때까지는 지금 견적입니다.</p><button class="primary">고쳐서 다시</button></form>`);
      }
    }
    return out.length ? `<section class="card"><h2>할 일</h2>${out.join('\n')}</section>` : '';
  }

  // 이 차수의 주문 (68편). 있으면 링크, 옮길 수 있으면 적는 칸, 없으면 까닭. 칸과 까닭은 주문을 만들 수 있는 사람에게만 보인다.
  async function orderSection(req, quote, v, failed) {
    const { order } = quote;
    const card = (title, body) => `<section class="card"><h2>${title}</h2>\n${body}</section>`;
    const link = () => `<a href="/orders/${order.id}" data-order="${order.id}">주문 ${esc(order.order_no)}</a>`;
    if (order?.quote_version_id === v.id) return card('주문', `<p>이 차수 그대로 만든 ${link()} 이 있습니다. 고쳐서 다시 보내려면 먼저 그 주문을 취소합니다.</p>`);
    if (order && isOpenVersion(v)) {
      const { ver } = quote.versions.find((x) => x.id === order.quote_version_id);
      return card('주문', `<p class="notice" data-no-order="not_sent">${ver}차로 만든 ${link()} 이 있어 이 차수는 보낼 수 없습니다. 이 차수로 바꾸려면 먼저 그 주문을 취소합니다.</p>`);
    }
    if (!canManageOrders(req.user)) return '';
    const { ok, reason } = canOrder(v, { today: quote.today, agreedOn: quote.today });
    if (!ok) return card('주문', `<p class="notice" data-no-order="${reason}">${noOrderText(reason, quote.versions)}</p>`);

    const prices = await currentPrices(pool, req.user);
    const values = failed?.what === 'order' ? failed.values : { agreed_on: quote.today, agreed_how: '', agreed_note: '' };
    // 견적에 적은 단가(할인 전)를 지금 판매가와 견준다. 알리기만 하고, 주문에는 견적의 값이 들어간다.
    const differs = (l) => (prices.has(l.item_id) && prices.get(l.item_id) !== l.list_price
      ? `<br><span class="tag amber">지금 가격표와 다릅니다</span> <span class="meta">할인 전 ${num(l.list_price)}원, 지금 가격표 ${num(prices.get(l.item_id))}원</span>` : '');
    const line = (l) => `<tr><td data-label="품목">${esc(l.item_name)} <span class="meta">${esc(l.code)}</span></td><td class="num" data-label="수량">${num(l.qty)}${esc(l.unit)}</td>
<td class="num" data-label="단가">${num(l.unit_price)}원${differs(l)}</td><td class="num" data-label="금액">${num(l.amount)}원</td></tr>`;
    const open = quote.versions.find(isOpenVersion);
    return card('주문 만들기', `<p>거래처가 이 ${v.ver}차를 골랐다고 들었을 때 적습니다. 아래 줄이 <b>전부 그대로</b> 주문이 됩니다. 다르게 주문하면 고쳐서 다시 보낸 다음에 옮깁니다.</p>
<table class="cards"><thead><tr><th>품목</th><th class="num">수량</th><th class="num">단가</th><th class="num">금액</th></tr></thead><tbody>
${v.lines.map(line).join('\n')}
</tbody></table>
<p>주문 금액 <b>${num(v.supply)}원</b> <span class="meta">세금은 넣지 않은 금액입니다. 재고는 출하할 때 줄어듭니다.</span></p>
${open ? `<p class="notice">${open.ver}차를 적고 있습니다. 이 차수로 주문을 만들면 ${open.ver}차는 보낼 수 없습니다.</p>` : ''}
<form method="post" action="/quotes/${quote.id}/order">${csrfField(req)}<input type="hidden" name="ver" value="${v.ver}">
<label>거래처가 고른 날 <input type="date" name="agreed_on" value="${esc(values.agreed_on)}" min="${v.sent_on}" max="${quote.today}" required></label>
<label>어떻게 알았나요 <select name="agreed_how" required>${choose}${options(Object.entries(AGREED_HOW), values.agreed_how)}</select></label>
<label>메모 <small>(${AGREED_NOTE_MAX}자까지, 비워도 됩니다)</small> <input name="agreed_note" value="${esc(values.agreed_note)}" maxlength="${AGREED_NOTE_MAX}"></label>
<button class="primary">주문 만들기</button></form>`);
  }

  async function quotePage(req, quote, v, { error = '', failed = null } = {}) {
    const last = quote.versions.at(-1);
    // 약속한 값과 견주는 것은 보내기 전까지다. '다름' 은 적는 중에만 붙이고, 또 할인되는 것은 확인하는 부서장도 보게 보내기 전까지 알린다.
    const book = isOpenVersion(v) ? await priceBook(pool, req.user, quote.partner_id) : null;
    const dealOf = (l) => book?.choose(l.item_id).deal ?? null;
    const twice = v.discount > 0 && v.lines.some((l) => dealOf(l)?.price === l.list_price);
    const line = (l) => `<tr><td data-label="품목">${esc(l.item_name)} <span class="meta">${esc(l.code)}</span></td><td class="num" data-label="수량">${num(l.qty)}${esc(l.unit)}</td><td class="num" data-label="단가">${num(l.list_price)}원${v.status === 'draft' ? differsText(dealOf(l), l.list_price) : ''}</td>
<td class="num" data-label="할인한 단가">${num(l.unit_price)}원</td><td class="num" data-label="금액">${num(l.amount)}원</td></tr>`;
    const history = (x) => `<li>${x.ver === v.ver ? `<b>${x.ver}차</b>` : `<a href="/quotes/${quote.id}?ver=${x.ver}">${x.ver}차</a>`} ${statusTag(x)} ${num(x.total)}원 · ${x.sent_on ? `${x.sent_on} 에 보냄 (${esc(x.sender)} 기록)` : '아직 보내지 않음'}${x.ver > 1 ? ` · <a href="/quotes/${quote.id}/compare?a=${x.ver - 1}&amp;b=${x.ver}">${x.ver - 1}차와 견주기</a>` : ''}</li>`;
    return layout(req, {
      title: `${quote.quote_no} ${v.ver}차`, active: 'quotes',
      body: `<p class="meta"><a href="/quotes">견적</a></p>
<h1>${esc(quote.quote_no)} · ${v.ver}차 ${statusTag(v)}${expiredTag(v)}</h1>
${errorLine(error)}
${v.status === 'replaced' ? `<p class="notice">새 차수가 있습니다. 이 차수는 보낸 때 그대로의 기록입니다. <a href="/quotes/${quote.id}">${last.ver}차 보기</a></p>` : ''}
${twice ? TWICE_TEXT : ''}
${v.status === 'draft' && v.back_reason ? `<p class="notice">부서장이 돌려보낸 까닭: ${esc(v.back_reason)}</p>` : ''}
<section class="card" data-ver="${v.ver}" data-status="${v.status}" data-supply="${v.supply}" data-tax="${v.tax}" data-total="${v.total}">
<dl class="fields"><dt>거래처</dt><dd>${esc(v.partner_name)}</dd><dt>유효 날짜</dt><dd>${v.valid_until} 까지${expiredTag(v)}</dd><dt>할인</dt><dd>${v.discount}%</dd>
<dt>만든 사람</dt><dd>${esc(quote.creator)}</dd><dt>이 차수를 적은 사람</dt><dd>${esc(v.writer)}</dd>
${v.approver ? `<dt>확인</dt><dd>${esc(v.approver)} · ${esc(fmtDate(v.approved_at))}</dd>` : ''}${v.sent_on ? `<dt>보낸 날</dt><dd>${v.sent_on} (${esc(v.sender)} 기록. 앱이 보낸 것이 아닙니다)</dd>` : ''}</dl>
<table class="cards"><thead><tr><th>품목</th><th class="num">수량</th><th class="num">단가</th><th class="num">할인한 단가</th><th class="num">금액</th></tr></thead><tbody>
${v.lines.map(line).join('\n')}
</tbody></table>
<p>공급가 ${num(v.supply)}원 + 세금 ${num(v.tax)}원 = 합계 <b>${num(v.total)}원</b></p>
<p class="meta">${RULE_NOTE}</p>
${v.words ? `<h2>거래처에 보일 말</h2><p class="post-body">${esc(v.words)}</p>` : ''}
<p><a class="btn ghost" href="/quotes/${quote.id}/print?ver=${v.ver}">인쇄용 화면</a></p></section>
${await orderSection(req, quote, v, failed)}
${actions(req, quote, v, failed)}
<section class="card"><h2>차수</h2><ul class="own">${quote.versions.toReversed().map(history).join('\n')}</ul></section>`,
    });
  }

  // 주소의 번호를 견적으로 바꾼다. 없으면 404.
  r.param('id', async (req, res, next, id) => {
    req.quote = await loadQuote(pool, id);
    return req.quote ? next() : notFound(req, res);
  });

  r.get('/quotes/:id', async (req, res) => {
    const v = versionOf(req.quote, req.query.ver);
    return v ? res.send(await quotePage(req, req.quote, v)) : notFound(req, res);
  });

  r.get('/quotes/:id/edit', async (req, res) => {
    const v = versionOf(req.quote, req.query.ver);
    if (!v) return notFound(req, res);
    if (!canManageQuotes(req.user)) return forbidden(req, res);
    if (!isOpenVersion(v)) return res.status(409).send(await quotePage(req, req.quote, v, { error: '보낸 차수는 고칠 수 없습니다. ‘고쳐서 다시’ 로 다음 차수를 만들어 주세요.' }));
    res.send(await formPage(req, { ...formOf(v), quote: req.quote, version: v }));
  });

  r.post('/quotes/:id/edit', async (req, res) => {
    const values = pick(req.body, [...FORM_FIELDS, 'ver', 'rev']);
    const rows = pickRows(req.body);
    if (req.body?.fill_prices === '1' && canManageQuotes(req.user)) {
      // 고칠 수 없는 차수면 아래로 내려간다. 저장할 때와 같은 까닭으로 거절되고 아무것도 저장되지 않는다.
      const v = versionOf(req.quote, values.ver);
      if (v && isOpenVersion(v)) return res.send(await formPage(req, { values, rows, quote: req.quote, version: v, fill: true }));
    }
    try {
      await editQuote(pool, { quoteId: req.quote.id, values, rows, req });
    } catch (e) {
      if (!isKnown(e)) throw e;
      const quote = await loadQuote(pool, req.quote.id);
      const version = versionOf(quote, values.ver) ?? quote.versions.at(-1);
      if (e.status === 403) {
        await denied(req, 'edit', quote, version.ver);
        return forbidden(req, res);
      }
      // 409 로 돌아온 칸에는 지금 rev 가 들어 있다. 다시 저장하면 그사이 바뀐 것을 덮어쓴다고 알려 준다.
      const note = e.status === 409 && isOpenVersion(version) && values.rev !== String(version.rev) ? ' 위의 ‘지금 내용’ 을 먼저 보세요. 아래는 적던 것이고, 다시 저장하면 지금 내용을 덮어씁니다.' : '';
      return res.status(e.status).send(await formPage(req, { values, rows, error: e.message + note, quote, version }));
    }
    res.redirect(`/quotes/${req.quote.id}`);
  });

  // 막힌 일을 적던 것과 함께 지금 견적 화면에 보여 준다. deny(견적, 차수) 는 403 일 때 거부를 남긴다.
  async function refused(req, res, e, { what, values, deny }) {
    if (!isKnown(e)) throw e;
    const quote = await loadQuote(pool, req.quote.id);
    const v = versionOf(quote, values.ver) ?? quote.versions.at(-1);
    if (e.status === 403) await deny(quote, v);
    res.status(e.status).send(await quotePage(req, quote, v, { error: e.message, failed: { what, values } }));
  }

  for (const [what, work] of Object.entries(QUOTE_ACTS)) {
    r.post(`/quotes/:id/${what}`, async (req, res) => {
      const values = pick(req.body, ['ver', 'rev', 'reason', 'sent_on']);
      try {
        await work(pool, { quoteId: req.quote.id, values, req });
      } catch (e) {
        return refused(req, res, e, { what, values, deny: (quote, v) => denied(req, what, quote, v.ver) });
      }
      res.redirect(`/quotes/${req.quote.id}`);
    });
  }

  // 거래처가 고른 차수를 주문으로. 이미 만든 주문이 있으면 그 주문으로 간다.
  r.post('/quotes/:id/order', async (req, res) => {
    const values = pick(req.body, ['ver', 'agreed_on', 'agreed_how', 'agreed_note']);
    let id;
    try {
      id = await orderQuote(pool, { quoteId: req.quote.id, values, req });
    } catch (e) {
      const deny = (quote, v) => record(pool, req, { action: 'order.create', resourceType: 'sales_order', result: 'denied', detail: { quote_version_id: Number(v.id) } });
      return refused(req, res, e, { what: 'order', values, deny });
    }
    res.redirect(`/orders/${id}`);
  });

  // ── 두 차수 견주기 ─────────────────────────────
  r.get('/quotes/:id/compare', (req, res) => {
    const { quote } = req;
    const [a, b] = [req.query.a, req.query.b].map((n) => quote.versions.find((v) => String(v.ver) === n));
    if (!a || !b) return notFound(req, res);
    const row = (label, x, y) => {
      const differs = x !== y;
      const cell = (v, text) => `<td data-label="${v.ver}차"${differs ? ' data-diff="1"' : ''}>${esc(text)}${differs ? ' <span class="tag amber">다름</span>' : ''}</td>`;
      return `<tr><td data-label="칸">${esc(label)}</td>${cell(a, x)}${cell(b, y)}</tr>`;
    };
    const lineOf = (v, id) => v.lines.find((l) => l.item_id === id);
    const ids = [...new Set([...a.lines, ...b.lines].map((l) => l.item_id))];
    const itemRows = ids.map((id) => {
      const [x, y] = [lineOf(a, id), lineOf(b, id)];
      const name = `${(y ?? x).item_name} (${(y ?? x).code})`;
      if (!x || !y) return row(name, ...[x, y].map((l) => (l ? `${num(l.qty)}${l.unit} · ${num(l.unit_price)}원` : '없음')));
      return [
        row(`${name} 수량`, `${num(x.qty)}${x.unit}`, `${num(y.qty)}${y.unit}`),
        row(`${name} 단가`, `${num(x.list_price)}원`, `${num(y.list_price)}원`),
        row(`${name} 할인한 단가`, `${num(x.unit_price)}원`, `${num(y.unit_price)}원`),
      ].join('\n');
    });
    res.send(layout(req, {
      title: `${quote.quote_no} 견주기`, active: 'quotes',
      body: `<p class="meta"><a href="/quotes">견적</a> · <a href="/quotes/${quote.id}">${esc(quote.quote_no)}</a></p>
<h1>${esc(quote.quote_no)} · ${a.ver}차와 ${b.ver}차</h1>
<table class="cards"><thead><tr><th></th><th>${a.ver}차 ${statusTag(a)}</th><th>${b.ver}차 ${statusTag(b)}</th></tr></thead><tbody>
${row('유효 날짜', a.valid_until, b.valid_until)}
${row('할인', `${a.discount}%`, `${b.discount}%`)}
${itemRows.join('\n')}
${row('합계', `${num(a.total)}원`, `${num(b.total)}원`)}
${row('거래처에 보일 말', a.words ?? '(없음)', b.words ?? '(없음)')}
</tbody></table>`,
    }));
  });

  // ── 인쇄 ───────────────────────────────────
  // 거래처에 가는 종이라 할인율과 할인 전 단가, 우리 쪽 사람의 확인은 적지 않는다.
  r.get('/quotes/:id/print', (req, res) => {
    const v = versionOf(req.quote, req.query.ver);
    if (!v) return notFound(req, res);
    const stamp = v.status === 'replaced' ? '새 차수가 있습니다' : isOpenVersion(v) ? '아직 보내지 않음' : '';
    const line = (l) => `<tr><td>${esc(l.item_name)}</td><td class="num">${num(l.qty)}${esc(l.unit)}</td><td class="num">${num(l.unit_price)}원</td><td class="num">${num(l.amount)}원</td></tr>`;
    res.send(`<!doctype html>
<html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>견적서 ${esc(req.quote.quote_no)} ${v.ver}차 · 예제상사</title><link rel="stylesheet" href="/style.css"></head>
<body class="paper"><main>
<p class="meta no-print"><a href="/quotes/${req.quote.id}?ver=${v.ver}">견적으로</a> · 종이로 뽑으려면 브라우저의 인쇄(Ctrl+P)를 누르세요.</p>
<h1>견적서</h1>
${stamp ? `<p class="stamp">${stamp}</p>` : ''}
<dl class="fields"><dt>번호</dt><dd>${esc(req.quote.quote_no)} · <b>${v.ver}차</b></dd><dt>받는 곳</dt><dd>${esc(v.partner_name)}</dd>${v.sent_on ? `<dt>보낸 날</dt><dd>${v.sent_on}</dd>` : ''}<dt>유효 날짜</dt><dd>${v.valid_until} 까지</dd><dt>보내는 곳</dt><dd>예제상사</dd></dl>
<table><thead><tr><th>품목</th><th class="num">수량</th><th class="num">단가</th><th class="num">금액</th></tr></thead><tbody>
${v.lines.map(line).join('\n')}
<tr><td colspan="3">공급가</td><td class="num">${num(v.supply)}원</td></tr>
<tr><td colspan="3">세금</td><td class="num">${num(v.tax)}원</td></tr>
<tr><td colspan="3"><b>합계</b></td><td class="num"><b>${num(v.total)}원</b></td></tr>
</tbody></table>
${v.words ? `<p class="post-body">${esc(v.words)}</p>` : ''}
</main></body></html>`);
  });

  return r;
}
