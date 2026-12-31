// 월급 명세서의 화면 (49편). payslipRoutes 는 /payslips(본인의 것과, 담당자가 까닭을 적고 여는 것),
// deliveryRoutes 는 /payroll 아래의 제공과 전달이다. 역할은 payroll.js 의 문이 먼저 보므로 그 안에 끼워 쓴다.
// 볼 수 없는 명세서는 없는 번호와 같은 404 다. 목록과 까닭 적는 화면, 전달 화면에는 금액이 없다.
import express from 'express';
import { requireLogin } from '../auth.js';
import { record } from '../audit.js';
import { readTx } from '../db.js';
import { won } from '../pay-calc.js';
import { liveOf, runsOf } from '../pay-runs.js';
import { PayrollError, TEXT_MAX } from '../payroll.js';
import { METHODS, TODO, addDelivery, findSlip, lastViewOf, listMine, openOwn, openWithReason, provide, readDelivery } from '../payslips.js';
import { canManagePayroll, canOpenPayslip, isOwnPayslip } from '../policy.js';
import { layout, esc, csrfField, fmtDate, notFound } from '../views.js';
import { errorLine } from './pay-run-views.js';

const LEARNING = '<p class="notice">학습용 급여명세서 — 실제 임금명세서로 쓸 수 없습니다</p>';
const textOf = (v) => (typeof v === 'string' ? v : '');
const fieldsOf = (req, names) => Object.fromEntries(names.map((k) => [k, textOf(req.body?.[k])]));

// ── 명세서 한 장 ────────────────────────────────
const minutesText = (n) => {
  if (n === null) return '모름';
  const rest = n % 60;
  return `${Math.floor(n / 60)}시간${rest ? ` ${rest}분` : ''}`;
};

// 인쇄되는 것은 article 안뿐이다. top 은 그 위에, 담당자가 연 기록은 그 아래에 화면으로만 나온다.
function slipPage({ month, pay_on: payOn, paid_on: paidOn, slip, corrections, views }, top) {
  const lines = (kind, title) => {
    const rows = slip.lines.filter((l) => l.kind === kind);
    const row = (l) => `<tr data-line="${l.code}"><td data-label="항목">${esc(l.label)}</td><td class="reason" data-label="계산 방법">${esc(l.basis)}</td><td class="num" data-label="금액">${won(kind === 'deduct' ? Math.abs(l.amount) : l.amount)}</td></tr>`;
    return `<h2>${title}</h2>
<table class="cards"><thead><tr><th>항목</th><th>계산 방법</th><th class="num">금액</th></tr></thead><tbody>${rows.map(row).join('\n') || '<tr><td colspan="3">없음</td></tr>'}</tbody></table>`;
  };
  const correctionRow = (c) => `<tr data-correction="${c.id}"><td data-label="이름">${esc(c.label)}</td><td class="reason" data-label="이유">${esc(c.reason)}</td><td data-label="처리">${c.settled_on ? `${c.settled_on} · ${esc(c.settled_how)}` : '처리 전'}</td><td class="num" data-label="금액">${c.amount > 0 ? '+' : ''}${won(c.amount)}</td></tr>`;
  return `${top}
<article class="payslip">
${LEARNING}
<h1>${month} 급여명세서</h1>
<dl class="fields"><dt>이름</dt><dd>${esc(slip.display_name)}</dd><dt>사번</dt><dd>${esc(slip.staff_no)}</dd>
<dt>부서 · 직급</dt><dd>${esc(slip.department_name)} · ${esc(slip.title)}</dd>
<dt>지급일</dt><dd>${payOn}${paidOn && paidOn !== payOn ? ` (실제로 보낸 날 ${paidOn})` : ''}</dd>
<dt>확인된 근무 시간</dt><dd>정한 시간 안 ${minutesText(slip.work_minutes)} · 정한 시간 밖 ${minutesText(slip.extra_minutes)}</dd></dl>
${lines('pay', '지급 항목')}
${lines('deduct', '공제 항목')}
<h2>합계</h2>
<table class="sums"><tbody><tr><th scope="row">총액</th><td class="num">${won(slip.gross)}</td></tr>
<tr><th scope="row">공제액</th><td class="num">${won(Math.abs(slip.deduct))}</td></tr>
<tr><th scope="row">실수령액</th><td class="num"><b>${won(slip.net)}</b></td></tr></tbody></table>
${corrections.length === 0 ? '' : `<h2>확정한 뒤의 정정</h2>
<p class="meta">위의 금액은 확정한 때 그대로이고, 아래의 정정은 들어 있지 않습니다.</p>
<table class="cards"><thead><tr><th>이름</th><th>이유</th><th>처리</th><th class="num">금액</th></tr></thead><tbody>${corrections.map(correctionRow).join('\n')}</tbody></table>`}
${LEARNING}
</article>
<section class="no-print" id="views"><h2>담당자가 연 기록</h2>
${views.length === 0 ? '<p class="meta">담당자가 이 명세서를 연 적이 없습니다.</p>' : `<table class="cards"><thead><tr><th>누가</th><th>언제</th><th>왜</th></tr></thead><tbody>${views.map((v) => `<tr data-view="${v.id}"><td data-label="누가">${esc(v.by)}</td><td class="day" data-label="언제">${fmtDate(v.viewed_at)}</td><td class="reason" data-label="왜">${esc(v.reason)}</td></tr>`).join('\n')}</tbody></table>`}
<p class="meta">이 화면에서 남의 명세서를 연 것만 나옵니다. 급여 담당과 급여 확정 담당은 월급을 계산하고 점검하는 화면에서도 금액을 봅니다.</p></section>`;
}

