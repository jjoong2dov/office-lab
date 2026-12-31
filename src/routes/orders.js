// 주문과 출하 화면. 보는 것은 로그인한 직원 모두, 주문을 넣고 끝내는 것은 영업팀(canManageOrders), 보내고 출하를 취소하는 것은 재고 담당(canShip).
// 단가와 금액은 canSeePrice 일 때만 그린다. 응답 순서: 404(없는 번호) → 403 → 400 → 409. 거부(403)는 기록한다.
import crypto from 'node:crypto';
import express from 'express';
import { requireLogin } from '../auth.js';
import { record } from '../audit.js';
import { ClosedMonthError } from '../db.js';
import { nextLots, usedLotsOfOrder } from '../expiry.js';
import { listPartners, listWarehouses, selectableItems } from '../items.js';
import {
  LINES_MAX, ORDER_STATUS, OrderError, PRICE_MAX, confirmShipment, createOrder, endOrder, findOrder, isKey, listOrders,
} from '../orders.js';
import { fillRows, priceBook } from '../partner-prices.js';
import { canManageOrders, canReadQuotes, canReadSales, canSeeCost, canSeePrice, canShip } from '../policy.js';
import { AGREED_HOW, quoteRefOf } from '../quotes.js';
import { canCancelShipment, canReturn, lastCancelDay, lastReturnDay } from '../return-rules.js';
import { ReturnError, cancelShipment, findShipment, returnsOfOrder } from '../returns.js';
import { salesOfOrder } from '../sales.js';
import { NOTE_MAX, QTY_MAX, StockError, stockByItem, todayInSeoul } from '../stock.js';
import { layout, esc, csrfField, fmtDate, notFound } from '../views.js';
import { FILL_NOTE, NO_PARTNER_TEXT, priceFromText } from './deals.js';

// 요청에서 쓰는 칸만, 글자 하나인 것만 읽는다.
const pick = (from, fields) => Object.fromEntries(fields.map((k) => [k, typeof from?.[k] === 'string' ? from[k] : '']));
const ROW_NUMBERS = Array.from({ length: LINES_MAX }, (_, i) => i + 1);
const pickRows = (from) => ROW_NUMBERS.map((n) => {
  const v = pick(from, [`item_${n}`, `qty_${n}`, `price_${n}`]);
  return { item: v[`item_${n}`], qty: v[`qty_${n}`], price: v[`price_${n}`] };
});

const num = (n) => n.toLocaleString('ko-KR');
const errorLine = (error) => (error ? `<p class="error" role="alert">${esc(error)}</p>` : '');
const options = (list, value) => list.map(([v, label]) => `<option value="${esc(v)}"${String(v) === value ? ' selected' : ''}>${esc(label)}</option>`).join('');
const choose = '<option value="">골라 주세요</option>';
const keyField = (key) => `<input type="hidden" name="submit_key" value="${esc(isKey(key ?? '') ? key : crypto.randomUUID())}" autocomplete="off">`;
const TAG_STYLE = { open: ' amber', done: '', closed: ' gray', cancelled: ' gray' };
const statusTag = (status) => `<span class="tag${TAG_STYLE[status]}">${ORDER_STATUS[status]}</span>`;
const NO_TAX = '<p class="meta">세금은 넣지 않은 금액입니다.</p>';
const sumOf = (stock) => Object.values(stock ?? {}).reduce((sum, n) => sum + n, 0);

