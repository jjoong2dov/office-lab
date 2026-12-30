// 받을 돈 화면. 보는 것은 영업팀과 경영지원팀(canReadDues), 처음 받을 돈을 넣는 것은 경영지원팀(canAddOpeningDue).
// 차액 정리(canWriteOff)와 충당(canRecordPayment)도 여기서 받는다. DB 일은 payments.js 가 한다.
// 응답 순서: 403 → 404 → 400 → (차액의 한도) 403 → 409. 넣으려다 거부된 것은 기록한다.
import express from 'express';
import { requireLogin } from '../auth.js';
import { record } from '../audit.js';
import { livePromises } from '../contacts.js';
import {
  DUE_DAYS, DUE_KINDS, DUE_NOTE_MAX, DUE_TOTAL_MAX, DueError, TAX_PERCENT, dueBoard, findDue, submitOpeningDue,
} from '../dues.js';
import { findPartner, listPartners } from '../items.js';
import {
  PaymentError, TEXT_MAX, WRITEOFF_FREE_MAX, WRITEOFF_REASONS, applyCredit, creditsOf, readWriteoff, settlementsOfDue, writeOff,
} from '../payments.js';
import { canAddOpeningDue, canReadDues, canRecordPayment, canWriteOff } from '../policy.js';
import { todayInSeoul } from '../stock.js';
import { layout, esc, csrfField, fmtDate, notFound } from '../views.js';
import { promiseText } from './contacts.js';
import { settlementTable } from './payments.js';

const FIELDS = ['partner', 'on', 'total', 'due_on', 'note'];
// 요청에서 쓰는 칸만, 글자 하나인 것만 읽는다.
const pick = (from, fields = FIELDS) => Object.fromEntries(fields.map((k) => [k, typeof from?.[k] === 'string' ? from[k] : '']));

const won = (n) => `${BigInt(n).toLocaleString('ko-KR')}원`;
const errorLine = (error) => (error ? `<p class="error" role="alert">${esc(error)}</p>` : '');
const NOTICE = `<p class="notice">사내 확인용이고 회계 장부가 아닙니다. 여기의 반품과 감액은 세금계산서나 세금 신고에 반영되지 않습니다. <a href="/payments?left=1">아직 안 이은 입금</a>은 남은 금액에서 빠지지 않았습니다.</p>
<p class="meta">받을 돈은 판매 한 건의 금액에 부가세 ${TAX_PERCENT}%를 더한 값입니다(원 아래는 버림). 과세 거래만 있고 면세·영세율은 없습니다. 실제로는 증빙에 적힌 금액이 기준입니다. 받을 날은 보낸 날부터 ${DUE_DAYS}일째 되는 날입니다.</p>`;

const lateMark = (d) => (d.days_late > 0 ? ` <span class="tag red">${d.days_late}일 지남</span>` : '');
// 남은 금액. 음수면 돌려줄 돈이라고 적는다.
const leftText = (balance) => (BigInt(balance) < 0n ? `<span class="tag amber">돌려줄 돈</span> ${won(-BigInt(balance))}` : won(balance));

