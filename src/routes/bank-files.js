// 통장 파일 화면: 올리기, 결과, 확인 필요한 줄 정하기. 모두 경영지원팀(canRecordPayment)만 한다. 아니면 403.
// 올리려다, 정하려다 거부된 것은 기록한다. 파일이 틀렸을 때는 줄 번호와 이유만 보이고 칸의 값은 보이지 않는다.
import express from 'express';
import { requireLogin } from '../auth.js';
import { record } from '../audit.js';
import {
  BANK_COLUMNS, BANK_MAX_BYTES, BANK_MAX_LINES, BankError, BankFileError, decideNew, decideSame, findImport, findRow, importBankFile, listImports,
} from '../bank-files.js';
import { receiveFile, takeUpload } from '../file-store.js';
import { REASONS } from '../payment-suggest.js';
import { PaymentError } from '../payments.js';
import { canRecordPayment } from '../policy.js';
import { layout, esc, csrfField, fmtDate, notFound } from '../views.js';

const FAKE = '실제 은행에 연결하지 않습니다. 가상 파일(CSV)을 올려서 가져옵니다. 은행마다 파일 모양이 다르므로, 실제 파일은 아래 모양으로 바꿔야 합니다.';
const SHORT = { name: '이름 같음', remembered: '전에 정함', amount: '금액 같음' };
const won = (n) => `${BigInt(n).toLocaleString('ko-KR')}원`;

