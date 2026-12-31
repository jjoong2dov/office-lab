// 거래처 연락 기록과 연락할 곳의 화면 (66편). 영업팀이 아니면 모두 없는 주소와 같은 404 다.
// 무엇을 볼 수 있고 할 수 있는지는 policy.js 와 partner-logs.js 가 정한다. 여기서는 그것을 그리기만 한다. 볼 수 없는 기록이 있다는 것도 적지 않는다.
// 기록: 바꾼 일은 partner-logs.js 가 남긴다. 거부된 저장(404, 403)은 여기서 denied 로 남긴다. 없는 번호와 화면을 연 것은 남기지 않는다.
import crypto from 'node:crypto';
import express from 'express';
import { requireLogin } from '../auth.js';
import { record } from '../audit.js';
import { findPartner } from '../items.js';
import { isKey } from '../orders.js';
import {
  FOLLOW_REASON_MAX, LOG_BODY_MAX, METHODS, WHAT_MAX, changeOwner, dropFollow, findFollow, listMyFollows, loadPartnerLogs, moveFollow, submitLog,
} from '../partner-logs.js';
import { canChangePartnerOwner, canCloseFollow, canUsePartnerLogs } from '../policy.js';
import { TaskError } from '../tasks.js';
import { layout, esc, fmtDate, csrfField, notFound } from '../views.js';
import { dayText } from './tasks.js';

const LOG_FIELDS = ['submit_key', 'talked_on', 'method', 'body', 'next_on', 'next_what', 'closes'];
const pick = (from, names) => Object.fromEntries(names.map((k) => [k, typeof from?.[k] === 'string' ? from[k] : '']));

const APP_NOTE = '이 앱은 전화를 걸거나 메일을 보내지 않고, 통화를 녹음하지도 않습니다. 알려 주지도 않으므로 앱을 열지 않으면 오늘 연락할 곳을 알 수 없습니다.';
const STATUS = { open: '연락할 것', done: '끝냄', dropped: '연락하지 않기로 함' };
const lateTag = (f) => (f.days_late > 0 ? ` <span class="tag red">늦음 ${f.days_late}일</span>` : f.days_late === 0 ? ' <span class="tag amber">오늘</span>' : '');

