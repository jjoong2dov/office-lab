// 발주와 입고 화면. 보는 것은 로그인한 직원 모두, 받고 취소하고 마무리하는 것은 재고 담당(canReceive). 발주를 올리는 것은 결재 화면이다.
// 단가와 금액은 원가라서 canSeeCost 일 때만 읽고 그린다. 응답 순서: 404(없는 번호) → 403 → 400 → 409. 거부(403)는 기록한다.
import crypto from 'node:crypto';
import express from 'express';
import { docsByIds } from '../approval-boxes.js';
import { requireLogin } from '../auth.js';
import { record } from '../audit.js';
import { ClosedMonthError } from '../db.js';
import { listWarehouses } from '../items.js';
import { isKey } from '../orders.js';
import { canReadApproval, canReceive, canSeeCost } from '../policy.js';
import {
  PO_STATUS, PurchaseError, cancelReceipt, closePurchase, confirmReceipt, findPurchase, findReceipt, listPurchases, purchaseFormId,
} from '../purchase.js';
import { canCancelReceipt, lastReceiptCancelDay } from '../return-rules.js';
import { NOTE_MAX, QTY_MAX, StockError, todayInSeoul } from '../stock.js';
import { layout, esc, csrfField, fmtDate, notFound } from '../views.js';

// 요청에서 쓰는 칸만, 글자 하나인 것만 읽는다.
const pick = (from, fields) => Object.fromEntries(fields.map((k) => [k, typeof from?.[k] === 'string' ? from[k] : '']));
const RECEIPT_FIELDS = ['warehouse', 'on', 'qty', 'damaged', 'note', 'expires_on', 'submit_key'];

const num = (n) => n.toLocaleString('ko-KR');
const errorLine = (error) => (error ? `<p class="error" role="alert">${esc(error)}</p>` : '');
const TAG_STYLE = { open: ' amber', done: '', closed: ' gray' };
const statusTag = (status) => `<span class="tag${TAG_STYLE[status]}">${PO_STATUS[status]}</span>`;
const numbers = (p) => `data-ordered="${p.qty}" data-received="${p.received}" data-remaining="${p.remaining}"`;

