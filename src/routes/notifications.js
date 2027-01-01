// 알림함. 늘 로그인한 사람의 알림만 읽고 바꾼다. 받는 사람이나 알림 번호를 고르는 주소는 없다.
// 읽을 수 없게 된 문서는 제목도, 누가 올렸는지도, 지금 어떤 상태인지도 보여 주지 않는다.
import express from 'express';
import { requireLogin } from '../auth.js';
import { PROMISE_ALERT_DAYS, overduePromises } from '../contacts.js';
import { STATUSES } from '../feedback.js';
import { canReadApproval, canDecideStep, canSeeLatePromises, displayTitle, ownsFaq } from '../policy.js';
import { LIST_MAX, listNotifications, markReadUpTo } from '../notifications.js';
import { layout, esc, fmtDate, csrfField } from '../views.js';

const TEXTS = {
  turn: '결재할 차례입니다',
  handed: '멈춰 있던 결재가 나에게 넘어왔습니다',
  approved: '승인이 끝났습니다',
  rejected: '반려됐습니다',
};
const isTask = (n) => n.kind === 'turn' || n.kind === 'handed';
const isMyTurn = (user, n) => canDecideStep(user, n.doc) && n.doc.current_step === n.step_no;

function sentence(user, n) {
  if (n.faq_id !== null) {
    const over = n.faq_status !== 'live' || !ownsFaq(user, { owner_id: n.faq_owner_id });
    return `<a href="/faqs/${n.faq_id}">자주 묻는 답 "${esc(n.faq_question)}" — 맡은 사람이 됐습니다</a>${over ? ' <span class="tag gray">지금은 할 일이 아닙니다</span>' : ''}`;
  }
  if (n.topic_id !== null) return `<a href="/feedback/topics/${n.topic_id}">내가 적은 불편 "${esc(n.topic_title)}" — ${STATUSES[n.topic_status]}. 답이 왔습니다</a>`;
  if (!canReadApproval(user, n.doc)) return '지금은 볼 수 없는 문서';
  const who = isTask(n) ? `${esc(n.doc.requester_name)}님의` : '내가 올린';
  const done = isTask(n) && !isMyTurn(user, n) ? ' <span class="tag gray">지금은 할 일이 아닙니다</span>' : '';
  return `<a href="/approvals/${n.doc_id}">${who} "${esc(displayTitle(user, n.doc))}" — ${TEXTS[n.kind]}</a>${done}`;
}

export function notificationRoutes(pool) {
  const r = express.Router();
  r.use('/notifications', requireLogin);

  r.get('/notifications', async (req, res) => {
    const notes = await listNotifications(pool, req.user);
    // 약속이 지난 거래처는 저장한 알림이 아니라 열 때마다 센다. 읽음이 없고 위쪽의 숫자에도 들어가지 않는다.
    const late = canSeeLatePromises(req.user) ? await overduePromises(pool) : [];
    const lateRow = (p) => `<li data-late-promise="${p.partner_id}"><span class="tag red">약속 지남</span> <a href="/partners/${p.partner_id}/contacts">${esc(p.partner)} — ${p.promise_on}까지 ${BigInt(p.promise_amount).toLocaleString('ko-KR')}원, ${p.days_over}일 지났습니다</a>
<div class="meta">약속한 날에서 ${PROMISE_ALERT_DAYS}일이 넘게 지났습니다. 돈이 들어오거나 새로 약속하면 빠집니다.</div></li>`;
    const row = (n) => `<li data-note="${n.id}" data-kind="${n.kind}"${n.unread ? ' data-unread' : ''}>${n.unread ? '<span class="tag">새 알림</span> ' : ''}${sentence(req.user, n)}
<div class="meta">${esc(fmtDate(n.created_at))}</div></li>`;
    // 새것부터이므로 맨 앞이 화면에 보인 가장 큰 번호다.
    const readAll = notes.length && req.counts.unread > 0 ? `<form class="inline" method="post" action="/notifications/read-all">${csrfField(req)}
<input type="hidden" name="upto" value="${notes[0].id}"><button class="btn ghost">모두 읽음</button></form>` : '';
    res.send(layout(req, {
      title: '알림',
      body: `<div class="bar"><h1>알림</h1>${readAll}</div>
<p class="lead">최근 ${LIST_MAX}개까지 보여 줍니다. 알림을 읽어도 결재할 문서는 줄지 않습니다. 할 일은 <a href="/approvals?box=todo">결재할 문서</a>에서 확인하세요.</p>
${late.length + notes.length ? `<ul class="notes">${[...late.map(lateRow), ...notes.map(row)].join('\n')}</ul>` : '<div class="card"><p class="meta">알림이 없습니다.</p></div>'}`,
    }));
  });

  r.post('/notifications/read-all', async (req, res) => {
    const upto = req.body?.upto;
    if (typeof upto !== 'string' || !/^\d{1,15}$/.test(upto)) {
      return res.status(400).send(layout(req, {
        title: '읽음으로 바꿀 수 없음',
        body: '<div class="empty"><h1>읽음으로 바꿀 수 없습니다</h1><p>어디까지 읽었는지 알 수 없습니다. 알림함을 다시 열어 주세요.</p><p><a href="/notifications">알림함으로</a></p></div>',
      }));
    }
    await markReadUpTo(pool, { userId: req.user.id, upto });
    res.redirect('/notifications');
  });

  return r;
}