export function payslipRoutes(pool) {
  const r = express.Router();
  const page = (req, title, body) => layout(req, { title, active: 'payslips', body });

  r.use('/payslips', requireLogin, (req, res, next) => { res.set('Cache-Control', 'private, no-store'); next(); });

  r.get('/payslips', async (req, res) => {
    const list = await listMine(pool, req.user.id);
    const row = (s) => `<tr data-slip="${s.id}" data-opened="${s.opened_at ? 1 : 0}"><td data-label="달"><a href="/payslips/${s.id}">${s.month}</a></td><td class="day" data-label="지급일">${s.pay_on}</td>
<td class="day" data-label="제공한 때">${fmtDate(s.given_at)}</td><td class="day" data-label="처음 연 때">${s.opened_at ? fmtDate(s.opened_at) : '<span class="tag amber">아직 안 열었음</span>'}</td></tr>`;
    res.send(page(req, '내 명세서', `<h1>내 명세서</h1>
${list.length === 0 ? '<div class="card"><p>아직 제공된 명세서가 없습니다.</p></div>' : `<table class="cards"><thead><tr><th>달</th><th>지급일</th><th>제공한 때</th><th>처음 연 때</th></tr></thead><tbody>
${list.map(row).join('\n')}
</tbody></table>`}
<p class="meta">처음 연 때는 급여 담당과 급여 확정 담당도 봅니다. 열었다는 것뿐이고 내용이 맞다고 확인했다는 뜻은 아닙니다.</p>`));
  });

  // 남의 명세서를 열기 전: 누구의 어느 달인지와 까닭 칸만 있다.
  async function askReason(req, res, found, { status = 200, error = '', reason = '' } = {}) {
    res.status(status).send(page(req, '명세서 열기', `<h1>${found.month} ${esc(found.display_name)} 명세서 열기</h1>
${errorLine(error)}
<form class="card" method="post" action="/payslips/${found.id}/open">${csrfField(req)}<input type="hidden" name="after" value="${await lastViewOf(pool, found.id, req.user.id)}">
<label>여는 까닭 <input name="reason" value="${esc(reason)}" maxlength="${TEXT_MAX}" required></label>
<button class="primary">까닭을 남기고 열기</button></form>
<p class="meta">열 때마다 남습니다. 적은 까닭은 내 이름, 시각과 함께 본인의 명세서 아래에 그대로 나옵니다. 건강 같은 개인 사정은 적지 마세요.</p>`));
  }

  r.get('/payslips/:id', async (req, res) => {
    const found = await findSlip(pool, req.params.id);
    if (found?.given && isOwnPayslip(req.user, found)) {
      const view = await openOwn(pool, { found, req });
      if (view.first && req.counts.payslips > 0) req.counts.payslips -= 1;   // 메뉴의 숫자는 열기 전에 세었다
      return res.send(page(req, `${found.month} 급여명세서`, slipPage(view, '<p class="meta no-print"><a href="/payslips">내 명세서</a> · 종이로 뽑으려면 브라우저의 인쇄(Ctrl+P)를 누르세요.</p>')));
    }
    if (found?.started && canOpenPayslip(req.user, found)) return askReason(req, res, found);
    notFound(req, res);
  });

  r.post('/payslips/:id/open', async (req, res) => {
    const found = await findSlip(pool, req.params.id);
    if (!found?.started || !canOpenPayslip(req.user, found)) {
      // 자기 것을 이 주소로 연 것은 거부로 남길 일이 아니다.
      if (found && !isOwnPayslip(req.user, found)) await record(pool, req, { action: 'payslip.open', resourceType: 'user', resourceId: found.user_id, result: 'denied', detail: { month: found.month, slip_id: Number(found.id) } });
      return notFound(req, res);
    }
    const values = fieldsOf(req, ['reason', 'after']);
    let view;
    try {
      view = await openWithReason(pool, { found, values, req });
    } catch (e) {
      if (!(e instanceof PayrollError)) throw e;
      return askReason(req, res, found, { status: e.status, error: e.message, reason: e.status === 400 ? values.reason : '' });
    }
    res.send(page(req, `${found.month} ${found.display_name} 급여명세서`, slipPage(view, `<div class="no-print"><p class="meta"><a href="/payroll/${found.month}/delivery">${found.month} 명세서 전달</a></p>
<p class="ok">까닭을 남기고 열었습니다. 이번 한 번만 보입니다. 전달할 종이가 필요하면 지금 인쇄(Ctrl+P)하세요.</p></div>`)));
  });

  return r;
}

