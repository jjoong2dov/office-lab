// 회사 도장 화면 (88편): 목록, 신청, 신청 하나. 볼 수 없는 것은 없는 주소와 같은 404 다.
// 찍어도 되는지, 허락과 다른지, 무엇을 할 수 있는지는 stamps.js 와 policy.js 가 정한다. 여기서는 그것을 그리기만 한다.
// 기록: 바꾼 일은 stamps.js 가 남긴다. 거부된 저장(403, 볼 수 없는 것의 404)은 여기서 denied 로 남긴다. 화면을 연 것은 남기지 않는다.
import crypto from 'node:crypto';
import express from 'express';
import { addDays } from '../attendance.js';
import { requireLogin } from '../auth.js';
import { record } from '../audit.js';
import { isKey } from '../orders.js';
import { canManageStamps } from '../policy.js';
import {
  ACTIONS, AHEAD_DAYS, BOXES, COPIES_MAX, REASON_MAX, RECEIVER_MAX, TITLE_MAX, USED_MAX, VERSION_MAX,
  askStamp, canDo, canStampNow, changeStamp, isMismatch, isOverdue, listStamps, loadStamp, needsReview,
} from '../stamps.js';
import { todayInSeoul } from '../stock.js';
import { TaskError } from '../tasks.js';
import { layout, esc, csrfField, notFound } from '../views.js';
import { whenText } from './parcels.js';
import { dayText, leftTag } from './tasks.js';

const pick = (from, names) => Object.fromEntries(names.map((k) => [k, typeof from?.[k] === 'string' ? from[k] : '']));
const DOC_FIELDS = ['doc_title', 'version_label', 'receiver', 'copies', 'stamp_on'];
const errorLine = (text) => (text ? `<p class="error" role="alert">${esc(text)}</p>` : '');
const person = (name, title) => `${esc(name)} ${esc(title)}`;
const yearOf = (s) => s.today.slice(0, 4);

const SCOPE = '연습용 업무 도장 하나만 다룹니다. 법인인감과 은행에 낸 도장은 다루지 않습니다.';
const LIMIT = '앱은 서류 파일을 보관하지 않고, 정말 그 서류에 찍었는지 모릅니다. <b>이 기록은 계약의 효력이나 찍을 권한을 보증하지 않습니다.</b>';
const BORROW = '도장을 가져가고 돌려놓는 것은 <a href="/assets">비품 빌려 쓰기</a>에 적습니다.';

// 상태마다 [짧은 이름, 색, 한 문장]
const STATUS = {
  asked: ['확인 기다림', 'tag amber', '도장 담당의 확인을 기다리고 있습니다. 아직 찍으면 안 됩니다'],
  ready: ['찍어도 됨', 'tag', '찍어도 됩니다. 아직 찍었다고 적지 않았습니다'],
  used: ['찍었다고 적음', 'tag gray', '찍었다고 적었습니다'],
  refused: ['돌려보냄', 'tag red', '도장 담당이 돌려보냈습니다. 찍으면 안 됩니다'],
  cancelled: ['그만둠', 'tag gray', '그만둔 신청입니다. 찍으면 안 됩니다'],
};
const statusTag = (s) => `<span class="${STATUS[s.status][1]}">${STATUS[s.status][0]}</span>`;
const overdueTag = (s) => (isOverdue(s) ? ' <span class="tag red">찍었는지 확인 필요</span>' : '');
const diffTag = (s) => (isMismatch(s) ? ` <span class="tag ${needsReview(s) ? 'red' : 'gray'}">허락과 다름${needsReview(s) ? '' : ' · 살펴봄'}</span>` : '');
const wasAllowed = (s) => s.status === 'ready' || s.status === 'used';

const EVENTS = {
  ask: '신청했습니다', change: '신청을 고쳤습니다', check: '찍어도 된다고 확인했습니다', refuse: '돌려보냈습니다', cancel: '그만두었습니다',
  use: '찍었다고 적었습니다', fix: '찍은 부수를 바로잡았습니다', review: '허락과 다른 것을 살펴봤습니다',
};

