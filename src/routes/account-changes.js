// 계좌 변경 확인 화면 (95편): 목록, 새로 적기, 하나. 경영지원팀만 (policy.js 의 canSeeAccountChanges).
// 볼 수 없으면 목록과 새로 적기는 403, 하나는 없는 주소와 같은 404 다. 거부된 것은 여기서 denied 로 남긴다.
// 확인됐는지는 account-changes.js 의 checkState 가 정한다. 여기서는 그것을 그리기만 한다.
import crypto from 'node:crypto';
import express from 'express';
import {
  BOXES, CAME_BY, NOTE_MAX, REASON_MAX, RESULTS, VIAS,
  addCheck, cancelAccountChange, createAccountChange, finishAccountChange, listAccountChanges, loadAccountChange, loadNewChange,
} from '../account-changes.js';
import { requireLogin } from '../auth.js';
import { record } from '../audit.js';
import { isKey } from '../orders.js';
import { canSeeAccountChanges } from '../policy.js';
import { TaskError } from '../tasks.js';
import { layout, esc, csrfField, notFound } from '../views.js';
import { whenText } from './parcels.js';
import { dayText } from './tasks.js';

const NEW_FIELDS = ['partner_id', 'came_by', 'came_on', 'tail', 'note', 'submit_key'];
const pick = (from, names) => Object.fromEntries(names.map((k) => [k, typeof from?.[k] === 'string' ? from[k] : '']));
const errorLine = (text) => (text ? `<p class="error" role="alert">${esc(text)}</p>` : '');
const person = (name, title) => `${esc(name)} ${esc(title)}`;
const options = (list, chosen) => Object.entries(list).map(([k, label]) => `<option value="${k}"${k === chosen ? ' selected' : ''}>${label}</option>`).join('');

const STATES = { verified: ['', '확인됨'], unverified: ['amber', '확인 안 됨'], denied: ['red', '그런 적 없다고 함'] };
const stateTag = (c) => `<span class="tag ${STATES[c.state][0]}">${STATES[c.state][1]}</span>`;
const STATUS = { open: '', done: ' <span class="tag gray">끝냄</span>', cancelled: ' <span class="tag gray">그만둠</span>' };

const STOP = '보내지 말고 멈추세요. 이미 보냈다면 바로 은행과 경찰(112)에 알리세요';
const NOT_A_CHECK = '확인한 것이 아닙니다. 전부터 알던 번호로 물어보세요';
const DONT_ASK_THERE = '연락에 적힌 번호로 묻지 마세요';
const KNOWN_WHERE = '계약서, 지난 명세서, 거래처 담당 목록에 있던 연락처로 묻습니다.';
const LIMITS = '확인했다고 안전하다는 보증은 아닙니다. 이 앱은 거래처의 계좌를 바꾸지 않고, 돈을 보내거나 막지 않습니다. 계좌를 바꾸는 것은 은행 화면이나 거래처 서류에서 사람이 합니다.';

// 지금을 한 문장으로. 닫은 것은 닫을 때의 값이다.
const SENTENCES = {
  denied: () => '전부터 알던 연락처로 물었더니 그런 적 없다고 했습니다.',
  verified: (c) => ({ open: '전부터 알던 연락처로 물어 맞다는 답을 들었습니다.', done: '확인하고 끝냈습니다.', cancelled: '확인은 했지만 그만두었습니다.' })[c.status],
  unverified(c, asked) {
    if (c.status !== 'open') return '확인하지 못한 채 그만두었습니다.';
    return `아직 확인 안 됐습니다. ${asked.at(-1)?.via === 'given' ? NOT_A_CHECK : '전부터 알던 번호로 물어보세요'}.`;
  },
};

