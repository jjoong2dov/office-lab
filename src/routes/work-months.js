// 월 근무 화면: 한 달의 정리표, 한 사람의 하루하루, 마감, 정정.
// 응답 순서: 404(없거나 볼 수 없음) → 403(내가 할 일이 아님) → 400·409. 거부된 시도는 denied 로 남긴다.
import express from 'express';
import { requireLogin } from '../auth.js';
import { record } from '../audit.js';
import { readTx } from '../db.js';
import { canAdjustWorkMonth, canCloseWorkMonth } from '../policy.js';
import { WorkCheckError } from '../work-checks.js';
import { FIELDS, LOOK, REASON_MAX, WorkMonthError, addWorkAdjustment, closeWorkMonth, readWorkMonth } from '../work-months.js';
import { WORK_RULES } from '../work-rules.js';
import { layout, esc, csrfField, fmtDate, notFound } from '../views.js';

const WEEKDAYS = '일월화수목금토';
const KEYS = Object.keys(FIELDS);
const NOTICE = `<p class="notice">휴가는 일한 시간에 더하지 않습니다. 점심(${WORK_RULES.breakStart}~${WORK_RULES.breakEnd})은 예정된 휴게라서 뺐고, 실제로 쉬었는지는 앱이 모릅니다.</p>
<p class="meta">이 숫자로 수당을 계산하지 않습니다. 연장·야간·휴일로 나누는 일과 수당은 근로계약과 법을 확인해야 합니다.</p>`;

const textOf = (v) => (typeof v === 'string' ? v : '');
const isMonth = (v) => /^\d{4}-(0[1-9]|1[0-2])$/.test(v);
const isExpected = (e) => e instanceof WorkMonthError || e instanceof WorkCheckError;   // 달을 읽는 일은 work-checks.js 의 readMonth 가 한다
const dayLabel = (day) => `${day} (${WEEKDAYS[new Date(`${day}T00:00:00Z`).getUTCDay()]})`;

// 분을 '152시간 30분' 으로. signed 면 앞에 + 나 - 를 붙인다.
function timeText(minutes, signed = false) {
  const n = Math.abs(minutes), h = Math.floor(n / 60), m = n % 60;
  const text = [h > 0 ? `${h}시간` : '', m > 0 || h === 0 ? `${m}분` : ''].filter(Boolean).join(' ');
  return `${minutes < 0 ? '-' : signed ? '+' : ''}${text}`;
}
const dataOf = (values, keys) => keys.map((k) => `data-${k}="${values[k]}"`).join(' ');
const closedLine = (closing) => (closing
  ? `<p class="ok" data-closed>${esc(closing.closer)} 님이 ${fmtDate(closing.closed_at)} 에 마감했습니다. 아래는 그때 저장한 숫자이고, 고친 것은 정정으로 옆에 붙습니다.</p>` : '');
const basisText = (basis) => basis.split('\n').map((line) => (line.startsWith(LOOK)
  ? `<span class="tag amber">확인</span> ${esc(line.slice(LOOK.length))}` : esc(line))).join('<br>');

// 마감 뒤에 승인된 정정과 휴가. who 면 누구의 것인지도 적는다.
function changedPart(changed, who) {
  if (changed.length === 0) return '';
  const three = (d) => (d ? KEYS.map((k) => `${FIELDS[k]} ${timeText(d[k])}`).join(' · ') : '없음');
  return `<h2>마감 뒤에 달라진 것</h2>
<p class="meta">마감한 뒤에 승인된 출퇴근 정정과 휴가입니다. 마감본에는 저절로 반영되지 않습니다. 반영하려면 인사 담당이 정정을 적습니다.</p>
<table class="cards"><thead><tr><th>날짜</th>${who ? '<th>누구</th>' : ''}<th>무엇</th><th>마감본</th><th>지금 기록으로 세면</th></tr></thead><tbody>
${changed.map((e) => `<tr data-changed="${e.work_on}"><td class="day" data-label="날짜">${dayLabel(e.work_on)}</td>
${who ? `<td data-label="누구">${esc(e.person.display_name)}</td>` : ''}<td data-label="무엇">${esc(e.what)}<br><span class="meta">${fmtDate(e.at)}</span></td>
<td data-label="마감본">${three(e.before)}</td><td data-label="지금 세면">${e.differs ? three(e.now) : '같음'}${e.now?.open > 0 ? `<br><span class="tag amber">결론 없는 것 ${e.now.open}건</span>` : ''}</td></tr>`).join('\n')}
</tbody></table>`;
}

