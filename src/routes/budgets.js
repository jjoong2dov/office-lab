// 부서 경비 화면 (78편): 부서의 달 예산과 결재 난 돈, 결재 중인 돈, 남은 돈. 숫자는 모두 budgets.js 가 센다.
// 볼 수 없는 부서와 없는 부서는 같은 404 다. 예산을 정하는 것은 경영지원팀 부서장뿐이고(아니면 어느 부서든 403), 거부된 저장은 budget.write 의 denied 로 남긴다.
import express from 'express';
import { requireLogin } from '../auth.js';
import { record } from '../audit.js';
import { BUDGET_MAX, REASON_MAX, isMonth, readBudget, setBudget } from '../budgets.js';
import { TaskError } from '../tasks.js';
import { layout, esc, csrfField, fmtDate, notFound } from '../views.js';

const FIELDS = ['department_id', 'month', 'amount', 'reason', 'rev'];
// 요청에서 쓰는 칸만, 글자 하나인 것만 읽는다.
const pick = (from) => Object.fromEntries(FIELDS.map((k) => [k, typeof from?.[k] === 'string' ? from[k] : '']));

const won = (n) => `${n.toLocaleString('ko-KR')}원`;
const money = (n) => (n === null ? '<span class="meta">정하지 않음</span>' : n < 0 ? `<b class="over">${won(n)}</b>` : won(n));
// 경비 화면의 '지급 대기' 와 달리, 여기서는 결재가 났는지만 가른다.
const STATUS = { pending: ['결재 중', ' amber'], payable: ['결재 남', ''], confirmed: ['결재 남', ''] };
const PARTS = [['amount', '예산'], ['approved', '결재 난 돈'], ['pending', '결재 중인 돈'], ['left', '남은 돈']];

function linesPart(b) {
  if (!b.inside) return '<p class="meta">다른 부서는 합친 숫자만 보입니다. 누가 무엇에 썼는지는 그 부서의 부서장이 봅니다.</p>';
  const row = (c) => `<tr data-claim="${c.id}" data-status="${c.status}"><td class="day" data-label="올린 날">${c.submitted_on}</td><td class="day" data-label="쓴 날">${c.spent_on}</td>
${b.seesAll ? `<td data-label="누가">${esc(c.user_name)}</td>` : ''}<td data-label="항목">${esc(c.category)}</td><td class="num" data-label="금액">${won(c.amount)}</td>
<td data-label="상태"><span class="tag${STATUS[c.status][1]}">${STATUS[c.status][0]}</span></td><td data-label="문서">${c.canOpen ? `<a href="/approvals/${c.doc_id}" aria-label="청구 ${c.id}번 문서">문서 보기</a>` : '<span class="meta">-</span>'}</td></tr>`;
  return `<h2>${b.seesAll ? '우리 부서가 올린 경비' : '내가 올린 경비'}</h2>
${b.lines.length ? `<table class="cards"><thead><tr><th>올린 날</th><th>쓴 날</th>${b.seesAll ? '<th>누가</th>' : ''}<th>항목</th><th class="num">금액</th><th>상태</th><th>문서</th></tr></thead><tbody>
${b.lines.map(row).join('\n')}
</tbody></table>` : '<div class="card"><p class="meta">이 달에 센 경비가 없습니다.</p></div>'}
${b.others?.count > 0 ? `<p>결재 중: 다른 사람 것 ${b.others.count}건, ${won(b.others.amount)}</p>` : ''}
<p class="meta">반려되거나 회수한 것은 세지 않고, 여기에도 나오지 않습니다.</p>`;
}

function setPart(req, b, typed) {
  if (!b.canChange) return '';
  const first = b.budget === null;
  return `<h2>${esc(b.department.name)} ${b.month} 예산 ${first ? '정하기' : '바꾸기'}</h2>
<form class="card" method="post" action="/budgets">${csrfField(req)}
<input type="hidden" name="department_id" value="${b.department.id}"><input type="hidden" name="month" value="${b.month}"><input type="hidden" name="rev" value="${b.budget?.rev ?? 0}">
<label>예산 <small>(원, 쉼표 없이)</small> <input type="number" name="amount" value="${esc(typed?.amount ?? b.amount ?? '')}" min="0" max="${BUDGET_MAX}" step="1" required></label>
<label>까닭 <small>(${first ? '처음 정할 때는 비워도 됩니다' : '꼭 적어 주세요'}, ${REASON_MAX}자까지)</small> <input name="reason" value="${esc(typed?.reason ?? '')}" maxlength="${REASON_MAX}"${first ? '' : ' required'}></label>
<button class="primary">${first ? '정하기' : '바꾸기'}</button></form>`;
}

function logPart(log) {
  if (log.length === 0) return '';
  return `<h2>예산이 바뀐 이력</h2>
<table class="cards"><thead><tr><th>언제</th><th>누가</th><th class="num">전</th><th class="num">후</th><th>까닭</th></tr></thead><tbody>
${log.map((l) => `<tr><td class="meta" data-label="언제">${esc(fmtDate(l.created_at))}</td><td data-label="누가">${esc(l.actor)}</td><td class="num" data-label="전">${money(l.old_amount)}</td>
<td class="num" data-label="후">${won(l.new_amount)}</td><td class="reason" data-label="까닭">${l.reason === null ? '<span class="meta">-</span>' : esc(l.reason)}</td></tr>`).join('\n')}
</tbody></table>`;
}

