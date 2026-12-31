// 올린 월급의 화면 조각 (48편): 저장한 명세, 확정 전 점검, 정정. HTML 만 만든다. 읽고 쓰는 일은 pay-runs.js, 주소는 payroll.js 에 있다.
import { won } from '../pay-calc.js';
import { NO_PREVIOUS, UNKNOWN } from '../pay-compare.js';
import { payOnRange } from '../pay-runs.js';
import { LABEL_MAX, TEXT_MAX } from '../payroll.js';
import { canDecidePayroll, canManagePayroll, canMarkPaySeen } from '../policy.js';
import { esc, csrfField, fmtDate } from '../views.js';

export const NOTICE = '<p class="notice">학습용 계산입니다. 실제 급여는 근로계약·급여 규정과 법정 기준을 확인하세요.</p>';
export const errorLine = (error) => (error ? `<p class="error" role="alert">${esc(error)}</p>` : '');
export const stamp = (r) => `${r.by === null ? '처음 자료' : esc(r.by)} · ${fmtDate(r.created_at)}`;

const KEEP = '<p class="notice">원래 확정본은 보존합니다. 차액의 지급·반환 시점과 방법은 따로 확인합니다.</p>';
const STATUS = { submitted: [' amber', '올림 · 확정 전'], returned: [' gray', '돌려보냄'], confirmed: ['', '확정'] };
export const statusTag = (run) => `<span class="tag${STATUS[run.status][0]}" data-status="${run.status}">${STATUS[run.status][1]}</span>`;
const signed = (n) => `${n > 0 ? '+' : ''}${won(n)}`;
const minutesText = (n) => (n === null ? '모름' : `${n}분`);

// 처리 안 한 정정. 어느 달을 열어도, 계산할 수 없는 달이어도 월급 화면 맨 위에 보인다.
export const openBox = (list) => (list.length === 0 ? '' : `<section class="card" data-open-corrections="${list.length}"><h2>정정 <span class="tag amber">처리 전 ${list.length}건</span></h2>
<ul>${list.map((c) => `<li data-correction="${c.id}"><a href="/payroll/${c.month}/${c.user_id}#corrections">${c.month} ${esc(c.display_name)}</a> ${esc(c.label)} <b>${signed(c.amount)}</b> <span class="meta">${stamp(c)}</span></li>`).join('')}</ul>${KEEP}</section>`);

// ── 한 달 ─────────────────────────────────────
// 올린 것의 상태. 돌려받아 다시 초안이면 돌려보낸 까닭.
export function runState({ month, run, runs }) {
  const at = `/payroll/${month}`;
  if (run) {
    const done = run.status !== 'confirmed' ? '' : `<dt>확정</dt><dd>${esc(run.decider)} · ${fmtDate(run.decided_at)}</dd>
<dt>지급 확인</dt><dd>${run.paid_on ? `${run.paid_on} · ${esc(run.payer)}` : '아직 적지 않음'} <span class="meta">확정은 송금이 아닙니다.</span></dd>`;
    return `<section class="card"><dl class="fields">
<dt>올림</dt><dd>${run.version}번째 · ${esc(run.submitter)} · ${fmtDate(run.submitted_at)}</dd><dt>지급일</dt><dd>${run.pay_on}</dd>
${done}</dl><p><a class="btn" href="${at}/review">${done ? '점검한 내용' : '달라진 사람 점검'}</a>${done ? ` <a class="btn ghost" href="${at}/delivery">명세서 전달</a>` : ''}</p></section>`;
  }
  const last = runs[0];
  return !last ? '' : `<section class="card"><p><span class="tag amber">돌려받음</span> ${last.version}번째로 올린 것 · ${esc(last.decider)} · ${fmtDate(last.decided_at)}</p>
<p>${esc(last.return_note)}</p><p><a href="${at}/review">그때의 점검 화면</a></p></section>`;
}