export function workMonthRoutes(pool) {
  const r = express.Router();
  // 남의 근무시간과 휴가가 들어 있다. 로그아웃한 뒤 브라우저나 중간 서버에 남지 않게 한다.
  r.use('/work-months', requireLogin, (req, res, next) => { res.set('Cache-Control', 'private, no-store'); next(); });

  const errorPage = (req, res, status, title, message) => res.status(status).send(layout(req, {
    title, active: 'work-months',
    body: `<div class="empty"><h1>${title}</h1><p>${esc(message)}</p><p><a href="/work-months">월 근무로</a></p></div>`,
  }));

  // ── 한 달 ───────────────────────────────────
  function remainingPart(remaining) {
    if (remaining.length === 0) return '';
    return `<h2>마감하려면 끝나야 하는 것 ${remaining.length}건</h2>
<table class="cards"><thead><tr><th>날짜</th><th>누구</th><th>무엇</th></tr></thead><tbody>
${remaining.map((x) => `<tr data-left="${x.userId}:${x.workOn}"><td class="day" data-label="날짜">${dayLabel(x.workOn)}</td><td data-label="누구">${esc(x.person.display_name)} <span class="meta">${esc(x.person.department_name)}</span></td>
<td data-label="무엇">${x.kind ? `<a href="/work-checks/${x.userId}/${x.workOn}/${x.kind}">${esc(x.what)}</a>` : esc(x.what)}</td></tr>`).join('\n')}
</tbody></table>`;
  }

  async function monthPage(req, rawMonth, error = '') {
    const canClose = canCloseWorkMonth(req.user);
    const { month, thisMonth, closing, people, changed, remaining } = await readTx(pool, (db) => readWorkMonth(db, req.user, { month: rawMonth, withRemaining: canClose }));
    const cell = ({ totals, adjusted }, k) => `<td class="num" data-label="${FIELDS[k]}">${timeText(totals[k])}${adjusted[k] === 0 ? '' : `<br><span class="meta">정정 ${timeText(adjusted[k], true)}</span>`}</td>`;
    const row = (p) => `<tr data-person="${p.person.user_id}" ${dataOf(p.totals, [...KEYS, 'open'])}><td data-label="누구"><a href="/work-months/${month}/${p.person.user_id}">${esc(p.person.display_name)}</a> <span class="meta">${esc(p.person.department_name)}</span></td>
${KEYS.map((k) => cell(p, k)).join('')}<td class="num" data-label="남은 확인">${p.totals.open === 0 ? '없음' : `<span class="tag amber">${p.totals.open}건</span>`}${p.adjustments.length === 0 ? '' : `<br><span class="meta">정정 ${p.adjustments.length}줄</span>`}</td></tr>`;
    const closeForm = !canClose || closing || month >= thisMonth ? '' : `<h2>마감</h2>
<form class="card" method="post" action="/work-months/${month}/close">${csrfField(req)}
<p>모두의 날마다 숫자와 근거를 지금 그대로 저장합니다. 그 뒤로 이 달에는 답과 결론을 적을 수 없고, 고칠 일은 정정으로 옆에 붙입니다.</p>
<label class="check"><input type="checkbox" required> 마감은 풀 수 없다는 것을 확인했습니다</label>
<button class="primary">${month} 마감하기</button></form>`;
    return layout(req, {
      title: '월 근무', active: 'work-months',
      body: `<h1>월 근무</h1>
${error ? `<p class="error" role="alert">${esc(error)}</p>` : ''}
<form class="row search" method="get" action="/work-months"><input type="month" name="month" value="${month}" max="${thisMonth}" aria-label="달" required><button class="primary">보기</button></form>
${closedLine(closing)}
${NOTICE}
<h2>${month} 확인된 시간${closing ? '' : ' <span class="tag amber">마감 전</span>'}</h2>
${month === thisMonth ? '<p class="meta">아직 끝나지 않은 달이라 어제까지만 셉니다.</p>' : ''}
${people.length === 0 ? '<div class="card"><p class="meta">그달에 센 사람이 없습니다.</p></div>' : `<table class="cards"><thead><tr><th>누구</th>${KEYS.map((k) => `<th class="num">${FIELDS[k]}</th>`).join('')}<th class="num">남은 확인</th></tr></thead><tbody>
${people.map(row).join('\n')}
</tbody></table>`}
${changedPart(changed, true)}
${remainingPart(remaining)}
${closeForm}`,
    });
  }

  r.get('/work-months', async (req, res) => {
    try {
      res.send(await monthPage(req, req.query.month));
    } catch (e) {
      if (!isExpected(e)) throw e;
      errorPage(req, res, e.status, '볼 수 없는 달', e.message);
    }
  });

  r.post('/work-months/:month/close', async (req, res) => {
    const { month } = req.params;
    if (!isMonth(month)) return notFound(req, res);
    if (!canCloseWorkMonth(req.user)) {
      await record(pool, req, { action: 'work_month.close', resourceType: 'work_closing', result: 'denied' });
      return errorPage(req, res, 403, '할 수 없습니다', '월 근무는 인사 담당만 마감합니다.');
    }
    try {
      await closeWorkMonth(pool, { month, req });
    } catch (e) {
      if (!isExpected(e)) throw e;
      if (e.status === 400) return errorPage(req, res, 400, '마감할 수 없는 달', e.message);
      return res.status(e.status).send(await monthPage(req, month, e.message));
    }
    res.redirect(`/work-months?month=${month}`);
  });

  // ── 한 사람 ───────────────────────────────────
  const load = (req) => (isMonth(req.params.month)
    ? readTx(pool, (db) => readWorkMonth(db, req.user, { month: req.params.month, userId: req.params.user })) : null);

  function personPage(req, { month, closing, people: [one], changed }, { values = {}, error = '' } = {}) {
    const { person, days, adjustments, totals, adjusted } = one;
    const v = { on: '', field: '', minutes: '', reason: '', ...values };
    const fixes = Map.groupBy(adjustments, (a) => a.workOn);
    const dayRow = (d) => `<tr data-day="${d.workOn}" ${dataOf(d, KEYS)}><td class="day" data-label="날짜">${dayLabel(d.workOn)}</td>
${KEYS.map((k) => `<td class="num" data-label="${FIELDS[k]}">${timeText(d[k])}</td>`).join('')}<td data-label="근거">${basisText(d.basis)}${d.kinds.map((k) => `<br><a href="/work-checks/${person.user_id}/${d.workOn}/${k}">근무 확인으로</a>`).join('')}</td></tr>`;
    const fixRow = (a) => `<tr data-adjust="${a.id}"><td data-label="정정"><span class="tag">정정</span></td>
${KEYS.map((k) => `<td class="num" data-label="${FIELDS[k]}">${a.field === k ? `<b>${timeText(a.minutes, true)}</b>` : ''}</td>`).join('')}<td class="reason" data-label="이유">${esc(a.reason)}<br><span class="meta">${esc(a.by)} · ${fmtDate(a.created_at)}</span></td></tr>`;
    const adjustForm = !closing || !canAdjustWorkMonth(req.user, person) ? '' : `<h2 id="adjust">정정 적기</h2>
<form class="card" method="post" action="/work-months/${month}/${person.user_id}/adjust">${csrfField(req)}
<label>날짜 <input type="date" name="on" value="${esc(v.on)}" min="${days[0]?.workOn ?? ''}" max="${days.at(-1)?.workOn ?? ''}" required></label>
<label>칸 <select name="field" required><option value="">고르세요</option>${KEYS.map((k) => `<option value="${k}"${v.field === k ? ' selected' : ''}>${FIELDS[k]}</option>`).join('')}</select></label>
<label>더하거나 뺄 분 <small>(빼려면 -30)</small> <input name="minutes" value="${esc(v.minutes)}" inputmode="text" pattern="[+\\-]?[0-9]{1,4}" required></label>
<label>이유 <small>(본인과 부서장이 봅니다)</small> <input name="reason" value="${esc(v.reason)}" maxlength="${REASON_MAX}" required></label>
<button class="primary">정정 붙이기</button></form>
<p class="meta">정정은 고치거나 지울 수 없습니다. 잘못 적었으면 반대로 하나 더 적습니다. 건강 같은 개인 사정은 적지 마세요.</p>`;
    return layout(req, {
      title: `${month} ${person.display_name}`, active: 'work-months',
      body: `<p class="meta"><a href="/work-months?month=${month}">월 근무</a></p>
<h1>${month} ${esc(person.display_name)} ${esc(person.title)}</h1>
${error ? `<p class="error" role="alert">${esc(error)}</p>` : ''}
${closedLine(closing)}
${NOTICE}
<section class="card"><dl class="fields">${KEYS.map((k) => `<dt>${FIELDS[k]}</dt><dd><b>${timeText(totals[k])}</b>${adjusted[k] === 0 ? '' : ` <span class="meta">정정 ${timeText(adjusted[k], true)} 을 넣은 값</span>`}</dd>`).join('')}
<dt>남은 확인</dt><dd>${totals.open === 0 ? '없음' : `${totals.open}건`}</dd></dl></section>
${changedPart(changed, false)}
<h2>하루하루</h2>
${days.length === 0 ? '<div class="card"><p class="meta">그달에 센 날이 없습니다.</p></div>' : `<table class="cards"><thead><tr><th>날짜</th>${KEYS.map((k) => `<th class="num">${FIELDS[k]}</th>`).join('')}<th>근거</th></tr></thead><tbody>
${days.map((d) => [dayRow(d), ...(fixes.get(d.workOn) ?? []).map(fixRow)].join('\n')).join('\n')}
</tbody></table>`}
${adjustForm}`,
    });
  }

  r.get('/work-months/:month/:user', async (req, res) => {
    try {
      const view = await load(req);
      if (!view) return notFound(req, res);
      res.send(personPage(req, view));
    } catch (e) {
      if (!isExpected(e)) throw e;
      errorPage(req, res, e.status, '볼 수 없는 달', e.message);
    }
  });

  r.post('/work-months/:month/:user/adjust', async (req, res) => {
    let view;
    try {
      view = await load(req);
    } catch (e) {
      if (!isExpected(e)) throw e;
      return errorPage(req, res, e.status, '볼 수 없는 달', e.message);
    }
    if (!view) return notFound(req, res);
    const [{ person }] = view.people;
    if (!canAdjustWorkMonth(req.user, person)) {
      await record(pool, req, { action: 'work_month.adjust', resourceType: 'user', resourceId: person.user_id, result: 'denied' });
      return errorPage(req, res, 403, '할 수 없습니다', '정정은 인사 담당만 적습니다. 자기 것은 인사 담당이어도 적지 못합니다.');
    }
    const values = Object.fromEntries(['on', 'field', 'minutes', 'reason'].map((k) => [k, textOf(req.body?.[k])]));
    try {
      await addWorkAdjustment(pool, { month: view.month, person, values, req });
    } catch (e) {
      if (!isExpected(e)) throw e;
      return res.status(e.status).send(personPage(req, view, { values, error: e.message }));
    }
    res.redirect(`/work-months/${view.month}/${person.user_id}`);
  });

  return r;
}
