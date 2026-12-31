// 근무 확인 화면: 한 달의 목록, 확인거리 하나, 본인의 답과 더하기, 결론.
// 응답 순서: 404(없거나 볼 수 없음) → 403(내가 할 일이 아님) → 400·409. 거부된 시도는 denied 로 남긴다.
import express from 'express';
import { requireLogin } from '../auth.js';
import { record } from '../audit.js';
import { ClosedMonthError, readTx } from '../db.js';
import { canAnswerWorkCheck, canDecideWorkCheck } from '../policy.js';
import {
  KINDS, TEXT_MAX, VERDICTS, WorkCheckError, addAnswer, addSelf, addVerdict, checkKey, findCheck, historyOf, isOffDay, listMonth, readSelfDay,
} from '../work-checks.js';
import { WORK_RULES } from '../work-rules.js';
import { layout, esc, csrfField, fmtDate, notFound } from '../views.js';

const WEEKDAYS = '일월화수목금토';
const PUNCH = { in: '출근', out: '퇴근' };
const STATE = { waiting: ['답 기다림', ' amber'], answered: ['답 있음', ''], decided: ['결론 있음', ' gray'] };
const NOTICE = '<p class="notice">출퇴근 기록으로 만든 검토용 목록입니다. 실제 업무·휴게와 다른 부분을 확인해 주세요.</p>';
const RULES = `<p class="meta">이 회사가 정한 근무 시각은 평일 ${WORK_RULES.start}~${WORK_RULES.end}, 점심 ${WORK_RULES.breakStart}~${WORK_RULES.breakEnd} 입니다. 퇴근이 ${WORK_RULES.lateOutMinutes}분 이상 늦게 찍힌 날을 묻습니다.
늦게 찍혔다고 일했다고 정하지 않고, 미리 신청하지 않았다고 빼지도 않습니다. 저절로 끝나는 것은 없고, 결론은 사람이 근거와 함께 적습니다. 수당은 여기서 다루지 않습니다.</p>`;

// 화면에 보여 줄 업무 오류인가. 그사이 근무를 마감했으면(46편) DB 가 막고 ClosedMonthError 가 온다.
const isExpected = (e) => e instanceof WorkCheckError || e instanceof ClosedMonthError;
const closedNote = (month) => `<p class="notice">근무를 마감한 달이라 답과 결론을 더 적을 수 없습니다. 고칠 일은 <a href="/work-months?month=${month}">월 근무</a>에서 인사 담당이 정정으로 적습니다.</p>`;
const textOf = (v) => (typeof v === 'string' ? v : '');
const pick = (body, names) => Object.fromEntries(names.map((k) => [k, textOf(body?.[k])]));
const tag = ([label, color]) => `<span class="tag${color}">${label}</span>`;
const dayLabel = (day) => `${day} (${WEEKDAYS[new Date(`${day}T00:00:00Z`).getUTCDay()]})`;
const hrefOf = (c) => `/work-checks/${c.userId}/${c.workOn}/${c.kind}`;
const leaveLabel = (days, half) => (days >= 1 ? '하루 휴가' : { am: '오전 반차', pm: '오후 반차' }[half] ?? '반차(오전·오후 모름)');
const range = (e) => (e.start_at === null ? '' : `<b>${e.start_at}~${e.end_at}</b> `);
const lines = (text) => `<span class="post-body">${esc(text)}</span>`;

// 그날 인정되는 기록 한 줄
function dayText(d) {
  if (!d) return '-';
  const extra = [d.holiday ? '회사 쉬는 날' : isOffDay(d) ? '주말' : '', d.leave > 0 ? leaveLabel(d.leave, d.half) : ''].filter(Boolean);
  return `${d.in ?? '없음'} ~ ${d.out ?? '없음'}${extra.length ? ` <span class="tag gray">${extra.join(' · ')}</span>` : ''}`;
}

const timeInputs = (v, required, hint) => `<div class="row"><label>시작 <input type="time" name="start_at" value="${esc(v.start_at)}"${required ? ' required' : ''}></label>
<label>끝 <input type="time" name="end_at" value="${esc(v.end_at)}"${required ? ' required' : ''}></label></div>${hint ? `<p class="meta">${hint}</p>` : ''}`;

