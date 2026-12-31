// 내 로그인 (60편): 어디에 로그인해 있는지 보고, 내 자리에서 끊는다. 자기 것만 보고 자기 것만 끊는다. 담당에게도 예외가 없다.
import express from 'express';
import { IDLE_MINUTES, SESSION_HOURS, clearCookie, endOtherSessions, endSession, listSessions, requireLogin } from '../auth.js';
import { record } from '../audit.js';
import { withTransaction } from '../db.js';
import { UNKNOWN } from '../user-agent.js';
import { layout, esc, csrfField, fmtDate, notFound } from '../views.js';

const NUMBER = /^[1-9]\d{0,14}$/;
const spanText = (minutes) => {
  if (minutes % 1440 === 0) return `${minutes / 1440}일`;
  return minutes % 60 === 0 ? `${minutes / 60}시간` : `${minutes}분`;
};

export function sessionRoutes(pool) {
  const r = express.Router();

  r.get('/me/sessions', requireLogin, async (req, res) => {
    const sessions = await listSessions(pool, req.user.id);
    const row = (s) => {
      const here = s.id === req.sessionId;
      return `<tr data-session="${s.id}" data-here="${here ? 1 : 0}"><td>${esc(s.agent ?? UNKNOWN)}${here ? ' <span class="tag">지금 여기</span>' : ''}</td>
<td>${fmtDate(s.created_at)}</td><td>${fmtDate(s.last_seen_at)}</td>
<td><form method="post" action="/me/sessions/${s.id}/end">${csrfField(req)}<button>끊기</button></form></td></tr>`;
    };
    const others = sessions.some((s) => s.id !== req.sessionId);
    res.set('Cache-Control', 'no-store');
    res.send(layout(req, {
      title: '내 로그인', active: 'people',
      body: `<p class="meta"><a href="/people/me">내 정보</a></p>
<h1>내 로그인</h1>
<p class="notice">끊으면 그 컴퓨터에서 <b>다음에 무엇을 누를 때</b> 로그인 화면이 나옵니다. 이미 떠 있는 화면의 글과 이미 받은 파일은 거둘 수 없습니다.</p>
<div class="wide"><table><thead><tr><th>브라우저 · 운영체제</th><th>언제 로그인했나</th><th>마지막으로 쓴 때</th><th></th></tr></thead><tbody>
${sessions.map(row).join('\n')}
</tbody></table></div>
${others ? `<form method="post" action="/me/sessions/end-others">${csrfField(req)}<button class="primary">여기만 남기고 모두 끊기</button></form>` : '<p>다른 곳에 열려 있는 로그인이 없습니다.</p>'}
<p class="meta">브라우저와 운영체제는 브라우저가 스스로 알려 준 이름이라 틀릴 수 있고, 장소를 뜻하지 않습니다. 마지막으로 쓴 때는 1분쯤 늦게 고쳐질 수 있습니다.</p>
<p class="meta">로그인한 지 ${SESSION_HOURS}시간이 지나거나 마지막으로 쓴 지 ${spanText(IDLE_MINUTES)}이 지나면 저절로 끊깁니다. 모르는 로그인이 있으면 끊고 <a href="/me/password">비밀번호를 바꾸세요</a>.</p>`,
    }));
  });

  r.post('/me/sessions/end-others', requireLogin, async (req, res) => {
    await withTransaction(pool, async (client) => {
      const count = await endOtherSessions(client, req);
      if (count > 0) await record(client, req, { action: 'session.end', detail: { count } });
    });
    res.redirect('/me/sessions');
  });

  r.post('/me/sessions/:id/end', requireLogin, async (req, res) => {
    if (!NUMBER.test(req.params.id)) return notFound(req, res);
    const id = Number(req.params.id);
    const { others } = await withTransaction(pool, async (client) => {
      const ended = await endSession(client, req.user.id, id);
      if (ended.count > 0) await record(client, req, { action: 'session.end', detail: { count: ended.count } });
      return ended;
    });
    if (others) {
      await record(pool, req, { action: 'session.end', result: 'denied', detail: { count: 0 } });
      return notFound(req, res);
    }
    if (id !== req.sessionId) return res.redirect('/me/sessions');
    clearCookie(res);
    res.redirect('/login');
  });

  return r;
}
