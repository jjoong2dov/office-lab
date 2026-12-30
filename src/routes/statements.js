// 잔액표 화면: 보기, 내려받기, 확정, 상대의 표와 견주기. 보는 것은 canReadDues, 확정은 canFreezeStatement.
// 응답 순서: 403 → 404 → 400. 앱은 보내지 않는다. 견준 결과와 올린 파일은 저장하지 않는다.
import express from 'express';
import { requireLogin } from '../auth.js';
import { record } from '../audit.js';
import { toCsv } from '../csv-write.js';
import { contentDisposition, receiveFile, takeUpload } from '../file-store.js';
import { findPartner } from '../items.js';
import { canFreezeStatement, canReadDues } from '../policy.js';
import {
  MATCH_DAYS, PARTNER_COLUMNS, PARTNER_MAX_BYTES, PARTNER_MAX_LINES, PartnerFileError, matchLines, readPartnerFile,
} from '../statement-match.js';
import { STATEMENT_NOTICE, StatementError, buildStatement, findStatement, freezeStatement, listStatements, readPeriod } from '../statements.js';
import { layout, esc, csrfField, fmtDate, notFound } from '../views.js';

const won = (n) => `${BigInt(n).toLocaleString('ko-KR')}원`;
const NOTICE = `<p class="notice">${STATEMENT_NOTICE} 앱은 보내지 않습니다. 내려받아서 사람이 보냅니다.</p>`;
const sum = (lines) => lines.reduce((n, l) => n + BigInt(l.amount), 0n);

// 보는 표와 확정한 표가 같이 쓴다.
function statementTable({ from, asOf, opening, closing, lines }) {
  const row = (l, i) => `<tr data-line="${i + 1}" data-amount="${l.amount}" data-running="${l.running}"><td class="day" data-label="날짜">${l.on}</td><td data-label="내용">${esc(l.label)}</td><td class="num" data-label="금액">${won(l.amount)}</td><td class="num" data-label="잔액">${won(l.running)}</td></tr>`;
  const edge = (day, label, name, value) => `<tr><td class="day" data-label="날짜">${day}</td><td data-label="내용"><b>${label}</b></td><td class="num" data-label="금액"></td><td class="num" data-label="잔액"><b data-${name}="${value}">${won(value)}</b></td></tr>`;
  return `<table class="cards"><thead><tr><th>날짜</th><th>내용</th><th class="num">금액</th><th class="num">잔액</th></tr></thead><tbody>
${edge(from, '시작 전 잔액', 'opening', opening)}
${lines.map(row).join('\n')}
${edge(asOf, '기준일의 잔액', 'closing', closing)}
</tbody></table>
<p class="meta">양수는 받을 돈이 느는 것, 음수는 주는 것입니다. 입금은 통장에 들어온 금액과 날짜 그대로입니다.</p>`;
}