export function orderRoutes(pool) {
  const r = express.Router();
  r.use(['/orders', '/shipments'], requireLogin);

  // 할 수 없으면 거부를 기록하고 403 으로 답한다. 해도 되면 true.
  async function allowed(req, res, can, denied) {
    if (can(req.user)) return true;
    await record(pool, req, { ...denied, result: 'denied' });
    const who = can === canShip ? '출하는 재고 담당만 확정하고 취소할 수 있습니다.' : '주문은 영업팀만 넣고 끝낼 수 있습니다.';
    res.status(403).send(layout(req, {
      title: '할 수 없음', active: 'orders',
      body: `<div class="empty"><h1>할 수 없습니다</h1><p>${who}</p><p><a href="/orders">주문으로</a></p></div>`,
    }));
    return false;
  }

  // work 를 하고 to(결과) 로 보낸다. 업무 오류면 page(오류) 를 그 응답 코드로 보여 준다.
  async function run(res, work, to, page) {
    let out;
    try {
      out = await work();
    } catch (e) {
      if (!(e instanceof OrderError || e instanceof StockError || e instanceof ReturnError || e instanceof ClosedMonthError)) throw e;
      return res.status(e.status).send(await page(e));
    }
    return res.redirect(to(out));
  }

  // ── 목록 ───────────────────────────────────
  r.get('/orders', async (req, res) => {
    const status = typeof req.query.status === 'string' && Object.hasOwn(ORDER_STATUS, req.query.status) ? req.query.status : null;
    const orders = await listOrders(pool, status);
    const tab = (value, label) => `<a class="btn${value === status ? '' : ' ghost'}" href="/orders${value ? `?status=${value}` : ''}"${value === status ? ' aria-current="page"' : ''}>${label}</a>`;
    // 끝난 주문의 남은 수량은 앞으로 보낼 것이 아니다.
    const left = (o) => (o.remaining === 0 ? '없음' : o.status === 'open' ? '<b>있음</b>' : '<span class="meta">안 보내고 끝냄</span>');
    const row = (o) => `<tr data-order="${esc(o.order_no)}"><td class="doc-no" data-label="번호"><a href="/orders/${o.id}">${esc(o.order_no)}</a></td><td data-label="거래처">${esc(o.partner_name)}</td><td class="day" data-label="날짜">${o.ordered_on}</td><td data-label="상태">${statusTag(o.status)}</td><td data-label="남은 수량">${left(o)}</td></tr>`;
    res.send(layout(req, {
      title: '주문', active: 'orders',
      body: `<div class="bar"><h1>주문</h1>${canManageOrders(req.user) ? '<a class="btn" href="/orders/new">주문 넣기</a>' : ''}</div>
<div class="row tabs">${tab(null, '모두')}${Object.entries(ORDER_STATUS).map(([k, label]) => tab(k, label)).join('')}</div>
${orders.length ? `<table class="cards"><thead><tr><th>번호</th><th>거래처</th><th>날짜</th><th>상태</th><th>남은 수량</th></tr></thead><tbody>
${orders.map(row).join('\n')}
</tbody></table>` : '<div class="card"><p class="meta">주문이 없습니다.</p></div>'}`,
    }));
  });

  // ── 넣기. /orders/:id 보다 먼저 와야 new 를 번호로 읽지 않는다 ──
  // 거래처와 품목을 골랐는데 단가가 빈 줄에는 약속한 값(77편)이나 가격표 값을 처음 값으로 넣는다. 적은 단가는 건드리지 않는다.
  // asked 는 단추를 눌러 채워 달라고 한 것이다. 채우지 못한 까닭을 적는다.
  async function newPage(req, { values, rows: sent, error = '', asked = false }) {
    const [partners, items, stock, book] = await Promise.all([
      listPartners(pool), selectableItems(pool), stockByItem(pool), priceBook(pool, req.user, values.partner)]);
    const { today, prices } = book;
    const rows = fillRows(sent, book, { fill: true });
    const customers = partners.filter((p) => p.stopped_at === null && p.kind !== 'supplier');
    const itemOptions = items.map((i) => [i.id, `${i.code} ${i.name} · 지금 ${num(sumOf(stock.get(i.id)))}${i.unit}${prices.has(i.id) ? ` · ${num(prices.get(i.id))}원` : ''}`]);
    const row = (v, i) => {
      const n = i + 1;
      return `<tr data-price-from="${v.from}"><td data-label="품목"><select name="item_${n}" aria-label="${n}번째 줄 품목">${choose}${options(itemOptions, v.item)}</select></td>
<td data-label="수량"><input type="number" name="qty_${n}" value="${esc(v.qty)}" min="1" max="${QTY_MAX}" step="1" aria-label="${n}번째 줄 수량"></td>
<td data-label="단가(원)"><input type="number" name="price_${n}" value="${esc(v.price)}" min="1" max="${PRICE_MAX}" step="1" aria-label="${n}번째 줄 단가">${priceFromText(v, today, { asked: asked && book.partnerId !== null })}</td></tr>`;
    };
    return layout(req, {
      title: '주문 넣기', active: 'orders',
      body: `<p class="meta"><a href="/orders">주문</a></p>
<h1>주문 넣기</h1>
${errorLine(error)}
${asked && book.partnerId === null ? `<p class="notice">${NO_PARTNER_TEXT}</p>` : ''}
<form class="card" method="post" action="/orders">${csrfField(req)}${keyField(values.submit_key)}
<label>거래처 <select name="partner" required>${choose}${options(customers.map((p) => [p.id, p.name]), values.partner)}</select></label>
<label>날짜 <input type="date" name="on" value="${esc(values.on)}" max="${today}" required></label>
<table class="cards lines"><thead><tr><th>품목 (지금 재고 합계 · 판매가)</th><th>수량</th><th>단가(원)</th></tr></thead><tbody>
${rows.map(row).join('\n')}
</tbody></table>
<p><button class="btn ghost" name="fill_prices" value="1" formnovalidate>지금 판매가 넣기</button> <span class="meta">${FILL_NOTE}</span></p>
<p class="meta">쓰지 않는 줄은 비워 둡니다. 주문을 넣어도 재고는 줄지 않습니다. 세금은 넣지 않은 금액입니다.</p>
<p class="notice">넣은 다음에는 품목·수량·단가를 고칠 수 없습니다. 틀렸으면 취소하고 다시 넣습니다.</p>
<button class="primary">주문 넣기</button></form>`,
    });
  }

  r.get('/orders/new', async (req, res) => {
    if (!await allowed(req, res, canManageOrders, { action: 'order.create', resourceType: 'sales_order' })) return;
    res.send(await newPage(req, { values: { partner: '', on: await todayInSeoul(pool), submit_key: '' }, rows: pickRows({}) }));
  });

  r.post('/orders', async (req, res) => {
    if (!await allowed(req, res, canManageOrders, { action: 'order.create', resourceType: 'sales_order' })) return;
    const values = pick(req.body, ['partner', 'on', 'submit_key']);
    const rows = pickRows(req.body);
    // 주문이 아니라 "지금 판매가 넣기" 단추다. 저장하지 않고, 적던 그대로에 빈 단가만 채워 돌려준다.
    if (req.body?.fill_prices !== undefined) return res.send(await newPage(req, { values, rows, asked: true }));
    await run(res, () => createOrder(pool, { values, rows, req }), (id) => `/orders/${id}`,
      (e) => newPage(req, { values: { ...values, submit_key: e.newKey ? '' : values.submit_key }, rows, error: e.message }));
  });

  // ── 한 주문 ─────────────────────────────────
  // failed 는 막힌 일의 { form: 'ship'|'unship'|'end', values, qtys, reason, shipmentId }. 적던 것을 그대로 보여 준다.
  async function orderPage(req, id, { error = '', failed = {} } = {}) {
    const [order, stock, warehouses, today, sales, marks, usedLots] = await Promise.all([
      findOrder(pool, id), stockByItem(pool), listWarehouses(pool), todayInSeoul(pool), salesOfOrder(pool, id), returnsOfOrder(pool, id), usedLotsOfOrder(pool, id)]);
    const quote = order.quote_version_id === null ? null : await quoteRefOf(pool, order.quote_version_id);
    const base = `/orders/${order.id}`;
    const open = order.status === 'open';
    // 만료일을 챙기는 품목이 남았으면(81편) 출하 칸의 창고를 처음부터 골라 두고 그 창고의 나갈 차례를 보여 준다. 막힌 뒤에는 고른 창고의 것이다.
    const datedIds = order.lines.filter((l) => l.tracks_expiry && l.remaining > 0).map((l) => l.item_id);
    const shipWarehouse = warehouses.find((w) => failed.form === 'ship' && w.id === failed.values.warehouse) ?? warehouses[0];
    const next = open && canShip(req.user) && datedIds.length > 0 ? await nextLots(pool, { itemIds: datedIds, warehouseId: shipWarehouse.id, day: today }) : [];
    const priced = canSeePrice(req.user);
    // 견적에서 옮긴 주문(68편)만. 견적을 볼 수 없는 사람에게는 번호만 보이고 링크와 메모는 없다.
    const quoteLine = () => {
      const [y, m, d] = order.agreed_on.split('-').map(Number);
      const on = `${order.ordered_on.startsWith(order.agreed_on.slice(0, 5)) ? '' : `${y}년 `}${m}월 ${d}일`;
      const how = order.agreed_how === 'visit' ? AGREED_HOW.visit : `${AGREED_HOW[order.agreed_how]}로`;
      const name = `견적 ${esc(quote.quote_no)} ${quote.ver}차`;
      const canRead = canReadQuotes(req.user);
      return `<p>${canRead ? `<a href="/quotes/${quote.quote_id}?ver=${quote.ver}">${name}</a>` : name} 그대로 · ${on} ${how} 확인${canRead && order.agreed_note ? `<br><span class="meta">메모: ${esc(order.agreed_note)}</span>` : ''}</p>`;
    };
    const cell = (label, n, unit = '') => `<td class="num" data-label="${label}">${num(n)}${unit}</td>`;
    const row = (l) => {
      const now = sumOf(stock.get(l.item_id));
      return `<tr data-line="${esc(l.code)}" data-ordered="${l.qty}" data-shipped="${l.shipped}" data-remaining="${l.remaining}" data-stock="${now}"><td data-label="품목">${esc(l.item_name)} <span class="meta">${esc(l.code)}</span></td>
<td data-label="단위">${esc(l.unit)}</td>${cell('주문 수량', l.qty)}${cell('보낸 수량', l.shipped)}<td class="num" data-label="남은 수량"><b>${num(l.remaining)}</b></td>${cell('지금 재고', now)}${priced ? cell('단가', l.unit_price, '원') + cell('금액', l.unit_price * l.qty, '원') : ''}</tr>`;
    };
    // 판매를 볼 수 없는 사람에게는 적었는지만 보이고 링크는 없다.
    const saleMark = (s) => {
      if (!sales.has(s.id)) return '<span class="tag amber">판매 기록 없음</span>';
      return canReadSales(req.user) ? `<a href="/sales/${sales.get(s.id)}">판매 기록됨</a>` : '<span class="meta">판매 기록됨</span>';
    };
    const goods = (list) => list.map((l) => `${esc(l.name)} ${num(l.qty)}${esc(l.unit)}`).join(', ');
    // 출하 하나에서 재고 담당이 할 수 있는 일. 할 수 없으면 단추 대신 까닭을 적는다.
    const shipmentActions = (s, { returned, left }) => {
      const mine = failed.form === 'unship' && failed.shipmentId === s.id;
      const cancel = returned.length > 0 ? '<span class="meta">반품이 있어 출하를 취소할 수 없습니다.</span>'
        : !canCancelShipment({ shippedOn: s.shipped_on, today }) ? `<span class="meta">출하 취소는 ${lastCancelDay(s.shipped_on)} 까지였습니다.</span>`
          : `<details${mine ? ' open' : ''}><summary>출하 취소</summary>
<p class="meta">물건이 실제로는 나가지 않았을 때만 씁니다. 나갔다가 돌아왔으면 반품으로 받습니다. 출하 전체가 취소되고, 되돌릴 수 없습니다.</p>
<form method="post" action="/shipments/${s.id}/cancel">${csrfField(req)}
<label>이유 <input name="reason" value="${esc(mine ? failed.reason : '')}" maxlength="${NOTE_MAX}" required></label>
<button class="btn danger">출하 취소</button></form></details>`;
      const back = left === 0 ? '<span class="meta">모두 반품받았습니다.</span>'
        : canReturn({ shippedOn: s.shipped_on, today }) ? `<a class="btn ghost" href="/shipments/${s.id}/return">반품 받기</a>`
          : `<span class="meta">반품은 ${lastReturnDay(s.shipped_on)} 까지였습니다. <a href="/shipments/${s.id}/return">그날까지 돌아온 것을 늦게 적기</a></span>`;
      return `<div class="row">${cancel}${back}</div>`;
    };
    const shipmentNotes = (s) => {
      const mark = marks.get(s.id);
      if (mark.cancel) return `<span class="tag gray">취소됨</span><br><span class="meta">${mark.cancel.on} · ${esc(mark.cancel.actor)} · 이유: ${esc(mark.cancel.reason)}</span>`;
      const back = mark.returned.length > 0 ? `<br><a href="/shipments/${s.id}/return">반품됨</a>: ${goods(mark.returned)}` : '';
      return `${saleMark(s)}${back}${canShip(req.user) ? shipmentActions(s, mark) : ''}`;
    };
    // 볼 수 있는 사람에게만 링크가 있다. 원가는 여기서 읽지 않는다.
    const costLink = (s) => (canSeeCost(req.user) ? ` · <a href="/shipments/${s.id}/cost">원가 보기</a>` : '');
    const expiryText = (l) => (l.expires_on === null ? '만료일 모름' : `만료일 ${l.expires_on}`);
    const usedList = (s) => (usedLots.has(s.id) ? `<ul class="coming">${usedLots.get(s.id).map((u) => `<li data-used-lot="${u.id}" data-qty="${u.qty}">${esc(u.name)} · ${expiryText(u)} · ${num(u.qty)}${esc(u.unit)}</li>`).join('')}</ul>` : '');
    const shipment = (s) => `<li id="shipment-${s.id}" data-shipment="${s.id}">${s.shipped_on} · ${esc(s.warehouse)} · ${goods(s.lines)} · ${esc(s.actor)}${costLink(s)} · ${shipmentNotes(s)}${usedList(s)}</li>`;

    const shipForm = () => {
      const values = failed.form === 'ship' ? failed.values : { warehouse: next.length > 0 ? shipWarehouse.id : '', on: today, submit_key: '' };
      const line = (l) => `<tr><td data-label="품목">${esc(l.item_name)}</td><td class="num" data-label="남은 수량">${num(l.remaining)}${esc(l.unit)}</td>
<td data-label="창고별 재고">${warehouses.map((w) => `${esc(w.name)} ${num(stock.get(l.item_id)?.[w.id] ?? 0)}`).join('<br>')}</td>
<td data-label="보낼 수량"><input type="number" name="qty_${l.line_no}" value="${esc(failed.form === 'ship' ? failed.qtys[l.line_no] : '')}" min="0" max="${l.remaining}" step="1" aria-label="${esc(l.item_name)} 보낼 수량"></td></tr>`;
      const nextList = (n) => {
        const l = order.lines.find((x) => x.item_id === n.item_id);
        const parked = [n.unknown > 0 ? `만료일을 모르는 것 ${num(n.unknown)}${esc(l.unit)}` : '', n.over > 0 ? `지난 것 ${num(n.over)}${esc(l.unit)}` : ''].filter(Boolean).join(', ');
        return `<p><b>${esc(l.item_name)}</b></p>
${n.lots.length ? `<ol>${n.lots.map((x) => `<li data-next-lot="${x.id}">${expiryText(x)} · ${num(x.left_qty)}${esc(l.unit)} 남음</li>`).join('')}</ol>` : '<p class="meta">보낼 수 있는 것이 없습니다.</p>'}
${parked ? `<p class="meta">출하에서 빠지는 것: ${parked}. <a href="/expiry">곧 만료</a>에서 봅니다.</p>` : ''}`;
      };
      const nextPart = next.length === 0 ? '' : `<h3>나갈 차례</h3>
<p class="meta">${esc(shipWarehouse.name)}, 오늘(${today}) 기준입니다. 다른 창고나 날짜로 보내면 다를 수 있습니다. 먼저 만료되는 것부터 나갑니다.</p>
${next.map(nextList).join('\n')}
`;
      return `<section class="card"><h2>보내기</h2>
${nextPart}<form method="post" action="${base}/shipments">${csrfField(req)}${keyField(values.submit_key)}
<label>창고 <select name="warehouse" required>${choose}${options(warehouses.map((w) => [w.id, w.name]), values.warehouse)}</select></label>
<label>날짜 <input type="date" name="on" value="${esc(values.on)}" min="${order.ordered_on}" max="${today}" required></label>
<table class="cards lines"><thead><tr><th>품목</th><th class="num">남은 수량</th><th>창고별 재고</th><th>보낼 수량</th></tr></thead><tbody>
${order.lines.filter((l) => l.remaining > 0).map(line).join('\n')}
</tbody></table>
<p class="notice">확정하면 재고가 줄어들고, 고치거나 지울 수 없습니다. 잘못 눌렀으면 출하 전체를 취소합니다. 한 품목이라도 모자라면 모두 나가지 않습니다.</p>
<button class="primary">출하 확정</button></form></section>`;
    };

    const endForm = () => {
      const [how, title, about] = order.lines.some((l) => l.shipped > 0)
        ? ['close', '나머지 마무리', '남은 수량을 보내지 않고 주문을 끝냅니다. 보낸 것은 그대로 남습니다.']
        : ['cancel', '주문 취소', '아직 보낸 것이 없는 주문을 취소합니다.'];
      return `<details class="card"${failed.form === 'end' ? ' open' : ''}><summary>${title}</summary>
<p class="meta">${about} 끝낸 주문은 다시 열 수 없습니다.</p>
<form method="post" action="${base}/${how}">${csrfField(req)}
<label>이유 <input name="reason" value="${esc(failed.form === 'end' ? failed.reason : '')}" maxlength="${NOTE_MAX}" required></label>
<button class="btn danger">${title}</button></form></details>`;
    };

    return layout(req, {
      title: order.order_no, active: 'orders',
      body: `<p class="meta"><a href="/orders">주문</a></p>
<h1>${esc(order.order_no)} ${statusTag(order.status)}</h1>
${errorLine(error)}
${quote ? quoteLine() : ''}
<section class="card"><dl class="fields"><dt>거래처</dt><dd>${esc(order.partner_name)}</dd><dt>주문 날짜</dt><dd>${order.ordered_on}</dd><dt>넣은 사람</dt><dd>${esc(order.creator)}</dd>
${open ? '' : `<dt>끝난 때</dt><dd>${fmtDate(order.closed_at)}</dd>`}${order.close_reason ? `<dt>이유</dt><dd>${esc(order.close_reason)}</dd>` : ''}</dl></section>
<table class="cards"><thead><tr><th>품목</th><th>단위</th><th class="num">주문 수량</th><th class="num">보낸 수량</th><th class="num">남은 수량</th><th class="num">지금 재고</th>${priced ? '<th class="num">단가</th><th class="num">금액</th>' : ''}</tr></thead><tbody>
${order.lines.map(row).join('\n')}
</tbody></table>
${priced ? `<p>주문 금액 <b>${num(order.lines.reduce((sum, l) => sum + l.unit_price * l.qty, 0))}원</b></p>${NO_TAX}` : ''}
<p class="meta">지금 재고는 모든 창고를 합한 수량입니다. 이 주문 몫으로 잡아 둔 것이 아닙니다. 보낸 수량에는 취소된 출하가 들어 있지 않고, 반품받은 것은 그대로 들어 있습니다.</p>
<section class="card"><h2>출하 기록</h2>
${order.shipments.length ? `<ul class="ships">${order.shipments.map(shipment).join('\n')}</ul>` : '<p class="meta">아직 보낸 것이 없습니다.</p>'}</section>
${open && canShip(req.user) ? shipForm() : ''}
${open && canManageOrders(req.user) ? endForm() : ''}`,
    });
  }

  r.get('/orders/:id', async (req, res) => {
    if (!await findOrder(pool, req.params.id)) return notFound(req, res);
    res.send(await orderPage(req, req.params.id));
  });

  r.post('/orders/:id/shipments', async (req, res) => {
    const order = await findOrder(pool, req.params.id);
    if (!order) return notFound(req, res);
    if (!await allowed(req, res, canShip, { action: 'shipment.confirm', resourceType: 'shipment', detail: { order_id: Number(order.id) } })) return;
    const values = pick(req.body, ['warehouse', 'on', 'submit_key']);
    const qtys = Object.fromEntries(order.lines.map((l) => [l.line_no, pick(req.body, [`qty_${l.line_no}`])[`qty_${l.line_no}`]]));
    await run(res, () => confirmShipment(pool, { orderId: order.id, values, qtys, req }), () => `/orders/${order.id}`,
      (e) => orderPage(req, order.id, { error: e.message, failed: { form: 'ship', qtys, values: { ...values, submit_key: e.newKey ? '' : values.submit_key } } }));
  });

  // 출하 취소. 막히면 주문 화면에 까닭을 보여 준다. 반품은 routes/returns.js 에 있다.
  r.post('/shipments/:id/cancel', async (req, res) => {
    const shipment = await findShipment(pool, req.params.id);
    if (!shipment) return notFound(req, res);
    if (!await allowed(req, res, canShip, { action: 'shipment.cancel', resourceType: 'shipment', resourceId: shipment.id })) return;
    const { reason } = pick(req.body, ['reason']);
    await run(res, () => cancelShipment(pool, { shipmentId: shipment.id, reason, req }), () => `/orders/${shipment.order_id}#shipment-${shipment.id}`,
      (e) => orderPage(req, shipment.order_id, { error: e.message, failed: { form: 'unship', shipmentId: shipment.id, reason } }));
  });

  for (const how of ['close', 'cancel']) {
    r.post(`/orders/:id/${how}`, async (req, res) => {
      const order = await findOrder(pool, req.params.id);
      if (!order) return notFound(req, res);
      if (!await allowed(req, res, canManageOrders, { action: `order.${how}`, resourceType: 'sales_order', resourceId: order.id })) return;
      const { reason } = pick(req.body, ['reason']);
      await run(res, () => endOrder(pool, how, { orderId: order.id, reason, req }), () => `/orders/${order.id}`,
        (e) => orderPage(req, order.id, { error: e.message, failed: { form: 'end', reason } }));
    });
  }

  return r;
}
