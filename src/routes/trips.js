// 출장비 화면 (91편): 목록, 적기, 출장 하나.
// 얼마를 돌려주거나 더 받는지와 지금 할 수 있는 일은 trips.js 가, 누가 볼 수 있는지는 policy.js 가 정한다. 여기서는 그것을 그리기만 한다.
// 기록: 바꾼 일은 trips.js 가 남긴다. 거부된 것(403, 볼 수 없는 것의 404)은 여기서 denied 로 남긴다. 화면을 연 것은 남기지 않는다.
import crypto from 'node:crypto';
import express from 'express';
import { addDays } from '../attendance.js';
import { requireLogin } from '../auth.js';
import { record } from '../audit.js';
import { isKey } from '../orders.js';
import { canManageTripMoney, isTripOwner } from '../policy.js';
import { todayInSeoul } from '../stock.js';
import { TaskError } from '../tasks.js';
import {
  ACTIONS, DECISIONS, KINDS, MONEY_MAX, NOTE_MAX, PLACE_MAX, PURPOSE_MAX, REASON_MAX, START_DAYS,
  canDo, changeTrip, costDays, createTrip, listTrips, loadTrip, won,
} from '../trips.js';
import { layout, esc, csrfField, notFound } from '../views.js';
import { whenText } from './parcels.js';
import { dayText, leftTag } from './tasks.js';

const pick = (from, names) => Object.fromEntries(names.map((k) => [k, typeof from?.[k] === 'string' ? from[k] : '']));
const FIELDS = ['place', 'purpose', 'from_on', 'to_on'];
const errorLine = (text) => (text ? `<p class="error" role="alert">${esc(text)}</p>` : '');
const person = (name, title) => `${esc(name)} ${esc(title)}`;

const SCOPE = '국내 출장 한 건을 다룹니다. 외국 돈, 하루 얼마씩 정해진 돈, 회사 카드로 쓴 것, 월급에서 떼는 것, 미리 준 돈을 나눠 여러 번 준 것은 다루지 않습니다.';
const OUTSIDE = '앱은 돈을 보내거나 받지 않습니다. 돈이 실제로 오갔는지는 다루지 않습니다.';
const READERS = '본인과 경영지원팀만 봅니다. 부서장도 보지 못합니다.';

const STATUS = { open: ['쓰는 중', 'tag gray'], sent: ['냄 · 정산 기다림', 'tag amber'], settled: ['정산 확정', 'tag'] };
const statusTag = (t) => `<span class="${STATUS[t.status][1]}">${STATUS[t.status][0]}</span>`;
const DECISION_TAG = { wait: 'tag gray', yes: 'tag', no: 'tag red' };
const EVENTS = {
  create: '출장을 적었습니다', advance: '미리 준 돈을 적었습니다', cost: '쓴 돈을 적었습니다', uncost: '쓴 돈을 뺐습니다',
  send: '다 적었다고 냈습니다', back: '되돌렸습니다', decide: '줄을 정했습니다', settle: '정산을 확정했습니다',
};

// 차이를 적는 말. 확정하기 전에는 늘 '지금까지' 를 붙인다.
const wayText = ({ way, diff }) => (way === 'even' ? '없음' : `${way === 'back' ? '돌려줄 돈' : '더 받을 돈'} ${won(diff)}`);
const shortText = (t) => `${t.status === 'settled' ? '' : '지금까지 '}${wayText(t.sum)}`;
const sentence = (t, sum) => `${t.status === 'settled' ? '정산 확정: ' : '지금까지 셈하면 '}${sum.way === 'even' ? '돌려줄 돈도 더 받을 돈도 없음' : wayText(sum)}`;
const daysText = (t, year) => (t.from_on === t.to_on ? dayText(t.from_on, year) : `${dayText(t.from_on, year)} ~ ${dayText(t.to_on, year)}`);

