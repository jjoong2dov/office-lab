// 전화 메모 화면 (82편): 목록, 적기, 메모 하나. 볼 수 없는 것은 없는 주소와 같은 404 다.
// 누가 보고 무엇을 할 수 있는지는 phone-memos.js 가 정한다. 여기서는 그것을 그리기만 한다. 기준 시간도 거기서 온다.
// 기록: 바꾼 일은 phone-memos.js 가 남긴다. 거부된 저장(404, 403)은 여기서 denied 로 남긴다. 없는 번호와 화면을 연 것은 남기지 않는다.
import crypto from 'node:crypto';
import express from 'express';
import { requireLogin } from '../auth.js';
import { record } from '../audit.js';
import { isKey } from '../orders.js';
import {
  ABOUT_MAX, ACTIONS, BACKUP_AFTER_MIN, CALLER_MAX, CALL_BY_DAYS, KEEP_DAYS, PHONE_DIGITS, PHONE_MAX,
  canDo, changeMemo, createMemo, isLate, isOpen, listMemos, loadMemo, nobodyLeft, peopleChoices, tryForgetMemos,
} from '../phone-memos.js';
import { TaskError } from '../tasks.js';
import { layout, esc, csrfField, notFound } from '../views.js';
import { subject, whenText } from './parcels.js';
import { leftTag } from './tasks.js';

const NEW_FIELDS = ['to_id', 'backup_id', 'caller', 'phone', 'about', 'call_by', 'submit_key'];
const pick = (from, names) => Object.fromEntries(names.map((k) => [k, typeof from?.[k] === 'string' ? from[k] : '']));

// '2시간', '30분', '1시간 30분'
const [HOURS, MINUTES] = [Math.floor(BACKUP_AFTER_MIN / 60), BACKUP_AFTER_MIN % 60];
const AFTER_WORDS = [HOURS && `${HOURS}시간`, MINUTES && `${MINUTES}분`].filter(Boolean).join(' ');
const BACKUP_NOTE = `받을 사람이 ${AFTER_WORDS} 동안 ‘봤음’ 을 누르지 않으면 대신 챙길 사람에게도 보입니다.`;
const APP_NOTE = '앱은 전화를 걸지 않습니다. ‘걸었는데 안 받음’ 과 ‘마쳤음’ 은 사람이 걸어 본 다음에 적는 것입니다.';
const KEEP_NOTE = `마치거나 거둔 지 ${KEEP_DAYS}일이 지나면 전화한 사람, 번호, 용건을 지웁니다. ${KEEP_DAYS}일은 이 예제의 숫자이고 회사가 정합니다.`;

const localTime = (at) => new Date(at).toLocaleString('sv-SE', { timeZone: 'Asia/Seoul', dateStyle: 'short', timeStyle: 'short' }).replace(' ', 'T');   // 'YYYY-MM-DDTHH:MM'
const yearOf = (m) => localTime(m.now).slice(0, 4);
const nameOf = (m, who) => `${esc(m[`${who}_name`])} ${esc(m[`${who}_title`])}`;
const seenTag = (m) => (m.seen_at ? '<span class="tag">봤음</span>' : '<span class="tag amber">안 봄</span>');
const statusText = (m) => ({ wait: '아직 안 걸었음', tried: `${m.tries}번 걸었는데 안 받음`, done: '마쳤음', drop: '거둠' }[m.status]);
const lateTag = (m) => (isLate(m) ? ' <span class="tag red">늦음</span>' : '');
const nobodyTag = (m) => (nobodyLeft(m) ? ' <span class="tag red">챙길 사람이 없음</span>' : '');
const options = (people, chosen) => people.map((u) => `<option value="${u.id}"${String(u.id) === chosen ? ' selected' : ''}>${esc(`${u.department_name} · ${u.display_name} ${u.title}`)}</option>`).join('');
const choose = '<option value="">골라 주세요</option>';