// ── 제공과 전달 ─────────────────────────────────
const STATUS = {
  provided: ['', '제공'], needed: [' amber', '다른 방법으로 전달해야 함'], delivered: ['', '전달함'], failed: [' red', '전달 실패'],
};
const methodText = (m) => ({ screen: '화면', ...METHODS })[m] ?? '';
const statusTag = (s) => `<span class="tag${STATUS[s][0]}">${STATUS[s][1]}</span>`;

function boardBody(req, { run, today, started, rows, todo }, { error = '', values = {} } = {}) {
  const { month } = run, canWrite = canManagePayroll(req.user);
  const count = (status) => rows.filter((s) => s.last?.status === status).length;
  // 제공한 뒤에 로그인할 수 없게 됐는데 열지도 않은 사람. 제공한 것은 그대로라 챙길 것으로 세지 않고 따로 알린다.
  const lost = (s) => s.last?.status === 'provided' && !s.can_login && !s.opened_at;
  const lostCount = rows.filter(lost).length;

  const historyLine = (d) => `<li>${statusTag(d.status)} ${d.on_day}${d.method ? ` · ${methodText(d.method)}` : ''}${d.note ? ` · ${esc(d.note)}` : ''} <span class="meta">${esc(d.by)} · ${fmtDate(d.created_at)}</span></li>`;
  const form = (s) => {
    const v = values.id === s.id ? values : {};
    const option = (key, label, chosen) => `<option value="${key}"${chosen === key ? ' selected' : ''}>${label}</option>`;
    return `<details${values.id === s.id ? ' open' : ''}><summary>전달 적기</summary>
<form method="post" action="/payroll/slips/${s.id}/delivery">${csrfField(req)}<input type="hidden" name="last" value="${s.last.id}">
<label>결과 <select name="status" required>${option('delivered', '전달함', v.status)}${option('failed', '전달 실패(반송)', v.status)}</select></label>
<label>방법 <select name="method" required><option value="">고르세요</option>${Object.entries(METHODS).map(([k, label]) => option(k, label, v.method)).join('')}${s.history[0].status === 'provided' ? option('screen', '화면 (못 봤다고 함 · 실패에만)', v.method) : ''}</select></label>
<label>전달했거나 실패를 안 날 <input type="date" name="on_day" value="${esc(v.on_day)}" min="${month}-01" max="${today}" required></label>
<label>메모 <small>(없어도 됩니다. 주소와 연락처는 적지 마세요)</small> <input name="note" value="${esc(v.note)}" maxlength="${TEXT_MAX}"></label>
<button class="primary">적기</button></form></details>`;
  };
  const row = (s) => `<tr id="s-${s.id}" data-slip="${s.id}" data-status="${s.last.status}" data-opened="${s.opened_at ? 1 : 0}"><td data-label="누구"><a href="/payslips/${s.id}">${esc(s.display_name)}</a> <span class="meta">${esc(s.staff_no)} · ${esc(s.department_name)}</span></td>
<td data-label="지금 상태">${statusTag(s.last.status)}${TODO.includes(s.last.status) ? '<br><span class="meta">주소는 인사 담당에게 확인</span>' : ''}${lost(s) ? '<br><span class="tag amber">지금은 로그인할 수 없음</span>' : ''}</td>
<td class="day" data-label="본인이 처음 연 때">${s.opened_at ? fmtDate(s.opened_at) : '열지 않음'}</td>
<td data-label="이력"><ul class="ships">${s.history.map(historyLine).join('')}</ul>${canWrite ? form(s) : ''}</td></tr>`;

  const cannot = rows.filter((s) => !s.can_login).length;
  const before = `<section class="card"><p>아직 제공하지 않았습니다. 지금 누르면 ${rows.length - cannot}명은 화면으로 제공되고, 로그인할 수 없는 ${cannot}명은 다른 방법으로 전달해야 합니다.</p>
${canWrite ? `<form method="post" action="/payroll/${month}/provide">${csrfField(req)}<button class="primary">명세서 제공</button></form>` : '<p class="meta">명세서 제공은 급여 담당이 누릅니다.</p>'}</section>`;
  return `<p class="meta"><a href="/payroll?month=${month}">월급</a></p>
<h1>${month} 명세서 전달</h1>
${errorLine(error)}
<p data-total="${rows.length}" data-todo="${todo}"><b>전체 ${rows.length}명 · 제공 ${count('provided')}${count('delivered') > 0 ? ` · 다른 방법으로 전달 ${count('delivered')}` : ''} · 챙길 것 ${todo}</b></p>
${lostCount === 0 ? '' : `<p class="notice">제공한 뒤 로그인할 수 없게 됐는데 열어 보지 않은 사람이 ${lostCount}명 있습니다. 챙길 것에는 세지 않았습니다. 다른 방법으로 전달했으면 적어 주세요.</p>`}
${!started ? before : `<table class="cards"><thead><tr><th>누구</th><th>지금 상태</th><th>본인이 처음 연 때</th><th>이력</th></tr></thead><tbody>
${rows.map(row).join('\n')}
</tbody></table>
<p class="meta">안 열었다고 제공하지 않은 것은 아니고, 열었다고 내용을 확인한 것도 아닙니다. 이 앱은 메일을 보내지 않습니다. 밖에서 전달한 것을 적기만 합니다.</p>
<p class="meta">이름을 누르면 명세서를 엽니다. 남의 것은 까닭을 먼저 적습니다.</p>`}`;
}

