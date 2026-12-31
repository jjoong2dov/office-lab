// 월급 화면: 한 달의 초안, 한 사람의 줄과 근거, 수당·기타 줄 적기, 급여 조건과 요율, 올림·점검·확정과 정정(48편).
// 명세서의 제공과 전달(49편)은 payslips.js 의 deliveryRoutes 를 여기의 문 안에 끼운다.
// 올린 뒤에는 초안이 아니라 저장한 것을 보여 준다. 그 화면은 pay-run-views.js 가 만든다.
// 응답 순서: 403(볼 수 없음·할 일이 아님) → 404(없는 사람이나 그달에 재직하지 않음) → 400·409. 거부된 시도는 denied 로 남긴다.
import express from 'express';
import { seoulToday } from '../approval-delegation.js';
import { requireLogin } from '../auth.js';
import { record } from '../audit.js';
import { readTx } from '../db.js';
import { DEDUCTIONS, percentText, won } from '../pay-calc.js';
import {
  addCorrection, confirmRun, correctionsOf, findCorrection, liveOf, markPaid, markSeen, openCorrections, readReview, returnRun, runsOf, settleCorrection, slipsOf, submitRun,
} from '../pay-runs.js';
import {
  ALREADY_SUBMITTED, LABEL_MAX, PayrollError, TEXT_MAX, addExtra, addOther, addRate, addTerm, cancelOther, listRates, listTerms, readPayroll,
} from '../payroll.js';
import { canDecidePayroll, canManagePayroll, canReadPayroll } from '../policy.js';
import { WorkCheckError, readMonth, toId } from '../work-checks.js';
import { layout, esc, csrfField, fmtDate, notFound } from '../views.js';
import { NOTICE, errorLine, monthForms, openBox, reviewBody, runState, slipBody, stamp, statusTag } from './pay-run-views.js';
import { deliveryRoutes } from './payslips.js';

const DIVIDE = '<p class="meta">달 중간에 입사했거나 퇴사한 사람: 이 예제는 달력 날짜로 나눕니다. 회사마다 나누는 방법이 다릅니다.</p>';

const textOf = (v) => (typeof v === 'string' ? v : '');
const fieldsOf = (req, names) => Object.fromEntries(names.map((k) => [k, textOf(req.body?.[k])]));
const isMonth = (v) => /^\d{4}-(0[1-9]|1[0-2])$/.test(v);
const isExpected = (e) => e instanceof PayrollError || e instanceof WorkCheckError;   // 달을 읽는 일은 work-checks.js 의 readMonth 가 한다

