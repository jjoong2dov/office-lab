// 유료 프로그램의 자리 화면 (89편): 목록, 넣기, 프로그램 하나, 내 자리.
// 왜 다시 볼 자리인지와 세는 것은 services.js 가, 누가 볼 수 있는지는 policy.js 가 정한다. 여기서는 그것을 그리기만 한다.
// 기록: 바꾼 일은 services.js 가 남긴다. 거부된 저장(403, 볼 수 없는 것의 404)은 여기서 denied 로 남긴다. 화면을 연 것은 남기지 않는다.
import crypto from 'node:crypto';
import express from 'express';
import { requireLogin } from '../auth.js';
import { record } from '../audit.js';
import { isKey } from '../orders.js';
import { canManageServices } from '../policy.js';
import {
  ACTIONS, IDLE_DAYS, KEEP_DAYS, NAME_MAX, PRICE_MAX, REASON_MAX, SEATS_MAX,
  answerSeat, changeService, createService, daysSince, listMySeats, listServices, loadService, ownerChoices, won,
} from '../services.js';
import { TaskError } from '../tasks.js';
import { layout, esc, csrfField, notFound } from '../views.js';
import { whenText } from './parcels.js';
import { dayText, leftTag } from './tasks.js';

const pick = (from, names) => Object.fromEntries(names.map((k) => [k, typeof from?.[k] === 'string' ? from[k] : '']));
const FIELDS = ['name', 'seats', 'seat_price', 'owner_id', 'changeable_on'];
const errorLine = (text) => (text ? `<p class="error" role="alert">${esc(text)}</p>` : '');
const person = (name, title) => `${esc(name)} ${esc(title)}`;
const options = (people, chosen, label) => people.map((p) => `<option value="${p.id}"${String(p.id) === String(chosen) ? ' selected' : ''}>${label(p)}</option>`).join('');
const ownerLabel = (p) => person(p.display_name, p.title);

const SCOPE = '<b>원화이고, 달마다 내고, 자리마다 값이 같은 것만</b> 다룹니다. 한 해 치를 한 번에 내는 것이나 묶음 요금은 다루지 않습니다. 비밀번호나 결제 카드는 적지 마세요.';
const OUTSIDE = '<b>여기에 거뒀다고 적어도 그 프로그램의 계정이 막히거나 내는 돈이 줄지 않습니다.</b> 그 프로그램에서 사람이 먼저 하고, 한 다음에 여기에 적습니다.';
const HEARSAY = '마지막으로 쓴 날은 본인이 답한 것입니다. 앱은 실제로 썼는지 모릅니다.';

const WHY = { left: '퇴사한 사람', idle: '오래 안 씀', empty: '빈자리' };
const WHY_NOTE = {
  left: '자리를 가진 사람이 퇴사했습니다.', idle: `본인이 답한 마지막으로 쓴 날(받은 뒤로 안 썼으면 받은 날)부터 ${IDLE_DAYS}일을 넘었습니다.`,
  empty: '아무에게도 주지 않았습니다. 일부러 남겨 둔 것일 수 있습니다.',
};
const EVENTS = {
  create: '프로그램을 넣었습니다', edit: '고쳤습니다', assign: '자리를 주었습니다', release: '자리를 거뒀다고 적었습니다',
  ask: '마지막으로 쓴 날을 물어봤습니다', answer: '답했습니다', keep: '그대로 두기로 했습니다',
};
const ownerTag = (v) => (v.owner_left ? ' <span class="tag red">맡은 사람 퇴사</span>' : v.owner_gone ? ' <span class="tag amber">경영지원팀 아님</span>' : '');
const ownerText = (v) => `${person(v.owner_name, v.owner_title)}${ownerTag(v)}`;
const changeableText = (v, today) => (v.changeable_on === null ? '<span class="meta">적은 것 없음</span>'
  : `${dayText(v.changeable_on, today.slice(0, 4))}${v.changeable_on < today ? ' <span class="tag amber">지난 날</span>' : ''}`);