export function stampRoutes(pool) {
  const r = express.Router();
  r.use('/stamps', requireLogin, (req, res, next) => { res.set('Cache-Control', 'private, no-store'); next(); });

  const messagePage = (req, title, text) => layout(req, {
    title, active: 'stamps', body: `<div class="empty"><h1>${title}</h1><p>${text}</p><p><a href="/stamps">도장</a></p></div>`,
  });

  // ── 목록 ───────────────────────────────────
  r.get('/stamps', async (req, res) => {
    const box = req.query.box ?? 'mine';
    if (typeof box !== 'string' || !Object.hasOwn(BOXES, box)) return res.status(400).send(messagePage(req, '없는 목록입니다', '아래에서 다시 골라 주세요.'));
    if (!BOXES[box].can(req.user)) return res.status(403).send(messagePage(req, '할 수 없습니다', box === 'team' ? '부서의 신청은 부서장만 모아 볼 수 있습니다.' : '이 목록은 경영지원팀만 볼 수 있습니다.'));
    const stamps = await listStamps(pool, req.user, box);
    const tabs = Object.entries(BOXES).filter(([, b]) => b.can(req.user))
      .map(([k, b]) => `<a class="btn${k === box ? '' : ' ghost'}" href="/stamps?box=${k}"${k === box ? ' aria-current="page"' : ''}>${b.label}</a>`);
    const row = (s) => {
      const day = (d) => dayText(d, yearOf(s));
      const used = s.status === 'used';
      return `<tr data-stamp="${s.id}" data-status="${s.status}" data-diff="${isMismatch(s) ? 1 : 0}"><td class="reason" data-label="서류"><a href="/stamps/${s.id}">${esc(s.doc_title)}</a></td>
<td data-label="몇 번째 것">${esc(s.version_label)}</td><td data-label="허락한 부수">${wasAllowed(s) ? `${s.copies}부` : `<span class="meta">${s.copies}부 신청</span>`}</td>
<td data-label="찍은 부수">${used ? `<b>${s.used_copies}부</b>` : '<span class="meta">적은 것 없음</span>'}</td>
<td data-label="누가">신청 ${person(s.owner_name, s.owner_title)}${leftTag(s.owner_left)}${used ? `<br>적음 ${person(s.user_name, s.user_title)}` : ''}</td>
<td data-label="언제">${used ? `${day(s.used_on)} 찍음` : `${day(s.stamp_on)} 예정`}</td><td data-label="지금">${statusTag(s)}${overdueTag(s)}${diffTag(s)}</td></tr>`;
    };
    res.send(layout(req, {
      title: '도장', active: 'stamps',
      body: `<div class="bar"><h1>도장</h1><a class="btn" href="/stamps/new">신청하기</a></div>
<p class="notice">${SCOPE}</p>
${tabs.length > 1 ? `<div class="row tabs">${tabs.join('')}</div>` : ''}
${stamps.length ? `<table class="cards"><thead><tr><th>서류</th><th>몇 번째 것</th><th>허락한 부수</th><th>찍은 부수</th><th>누가</th><th>언제</th><th>지금</th></tr></thead><tbody>
${stamps.map(row).join('\n')}
</tbody></table>` : `<div class="card"><p class="meta">${box === 'diff' ? '허락과 다른 것 가운데 안 살펴본 것이 없습니다.' : '신청한 것이 없습니다.'}</p></div>`}
<p class="meta">찍은 부수와 날은 사람이 적은 것입니다. ${LIMIT}</p>
<p class="meta">신청한 사람, 그 부서의 부서장, 경영지원팀만 봅니다. ${BORROW}</p>`,
    }));
  });

  // ── 신청 ───────────────────────────────────
  // 신청과 고치기가 같이 쓰는 칸. stampOnAttrs 는 고를 수 있는 날이다.
  const docInputs = (v, stampOnAttrs) => `<label>서류 이름 <small>(${TITLE_MAX}자까지)</small> <input name="doc_title" value="${esc(v.doc_title)}" maxlength="${TITLE_MAX}" placeholder="거래 기본 계약서" autocomplete="off" required></label>
<label>몇 번째 것인지 <small>(${VERSION_MAX}자까지. 찍을 서류에 적힌 그대로)</small> <input name="version_label" value="${esc(v.version_label)}" maxlength="${VERSION_MAX}" placeholder="3차 수정본" autocomplete="off" required></label>
<label>받는 곳 <small>(${RECEIVER_MAX}자까지)</small> <input name="receiver" value="${esc(v.receiver)}" maxlength="${RECEIVER_MAX}" placeholder="가람문구" autocomplete="off" required></label>
<label>부수 <small>(1~${COPIES_MAX})</small> <input type="number" name="copies" value="${esc(v.copies)}" min="1" max="${COPIES_MAX}" step="1" required></label>
<label>언제 찍을지 <small>(오늘부터 ${AHEAD_DAYS}일 안)</small> <input type="date" name="stamp_on" value="${esc(v.stamp_on)}"${stampOnAttrs} required></label>`;

  async function newPage(req, values, { error = '', fresh = false } = {}) {
    const today = await todayInSeoul(pool);
    const key = !fresh && isKey(values.submit_key) ? values.submit_key : crypto.randomUUID();
    return layout(req, {
      title: '도장 신청', active: 'stamps',
      body: `<p class="meta"><a href="/stamps">도장</a></p><h1>도장 신청</h1>
<p class="notice">${SCOPE}</p>
${errorLine(error)}
<form class="card" method="post" action="/stamps">${csrfField(req)}<input type="hidden" name="submit_key" value="${key}" autocomplete="off">
${docInputs(values, ` min="${today}" max="${addDays(today, AHEAD_DAYS)}"`)}
<p class="meta">경영지원팀이 확인해야 찍을 수 있습니다. 찍은 다음에는 실제로 찍은 부수와 날을 따로 적습니다.</p>
<button class="primary">신청하기</button></form>
<p class="meta">${LIMIT}</p>`,
    });
  }

  // /stamps/:id 보다 먼저 와야 new 를 번호로 읽지 않는다
  r.get('/stamps/new', async (req, res) => res.send(await newPage(req, pick({}, [...DOC_FIELDS, 'submit_key']))));

  r.post('/stamps', async (req, res) => {
    const values = pick(req.body, [...DOC_FIELDS, 'submit_key']);
    let id;
    try {
      id = await askStamp(pool, { values, req });
    } catch (e) {
      if (!(e instanceof TaskError)) throw e;
      if (e.status === 403) await record(pool, req, { action: 'stamp.create', resourceType: 'stamp', result: 'denied' });
      return res.status(e.status).send(await newPage(req, values, { error: e.message, fresh: e.fresh }));
    }
    res.redirect(`/stamps/${id}`);
  });

  // ── 신청 하나 ─────────────────────────────────
  // failed 는 방금 하지 못한 일 { kind, values, error }. 적던 것을 돌려준다.
  function page(req, { stamp: s, events }, failed = null) {
    const can = (kind) => canDo(kind, req.user, s);
    const back = (kind) => (failed?.kind === kind ? failed.values : null);
    const open = (kind) => (back(kind) ? ' open' : '');
    const form = (kind, inner) => `<form method="post" action="/stamps/${s.id}/${kind}">${csrfField(req)}<input type="hidden" name="rev" value="${s.rev}" autocomplete="off">${inner}</form>`;
    const reasonInput = (kind, label, required) => `<label>${label} <small>(${REASON_MAX}자까지)</small> <input name="reason" value="${esc(back(kind)?.reason ?? '')}" maxlength="${REASON_MAX}" autocomplete="off"${required ? ' required' : ''}></label>`;
    const copiesInput = (kind, label) => `<label>${label} <small>(1~${USED_MAX})</small> <input type="number" name="used_copies" value="${esc(back(kind)?.used_copies ?? '')}" min="1" max="${USED_MAX}" step="1" required></label>`;
    const own = s.created_by === Number(req.user.id);
    const day = (d) => dayText(d, yearOf(s));
    const may = canStampNow(s);

    const cards = [
      can('check') ? `<section class="card"><h2>확인하기</h2><p>서류 이름, 몇 번째 것인지, 받는 곳, 부수가 찍을 서류와 같은지 보고 누릅니다.</p>${form('check', '<button class="primary">확인 · 찍어도 됨</button>')}</section>` : '',
      can('refuse') ? `<details class="card"${open('refuse')}><summary>돌려보내기</summary><p class="meta">끝냅니다. 필요하면 새로 신청해야 합니다. 까닭은 이 신청을 보는 사람 모두에게 보입니다.</p>
${form('refuse', `${reasonInput('refuse', '까닭', true)}<button class="danger">돌려보내기</button>`)}</details>` : '',
      can('use') ? `<section class="card"><h2>찍고 나서 적기</h2><p>허락한 부수는 <b>${s.copies}부</b>입니다. 실제로 찍은 부수를 세어 적습니다.</p>
${form('use', `${copiesInput('use', '실제로 찍은 부수')}
<label>찍은 날 <small>(확인받은 날부터 오늘까지)</small> <input type="date" name="used_on" value="${esc(back('use')?.used_on ?? s.today)}" min="${s.checked_on}" max="${s.today}" required></label>
${reasonInput('use', '허락한 부수와 다른 까닭', false)}<p class="meta">까닭은 부수가 다를 때만 꼭 적습니다. 같으면 저장하지 않습니다. 적은 뒤에는 서류를 고칠 수 없습니다.</p><button class="primary">찍었음</button>`)}</section>` : '',
      can('review') ? `<section class="card"><h2>허락과 다른 것 살펴보기</h2><p>허락 ${s.copies}부, 찍음 ${s.used_copies}부. 까닭: ${esc(s.used_reason)}</p>${form('review', '<button class="primary">봤음</button>')}<p class="meta">괜찮다는 뜻이 아니라 살펴봤다는 기록입니다. 모인 데서 빠집니다.</p></section>` : '',
      can('fix') ? `<details class="card"${open('fix')}><summary>찍은 부수 바로잡기</summary><p class="meta">지금 적힌 것은 ${s.used_copies}부입니다. 앞에 적은 수는 이력에 남습니다. 새 수가 허락과 다르면 다른 경영지원팀 사람이 다시 살펴봅니다.</p>
${form('fix', `${copiesInput('fix', '새 부수')}${reasonInput('fix', '바로잡는 까닭', true)}<button class="primary">바로잡음</button>`)}</details>` : '',
      // 지난 날을 그대로 두고 고칠 수 있어야 하므로 여기서는 min 을 두지 않는다
      can('change') ? `<details class="card"${open('change')}><summary>신청 고치기</summary><p class="meta">서류 이름, 몇 번째 것인지, 받는 곳, 부수를 고치면 <b>앞의 확인은 쓰지 못하고 다시 확인받습니다.</b> 찍을 날만 고치면 그대로입니다.</p>
${form('change', `${docInputs(back('change') ?? { ...s, copies: String(s.copies) }, '')}<button class="primary">고치기</button>`)}</details>` : '',
      can('cancel') ? `<details class="card"><summary>그만두기</summary><p class="meta">되돌릴 수 없습니다.${s.status === 'ready' ? ' 이미 찍었으면 그만두지 말고 찍었다고 적어 주세요.' : ''}</p>${form('cancel', '<button class="danger">그만두기</button>')}</details>` : '',
    ].filter(Boolean).join('\n');

    // 그 사이에 할 수 없게 됐으면 적던 글만이라도 돌려준다
    const typed = failed && !can(failed.kind) ? (failed.kind === 'change' ? DOC_FIELDS : ['used_copies', 'used_on', 'reason']).map((k) => failed.values[k]).filter((v) => v.trim()).join(' · ') : '';
    const wait = s.status === 'asked' && own && canManageStamps(req.user) ? '<p class="notice">자기 신청은 확인하지 못합니다. 다른 경영지원팀 사람이 확인합니다.</p>' : '';
    const reviewWait = needsReview(s) && s.counted_by === Number(req.user.id) ? '<p class="notice">마지막으로 부수를 적은 사람은 살펴본 것으로 할 수 없습니다. 다른 경영지원팀 사람이 살펴봅니다.</p>' : '';

    const event = (e) => {
      const doc = e.doc_title === null ? '' : `<p>${esc(e.doc_title)} · ${esc(e.version_label)} · ${esc(e.receiver)} · ${e.copies}부</p>`;
      const count = e.kind === 'use' || e.kind === 'fix' ? `<p>찍은 부수 ${e.copies}부</p>` : '';
      return `<li data-event="${e.kind}"><b>${person(e.actor, e.actor_title)}</b> ${EVENTS[e.kind]} <span class="meta">${whenText(e.created_at, yearOf(s))}</span>${doc}${count}${e.note ? `<p class="meta">${e.kind === 'change' ? '' : '까닭: '}${esc(e.note)}</p>` : ''}</li>`;
    };

    return layout(req, {
      title: s.doc_title, active: 'stamps',
      body: `<p class="what" data-now="${s.status}" data-may="${may ? 1 : 0}">${STATUS[s.status][2]}</p>
<p class="meta"><a href="/stamps">도장</a> · ${esc(s.stamp_no)}</p>
<h1>${esc(s.doc_title)} ${statusTag(s)}${overdueTag(s)}${diffTag(s)}</h1>
${errorLine(failed?.error)}
${typed ? `<div class="card"><p class="meta">저장되지 않은, 적던 것입니다.</p><p class="post-body">${esc(typed)}</p></div>` : ''}
${isOverdue(s) ? '<p class="notice"><b>찍었는지 확인해 주세요.</b> 찍기로 한 날이 지났는데 찍었다고 적은 것이 없습니다. 저절로 그만두지 않습니다.</p>' : ''}
${wait}${reviewWait}
<section class="card"><dl class="fields"><dt>몇 번째 것</dt><dd>${esc(s.version_label)}</dd><dt>받는 곳</dt><dd>${esc(s.receiver)}</dd>
<dt>${wasAllowed(s) ? '허락한 부수' : '신청한 부수'}</dt><dd>${s.copies}부</dd><dt>찍기로 한 날</dt><dd>${day(s.stamp_on)}</dd>
<dt>신청한 사람</dt><dd>${person(s.owner_name, s.owner_title)}${leftTag(s.owner_left)} <small>${esc(s.department_name)}(신청한 때)</small></dd>
${s.checked_by === null ? '' : `<dt>확인한 사람</dt><dd>${person(s.checker_name, s.checker_title)} · ${whenText(s.checked_at, yearOf(s))}</dd>`}
${s.status !== 'used' ? '' : `<dt>찍은 부수</dt><dd><b>${s.used_copies}부</b></dd><dt>찍은 날</dt><dd>${day(s.used_on)}</dd><dt>찍었다고 적은 사람</dt><dd>${person(s.user_name, s.user_title)}</dd>
${s.counted_by === s.used_by ? '' : `<dt>마지막으로 부수를 적은 사람</dt><dd>${person(s.counter_name, s.counter_title)}</dd>`}
${s.used_reason ? `<dt>까닭</dt><dd>${esc(s.used_reason)}</dd>` : ''}`}
${s.reviewed_by === null ? '' : `<dt>살펴본 사람</dt><dd>${person(s.reviewer_name, s.reviewer_title)} · ${whenText(s.reviewed_at, yearOf(s))}</dd>`}</dl></section>
${cards}
<h2>이력</h2>
<ul class="card own logs">${events.map(event).join('\n')}</ul>
<p class="notice">${SCOPE} ${LIMIT}</p>
<p class="meta">${BORROW}</p>`,
    });
  }

  r.get('/stamps/:id', async (req, res) => {
    const found = await loadStamp(pool, req.user, req.params.id);
    if (!found) return notFound(req, res);
    res.send(page(req, found));
  });

  for (const kind of Object.keys(ACTIONS)) {
    r.post(`/stamps/:id/${kind}`, async (req, res) => {
      const { id } = req.params;
      const values = pick(req.body, ['rev', ...DOC_FIELDS, 'used_copies', 'used_on', 'reason']);
      try {
        await changeStamp(pool, { id, kind, values, req });
      } catch (e) {
        if (!(e instanceof TaskError)) throw e;
        if (e.status === 403 || e.hidden) await record(pool, req, { action: 'stamp.event', resourceType: 'stamp', resourceId: id, result: 'denied', detail: { kind } });
        const found = e.status === 404 ? null : await loadStamp(pool, req.user, id);
        if (!found) return notFound(req, res);
        return res.status(e.status).send(page(req, found, { kind, values, error: e.message }));
      }
      res.redirect(`/stamps/${Number(id)}`);
    });
  }

  return r;
}