function departmentsPart(b) {
  if (b.departments === null) return '';
  const cells = (d) => PARTS.map(([key, label]) => `<td class="num" data-label="${label}">${money(d[key])}</td>`).join('');
  return `<h2>모든 부서</h2>
<table class="cards"><thead><tr><th>부서</th>${PARTS.map(([, label]) => `<th class="num">${label}</th>`).join('')}</tr></thead><tbody>
${b.departments.map((d) => `<tr data-dept="${d.id}"><td data-label="부서"><a href="/budgets?month=${b.month}&amp;department=${d.id}">${esc(d.name)}</a></td>${cells(d)}</tr>`).join('\n')}
</tbody></table>`;
}

// typed 는 저장하지 못한 { amount, reason }. 정하는 칸이 있으면 거기에, 없으면(지난달) 따로 돌려준다.
function budgetPage(req, b, { error = '', typed = null } = {}) {
  const dept = b.departments === null ? `&amp;department=${b.department.id}` : '';
  const move = (month, label) => (month === null ? '' : `<a class="btn ghost" href="/budgets?month=${month}${dept}">${label}</a>`);
  const data = PARTS.map(([key]) => `data-${key}="${b[key] ?? 'none'}"`).join(' ');
  return layout(req, {
    title: '부서 경비', active: 'budgets',
    body: `${b.inside ? '' : `<p class="meta"><a href="/budgets?month=${b.month}">모든 부서</a></p>`}
<h1>부서 경비</h1>
${error ? `<p class="error" role="alert">${esc(error)}</p>` : ''}
${typed && !b.canChange ? `<div class="card"><p class="meta">저장되지 않은, 적던 것입니다.</p><p class="post-body">${esc(typed.amount)}\n${esc(typed.reason)}</p></div>` : ''}
<div class="row tabs">${move(b.previous, '앞달')}<b>${b.month}${b.month === b.thisMonth ? ' (이번 달)' : ''}</b>${move(b.next, '다음 달')}</div>
<div class="card"><h2>${esc(b.department.name)}</h2>
<dl class="budget" data-budget="${b.department.id}" ${data}>
${PARTS.map(([key, label]) => `<div data-part="${key}"><dt>${label}</dt><dd>${money(b[key])}</dd></div>`).join('\n')}
</dl></div>
<p class="meta">경비 청구만 셉니다. 발주와 월급은 들어 있지 않습니다. 결재를 올린 날의 달, 올린 때의 부서에서 뺍니다.</p>
<p class="meta">결재 난 돈은 승인된 경비이고, 돈을 보냈다는 뜻이 아닙니다. 남은 돈은 예산에서 결재 난 돈과 결재 중인 돈을 모두 뺀 것입니다.</p>
${linesPart(b)}
${departmentsPart(b)}
${setPart(req, b, typed)}
${logPart(b.log)}`,
  });
}

export function budgetRoutes(pool) {
  const r = express.Router();
  r.use('/budgets', requireLogin, (req, res, next) => { res.set('Cache-Control', 'private, no-store'); next(); });

  const messagePage = (req, res, status, title, text) => res.status(status).send(layout(req, {
    title, active: 'budgets',
    body: `<div class="empty"><h1>${esc(title)}</h1><p>${esc(text)}</p><p><a href="/budgets">부서 경비로</a></p></div>`,
  }));

  r.get('/budgets', async (req, res) => {
    const { month, department } = req.query;
    if (month !== undefined && !isMonth(month)) return messagePage(req, res, 400, '볼 수 없는 달', '달은 2027-01 처럼 적어 주세요.');
    const b = await readBudget(pool, req.user, { month, departmentId: department, all: department === undefined });
    if (!b) return notFound(req, res);
    res.send(budgetPage(req, b));
  });

  r.post('/budgets', async (req, res) => {
    const values = pick(req.body);
    let saved;
    try {
      saved = await setBudget(pool, { values, req });
    } catch (e) {
      if (!(e instanceof TaskError)) throw e;
      if (e.status === 403) {
        await record(pool, req, { action: 'budget.write', resourceType: 'dept_budget', result: 'denied' });
        return messagePage(req, res, 403, '할 수 없습니다', e.message);
      }
      // 부서나 달이 틀렸으면 어디에 적던 것인지 모른다. 엉뚱한 부서의 칸에 넣지 않고 글로만 돌려준다.
      const b = isMonth(values.month) ? await readBudget(pool, req.user, { month: values.month, departmentId: values.department_id }) : null;
      if (b) return res.status(e.status).send(budgetPage(req, b, { error: e.message, typed: values }));
      return messagePage(req, res, e.status, '저장하지 않았습니다', `${e.message} 적던 금액: ${values.amount || '없음'} · 적던 까닭: ${values.reason || '없음'}`);
    }
    res.redirect(`/budgets?month=${saved.month}&department=${saved.departmentId}`);
  });

  return r;
}
