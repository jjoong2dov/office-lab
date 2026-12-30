// 입금 화면과 풀기. 보는 것은 받을 돈을 보는 사람(canReadDues), 적는 것은 경영지원팀(canRecordPayment).
// 응답 순서: 403 → 404 → 400 → 409. 적으려다 거부된 것은 기록한다. 차액 정리와 충당은 받을 돈 화면(routes/dues.js)에 있다.
import crypto from 'node:crypto';
import express from 'express';
import { requireLogin } from '../auth.js';
import { record } from '../audit.js';
import { bankRowOf } from '../bank-files.js';
import { DUE_KINDS } from '../dues.js';
import { listPartners } from '../items.js';
import { isKey } from '../orders.js';
import {
  PAYER_MAX, PAYMENT_MAX, PaymentError, TEXT_MAX, WRITEOFF_REASONS, allocatePayment, cancelPayment, findPayment, listPayments,
  setPaymentPartner, submitPayment, undoSettlement,
} from '../payments.js';
import { REASONS, suggestPartners } from '../payment-suggest.js';
import { canReadDues, canRecordPayment } from '../policy.js';
import { todayInSeoul } from '../stock.js';
import { layout, esc, csrfField, fmtDate, notFound } from '../views.js';

const FIELDS = ['submit_key', 'payer_name', 'partner', 'paid_on', 'amount', 'memo'];
// 요청에서 쓰는 칸만, 글자 하나인 것만 읽는다.
const pick = (from, fields) => Object.fromEntries(fields.map((k) => [k, typeof from?.[k] === 'string' ? from[k] : '']));
const won = (n) => `${BigInt(n).toLocaleString('ko-KR')}원`;
const errorLine = (error) => (error ? `<p class="error" role="alert">${esc(error)}</p>` : '');

// 이은 기록의 표. 입금 화면과 받을 돈 화면이 같이 쓴다. 푼 기록은 금액을 음수로 보인다.
export function settlementTable(req, rows) {
  if (rows.length === 0) return '<div class="card"><p class="meta">없습니다.</p></div>';
  const due = (id) => `<a href="/dues/${id}">받을 돈 ${id}</a>`;
  const what = {
    payment: (s) => `<a href="/payments/${s.payment_id}">입금 ${s.payment_id}</a> → ${due(s.due_id)}`,
    credit: (s) => `충당: ${due(s.credit_due_id)}의 돌려줄 돈 → ${due(s.due_id)}`,
    writeoff: (s) => `차액 정리: ${due(s.due_id)} · ${WRITEOFF_REASONS[s.reason_code]}`,
  };
  const state = (s) => {
    if (s.reverses_id !== null) return `<span class="tag gray">${s.reverses_id}번을 푼 기록</span>`;
    if (s.undone_by !== null) return '<span class="tag gray">풀었음</span>';
    return canRecordPayment(req.user) ? `<form method="post" action="/settlements/${s.id}/undo">${csrfField(req)}<button class="btn ghost">풀기</button></form>` : '';
  };
  const row = (s) => `<tr data-settlement="${s.id}"><td data-label="번호">${s.id}</td><td class="day" data-label="적은 날">${s.booked_on}</td><td class="reason" data-label="무엇">${what[s.kind](s)}${s.note ? `<br><span class="meta">${esc(s.note)}</span>` : ''}</td><td class="num" data-label="금액">${won(s.reverses_id === null ? s.amount : -BigInt(s.amount))}</td><td data-label="적은 사람">${esc(s.creator)}</td><td data-label="풀기">${state(s)}</td></tr>`;
  return `<table class="cards"><thead><tr><th>번호</th><th>적은 날</th><th>무엇</th><th class="num">금액</th><th>적은 사람</th><th>풀기</th></tr></thead><tbody>
${rows.map(row).join('\n')}
</tbody></table>`;
}