const BOXES = { mine: '내게 온 것', backup: '내가 대신 챙길 것', sent: '내가 적은 것' };
const EMPTY = { mine: '내게 온 전화 메모가 없습니다.', backup: '지금 대신 챙길 것이 없습니다.', sent: '내가 적은 것이 없습니다.' };
const EVENTS = { write: '메모를 적음', seen: '봤음', tried: '걸었는데 안 받음', done: '용건을 마쳤음', drop: '거둠' };

// 지금을 한 문장으로
function nowText(m, events) {
  const when = (at) => whenText(at, yearOf(m));
  const last = events.at(-1);
  if (m.status === 'done') return `${subject(last.actor, last.actor_title)} 용건을 마쳤습니다 (${when(m.closed_at)})`;
  if (m.status === 'drop') return `적은 사람이 거두었습니다 (${when(m.closed_at)})`;
  const seen = m.seen_at ? '받을 사람이 봤고' : '받을 사람이 아직 안 봤고';
  return m.status === 'wait' ? `${seen}, 아직 아무도 다시 걸지 않았습니다` : `${seen}, ${m.tries}번 걸었는데 안 받았습니다 (마지막 ${when(m.last_try_at)})`;
}

export function phoneMemoRoutes(pool) {
  const r = express.Router();
  // 전화한 사람의 이름과 번호가 들어 있다. 로그아웃한 뒤 브라우저나 중간 서버에 남지 않게 한다.
  r.use('/memos', requireLogin, (req, res, next) => { res.set('Cache-Control', 'private, no-store'); next(); });

  // ── 목록 ───────────────────────────────────
  r.get('/memos', async (req, res) => {
    await tryForgetMemos(pool);
    const box = typeof req.query.box === 'string' && Object.hasOwn(BOXES, req.query.box) ? req.query.box : 'mine';
    const memos = await listMemos(pool, req.user, box);
    const row = (m) => `<tr data-memo="${m.id}" data-status="${m.status}" data-seen="${m.seen_at ? 1 : 0}" data-late="${isLate(m) ? 1 : 0}"><td class="reason" data-label="전화한 사람"><a href="/memos/${m.id}">${m.caller === null ? '지움' : esc(m.caller)}</a></td>
<td data-label="받을 사람">${nameOf(m, 'to')}${leftTag(m.to_left)}</td><td data-label="적은 때">${whenText(m.created_at, yearOf(m))}</td>
<td data-label="언제까지">${m.call_by === null ? '' : whenText(m.call_by, yearOf(m))}${lateTag(m)}</td>
<td data-label="봤는지">${seenTag(m)}</td><td data-label="걸었는지"><span class="tag${isOpen(m) ? '' : ' gray'}">${statusText(m)}</span>${nobodyTag(m)}</td></tr>`;
    const tabs = Object.entries(BOXES)
      .map(([key, label]) => `<a class="btn${key === box ? '' : ' ghost'}" href="/memos?box=${key}"${key === box ? ' aria-current="page"' : ''}>${label}</a>`).join('');
    res.send(layout(req, {
      title: '전화 메모', active: 'memos',
      body: `<div class="bar"><h1>전화 메모</h1><a class="btn" href="/memos/new">대신 받은 전화 적기</a></div>
<div class="row tabs">${tabs}</div>
${memos.length ? `<table class="cards"><thead><tr><th>전화한 사람</th><th>받을 사람</th><th>적은 때</th><th>언제까지</th><th>봤는지</th><th>걸었는지</th></tr></thead><tbody>
${memos.map(row).join('\n')}
</tbody></table>` : `<div class="card"><p class="meta">${EMPTY[box]}</p></div>`}
<p class="meta">안 끝난 것이 먼저입니다. ‘봤음’ 은 다시 걸었다는 뜻이 아닙니다. ${BACKUP_NOTE} ${APP_NOTE} ${KEEP_NOTE}</p>`,
    }));
  });

  // ── 적기 ───────────────────────────────────
  async function newPage(req, values, { error = '', fresh = false } = {}) {
    const people = await peopleChoices(pool);
    const key = !fresh && isKey(values.submit_key) ? values.submit_key : crypto.randomUUID();
    const now = Date.now();
    return layout(req, {
      title: '대신 받은 전화 적기', active: 'memos',
      body: `<p class="meta"><a href="/memos">전화 메모</a></p><h1>대신 받은 전화 적기</h1>
${error ? `<p class="error" role="alert">${esc(error)}</p>` : ''}
<form class="card" method="post" action="/memos">${csrfField(req)}<input type="hidden" name="submit_key" value="${key}" autocomplete="off">
<p class="notice">주민번호, 카드 번호, 비밀번호는 적지 마세요.</p>
<label>받을 사람 <select name="to_id" required>${choose}${options(people.filter((u) => u.id !== req.user.id), values.to_id)}</select></label>
<label>대신 챙길 사람 <small>(받을 사람과 같은 부서의 다른 사람)</small> <select name="backup_id" required>${choose}${options(people, values.backup_id)}</select></label>
<p class="meta">${BACKUP_NOTE}</p>
<label>전화한 사람 <input name="caller" value="${esc(values.caller)}" maxlength="${CALLER_MAX}" autocomplete="off" required></label>
<label>다시 걸 번호 <small>(숫자와 - 만)</small> <input name="phone" value="${esc(values.phone)}" inputmode="tel" maxlength="${PHONE_MAX}" pattern="\\s*[0-9\\-]+\\s*" title="숫자 ${PHONE_DIGITS.join('~')}개와 -" autocomplete="off" required></label>
<label>무슨 일로 <textarea class="short" name="about" maxlength="${ABOUT_MAX}" required>
${esc(values.about)}</textarea></label>
<label>언제까지 다시 걸지 <small>(없으면 비워 둡니다. 지금부터 ${CALL_BY_DAYS}일 안)</small> <input type="datetime-local" name="call_by" value="${esc(values.call_by)}" min="${localTime(now)}" max="${localTime(now + CALL_BY_DAYS * 24 * 3600000)}"></label>
<p class="meta">적은 뒤에는 고칠 수 없습니다. 잘못 적었으면 거두고 다시 적습니다. 메일이나 문자는 가지 않습니다. 받을 사람이 앱을 열어야 보입니다.</p>
<button class="primary">적기</button></form>`,
    });
  }

  // /memos/:id 보다 먼저 와야 new 를 번호로 읽지 않는다
  r.get('/memos/new', async (req, res) => res.send(await newPage(req, pick({}, NEW_FIELDS))));

  r.post('/memos', async (req, res) => {
    const values = pick(req.body, NEW_FIELDS);
    let id;
    try {
      id = await createMemo(pool, { values, req });
    } catch (e) {
      if (!(e instanceof TaskError)) throw e;
      return res.status(e.status).send(await newPage(req, values, { error: e.message, fresh: e.fresh }));
    }
    res.redirect(`/memos/${id}`);
  });

  // ── 메모 하나 ─────────────────────────────────
  function page(req, { memo: m, events }, error = '') {
    const when = (at) => whenText(at, yearOf(m));
    const button = (kind, label, style = '') => (!canDo(kind, req.user, m) ? '' : `<form class="act" method="post" action="/memos/${m.id}/${kind}">${csrfField(req)}<input type="hidden" name="rev" value="${m.rev}" autocomplete="off"><button${style ? ` class="${style}"` : ''}>${label}</button></form>`);
    const buttons = [button('seen', '봤음'), button('tried', '걸었는데 안 받음'), button('done', '마쳤음', 'primary')].join('');
    const drop = button('drop', '거둠', 'danger');
    const gone = `<span class="meta">끝난 지 ${KEEP_DAYS}일이 지나 지웠습니다</span>`;
    return layout(req, {
      title: '전화 메모', active: 'memos',
      body: `<p class="what" data-now="${m.status}">${nowText(m, events)}${lateTag(m)}</p>
<p class="meta"><a href="/memos">전화 메모</a></p>
<h1>${nameOf(m, 'to')}에게 온 전화</h1>
${error ? `<p class="error" role="alert">${esc(error)}</p>` : ''}
${nobodyLeft(m) ? '<p class="notice"><b>챙길 사람이 없음</b> 받을 사람과 대신 챙길 사람이 모두 퇴사했습니다. 거두고, 필요하면 다른 사람에게 새로 적어 주세요.</p>' : ''}
${buttons ? `<section class="card">${buttons}
<p class="meta">${canDo('seen', req.user, m) ? '‘봤음’ 은 봤다는 표시일 뿐이고 홈에 그대로 남습니다. ' : ''}${APP_NOTE}</p></section>` : ''}
<section class="card"><dl class="fields"><dt>전화한 사람</dt><dd>${m.caller === null ? gone : esc(m.caller)}</dd>
<dt>다시 걸 번호</dt><dd>${m.phone === null ? gone : `<b>${esc(m.phone)}</b>`}</dd>
<dt>무슨 일로</dt><dd class="post-body">${m.about === null ? gone : esc(m.about)}</dd>
<dt>언제까지</dt><dd>${m.call_by === null ? '정하지 않음' : when(m.call_by)}${lateTag(m)}</dd>
<dt>받을 사람</dt><dd>${nameOf(m, 'to')}${leftTag(m.to_left)} ${seenTag(m)}${m.seen_at ? ` <span class="meta">${when(m.seen_at)}</span>` : ''}</dd>
<dt>대신 챙길 사람</dt><dd>${nameOf(m, 'backup')}${leftTag(m.backup_left)}</dd>
<dt>적은 사람</dt><dd>${nameOf(m, 'writer')} · ${when(m.created_at)}</dd></dl></section>
${drop ? `<details class="card"><summary>거두기</summary><p class="meta">잘못 적었거나 다시 걸 일이 없어졌을 때 적은 사람이 거둡니다. 되돌릴 수 없습니다.</p>${drop}</details>` : ''}
<h2>이력</h2>
<ul class="card own logs">${events.map((e) => `<li data-event="${e.kind}"><b>${esc(e.actor)} ${esc(e.actor_title)}</b> ${EVENTS[e.kind]} <span class="meta">${when(e.created_at)}</span></li>`).join('\n')}</ul>
<p class="meta">${BACKUP_NOTE} 이력은 고치거나 지울 수 없습니다. ${KEEP_NOTE}</p>`,
    });
  }

  r.get('/memos/:id', async (req, res) => {
    const found = await loadMemo(pool, req.user, req.params.id);
    if (!found) return notFound(req, res);
    res.send(page(req, found));
  });

  for (const kind of Object.keys(ACTIONS)) {
    r.post(`/memos/:id/${kind}`, async (req, res) => {
      const { id } = req.params;
      try {
        await changeMemo(pool, { id, kind, values: pick(req.body, ['rev']), req });
      } catch (e) {
        if (!(e instanceof TaskError)) throw e;
        if (e.status === 403 || e.hidden) await record(pool, req, { action: 'memo.event', resourceType: 'memo', resourceId: id, result: 'denied', detail: { kind } });
        if (e.status === 404) return notFound(req, res);
        const found = await loadMemo(pool, req.user, id);
        // 그 사이에 볼 수 없게 됐으면 까닭만 알려 준다.
        return res.status(e.status).send(found ? page(req, found, e.message) : layout(req, {
          title: '저장하지 않았습니다', active: 'memos', body: `<div class="empty"><h1>저장하지 않았습니다</h1><p>${esc(e.message)}</p><p><a href="/memos">전화 메모로</a></p></div>`,
        }));
      }
      res.redirect(`/memos/${Number(id)}`);
    });
  }

  return r;
}
