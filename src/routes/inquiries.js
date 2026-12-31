// 고객 문의 화면 (70편). 영업팀이 아니면 모두 없는 주소와 같은 404 다.
// 무엇을 할 수 있는지는 policy.js 와 inquiries.js 의 ACTIONS 가 정한다. 여기서는 그것을 그리기만 한다.
// 고객에게 읽어 줄 내용(/plain)은 loadPlain 이 준 것만 그린다. 메모, 까닭, 끝낸 한 줄은 거기까지 오지도 않는다.
// 기록: 바꾼 일은 inquiries.js 가 남긴다. 거부된 저장(404, 403)은 여기서 denied 로 남긴다. 없는 번호와 화면을 연 것은 남기지 않는다.
import crypto from 'node:crypto';
import express from 'express';
import { requireLogin } from '../auth.js';
import { record } from '../audit.js';
import {
  ACTIONS, CLOSED_SHOWN, SHORT_MAX, TEXT_MAX, TITLE_MAX, TURNS,
  createInquiry, customerChoices, daysOver, isOver, listInquiries, loadInquiry, loadPlain, ownerChoices, writeEvent,
} from '../inquiries.js';
import { isKey } from '../orders.js';
import { canUseInquiries } from '../policy.js';
import { todayInSeoul } from '../stock.js';
import { TaskError } from '../tasks.js';
import { layout, esc, fmtDate, csrfField, notFound } from '../views.js';
import { dayText } from './tasks.js';

const NEW_FIELDS = ['partner', 'title', 'said', 'received_on', 'answer_by', 'owner_id', 'submit_key'];
const EVENT_FIELDS = ['body', 'rev', 'answered_on', 'answer_by', 'owner_id'];
const pick = (from, names) => Object.fromEntries(names.map((k) => [k, typeof from?.[k] === 'string' ? from[k] : '']));

const PRIVATE_NOTE = '전화번호나 주민등록번호는 적지 마세요. 적은 것은 고치거나 지울 수 없습니다. 잘못 적었으면 새로 적습니다.';
const APP_NOTE = '이 앱은 고객에게 아무것도 보내지 않고, 답할 날이 지나도 알려 주지 않습니다. 앱을 열어야 보입니다.';
const TOLD_NOTE = '바뀐 날을 고객에게도 말했는지 확인하세요. 앱은 고객에게 알리지 않습니다.';

const TURN_COLOR = { ours: ' amber', theirs: '', closed: ' gray' };
const turnTag = (turn) => `<span class="tag${TURN_COLOR[turn]}">${TURNS[turn]}</span>`;
const overTag = (i, today) => (isOver(i, today) ? ` <span class="tag red">${daysOver(i, today)}일 넘김</span>`
  : i.turn === 'ours' && i.answer_by === today ? ' <span class="tag amber">오늘까지</span>' : '');
const ownerText = (i) => `${esc(i.owner_name)}${i.owner_ok ? '' : ' <span class="tag red">맡은 사람을 정해 주세요</span>'}`;
const options = (pairs, chosen) => pairs.map(([k, label]) => `<option value="${esc(k)}"${String(k) === String(chosen) ? ' selected' : ''}>${esc(label)}</option>`).join('');
const choose = '<option value="">골라 주세요</option>';
// textarea 는 첫 줄바꿈 하나를 버리므로 늘 하나를 먼저 넣는다.
const textarea = (name, value, max) => `<textarea class="short" name="${name}" maxlength="${max}" required>
${esc(value)}</textarea>`;

// 이력의 이름표. inside 는 우리끼리 보는 것이라는 뜻이고, 고객이 한 말과 답한 기록이 아니면 모두 그렇다.
const EVENTS = {
  said: { label: '고객이 한 말' }, answer: { label: '우리가 답한 기록' },
  note: { label: '우리끼리 메모', inside: true }, promise: { label: '답할 날을 바꿈', inside: true },
  owner: { label: '맡은 사람을 바꿈', inside: true }, close: { label: '끝냄', inside: true },
};