export function bankFileRoutes(pool, filesDir) {
  const r = express.Router();
  r.use(['/payments/import', '/payments/imports', '/payments/rows'], requireLogin);

  // action 이 있으면 거부를 기록한다. 올리기는 본문을 읽기 전에 보므로 파일이 디스크에 닿지 않는다.
  const onlySupport = (action = null, resourceType = null) => async (req, res, next) => {
    if (canRecordPayment(req.user)) return next();
    if (action) await record(pool, req, { action, resourceType, resourceId: /^\d{1,15}$/.test(req.params.id ?? '') ? req.params.id : null, result: 'denied' });
    res.status(403).send(layout(req, {
      title: '할 수 없습니다', active: 'payments',
      body: '<div class="empty"><h1>할 수 없습니다</h1><p>통장 파일은 경영지원팀만 올리고 볼 수 있습니다.</p><p><a href="/">홈으로</a></p></div>',
    }));
  };

  // ── 올리기 ───────────────────────────────────
  const importPage = (req, { problems = [], again = null, imports = [] } = {}) => {
    const line = (p) => `<li>${p.line === null ? '' : `<b>${p.line}번째 줄</b>: `}${esc(p.reason)}</li>`;
    const row = (i) => `<tr><td data-label="번호"><a href="/payments/imports/${i.id}">올린 파일 ${i.id}</a></td><td class="day" data-label="올린 때">${fmtDate(i.created_at)}</td><td data-label="올린 사람">${esc(i.importer)}</td><td class="num" data-label="줄">${i.row_count}</td><td data-label="확인 필요">${i.pending > 0 ? `<span class="tag amber">${i.pending}줄 남음</span>` : '없음'}</td></tr>`;
    return layout(req, {
      title: '통장 파일 올리기', active: 'payments',
      body: `<p class="meta"><a href="/payments">입금</a></p>
<h1>통장 파일 올리기</h1>
<p class="notice">${FAKE}</p>
${problems.length ? `<div class="card"><p class="error" role="alert">가져오지 않았습니다. 한 줄도 넣지 않았습니다.</p>
<ul>${problems.map(line).join('')}</ul></div>` : ''}
${again ? `<div class="card"><p class="error" role="alert">${esc(again.message)}</p><p><a href="/payments/imports/${again.importId}">그때의 결과 보기</a></p></div>` : ''}
<form class="card" method="post" action="/payments/import" enctype="multipart/form-data">
${csrfField(req)}
<label>통장 파일 <input type="file" name="file" accept=".csv,text/csv" required></label>
<p class="meta">UTF-8 CSV, ${BANK_MAX_BYTES / 1024 / 1024}MB, ${BANK_MAX_LINES.toLocaleString('ko-KR')}줄까지. 첫 줄은 <code>${BANK_COLUMNS.join(',')}</code> 입니다.</p>
<p class="meta">기간이 겹쳐도 거래번호와 거래일이 같은 거래는 한 번만 들어갑니다. 올린 파일은 읽은 뒤 바로 지웁니다. 계좌번호는 넣지 마세요. 이름이나 적요에 섞인 긴 번호는 끝 네 자리만 남깁니다.</p>
<div class="row"><button class="primary">올리기</button></div>
</form>
${imports.length ? `<h2>올린 파일</h2>
<table class="cards"><thead><tr><th>번호</th><th>올린 때</th><th>올린 사람</th><th class="num">줄</th><th>확인 필요</th></tr></thead><tbody>
${imports.map(row).join('\n')}
</tbody></table>` : ''}`,
    });
  };

  r.get('/payments/import', onlySupport(), async (req, res) => { res.send(importPage(req, { imports: await listImports(pool) })); });

  r.post('/payments/import', onlySupport('bank.import'),
    receiveFile(filesDir, (req, res, status, reason) => res.status(status).send(importPage(req, { problems: [{ line: null, reason }] })),
      { maxBytes: BANK_MAX_BYTES }),
    async (req, res) => {
      const content = await takeUpload(req.file);
      let id;
      try {
        id = await importBankFile(pool, { content, req });
      } catch (e) {
        if (e instanceof BankFileError) return res.status(400).send(importPage(req, { problems: e.problems }));
        if (e instanceof BankError) return res.status(e.status).send(importPage(req, { again: e }));
        throw e;
      }
      res.redirect(`/payments/imports/${id}`);
    });

  // ── 결과 ────────────────────────────────────
  function resultPage(req, f, error = '') {
    const cells = (b) => `<td class="num" data-label="줄">${b.line_no}</td><td class="day" data-label="거래일">${b.paid_on}</td><td class="reason" data-label="보낸 이름">${esc(b.payer_name)}${b.memo ? `<br><span class="meta">${esc(b.memo)}</span>` : ''}</td><td class="num" data-label="금액">${won(b.amount)}</td><td data-label="거래번호">${b.tx_no === null ? '<span class="meta">없음</span>' : esc(b.tx_no)}</td>`;
    const sameButton = (b, p) => `<form method="post" action="/payments/rows/${b.id}/same">${csrfField(req)}<input type="hidden" name="payment" value="${p.id}"><a href="/payments/${p.id}">입금 ${p.id}</a>${p.cancelled ? ' <span class="tag gray">취소</span>' : ''} <button class="btn" aria-label="${b.line_no}번째 줄은 입금 ${p.id}와 같은 돈">같은 돈</button></form>`;
    const pendingRow = (b) => `<tr data-row="${b.id}">${cells(b)}<td data-label="같은 돈일 수 있는 입금">${b.maybe.map((p) => sameButton(b, p)).join('') || '<span class="meta">지금은 없습니다</span>'}</td><td data-label="아니면"><form method="post" action="/payments/rows/${b.id}/new">${csrfField(req)}<button class="btn ghost" aria-label="${b.line_no}번째 줄은 다른 돈">다른 돈</button></form></td></tr>`;
    const what = (b) => (b.decided === null ? '새로 넣음' : `${b.decided === 'new' ? '다른 돈 · 새로 넣음' : '같은 돈'} <span class="meta">${esc(b.decider)}</span>`);
    const who = (b) => {
      const p = b.payment;
      if (p.cancelled) return '<span class="tag gray">취소</span>';
      if (p.partner !== null) return esc(p.partner);
      return b.suggest.length === 0 ? '<span class="tag amber">후보 없음</span>'
        : `<span class="tag">후보</span> ${b.suggest.map((c) => `${esc(c.name)} <span class="meta" title="${c.why.map((w) => REASONS[w]).join(' · ')}">(${c.why.map((w) => SHORT[w]).join(' · ')})</span>`).join(', ')}`;
    };
    const doneRow = (b) => `<tr>${cells(b)}<td data-label="결과">${what(b)}</td><td data-label="거래처">${who(b)}</td><td data-label="자세히"><a href="/payments/${b.payment_id}">입금 ${b.payment_id}</a></td></tr>`;
    const sumTotal = f.total.added + f.total.same + f.total.check;
    const part = (label, key) => `<tr><td data-label="구분">${label}</td><td class="num" data-label="줄"><span data-import="${key}">${f.count[key]}</span></td><td class="num" data-label="금액">${won(f.total[key])}</td></tr>`;
    const head = '<th class="num">줄</th><th>거래일</th><th>보낸 이름</th><th class="num">금액</th><th>거래번호</th>';
    return layout(req, {
      title: `올린 파일 ${f.id}`, active: 'payments',
      body: `<p class="meta"><a href="/payments">입금</a> · <a href="/payments/import">통장 파일 올리기</a></p>
<h1>올린 파일 ${f.id}</h1>
<p class="meta">${fmtDate(f.created_at)} ${esc(f.importer)}</p>
${error ? `<p class="error" role="alert">${esc(error)}</p>` : ''}
<table class="cards"><thead><tr><th>입금 줄</th><th class="num">줄</th><th class="num">금액</th></tr></thead><tbody>
${part('새로 넣음', 'added')}
${part('이미 있음', 'same')}
${part('확인 필요', 'check')}
</tbody></table>
<section class="card"><p>파일의 입금 합계 <b data-file-total="${f.in_total}">${won(f.in_total)}</b> · 세 가지의 합계 <b data-sum-total="${sumTotal}">${won(sumTotal)}</b> ${sumTotal === BigInt(f.in_total) ? '<span class="tag">같음</span>' : '<span class="tag red">다름</span>'}</p>
<p class="meta">출금 <span data-import="out">${f.out_count}</span>줄은 넣지 않았습니다. 아래에서 정한 줄은 새로 넣음이나 이미 있음으로 옮겨 셉니다.</p>
<p${f.differs.length ? ' class="notice"' : ' class="meta"'}>이미 있는 거래인데 금액이나 이름이 다른 줄 <span data-import="differs">${f.differs.length}</span>개${f.differs.length ? `: ${f.differs.map((n) => `${n}번째 줄`).join(', ')}. 있던 것을 바꾸지 않았습니다. 은행의 내역을 확인해 주세요.` : ''}</p></section>
${f.pending.length ? `<h2>확인 필요</h2>
<p class="meta">날짜·보낸 이름·금액이 같은 입금이 이미 있습니다. 같은 사람이 하루에 같은 금액을 두 번 보냈을 수도 있습니다. 한 번 정하면 바꿀 수 없습니다.</p>
<table class="cards"><thead><tr>${head}<th>같은 돈일 수 있는 입금</th><th>아니면</th></tr></thead><tbody>
${f.pending.map(pendingRow).join('\n')}
</tbody></table>` : ''}
${f.done.length ? `<h2>입금이 된 줄</h2>
<p class="meta">후보는 짐작입니다. 거래처는 입금 화면에서 사람이 정합니다. 금액만 같은 것은 우연일 수 있습니다.</p>
<table class="cards"><thead><tr>${head}<th>결과</th><th>거래처</th><th>자세히</th></tr></thead><tbody>
${f.done.map(doneRow).join('\n')}
</tbody></table>` : ''}`,
    });
  }

  r.get('/payments/imports/:id', onlySupport(), async (req, res) => {
    const file = await findImport(pool, req.params.id);
    if (!file) return notFound(req, res);
    res.send(resultPage(req, file));
  });

  // ── 정하기 ───────────────────────────────────
  // 막히면 그 파일의 결과 화면을 그 응답 코드로 다시 보여 준다.
  const act = (work) => async (req, res) => {
    const row = await findRow(pool, req.params.id);
    if (!row) return notFound(req, res);
    try {
      await work(req, row.id);
    } catch (e) {
      if (!(e instanceof BankError || e instanceof PaymentError)) throw e;
      return res.status(e.status).send(resultPage(req, await findImport(pool, row.import_id), e.message));
    }
    res.redirect(`/payments/imports/${row.import_id}`);
  };
  r.post('/payments/rows/:id/same', onlySupport('bank.decide', 'bank_row'), act((req, id) => decideSame(pool, { id, paymentId: req.body?.payment, req })));
  r.post('/payments/rows/:id/new', onlySupport('bank.decide', 'bank_row'), act((req, id) => decideNew(pool, { id, req })));

  return r;
}