// 급여 담당이 한 달에 하는 일: 초안이면 올리기, 확정했으면 지급 확인. values 는 틀렸을 때 되돌려 줄 값이다.
export function monthForms(req, { month, today, run, count, blocked }, values = {}) {
  if (!canManagePayroll(req.user)) return '';
  const at = `/payroll/${month}`, { from, to } = payOnRange(month);
  if (!run && count > 0) {
    return `<h2 id="submit">확정 담당에게 올리기</h2>
${blocked > 0 ? `<p class="meta">계산이 끝나지 않은 사람이 ${blocked}명 있어 아직 올릴 수 없습니다.</p>` : `<form class="card" method="post" action="${at}/submit">${csrfField(req)}
<label>지급일 <input type="date" name="pay_on" value="${esc(values.pay_on)}" min="${from}" max="${to}" required></label>
<button class="primary">올리기</button></form>`}
<p class="meta">올리는 순간의 금액과 근거가 저장됩니다. 올린 사람은 확정하지 못합니다. 그래서 급여 일을 혼자 하는 회사는 이 절차를 그대로 쓸 수 없습니다.</p>`;
  }
  if (run?.status !== 'confirmed' || run.paid_on) return '';
  return `<h2 id="paid">지급 확인</h2>
<form class="card" method="post" action="${at}/paid">${csrfField(req)}
<label>실제로 보낸 날 <input type="date" name="paid_on" value="${esc(values.paid_on)}" min="${from}" max="${today}" required></label>
<button class="primary">지급 확인 적기</button></form>
<p class="meta">한 번만 적고 고치지 못합니다. 이 앱은 돈을 보내지 않습니다.</p>`;
}

// ── 저장한 한 사람 ───────────────────────────────
// correction 은 정정 칸에, settle { id, settled_on, settled_how } 는 그 정정의 처리 칸에 되돌려 줄 값이다.
export function slipBody(req, { month, run, slip, corrections, today }, { error = '', correction = {}, settle = {} }) {
  const canWrite = canManagePayroll(req.user), at = `/payroll/${month}/${slip.user_id}`;
  const lineRow = (l) => `<tr data-line="${l.code}" data-amount="${l.amount}"><td data-label="줄">${esc(l.label)}</td><td class="reason" data-label="근거">${esc(l.basis)}</td><td class="num" data-label="금액">${won(l.amount)}</td></tr>`;
  const settleForm = (x) => {
    const v = settle.id === x.id ? settle : {};
    return `<form method="post" action="/payroll/corrections/${x.id}/settle">${csrfField(req)}
<label>처리한 날 <input type="date" name="settled_on" value="${esc(v.settled_on)}" min="${month}-01" max="${today}" required></label>
<label>방법 <input name="settled_how" value="${esc(v.settled_how)}" maxlength="${TEXT_MAX}" required></label><button>처리함으로 적기</button></form>`;
  };
  const stateOf = (x) => (x.settled_on
    ? `<span class="tag gray">처리함</span> ${x.settled_on} · ${esc(x.settled_how)} <span class="meta">${esc(x.settler)}</span>`
    : `<span class="tag amber">처리 전</span>${canWrite ? settleForm(x) : ''}`);
  const correctionRow = (x) => `<tr data-correction="${x.id}"><td data-label="이름">${esc(x.label)}</td><td class="num" data-label="금액">${signed(x.amount)}</td><td class="reason" data-label="이유">${esc(x.reason)}<br><span class="meta">${stamp(x)}</span></td>
<td data-label="처리">${stateOf(x)}</td></tr>`;
  const correctionForm = !canWrite ? '' : `<form class="card" method="post" action="${at}/corrections">${csrfField(req)}
<label>이름 <input name="label" value="${esc(correction.label)}" maxlength="${LABEL_MAX}" required></label>
<label>금액 <small>(원, 더 줬으면 -80000)</small> <input name="amount" value="${esc(correction.amount)}" required></label>
<label>이유 <input name="reason" value="${esc(correction.reason)}" maxlength="${TEXT_MAX}" required></label>
<button class="primary">정정 붙이기</button></form>
<p class="meta">다음 달 월급에 저절로 더하거나 빼지 않습니다. 고치거나 지우지 못합니다. 이름과 이유, 처리한 방법은 본인의 명세서에 그대로 나옵니다. 건강 같은 개인 사정은 적지 마세요.</p>`;
  const correctionPart = run.status !== 'confirmed' ? '' : `<h2 id="corrections">정정</h2>
${KEEP}
${corrections.length === 0 ? '<p class="meta">정정이 없습니다.</p>' : `<table class="cards"><thead><tr><th>이름</th><th class="num">금액</th><th>이유</th><th>처리</th></tr></thead><tbody>${corrections.map(correctionRow).join('\n')}</tbody></table>`}
${correctionForm}`;
  return `<p class="meta"><a href="/payroll?month=${month}">월급</a> · <a href="/payroll/${month}/review">점검</a></p>
<h1>${month} ${esc(slip.display_name)} ${esc(slip.title)} ${statusTag(run)}</h1>
${errorLine(error)}
${NOTICE}
<p class="meta">${esc(slip.staff_no)} · ${esc(slip.department_name)} · 지급일 ${run.pay_on}. 이름·부서·직급도 금액도 올릴 때(${fmtDate(run.submitted_at)}) 저장한 값입니다.</p>
<h2>줄과 근거</h2>
<table class="cards"><thead><tr><th>줄</th><th>근거</th><th class="num">금액</th></tr></thead><tbody>
${slip.lines.map(lineRow).join('\n')}
<tr data-sum="gross"><th scope="row">총액</th><td data-label="근거">더하고 뺀 줄의 합</td><td class="num" data-label="금액"><b>${won(slip.gross)}</b></td></tr>
<tr data-sum="net"><th scope="row">공제를 뺀 금액</th><td data-label="근거">${won(slip.gross)} - ${won(-slip.deduct)}</td><td class="num" data-label="금액"><b>${won(slip.net)}</b></td></tr>
</tbody></table>
<section class="card"><dl class="fields"><dt>정한 시간 안</dt><dd>${minutesText(slip.work_minutes)}</dd><dt>정한 시간 밖</dt><dd>${minutesText(slip.extra_minutes)}</dd></dl></section>
${correctionPart}`;
}