export function purchaseRoutes(pool) {
  const r = express.Router();
  r.use(['/purchases', '/receipts'], requireLogin);

  // 재고 담당이 아니면 거부를 기록하고 403 으로 답한다. 해도 되면 true.
  async function allowed(req, res, denied) {
    if (canReceive(req.user)) return true;
    await record(pool, req, { ...denied, result: 'denied' });
    res.status(403).send(layout(req, {
      title: '할 수 없음', active: 'purchases',
      body: '<div class="empty"><h1>할 수 없습니다</h1><p>입고·입고 취소·나머지 마무리는 재고 담당만 할 수 있습니다.</p><p><a href="/purchases">발주로</a></p></div>',
    }));
    return false;
  }

  // work 를 하고 to 로 보낸다. 업무 오류면 page(오류) 를 그 응답 코드로 보여 준다.
  async function run(res, work, to, page) {
    try {
      await work();
    } catch (e) {
      if (!(e instanceof PurchaseError || e instanceof StockError || e instanceof ClosedMonthError)) throw e;
      return res.status(e.status).send(await page(e));
    }
    return res.redirect(to);
  }

  // ── 목록 ───────────────────────────────────
  r.get('/purchases', async (req, res) => {
    const status = typeof req.query.status === 'string' && Object.hasOwn(PO_STATUS, req.query.status) ? req.query.status : null;
    const [purchases, formId] = await Promise.all([listPurchases(pool, status), purchaseFormId(pool)]);
    const tab = (value, label) => `<a class="btn${value === status ? '' : ' ghost'}" href="/purchases${value ? `?status=${value}` : ''}"${value === status ? ' aria-current="page"' : ''}>${label}</a>`;
    const cell = (label, n, unit) => `<td class="num" data-label="${label}">${num(n)}${esc(unit)}</td>`;
    const row = (p) => `<tr data-po="${esc(p.po_no)}" ${numbers(p)}><td class="doc-no" data-label="번호"><a href="/purchases/${p.id}">${esc(p.po_no)}</a></td><td data-label="거래처">${esc(p.partner_name)}</td><td data-label="품목">${esc(p.item_name)}</td><td class="day" data-label="날짜">${p.ordered_on}</td><td data-label="상태">${statusTag(p.status)}</td>${cell('주문 수량', p.qty, p.unit)}${cell('받은 수량', p.received, p.unit)}<td class="num" data-label="남은 수량">${p.status === 'closed' ? `<span class="meta">${num(p.remaining)}${esc(p.unit)} 안 받고 끝냄</span>` : `<b>${num(p.remaining)}</b>${esc(p.unit)}`}</td></tr>`;
    res.send(layout(req, {
      title: '발주', active: 'purchases',
      body: `<div class="bar"><h1>발주</h1>${formId ? `<a class="btn" href="/approvals/new?form=${formId}">발주 요청</a>` : ''}</div>
<p class="meta">결재가 모두 끝난 발주만 나옵니다. 재고는 물건을 받아 입고를 확정할 때 늘어납니다.</p>
<div class="row tabs">${tab(null, '모두')}${Object.entries(PO_STATUS).map(([k, label]) => tab(k, label)).join('')}</div>
${purchases.length ? `<table class="cards"><thead><tr><th>번호</th><th>거래처</th><th>품목</th><th>날짜</th><th>상태</th><th class="num">주문 수량</th><th class="num">받은 수량</th><th class="num">남은 수량</th></tr></thead><tbody>
${purchases.map(row).join('\n')}
</tbody></table>` : '<div class="card"><p class="meta">발주가 없습니다.</p></div>'}`,
    }));
  });

  // ── 한 발주 ─────────────────────────────────
  // failed 는 막힌 일의 { form: 'receive'|'cancel'|'close', values, reason, receiptId }. 적던 것을 그대로 보여 준다.
  async function purchasePage(req, id, { error = '', failed = {} } = {}) {
    const seesCost = canSeeCost(req.user);
    const [p, warehouses, today] = await Promise.all([findPurchase(pool, id, { withCost: seesCost }), listWarehouses(pool), todayInSeoul(pool)]);
    const [doc] = p.doc_id === null ? [] : await docsByIds(pool, [p.doc_id]);
    const base = `/purchases/${p.id}`;
    const can = canReceive(req.user);
    const open = p.status === 'open';
    const amount = (n) => `${num(n)}${esc(p.unit)}`;
    // 결재 문서를 읽을 수 없는 사람에게는 번호만 보인다.
    const docLine = !doc ? '<span class="meta">없음 (처음 자료)</span>'
      : canReadApproval(req.user, doc) ? `<a href="/approvals/${doc.id}">${esc(doc.doc_no)}</a>` : esc(doc.doc_no);

    const cancelForm = (x) => {
      if (!canCancelReceipt({ receivedOn: x.received_on, today })) return `<br><span class="meta">입고 취소는 ${lastReceiptCancelDay(x.received_on)} 까지였습니다.</span>`;
      const mine = failed.form === 'cancel' && failed.receiptId === x.id;
      return `<details${mine ? ' open' : ''}><summary>입고 취소</summary>
<p class="meta">잘못 적었을 때 이 입고 전체를 취소합니다. 받은 날의 재고에서 빠지고, 되돌릴 수 없습니다.</p>
<form method="post" action="/receipts/${x.id}/cancel">${csrfField(req)}
<label>이유 <input name="reason" value="${esc(mine ? failed.reason : '')}" maxlength="${NOTE_MAX}" required></label>
<button class="btn danger">입고 취소</button></form></details>`;
    };
    const receipt = (x) => {
      const cancelled = x.cancel_reason !== null;
      const damaged = x.damaged_qty > 0 ? ` · 상해서 돌려보냄 ${amount(x.damaged_qty)}` : '';
      const after = cancelled
        ? `<br><span class="tag gray">취소됨</span> <span class="meta">${x.cancelled_on} · ${esc(x.canceller)} · 이유: ${esc(x.cancel_reason)}</span>`
        : can ? cancelForm(x) : '';
      return `<li id="receipt-${x.id}" data-receipt="${x.id}">${x.received_on} · ${esc(x.warehouse)} · 받음 ${amount(x.qty)}${x.expires_on ? ` · 만료일 ${x.expires_on}` : ''}${damaged} · ${esc(x.actor)}${x.note ? `<br>메모: ${esc(x.note)}` : ''}${after}</li>`;
    };

    const receiveForm = () => {
      const v = failed.form === 'receive' ? failed.values : { warehouse: '', on: today, qty: '', damaged: '', note: '', expires_on: '', submit_key: '' };
      const options = warehouses.map((w) => `<option value="${w.id}"${w.id === v.warehouse ? ' selected' : ''}>${esc(w.name)}</option>`).join('');
      return `<section class="card"><h2>입고</h2>
<form method="post" action="${base}/receipts">${csrfField(req)}<input type="hidden" name="submit_key" value="${esc(isKey(v.submit_key) ? v.submit_key : crypto.randomUUID())}" autocomplete="off">
<label>창고 <select name="warehouse" required><option value="">골라 주세요</option>${options}</select></label>
<label>날짜 <input type="date" name="on" value="${esc(v.on)}" min="${p.ordered_on}" max="${today}" required></label>
<label>받은 수량 <small>(${esc(p.unit)}, 남은 수량 ${num(p.remaining)}까지)</small> <input type="number" name="qty" value="${esc(v.qty)}" min="0" max="${p.remaining}" step="1" placeholder="0"></label>
<label>상해서 돌려보낸 수량 <small>(받은 수량에 넣지 않습니다)</small> <input type="number" name="damaged" value="${esc(v.damaged)}" min="0" max="${QTY_MAX}" step="1" placeholder="0"></label>
${p.tracks_expiry ? `<label>만료일 <small>(상자에 적힌 날짜. 받은 수량이 있으면 꼭 적습니다)</small> <input type="date" name="expires_on" value="${esc(v.expires_on)}"></label>
<p class="meta">나중에 고칠 수 없습니다. 만료일이 다른 상자가 섞여 있으면 만료일마다 나눠서 입고합니다.</p>
` : ''}<label>메모 <input name="note" value="${esc(v.note)}" maxlength="${NOTE_MAX}" placeholder="상한 것이 있으면 꼭"></label>
<p class="notice">확정하면 받은 수량만큼 재고가 늘고, 고치거나 지울 수 없습니다. 남은 수량보다 더 온 것은 적지 말고 돌려보냅니다. 상한 것은 다시 받아야 하므로 남은 수량이 줄지 않습니다.</p>
<button class="primary">입고 확정</button></form></section>`;
    };
    const closeForm = () => `<details class="card"${failed.form === 'close' ? ' open' : ''}><summary>나머지 마무리</summary>
<p class="meta">남은 ${amount(p.remaining)}이(가) 더 오지 않을 때 발주를 끝냅니다. 받은 것은 그대로 남고, 끝낸 발주는 다시 열 수 없습니다.</p>
<form method="post" action="${base}/close">${csrfField(req)}
<label>이유 <input name="reason" value="${esc(failed.form === 'close' ? failed.reason : '')}" maxlength="${NOTE_MAX}" required></label>
<button class="btn danger">나머지 마무리</button></form></details>`;

    return layout(req, {
      title: p.po_no, active: 'purchases',
      body: `<p class="meta"><a href="/purchases">발주</a></p>
<h1>${esc(p.po_no)} ${statusTag(p.status)}</h1>
${errorLine(error)}
<table class="cards"><thead><tr><th>품목</th><th class="num">주문 수량</th><th class="num">받은 수량</th><th class="num">남은 수량</th></tr></thead><tbody>
<tr ${numbers(p)}><td data-label="품목"><a href="/stock/${p.item_id}">${esc(p.item_name)}</a> <span class="meta">${esc(p.item_code)}</span></td><td class="num" data-label="주문 수량">${amount(p.qty)}</td><td class="num" data-label="받은 수량">${amount(p.received)}</td><td class="num" data-label="남은 수량"><b>${amount(p.remaining)}</b></td></tr>
</tbody></table>
<section class="card"><dl class="fields"><dt>거래처</dt><dd>${esc(p.partner_name)}</dd><dt>발주 날짜</dt><dd>${p.ordered_on}</dd><dt>들어올 날</dt><dd><a href="/arrivals/${p.id}">들어올 날과 기다리는 주문</a></dd><dt>결재 문서</dt><dd>${docLine}</dd>${p.requester ? `<dt>올린 사람</dt><dd>${esc(p.requester)}</dd>` : ''}
${seesCost ? `<dt>단가</dt><dd>${num(p.unit_price)}원</dd><dt>금액</dt><dd>${num(p.unit_price * p.qty)}원 <span class="meta">세금은 넣지 않은 금액입니다.</span></dd>` : '<dt>단가와 금액</dt><dd><span class="meta">볼 권한이 없습니다</span></dd>'}
${open ? '' : `<dt>끝난 때</dt><dd>${fmtDate(p.closed_at)}</dd>`}${p.close_reason ? `<dt>마무리한 이유</dt><dd>${esc(p.close_reason)} <span class="meta">${esc(p.closer)}</span></dd>` : ''}</dl></section>
<section class="card"><h2>입고 기록</h2>
${p.receipts.length ? `<ul class="ships">${p.receipts.map(receipt).join('\n')}</ul>` : '<p class="meta">아직 받은 것이 없습니다.</p>'}</section>
${open && can ? receiveForm() + closeForm() : ''}`,
    });
  }

  r.get('/purchases/:id', async (req, res) => {
    if (!await findPurchase(pool, req.params.id)) return notFound(req, res);
    res.send(await purchasePage(req, req.params.id));
  });

  r.post('/purchases/:id/receipts', async (req, res) => {
    const purchase = await findPurchase(pool, req.params.id);
    if (!purchase) return notFound(req, res);
    if (!await allowed(req, res, { action: 'receipt.confirm', resourceType: 'receipt', detail: { purchase_order_id: Number(purchase.id) } })) return;
    const values = pick(req.body, RECEIPT_FIELDS);
    await run(res, () => confirmReceipt(pool, { purchaseId: purchase.id, values, req }), `/purchases/${purchase.id}`,
      (e) => purchasePage(req, purchase.id, { error: e.message, failed: { form: 'receive', values: { ...values, submit_key: e.newKey ? '' : values.submit_key } } }));
  });

  r.post('/purchases/:id/close', async (req, res) => {
    const purchase = await findPurchase(pool, req.params.id);
    if (!purchase) return notFound(req, res);
    if (!await allowed(req, res, { action: 'purchase.close', resourceType: 'purchase_order', resourceId: purchase.id })) return;
    const { reason } = pick(req.body, ['reason']);
    await run(res, () => closePurchase(pool, { purchaseId: purchase.id, reason, req }), `/purchases/${purchase.id}`,
      (e) => purchasePage(req, purchase.id, { error: e.message, failed: { form: 'close', reason } }));
  });

  r.post('/receipts/:id/cancel', async (req, res) => {
    const receipt = await findReceipt(pool, req.params.id);
    if (!receipt) return notFound(req, res);
    if (!await allowed(req, res, { action: 'receipt.cancel', resourceType: 'receipt', resourceId: receipt.id })) return;
    const { reason } = pick(req.body, ['reason']);
    const to = `/purchases/${receipt.purchase_order_id}`;
    await run(res, () => cancelReceipt(pool, { receipt, reason, req }), `${to}#receipt-${receipt.id}`,
      (e) => purchasePage(req, receipt.purchase_order_id, { error: e.message, failed: { form: 'cancel', receiptId: receipt.id, reason } }));
  });

  return r;
}