// 역할 검사와 거부 기록, Cache-Control 은 payroll.js 의 문이 이미 했다. page 와 errorPage 도 거기 것을 쓴다.
export function deliveryRoutes(pool, { page, errorPage, isMonth }) {
  const r = express.Router();
  const runOf = async (db, month) => liveOf(await runsOf(db, month));

  async function sendBoard(req, res, month, { status = 200, ...more } = {}) {
    const view = await readTx(pool, async (db) => {
      const run = await runOf(db, month);
      return run?.status === 'confirmed' ? readDelivery(db, run) : null;
    });
    if (!view) return notConfirmed(req, res, month);
    res.status(status).send(page(req, `${month} 명세서 전달`, boardBody(req, view, more)));
  }
  const notConfirmed = (req, res, month, message = '아직 확정하지 않은 달입니다. 확정한 다음에 제공합니다.') => errorPage(
    req, res, 409, '제공할 수 없는 달', message, `<a href="/payroll?month=${month}">${month} 월급으로</a>`);

  r.get('/payroll/:month/delivery', async (req, res) => {
    if (!isMonth(req.params.month)) return notFound(req, res);
    await sendBoard(req, res, req.params.month);
  });

  r.post('/payroll/:month/provide', async (req, res) => {
    const { month } = req.params;
    if (!isMonth(month)) return notFound(req, res);
    try {
      await provide(pool, { run: await runOf(pool, month), req });
    } catch (e) {
      if (!(e instanceof PayrollError)) throw e;
      return notConfirmed(req, res, month, e.message);
    }
    res.redirect(`/payroll/${month}/delivery`);
  });

  r.post('/payroll/slips/:id/delivery', async (req, res) => {
    const found = await findSlip(pool, req.params.id);
    if (!found) return notFound(req, res);
    const values = fieldsOf(req, ['status', 'method', 'on_day', 'note', 'last']);
    try {
      await addDelivery(pool, { found, values, req });
    } catch (e) {
      if (!(e instanceof PayrollError)) throw e;
      return sendBoard(req, res, found.month, { status: e.status, error: e.message, values: { ...values, id: found.id } });
    }
    res.redirect(`/payroll/${found.month}/delivery#s-${found.id}`);
  });

  return r;
}