export function accountChangeRoutes(pool) {
  const r = express.Router();
  r.use('/account-changes', requireLogin, (req, res, next) => { res.set('Cache-Control', 'private, no-store'); next(); });

  const denied = (req, action, id = null) => record(pool, req, { action, resourceType: 'account_change', resourceId: id, result: 'denied' });
  async function refuse(req, res, action) {
    await denied(req, action);
    res.status(403).send(layout(req, {
      title: '할 수 없음', body: '<div class="empty"><h1>할 수 없습니다</h1><p>계좌 변경 확인은 경영지원팀만 쓰고 볼 수 있습니다.</p><p><a href="/">홈으로</a></p></div>',
    }));
  }

  // ── 목록 ───────────────────────────────────
  r.get('/account-changes', async (req, res) => {
    if (!canSeeAccountChanges(req.user)) return refuse(req, res, 'account_change.read');
    const box = req.query.box ?? 'todo';
    if (typeof box !== 'string' || !Object.hasOwn(BOXES, box)) {
      return res.status(400).send(layout(req, {
        title: '없는 목록', active: 'account-changes', body: '<div class="empty"><h1>없는 목록입니다</h1><p><a href="/account-changes">계좌 변경 확인</a></p></div>',
      }));
    }
    const { today, changes } = await listAccountChanges(pool, box);
    const year = today.slice(0, 4);
    const tabs = Object.entries(BOXES)
      .map(([k, label]) => `<a class="btn${k === box ? '' : ' ghost'}" href="/account-changes?box=${k}"${k === box ? ' aria-current="page"' : ''}>${label}</a>`).join('');
    const row = (c) => `<tr data-change="${c.id}" data-status="${c.status}" data-state="${c.state}"><td data-label="거래처"><a href="/account-changes/${c.id}">${esc(c.partner_name)}</a></td>
<td data-label="온 연락">${dayText(c.came_on, year)} ${CAME_BY[c.came_by]}</td><td data-label="새 계좌 뒤 네 자리">${c.tail}</td><td data-label="지금">${stateTag(c)}${STATUS[c.status]}</td><td data-label="적은 사람">${person(c.creator, c.creator_title)}</td></tr>`;
    res.send(layout(req, {
      title: '계좌 변경 확인', active: 'account-changes',
      body: `<div class="bar"><h1>계좌 변경 확인</h1><a class="btn" href="/account-changes/new">온 연락 적기</a></div>
<p class="notice">계좌가 바뀌었다는 연락이 오면 적어 두고, 전부터 알던 연락처로 물어봅니다. <b>${DONT_ASK_THERE}.</b></p>
<div class="row tabs">${tabs}</div>
${changes.length ? `<table class="cards"><thead><tr><th>거래처</th><th>온 연락</th><th>새 계좌 뒤 네 자리</th><th>지금</th><th>적은 사람</th></tr></thead><tbody>
${changes.map(row).join('\n')}
</tbody></table>` : `<div class="card"><p class="meta">${box === 'todo' ? '확인할 것이 없습니다.' : '적은 것이 없습니다.'}</p></div>`}
<p class="meta">${LIMITS}</p>`,
    }));
  });

  // ── 새로 적기 ─────────────────────────────────
  async function newPage(req, values, { error = '', fresh = false } = {}) {
    const { today, partners } = await loadNewChange(pool);
    const key = !fresh && isKey(values.submit_key) ? values.submit_key : crypto.randomUUID();
    const choice = (p) => `<option value="${p.id}"${String(p.id) === values.partner_id ? ' selected' : ''}>${esc(p.name)}${p.stopped_at ? ' - 사용 중지' : ''}${p.open_changes ? ` (안 끝난 요청 ${p.open_changes}건)` : ''}</option>`;
    return layout(req, {
      title: '온 연락 적기', active: 'account-changes',
      body: `<p class="error"><b>${DONT_ASK_THERE}</b></p>
<p class="meta"><a href="/account-changes">계좌 변경 확인</a></p><h1>계좌가 바뀌었다는 연락 적기</h1>
${errorLine(error)}
<form class="card" method="post" action="/account-changes">${csrfField(req)}<input type="hidden" name="submit_key" value="${key}" autocomplete="off">
<label>거래처 <small>(사는 곳)</small> <select name="partner_id" required><option value="">골라 주세요</option>${partners.map(choice).join('')}</select></label>
<label>어떻게 왔는지 <select name="came_by" required><option value="">골라 주세요</option>${options(CAME_BY, values.came_by)}</select></label>
<label>언제 왔는지 <input type="date" name="came_on" value="${esc(values.came_on)}" max="${today}" required></label>
<label>새 계좌의 뒤 네 자리 <small>(숫자 4개만)</small> <input name="tail" value="${esc(values.tail)}" inputmode="numeric" pattern="[0-9]{4}" maxlength="4" autocomplete="off" required></label>
<label>한 줄 <small>(없어도 됩니다. ${NOTE_MAX}자까지)</small> <input name="note" value="${esc(values.note)}" maxlength="${NOTE_MAX}" autocomplete="off"></label>
<p class="meta">계좌 번호 전체와 전화번호는 적지 마세요. 적은 것은 고칠 수 없습니다. 틀렸으면 그만두고 새로 적습니다.</p>
<button class="primary">적기</button></form>
<p class="meta">${KNOWN_WHERE} ${LIMITS}</p>`,
    });
  }

  // /account-changes/:id 보다 먼저 와야 new 를 번호로 읽지 않는다
  r.get('/account-changes/new', async (req, res) => {
    if (!canSeeAccountChanges(req.user)) return refuse(req, res, 'account_change.create');
    res.send(await newPage(req, pick({}, NEW_FIELDS)));
  });

  r.post('/account-changes', async (req, res) => {
    const values = pick(req.body, NEW_FIELDS);
    let id;
    try {
      id = await createAccountChange(pool, { values, req });
    } catch (e) {
      if (!(e instanceof TaskError)) throw e;
      if (e.status === 403) return refuse(req, res, 'account_change.create');
      return res.status(e.status).send(await newPage(req, values, { error: e.message, fresh: e.fresh }));
    }
    res.redirect(`/account-changes/${id}`);
  });

  // ── 하나 ──────────────────────────────────────
  // failed 는 방금 하지 못한 일 { kind: 'checks'|'done'|'cancel', values, error }. 적던 것을 돌려준다.
  function changePage(req, { today, change: c, asked, others }, failed = null) {
    const year = today.slice(0, 4);
    const open = c.status === 'open';
    const typed = (kind) => (failed?.kind === kind ? failed.values : {});
    const form = (kind, inner) => `<form method="post" action="/account-changes/${c.id}/${kind}">${csrfField(req)}<input type="hidden" name="rev" value="${c.rev}" autocomplete="off">${inner}</form>`;
    const line = (x) => `<li data-via="${x.via}" data-result="${x.result}"><b>${VIAS[x.via]}</b>로 물음: <b>${RESULTS[x.result]}</b> <span class="meta">${person(x.checker, x.checker_title)} · ${whenText(x.created_at, year)}</span><p>${esc(x.note)}</p>${x.via === 'given' ? `<p class="notice">${NOT_A_CHECK}</p>` : ''}</li>`;
    const lost = failed && !open ? failed.values.note || failed.values.reason : '';   // 그사이에 닫혀 칸이 없으면 적던 것만이라도 돌려준다

    const checkForm = () => `<section class="card"><h2>물어본 것 적기</h2><p><b>${DONT_ASK_THERE}.</b> ${KNOWN_WHERE} 뒤 네 자리는 먼저 불러 주지 말고 거래처가 말하게 하세요.</p>
${form('checks', `<label>어떤 연락처로 물었는지 <select name="via" required><option value="">골라 주세요</option>${options(VIAS, typed('checks').via)}</select></label>
<label>뭐라고 했는지 <small>(맞다고 함은 새 계좌의 뒤 네 자리까지 말했을 때만)</small> <select name="result" required><option value="">골라 주세요</option>${options(RESULTS, typed('checks').result)}</select></label>
<label>누구에게 물었는지 <small>(${NOTE_MAX}자까지. 전화번호는 적지 마세요)</small> <input name="note" value="${esc(typed('checks').note)}" maxlength="${NOTE_MAX}" autocomplete="off" required></label>
<p class="meta">적은 것은 고치거나 지울 수 없습니다. 틀렸으면 하나 더 적습니다. 전부터 알던 연락처에서 그런 적 없다고 한 것은 뒤에 맞다고 해도 풀리지 않습니다.</p><button class="primary">적기</button>`)}</section>`;
    const doneForm = () => `<section class="card"><h2>끝내기</h2><p class="meta">끝내면 확인을 더 적을 수 없습니다.</p>${form('done', '<button class="primary">끝냄</button>')}</section>`;
    const cancelForm = () => `<details class="card"${failed?.kind === 'cancel' ? ' open' : ''}><summary>그만두기</summary>
${form('cancel', `<label>까닭 <small>(${REASON_MAX}자까지)</small> <input name="reason" value="${esc(typed('cancel').reason)}" maxlength="${REASON_MAX}" autocomplete="off" required></label><p class="meta">필요 없어졌을 때만 누릅니다. 되돌릴 수 없습니다.</p><button class="danger">그만둠</button>`)}</details>`;

    return layout(req, {
      title: '계좌 변경 확인', active: 'account-changes',
      body: `${c.state === 'denied' ? `<p class="error" role="alert"><b>${STOP}</b></p>` : ''}
<p class="what" data-state="${c.state}">${SENTENCES[c.state](c, asked)}</p>
<p class="meta"><a href="/account-changes">계좌 변경 확인</a></p>
<h1>${esc(c.partner_name)} ${stateTag(c)}${STATUS[c.status]}</h1>
${errorLine(failed?.error)}
${lost ? `<div class="card"><p class="meta">저장되지 않은, 적던 것입니다.</p><p class="post-body">${esc(lost)}</p></div>` : ''}
${open && others.length ? `<p class="notice">이 거래처에 안 끝난 요청이 더 있습니다: ${others.map((o) => `<a href="/account-changes/${o.id}">${dayText(o.came_on, year)}에 온 연락</a>`).join(', ')}</p>` : ''}
<section class="card"><dl class="fields"><dt>온 연락</dt><dd>${dayText(c.came_on, year)} ${CAME_BY[c.came_by]}</dd><dt>새 계좌의 뒤 네 자리</dt><dd><b>${c.tail}</b></dd>
${c.note ? `<dt>한 줄</dt><dd>${esc(c.note)}</dd>` : ''}<dt>적은 사람</dt><dd>${person(c.creator, c.creator_title)} <span class="meta">${whenText(c.created_at, year)}</span></dd>
${open ? '' : `<dt>${c.status === 'done' ? '끝낸' : '그만둔'} 사람</dt><dd>${person(c.closer, c.closer_title)} <span class="meta">${whenText(c.closed_at, year)}</span></dd>`}${c.cancel_reason ? `<dt>그만둔 까닭</dt><dd>${esc(c.cancel_reason)}</dd>` : ''}</dl></section>
<h2>물어본 기록</h2>
${asked.length ? `<ul class="card own logs">${asked.map(line).join('\n')}</ul>` : '<div class="card"><p class="meta">아직 물어본 기록이 없습니다.</p></div>'}
${open ? [checkForm(), c.state === 'verified' ? doneForm() : '', cancelForm()].filter(Boolean).join('\n')
    : '<p class="meta">닫은 것이라 더 적을 수 없습니다. 나중에 거래처가 그런 적 없다고 하면 <a href="/account-changes/new">새로 적고</a> 거기에 남겨 주세요.</p>'}
<p class="notice">${LIMITS}</p>`,
    });
  }

  r.get('/account-changes/:id', async (req, res) => {
    const { found, hidden } = await loadAccountChange(pool, req.user, req.params.id);
    if (hidden) await denied(req, 'account_change.read', req.params.id);
    if (!found) return notFound(req, res);
    res.send(changePage(req, found));
  });

  const onChange = (kind, { action, fields, work }) => r.post(`/account-changes/:id/${kind}`, async (req, res) => {
    const { id } = req.params;
    const values = pick(req.body, ['rev', ...fields]);
    try {
      await work(pool, { id, values, req });
    } catch (e) {
      if (!(e instanceof TaskError)) throw e;
      if (e.hidden) await denied(req, action, id);
      const { found } = e.status === 404 ? { found: null } : await loadAccountChange(pool, req.user, id);
      if (!found) return notFound(req, res);
      return res.status(e.status).send(changePage(req, found, { kind, values, error: e.message }));
    }
    res.redirect(`/account-changes/${Number(id)}`);
  });
  onChange('checks', { action: 'account_change.check', fields: ['via', 'result', 'note'], work: addCheck });
  onChange('done', { action: 'account_change.close', fields: [], work: finishAccountChange });
  onChange('cancel', { action: 'account_change.close', fields: ['reason'], work: cancelAccountChange });

  return r;
}