export function statementRoutes(pool, filesDir) {
  const r = express.Router();
  r.use(['/partners/:id/statement', '/partners/:id/statement.csv', '/partners/:id/statements', '/statements'], requireLogin);

  const refuse = (req, res, message) => res.status(403).send(layout(req, {
    title: '할 수 없음', body: `<div class="empty"><h1>할 수 없습니다</h1><p>${message}</p><p><a href="/">홈으로</a></p></div>`,
  }));
  const readers = (req, res, next) => (canReadDues(req.user) ? next() : refuse(req, res, '잔액표는 영업팀과 경영지원팀만 볼 수 있습니다.'));
  // 주소의 거래처를 req.partner 에 둔다.
  const withPartner = async (req, res, next) => {
    req.partner = await findPartner(pool, req.params.id);
    return req.partner ? next() : notFound(req, res);
  };

  const compareForm = (req, { from, asOf }) => `<h2>상대의 표와 견주기</h2>
<form class="card" method="post" action="/partners/${req.partner.id}/statement/compare" enctype="multipart/form-data">${csrfField(req)}
<input type="hidden" name="from" value="${from}"><input type="hidden" name="to" value="${asOf}">
<label>상대가 보낸 표 <input type="file" name="file" accept=".csv,text/csv" required></label>
<p class="meta">UTF-8 CSV, ${PARTNER_MAX_BYTES / 1024 / 1024}MB, ${PARTNER_MAX_LINES.toLocaleString('ko-KR')}줄까지. 첫 줄은 <code>${PARTNER_COLUMNS.join(',')}</code> 입니다. 금액은 우리 표와 같은 부호로 적습니다(받을 돈이 늘면 양수, 입금과 반품은 음수).</p>
<p class="meta">금액이 같고 날짜가 ${MATCH_DAYS}일 안인 줄끼리 짝짓습니다. 올린 파일과 결과는 저장하지 않습니다.</p>
<button class="primary">견주기</button></form>`;

  // 기간이나 파일이 틀렸다. problems 는 [{ line(없으면 null), reason }]
  function problemPage(req, problems, period = null) {
    const line = (p) => `<li>${p.line === null ? '' : `<b>${p.line}번째 줄</b>: `}${esc(p.reason)}</li>`;
    const query = period ? `?from=${period.from}&amp;to=${period.asOf}` : '';
    return layout(req, {
      title: '잔액표', active: 'dues',
      body: `<h1>${esc(req.partner.name)} 잔액표</h1>
<div class="card"><p class="error" role="alert">보여 줄 수 없습니다.</p>
<ul>${problems.map(line).join('')}</ul>
<p><a href="/partners/${req.partner.id}/statement${query}">잔액표로 돌아가기</a></p></div>
${period ? compareForm(req, period) : ''}`,
    });
  }
  // from 과 to 를 읽는다. 틀리면 400 으로 답하고 null.
  async function periodOf(req, res, { from, to }) {
    try {
      return await readPeriod(pool, { from, to });
    } catch (e) {
      if (!(e instanceof StatementError)) throw e;
      res.status(e.status).send(problemPage(req, [{ line: null, reason: e.message }]));
      return null;
    }
  }
  // 폼은 두 칸을 늘 보낸다. 오지 않으면 기본값으로 넘어가지 않고 400 이다.
  const periodOfForm = (req, res) => periodOf(req, res, { from: req.body?.from ?? '', to: req.body?.to ?? '' });

  // ── 보기와 내려받기 ─────────────────────────────
  r.get('/partners/:id/statement', readers, withPartner, async (req, res) => {
    const period = await periodOf(req, res, req.query);
    if (!period) return;
    const { from, asOf } = period;
    const { partner } = req;
    const [statement, saved] = await Promise.all([buildStatement(pool, { partnerId: partner.id, ...period }), listStatements(pool, partner.id)]);
    const savedRow = (s) => `<tr><td data-label="표"><a href="/statements/${s.id}">${s.from_on} ~ ${s.as_of} · 버전 ${s.version}</a></td><td class="num" data-label="기준일의 잔액">${won(s.closing)}</td><td data-label="확정">${esc(s.creator)} <span class="meta">${fmtDate(s.created_at)}</span></td></tr>`;
    const freezeForm = !canFreezeStatement(req.user) ? '' : `<form class="card" method="post" action="/partners/${partner.id}/statements">${csrfField(req)}
<input type="hidden" name="from" value="${from}"><input type="hidden" name="to" value="${asOf}">
<p class="meta">누른 때에 센 숫자를 그대로 남깁니다. 고치거나 지울 수 없고, 다시 확정하면 새 버전이 생깁니다.</p>
<button class="primary">확정</button></form>`;
    res.send(layout(req, {
      title: `${partner.name} 잔액표`, active: 'dues',
      body: `<p class="meta"><a href="/dues?partner=${partner.id}">받을 돈</a> · <a href="/partners/${partner.id}/contacts">연락 기록</a></p>
<div class="bar"><h1>${esc(partner.name)} 잔액표</h1><a class="btn ghost" href="/partners/${partner.id}/statement.csv?from=${from}&amp;to=${asOf}">CSV 내려받기</a></div>
${NOTICE}
<form class="card" method="get" action="/partners/${partner.id}/statement"><div class="row">
<label>시작 <input type="date" name="from" value="${from}" required></label>
<label>끝 <input type="date" name="to" value="${asOf}" required></label>
<button class="btn">보기</button></div></form>
${statementTable({ ...period, ...statement })}
${freezeForm}
${compareForm(req, period)}
${saved.length === 0 ? '' : `<h2>확정한 표</h2>
<table class="cards"><thead><tr><th>표</th><th class="num">기준일의 잔액</th><th>확정</th></tr></thead><tbody>
${saved.map(savedRow).join('\n')}
</tbody></table>`}`,
    }));
  });

  r.get('/partners/:id/statement.csv', readers, withPartner, async (req, res) => {
    const period = await periodOf(req, res, req.query);
    if (!period) return;
    const { from, asOf } = period;
    const { opening, closing, lines } = await buildStatement(pool, { partnerId: req.partner.id, ...period });
    res.set({
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': contentDisposition(`잔액표_${req.partner.name}_${from}_${asOf}.csv`),
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'private, no-store',
    });
    res.send(toCsv([
      ['거래처', req.partner.name],
      ['기간', `${from} ~ ${asOf}`],
      ['알림', STATEMENT_NOTICE],
      ['날짜', '내용', '금액', '잔액'],
      [from, '시작 전 잔액', '', BigInt(opening)],
      ...lines.map((l) => [l.on, l.label, BigInt(l.amount), BigInt(l.running)]),
      [asOf, '기준일의 잔액', '', BigInt(closing)],
    ]));
  });

  // ── 확정 ────────────────────────────────────
  const freezers = async (req, res, next) => {
    if (canFreezeStatement(req.user)) return next();
    await record(pool, req, { action: 'statement.create', resourceType: 'statement', result: 'denied' });
    return refuse(req, res, '잔액표는 경영지원팀만 확정할 수 있습니다.');
  };
  r.post('/partners/:id/statements', freezers, withPartner, async (req, res) => {
    const period = await periodOfForm(req, res);
    if (period) res.redirect(`/statements/${await freezeStatement(pool, { partnerId: req.partner.id, ...period, req })}`);
  });

  r.get('/statements/:id', readers, async (req, res) => {
    const s = await findStatement(pool, req.params.id);
    if (!s) {
      notFound(req, res);
      return;
    }
    res.send(layout(req, {
      title: `${s.partner_name} 확정한 잔액표`, active: 'dues',
      body: `<p class="meta"><a href="/partners/${s.partner_id}/statement?from=${s.from_on}&amp;to=${s.as_of}">같은 기간의 지금 잔액표</a></p>
<h1>${esc(s.partner_name)} 잔액표 <span class="tag">버전 ${s.version}</span></h1>
<p class="meta">${s.from_on} ~ ${s.as_of} · ${fmtDate(s.created_at)} ${esc(s.creator)} 확정</p>
${NOTICE}
${s.changed ? `<div class="card" data-changed="true"><p class="error">지금 다시 세면 다릅니다</p>
<p>확정한 뒤에 기록이 바뀌었습니다. 지금 세면 시작 전 잔액 ${won(s.now.opening)}, 기준일의 잔액 ${won(s.now.closing)}입니다. 아래는 확정한 때의 숫자 그대로입니다.</p></div>` : ''}
${statementTable({ from: s.from_on, asOf: s.as_of, opening: s.opening, closing: s.closing, lines: s.lines })}`,
    }));
  });

  // ── 견주기 ───────────────────────────────────
  function resultPage(req, period, ours, theirs) {
    const { from, asOf } = period;
    const { pairs, oursOnly, theirsOnly } = matchLines(ours, theirs);
    const outside = (l) => (l.on < from || l.on > asOf ? ' <span class="tag gray">기간 밖</span>' : '');
    const row = (attr) => (l) => `<tr ${attr} data-amount="${l.amount}"><td class="day" data-label="날짜">${l.on}${outside(l)}</td><td class="reason" data-label="내용">${esc(l.label)}</td><td class="num" data-label="금액">${won(l.amount)}</td></tr>`;
    const only = (title, attr, lines) => `<h2>${title} <span class="meta">${lines.length}줄</span></h2>
${lines.length === 0 ? '<div class="card"><p class="meta">없습니다.</p></div>' : `<table class="cards"><thead><tr><th>날짜</th><th>내용</th><th class="num">금액</th></tr></thead><tbody>
${lines.map(row(attr)).join('\n')}
</tbody></table>`}`;
    const pairRow = (p) => `<tr><td class="day" data-label="우리 날짜">${p.ours.on}</td><td data-label="우리 내용">${esc(p.ours.label)}</td><td class="day" data-label="상대 날짜">${p.theirs.on}</td><td class="reason" data-label="상대 내용">${esc(p.theirs.label)}</td><td class="num" data-label="금액">${won(p.ours.amount)}</td></tr>`;
    return layout(req, {
      title: `${req.partner.name} 견준 결과`, active: 'dues',
      body: `<p class="meta"><a href="/partners/${req.partner.id}/statement?from=${from}&amp;to=${asOf}">잔액표</a></p>
<h1>${esc(req.partner.name)} 견준 결과</h1>
<p class="meta">${from} ~ ${asOf} · 저장하지 않은 결과입니다. 화면을 닫으면 없어집니다.</p>
<section class="card"><dl class="fields"><dt>짝이 된 줄</dt><dd><b data-matched="${pairs.length}">${pairs.length}건</b></dd>
<dt>오간 것의 합계</dt><dd>우리 ${won(sum(ours))} · 상대 ${won(sum(theirs))} · 차이 ${won(sum(ours) - sum(theirs))}</dd></dl>
<p class="meta">어느 쪽이 맞는지는 정하지 않습니다. 시작 전 잔액은 견주지 않습니다.</p></section>
${only('우리만 있음', 'data-ours-only', oursOnly)}
${only('상대만 있음', 'data-theirs-only', theirsOnly)}
${pairs.length === 0 ? '' : `<details class="card"><summary>짝이 된 줄 보기</summary>
<table class="cards"><thead><tr><th>우리 날짜</th><th>우리 내용</th><th>상대 날짜</th><th>상대 내용</th><th class="num">금액</th></tr></thead><tbody>
${pairs.map(pairRow).join('\n')}
</tbody></table></details>`}
${compareForm(req, period)}`,
    });
  }

  r.post('/partners/:id/statement/compare', readers, withPartner,
    receiveFile(filesDir, (req, res, status, reason) => res.status(status).send(problemPage(req, [{ line: null, reason }])), { maxBytes: PARTNER_MAX_BYTES }),
    async (req, res) => {
      const content = await takeUpload(req.file);
      const period = await periodOfForm(req, res);
      if (!period) return;
      let theirs;
      try {
        theirs = readPartnerFile(content);
      } catch (e) {
        if (!(e instanceof PartnerFileError)) throw e;
        res.status(400).send(problemPage(req, e.problems, period));
        return;
      }
      const { lines: ours } = await buildStatement(pool, { partnerId: req.partner.id, ...period });
      res.send(resultPage(req, period, ours, theirs));
    });

  return r;
}