export function payrollRoutes(pool) {
  const r = express.Router();

  const page = (req, title, body) => layout(req, { title, active: 'payroll', body: `${body}` });
  const errorPage = (req, res, status, title, message, link = '<a href="/">홈으로</a>', top = '') => res.status(status).send(page(req, title,
    `${top}<div class="empty"><h1>${title}</h1><p>${esc(message)}</p><p>${link}</p></div>${NOTICE}`));
  // 읽다가 난 업무 오류. 마감하지 않은 달이면 근무 마감 화면으로 잇는다.
  // top 은 그래도 보여야 하는 것(처리 안 한 정정)이다.
  function readError(req, res, e, top = '') {
    if (!isExpected(e)) throw e;
    if (e.openMonth) return errorPage(req, res, e.status, '계산할 수 없는 달', e.message, `<a href="/work-months?month=${e.openMonth}">${e.openMonth} 월 근무로</a>`, top);
    return errorPage(req, res, e.status, '볼 수 없는 달', e.message, '<a href="/payroll">월급으로</a>', top);
  }

  // 거부된 시도를 남긴다. 주소에 있는 사람이 실제로 있으면 누구의 것인지도 남긴다.
  async function refuse(req, res, message) {
    const kind = [...req.path.matchAll(/\/(terms|rates|extra|other|submit|confirm|return|seen|paid|corrections|settle|provide|delivery)(?=\/|$)/gi)].at(-1)?.[1].toLowerCase();
    const [, user] = req.path.match(/^\/payroll\/(?!corrections\/|slips\/)[^/]+\/(?:review\/)?(\d{1,15})(?=\/|$)/i) ?? [];
    const [, slip] = req.path.match(/^\/payroll\/slips\/(\d{1,15})(?=\/|$)/i) ?? [];
    let found = null;
    if (slip) [found] = (await pool.query('SELECT user_id AS id FROM pay_slips WHERE id = $1', [slip])).rows;
    else if (user) [found] = (await pool.query('SELECT id FROM users WHERE id = $1', [user])).rows;
    await record(pool, req, {
      action: req.method === 'POST' && kind ? `${['provide', 'delivery'].includes(kind) ? 'payslip' : 'payroll'}.${kind === 'corrections' ? 'correct' : kind}` : 'payroll.view', resourceType: found ? 'user' : null, resourceId: found?.id ?? null, result: 'denied',
    });
    return errorPage(req, res, 403, '할 수 없습니다', message);
  }

  // 남의 월급이 들어 있다. 로그아웃한 뒤 브라우저나 중간 서버에 남지 않게 한다. 볼 수 없는 사람은 주소가 맞는지도 알 수 없다.
  r.use('/payroll', requireLogin, (req, res, next) => { res.set('Cache-Control', 'private, no-store'); next(); });
  r.use(async (req, res, next) => {
    if (!/^\/payroll(\/|$)/i.test(req.path)) return next();
    if (!canReadPayroll(req.user)) return refuse(req, res, '월급은 급여 담당과 급여 확정만 봅니다.');
    // 봤음은 누구의 것인지에 따라 달라서 pay-runs.js 가 본다.
    if (req.method === 'POST' && /^\/payroll\/[^/]+\/review\/[^/]+\/seen\/?$/i.test(req.path)) return next();
    if (req.method === 'POST' && /^\/payroll\/[^/]+\/(confirm|return)\/?$/i.test(req.path)) {
      return canDecidePayroll(req.user) ? next() : refuse(req, res, '확정하고 돌려보내는 것은 급여 확정 담당만 합니다.');
    }
    if ((req.method === 'POST' || /^\/payroll\/(terms|rates)\/?$/i.test(req.path)) && !canManagePayroll(req.user)) {
      return refuse(req, res, '급여 조건과 요율을 보고, 금액을 적고, 명세서를 제공하고 전달을 적는 것은 급여 담당만 합니다.');
    }
    next();
  });

  // 명세서의 제공과 전달 (49편). 아래의 /payroll/:month/:user 보다 먼저 와야 delivery 를 사람 번호로 읽지 않는다.
  r.use(deliveryRoutes(pool, { page, errorPage, isMonth }));

  const links = (req) => (canManagePayroll(req.user)
    ? '<div class="row"><a class="btn ghost" href="/payroll/terms">급여 조건</a><a class="btn ghost" href="/payroll/rates">요율</a></div>' : '');

  // ── 한 달 ───────────────────────────────────
  // 올렸거나 확정한 달이면 저장한 명세(slips), 아니면 초안(people). values 는 틀렸을 때 되돌려 줄 값이다.
  async function sendMonth(req, res, { month: raw, status = 200, error = '', values } = {}) {
    const open = await openCorrections(pool), top = openBox(open);
    let view;
    try {
      view = await readTx(pool, async (db) => {
        const today = await seoulToday(db), month = readMonth(raw, today);
        const runs = await runsOf(db, month), run = liveOf(runs);
        return { month, today, runs, run, slips: run ? await slipsOf(db, run.id) : [], people: run ? [] : (await readPayroll(db, { month })).people };
      });
    } catch (e) {
      if (isExpected(e) && open.length > 0) await record(pool, req, { action: 'payroll.view', resourceType: 'user', detail: { page: 'corrections', corrections: open.length } });
      return readError(req, res, e, top);
    }
    const { month, today, run, slips, people } = view;
    const slipRow = (s) => `<tr data-person="${s.user_id}" data-gross="${s.gross}" data-deduct="${s.deduct}" data-net="${s.net}"><td data-label="누구"><a href="/payroll/${month}/${s.user_id}">${esc(s.display_name)}</a> <span class="meta">${esc(s.department_name)} ${esc(s.title)}</span></td>
<td class="num" data-label="총액">${won(s.gross)}</td><td class="num" data-label="공제">${won(s.deduct)}</td><td class="num" data-label="뺀 금액"><b>${won(s.net)}</b></td></tr>`;
    const draftRow = ({ person, service, pay }) => {
      const who = `<td data-label="누구"><a href="/payroll/${month}/${person.user_id}">${esc(person.display_name)}</a> <span class="meta">${esc(person.department_name)}${service.worked === service.total ? '' : ` · ${service.worked}일 ÷ ${service.total}일`}</span></td>`;
      if (pay.blocks.length > 0) {
        return `<tr data-person="${person.user_id}" data-blocked="${pay.blocks.length}">${who}
<td colspan="3" data-label="못 끝낸 까닭"><span class="tag amber">계산 안 끝남</span><br>${pay.blocks.map((b) => esc(b.text)).join('<br>')}</td></tr>`;
      }
      return `<tr data-person="${person.user_id}" data-gross="${pay.gross}" data-deduct="${pay.deduct}" data-net="${pay.net}">${who}
<td class="num" data-label="총액">${won(pay.gross)}</td><td class="num" data-label="공제">${won(pay.deduct)}</td><td class="num" data-label="뺀 금액"><b>${won(pay.net)}</b></td></tr>`;
    };
    const blocked = people.filter((p) => p.pay.blocks.length > 0).length;
    // 모두의 금액이 한 화면에 나온다. 몇 명의 것인지만 넣는다.
    const rows = run ? slips.map(slipRow) : people.map(draftRow);
    await record(pool, req, { action: 'payroll.view', resourceType: 'user', detail: { month, people: rows.length } });
    res.status(status).send(page(req, '월급', `${top}<div class="bar"><h1>${run ? '월급' : '월급 초안'}</h1>${links(req)}</div>
${errorLine(error)}
${NOTICE}
<form class="row search" method="get" action="/payroll"><input type="month" name="month" value="${month}" max="${today.slice(0, 7)}" aria-label="달" required><button class="primary">보기</button></form>
<h2>${month}${run ? ` ${statusTag(run)}` : ''}${blocked === 0 ? '' : ` <span class="tag amber">${blocked}명 안 끝남</span>`}</h2>
${runState(view)}
<p class="meta">${run ? '올릴 때 저장한 값입니다. 그 뒤에 바뀐 근무나 급여 조건은 들어 있지 않습니다.' : '저장한 값이 아니라 지금 계산한 값입니다.'} 이름을 누르면 줄마다의 근거가 나옵니다.</p>
${rows.length === 0 ? '<div class="card"><p class="meta">그달에 재직한 사람이 없습니다.</p></div>' : `<table class="cards"><thead><tr><th>누구</th><th class="num">총액</th><th class="num">공제</th><th class="num">뺀 금액</th></tr></thead><tbody>
${rows.join('\n')}
</tbody></table>`}
${DIVIDE}
${monthForms(req, { month, today, run, count: rows.length, blocked }, values)}`));
  }
  r.get('/payroll', (req, res) => sendMonth(req, res, { month: req.query.month }));

  // ── 올림·점검·확정 (48편) ──────────────────────────
  // 맨 나중 버전을 보여 준다. version 을 주면 그 버전이다.
  async function sendReview(req, res, { month, version = '', status = 200, error = '', values = {} }) {
    const view = await readTx(pool, async (db) => {
      const runs = await runsOf(db, month), run = version === '' ? runs[0] : runs.find((x) => String(x.version) === version);
      return run ? { runs, ...await readReview(db, run) } : { runs, run: null };
    });
    if (view.runs.length === 0) {
      return errorPage(req, res, 409, '점검할 것이 없습니다', `${month} 월급을 아직 올리지 않았습니다. 급여 담당이 먼저 올려야 합니다.`, `<a href="/payroll?month=${month}">${month} 월급으로</a>`);
    }
    if (!view.run) return notFound(req, res);
    await record(pool, req, { action: 'payroll.view', resourceType: 'pay_run', resourceId: view.run.id, detail: { page: 'review', month, people: view.slips.length } });
    res.status(status).send(page(req, `${month} 월급 점검`, reviewBody(req, view, { error, values })));
  }
  r.get('/payroll/:month/review', async (req, res) => {
    if (!isMonth(req.params.month)) return notFound(req, res);
    await sendReview(req, res, { month: req.params.month, version: textOf(req.query.version) });
  });

  // 한 달에 하는 일. 틀리면 again 이 화면을 오류와 함께 다시 보여 준다. 올린 사람의 확정처럼 할 수 없는 사람이면 거부로 남긴다.
  const monthly = (path, names, run, again, next) => r.post(`/payroll/:month/${path}`, async (req, res) => {
    const { month, user } = req.params;
    if (!isMonth(month)) return notFound(req, res);
    const values = fieldsOf(req, names);
    try {
      if (await run(pool, { month, userId: user, values, req }) === false) return notFound(req, res);
    } catch (e) {
      if (!isExpected(e)) throw e;
      if (e.status === 403) return refuse(req, res, e.message);
      return again(req, res, { month, status: e.status, error: e.message, values });
    }
    res.redirect(next(month));
  });
  const toMonth = (month) => `/payroll?month=${month}`;
  monthly('submit', ['pay_on'], submitRun, sendMonth, toMonth);
  monthly('paid', ['paid_on'], markPaid, sendMonth, toMonth);
  monthly('confirm', ['version'], confirmRun, sendReview, toMonth);
  monthly('return', ['version', 'note'], returnRun, sendReview, toMonth);
  monthly('review/:user/seen', ['version'], markSeen, sendReview, (month) => `/payroll/${month}/review`);

  // ── 급여 조건 ─────────────────────────────────
  const stateTag = (list, x, thisMonth) => {
    if (x.from_month > thisMonth) return '<span class="tag amber">시작 전</span>';
    return x === list.find((y) => y.from_month <= thisMonth) ? '<span class="tag">이번 달</span>' : '<span class="tag gray">지난 것</span>';
  };

  async function sendTerms(req, res, { status = 200, error = '', values = {} } = {}) {
    const { thisMonth, people } = await readTx(pool, listTerms);
    const v = { user: '', from_month: '', base: '', allowance: '', ...values };
    const row = (p, t) => `<tr data-term="${p.person.user_id}:${t.from_month}"><td data-label="누구">${esc(p.person.display_name)} <span class="meta">${esc(p.person.title)}</span></td>
<td class="day" data-label="시작하는 달">${t.from_month} ${stateTag(p.terms, t, thisMonth)}</td><td class="num" data-label="기본급">${won(t.base)}</td><td class="num" data-label="고정 수당">${won(t.allowance)}</td><td data-label="적은 사람"><span class="meta">${stamp(t)}</span></td></tr>`;
    const none = (p) => `<tr><td data-label="누구">${esc(p.person.display_name)} <span class="meta">${esc(p.person.title)}</span></td><td colspan="4" data-label="급여 조건"><span class="tag amber">급여 조건 없음</span></td></tr>`;
    await record(pool, req, { action: 'payroll.view', resourceType: 'user', detail: { page: 'terms', people: people.length } });
    res.status(status).send(page(req, '급여 조건', `<p class="meta"><a href="/payroll">월급</a></p>
<h1>급여 조건</h1>
${errorLine(error)}
${NOTICE}
<form class="card" method="post" action="/payroll/terms">${csrfField(req)}
<label>누구 <select name="user" required><option value="">고르세요</option>${people.map(({ person: p }) => `<option value="${p.user_id}"${v.user === p.user_id ? ' selected' : ''}>${esc(p.display_name)} ${esc(p.title)} (${esc(p.department_name)})${p.left_on ? ' · 퇴사' : ''}</option>`).join('')}</select></label>
<label>시작하는 달 <input type="month" name="from_month" value="${esc(v.from_month)}" required></label>
<label>기본급 <small>(원)</small> <input name="base" value="${esc(v.base)}" inputmode="numeric" required></label>
<label>고정 수당 <small>(원, 없으면 0)</small> <input name="allowance" value="${esc(v.allowance)}" inputmode="numeric" required></label>
<button class="primary">더하기</button></form>
<p class="meta">적은 것은 고치거나 지우지 못합니다. 그달부터 다음 줄이 시작하기 전까지 쓰입니다. 지난달로 적으면 지난달의 초안도 바뀝니다. 달 중간에 바뀌는 것은 다루지 않습니다.</p>
<table class="cards"><thead><tr><th>누구</th><th>시작하는 달</th><th class="num">기본급</th><th class="num">고정 수당</th><th>적은 사람</th></tr></thead><tbody>
${people.map((p) => (p.terms.length === 0 ? none(p) : p.terms.map((t) => row(p, t)).join('\n'))).join('\n')}
</tbody></table>`));
  }

  // ── 요율 ────────────────────────────────────
  async function sendRates(req, res, { status = 200, error = '', values = {} } = {}) {
    const { thisMonth, codes } = await readTx(pool, listRates);
    const v = { code: '', from_month: '', percent: '', ...values };
    res.status(status).send(page(req, '요율', `<p class="meta"><a href="/payroll">월급</a></p>
<h1>요율</h1>
${errorLine(error)}
${NOTICE}
<form class="card" method="post" action="/payroll/rates">${csrfField(req)}
<label>공제 <select name="code" required><option value="">고르세요</option>${Object.entries(DEDUCTIONS).map(([k, label]) => `<option value="${k}"${v.code === k ? ' selected' : ''}>${label}</option>`).join('')}</select></label>
<label>시작하는 달 <input type="month" name="from_month" value="${esc(v.from_month)}" required></label>
<label>요율 <small>(%, 소수 둘째 자리까지)</small> <input name="percent" value="${esc(v.percent)}" inputmode="decimal" required></label>
<button class="primary">더하기</button></form>
<p class="meta">적은 것은 고치거나 지우지 못합니다. 미리 넣어 두어도 시작하는 달 전의 계산은 바뀌지 않습니다. 지난달로 적으면 지난달의 초안도 바뀝니다.</p>
<table class="cards"><thead><tr><th>공제</th><th>시작하는 달</th><th class="num">요율</th><th>적은 사람</th></tr></thead><tbody>
${codes.flatMap(({ code, rates }) => rates.map((x) => `<tr data-rate="${code}:${x.from_month}"><td data-label="공제">${DEDUCTIONS[code]}</td><td class="day" data-label="시작하는 달">${x.from_month} ${stateTag(rates, x, thisMonth)}</td><td class="num" data-label="요율">${percentText(x.rate)}</td><td data-label="적은 사람"><span class="meta">${stamp(x)}</span></td></tr>`)).join('\n')}
</tbody></table>`));
  }

  for (const [path, send, add, names] of [
    ['/payroll/terms', sendTerms, addTerm, ['user', 'from_month', 'base', 'allowance']],
    ['/payroll/rates', sendRates, addRate, ['code', 'from_month', 'percent']],
  ]) {
    r.get(path, (req, res) => send(req, res));
    r.post(path, async (req, res) => {
      const values = fieldsOf(req, names);
      try {
        await add(pool, { values, req });
      } catch (e) {
        if (!isExpected(e)) throw e;
        return send(req, res, { status: e.status, error: e.message, values });
      }
      res.redirect(path);
    });
  }

  // ── 한 사람 ───────────────────────────────────
  // 올렸거나 확정한 달이면 저장한 것 { month, run, slip, corrections, today }, 아니면 초안 { month, people: [한 사람] }.
  // 없는 사람이거나 그달에 재직하지 않았으면 null.
  const load = ({ month, user }) => (isMonth(month) && toId(user) !== null ? readTx(pool, async (db) => {
    const run = liveOf(await runsOf(db, month));
    if (!run) return readPayroll(db, { month, userId: user });
    const [slip] = await slipsOf(db, run.id, user);
    return slip ? { month, run, slip, corrections: await correctionsOf(db, slip.id), today: await seoulToday(db) } : null;
  }) : null);

  async function sendSlip(req, res, view, { status = 200, ...more } = {}) {
    await record(pool, req, { action: 'payroll.view', resourceType: 'user', resourceId: view.slip.user_id, detail: { month: view.month } });
    res.status(status).send(page(req, `${view.month} ${view.slip.display_name}`, slipBody(req, view, more)));
  }

  async function sendPerson(req, res, { month, people: [one] }, { status = 200, error = '', extra = {}, other = {} } = {}) {
    const { person, service, term, work, extraInputs, others, pay } = one;
    const canWrite = canManagePayroll(req.user), at = `/payroll/${month}/${person.user_id}`;
    const x = { amount: '', source: '', ...extra }, o = { label: '', amount: '', reason: '', ...other };
    const lineRow = (l) => `<tr data-line="${l.code}" data-amount="${l.amount}"><td data-label="줄">${esc(l.label)}</td><td class="reason" data-label="근거">${esc(l.basis)}</td><td class="num" data-label="금액">${won(l.amount)}</td></tr>`;
    const sums = pay.blocks.length > 0 ? '' : `<tr data-sum="gross"><th scope="row">총액</th><td data-label="근거">더하고 뺀 줄의 합</td><td class="num" data-label="금액"><b>${won(pay.gross)}</b></td></tr>
<tr data-sum="net"><th scope="row">공제를 뺀 금액</th><td data-label="근거">${won(pay.gross)} - ${won(-pay.deduct)}</td><td class="num" data-label="금액"><b>${won(pay.net)}</b></td></tr>`;
    const inputRow = (i, n) => `<tr data-extra-input="${i.id}"><td class="num" data-label="금액">${won(i.amount)} ${n === 0 ? '<span class="tag">쓰는 것</span>' : '<span class="tag gray">앞의 것</span>'}</td><td class="reason" data-label="출처">${esc(i.source)}</td><td data-label="적은 사람"><span class="meta">${stamp(i)}</span></td></tr>`;
    const otherRow = (l) => `<tr data-other="${l.id}"><td data-label="이름">${esc(l.label)}</td><td class="num" data-label="금액">${won(l.amount)}</td><td class="reason" data-label="이유">${esc(l.reason)}<br><span class="meta">${stamp(l)}</span></td>
<td data-label="상태">${l.cancelled_at ? `<span class="tag gray">취소</span> <span class="meta">${esc(l.cancelled_by)} · ${fmtDate(l.cancelled_at)}</span>` : canWrite ? `<form method="post" action="${at}/other/${l.id}/cancel">${csrfField(req)}<button>취소</button></form>` : '쓰는 것'}</td></tr>`;
    await record(pool, req, { action: 'payroll.view', resourceType: 'user', resourceId: person.user_id, detail: { month } });
    res.status(status).send(page(req, `${month} ${person.display_name}`, `<p class="meta"><a href="/payroll?month=${month}">월급</a></p>
<h1>${month} ${esc(person.display_name)} ${esc(person.title)}</h1>
${errorLine(error)}
${NOTICE}
${pay.blocks.length === 0 ? '' : `<section class="card" data-blocks="${pay.blocks.length}"><h2>계산이 끝나지 않았습니다</h2><ul>${pay.blocks.map((b) => `<li data-block="${b.code}">${esc(b.text)}</li>`).join('')}</ul><p class="meta">없는 값을 0원으로 보지 않습니다. 총액과 공제는 모두 채워진 다음에 나옵니다.</p></section>`}
<h2>줄과 근거</h2>
<table class="cards"><thead><tr><th>줄</th><th>근거</th><th class="num">금액</th></tr></thead><tbody>
${pay.lines.map(lineRow).join('\n')}
${sums}
</tbody></table>
<p class="meta">원 미만은 줄마다 한 번 버립니다. 저장한 값이 아니라 지금 계산한 값입니다.</p>
${DIVIDE}
<h2>계산에 쓴 것</h2>
<section class="card"><dl class="fields">
<dt>재직한 날</dt><dd>${service.worked}일 <span class="meta">(그달 ${service.total}일${person.first_on > `${month}-01` ? ` · ${person.first_on} 입사` : ''}${person.left_on && service.worked < service.total && person.left_on.startsWith(month) ? ` · ${person.left_on} 부터 직원이 아님` : ''})</span></dd>
<dt>급여 조건</dt><dd>${term ? `${term.from_month} 부터의 것` : '없음'}</dd>
${work ? `<dt>정한 시간 안</dt><dd>${work.regular}분</dd><dt>정한 시간 밖</dt><dd>${work.extra}분</dd><dt>유급휴가</dt><dd>${work.leave}분</dd>
<dt>확인된 결근</dt><dd>확인된 결근 ${work.absent}일${work.absent > 0 ? ' <span class="meta">저절로 빼지 않았습니다. 뺄지는 사람이 정해 기타 줄로 적습니다.</span>' : ''}</dd>` : '<dt>근무</dt><dd>마감본에 없음</dd>'}
</dl></section>
${extraInputs.length === 0 ? '' : `<h2>적은 수당</h2><table class="cards"><thead><tr><th class="num">금액</th><th>출처</th><th>적은 사람</th></tr></thead><tbody>${extraInputs.map(inputRow).join('\n')}</tbody></table>`}
${!canWrite || !(work?.extra > 0 || extraInputs.length > 0) ? '' : `<h2 id="extra">정한 시간 밖 수당 적기</h2>
<form class="card" method="post" action="${at}/extra">${csrfField(req)}
<p>확인된 시간은 ${work?.extra ?? 0}분입니다. 금액은 앱이 계산하지 않습니다.</p>
<label>금액 <small>(원, 0원도 됩니다)</small> <input name="amount" value="${esc(x.amount)}" inputmode="numeric" required></label>
<label>어디서 계산했는지 <small>(0원이면 그 이유. 본인의 명세서에 그대로 나옵니다)</small> <input name="source" value="${esc(x.source)}" maxlength="${TEXT_MAX}" required></label>
<button class="primary">수당 적기</button></form>`}
${others.length === 0 ? '' : `<h2>적은 기타 줄</h2><table class="cards"><thead><tr><th>이름</th><th class="num">금액</th><th>이유</th><th>상태</th></tr></thead><tbody>${others.map(otherRow).join('\n')}</tbody></table>`}
${!canWrite ? '' : `<h2 id="other">기타 줄 적기</h2>
<form class="card" method="post" action="${at}/other">${csrfField(req)}
<label>이름 <input name="label" value="${esc(o.label)}" maxlength="${LABEL_MAX}" required></label>
<label>금액 <small>(원, 빼려면 -80000)</small> <input name="amount" value="${esc(o.amount)}" required></label>
<label>이유 <input name="reason" value="${esc(o.reason)}" maxlength="${TEXT_MAX}" required></label>
<button class="primary">기타 줄 더하기</button></form>
<p class="meta">기타 줄은 공제하기 전의 총액에 더하거나 뺍니다. 고치거나 지우지 못하고 취소만 합니다. 이름과 이유는 본인의 명세서에 그대로 나옵니다. 건강 같은 개인 사정은 적지 마세요.</p>`}`));
  }

  r.get('/payroll/:month/:user', async (req, res) => {
    let view;
    try {
      view = await load(req.params);
    } catch (e) { return readError(req, res, e); }
    if (!view) return notFound(req, res);
    await (view.run ? sendSlip : sendPerson)(req, res, view);
  });

  // 정정 (48편). 확정본 옆에 붙인다.
  r.post('/payroll/:month/:user/corrections', async (req, res) => {
    let view;
    try {
      view = await load(req.params);
    } catch (e) { return readError(req, res, e); }
    if (!view) return notFound(req, res);
    const values = fieldsOf(req, ['label', 'amount', 'reason']);
    try {
      await addCorrection(pool, { ...view, values, req });
    } catch (e) {
      if (!isExpected(e)) throw e;
      return (view.run ? sendSlip : sendPerson)(req, res, view, { status: e.status, error: e.message, correction: values });
    }
    res.redirect(`/payroll/${view.month}/${view.slip.user_id}#corrections`);
  });

  r.post('/payroll/corrections/:id/settle', async (req, res) => {
    const correction = await findCorrection(pool, req.params.id);
    if (!correction) return notFound(req, res);
    const values = fieldsOf(req, ['settled_on', 'settled_how']);
    const { month, user_id: user } = correction;
    try {
      await settleCorrection(pool, { correction, values, req });
    } catch (e) {
      if (!isExpected(e)) throw e;
      return sendSlip(req, res, await load({ month, user }), { status: e.status, error: e.message, settle: { id: correction.id, ...values } });
    }
    res.redirect(`/payroll/${month}/${user}#corrections`);
  });

  // 적는 주소 셋. act 가 false 를 돌려주면 없는 것이다. form 은 틀렸을 때 적은 값을 되돌려 줄 칸이다.
  const write = (path, names, form, act) => r.post(`/payroll/:month/:user/${path}`, async (req, res) => {
    let view;
    try {
      view = await load(req.params);
    } catch (e) { return readError(req, res, e); }
    if (!view) return notFound(req, res);
    if (view.run) return sendSlip(req, res, view, { status: 409, error: ALREADY_SUBMITTED });
    const values = fieldsOf(req, names);
    try {
      if (await act({ month: view.month, one: view.people[0], values, req }) === false) return notFound(req, res);
    } catch (e) {
      if (!isExpected(e)) throw e;
      return sendPerson(req, res, view, { status: e.status, error: e.message, ...(form ? { [form]: values } : {}) });
    }
    res.redirect(`/payroll/${view.month}/${view.people[0].person.user_id}`);
  });
  write('extra', ['amount', 'source'], 'extra', (input) => addExtra(pool, input));
  write('other', ['label', 'amount', 'reason'], 'other', (input) => addOther(pool, input));
  write('other/:line/cancel', [], null, (input) => cancelOther(pool, { ...input, lineId: input.req.params.line }));

  return r;
}
