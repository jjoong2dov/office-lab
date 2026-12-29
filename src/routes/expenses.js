// 경비 화면: 내 청구 목록. 늘 로그인한 사람 자신의 것만 읽는다 (다른 사람을 가리키는 주소가 없다). 청구는 결재 문서로 올린다.
import express from 'express';
import { requireLogin } from '../auth.js';
import { ASK_ACCOUNTING, NOT_PAID, STATUS_NAMES, expenseFormId, expensesOf } from '../expenses.js';
import { layout, esc } from '../views.js';

const STATUS_TAGS = { pending: 'amber', payable: '', confirmed: '', released: 'gray' };
const num = (n) => n.toLocaleString('ko-KR');

export function expenseRoutes(pool) {
  const r = express.Router();

  r.get('/expenses', requireLogin, async (req, res) => {
    const [{ claims, payable }, formId] = await Promise.all([expensesOf(pool, req.user.id), expenseFormId(pool)]);
    const row = (c) => `<tr data-claim="${c.id}"><td class="day" data-label="쓴 날">${esc(c.spent_on)}</td><td data-label="항목">${esc(c.category)}${c.by_card ? ' <span class="tag gray">카드</span>' : ''}</td><td class="num" data-label="금액">${num(c.amount)}원</td>
<td data-label="상태"><span class="tag ${STATUS_TAGS[c.status]}">${STATUS_NAMES[c.status]}</span></td><td class="num" data-label="영수증">${c.receipts}개</td>
<td data-label="문서"><a href="/approvals/${c.doc_id}" aria-label="청구 ${c.id}번 문서">${esc(c.doc_no ?? '문서 보기')}</a></td></tr>`;
    res.send(layout(req, {
      title: '경비', active: 'expenses',
      body: `<div class="bar"><h1>경비</h1>${formId ? `<a class="btn" href="/approvals/new?form=${formId}">경비 청구</a>` : ''}</div>
<div class="card"><h2>지급 대기 합계</h2>
<p class="total"><strong data-expense="payable" data-amount="${payable}">${num(payable)}</strong>원</p>
<p class="notice">${esc(NOT_PAID)}</p>
<p class="meta">회사 카드로 쓴 청구는 회사가 이미 낸 돈이라 승인되면 ‘확인 완료’가 되고, 이 합계에 들어가지 않습니다.</p></div>
${claims.length ? `<table class="cards"><thead><tr><th>쓴 날</th><th>항목</th><th class="num">금액</th><th>상태</th><th class="num">영수증</th><th>문서</th></tr></thead><tbody>
${claims.map(row).join('\n')}
</tbody></table>` : '<div class="card"><p class="meta">올린 청구가 없습니다.</p></div>'}
<p class="meta">${esc(ASK_ACCOUNTING)}</p>`,
    }));
  });

  return r;
}
