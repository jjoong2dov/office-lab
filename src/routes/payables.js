// 줄 돈 화면: 공급처의 명세서와 지급. 보는 것은 canReadPayables, 적는 것은 지급 담당(canManagePayables), 승인은 canApprovePayment.
// 응답 순서: 403 → 404 → 400 → 409. 적으려다 거부된 것은 기록한다. 이 앱은 돈을 보내지 않는다.
// 발주 단가는 원가라서 보이지 않는다. 견주는 데 필요한 합한 금액만 보인다.
import crypto from 'node:crypto';
import express from 'express';
import { listPaymentWarnings } from '../account-changes.js';
import { requireLogin } from '../auth.js';
import { record } from '../audit.js';
import { listPartners } from '../items.js';
import { isKey } from '../orders.js';
import {
  BANK_REF_MAX, BILL_AMOUNT_MAX, BILL_NO_MAX, PAYOUT_STATUS, PAY_APPROVAL_MIN, PayableError, TEXT_MAX,
  acceptBill, approvePayout, billableReceipts, findBill, findPayout, finishPayout, listBills, reduceBill, requestPayout, stopPayout, submitBill,
} from '../payables.js';
import { canApprovePayment, canManagePayables, canReadPayables, canSeeAccountChanges, canStopPayment } from '../policy.js';
import { todayInSeoul } from '../stock.js';
import { layout, esc, csrfField, fmtDate, notFound } from '../views.js';

const FIELDS = ['submit_key', 'partner', 'bill_no', 'billed_on', 'supply', 'tax', 'due_on', 'memo'];
// 요청에서 쓰는 칸만, 글자 하나인 것만 읽는다.
const pick = (from, fields) => Object.fromEntries(fields.map((k) => [k, typeof from?.[k] === 'string' ? from[k] : '']));
// 여러 개 올 수 있는 칸. 하나만 오면 글자, 여럿이면 배열로 온다.
const many = (v) => [v ?? []].flat().filter((x) => typeof x === 'string');
const won = (n) => `${BigInt(n).toLocaleString('ko-KR')}원`;
const num = (n) => n.toLocaleString('ko-KR');
const errorLine = (error) => (error ? `<p class="error" role="alert">${esc(error)}</p>` : '');
const keyField = (key) => `<input type="hidden" name="submit_key" value="${esc(isKey(key) ? key : crypto.randomUUID())}" autocomplete="off">`;

const NOT_SENDING = '이 앱은 돈을 보내지 않습니다. 이체는 사람이 은행에서 하고, 보낸 결과를 여기에 적습니다.';
const PAYOUT_TAGS = { requested: ' amber', approved: ' amber', done: '', stopped: ' gray' };
const lateTag = (b) => (b.daysLate > 0 ? ` <span class="tag red">${b.daysLate}일 지남</span>` : '');
const gapTag = (b) => (b.gap === 0n ? '<span class="tag">맞음</span>' : b.blocked ? '<span class="tag red">차이 있음</span>' : '<span class="tag gray">차이 있음 · 확인함</span>');