export function workCheckRoutes(pool) {
  const r = express.Router();
  // 남의 출퇴근과 휴가가 들어 있다. 로그아웃한 뒤 브라우저나 중간 서버에 남지 않게 한다.
  r.use('/work-checks', requireLogin, (req, res, next) => { res.set('Cache-Control', 'private, no-store'); next(); });

  const errorPage = (req, res, status, title, message) => res.status(status).send(layout(req, {
    title, active: 'work-checks',
    body: `<div class="empty"><h1>${title}</h1><p>${esc(message)}</p><p><a href="/work-checks">근무 확인으로</a></p></div>`,
  }));

  // ── 목록 ───────────────────────────────────
  r.get('/work-checks', async (req, res) => {
    let list;
    try {
      list = await readTx(pool, (db) => listMonth(db, req.user, req.query.month));
    } catch (e) {
      if (!isExpected(e)) throw e;
      return errorPage(req, res, e.status, '볼 수 없는 달', e.message);
    }
    const { month, thisMonth, closed, total, checks } = list;
    const todo = (c) => {
      if (closed) return '';
      if (c.mine && c.state === 'waiting') return ' <b>내가 답할 것</b>';
      return c.canDecide && c.state === 'answered' ? ' <b>내가 정할 것</b>' : '';
    };
    const row = (c) => `<tr data-check="${checkKey(c)}" data-state="${c.state}"><td class="day" data-label="날짜">${dayLabel(c.workOn)}</td>
<td data-label="누구">${esc(c.person.display_name)} <span class="meta">${esc(c.person.department_name)}</span></td>
<td data-label="기록">${dayText(c.day)}</td>
<td data-label="확인할 것"><a href="${hrefOf(c)}">${KINDS[c.kind]}</a>${c.found ? '' : ' <span class="tag gray">지금 기록으로는 해당 없음</span>'}</td>
<td data-label="상태">${tag(STATE[c.state])}${c.state === 'decided' && c.answeredAfter ? ' <span class="tag amber">결론 뒤에 답이 더 있음</span>' : ''}${todo(c)}</td></tr>`;
    const table = (rows) => `<table class="cards"><thead><tr><th>날짜</th><th>누구</th><th>기록</th><th>확인할 것</th><th>상태</th></tr></thead><tbody>
${rows.map(row).join('\n')}
</tbody></table>`;
    const open = checks.filter((c) => c.state !== 'decided'), done = checks.filter((c) => c.state === 'decided');
    res.send(layout(req, {
      title: '근무 확인', active: 'work-checks',
      body: `<div class="bar"><h1>근무 확인</h1><a class="btn ghost" href="/work-checks/self">기록에 없는 것 더하기</a></div>
${NOTICE}
<form class="row search" method="get" action="/work-checks"><input type="month" name="month" value="${month}" max="${thisMonth}" aria-label="달" required><button class="primary">보기</button></form>
${closed ? closedNote(month) : ''}
<p class="what" data-days="${total}" data-checks="${checks.length}">${month} · 전체 ${total}일 중 확인할 것 ${checks.length}건</p>
<p class="meta">내가 볼 수 있는 사람의 어제까지만 셉니다. 전체는 사람마다 평일을 센 것이고, 회사 쉬는 날은 뺍니다.</p>
${open.length === 0 ? '<div class="card"><p class="meta">남은 것이 없습니다.</p></div>' : table(open)}
${done.length === 0 ? '' : `<details><summary>끝난 것 ${done.length}건</summary>${table(done)}</details>`}
${RULES}`,
    }));
  });

  // ── 본인이 더하기 ────────────────────────────────
  // /work-checks/:user/:day/:kind 와는 마디 수가 달라 겹치지 않는다.
  const selfPage = (req, values, { day = null, exists = false, error = '' } = {}) => layout(req, {
    title: '기록에 없는 것 더하기', active: 'work-checks',
    body: `<p class="meta"><a href="/work-checks">근무 확인</a></p>
<h1>기록에 없는 것 더하기</h1>
${error ? `<p class="error" role="alert">${esc(error)}</p>` : ''}
<p>점심시간에 일했거나 밖에서 바로 퇴근한 것처럼 출퇴근 기록에 안 나타나는 것을 적습니다. 내 것만, 지난 날에 하나씩 더합니다.</p>
${day ? `<p class="meta">${dayLabel(day.workOn)} 기록: ${dayText(day)}</p>` : ''}
${exists ? `<p class="notice">그날에 더한 것이 이미 있습니다. <a href="/work-checks/${req.user.id}/${day.workOn}/self">그 화면에서 답을 덧붙이세요.</a></p>` : ''}
<form class="card" method="post" action="/work-checks/self">${csrfField(req)}
<label>날짜 <input type="date" name="on" value="${esc(values.on)}" required></label>
<label>무엇을 했나요 <textarea name="answer" rows="3" maxlength="${TEXT_MAX}" required>${esc(values.answer)}</textarea></label>
${timeInputs(values, true, '')}
<button class="primary">더하기</button></form>
<p class="meta">더하면 결론을 적을 사람과 인사 담당에게 보입니다. 넣은 뒤에는 고칠 수 없고 답을 덧붙일 수 있습니다. 건강 같은 개인 사정은 적지 마세요.</p>
${RULES}`,
  });

  r.get('/work-checks/self', async (req, res) => {
    const values = { on: textOf(req.query.on), answer: '', start_at: '', end_at: '' };
    if (values.on === '') return res.send(selfPage(req, values));
    try {
      res.send(selfPage(req, values, await readSelfDay(pool, req.user.id, values.on)));
    } catch (e) {
      if (!isExpected(e)) throw e;
      res.status(e.status).send(selfPage(req, values, { error: e.message }));
    }
  });

  r.post('/work-checks/self', async (req, res) => {
    const values = pick(req.body, ['on', 'answer', 'start_at', 'end_at']);
    try {
      res.redirect(hrefOf(await addSelf(pool, { values, req })));
    } catch (e) {
      if (!isExpected(e)) throw e;
      res.status(e.status).send(selfPage(req, values, { error: e.message }));
    }
  });

  // ── 확인거리 하나 ────────────────────────────────
  function eventRow(e) {
    let what, text;
    if (e.type === 'punch') [what, text] = ['찍힌 기록', `${PUNCH[e.kind]} <b>${e.time}</b>`];
    else if (e.type === 'correction') [what, text] = [e.status === 'approved' ? '정정 승인' : '정정 결재 중', `${PUNCH[e.kind]} <b>${e.time}</b>`];
    else if (e.type === 'leave') [what, text] = [e.kind === 'use' ? '휴가' : '휴가 취소', leaveLabel(e.days, e.half)];
    else if (e.type === 'answer') [what, text] = ['답', `${range(e)}${lines(e.text)}<br><span class="meta">${esc(e.by)}</span>`];
    else {
      [what, text] = ['결론', `<b>${VERDICTS[e.verdict]}</b> ${range(e)}${e.current ? '<span class="tag">쓰이는 결론</span>' : '<span class="tag gray">앞의 결론</span>'}${e.answered ? '' : ' <span class="tag amber">답 없이 정함</span>'}
<br>근거: ${lines(e.text)}<br><span class="meta">${esc(e.by)}</span>`];
    }
    return `<tr data-event="${e.type}"><td class="day" data-label="언제">${fmtDate(e.at)}</td><td data-label="무엇">${what}</td><td data-label="내용">${text}</td></tr>`;
  }

  // form 은 되돌려 줄 때 그 양식('answer' 나 'verdict')에만 채울 값이다.
  async function detailPage(req, check, { form = '', values = {}, error = '' } = {}) {
    const events = await readTx(pool, (db) => historyOf(db, check));
    const valuesOf = (name) => ({ answer: '', verdict: '', start_at: '', end_at: '', basis: '', ...(form === name ? values : {}) });
    const a = valuesOf('answer'), v = valuesOf('verdict');
    const answerForm = `<h2>${check.state === 'waiting' ? '답하기' : '답 덧붙이기'}</h2>
<form class="card" method="post" action="${hrefOf(check)}/answer">${csrfField(req)}
<label>그날 어땠나요 <textarea name="answer" rows="3" maxlength="${TEXT_MAX}" required>${esc(a.answer)}</textarea></label>
${timeInputs(a, false, '시각은 있을 때만 적습니다. 적으려면 둘 다 적습니다.')}
<button class="primary">답 남기기</button></form>
<p class="meta">답은 결론을 적을 사람과 인사 담당이 봅니다. 고칠 수 없고 덧붙일 수 있습니다. 건강 같은 개인 사정은 적지 마세요.</p>`;
    const verdictForm = `<h2>${check.state === 'decided' ? '새 결론 덧붙이기' : '결론 적기'}</h2>
${check.state === 'waiting' ? '<p class="notice">아직 본인의 답이 없습니다. 지금 정하면 <b>답 없이 정함</b> 이라고 남습니다.</p>' : ''}
<form class="card" method="post" action="${hrefOf(check)}/verdict">${csrfField(req)}
<fieldset><legend>결론</legend>${Object.entries({
    worked: '몇 시부터 몇 시까지 일했는지 적습니다', not_worked: '시각을 비웁니다', fixed: '실제 출근과 퇴근 시각을 적습니다',
  }).map(([key, hint]) => `<label class="check"><input type="radio" name="verdict" value="${key}"${v.verdict === key ? ' checked' : ''} required> ${VERDICTS[key]} <small>(${hint})</small></label>`).join('\n')}</fieldset>
${timeInputs(v, false, '')}
<label>근거 <small>(본인이 봅니다)</small> <textarea name="basis" rows="3" maxlength="${TEXT_MAX}" required>${esc(v.basis)}</textarea></label>
<button class="primary">결론 남기기</button></form>
<p class="meta">결론은 고칠 수 없습니다. 틀렸으면 새 결론을 덧붙이고, 가장 나중 것이 쓰입니다. 원래 찍힌 기록은 바뀌지 않습니다.</p>`;
    return layout(req, {
      title: `${check.workOn} ${KINDS[check.kind]}`, active: 'work-checks',
      body: `<p class="meta"><a href="/work-checks?month=${check.workOn.slice(0, 7)}">근무 확인</a></p>
<h1>${dayLabel(check.workOn)} ${KINDS[check.kind]}</h1>
${error ? `<p class="error" role="alert">${esc(error)}</p>` : ''}
${NOTICE}
<section class="card"><dl class="fields"><dt>누구</dt><dd>${esc(check.person.display_name)} ${esc(check.person.title)} · ${esc(check.person.department_name)}</dd>
<dt>인정되는 기록</dt><dd>${dayText(check.day)}</dd><dt>상태</dt><dd>${tag(STATE[check.state])}${check.found ? '' : ' <span class="tag gray">지금 기록으로는 해당 없음</span>'}</dd></dl></section>
<h2>지금까지</h2>
${events.length === 0 ? '<div class="card"><p class="meta">그날의 기록이 없습니다.</p></div>' : `<table class="cards"><thead><tr><th>언제</th><th>무엇</th><th>내용</th></tr></thead><tbody>
${events.map(eventRow).join('\n')}
</tbody></table>`}
${check.closed ? closedNote(check.workOn.slice(0, 7)) : ''}
${!check.closed && canAnswerWorkCheck(req.user, check.person) ? answerForm : ''}
${!check.closed && canDecideWorkCheck(req.user, check.person) ? verdictForm : ''}
${RULES}`,
    });
  }

  const load = (req) => readTx(pool, (db) => findCheck(db, req.user, { userId: req.params.user, workOn: req.params.day, kind: req.params.kind }));

  r.get('/work-checks/:user/:day/:kind', async (req, res) => {
    const check = await load(req);
    if (!check) return notFound(req, res);
    res.send(await detailPage(req, check));
  });

  const ACTIONS = {
    answer: { can: canAnswerWorkCheck, run: addAnswer, fields: ['answer', 'start_at', 'end_at'], refuse: '답은 본인만 적습니다.' },
    verdict: { can: canDecideWorkCheck, run: addVerdict, fields: ['verdict', 'start_at', 'end_at', 'basis'], refuse: '결론은 그 사람이 지금 속한 부서의 부서장이 적습니다. 자기 것은 누구도 정하지 못합니다.' },
  };
  for (const [action, { can, run, fields, refuse }] of Object.entries(ACTIONS)) {
    r.post(`/work-checks/:user/:day/:kind/${action}`, async (req, res) => {
      const check = await load(req);
      if (!check) return notFound(req, res);
      if (!can(req.user, check.person)) {
        await record(pool, req, { action: `work_check.${action}`, resourceType: 'user', resourceId: check.userId, result: 'denied', detail: { kind: check.kind } });
        return errorPage(req, res, 403, '할 수 없습니다', refuse);
      }
      const values = pick(req.body, fields);
      try {
        await run(pool, { check, values, req });
      } catch (e) {
        if (!isExpected(e)) throw e;
        return res.status(e.status).send(await detailPage(req, check, { form: action, values, error: e.message }));
      }
      res.redirect(hrefOf(check));
    });
  }

  return r;
}