export function dueRoutes(pool) {
  const r = express.Router();
  r.use('/dues', requireLogin);

  const refuse = (req, res, message) => res.status(403).send(layout(req, {
    title: '할 수 없음', active: 'dues', body: `<div class="empty"><h1>할 수 없습니다</h1><p>${message}</p><p><a href="/">홈으로</a></p></div>`,
  }));
  const canRead = (req, res) => {
    if (canReadDues(req.user)) return true;
    refuse(req, res, '받을 돈은 영업팀과 경영지원팀만 볼 수 있습니다.');
    return false;
  };
  const refuseWrite = (req, res) => refuse(req, res, '처음 받을 돈은 경영지원팀만 넣을 수 있습니다.');

  // ── 목록 ───────────────────────────────────
  // partner 는 고른 거래처(없으면 null)
  async function listPage(req, { partner = null, lateOnly = false, error = '' } = {}) {
    const { dues, partners, total } = await dueBoard(pool, { partnerId: partner?.id ?? null, lateOnly });
    const promises = new Map((await livePromises(pool, { partnerId: partner?.id ?? null })).map((p) => [p.partner_id, p]));
    const link = (partnerId, late) => {
      const query = [partnerId ? `partner=${partnerId}` : '', late ? 'late=1' : ''].filter(Boolean).join('&');
      return `/dues${query ? `?${query}` : ''}`;
    };
    const tab = (label, late) => `<a class="btn${late === lateOnly ? '' : ' ghost'}" href="${link(partner?.id, late)}"${late === lateOnly ? ' aria-current="page"' : ''}>${label}</a>`;
    const partnerRow = (p) => `<tr data-partner="${p.id}" data-balance="${p.balance}" data-late="${p.late}" data-credit="${p.credit}"><td data-label="거래처"><a href="${link(p.id, lateOnly)}">${esc(p.name)}</a></td><td class="num" data-label="받을 돈">${won(p.balance)}</td><td class="num" data-label="받을 날 지남">${won(p.late)}${p.daysLate > 0 ? `<br><span class="meta">가장 오래된 것 ${p.daysLate}일</span>` : ''}</td><td class="num" data-label="돌려줄 돈">${won(p.credit)}</td><td data-label="마지막 약속">${promises.has(p.id) ? promiseText(promises.get(p.id)) : '<span class="meta">없음</span>'}</td><td data-label="맞추기"><a href="/partners/${p.id}/contacts">연락 기록</a> · <a href="/partners/${p.id}/statement">잔액표</a></td></tr>`;
    const dueRow = (d) => `<tr data-due="${d.id}" data-balance="${d.balance}" data-due-on="${d.due_on}" data-days-late="${d.days_late}"><td class="day" data-label="받을 날">${BigInt(d.balance) < 0n ? '' : `${d.due_on}${lateMark(d)}`}</td><td data-label="거래처">${esc(d.partner_name)}</td><td class="day" data-label="보낸 날">${d.on_day}</td><td class="reason" data-label="무엇">${DUE_KINDS[d.kind]}${d.note ? `<br><span class="meta">${esc(d.note)}</span>` : ''}</td><td class="num" data-label="남은 금액">${leftText(d.balance)}</td><td data-label="자세히"><a href="/dues/${d.id}">${d.id}번</a></td></tr>`;
    return layout(req, {
      title: '받을 돈', active: 'dues',
      body: `<div class="bar"><h1>받을 돈</h1>${canAddOpeningDue(req.user) ? '<a class="btn" href="/dues/new">처음 받을 돈 넣기</a>' : ''}</div>
${NOTICE}
${errorLine(error)}
<div class="row tabs">${tab('모두', false)}${tab('받을 날이 지난 것만', true)}</div>
${partner ? `<p><b>${esc(partner.name)}</b> 만 보는 중 · <a href="${link(null, lateOnly)}">모든 거래처 보기</a></p>` : ''}
<section class="card"><dl class="fields"><dt>받을 돈</dt><dd><b data-total-balance="${total.balance}">${won(total.balance)}</b></dd>
<dt>받을 날이 지난 것</dt><dd><b data-total-late="${total.late}">${won(total.late)}</b></dd>
<dt>돌려줄 돈</dt><dd><b data-total-credit="${total.credit}">${won(total.credit)}</b> <span class="meta">받을 돈에서 빼지 않았습니다. 거래처와 합의했으면 다음 받을 돈의 화면에서 충당합니다.</span></dd></dl></section>
${dues.length === 0 ? '<div class="card"><p class="meta">해당하는 것이 없습니다.</p></div>' : `<h2>거래처마다</h2>
<table class="cards"><thead><tr><th>거래처</th><th class="num">받을 돈</th><th class="num">받을 날 지남</th><th class="num">돌려줄 돈</th><th>마지막 약속</th><th>맞추기</th></tr></thead><tbody>
${partners.map(partnerRow).join('\n')}
</tbody></table>
<h2>한 건씩</h2>
<table class="cards"><thead><tr><th>받을 날</th><th>거래처</th><th>보낸 날</th><th>무엇</th><th class="num">남은 금액</th><th>자세히</th></tr></thead><tbody>
${dues.map(dueRow).join('\n')}
</tbody></table>`}`,
    });
  }

  r.get('/dues', async (req, res) => {
    if (!canRead(req, res)) return;
    const { partner: partnerId, late } = req.query;
    const partner = partnerId === undefined ? null : await findPartner(pool, partnerId);
    if ((partnerId !== undefined && !partner) || (late !== undefined && late !== '1')) {
      const error = late !== undefined && late !== '1' ? '지난 것만 보려면 late=1 로 적어 주세요.' : '없는 거래처입니다.';
      res.status(400).send(await listPage(req, { error: `${error} 아래는 모든 받을 돈입니다.` }));
      return;
    }
    res.send(await listPage(req, { partner, lateOnly: late === '1' }));
  });

  // ── 처음 받을 돈 ──────────────────────────────
  async function newPage(req, values, error = '') {
    const partners = (await listPartners(pool)).filter((p) => p.kind !== 'supplier');
    const options = partners.map((p) => `<option value="${p.id}"${p.id === values.partner ? ' selected' : ''}>${esc(p.name)}${p.stopped_at ? ' - 사용 중지' : ''}</option>`).join('');
    return layout(req, {
      title: '처음 받을 돈 넣기', active: 'dues',
      body: `<p class="meta"><a href="/dues">받을 돈</a></p>
<h1>처음 받을 돈 넣기</h1>
<p class="meta">이 화면을 쓰기 전부터 있던 외상값을 넣습니다. 판매 기록에는 들어가지 않습니다. 이미 마감한 달의 날짜도 됩니다.</p>
${errorLine(error)}
<form class="card" method="post" action="/dues">${csrfField(req)}
<label>거래처 <select name="partner" required><option value="">골라 주세요</option>${options}</select></label>
<label>보낸 날 <input type="date" name="on" value="${esc(values.on)}" max="${await todayInSeoul(pool)}" required></label>
<label>금액 <small>(원, 세금을 더한 금액 그대로)</small> <input type="number" name="total" value="${esc(values.total)}" min="1" max="${DUE_TOTAL_MAX}" step="1" required></label>
<label>받을 날 <input type="date" name="due_on" value="${esc(values.due_on)}" required></label>
<label>메모 <small>(언제 보낸 무엇인지)</small> <input name="note" value="${esc(values.note)}" maxlength="${DUE_NOTE_MAX}" required></label>
<p class="notice">넣은 다음에는 고치거나 지울 수 없습니다. 같은 것을 두 번 넣어도 막지 않으니 목록에 이미 있는지 먼저 확인하세요.</p>
<button class="primary">넣기</button></form>`,
    });
  }

  r.get('/dues/new', async (req, res) => {
    if (!canAddOpeningDue(req.user)) {
      refuseWrite(req, res);
      return;
    }
    res.send(await newPage(req, pick({})));
  });

  r.post('/dues', async (req, res) => {
    if (!canAddOpeningDue(req.user)) {
      await record(pool, req, { action: 'due.opening', resourceType: 'due', result: 'denied' });
      return refuseWrite(req, res);
    }
    const values = pick(req.body);
    let id;
    try {
      id = await submitOpeningDue(pool, { values, req });
    } catch (e) {
      if (!(e instanceof DueError)) throw e;
      return res.status(e.status).send(await newPage(req, values, e.message));
    }
    return res.redirect(`/dues/${id}`);
  });

  // ── 하나 ───────────────────────────────────
  // failed 는 막힌 일의 { form: 'writeoff'|'credit', values }. 적던 것을 그대로 보여 준다.
  async function duePage(req, due, { error = '', failed = {} } = {}) {
    const canPay = canRecordPayment(req.user) && BigInt(due.balance) > 0n;
    const settlements = await settlementsOfDue(pool, due.id);
    const credits = canPay ? await creditsOf(pool, due.partner_id) : [];
    const typed = (form, name) => (failed.form === form ? failed.values[name] : '');
    const options = (list, chosen) => `<option value="">골라 주세요</option>${list.map(([v, label]) => `<option value="${v}"${v === chosen ? ' selected' : ''}>${esc(label)}</option>`).join('')}`;
    const seen = `<input type="hidden" name="seen" value="${due.balance}" autocomplete="off">`;
    const amountField = (form) => `<label>금액 <small>(원)</small> <input type="number" name="amount" value="${esc(typed(form, 'amount'))}" min="1" max="${due.balance}" step="1" required></label>`;
    const creditForm = credits.length === 0 ? '' : `<h2>돌려줄 돈 충당</h2>
<form class="card" method="post" action="/dues/${due.id}/credit">${csrfField(req)}${seen}
<p class="meta">이 거래처에 돌려줄 돈을 여기로 옮겨 받을 돈을 줄입니다. 거래처와 합의한 다음에만 합니다.</p>
<label>돌려줄 돈 <select name="from" required>${options(credits.map((c) => [c.id, `받을 돈 ${c.id}번 · ${won(-BigInt(c.balance))}`]), typed('credit', 'from'))}</select></label>
${amountField('credit')}
<label>합의한 내용 <input name="note" value="${esc(typed('credit', 'note'))}" maxlength="${TEXT_MAX}" required></label>
<button class="primary">충당</button></form>`;
    const writeoffForm = !canPay ? '' : `<h2>차액 정리</h2>
<form class="card" method="post" action="/dues/${due.id}/writeoff">${csrfField(req)}${seen}
<p class="meta">더 받지 않기로 한 모자란 금액을 정리합니다. 판매 금액은 바뀌지 않습니다. 한 번에 ${won(WRITEOFF_FREE_MAX)}까지는 경영지원팀 누구나, 그보다 크면 마감 담당만 할 수 있습니다.</p>
${amountField('writeoff')}
<label>사유 <select name="reason_code" required>${options(Object.entries(WRITEOFF_REASONS), typed('writeoff', 'reason_code'))}</select></label>
<label>메모 <input name="note" value="${esc(typed('writeoff', 'note'))}" maxlength="${TEXT_MAX}" required></label>
<button class="primary">차액 정리</button></form>`;
    const credit = BigInt(due.total) < 0n;
    const saleLink = (id) => `<a href="/sales/${id}">판매 ${id}</a>`;
    const source = due.kind === 'opening' ? `<dt>메모</dt><dd>${esc(due.note)}</dd>` : `<dt>판매 기록</dt><dd>${saleLink(due.sale_id)}</dd>`;
    const sums = due.kind === 'opening' ? `<dt>합계</dt><dd><b>${won(due.total)}</b> <span class="meta">세금을 더한 금액을 그대로 적은 것</span></dd>`
      : `<dt>판매 금액</dt><dd>${won(due.amount)}</dd><dt>부가세</dt><dd>${won(due.tax)}</dd><dt>합계</dt><dd><b>${won(due.total)}</b></dd>`;
    const row = (c) => `<tr data-reduction="${c.id}"><td class="day" data-label="날짜">${c.on_day}</td><td data-label="종류">${DUE_KINDS[c.kind]}</td><td class="num" data-label="판매 금액">${won(c.amount)}</td><td class="num" data-label="부가세">${won(c.tax)}</td><td class="num" data-label="합계">${won(c.total)}</td><td data-label="판매 기록">${saleLink(c.sale_id)}</td></tr>`;
    return layout(req, {
      title: `받을 돈 ${due.id}`, active: 'dues',
      body: `<p class="meta"><a href="/dues">받을 돈</a></p>
<h1>받을 돈 ${due.id}</h1>
${NOTICE}
${errorLine(error)}
<section class="card"><dl class="fields"><dt>거래처</dt><dd><a href="/dues?partner=${due.partner_id}">${esc(due.partner_name)}</a></dd>
<dt>종류</dt><dd>${DUE_KINDS[due.kind]}</dd>
${source}
<dt>보낸 날</dt><dd>${due.on_day}${due.kind === 'correction' ? ' <span class="meta">정정에 적은 원래 날짜</span>' : ''}</dd>
${credit ? '' : `<dt>받을 날</dt><dd>${due.due_on}${lateMark(due)}</dd>`}
${sums}
<dt>적은 사람</dt><dd>${esc(due.creator)} <span class="meta">${fmtDate(due.created_at)}</span></dd></dl></section>
<h2>줄어든 기록</h2>
${due.reductions.length === 0 ? '<div class="card"><p class="meta">없습니다.</p></div>' : `<table class="cards"><thead><tr><th>날짜</th><th>종류</th><th class="num">판매 금액</th><th class="num">부가세</th><th class="num">합계</th><th>판매 기록</th></tr></thead><tbody>
${due.reductions.map(row).join('\n')}
</tbody></table>`}
<h2>이은 기록</h2>
${settlementTable(req, settlements)}
<p>남은 금액 <b data-balance="${due.balance}">${leftText(due.balance)}</b></p>
${creditForm}
${writeoffForm}`,
    });
  }

  r.get('/dues/:id', async (req, res) => {
    if (!canRead(req, res)) return;
    const due = await findDue(pool, req.params.id);
    if (!due) {
      notFound(req, res);
      return;
    }
    if (due.rootId) {
      res.redirect(`/dues/${due.rootId}`);
      return;
    }
    res.send(await duePage(req, due));
  });

  // ── 차액 정리와 충당 ─────────────────────────────
  // work(req, due, values) 를 한다. 막히면 그 받을 돈 화면을 그 응답 코드로 다시 보여 준다.
  const act = (form, fields, work) => async (req, res) => {
    const denied = {
      action: `due.${form}`, resourceType: 'due', resourceId: /^\d{1,15}$/.test(req.params.id) ? req.params.id : null, result: 'denied',
    };
    if (!canRecordPayment(req.user)) {
      await record(pool, req, denied);
      refuse(req, res, '차액 정리와 충당은 경영지원팀만 할 수 있습니다.');
      return;
    }
    const due = await findDue(pool, req.params.id);
    if (!due || due.rootId) {
      notFound(req, res);
      return;
    }
    const values = pick(req.body, fields);
    try {
      await work(req, due, values);
    } catch (e) {
      if (!(e instanceof PaymentError)) throw e;
      if (e.status === 403) await record(pool, req, denied);
      res.status(e.status).send(await duePage(req, await findDue(pool, due.id), { error: e.message, failed: e.fresh ? {} : { form, values } }));
      return;
    }
    res.redirect(`/dues/${due.id}`);
  };

  r.post('/dues/:id/writeoff', act('writeoff', ['amount', 'reason_code', 'note', 'seen'], async (req, due, values) => {
    const input = readWriteoff(values);
    if (!canWriteOff(req.user, input.amount)) throw new PaymentError(403, `${won(WRITEOFF_FREE_MAX)}보다 큰 차액은 마감 담당만 정리할 수 있습니다.`);
    await writeOff(pool, { dueId: due.id, input, seen: values.seen, req });
  }));

  r.post('/dues/:id/credit', act('credit', ['from', 'amount', 'note', 'seen'],
    (req, due, values) => applyCredit(pool, { dueId: due.id, values, req })));

  return r;
}