export function serviceRoutes(pool) {
  const r = express.Router();
  r.use(['/services', '/my-seats'], requireLogin, (req, res, next) => { res.set('Cache-Control', 'private, no-store'); next(); });

  const forbidden = (req, res) => res.status(403).send(layout(req, {
    title: '할 수 없습니다', active: 'services', body: '<div class="empty"><h1>할 수 없습니다</h1><p>유료 프로그램은 경영지원팀만 봅니다.</p><p><a href="/my-seats">내 자리</a></p></div>',
  }));

  // ── 목록 ───────────────────────────────────
  r.get('/services', async (req, res) => {
    if (!canManageServices(req.user)) return forbidden(req, res);
    const { today, services } = await listServices(pool);
    const row = (v) => `<tr data-service="${v.id}" data-seats="${v.seats}" data-given="${v.given}" data-review="${v.review}"><td data-label="프로그램"><a href="/services/${v.id}">${esc(v.name)}</a></td>
<td class="num" data-label="산 자리">${v.seats}</td><td class="num" data-label="준 자리">${v.given}</td><td class="num" data-label="다시 볼 자리"><b>${v.review}</b></td>
<td class="num" data-label="다시 볼 자리의 한 달 값">${won(v.cost)}</td><td class="num" data-label="아직 답 없음">${v.unanswered}</td>
<td data-label="맡은 사람">${ownerText(v)}</td><td data-label="줄일 수 있는 날">${changeableText(v, today)}</td></tr>`;
    res.send(layout(req, {
      title: '유료 프로그램', active: 'services',
      body: `<div class="bar"><h1>유료 프로그램</h1><a class="btn" href="/services/new">프로그램 넣기</a></div>
<p class="notice">${SCOPE}</p>
${services.length ? `<table class="cards"><thead><tr><th>프로그램</th><th>산 자리</th><th>준 자리</th><th>다시 볼 자리</th><th>다시 볼 자리의 한 달 값</th><th>아직 답 없음</th><th>맡은 사람</th><th>줄일 수 있는 날</th></tr></thead><tbody>
${services.map(row).join('\n')}
</tbody></table>` : '<div class="card"><p class="meta">넣은 프로그램이 없습니다.</p></div>'}
<p class="meta">다시 볼 자리는 퇴사한 사람의 자리, 본인이 답한 마지막으로 쓴 날부터 ${IDLE_DAYS}일을 넘은 자리, 빈자리입니다. 답이 없는 것은 안 쓴다는 뜻이 아니라서 따로 셉니다.</p>
<p class="meta">${OUTSIDE}</p>`,
    }));
  });

  // ── 넣기 ───────────────────────────────────
  // 넣기와 고치기가 같이 쓰는 칸
  const inputs = (v, owners) => `<label>산 자리 수 <small>(1~${SEATS_MAX})</small> <input type="number" name="seats" value="${esc(v.seats)}" min="1" max="${SEATS_MAX}" step="1" required></label>
<label>한 자리의 한 달 값 <small>(원, 0~${PRICE_MAX.toLocaleString('ko-KR')})</small> <input type="number" name="seat_price" value="${esc(v.seat_price)}" min="0" max="${PRICE_MAX}" step="1" required></label>
<label>맡은 사람 <small>(경영지원팀. 누구에게 물을지 알려 줍니다)</small> <select name="owner_id" required><option value="">고르세요</option>${options(owners, v.owner_id, ownerLabel)}</select></label>
<label>자리를 줄일 수 있는 날 <small>(모르면 비웁니다)</small> <input type="date" name="changeable_on" value="${esc(v.changeable_on)}"></label>`;

  async function newPage(req, values, { error = '', fresh = false } = {}) {
    const key = !fresh && isKey(values.submit_key) ? values.submit_key : crypto.randomUUID();
    return layout(req, {
      title: '프로그램 넣기', active: 'services',
      body: `<p class="meta"><a href="/services">유료 프로그램</a></p><h1>프로그램 넣기</h1>
<p class="notice">${SCOPE}</p>
${errorLine(error)}
<form class="card" method="post" action="/services">${csrfField(req)}<input type="hidden" name="submit_key" value="${key}" autocomplete="off">
<label>이름 <small>(${NAME_MAX}자까지. 넣은 뒤에는 고칠 수 없습니다)</small> <input name="name" value="${esc(values.name)}" maxlength="${NAME_MAX}" autocomplete="off" required></label>
${inputs(values, await ownerChoices(pool))}
<button class="primary">넣기</button></form>`,
    });
  }

  // /services/:id 보다 먼저 와야 new 를 번호로 읽지 않는다
  r.get('/services/new', async (req, res) => {
    if (!canManageServices(req.user)) return forbidden(req, res);
    res.send(await newPage(req, pick({}, [...FIELDS, 'submit_key'])));
  });

  r.post('/services', async (req, res) => {
    const values = pick(req.body, [...FIELDS, 'submit_key']);
    let id;
    try {
      id = await createService(pool, { values, req });
    } catch (e) {
      if (!(e instanceof TaskError)) throw e;
      if (e.status === 403 || !canManageServices(req.user)) {   // 쓰기 화면에는 경영지원팀 사람의 목록이 있어 다시 그리지 않는다
        await record(pool, req, { action: 'service.create', resourceType: 'service', result: 'denied' });
        return forbidden(req, res);
      }
      return res.status(e.status).send(await newPage(req, values, { error: e.message, fresh: e.fresh }));
    }
    res.redirect(`/services/${id}`);
  });

  // ── 프로그램 하나 ───────────────────────────────
  // failed 는 방금 하지 못한 일 { kind, seatId, values, error }. 적던 것을 돌려준다.
  async function page(req, { today, service: v, seats, events, people }, failed = null) {
    const year = today.slice(0, 4);
    const day = (d) => dayText(d, year);
    const back = (kind, seatId = null) => (failed?.kind === kind && failed.seatId === seatId ? failed.values : null);
    const form = (path, inner) => `<form method="post" action="/services/${v.id}/${path}">${csrfField(req)}<input type="hidden" name="rev" value="${v.rev}" autocomplete="off">${inner}</form>`;
    const owners = await ownerChoices(pool);
    // 지금 맡은 사람이 퇴사했거나 부서를 옮겼어도 그대로 둔 채 다른 칸을 고칠 수 있다
    if (!owners.some((p) => p.id === v.owner_id)) owners.unshift({ id: v.owner_id, display_name: v.owner_name, title: `${v.owner_title} (지금 맡은 사람, ${v.owner_left ? '퇴사' : '경영지원팀 아님'})` });

    const used = (s) => {
      if (!s.answered) return '<span class="tag gray">아직 답 없음</span>';
      const what = s.never_used ? `받은 뒤로 안 씀 <span class="meta">(${daysSince(s.assigned_on, today)}일 전에 받음)</span>`
        : `${day(s.last_used_on)}에 씀 <span class="meta">(${daysSince(s.last_used_on, today)}일 전)</span>`;
      return `${what}<br><span class="meta">${whenText(s.answered_at, year)}에 답함${s.asked ? ' · 다시 물어본 뒤로는 답 없음' : ''}</span>`;
    };
    const keepForm = (s) => {
      const typed = back('keep', s.id);
      return `<details${typed ? ' open' : ''}><summary>그대로 둠</summary>${form(`seats/${s.id}/keep`, `<label>까닭 <small>(${REASON_MAX}자까지)</small> <input name="reason" value="${esc(typed?.reason)}" maxlength="${REASON_MAX}" autocomplete="off" required></label><button>${KEEP_DAYS}일 동안 그대로 둠</button>`)}</details>`;
    };
    const releaseForm = (s) => `<details><summary>거두기</summary>${form(`seats/${s.id}/release`, '<p class="meta">그 프로그램에서 계정을 먼저 정리한 다음에 누릅니다. 여기서는 거뒀다고 적기만 합니다. 되돌릴 수 없고, 다시 주면 새 자리입니다.</p><button class="danger">거뒀다고 적기</button>')}</details>`;
    const seatRow = (s) => `<tr data-seat="${s.id}" data-why="${s.why ?? ''}" data-kept="${s.kept ? 1 : 0}" data-answered="${s.answered ? 1 : 0}"><td data-label="가진 사람">${person(s.display_name, s.title)}${leftTag(s.has_left)}<br><span class="meta">${esc(s.department_name)}${s.has_left && s.left_on ? ` · ${day(s.left_on)}부터 직원이 아님` : ''}</span></td>
<td data-label="왜 다시 보나">${s.why === null ? '<span class="meta">-</span>' : `<span class="tag ${s.kept ? 'gray' : 'red'}">${WHY[s.why]}</span>`}${s.kept ? `<br><span class="meta">그대로 둠(${day(s.kept_until)}까지): ${esc(s.kept_reason)}</span>` : ''}</td>
<td data-label="마지막으로 쓴 날">${used(s)}</td><td data-label="받은 날">${day(s.assigned_on)}</td><td data-label="하는 일">${s.why === null ? '' : keepForm(s)}${releaseForm(s)}</td></tr>`;
    const reason = (why) => `<li data-reason="${why}" data-count="${v[why]}"><b>${WHY[why]} ${v[why]}자리</b> <span class="meta">${WHY_NOTE[why]}</span></li>`;

    const assignBack = back('assign');
    const editBack = back('edit');
    const canAssign = ACTIONS.assign.whyNot({ service: v, seats }) === '';
    const canAsk = ACTIONS.ask.whyNot({ seats }) === '';
    // 그 사이에 '그대로 둠' 을 적을 수 없게 됐으면 적던 글만이라도 돌려준다
    const lost = failed?.kind === 'keep' && !seats.some((s) => s.id === failed.seatId && s.why !== null) ? failed.values.reason.trim() : '';
    const event = (e) => {
      const whose = e.holder && e.kind !== 'answer' ? ` · ${person(e.holder, e.holder_title)}의 자리` : '';
      return `<li data-event="${e.kind}"><b>${person(e.actor, e.actor_title)}</b> ${EVENTS[e.kind]}${whose} <span class="meta">${whenText(e.created_at, year)}</span>${e.note ? `<p class="meta">${e.kind === 'keep' ? '까닭: ' : ''}${esc(e.note)}</p>` : ''}</li>`;
    };

    return layout(req, {
      title: v.name, active: 'services',
      body: `<p class="what" data-review="${v.review}" data-cost="${v.cost}">다시 볼 자리 ${v.review}개 · 다시 볼 자리의 한 달 값 ${won(v.cost)}${v.changeable_on === null ? '' : ` · 자리를 줄일 수 있는 날 ${changeableText(v, today)}`}</p>
<p class="meta"><a href="/services">유료 프로그램</a></p>
<h1>${esc(v.name)}</h1>
${errorLine(failed?.error)}
${lost ? `<div class="card"><p class="meta">저장되지 않은, 적던 것입니다.</p><p class="post-body">${esc(lost)}</p></div>` : ''}
<section class="card"><h2>왜 다시 볼 자리인가</h2><ul>
${['left', 'idle', 'empty'].map(reason).join('\n')}
</ul><p class="meta">아직 답 없음 ${v.unanswered}명. 안 쓴다는 뜻이 아니라서 다시 볼 자리에 넣지 않았습니다. ‘그대로 둠’ 으로 적은 자리도 수와 값에 들어 있습니다.</p></section>
<section class="card"><dl class="fields"><dt>산 자리</dt><dd>${v.seats}개 (준 자리 ${v.given}개)</dd><dt>한 자리의 한 달 값</dt><dd>${won(v.seat_price)}</dd><dt>맡은 사람</dt><dd>${ownerText(v)}</dd>
<dt>마지막으로 물어본 때</dt><dd>${v.asked_at === null ? '<span class="meta">물어본 적 없음</span>' : whenText(v.asked_at, year)}</dd></dl></section>
<p class="notice">${OUTSIDE}</p>
<h2>준 자리</h2>
${seats.length ? `<table class="cards"><thead><tr><th>가진 사람</th><th>왜 다시 보나</th><th>마지막으로 쓴 날</th><th>받은 날</th><th>하는 일</th></tr></thead><tbody>
${seats.map(seatRow).join('\n')}
</tbody></table>` : '<div class="card"><p class="meta">준 자리가 없습니다.</p></div>'}
<p class="meta">${HEARSAY} ‘그대로 둠’ 은 적은 날을 넣어 ${KEEP_DAYS}일 동안 아래에 있다가 다시 위로 올라갑니다. 저절로 거두지 않습니다.</p>
<section class="card"><h2>물어보기</h2><p>자리를 가진 재직자의 홈에 ‘마지막으로 쓴 날 답하기’ 가 나옵니다. 왜 안 쓰는지는 묻지 않습니다. 새로 답할 때까지는 앞의 답을 씁니다.</p>
${canAsk ? form('ask', '<button class="primary">물어보기</button>') : '<p class="meta">물어볼 사람이 없습니다.</p>'}</section>
<details class="card"${assignBack ? ' open' : ''}><summary>자리 주기</summary>
${canAssign ? form('assign', `<label>누구에게 <select name="user_id" required><option value="">고르세요</option>${options(people, assignBack?.user_id, (p) => `${ownerLabel(p)} (${esc(p.department_name)})`)}</select></label>
<label>받은 날 <small>(오늘까지. 전에 준 것을 옮겨 적을 때는 그날)</small> <input type="date" name="assigned_on" value="${esc(assignBack?.assigned_on ?? today)}" max="${today}" required></label><button class="primary">주었다고 적기</button>`) : '<p class="meta">빈자리가 없습니다.</p>'}</details>
<details class="card"${editBack ? ' open' : ''}><summary>고치기</summary><p class="meta">산 자리 수는 계약을 바꾼 다음에 적습니다. 지금 준 자리(${v.given}개)보다 적게는 고칠 수 없습니다.</p>
${form('edit', `${inputs(editBack ?? v, owners)}<button class="primary">고치기</button>`)}</details>
<h2>이력</h2>
<ul class="card own logs">${events.map(event).join('\n')}</ul>
<p class="meta">${SCOPE}</p>`,
    });
  }

  r.get('/services/:id', async (req, res) => {
    const found = await loadService(pool, req.user, req.params.id);
    if (!found) return notFound(req, res);
    res.send(await page(req, found));
  });

  for (const [kind, { ofSeat }] of Object.entries(ACTIONS)) {
    r.post(ofSeat ? `/services/:id/seats/:seatId/${kind}` : `/services/:id/${kind}`, async (req, res) => {
      const { id, seatId = null } = req.params;
      const values = pick(req.body, ['rev', 'seats', 'seat_price', 'owner_id', 'changeable_on', 'user_id', 'assigned_on', 'reason']);
      try {
        await changeService(pool, { id, kind, seatId, values, req });
      } catch (e) {
        if (!(e instanceof TaskError)) throw e;
        if (e.hidden) await record(pool, req, { action: 'service.event', resourceType: 'service', resourceId: id, result: 'denied', detail: { kind } });
        const found = e.status === 404 ? null : await loadService(pool, req.user, id);
        if (!found) return notFound(req, res);
        return res.status(e.status).send(await page(req, found, { kind, seatId: seatId && String(Number(seatId)), values, error: e.message }));
      }
      res.redirect(`/services/${Number(id)}`);
    });
  }

  // ── 내 자리 ──────────────────────────────────
  // 값과 다른 사람이 가진 자리는 나오지 않는다. failed 는 방금 하지 못한 답 { seatId, values, error }.
  async function mine(req, failed = null) {
    const { today, seats } = await listMySeats(pool, req.user);
    const year = today.slice(0, 4);
    const form = (s, inner) => `<form method="post" action="/my-seats/${s.id}">${csrfField(req)}${inner}</form>`;
    const row = (s) => {
      const answer = s.answered ? `${s.never_used ? '받은 뒤로 안 씀' : `${dayText(s.last_used_on, year)}에 씀`}<br><span class="meta">${whenText(s.answered_at, year)}에 답함</span>` : '<span class="meta">아직 답 안 함</span>';
      const typed = failed?.seatId === s.id ? failed.values.last_used_on : '';
      return `<tr data-seat="${s.id}"><td data-label="프로그램">${esc(s.service_name)}${s.asked ? '<br><span class="tag amber">답해 주세요</span>' : ''}</td><td data-label="받은 날">${dayText(s.assigned_on, year)}</td><td data-label="내가 답한 것">${answer}</td>
<td data-label="답하기">${form(s, `<label>마지막으로 쓴 날 <input type="date" name="last_used_on" value="${esc(typed)}" min="${s.assigned_on}" max="${today}" required></label><button class="primary">이날 썼음</button>`)}
${form(s, '<input type="hidden" name="never" value="1"><button>받은 뒤로 안 씀</button>')}</td></tr>`;
    };
    return layout(req, {
      title: '내 자리', active: 'my-seats',
      body: `<h1>내 자리</h1>
<p class="lead">회사가 자리마다 값을 내는 프로그램 가운데 내가 자리를 가진 것입니다.</p>
${errorLine(failed?.error)}
${seats.length ? `<table class="cards"><thead><tr><th>프로그램</th><th>받은 날</th><th>내가 답한 것</th><th>답하기</th></tr></thead><tbody>
${seats.map(row).join('\n')}
</tbody></table>` : '<div class="card"><p class="meta">가진 자리가 없습니다.</p></div>'}
<p class="meta">왜 안 쓰는지는 묻지 않습니다. 답한 것은 경영지원팀이 봅니다. 답했다고 자리를 저절로 거두지 않고, 다시 답하면 나중 것이 남습니다.</p>`,
    });
  }

  r.get('/my-seats', async (req, res) => res.send(await mine(req)));

  r.post('/my-seats/:id', async (req, res) => {
    const { id } = req.params;
    const values = pick(req.body, ['last_used_on', 'never']);
    try {
      await answerSeat(pool, { seatId: id, values, req });
    } catch (e) {
      if (!(e instanceof TaskError)) throw e;
      if (e.hidden) await record(pool, req, { action: 'service.event', resourceType: 'service', result: 'denied', detail: { kind: 'answer' } });
      if (e.status === 404) return notFound(req, res);
      return res.status(e.status).send(await mine(req, { seatId: String(Number(id)), values, error: e.message }));
    }
    res.redirect('/my-seats');
  });

  return r;
}