// ── 확정 전 점검 ─────────────────────────────────
// view 는 readReview 의 결과와 그달의 버전들(runs). 지난 버전은 보기만 한다.
export function reviewBody(req, { runs, run, prev, slips, prevSlips, changed }, { error = '', values = {} }) {
  const { month } = run, at = `/payroll/${month}`;
  const open = run.status === 'submitted' && run === runs[0];
  const version = `${csrfField(req)}<input type="hidden" name="version" value="${run.version}">`;

  const lineText = (l) => `<span data-line="${l.code}" data-before="${l.before}" data-after="${l.after}">${esc(l.label)} ${won(l.before)} → <b>${won(l.after)}</b> <small>(${signed(l.after - l.before)})</small></span>`;
  const reasonTag = (text) => `<span class="tag${[UNKNOWN, NO_PREVIOUS].includes(text) ? ' amber' : ''}">${text}</span>`;
  const seenCell = (c) => {
    if (c.seen) return `<span class="tag gray">봤음</span> <span class="meta">${esc(c.seen.by)} · ${fmtDate(c.seen.seen_at)}</span>`;
    if (!open) return '보지 않음';
    if (canMarkPaySeen(req.user, { userId: c.user_id, approver: c.approver }, run)) return `<form method="post" action="${at}/review/${c.user_id}/seen">${version}<button>봤음</button></form>`;
    return Number(c.user_id) === req.user.id ? '<span class="meta">자기 것은 누를 수 없음</span>' : '아직 안 봄';
  };
  const changedRow = (c) => {
    const note = c.gone ? ' · 이번에 없음' : c.added ? ' · 새로 생김' : '';
    const diff = c.net_after - c.net_before;
    return `<tr id="p-${c.user_id}" data-person="${c.user_id}" data-net-diff="${diff}" data-seen="${c.seen ? 1 : 0}"><td data-label="누구"><a href="/payroll/${c.gone ? prev.month : month}/${c.user_id}">${esc(c.slip.display_name)}</a> <span class="meta">${esc(c.slip.department_name)} ${esc(c.slip.title)}${note}</span></td>
<td data-label="달라진 줄">${c.lines.map(lineText).join('<br>') || '달라진 줄 없음'}</td>
<td class="num" data-label="실수령액">${won(c.net_before)} → <b>${won(c.net_after)}</b><br><span class="meta">${diff === 0 ? '같음' : signed(diff)}</span></td>
<td data-label="까닭">${c.reasons.map(reasonTag).join(' ')}</td><td data-label="봤음">${seenCell(c)}</td></tr>`;
  };

  const total = (list, key) => list.reduce((n, s) => n + s[key], 0);
  const totalRow = (label, before, after, text) => `<tr><th scope="row">${label}</th><td class="num" data-label="${prev?.month ?? '앞선 달'}">${prev ? text(before) : NO_PREVIOUS}</td><td class="num" data-label="${month}">${text(after)}</td><td class="num" data-label="차이">${prev ? `${after > before ? '+' : ''}${text(after - before)}` : '-'}</td></tr>`;
  const sumRow = (label, key) => totalRow(label, total(prevSlips ?? [], key), total(slips, key), won);
  const versionRow = (x) => `<tr><td data-label="버전">${x === run ? `${x.version}번째 (지금 보는 것)` : `<a href="${at}/review?version=${x.version}">${x.version}번째</a>`} ${statusTag(x)}</td><td data-label="올림">${esc(x.submitter)} · ${fmtDate(x.submitted_at)}</td><td data-label="결정">${x.decider ? `${esc(x.decider)} · ${fmtDate(x.decided_at)}` : '-'}${x.return_note ? `<br>${esc(x.return_note)}` : ''}</td></tr>`;

  const left = changed.filter((c) => !c.seen).length;
  let actions = '';
  if (open && canDecidePayroll(req.user)) {
    actions = `<h2>확정하거나 돌려보내기</h2>
${Number(run.submitted_by) === req.user.id ? '<p class="notice">올린 사람은 확정하지 못합니다. 두 역할을 다 가졌어도 그렇습니다.</p>' : `<form class="card" method="post" action="${at}/confirm">${version}
<p>${left > 0 ? `아직 보지 않은 사람이 ${left}명 있습니다. 모두 본 다음에 확정됩니다.` : '달라진 사람을 모두 봤습니다.'} 확정하면 잠깁니다. 확정은 송금이 아닙니다.</p><button class="primary">확정</button></form>`}
<form class="card" method="post" action="${at}/return">${version}
<label>돌려보내는 까닭 <input name="note" value="${esc(values.note)}" maxlength="${TEXT_MAX}" required></label><button>돌려보내기</button></form>`;
  } else if (open) actions = '<p class="notice">확정하고 돌려보내는 것은 급여 확정 담당이 합니다.</p>';

  return `<p class="meta"><a href="/payroll?month=${month}">월급</a></p>
<h1>${month} 월급 점검 ${statusTag(run)}</h1>
${errorLine(error)}
${NOTICE}
<p data-people="${slips.length}" data-changed="${changed.length}"><b>전체 ${slips.length}명 가운데 달라진 사람 ${changed.length}명</b>${prev ? ` <span class="meta">새로 생긴 사람 ${changed.filter((c) => c.added).length}명 · 이번에 없는 사람 ${changed.filter((c) => c.gone).length}명</span>` : ''}</p>
<p class="meta">${run.version}번째로 올린 것 · 올린 사람 ${esc(run.submitter)} · 지급일 ${run.pay_on} · 견주는 달: ${prev ? `${prev.month} 확정본` : `${NO_PREVIOUS}. 모두를 봐야 합니다`}</p>
<table class="cards"><thead><tr><th>전체 합계</th><th class="num">${prev?.month ?? '앞선 달'}</th><th class="num">${month}</th><th class="num">차이</th></tr></thead><tbody>
${totalRow('사람', prevSlips?.length ?? 0, slips.length, (n) => `${n}명`)}
${sumRow('총액', 'gross')}
${sumRow('공제', 'deduct')}
${sumRow('실수령액', 'net')}
</tbody></table>
<h2>달라진 사람</h2>
<p class="meta">실수령액이 같아도 항목이 하나라도 다르면 나옵니다. 까닭은 앱이 아는 것만 붙였고, 까닭이 붙었다고 금액이 맞다는 뜻은 아닙니다.</p>
<p class="meta">급여 확정 담당은 자기 월급에 봤음을 누를 수 없습니다. 급여 담당이 누릅니다.</p>
${changed.length === 0 ? '<div class="card"><p>달라진 사람이 없습니다.</p></div>' : `<table class="cards"><thead><tr><th>누구</th><th>달라진 줄</th><th class="num">실수령액</th><th>까닭</th><th>봤음</th></tr></thead><tbody>
${changed.map(changedRow).join('\n')}
</tbody></table>`}
${actions}
<p class="meta">올린 사람과 확정하는 사람이 달라야 합니다. 급여 일을 혼자 하는 회사는 이 절차를 그대로 쓸 수 없습니다.</p>
<h2>올린 버전</h2>
<table class="cards"><thead><tr><th>버전</th><th>올림</th><th>결정</th></tr></thead><tbody>${runs.map(versionRow).join('\n')}</tbody></table>`;
}
