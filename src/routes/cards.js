// 카드 화면: 내 결제 목록과 카드 파일 가져오기.
// 목록은 늘 로그인한 사람 자신의 카드만 읽는다 (다른 사람을 가리키는 주소가 없다). 청구는 결재 문서로 올린다.
// 가져오기는 canImportCards 만 한다. 결과에는 줄 번호와 건수, 이유만 보인다. 가맹점과 금액은 보이지 않는다.
import express from 'express';
import { requireLogin } from '../auth.js';
import {
  CLAIM_DAYS, COLUMNS, IMPORT_MAX_BYTES, IMPORT_MAX_LINES, STATE_NAMES, ImportError, importCards, paymentsOf,
} from '../cards.js';
import { expenseFormId } from '../expenses.js';
import { receiveFile, takeUpload } from '../file-store.js';
import { canImportCards } from '../policy.js';
import { record } from '../audit.js';
import { layout, esc, csrfField, notFound } from '../views.js';

const STATE_TAGS = { open: 'gray', claimed: '', cancelled: 'gray', cancelled_claimed: 'red', late: 'gray', check: 'amber' };
const FAKE = '실제 카드사에 연결하지 않습니다. 가상 카드 파일(CSV)을 올려서 가져온 내역입니다.';
const num = (n) => n.toLocaleString('ko-KR');

export function cardRoutes(pool, filesDir) {
  const r = express.Router();
  r.use('/cards', requireLogin);

  r.get('/cards', async (req, res) => {
    const [payments, formId] = await Promise.all([paymentsOf(pool, req.user.id), expenseFormId(pool)]);
    const row = (p) => {
      const doc = p.doc_id === null ? '' : ` <a href="/approvals/${p.doc_id}" aria-label="카드 결제 ${p.id}번의 청구 문서">${esc(p.doc_no ?? '문서 보기')}</a>`;
      const cancelled = p.cancel === null ? '' : `<br><span class="meta">취소 ${num(p.cancelled_amount)}원</span>`;
      const claim = p.state === 'open' && formId
        ? `<a class="btn" href="/approvals/new?form=${formId}&amp;card_tx=${p.id}" aria-label="${esc(`${p.approved_on} ${p.merchant} 청구하기`)}">청구하기</a>` : '';
      return `<tr data-tx="${p.id}"><td class="day" data-label="승인일">${esc(p.approved_on)}</td><td data-label="가게">${esc(p.merchant)}</td><td class="num" data-label="금액">${num(p.amount)}원${cancelled}</td>
<td data-label="상태" data-tx-status="${p.state}"><span class="tag ${STATE_TAGS[p.state]}">${STATE_NAMES[p.state]}</span>${doc}</td><td data-label="청구">${claim}</td></tr>`;
    };
    res.send(layout(req, {
      title: '카드 내역', active: 'cards',
      body: `<div class="bar"><h1>카드 내역</h1>${canImportCards(req.user) ? '<a class="btn ghost" href="/cards/import">카드 파일 가져오기</a>' : ''}</div>
<p class="lead">내 회사 카드로 결제한 것만 보입니다. 결제한 날부터 ${CLAIM_DAYS}일 안에 청구합니다.</p>
<p class="notice">${FAKE}</p>
${payments.length ? `<table class="cards"><thead><tr><th>승인일</th><th>가게</th><th class="num">금액</th><th>상태</th><th>청구</th></tr></thead><tbody>
${payments.map(row).join('\n')}
</tbody></table>` : '<div class="card"><p class="meta">카드 결제가 없습니다.</p></div>'}
<p class="meta">한 결제는 청구 하나에만 쓸 수 있습니다. 반려되거나 회수하면 다시 청구할 수 있습니다. 일부만 취소된 결제는 ‘확인 필요’로 두고, 여기서 처리하지 않습니다.</p>`,
    }));
  });

  // 가져올 수 없는 사람에게는 없는 주소와 같은 404. 본문을 읽기 전에 보므로 파일이 디스크에 닿지 않는다.
  async function onlyImporter(req, res, next) {
    if (canImportCards(req.user)) return next();
    await record(pool, req, { action: 'card.import', result: 'denied' });
    notFound(req, res);
  }

  const importPage = (req, { problems = [], result = null } = {}) => {
    const line = (p) => `<li>${p.line === null ? '' : `<b>${p.line}번째 줄</b>: `}${esc(p.reason)}</li>`;
    return layout(req, {
      title: '카드 파일 가져오기', active: 'cards',
      body: `<p class="meta"><a href="/cards">카드 내역</a></p>
<h1>카드 파일 가져오기</h1>
<p class="notice">${FAKE}</p>
${problems.length ? `<div class="card"><p class="error">가져오지 않았습니다. 한 줄도 넣지 않았습니다. 파일을 고쳐 다시 올려 주세요.</p>
<ul>${problems.map(line).join('')}</ul></div>` : ''}
${result ? `<div class="card"><h2>가져온 결과</h2>
<p>새로 넣은 것 <strong data-import="added">${result.added}</strong>건 · 이미 있던 것 <strong data-import="same">${result.same}</strong>건 · 넣지 않은 것 <strong data-import="skipped">${result.skipped.length}</strong>건</p>
${result.skipped.length ? `<ul>${result.skipped.map(line).join('')}</ul>` : ''}</div>` : ''}
<form class="card" method="post" action="/cards/import" enctype="multipart/form-data">
${csrfField(req)}
<label>카드 파일 <input type="file" name="file" accept=".csv,text/csv" required></label>
<p class="meta">UTF-8 CSV, ${IMPORT_MAX_BYTES / 1024 / 1024}MB, ${num(IMPORT_MAX_LINES)}줄까지. 첫 줄은 <code>${COLUMNS.join(',')}</code> 입니다. 카드번호는 끝 네 자리만 적습니다.</p>
<p class="meta">같은 파일을 다시 올리거나 기간이 겹쳐도 같은 결제는 한 번만 들어갑니다. 올린 파일은 읽은 뒤 바로 지웁니다.</p>
<div class="row"><button class="primary">가져오기</button></div>
</form>`,
    });
  };

  r.get('/cards/import', onlyImporter, (req, res) => { res.send(importPage(req)); });

  r.post('/cards/import', onlyImporter,
    receiveFile(filesDir, (req, res, status, reason) => res.status(status).send(importPage(req, { problems: [{ line: null, reason }] })),
      { maxBytes: IMPORT_MAX_BYTES }),
    async (req, res) => {
      const content = await takeUpload(req.file);
      try {
        res.send(importPage(req, { result: await importCards(pool, { content, req }) }));
      } catch (e) {
        if (e instanceof ImportError) return res.status(400).send(importPage(req, { problems: e.problems }));
        throw e;
      }
    });

  return r;
}