export function partnerLogRoutes(pool) {
  const r = express.Router();
  // 두 사람만 보는 메모가 들어 있다. 로그아웃한 뒤 브라우저나 중간 서버에 남지 않게 한다.
  r.use(['/partners/:id/logs', '/partners/:id/owner', '/follow-ups'], requireLogin, (req, res, next) => { res.set('Cache-Control', 'private, no-store'); next(); });

  const denied = (req, action, resourceType, resourceId) => record(pool, req, { action, resourceType, resourceId, result: 'denied' });

  // 볼 수 있으면 거래처를, 아니면 404 로 답하고 null 을 돌려준다. action 은 저장하려던 일이다.
  async function openPartner(req, res, action = null) {
    const partner = await findPartner(pool, req.params.id);
    if (partner && canUsePartnerLogs(req.user)) return partner;
    if (partner && action) await denied(req, action, 'partner', partner.id);
    notFound(req, res);
    return null;
  }

  // failed 는 방금 하지 못한 일 { kind: 'log' | 'owner' | 'move' | 'drop', id(다음 연락의 번호), values, error, fresh }.
  async function page(req, partner, failed = null) {
    const { owner, ownerRev, ownerChoices, today, logs } = await loadPartnerLogs(pool, req.user, partner.id);
    const year = today.slice(0, 4);
    const day = (d) => dayText(d, year);
    const mine = canCloseFollow(req.user, owner);
    const open = logs.filter((l) => l.follow?.status === 'open').map((l) => ({ ...l.follow, log_id: l.id })).sort((a, b) => (a.due < b.due ? -1 : a.due > b.due ? 1 : a.id - b.id));
    const shown = new Set(logs.map((l) => l.id));
    const errorOf = (kind, id) => (failed?.kind === kind && (id === undefined || failed.id === id) ? `<p class="error" role="alert">${esc(failed.error)}</p>` : '');

    // ── 담당 ──
    const ownerForm = !canChangePartnerOwner(req.user, owner) ? '' : `<details${failed?.kind === 'owner' ? ' open' : ''}><summary>${owner ? '담당 바꾸기' : '담당 정하기'}</summary>
<form method="post" action="/partners/${partner.id}/owner">${csrfField(req)}<input type="hidden" name="rev" value="${ownerRev}">
<label>새 담당 <select name="user_id" required><option value="">골라 주세요</option>${ownerChoices.filter((u) => u.id !== owner?.user_id).map((u) => `<option value="${u.id}">${esc(u.display_name)} ${esc(u.title)}</option>`).join('')}</select></label>
<p class="meta">새 담당은 이 거래처의 지난 기록을 모두 보고, 남은 다음 연락도 맡습니다. 앞 담당은 자기가 적은 것만 봅니다.</p>
<button class="primary">바꾸기</button></form></details>`;

    // ── 열린 다음 연락 ──
    const followForm = (f, kind) => {
      const tried = failed?.kind === kind && failed.id === f.id;
      const v = tried ? failed.values : { due_on: '', reason: '' };
      const [title, button, style] = kind === 'move' ? ['미루기', '미루기', 'primary'] : ['연락하지 않기로 함', '연락하지 않기로 함', 'danger'];
      return `<details${tried ? ' open' : ''}><summary>${title}</summary><form method="post" action="/follow-ups/${f.id}/${kind}">${csrfField(req)}<input type="hidden" name="rev" value="${f.rev}">
${kind === 'move' ? `<label>새 날짜 <input type="date" name="due_on" value="${esc(v.due_on)}" min="${today}" required></label>` : ''}
<label>까닭 <input name="reason" value="${esc(v.reason)}" maxlength="${FOLLOW_REASON_MAX}" required></label>
<button class="${style}">${button}</button></form></details>`;
    };
    const openRow = (f) => `<li><b>${day(f.due)}</b>${lateTag(f)} <a href="#log-${f.log_id}">${esc(f.what)}</a>
${errorOf('move', f.id)}${errorOf('drop', f.id)}${mine ? `<div class="row">${followForm(f, 'move')}${followForm(f, 'drop')}</div>` : ''}</li>`;
    // 그 칸이 화면에 없으면(담당이 아니거나 이미 끝났으면) 오류와 적던 까닭을 따로 보여 준다.
    const lost = !['move', 'drop'].includes(failed?.kind) || open.some((f) => f.id === failed.id) ? '' : errorOf(failed.kind);
    const lostText = !lost && mine || !['move', 'drop'].includes(failed?.kind) || failed.values.reason.trim() === '' ? ''
      : `<div class="card"><p class="meta">저장되지 않은, 적던 까닭입니다.</p><p class="post-body">${esc(failed.values.reason)}</p></div>`;

    // ── 적는 칸 ──
    const v = failed?.kind === 'log' ? failed.values : { ...pick({}, LOG_FIELDS), talked_on: today, method: 'phone' };
    const key = !failed?.fresh && isKey(v.submit_key) ? v.submit_key : crypto.randomUUID();
    const closes = !mine || open.length === 0 ? '' : `<label>이 연락으로 끝냄 <select name="closes"><option value="">끝내는 것 없음</option>${open.map((f) => `<option value="${f.id}"${f.id === v.closes ? ' selected' : ''}>${day(f.due)} ${esc(f.what)}</option>`).join('')}</select></label>`;
    const next = owner ? `<label>다음에 연락할 날 <small>(없으면 할 일과 함께 비워 둡니다)</small> <input type="date" name="next_on" value="${esc(v.next_on)}" min="${today}"></label>
<label>무엇을 할지 <input name="next_what" value="${esc(v.next_what)}" maxlength="${WHAT_MAX}"></label>
<p class="meta">다음 연락은 적은 사람이 아니라 지금 담당(${esc(owner.display_name)})의 할 일이 됩니다. 쉬는 날이어도 날짜를 옮기지 않습니다.</p>`
      : `<p class="notice">담당이 없는 거래처입니다. 다음 연락은 담당부터 정한 뒤에 적을 수 있습니다. 연락 기록은 지금도 적을 수 있습니다.</p>${v.next_on || v.next_what ? `<p class="meta">저장되지 않은 다음 연락: ${esc(v.next_on)} ${esc(v.next_what)}</p>` : ''}`;

    // ── 기록 ──
    const followOf = (f) => `<div data-follow="${f.id}" data-status="${f.status}"><b>다음 연락</b> ${day(f.due)} · ${esc(f.what)} ${f.status === 'open' ? lateTag(f) || '<span class="tag">기다림</span>' : `<span class="tag gray">${STATUS[f.status]}</span>`}
${f.moves.map((m) => `<p class="meta">미룸: ${day(m.old_on)} → ${day(m.new_on)} · ${esc(m.reason)} (${esc(m.mover)}, ${esc(fmtDate(m.created_at))})</p>`).join('\n')}
${f.status === 'open' ? '' : `<p class="meta">${f.reason === null ? '' : `까닭: ${esc(f.reason)} · `}${esc(f.closer)} · ${esc(fmtDate(f.closed_at))}${shown.has(f.done_log_id) ? ` · <a href="#log-${f.done_log_id}">끝낸 연락 보기</a>` : ''}</p>`}</div>`;
    const logRow = (l) => `<li data-log="${l.id}" id="log-${l.id}"><b>${day(l.talked_on)}</b> ${METHODS[l.method]} <span class="meta">${esc(l.creator)} 적음 · ${esc(fmtDate(l.created_at))}</span>
<div class="post-body">${esc(l.body)}</div>
${l.follow ? followOf(l.follow) : ''}</li>`;

    return layout(req, {
      title: `${partner.name} 연락 기록`, active: 'partners',
      body: `<p class="meta"><a href="/partners">거래처</a> · <a href="/follow-ups">연락할 곳</a></p>
<h1>${esc(partner.name)} 연락 기록과 다음 연락</h1>
<p class="meta">적은 사람과 이 거래처의 지금 담당만 봅니다. 담당이 바뀌면 새 담당이 지난 기록까지 봅니다. 돈을 언제 준다는 약속은 여기가 아니라 <a href="/partners/${partner.id}/contacts">연락과 약속</a>에 적습니다.</p>
<section class="card">${errorOf('owner')}<p><b>담당</b> ${owner ? esc(owner.display_name) : '<span class="tag amber">담당을 정해 주세요</span>'}</p>
${ownerForm || (owner ? '' : '<p class="meta">담당은 영업팀 부서장이 정합니다.</p>')}</section>
<section class="card"><h2>다음 연락</h2>${lost}${lostText}
${open.length ? `<ul class="own">${open.map(openRow).join('\n')}</ul>${mine ? '' : '<p class="meta">끝내고 미루는 것은 지금 담당만 할 수 있습니다.</p>'}` : '<p class="meta">내가 볼 수 있는 열린 다음 연락이 없습니다.</p>'}</section>
<h2>새로 적기</h2>
<form class="card" method="post" action="/partners/${partner.id}/logs">${csrfField(req)}<input type="hidden" name="submit_key" value="${key}" autocomplete="off">
${errorOf('log')}
<label>연락한 날 <input type="date" name="talked_on" value="${esc(v.talked_on)}" max="${today}" required></label>
<label>방법 <select name="method" required>${Object.entries(METHODS).map(([k, label]) => `<option value="${k}"${k === v.method ? ' selected' : ''}>${label}</option>`).join('')}</select></label>
<label>메모 <textarea class="short" name="body" maxlength="${LOG_BODY_MAX}" required>
${esc(v.body)}</textarea></label>
<p class="notice">전화번호·주민등록번호 같은 것은 적지 마세요. 적은 다음에는 고치거나 지울 수 없습니다. 잘못 적었으면 새로 적습니다.</p>
${closes}${next}
<button class="primary">적기</button></form>
<h2>지난 기록</h2>
${logs.length ? `<ul class="card own logs">${logs.map(logRow).join('\n')}</ul>` : '<div class="card"><p class="meta">내가 볼 수 있는 기록이 없습니다.</p></div>'}
<p class="meta">${APP_NOTE}</p>`,
    });
  }

  r.get('/partners/:id/logs', async (req, res) => {
    const partner = await openPartner(req, res);
    if (partner) res.send(await page(req, partner));
  });

  r.post('/partners/:id/logs', async (req, res) => {
    const partner = await openPartner(req, res, 'partner_log.create');
    if (!partner) return;
    const values = pick(req.body, LOG_FIELDS);
    let savedIn;
    try {
      savedIn = await submitLog(pool, { partnerId: partner.id, values, req });
    } catch (e) {
      if (!(e instanceof TaskError)) throw e;
      if (e.status === 403) await denied(req, 'partner_follow.close', 'partner_follow', e.followId);
      res.status(e.status).send(await page(req, partner, { kind: 'log', values, error: e.message, fresh: e.fresh }));
      return;
    }
    res.redirect(`/partners/${savedIn}/logs`);
  });

  r.post('/partners/:id/owner', async (req, res) => {
    const partner = await openPartner(req, res, 'partner.owner');
    if (!partner) return;
    const values = pick(req.body, ['user_id', 'rev']);
    try {
      await changeOwner(pool, { partnerId: partner.id, values, req });
    } catch (e) {
      if (!(e instanceof TaskError)) throw e;
      if (e.status === 403) await denied(req, 'partner.owner', 'partner', partner.id);
      res.status(e.status).send(await page(req, partner, { kind: 'owner', values, error: e.message }));
      return;
    }
    res.redirect(`/partners/${partner.id}/logs`);
  });

  r.get('/follow-ups', async (req, res) => {
    if (!canUsePartnerLogs(req.user)) return notFound(req, res);
    const later = req.query.box === 'later';
    const all = await listMyFollows(pool, req.user);
    const [due, rest] = [all.filter((f) => f.is_due), all.filter((f) => !f.is_due)];
    const rows = later ? rest : due;
    const year = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Seoul' }).slice(0, 4);
    const tab = (on, href, label, n) => `<a class="btn${on ? '' : ' ghost'}" href="${href}"${on ? ' aria-current="page"' : ''}>${label} ${n}</a>`;
    const row = (f) => `<tr data-follow="${f.id}" data-late="${f.days_late > 0 ? 1 : 0}"><td class="day" data-label="연락할 날">${dayText(f.due, year)}${lateTag(f)}</td><td data-label="거래처">${esc(f.partner)}</td>
<td data-label="무엇을 할지"><a href="/partners/${f.partner_id}/logs#log-${f.log_id}">${esc(f.what)}</a></td><td data-label="지난 연락">${dayText(f.talked_on, year)} ${METHODS[f.method]}</td></tr>`;
    res.send(layout(req, {
      title: '연락할 곳', active: 'follow-ups',
      body: `<h1>연락할 곳</h1>
<p class="lead">내가 담당인 거래처의 다음 연락입니다. 할 일을 누르면 그때 적은 메모가 나옵니다.</p>
<div class="row tabs">${tab(!later, '/follow-ups', '오늘까지', due.length)}${tab(later, '/follow-ups?box=later', '내일부터', rest.length)}</div>
${rows.length ? `<table class="cards"><thead><tr><th>연락할 날</th><th>거래처</th><th>무엇을 할지</th><th>지난 연락</th></tr></thead><tbody>
${rows.map(row).join('\n')}
</tbody></table>` : `<div class="card"><p class="meta">${later ? '내일부터 연락할 곳이 없습니다.' : '오늘까지 연락할 곳이 없습니다.'}</p></div>`}
<p class="meta">날짜가 지나도 저절로 끝나거나 옮겨지지 않습니다. 끝낼 때까지 ‘늦음’ 으로 남습니다. ${APP_NOTE}</p>`,
    }));
  });

  for (const [kind, work] of Object.entries({ move: moveFollow, drop: dropFollow })) {
    r.post(`/follow-ups/:id/${kind}`, async (req, res) => {
      const action = kind === 'move' ? 'partner_follow.move' : 'partner_follow.close';
      const follow = await findFollow(pool, req.params.id);
      if (!follow) return notFound(req, res);
      const refuse = () => denied(req, action, 'partner_follow', follow.id);
      if (!canUsePartnerLogs(req.user)) {
        await refuse();
        return notFound(req, res);
      }
      const values = pick(req.body, ['due_on', 'reason', 'rev']);
      try {
        await work(pool, { follow, values, req });
      } catch (e) {
        if (!(e instanceof TaskError)) throw e;
        if (e.status === 404 || e.status === 403) await refuse();
        if (e.status === 404) return notFound(req, res);
        const partner = await findPartner(pool, follow.partner_id);
        return res.status(e.status).send(await page(req, partner, { kind, id: follow.id, values, error: e.message }));
      }
      res.redirect(`/partners/${follow.partner_id}/logs#log-${follow.log_id}`);
    });
  }

  return r;
}