export function inquiryRoutes(pool) {
  const r = express.Router();
  // 고객이 한 말과 내부 메모가 들어 있다. 로그아웃한 뒤 브라우저나 중간 서버에 남지 않게 한다.
  r.use('/inquiries', requireLogin, (req, res, next) => { res.set('Cache-Control', 'private, no-store'); next(); });

  const denied = (req, action, id = null, detail = {}) => record(pool, req, { action, resourceType: 'inquiry', resourceId: id, result: 'denied', detail });

  // ── 목록 ───────────────────────────────────
  const BOXES = { over: '넘긴 것', ours: '우리 차례', theirs: '고객을 기다림', closed: '끝난 것' };
  const EMPTY = { ours: '우리가 답할 차례인 문의가 없습니다', theirs: '고객을 기다리는 문의가 없습니다', closed: '끝난 문의가 없습니다' };

  r.get('/inquiries', async (req, res) => {
    if (!canUseInquiries(req.user)) return notFound(req, res);
    const box = typeof req.query.box === 'string' && Object.hasOwn(BOXES, req.query.box) ? req.query.box : 'over';
    const { today, inquiries, counts } = await listInquiries(pool, box);
    const year = today.slice(0, 4);
    const row = (i) => `<tr data-inquiry="${i.id}" data-turn="${i.turn}" data-over="${isOver(i, today) ? 1 : 0}"><td class="doc-no" data-label="번호"><a href="/inquiries/${i.id}">${esc(i.inquiry_no)}</a></td>
<td data-label="문의"><a href="/inquiries/${i.id}">${esc(i.title)}</a><div class="meta">${esc(i.partner)}</div></td>
<td class="day" data-label="답하기로 한 날"><b>${dayText(i.answer_by, year)}</b>${overTag(i, today)}</td>
<td data-label="지금">${turnTag(i.turn)}${i.turn === 'theirs' ? `<div class="meta">${dayText(i.answered_on, year)}에 답함</div>` : ''}</td><td data-label="맡은 사람">${ownerText(i)}</td></tr>`;
    const tab = ([key, label]) => `<a class="btn${key === box ? '' : ' ghost'}" href="/inquiries?box=${key}"${key === box ? ' aria-current="page"' : ''}>${label} ${counts[key]}</a>`;
    const empty = box === 'over'
      ? `<p><b>넘긴 문의가 없습니다</b></p><p class="meta">우리가 답할 차례인 문의는 <a href="/inquiries?box=ours">${counts.ours}건</a>입니다.</p>` : `<p class="meta">${EMPTY[box]}</p>`;
    res.send(layout(req, {
      title: '고객 문의', active: 'inquiries',
      body: `<div class="bar"><h1>고객 문의</h1><a class="btn" href="/inquiries/new">문의 적기</a></div>
<p class="lead">‘넘긴 것’ 은 우리가 답할 차례인데 답하기로 한 날이 지난 문의입니다. 오늘까지인 것은 ‘우리 차례’ 에 있습니다. 영업팀 모두의 것을 함께 봅니다.</p>
<div class="row tabs">${Object.entries(BOXES).map(tab).join('')}</div>
${inquiries.length ? `<table class="cards"><thead><tr><th>번호</th><th>문의</th><th>답하기로 한 날</th><th>지금</th><th>맡은 사람</th></tr></thead><tbody>
${inquiries.map(row).join('\n')}
</tbody></table>` : `<div class="card">${empty}</div>`}
${box === 'closed' && counts.closed > CLOSED_SHOWN ? `<p class="meta">나중에 끝낸 ${CLOSED_SHOWN}건만 보입니다.</p>` : ''}
<p class="meta">${APP_NOTE}</p>`,
    }));
  });

  // ── 접수 ───────────────────────────────────
  async function newPage(req, values, { error = '', fresh = false } = {}) {
    const [partners, owners, today] = await Promise.all([customerChoices(pool), ownerChoices(pool), todayInSeoul(pool)]);
    const key = !fresh && isKey(values.submit_key) ? values.submit_key : crypto.randomUUID();
    return layout(req, {
      title: '문의 적기', active: 'inquiries',
      body: `<p class="meta"><a href="/inquiries">고객 문의</a></p><h1>문의 적기</h1>
${error ? `<p class="error" role="alert">${esc(error)}</p>` : ''}
<form class="card" method="post" action="/inquiries">${csrfField(req)}<input type="hidden" name="submit_key" value="${key}" autocomplete="off">
<label>거래처 <small>(고객인 곳)</small> <select name="partner" required>${choose}${options(partners.map((p) => [p.id, p.name]), values.partner)}</select></label>
<label>제목 <input name="title" value="${esc(values.title)}" maxlength="${TITLE_MAX}" required></label>
<label>고객이 한 말 ${textarea('said', values.said, TEXT_MAX)}</label>
<p class="notice">${PRIVATE_NOTE}</p>
<label>받은 날 <input type="date" name="received_on" value="${esc(values.received_on || (error ? '' : today))}" max="${today}" required></label>
<label>답하기로 한 날 <small>(고객에게 말한 날. 저절로 늘지 않습니다)</small> <input type="date" name="answer_by" value="${esc(values.answer_by)}" required></label>
<label>맡은 사람 <select name="owner_id" required>${choose}${options(owners.map((u) => [u.id, `${u.display_name} ${u.title}`]), values.owner_id)}</select></label>
<button class="primary">적기</button></form>`,
    });
  }

  // /inquiries/:id 보다 먼저 와야 new 를 번호로 읽지 않는다
  r.get('/inquiries/new', async (req, res) => {
    if (!canUseInquiries(req.user)) return notFound(req, res);
    res.send(await newPage(req, { ...pick({}, NEW_FIELDS), owner_id: String(req.user.id) }));
  });

  r.post('/inquiries', async (req, res) => {
    if (!canUseInquiries(req.user)) {
      await denied(req, 'inquiry.create');
      return notFound(req, res);
    }
    const values = pick(req.body, NEW_FIELDS);
    let id;
    try {
      id = await createInquiry(pool, { values, req });
    } catch (e) {
      if (!(e instanceof TaskError)) throw e;
      return res.status(e.status).send(await newPage(req, values, { error: e.message, fresh: e.fresh }));
    }
    res.redirect(`/inquiries/${id}`);
  });

  // ── 한 건 ──────────────────────────────────
  // failed 는 방금 하지 못한 일 { kind, values, error }. 적던 글을 그 칸에 돌려준다.
  async function page(req, { inquiry: i, events, today }, failed = null) {
    const year = today.slice(0, 4);
    const day = (d) => dayText(d, year);
    const can = (kind) => ACTIONS[kind].can(req.user, i) && ACTIONS[kind].possible(i);
    const valueOf = (kind, name, first = '') => (failed?.kind === kind ? failed.values[name] : first);
    // 펼쳐 둘 칸: 방금 하지 못한 것, 없으면 지금 차례에 맞는 하나
    const first = failed && can(failed.kind) ? failed.kind : i.turn === 'ours' && can('answer') ? 'answer' : 'said';
    const form = (kind, title, inside, button, style = 'primary') => (!can(kind) ? '' : `<details class="card" data-form="${kind}"${kind === first ? ' open' : ''}><summary>${title}</summary>
<form method="post" action="/inquiries/${i.id}/${kind}">${csrfField(req)}<input type="hidden" name="rev" value="${i.rev}" autocomplete="off">
${inside()}
<button class="${style}">${button}</button></form></details>`);
    const body = (kind, label) => `<label>${label} ${textarea('body', valueOf(kind, 'body'), TEXT_MAX)}</label>`;
    const line = (kind, label, required = true) => `<label>${label} <input name="body" value="${esc(valueOf(kind, 'body'))}" maxlength="${SHORT_MAX}"${required ? ' required' : ''}></label>`;

    // 새로 답할 날. 이미 우리 차례면 약속한 날이 살아 있으므로 칸이 없다.
    const saidBy = () => {
      if (i.turn === 'ours') return `<p class="meta">답하기로 한 날(${day(i.answer_by)})은 그대로입니다.</p>`;
      const must = i.turn === 'closed';
      const keep = must ? '끝난 문의를 다시 여는 것이라 꼭 적습니다' : `비우면 앞의 날 ${day(i.answer_by)} 그대로입니다${i.answer_by < today ? '. 이미 지나서 바로 넘긴 것이 됩니다' : ''}`;
      return `<label>새로 답할 날 <small>(${keep})</small> <input type="date" name="answer_by" value="${esc(valueOf('said', 'answer_by'))}" min="${today}"${must ? ' required' : ''}></label><p class="meta">${TOLD_NOTE}</p>`;
    };
    const owners = can('owner') ? (await ownerChoices(pool)).filter((u) => u.id !== i.owner_id) : [];
    const forms = [
      form('answer', '우리가 답한 것 적기', () => `<p class="notice">앱이 보내는 것이 아닙니다. 전화나 메일로 직접 답한 다음에 적습니다.</p>
${body('answer', '고객에게 답한 내용 <small>(‘고객에게 읽어 줄 내용’ 에 그대로 나옵니다)</small>')}
<label>답한 날 <small>(적는 날이 아니라 실제로 답한 날)</small> <input type="date" name="answered_on" value="${esc(valueOf('answer', 'answered_on', today))}" min="${i.received_on}" max="${today}" required></label>
<p class="meta">고객이 그 뒤에 더 한 말이 있으면 그것에도 답했는지 보세요. 적으면 ‘${TURNS.theirs}’ 이 됩니다. ${PRIVATE_NOTE}</p>`, '답한 것으로 기록'),
      form('said', i.turn === 'closed' ? '고객이 다시 말함 (다시 열기)' : '고객이 더 한 말 적기', () => `${body('said', '고객이 한 말')}
${saidBy()}
<p class="meta">${PRIVATE_NOTE}</p>`, i.turn === 'closed' ? '적고 다시 열기' : '적기'),
      form('note', '우리끼리 메모 적기', () => `${body('note', '메모 <small>(고객에게 읽어 줄 내용에는 나오지 않습니다)</small>')}
<p class="meta">${PRIVATE_NOTE}</p>`, '메모 적기'),
      form('promise', '답할 날 바꾸기', () => `<p>지금: <b>${day(i.answer_by)}</b></p>
<label>새로 답할 날 <input type="date" name="answer_by" value="${esc(valueOf('promise', 'answer_by'))}" min="${today}" required></label>
${line('promise', '까닭 <small>(우리끼리 보는 것)</small>')}
<p class="notice">${TOLD_NOTE}</p>`, '바꾸기'),
      form('owner', '맡은 사람 바꾸기', () => `<label>새로 맡을 사람 <select name="owner_id" required>${choose}${options(owners.map((u) => [u.id, `${u.display_name} ${u.title}`]), valueOf('owner', 'owner_id'))}</select></label>
${line('owner', '까닭 <small>(비워도 됩니다)</small>', false)}
<p class="meta">답하기로 한 날은 그대로 넘어갑니다.</p>`, '바꾸기'),
      form('close', '끝내기', () => `${line('close', '끝낸 한 줄 <small>(우리끼리 보는 것)</small>')}
<p class="meta">고객이 다시 말하면 다시 열 수 있고, 앞의 답은 모두 남습니다.</p>`, '끝냄', 'danger'),
    ].join('\n');

    // 그 칸이 화면에 없으면 적던 글을 따로 보여 준다.
    const lost = failed && !can(failed.kind) && failed.values.body.trim() !== ''
      ? `<div class="card"><p class="meta">저장되지 않은, 적던 글입니다.</p><p class="post-body">${esc(failed.values.body)}</p></div>` : '';

    const moved = (e) => (e.new_by === null ? '' : `<p class="meta">답하기로 한 날: ${day(e.old_by)} → ${day(e.new_by)}</p>`);
    const answered = (e) => (e.kind !== 'answer' ? '' : `<p class="meta">답한 날: ${day(e.answered_on)}${e.late_days ? ` <span class="tag red">${e.late_days}일 늦게 답함</span>` : ''}</p>`);
    const event = (e, n) => `<li data-event="${e.kind}"${EVENTS[e.kind].inside ? ' class="inside"' : ''}><span class="tag${e.kind === 'note' ? ' amber' : EVENTS[e.kind].inside ? ' gray' : ''}">${EVENTS[e.kind].label}</span> <span class="meta">${esc(e.actor)} 적음 · ${esc(fmtDate(e.created_at))}</span>
<div class="post-body">${esc(e.body)}</div>${n === 0 ? `<p class="meta">받은 날: ${day(i.received_on)}</p>` : ''}${answered(e)}${moved(e)}</li>`;

    return layout(req, {
      title: `${i.inquiry_no} ${i.title}`, active: 'inquiries',
      body: `<p class="meta"><a href="/inquiries">고객 문의</a> · ${esc(i.inquiry_no)}</p>
<h1>${esc(i.title)}</h1>
<p>${turnTag(i.turn)}${overTag(i, today)}</p>
${failed ? `<p class="error" role="alert">${esc(failed.error)}</p>` : ''}${lost}
${i.owner_ok ? '' : '<p class="notice"><b>맡은 사람을 정해 주세요.</b> 맡은 사람이 퇴사했거나 영업팀이 아닙니다. 저절로 바꾸지 않습니다. 영업팀 부서장이 다시 정합니다.</p>'}
<section class="card"><dl class="fields"><dt>거래처</dt><dd>${esc(i.partner)}</dd><dt>받은 날</dt><dd>${day(i.received_on)}</dd><dt>답하기로 한 날</dt><dd><b>${day(i.answer_by)}</b></dd><dt>맡은 사람</dt><dd>${ownerText(i)}</dd></dl>
<p><a class="btn ghost" href="/inquiries/${i.id}/plain">고객에게 읽어 줄 내용</a></p></section>
<h2>이력</h2>
<ul class="card own logs talk">${events.map(event).join('\n')}</ul>
<h2>적기</h2>
${ACTIONS.answer.can(req.user, i) ? '' : `<p class="meta">고객이 한 말과 메모는 영업팀 누구나 적습니다. 답한 기록, 답할 날, 맡은 사람, 끝내기는 맡은 사람(${esc(i.owner_name)})과 영업팀 부서장이 합니다.</p>`}
${forms}
<p class="meta">${APP_NOTE}</p>`,
    });
  }

  r.get('/inquiries/:id', async (req, res) => {
    const found = canUseInquiries(req.user) ? await loadInquiry(pool, req.params.id) : null;
    if (!found) return notFound(req, res);
    res.send(await page(req, found));
  });

  // ── 고객에게 읽어 줄 내용 ─────────────────────
  // 제목은 우리가 붙인 말이라 넣지 않는다.
  r.get('/inquiries/:id/plain', async (req, res) => {
    const found = canUseInquiries(req.user) ? await loadPlain(pool, req.params.id) : null;
    if (!found) return notFound(req, res);
    const { inquiry: i, lines, today } = found;
    const year = today.slice(0, 4);
    res.send(layout(req, {
      title: `${i.inquiry_no} 고객에게 읽어 줄 내용`, active: 'inquiries',
      body: `<p class="meta"><a href="/inquiries/${i.id}">문의로 돌아가기</a></p>
<h1>고객에게 읽어 줄 내용</h1>
<p class="lead">${esc(i.inquiry_no)} · ${esc(i.partner)}</p>
<ul class="card own logs">${lines.map((l) => `<li data-plain="${l.kind}"><b>${dayText(l.on, year)}</b> <span class="tag${l.kind === 'said' ? ' gray' : ''}">${l.kind === 'said' ? '고객이 하신 말씀' : '저희가 드린 답'}</span>
<div class="post-body">${esc(l.body)}</div></li>`).join('\n')}</ul>`,
    }));
  });

  // ── 이력에 적기 ─────────────────────────────
  for (const kind of Object.keys(ACTIONS)) {
    r.post(`/inquiries/:id/${kind}`, async (req, res) => {
      const { id } = req.params;
      const found = await loadInquiry(pool, id);
      if (!found) return notFound(req, res);
      const refuse = () => denied(req, 'inquiry.event', id, { kind });
      if (!canUseInquiries(req.user)) {
        await refuse();
        return notFound(req, res);
      }
      const values = pick(req.body, EVENT_FIELDS);
      try {
        await writeEvent(pool, { id, kind, values, req });
      } catch (e) {
        if (!(e instanceof TaskError)) throw e;
        if (e.status === 404 || e.status === 403) await refuse();
        if (e.status === 404) return notFound(req, res);
        return res.status(e.status).send(await page(req, await loadInquiry(pool, id), { kind, values, error: e.message }));
      }
      res.redirect(`/inquiries/${id}`);
    });
  }

  return r;
}