export function tripRoutes(pool) {
  const r = express.Router();
  r.use('/trips', requireLogin, (req, res, next) => { res.set('Cache-Control', 'private, no-store'); next(); });

  const denied = (req, action, resourceId = null, detail = {}) => record(pool, req, { action, resourceType: 'business_trip', resourceId, result: 'denied', detail });

  // ── 목록 ───────────────────────────────────
  r.get('/trips', async (req, res) => {
    const manages = canManageTripMoney(req.user);
    const all = req.query.box === 'all';
    if (all && !manages) {
      return res.status(403).send(layout(req, {
        title: '할 수 없습니다', active: 'trips', body: '<div class="empty"><h1>할 수 없습니다</h1><p>모두의 출장비는 경영지원팀만 봅니다.</p><p><a href="/trips">내 출장비</a></p></div>',
      }));
    }
    const { today, trips } = await listTrips(pool, req.user, { all });
    const year = today.slice(0, 4);
    const tab = (href, label, on) => `<a class="btn${on ? '' : ' ghost'}" href="${href}"${on ? ' aria-current="page"' : ''}>${label}</a>`;
    const row = (t) => `<tr data-trip="${t.id}" data-status="${t.status}"><td data-label="번호"><a href="/trips/${t.id}">${t.trip_no}</a></td>
${all ? `<td data-label="간 사람">${person(t.owner_name, t.owner_title)}${leftTag(t.owner_left)}</td>` : ''}<td data-label="어디">${esc(t.place)}</td><td data-label="언제">${daysText(t, year)}</td>
<td class="num" data-label="미리 받은 돈">${won(t.sum.advance)}</td><td class="num" data-label="쓴 돈">${won(t.sum.spent)}</td><td class="num" data-label="차이">${shortText(t)}</td><td data-label="지금">${statusTag(t)}</td></tr>`;
    res.send(layout(req, {
      title: '출장비', active: 'trips',
      body: `<div class="bar"><h1>출장비</h1><a class="btn" href="/trips/new">출장 적기</a></div>
${manages ? `<div class="row tabs">${tab('/trips?box=mine', '내 것', !all)}${tab('/trips?box=all', '모두', all)}</div>` : ''}
${trips.length ? `<table class="cards"><thead><tr><th>번호</th>${all ? '<th>간 사람</th>' : ''}<th>어디</th><th>언제</th><th>미리 받은 돈</th><th>쓴 돈</th><th>차이</th><th>지금</th></tr></thead><tbody>
${trips.map(row).join('\n')}
</tbody></table>` : `<div class="card"><p class="meta">${all ? '적은 출장이 없습니다.' : '내가 적은 출장이 없습니다.'}</p></div>`}
<p class="meta">돌려줄 돈은 간 사람이 회사에 돌려줄 돈, 더 받을 돈은 간 사람이 회사에서 더 받을 돈입니다. ${READERS}</p>
<p class="meta">${SCOPE} ${OUTSIDE}</p>`,
    }));
  });

  // ── 적기 ───────────────────────────────────
  async function newPage(req, values, { error = '', fresh = false } = {}) {
    const today = await todayInSeoul(pool);
    return layout(req, {
      title: '출장 적기', active: 'trips',
      body: `<p class="meta"><a href="/trips">출장비</a></p><h1>출장 적기</h1>
<p class="notice">${SCOPE}</p>
${errorLine(error)}
<form class="card" method="post" action="/trips">${csrfField(req)}<input type="hidden" name="submit_key" value="${!fresh && isKey(values.submit_key) ? values.submit_key : crypto.randomUUID()}" autocomplete="off">
<label>어디 <small>(${PLACE_MAX}자까지)</small> <input name="place" value="${esc(values.place)}" maxlength="${PLACE_MAX}" autocomplete="off" required></label>
<label>무슨 일로 <small>(${PURPOSE_MAX}자까지)</small> <input name="purpose" value="${esc(values.purpose)}" maxlength="${PURPOSE_MAX}" autocomplete="off" required></label>
<label>가는 날 <small>(지난 ${START_DAYS}일부터 앞으로 ${START_DAYS}일)</small> <input type="date" name="from_on" value="${esc(values.from_on)}" min="${addDays(today, -START_DAYS)}" max="${addDays(today, START_DAYS)}" required></label>
<label>오는 날 <input type="date" name="to_on" value="${esc(values.to_on)}" min="${addDays(today, -START_DAYS)}" required></label>
<p class="meta">적은 뒤에는 고치거나 지울 수 없습니다. 미리 받은 돈은 경영지원팀이 적습니다. ${READERS}</p>
<button class="primary">적기</button></form>`,
    });
  }

  // new 는 /trips/:id 보다 먼저 와야 번호로 읽지 않는다
  r.get('/trips/new', async (req, res) => { res.send(await newPage(req, pick({}, FIELDS))); });

  r.post('/trips', async (req, res) => {
    const values = pick(req.body, [...FIELDS, 'submit_key']);
    let id;
    try {
      id = await createTrip(pool, { values, req });
    } catch (e) {
      if (!(e instanceof TaskError)) throw e;
      if (e.status === 403) await denied(req, 'trip.create');
      return res.status(e.status).send(await newPage(req, values, { error: e.message, fresh: e.fresh }));
    }
    res.redirect(`/trips/${id}`);
  });

  // ── 출장 하나 ─────────────────────────────────
  // failed 는 방금 하지 못한 일 { kind, costId, values, error }. 적던 것을 돌려준다.
  function page(req, { today, trip: t, costs, sum, events }, failed = null) {
    const year = today.slice(0, 4);
    const day = (d) => dayText(d, year);
    const mine = isTripOwner(req.user, t);
    const manages = canManageTripMoney(req.user);
    const isSettled = t.status === 'settled';
    const soFar = isSettled ? '' : ' <small>(지금까지)</small>';
    const may = (kind, cost = null) => canDo(kind, req.user, { trip: t, costs, cost, today });
    const back = (kind, costId = null) => (failed?.kind === kind && failed.costId === costId ? failed.values : null);
    const form = (path, inner) => `<form method="post" action="/trips/${t.id}/${path}">${csrfField(req)}<input type="hidden" name="rev" value="${t.rev}" autocomplete="off">${inner}</form>`;
    const reasonInput = (typed) => `<label>까닭 <small>(${REASON_MAX}자까지. 본인에게 보입니다)</small> <input name="reason" value="${esc(typed?.reason)}" maxlength="${REASON_MAX}" autocomplete="off" required></label>`;

    const decideForms = (c) => {
      if (!may('decide', c)) return '';
      const typed = back('decide', c.id);
      return `${c.decision === 'yes' ? '' : form(`costs/${c.id}/decide`, '<input type="hidden" name="decision" value="yes"><button>인정</button>')}
<details${typed?.decision === 'no' ? ' open' : ''}><summary>${c.decision === 'no' ? '까닭 다시 적기' : '인정 안 함'}</summary>${form(`costs/${c.id}/decide`, `<input type="hidden" name="decision" value="no">${reasonInput(typed)}<button class="danger">인정 안 함</button>`)}</details>`;
    };
    const row = (c) => `<tr data-cost="${c.id}" data-proof="${c.proof ? 1 : 0}" data-decision="${c.decision}"><td data-label="쓴 날">${day(c.spent_on)}</td>
<td data-label="무엇">${KINDS[c.kind]}${c.note ? `<br><span class="meta">${esc(c.note)}</span>` : ''}</td><td class="num" data-label="금액">${won(c.amount)}</td>
<td data-label="증빙">${c.proof ? '있음' : '<span class="tag amber">없음</span>'}</td>
<td class="reason" data-label="회사가 정한 것"><span class="${DECISION_TAG[c.decision]}">${DECISIONS[c.decision]}</span>${c.decision === 'wait' ? '' : ` <span class="meta">${person(c.decider_name, c.decider_title)}</span>`}${c.decision_reason ? `<br><span class="meta">까닭: ${esc(c.decision_reason)}</span>` : ''}</td>
<td data-label="셈">${c.decision === 'no' ? '뺌' : '넣음'}</td><td data-label="하는 일">${decideForms(c)}${may('remove', c) ? form(`costs/${c.id}/remove`, '<button>빼기</button>') : ''}</td></tr>`;

    // 쓴 돈 적기. 낼 수 있는 상태가 아니면 칸이 없다.
    const addForm = () => {
      const { first, last } = costDays(t, today);
      if (last < first) return `<p class="meta">쓴 돈은 가는 날 하루 앞(${day(first)})부터 적을 수 있습니다.</p>`;
      const v = back('costs') ?? {};
      const kinds = Object.entries(KINDS).map(([k, label]) => `<option value="${k}"${v.kind === k ? ' selected' : ''}>${label}</option>`).join('');
      return form('costs', `<label>쓴 날 <input type="date" name="spent_on" value="${esc(v.spent_on)}" min="${first}" max="${last}" required></label>
<label>무엇 <select name="kind" required><option value="">고르세요</option>${kinds}</select></label>
<label>금액 <small>(원)</small> <input type="number" name="amount" value="${esc(v.amount)}" min="1" max="${MONEY_MAX}" step="1" required></label>
<label>설명 <small>(${NOTE_MAX}자까지. 비워도 됩니다)</small> <input name="note" value="${esc(v.note)}" maxlength="${NOTE_MAX}" autocomplete="off"></label>
<label class="check"><input type="checkbox" name="proof" value="1"${v.proof === '1' ? ' checked' : ''}> 증빙이 있음</label>
<p class="meta">증빙이 없어도 적을 수 있습니다. 파일은 올리지 않습니다. 같은 것을 두 번 적지 않았는지 위의 줄을 봐 주세요.</p>
<button class="primary">쓴 돈 적기</button>`);
    };
    const advanceForm = () => {
      const v = back('advance') ?? { amount: t.advance_on ? t.advance : '', on: t.advance_on };
      return `<details class="card"${back('advance') ? ' open' : ''}><summary>미리 준 돈 ${t.advance_on ? '바로잡기' : '적기'}</summary>
${form('advance', `<label>미리 준 돈 <small>(원, 0~${MONEY_MAX.toLocaleString('ko-KR')})</small> <input type="number" name="amount" value="${esc(v.amount)}" min="0" max="${MONEY_MAX}" step="1" required></label>
<label>언제 줬나 <small>(오늘까지. 0원이면 저장하지 않습니다)</small> <input type="date" name="on" value="${esc(v.on)}" max="${today}"></label><button class="primary">적기</button>`)}
<p class="meta">한 번에 준 돈 하나만 다룹니다. 다시 적으면 바로잡은 것이 되고, 앞에 적은 금액은 이력에 남습니다.</p></details>`;
    };

    // 낼 수 있거나 확정할 수 있는 사람에게, 아직 안 되면 왜 안 되는지를 보인다
    const waitNote = (kind, title) => (ACTIONS[kind].can(req.user, t) ? `<p class="meta">${title}: ${esc(ACTIONS[kind].whyNot({ trip: t, costs, today }))}</p>` : '');
    const sendPart = t.status !== 'open' ? '' : may('send')
      ? `<section class="card">${form('send', '<button class="primary">다 적었다고 내기</button>')}<p class="meta">낸 다음에는 줄을 더하거나 뺄 수 없습니다. 쓴 돈이 없어도 낼 수 있습니다.</p></section>` : waitNote('send', '내기');
    const settlePart = t.status !== 'sent' ? '' : may('settle')
      ? `<section class="card">${form('settle', '<button class="primary">정산 확정</button>')}<p class="meta">확정한 뒤에는 아무것도 바꿀 수 없습니다.</p></section>` : waitNote('settle', '정산 확정');
    const backTyped = back('back');
    const backPart = may('back') ? `<details class="card"${backTyped ? ' open' : ''}><summary>더 적게 되돌리기</summary><p class="meta">본인이 다시 적을 수 있게 됩니다. 이미 정한 줄은 정한 대로 남습니다.</p>${form('back', `${reasonInput(backTyped)}<button>되돌리기</button>`)}</details>` : '';
    const ownNote = mine && manages && !isSettled ? '<p class="notice">내 출장입니다. 미리 준 돈을 적고, 줄을 정하고, 되돌리고, 확정하는 것은 다른 경영지원팀 사람이 합니다.</p>' : '';

    // 그사이에 상태가 바뀌어 칸이 없어졌으면 적던 것만이라도 돌려준다
    const failedCost = costs.find((c) => c.id === failed?.costId) ?? null;
    const hasForm = failed && (failed.costId === null || failedCost !== null) && may(failed.kind, failedCost);
    const lost = failed && !hasForm ? [failed.values.spent_on, KINDS[failed.values.kind], failed.values.amount, failed.values.note, failed.values.on, failed.values.reason].filter(Boolean).join(' · ') : '';
    const event = (e) => `<li data-event="${e.kind}"><b>${person(e.actor, e.actor_title)}</b> ${EVENTS[e.kind]} <span class="meta">${whenText(e.created_at, year)}</span>${e.note ? `<p class="meta">${e.kind === 'back' ? '까닭: ' : ''}${esc(e.note)}</p>` : ''}</li>`;

    return layout(req, {
      title: `${t.trip_no} 출장비`, active: 'trips',
      body: `<p class="what" data-way="${sum.way}" data-diff="${sum.diff}" data-held="${sum.held}">${sentence(t, sum)}</p>
<p class="meta"><a href="/trips${mine ? '' : '?box=all'}">출장비</a></p>
<h1>${esc(t.place)} <small>${t.trip_no}</small> ${statusTag(t)}</h1>
${errorLine(failed?.error)}
${lost ? `<div class="card"><p class="meta">저장되지 않은, 적던 것입니다.</p><p class="post-body">${esc(lost)}</p></div>` : ''}
${ownNote}
<section class="card"><dl class="fields"><dt>미리 받은 돈</dt><dd>${won(sum.advance)}${t.advance_on ? ` <span class="meta">${day(t.advance_on)}에 받음</span>` : ' <span class="meta">적은 것 없음</span>'}</dd>
<dt>쓴 돈${soFar}</dt><dd>${won(sum.spent)}</dd>
<dt>셈에 넣은 돈${soFar}</dt><dd>${won(sum.counted)}</dd>
<dt>차이${soFar}</dt><dd><b>${wayText(sum)}</b></dd></dl>
<p class="meta">차이는 미리 받은 돈에서 셈에 넣은 돈을 뺀 것입니다. 셈에 넣은 돈은 ‘인정 안 함’ 이 아닌 줄의 합입니다. ${isSettled ? '확정한 때의 숫자입니다.' : '아직 안 정한 줄은 증빙이 없어도 들어 있어서, 나중에 인정 안 함이 되면 차이가 달라집니다.'}</p></section>
<section class="card"><dl class="fields"><dt>간 사람</dt><dd>${person(t.owner_name, t.owner_title)}${leftTag(t.owner_left)}</dd><dt>무슨 일로</dt><dd>${esc(t.purpose)}</dd><dt>언제</dt><dd>${daysText(t, year)}</dd>
${isSettled ? `<dt>정산 확정</dt><dd>${person(t.settler_name, t.settler_title)} · ${whenText(t.settled_at, year)}</dd>` : ''}</dl></section>
<h2>쓴 돈</h2>
${costs.length ? `<table class="cards"><thead><tr><th>쓴 날</th><th>무엇</th><th>금액</th><th>증빙</th><th>회사가 정한 것</th><th>셈</th><th>하는 일</th></tr></thead><tbody>
${costs.map(row).join('\n')}
</tbody></table>` : '<div class="card"><p class="meta">적은 줄이 없습니다.</p></div>'}
<p class="meta">증빙이 없다고 저절로 ‘인정 안 함’ 이 되지 않습니다. 줄마다 경영지원팀이 정합니다.</p>
${may('costs') ? `<section class="card"><h2>쓴 돈 적기</h2>${addForm()}</section>` : ''}
${may('advance') ? advanceForm() : ''}
${sendPart}${settlePart}${backPart}
<p class="notice">${isSettled ? '확정한 뒤에 틀린 것을 찾으면 앱 밖에서 바로잡아야 합니다. ' : ''}${OUTSIDE}</p>
<h2>이력</h2>
<ul class="card own logs">${events.map(event).join('\n')}</ul>
<p class="meta">${SCOPE} ${READERS}</p>`,
    });
  }

  r.get('/trips/:id', async (req, res) => {
    const { found, hidden } = await loadTrip(pool, req.user, req.params.id);
    if (found) return res.send(page(req, found));
    if (hidden) await denied(req, 'trip.event', req.params.id, { kind: 'open' });
    notFound(req, res);
  });

  for (const [kind, { ofCost, event }] of Object.entries(ACTIONS)) {
    r.post(ofCost ? `/trips/:id/costs/:costId/${kind}` : `/trips/:id/${kind}`, async (req, res) => {
      const { id, costId = null } = req.params;
      const values = pick(req.body, ['rev', 'amount', 'on', 'spent_on', 'kind', 'note', 'proof', 'decision', 'reason']);
      try {
        await changeTrip(pool, { id, kind, costId, values, req });
      } catch (e) {
        if (!(e instanceof TaskError)) throw e;
        if (e.hidden || e.status === 403) await denied(req, 'trip.event', id, { kind: event });
        const { found } = e.status === 404 ? { found: null } : await loadTrip(pool, req.user, id);
        if (!found) return notFound(req, res);
        return res.status(e.status).send(page(req, found, { kind, costId: costId && String(Number(costId)), values, error: e.message }));
      }
      res.redirect(`/trips/${Number(id)}`);
    });
  }

  return r;
}
