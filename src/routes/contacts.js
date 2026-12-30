// 연락 기록 화면. 적고 보는 것은 받을 돈을 보는 사람(canReadDues). 응답 순서: 403 → 404 → 400. 적으려다 거부된 것은 기록한다.
import express from 'express';
import { requireLogin } from '../auth.js';
import { record } from '../audit.js';
import { CONTACT_METHODS, CONTACT_NOTE_MAX, ContactError, listContacts, livePromises, submitContact } from '../contacts.js';
import { DUE_TOTAL_MAX, dueBoard } from '../dues.js';
import { findPartner } from '../items.js';
import { canReadDues } from '../policy.js';
import { todayInSeoul } from '../stock.js';
import { layout, esc, csrfField, fmtDate, notFound } from '../views.js';

const FIELDS = ['contacted_on', 'method', 'note', 'promise_on', 'promise_amount'];
const STATUS = { kept: ['지킴', ''], late: ['지남', ' red'], waiting: ['기다림', ' amber'] };
const won = (n) => `${BigInt(n).toLocaleString('ko-KR')}원`;

// 살아 있는 약속 한 줄. 받을 돈 화면도 쓴다.
export function promiseText(p) {
  const [label, color] = STATUS[p.status];
  const over = p.status === 'late' ? ` · ${p.days_over}일` : '';
  return `<span data-promise="${p.status}">${p.promise_on}까지 ${won(p.promise_amount)} <span class="tag${color}">${label}${over}</span></span>`;
}

export function contactRoutes(pool) {
  const r = express.Router();
  r.use('/partners/:id/contacts', requireLogin);

  // 볼 수 있으면 거래처를, 아니면 답하고 null 을 돌려준다.
  async function open(req, res) {
    if (!canReadDues(req.user)) {
      if (req.method === 'POST') await record(pool, req, { action: 'contact.create', resourceType: 'contact', result: 'denied' });
      res.status(403).send(layout(req, {
        title: '할 수 없음',
        body: '<div class="empty"><h1>할 수 없습니다</h1><p>연락 기록은 영업팀과 경영지원팀만 적고 볼 수 있습니다.</p><p><a href="/">홈으로</a></p></div>',
      }));
      return null;
    }
    const partner = await findPartner(pool, req.params.id);
    if (!partner) notFound(req, res);
    return partner;
  }

  async function page(req, partner, { values = null, error = '' } = {}) {
    const [contacts, [promise], { partners: [due] }, today] = await Promise.all([
      listContacts(pool, partner.id), livePromises(pool, { partnerId: partner.id }), dueBoard(pool, { partnerId: partner.id }), todayInSeoul(pool)]);
    const v = values ?? { contacted_on: today, method: 'phone', note: '', promise_on: '', promise_amount: '' };
    const options = Object.entries(CONTACT_METHODS).map(([k, label]) => `<option value="${k}"${k === v.method ? ' selected' : ''}>${label}</option>`).join('');
    const promised = (c) => (c.promise_on === null ? '<span class="meta">없음</span>'
      : `${c.promise_on}까지 ${won(c.promise_amount)}${c.id === promise.id ? ' <span class="tag">지금 약속</span>' : ''}`);
    const row = (c) => `<tr data-contact="${c.id}"><td class="day" data-label="연락한 날">${c.contacted_on}</td><td data-label="방법">${CONTACT_METHODS[c.method]}</td><td class="reason" data-label="메모">${esc(c.note)}</td><td data-label="약속">${promised(c)}</td><td data-label="적은 사람">${esc(c.creator)}<br><span class="meta">${fmtDate(c.created_at)}</span></td></tr>`;
    return layout(req, {
      title: `${partner.name} 연락 기록`, active: 'dues',
      body: `<p class="meta"><a href="/dues?partner=${partner.id}">받을 돈</a> · <a href="/partners/${partner.id}/statement">잔액표</a></p>
<h1>${esc(partner.name)} 연락 기록</h1>
<section class="card"><dl class="fields"><dt>지금 약속</dt><dd>${promise ? `${promiseText(promise)}<br><span class="meta">연락한 날(${promise.contacted_on})부터 들어온 돈 ${won(promise.received)}</span>` : '없습니다.'}</dd>
<dt>원래 받을 날로 센 것</dt><dd>${due && due.late > 0n ? `${won(due.late)} <span class="tag red">가장 오래된 것 ${due.daysLate}일 지남</span>` : '받을 날이 지난 돈이 없습니다.'}</dd></dl>
<p class="meta">약속해도 받을 날은 바뀌지 않습니다. 가장 나중에 적은 약속 하나만 셉니다.</p></section>
<h2>새로 적기</h2>
${error ? `<p class="error" role="alert">${esc(error)}</p>` : ''}
<form class="card" method="post" action="/partners/${partner.id}/contacts">${csrfField(req)}
<label>연락한 날 <input type="date" name="contacted_on" value="${esc(v.contacted_on)}" max="${today}" required></label>
<label>방법 <select name="method" required>${options}</select></label>
<label>메모 <input name="note" value="${esc(v.note)}" maxlength="${CONTACT_NOTE_MAX}" required></label>
<label>약속한 날 <small>(약속이 없으면 금액과 함께 비워 둡니다)</small> <input type="date" name="promise_on" value="${esc(v.promise_on)}"></label>
<label>약속한 금액 <small>(원)</small> <input type="number" name="promise_amount" value="${esc(v.promise_amount)}" min="1" max="${DUE_TOTAL_MAX}" step="1"></label>
<p class="meta">적은 다음에는 고치거나 지울 수 없습니다. 틀렸으면 새로 적습니다.</p>
<button class="primary">적기</button></form>
<h2>지난 기록</h2>
${contacts.length === 0 ? '<div class="card"><p class="meta">없습니다.</p></div>' : `<table class="cards"><thead><tr><th>연락한 날</th><th>방법</th><th>메모</th><th>약속</th><th>적은 사람</th></tr></thead><tbody>
${contacts.map(row).join('\n')}
</tbody></table>`}`,
    });
  }

  r.get('/partners/:id/contacts', async (req, res) => {
    const partner = await open(req, res);
    if (partner) res.send(await page(req, partner));
  });

  r.post('/partners/:id/contacts', async (req, res) => {
    const partner = await open(req, res);
    if (!partner) return;
    const values = Object.fromEntries(FIELDS.map((k) => [k, typeof req.body?.[k] === 'string' ? req.body[k] : '']));
    try {
      await submitContact(pool, { partnerId: partner.id, values, req });
    } catch (e) {
      if (!(e instanceof ContactError)) throw e;
      res.status(e.status).send(await page(req, partner, { values, error: e.message }));
      return;
    }
    res.redirect(`/partners/${partner.id}/contacts`);
  });

  return r;
}