export function payableRoutes(pool) {
  const r = express.Router();
  r.use('/bills', requireLogin);

  const refuse = (req, res, text) => {
    res.status(403).send(layout(req, {
      title: '할 수 없습니다', active: 'bills',
      body: `<div class="empty"><h1>할 수 없습니다</h1><p>${text}</p><p><a href="${canReadPayables(req.user) ? '/bills">줄 돈으로' : '/">홈으로'}</a></p></div>`,
    }));
    return false;
  };
  const canRead = (req, res) => canReadPayables(req.user) || refuse(req, res, '줄 돈은 지급 담당과 지급 승인자, 원가 담당만 볼 수 있습니다.');
  // allowed 가 아니면 거부를 기록하고 403 으로 답한다. 주소의 번호가 숫자가 아니면 비워 둔다.
  async function permit(req, res, allowed, { action, resourceType, text }) {
    if (allowed) return true;
    const id = /^\d{1,15}$/.test(req.params.id ?? '') ? req.params.id : null;
    await record(pool, req, { action, resourceType, resourceId: id, result: 'denied' });
    return refuse(req, res, text);
  }
  const PAYER_ONLY = '명세서와 지급은 지급 담당만 적을 수 있습니다.';

  // ── 목록 ───────────────────────────────────
  r.get('/bills', async (req, res) => {
    if (!canRead(req, res)) return;
    const { bills, totalLeft, totalUnsent } = await listBills(pool);
    const state = (b) => [
      b.waiting > 0 ? `<span class="tag amber">승인 기다림 ${b.waiting}건</span>` : '', b.to_send > 0 ? `<span class="tag amber">이체할 것 ${b.to_send}건</span>` : '',
      b.unsent <= 0n ? '<span class="tag">다 보냄</span>' : '',
    ].filter(Boolean).join(' ') || '<span class="meta">요청한 지급 없음</span>';
    const row = (b) => `<tr data-bill="${b.id}" data-left="${b.left}" data-diff="${b.gap !== 0n}"><td class="day" data-label="줄 날">${b.due_on}${lateTag(b)}</td><td data-label="공급처">${esc(b.partner_name)}</td><td class="reason" data-label="명세서"><a href="/bills/${b.id}">${esc(b.bill_no)}</a>${b.has_similar ? '<br><span class="tag amber">비슷한 명세서</span>' : ''}</td><td data-label="받은 것과">${gapTag(b)}</td><td class="num" data-label="줄 돈">${won(b.payable)}</td><td class="num" data-label="남은 금액"><b>${won(b.left)}</b></td><td class="num" data-label="아직 안 보낸 돈">${won(b.unsent)}</td><td data-label="지급">${state(b)}</td></tr>`;
    res.send(layout(req, {
      title: '줄 돈', active: 'bills',
      body: `<div class="bar"><h1>줄 돈</h1>${canManagePayables(req.user) ? '<a class="btn" href="/bills/new">명세서 적기</a>' : ''}</div>
<p class="notice">${NOT_SENDING}</p>
<section class="card"><dl class="fields"><dt>남은 금액</dt><dd><b data-total-left="${totalLeft}">${won(totalLeft)}</b> <span class="meta">줄 돈에서 요청·승인·완료한 지급을 뺀 것</span></dd>
<dt>아직 안 보낸 돈</dt><dd><b data-total-unsent="${totalUnsent}">${won(totalUnsent)}</b> <span class="meta">요청하거나 승인했어도 은행에서 보내지 않은 것까지. 줄 날이 지났는지는 이것으로 봅니다.</span></dd></dl></section>
${bills.length === 0 ? '<div class="card"><p class="meta">적은 명세서가 없습니다.</p></div>' : `<table class="cards"><thead><tr><th>줄 날</th><th>공급처</th><th>명세서</th><th>받은 것과</th><th class="num">줄 돈</th><th class="num">남은 금액</th><th class="num">아직 안 보낸 돈</th><th>지급</th></tr></thead><tbody>
${bills.map(row).join('\n')}
</tbody></table>`}
<p class="meta">사내 확인용입니다. 세금 신고에 쓰는 값이 아닙니다.</p>`,
    }));
  });

  // ── 명세서 적기 ────────────────────────────────
  // values.receipts 는 고른 입고의 번호들. same 은 같은 번호로 이미 적은 명세서다.
  async function newPage(req, values, { error = '', same = null } = {}) {
    const suppliers = (await listPartners(pool)).filter((p) => p.kind !== 'customer');
    const partner = suppliers.find((p) => p.id === values.partner) ?? null;
    const today = await todayInSeoul(pool);
    const options = suppliers.map((p) => `<option value="${p.id}"${p.id === partner?.id ? ' selected' : ''}>${esc(p.name)}${p.stopped_at ? ' - 사용 중지' : ''}</option>`).join('');
    const receipts = partner ? await billableReceipts(pool, partner.id) : [];
    const box = (x) => `<label class="check"><input type="checkbox" name="receipt" value="${x.id}"${values.receipts.includes(x.id) ? ' checked' : ''}> ${x.received_on} ${esc(x.item_name)} · 받음 ${num(x.qty)}${esc(x.unit)}${x.damaged_qty > 0 ? ` · 돌려보냄 ${num(x.damaged_qty)}${esc(x.unit)}` : ''} (${esc(x.po_no)}, 입고 ${x.id}번)</label>`;
    const form = !partner ? '' : `<form class="card" method="post" action="/bills">${csrfField(req)}${keyField(values.submit_key)}<input type="hidden" name="partner" value="${partner.id}">
<h2>${esc(partner.name)}의 명세서</h2>
<label>명세서 번호 <small>(종이에 적힌 그대로)</small> <input name="bill_no" value="${esc(values.bill_no)}" maxlength="${BILL_NO_MAX}" required></label>
<label>날짜 <input type="date" name="billed_on" value="${esc(values.billed_on)}" max="${today}" required></label>
<label>공급가액 <small>(원, 세금 전)</small> <input type="number" name="supply" value="${esc(values.supply)}" min="1" max="${BILL_AMOUNT_MAX}" step="1" required></label>
<label>부가세 <small>(원, 없으면 0)</small> <input type="number" name="tax" value="${esc(values.tax)}" min="0" max="${BILL_AMOUNT_MAX}" step="1" required></label>
<label>줄 날 <input type="date" name="due_on" value="${esc(values.due_on)}" required></label>
<label>메모 <small>(없어도 됩니다)</small> <input name="memo" value="${esc(values.memo)}" maxlength="${TEXT_MAX}"></label>
<p><b>어느 입고의 값인가</b> <span class="meta">다른 명세서에 들어 있거나 취소한 입고는 나오지 않습니다.</span></p>
${receipts.length ? `<div class="picks">${receipts.map(box).join('\n')}</div>` : '<p class="meta">고를 수 있는 입고가 없습니다. 이대로 저장하면 받은 것 없이 온 명세서라 <b>차이 있음</b>이 됩니다.</p>'}
<p class="notice">받은 것과 달라도 금액을 고쳐 적지 마세요. 종이에 적힌 그대로 적으면 앱이 차이를 보여 줍니다. 저장한 다음에는 고치거나 지울 수 없습니다.</p>
<button class="primary">저장</button></form>`;
    return layout(req, {
      title: '명세서 적기', active: 'bills',
      body: `<p class="meta"><a href="/bills">줄 돈</a></p>
<h1>명세서 적기</h1>
${errorLine(error)}
${same ? sameBill(same) : ''}
<form class="card" method="get" action="/bills/new"><label>공급처 <select name="partner" required><option value="">골라 주세요</option>${options}</select></label>
<button class="btn ghost">${partner ? '공급처 바꾸기' : '이 공급처의 명세서 적기'}</button></form>
${form}`,
    });
  }
  // 같은 번호로 또 적었을 때: 이미 적은 명세서와 지급 이력, 남은 금액
  const sameBill = (b) => `<section class="card"><h2>이미 적은 명세서 <a href="/bills/${b.id}">${esc(b.bill_no)}</a></h2>
<dl class="fields"><dt>공급처</dt><dd>${esc(b.partner_name)}</dd><dt>날짜</dt><dd>${b.billed_on}</dd><dt>명세서 합계</dt><dd>${won(b.total)}</dd>
<dt>줄 돈</dt><dd>${won(b.payable)}</dd><dt>남은 금액</dt><dd><b data-left="${b.left}">${won(b.left)}</b></dd><dt>아직 안 보낸 돈</dt><dd>${won(b.unsent)}</dd></dl>
<h2>지급 이력</h2>${payoutTable(b.payouts)}</section>`;

  r.get('/bills/new', async (req, res) => {
    if (!canManagePayables(req.user)) {
      refuse(req, res, PAYER_ONLY);
      return;
    }
    const { partner } = pick(req.query, ['partner']);
    res.send(await newPage(req, { ...pick({}, FIELDS), partner, billed_on: await todayInSeoul(pool), receipts: [] }));
  });

  r.post('/bills', async (req, res) => {
    if (!await permit(req, res, canManagePayables(req.user), { action: 'bill.create', resourceType: 'bill', text: PAYER_ONLY })) return;
    const values = { ...pick(req.body, FIELDS), receipts: many(req.body?.receipt) };
    let id;
    try {
      id = await submitBill(pool, { values, req });
    } catch (e) {
      if (!(e instanceof PayableError)) throw e;
      const same = e.billId === null ? null : await findBill(pool, e.billId);
      res.status(e.status).send(await newPage(req, { ...values, submit_key: e.fresh ? '' : values.submit_key }, { error: e.message, same }));
      return;
    }
    res.redirect(`/bills/${id}`);
  });

  // ── 하나 ───────────────────────────────────
  // actions(p) 는 그 지급에 할 수 있는 일의 폼. 없으면 이력만 보인다.
  function payoutTable(payouts, actions = null) {
    if (payouts.length === 0) return '<p class="meta">요청한 지급이 없습니다.</p>';
    const approval = (p) => (p.approver ? `${esc(p.approver)}<br><span class="meta">${fmtDate(p.approved_at)}</span>` : p.approved_at ? '<span class="meta">금액이 작아 요청과 함께</span>' : '');
    const sent = (p) => (p.status === 'done' ? `${p.sent_on}${p.early ? ' <span class="tag red">승인보다 먼저 보냄</span>' : ''}<br>확인 번호 ${esc(p.bank_ref)}<br><span class="meta">${p.booked_on}에 ${esc(p.sender)}이(가) 적음</span>` : p.stop_reason ? `<span class="meta">그만둔 이유: ${esc(p.stop_reason)}</span>` : '');
    const row = (p) => `<tr id="payout-${p.id}" data-payout="${p.id}" data-status="${p.status}"><td data-label="번호">${p.id}</td><td class="num" data-label="금액">${won(p.amount)}</td><td data-label="상태"><span class="tag${PAYOUT_TAGS[p.status]}">${PAYOUT_STATUS[p.status]}</span></td><td data-label="요청">${esc(p.requester)}<br><span class="meta">${fmtDate(p.requested_at)}</span></td><td data-label="승인">${approval(p)}</td><td class="reason" data-label="보낸 결과">${sent(p)}</td>${actions ? `<td data-label="할 일">${actions(p)}</td>` : ''}</tr>`;
    return `<table class="cards"><thead><tr><th>번호</th><th class="num">금액</th><th>상태</th><th>요청</th><th>승인</th><th>보낸 결과</th>${actions ? '<th>할 일</th>' : ''}</tr></thead><tbody>
${payouts.map(row).join('\n')}
</tbody></table>`;
  }

  // 계좌가 바뀌었다는 연락 가운데 지급 앞에 알릴 것 (95편). 지급을 막지는 않는다. 요청을 볼 수 없는 사람에게도 알리되 주소는 잇지 않는다.
  function accountWarning(req, c) {
    const text = c.state === 'denied'
      ? `이 거래처가 계좌를 바꾼 적 없다고 했습니다 (${c.came_on}에 온 연락). 바뀐 계좌로 보내지 말고 멈추세요. 이미 보냈다면 바로 은행과 경찰(112)에 알리세요.`
      : `계좌가 바뀌었다는 연락(${c.came_on})이 아직 확인되지 않았습니다. 전부터 알던 연락처로 확인하기 전에는 바뀐 계좌로 보내지 마세요.`;
    return `<p class="error" role="alert" data-account-warn="${c.id}"><b>${text}</b>${canSeeAccountChanges(req.user) ? ` <a href="/account-changes/${c.id}">계좌 변경 확인</a>` : ''}</p>\n`;
  }

  // failed 는 막힌 일의 { form, id, values }. 적던 것을 그대로 보여 준다. id 는 지급에 한 일일 때 그 지급의 번호다.
  async function billPage(req, b, { error = '', failed = {} } = {}) {
    const manage = canManagePayables(req.user);
    const today = await todayInSeoul(pool);
    const warnings = await listPaymentWarnings(pool, b.partner_id);
    const typed = (form, id = null) => (failed.form === form && (failed.id ?? null) === id ? failed.values : {});
    const left = BigInt(b.left);
    const inUse = BigInt(b.payable) - left;
    const reduced = BigInt(b.total) - BigInt(b.payable);
    const amount = (n, x) => `${num(n)}${esc(x.unit)}`;
    const receipt = (x) => `<tr><td data-label="입고">${x.received_on} <span class="meta">${x.id}번</span></td><td data-label="발주"><a href="/purchases/${x.purchase_id}">${esc(x.po_no)}</a></td><td data-label="품목">${esc(x.item_name)}</td><td class="num" data-label="발주 수량">${amount(x.ordered, x)}</td><td class="num" data-label="받은 수량"><b>${amount(x.qty, x)}</b></td><td class="num" data-label="돌려보낸 수량">${amount(x.damaged_qty, x)}${x.note ? `<br><span class="meta">${esc(x.note)}</span>` : ''}</td></tr>`;
    const note = (n) => `<li>${n.kind === 'reduce' ? `<b>감액 합의 ${won(n.amount)}</b>` : '<b>그대로 인정</b>'} · ${esc(n.note)}<br><span class="meta">${esc(n.creator)} ${fmtDate(n.created_at)}</span></li>`;

    const actions = (p) => {
      const forms = [];
      if (p.status === 'requested') {
        if (canApprovePayment(req.user, p)) forms.push(`<form method="post" action="/bills/payments/${p.id}/approve">${csrfField(req)}<button class="btn">승인</button></form>`);
        else forms.push('<p class="meta">요청한 사람이 아닌 지급 승인자가 승인해야 합니다.</p>');
      }
      if (p.status === 'approved' && manage) {
        const v = typed('done', p.id);
        forms.push(`<details${failed.form === 'done' && failed.id === p.id ? ' open' : ''}><summary>이체 결과 적기</summary><form method="post" action="/bills/payments/${p.id}/done">${csrfField(req)}
<label>보낸 날 <input type="date" name="sent_on" value="${esc(v.sent_on ?? '')}" max="${today}" required></label>
<label>은행의 확인 번호 <input name="bank_ref" value="${esc(v.bank_ref ?? '')}" maxlength="${BANK_REF_MAX}" required></label>
<p class="meta">은행에서 이미 보냈을 때만 적습니다. 적은 다음에는 그만둘 수 없습니다. 지난달에 보냈어도 보낸 날은 그대로 적고, 장부에는 오늘(${today}) 들어갑니다.</p>
<button class="btn">보냈다고 적기</button></form></details>`);
      }
      if (['requested', 'approved'].includes(p.status) && canStopPayment(req.user)) {
        forms.push(`<details${failed.form === 'stop' && failed.id === p.id ? ' open' : ''}><summary>그만두기</summary><form method="post" action="/bills/payments/${p.id}/stop">${csrfField(req)}
<label>이유 <input name="reason" value="${esc(typed('stop', p.id).reason ?? '')}" maxlength="${TEXT_MAX}" required></label>
${p.status === 'approved' ? '<p class="meta">은행에서 이미 보냈으면 그만두지 말고 이체 결과를 적어 주세요.</p>' : ''}<button class="btn danger">그만두기</button></form></details>`);
      }
      return forms.join('\n');
    };

    const reduceForm = () => `<details class="card"${failed.form === 'reduce' ? ' open' : ''}><summary>감액 합의</summary>
<form method="post" action="/bills/${b.id}/reduce">${csrfField(req)}<input type="hidden" name="seen" value="${b.left}" autocomplete="off">
<label>줄이는 금액 <small>(원, 세금을 넣은 금액, ${won(left)}까지)</small> <input type="number" name="amount" value="${esc(typed('reduce').amount ?? '')}" min="1" max="${left}" step="1" required></label>
<label>합의한 내용 <small>(누구와 어떻게 합의했는지)</small> <input name="note" value="${esc(typed('reduce').note ?? '')}" maxlength="${TEXT_MAX}" required></label>
<p class="meta">충분히 줄였는지는 앱이 따지지 않습니다. 적은 감액은 되돌릴 수 없습니다.</p>
<button class="primary">감액 적기</button></form></details>`;
    const acceptForm = () => `<details class="card"${failed.form === 'accept' ? ' open' : ''}><summary>그대로 인정</summary>
<form method="post" action="/bills/${b.id}/accept">${csrfField(req)}
<label>이유 <input name="note" value="${esc(typed('accept').note ?? '')}" maxlength="${TEXT_MAX}" required></label>
<p class="meta">차이가 있는 채로 명세서가 맞다고 봅니다. 줄 돈은 줄지 않습니다.</p>
<button class="primary">그대로 인정</button></form></details>`;
    const requestForm = () => `<form class="card" method="post" action="/bills/${b.id}/payments">${csrfField(req)}${keyField(typed('payments').submit_key)}
<h2>지급 요청</h2>
<label>금액 <small>(원, ${won(left)}까지. 나눠서 줄 수 있습니다)</small> <input type="number" name="amount" value="${esc(typed('payments').amount ?? String(left))}" min="1" max="${left}" step="1" required></label>
<p class="meta">이 명세서로 나가는 돈을 모두 합쳐 ${won(PAY_APPROVAL_MIN)} 이상이면 요청한 사람이 아닌 지급 승인자가 승인해야 합니다. 지금까지 ${won(inUse)}입니다. 그보다 작으면 요청과 함께 승인된 것으로 합니다.</p>
<button class="primary">지급 요청</button></form>`;

    return layout(req, {
      title: `명세서 ${b.bill_no}`, active: 'bills',
      body: `${warnings.map((c) => accountWarning(req, c)).join('')}<p class="meta"><a href="/bills">줄 돈</a></p>
<h1>${esc(b.partner_name)} ${esc(b.bill_no)}</h1>
${errorLine(error)}
<p class="notice">${NOT_SENDING} 승인은 이체했다는 뜻이 아닙니다.</p>
${b.similar.length ? `<p class="notice"><b>비슷한 명세서</b>가 있습니다. 번호는 다르지만 공급처·날짜·합계가 같습니다. 같은 것을 두 번 적지 않았는지 확인해 주세요: ${b.similar.map((s) => `<a href="/bills/${s.id}">${esc(s.bill_no)}</a>`).join(', ')}</p>` : ''}
<section class="card"><dl class="fields"><dt>날짜</dt><dd>${b.billed_on}</dd><dt>줄 날</dt><dd>${b.due_on}${lateTag(b)}</dd>
<dt>공급가액</dt><dd>${won(b.supply)}</dd><dt>부가세</dt><dd>${won(b.tax)}</dd><dt>명세서 합계</dt><dd><b>${won(b.total)}</b></dd>
${b.memo ? `<dt>메모</dt><dd>${esc(b.memo)}</dd>` : ''}<dt>적은 사람</dt><dd>${esc(b.creator)} <span class="meta">${fmtDate(b.created_at)}</span></dd></dl></section>
<h2>받은 것과 견주기 ${gapTag(b)}</h2>
${b.receipts.length ? `<table class="cards"><thead><tr><th>입고</th><th>발주</th><th>품목</th><th class="num">발주 수량</th><th class="num">받은 수량</th><th class="num">돌려보낸 수량</th></tr></thead><tbody>
${b.receipts.map(receipt).join('\n')}
</tbody></table>` : '<div class="card"><p class="meta">이어진 입고가 없습니다.</p></div>'}
<section class="card"><dl class="fields"><dt>우리가 센 금액</dt><dd><b data-expected="${b.expected}">${won(b.expected)}</b> <span class="meta">받은 수량 × 발주 단가, 세금 전. 돌려보낸 수량은 넣지 않았습니다.</span></dd>
<dt>명세서 공급가액</dt><dd><b data-supply="${b.supply}">${won(b.supply)}</b></dd>
<dt>차이</dt><dd><b data-gap="${b.gap}">${won(b.gap)}</b> <span class="meta">세금 전. 명세서가 더 크면 양수입니다.</span></dd>
<dt>합의한 감액</dt><dd><b>${won(reduced)}</b> <span class="meta">세금을 넣은 금액</span></dd></dl>
${b.notes.length ? `<ul class="ships">${b.notes.map(note).join('\n')}</ul>` : ''}
<p class="meta">상한 물건이 있다고 줄 돈이 저절로 줄지 않습니다. 명세서에 들어 있으면 줄 돈이고, 줄이려면 공급처와 합의해야 합니다.</p></section>
${b.blocked ? '<p class="error">차이가 있어 지급을 요청할 수 없습니다. 감액을 합의했거나 그대로 인정한다고 적어야 합니다.</p>' : ''}
${manage && left > 0n ? reduceForm() : ''}
${manage && b.gap !== 0n && !b.notes.some((n) => n.kind === 'accept') ? acceptForm() : ''}
<h2>지급</h2>
<section class="card"><dl class="fields"><dt>줄 돈</dt><dd><b data-payable="${b.payable}">${won(b.payable)}</b> <span class="meta">명세서 합계 - 감액</span></dd>
<dt>남은 금액</dt><dd><b data-left="${b.left}">${won(b.left)}</b> <span class="meta">줄 돈 - 요청·승인·완료한 지급</span></dd>
<dt>아직 안 보낸 돈</dt><dd><b>${won(b.unsent)}</b></dd></dl></section>
${payoutTable(b.payouts, actions)}
${manage && !b.blocked && left > 0n ? requestForm() : ''}
<p class="meta">사내 확인용입니다. 세금 신고에 쓰는 값이 아닙니다.</p>`,
    });
  }

  r.get('/bills/:id', async (req, res) => {
    if (!canRead(req, res)) return;
    const bill = await findBill(pool, req.params.id);
    if (!bill) {
      notFound(req, res);
      return;
    }
    res.send(await billPage(req, bill));
  });

  // 일을 하고 명세서 화면으로 보낸다. 막히면 그 화면을 그 응답 코드로 다시 보여 준다.
  async function run(req, res, billId, failed, work) {
    try {
      await work();
    } catch (e) {
      if (!(e instanceof PayableError)) throw e;
      res.status(e.status).send(await billPage(req, await findBill(pool, billId), { error: e.message, failed: e.fresh ? {} : failed }));
      return;
    }
    res.redirect(`/bills/${billId}`);
  }

  // ── 명세서에 하는 일 ─────────────────────────────
  const onBill = (form, action, fields, work) => r.post(`/bills/:id/${form}`, async (req, res) => {
    if (!await permit(req, res, canManagePayables(req.user), { action, resourceType: 'bill', text: PAYER_ONLY })) return;
    const bill = await findBill(pool, req.params.id);
    if (!bill) {
      notFound(req, res);
      return;
    }
    const values = pick(req.body, fields);
    await run(req, res, bill.id, { form, values }, () => work(bill.id, values, req));
  });
  onBill('reduce', 'bill.reduce', ['amount', 'note', 'seen'], (id, values, req) => reduceBill(pool, { id, values, req }));
  onBill('accept', 'bill.accept', ['note'], (id, values, req) => acceptBill(pool, { id, values, req }));
  onBill('payments', 'payout.request', ['submit_key', 'amount'], (billId, values, req) => requestPayout(pool, { billId, values, req }));

  // ── 지급에 하는 일 ──────────────────────────────
  // 승인은 누가 요청했는지까지 보아야 하므로 지급을 읽은 다음에 묻는다. 줄 돈을 볼 수 없는 사람에게는 지급이 있는지도 알려 주지 않는다.
  const onPayout = (form, action, { can, text }, fields, work) => r.post(`/bills/payments/:id/${form}`, async (req, res) => {
    const payout = canReadPayables(req.user) ? await findPayout(pool, req.params.id) : null;
    if (canReadPayables(req.user) && !payout) {
      notFound(req, res);
      return;
    }
    if (!await permit(req, res, payout !== null && can(req.user, payout), { action, resourceType: 'payout', text })) return;
    const values = pick(req.body, fields);
    await run(req, res, payout.bill_id, { form, id: payout.id, values }, () => work(payout.id, values, req));
  });
  onPayout('approve', 'payout.approve', { can: canApprovePayment, text: '지급 승인자만, 자기가 요청하지 않은 지급만 승인할 수 있습니다.' }, [],
    (id, values, req) => approvePayout(pool, { id, req }));
  onPayout('done', 'payout.done', { can: canManagePayables, text: PAYER_ONLY }, ['sent_on', 'bank_ref'],
    (id, values, req) => finishPayout(pool, { id, values, req }));
  onPayout('stop', 'payout.stop', { can: canStopPayment, text: '지급은 지급 담당과 지급 승인자만 그만둘 수 있습니다.' }, ['reason'],
    (id, values, req) => stopPayout(pool, { id, values, req }));

  return r;
}