export function paymentRoutes(pool) {
  const r = express.Router();
  r.use(['/payments', '/settlements'], requireLogin);

  const message = (req, res, status, title, text) => res.status(status).send(layout(req, {
    title, active: 'payments', body: `<div class="empty"><h1>${title}</h1><p>${esc(text)}</p><p><a href="/payments">입금으로</a></p></div>`,
  }));
  const canRead = (req, res) => {
    if (canReadDues(req.user)) return true;
    message(req, res, 403, '할 수 없습니다', '입금은 영업팀과 경영지원팀만 볼 수 있습니다.');
    return false;
  };
  async function canWrite(req, res, action, resourceType = 'payment') {
    if (canRecordPayment(req.user)) return true;
    const id = /^\d{1,15}$/.test(req.params.id ?? '') ? req.params.id : null;
    await record(pool, req, { action, resourceType, resourceId: id, result: 'denied' });
    message(req, res, 403, '할 수 없습니다', '입금은 경영지원팀만 적을 수 있습니다.');
    return false;
  }

  async function partnerOptions(selected) {
    const partners = (await listPartners(pool)).filter((p) => p.kind !== 'supplier');
    return `<option value="">아직 모름</option>${partners.map((p) => `<option value="${p.id}"${p.id === selected ? ' selected' : ''}>${esc(p.name)}${p.stopped_at ? ' - 사용 중지' : ''}</option>`).join('')}`;
  }

  // ── 목록 ───────────────────────────────────
  r.get('/payments', async (req, res) => {
    if (!canRead(req, res)) return;
    const wrong = req.query.left !== undefined && req.query.left !== '1';
    const leftOnly = req.query.left === '1';
    const { payments, totalLeft } = await listPayments(pool, { leftOnly });
    const tab = (label, on) => `<a class="btn${on === leftOnly ? '' : ' ghost'}" href="/payments${on ? '?left=1' : ''}"${on === leftOnly ? ' aria-current="page"' : ''}>${label}</a>`;
    const row = (p) => `<tr data-payment="${p.id}" data-amount="${p.amount}" data-left="${p.left}"><td class="day" data-label="들어온 날">${p.paid_on}</td><td class="day" data-label="장부에 넣은 날">${p.booked_on}</td><td class="reason" data-label="보낸 이름">${esc(p.payer_name)}</td><td data-label="거래처">${p.partner === null ? '<span class="tag amber">아직 모름</span>' : esc(p.partner)}</td><td class="num" data-label="들어온 금액">${won(p.amount)}</td><td class="num" data-label="아직 안 이은 돈">${p.cancelled ? '<span class="tag gray">취소</span>' : won(p.left)}</td><td data-label="자세히"><a href="/payments/${p.id}">${p.id}번</a></td></tr>`;
    res.status(wrong ? 400 : 200).send(layout(req, {
      title: '입금', active: 'payments',
      body: `<div class="bar"><h1>입금</h1>${canRecordPayment(req.user) ? '<span class="row"><a class="btn ghost" href="/payments/import">통장 파일 올리기</a><a class="btn" href="/payments/new">입금 적기</a></span>' : ''}</div>
<p class="meta">통장에 들어온 돈입니다. 받을 돈에 이은 만큼만 받을 돈이 줄어듭니다.</p>
${errorLine(wrong ? '안 이은 것만 보려면 left=1 로 적어 주세요. 아래는 모든 입금입니다.' : '')}
<div class="row tabs">${tab('모두', false)}${tab('안 이은 것만', true)}</div>
<section class="card"><p>아직 안 이은 돈 <b data-total-left="${totalLeft}">${won(totalLeft)}</b></p></section>
${payments.length === 0 ? '<div class="card"><p class="meta">해당하는 입금이 없습니다.</p></div>' : `<table class="cards"><thead><tr><th>들어온 날</th><th>장부에 넣은 날</th><th>보낸 이름</th><th>거래처</th><th class="num">들어온 금액</th><th class="num">아직 안 이은 돈</th><th>자세히</th></tr></thead><tbody>
${payments.map(row).join('\n')}
</tbody></table>`}`,
    }));
  });

  // ── 입금 적기 ─────────────────────────────────
  async function newPage(req, values, error = '') {
    const today = await todayInSeoul(pool);
    return layout(req, {
      title: '입금 적기', active: 'payments',
      body: `<p class="meta"><a href="/payments">입금</a></p>
<h1>입금 적기</h1>
${errorLine(error)}
<form class="card" method="post" action="/payments">${csrfField(req)}<input type="hidden" name="submit_key" value="${esc(isKey(values.submit_key) ? values.submit_key : crypto.randomUUID())}" autocomplete="off">
<label>보낸 이름 <small>(통장에 찍힌 그대로)</small> <input name="payer_name" value="${esc(values.payer_name)}" maxlength="${PAYER_MAX}" required></label>
<label>거래처 <small>(모르면 비워 둡니다)</small> <select name="partner">${await partnerOptions(values.partner)}</select></label>
<label>들어온 날 <input type="date" name="paid_on" value="${esc(values.paid_on)}" max="${today}" required></label>
<label>들어온 금액 <small>(원, 통장에 실제로 들어온 금액)</small> <input type="number" name="amount" value="${esc(values.amount)}" min="1" max="${PAYMENT_MAX}" step="1" required></label>
<label>메모 <small>(없어도 됩니다)</small> <input name="memo" value="${esc(values.memo)}" maxlength="${TEXT_MAX}"></label>
<p class="meta">장부에 넣는 날은 오늘(${today})입니다. 마감한 달에 들어온 돈도 들어온 날은 그대로 적습니다.</p>
<p class="notice">받을 돈보다 적게 들어왔어도 금액을 고쳐 적지 마세요. 저장한 다음 금액은 바꿀 수 없고, 잘못 적었으면 취소하고 새로 적습니다.</p>
<button class="primary">저장</button></form>`,
    });
  }

  r.get('/payments/new', async (req, res) => {
    if (!canRecordPayment(req.user)) {
      message(req, res, 403, '할 수 없습니다', '입금은 경영지원팀만 적을 수 있습니다.');
      return;
    }
    res.send(await newPage(req, { ...pick({}, FIELDS), paid_on: await todayInSeoul(pool) }));
  });

  r.post('/payments', async (req, res) => {
    if (!await canWrite(req, res, 'payment.create')) return;
    const values = pick(req.body, FIELDS);
    let id;
    try {
      id = await submitPayment(pool, { values, req });
    } catch (e) {
      if (!(e instanceof PaymentError)) throw e;
      res.status(e.status).send(await newPage(req, { ...values, submit_key: e.fresh ? '' : values.submit_key }, e.message));
      return;
    }
    res.redirect(`/payments/${id}`);
  });

  // ── 하나 ───────────────────────────────────
  // 거래처를 모를 때의 후보. 단추는 35편의 거래처 정하기 주소로 보낸다. 누르기 전에는 아무것도 정해지지 않는다.
  function suggestList(req, p, found, canEdit) {
    if (found.length === 0) return '<div class="card"><p class="meta">보낸 이름과 금액으로 짐작할 수 있는 거래처가 없습니다.</p></div>';
    const why = (c) => c.why.map((w) => REASONS[w]).join(' · ') + (c.why.join() === 'amount' ? '. 금액만 같은 것은 우연일 수 있습니다' : '');
    const button = (c) => (canEdit ? `<form method="post" action="/payments/${p.id}/partner">${csrfField(req)}<input type="hidden" name="partner" value="${c.id}"><button class="btn" aria-label="${esc(c.name)}: 이 거래처로">이 거래처로</button></form>` : '');
    return `<div class="card"><p class="meta">짐작한 후보입니다. 맞는지는 사람이 보고 정합니다. 정해도 받을 돈에 저절로 잇지 않습니다.</p>
<ul>${found.map((c) => `<li data-suggest="${c.id}" data-why="${c.why.join(' ')}"><b>${esc(c.name)}</b>${c.stopped ? ' <span class="tag gray">사용 중지</span>' : ''}<br><span class="meta">${why(c)}.</span>${button(c)}</li>`).join('\n')}</ul></div>`;
  }

  // typed 는 막힌 요청에서 적었던 것 (있으면 제안값 대신 보인다)
  async function paymentPage(req, p, { error = '', typed = null } = {}) {
    const canEdit = canRecordPayment(req.user) && !p.cancelled;
    const untouched = canEdit && BigInt(p.linked) === 0n;
    const bank = await bankRowOf(pool, p.id);
    const suggest = p.partner_id === null && !p.cancelled
      ? `<h2>거래처 후보</h2>\n${suggestList(req, p, (await suggestPartners(pool, [p])).get(p.id), untouched)}` : '';
    const valueOf = (d) => (typed ? pick(typed, [`alloc_${d.id}`])[`alloc_${d.id}`] : d.proposed > 0n ? d.proposed : '');
    const dueRow = (d) => `<tr><td class="day" data-label="받을 날">${d.due_on}${d.days_late > 0 ? ` <span class="tag red">${d.days_late}일 지남</span>` : ''}</td><td class="reason" data-label="무엇"><a href="/dues/${d.id}">받을 돈 ${d.id}</a> ${DUE_KINDS[d.kind]}${d.note ? `<br><span class="meta">${esc(d.note)}</span>` : ''}</td><td class="num" data-label="남은 금액">${won(d.balance)}</td><td data-label="이을 금액">${canEdit ? `<input type="number" name="alloc_${d.id}" value="${esc(valueOf(d))}" min="0" max="${d.balance}" step="1" aria-label="받을 돈 ${d.id}에 이을 금액">` : ''}</td></tr>`;
    const table = p.dues.length === 0 ? '<div class="card"><p class="meta">이 거래처에서 받을 돈이 없습니다.</p></div>'
      : `<table class="cards lines"><thead><tr><th>받을 날</th><th>무엇</th><th class="num">남은 금액</th><th>이을 금액</th></tr></thead><tbody>
${p.dues.map(dueRow).join('\n')}
</tbody></table>`;
    const allocate = p.partner_id === null ? '<div class="card"><p class="meta">거래처를 정하면 이을 수 있는 받을 돈이 보입니다.</p></div>'
      : canEdit && BigInt(p.left) > 0n && p.dues.length > 0 ? `<p class="meta">받을 날이 이른 것부터 채운 제안입니다. 맞게 고친 다음 저장하세요. 다 잇지 않아도 됩니다.</p>
<form method="post" action="/payments/${p.id}/allocate">${csrfField(req)}<input type="hidden" name="seen" value="${p.left}" autocomplete="off">
${table}
<button class="primary">잇기</button></form>` : table;
    return layout(req, {
      title: `입금 ${p.id}`, active: 'payments',
      body: `<p class="meta"><a href="/payments">입금</a></p>
<h1>입금 ${p.id}${p.cancelled ? ' <span class="tag gray">취소</span>' : ''}</h1>
${errorLine(error)}
<section class="card"><dl class="fields"><dt>보낸 이름</dt><dd>${esc(p.payer_name)}</dd>
<dt>거래처</dt><dd>${p.partner === null ? '<span class="tag amber">아직 모름</span>' : `<a href="/dues?partner=${p.partner_id}">${esc(p.partner)}</a>`}</dd>
<dt>들어온 날</dt><dd>${p.paid_on}</dd>
<dt>장부에 넣은 날</dt><dd>${p.booked_on}</dd>
<dt>들어온 금액</dt><dd><b>${won(p.amount)}</b></dd>
<dt>아직 안 이은 돈</dt><dd><b data-left="${p.left}">${won(p.left)}</b></dd>
${p.memo ? `<dt>메모</dt><dd>${esc(p.memo)}</dd>` : ''}
${bank ? `<dt>통장 거래</dt><dd>${bank.tx_no === null ? '거래번호 없음' : `거래번호 ${esc(bank.tx_no)}`}${canRecordPayment(req.user) ? ` · <a href="/payments/imports/${bank.import_id}">올린 파일 ${bank.import_id}</a>의 ${bank.line_no}번째 줄` : ''}</dd>` : ''}
<dt>적은 사람</dt><dd>${esc(p.creator)} <span class="meta">${fmtDate(p.created_at)}</span></dd>
${p.cancelled ? `<dt>취소</dt><dd>${p.cancelled_on} ${esc(p.canceller)} · ${esc(p.cancel_reason)}</dd>` : ''}</dl></section>
${suggest}
<h2>이은 기록</h2>
${settlementTable(req, p.settlements)}
${p.cancelled ? '' : `<h2>이을 수 있는 받을 돈</h2>
${allocate}`}
${untouched ? `<h2>거래처 ${p.partner === null ? '정하기' : '바꾸기'}</h2>
<form class="card" method="post" action="/payments/${p.id}/partner">${csrfField(req)}
<label>거래처 <select name="partner">${await partnerOptions(p.partner_id)}</select></label>
<button class="primary">저장</button></form>
<h2>취소</h2>
<form class="card" method="post" action="/payments/${p.id}/cancel">${csrfField(req)}
<p class="meta">잘못 적은 입금을 취소합니다. 기록은 남고, 취소는 되돌릴 수 없습니다.</p>
<label>이유 <input name="reason" value="${esc(pick(typed, ['reason']).reason)}" maxlength="${TEXT_MAX}" required></label>
<button class="danger">입금 취소</button></form>` : canEdit ? '<p class="meta">거래처를 바꾸거나 입금을 취소하려면 이은 것을 먼저 모두 풀어야 합니다.</p>' : ''}`,
    });
  }

  r.get('/payments/:id', async (req, res) => {
    if (!canRead(req, res)) return;
    const payment = await findPayment(pool, req.params.id);
    if (!payment) {
      notFound(req, res);
      return;
    }
    res.send(await paymentPage(req, payment));
  });

  // 입금 하나에 하는 일. 막히면 그 입금 화면을 그 응답 코드로 다시 보여 준다.
  const act = (action, work) => async (req, res) => {
    if (!await canWrite(req, res, action)) return;
    const { id } = req.params;
    if (!await findPayment(pool, id)) {
      notFound(req, res);
      return;
    }
    try {
      await work(req, id);
    } catch (e) {
      if (!(e instanceof PaymentError)) throw e;
      const typed = action === 'payment.partner' || e.fresh ? null : req.body;
      res.status(e.status).send(await paymentPage(req, await findPayment(pool, id), { error: e.message, typed }));
      return;
    }
    res.redirect(`/payments/${id}`);
  };
  r.post('/payments/:id/partner', act('payment.partner', (req, id) => {
    if (typeof req.body?.partner !== 'string') throw new PaymentError(400, '거래처를 골라 주세요.');
    return setPaymentPartner(pool, { id, partnerId: req.body.partner, req });
  }));
  r.post('/payments/:id/allocate', act('payment.allocate', (req, id) => allocatePayment(pool, { id, body: req.body, req })));
  r.post('/payments/:id/cancel', act('payment.cancel', (req, id) => cancelPayment(pool, { id, reason: pick(req.body, ['reason']).reason, req })));

  // ── 풀기 ───────────────────────────────────
  r.post('/settlements/:id/undo', async (req, res) => {
    if (!await canWrite(req, res, 'settlement.undo', 'settlement')) return;
    let undone;
    try {
      undone = await undoSettlement(pool, { id: req.params.id, req });
    } catch (e) {
      if (!(e instanceof PaymentError)) throw e;
      if (e.status === 404) notFound(req, res);
      else message(req, res, e.status, '풀 수 없습니다', e.message);
      return;
    }
    res.redirect(undone.payment_id === null ? `/dues/${undone.due_id}` : `/payments/${undone.payment_id}`);
  });

  return r;
}
