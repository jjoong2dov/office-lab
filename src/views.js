// 화면은 서버가 문자열로 만든다. 사용자 입력은 반드시 esc() 를 거친다.
import { UNKNOWN } from './menu-counts.js';
import { menuOf } from './menu.js';
import { QUERY_MAX } from './search.js';

export const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export const fmtDate = (d) => new Date(d).toLocaleString('ko-KR', {
  timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
});

// 파일 크기를 읽기 쉽게 (B, KB, MB)
export function fmtSize(bytes) {
  const n = Number(bytes);
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

// 입력을 멈춘 동안 모든 화면의 맨 위에 (63편). 로그인 화면에도 나온다. req.paused 는 pause.js 의 holdWrites 가 넣는다.
const pausedNotice = (p) => (p ? `<p class="notice" data-paused><b>입력을 잠깐 멈췄습니다</b> · ${esc(p.reason)} · ${fmtDate(p.paused_at)}부터. 보는 것은 됩니다.</p>\n` : '');

// 메뉴는 한 벌이다. 좁은 화면에서는 details.menu 가 닫혀 있는 동안 CSS 가 .who 와 .side 를 숨긴다.
// 둘을 details 안에 넣지 않은 것은, 넓은 화면에서 닫힌 details 의 속을 보이게 할 수 없는 브라우저가 있기 때문이다.
// 위쪽의 찾기 칸(54편)은 주소로 보내는 GET 이라 CSRF 토큰을 넣지 않는다. find 는 그 칸에 남겨 둘 말이고, 찾기 화면만 준다.
export function layout(req, { title, active = '', find = '', body }) {
  const u = req.user;
  const shown = (n) => n > 0 || n === UNKNOWN;
  const badge = (m) => (m.count && shown(req.counts?.[m.count]) ? ` <span class="count" data-count="${m.count}">${req.counts[m.count]}</span>` : '');
  const lines = u ? menuOf(u, req.featuresOff) : [];
  const menu = lines.map((m) => `<a class="${m.key === active ? 'on' : ''}" href="${m.href}">${esc(m.label)}${badge(m)}</a>`).join('');
  // 메뉴에 있는 화면의 맨 아래에 (99편). 어느 화면인지만 넘긴다. 보던 주소의 번호나 찾던 말은 넣지 않는다.
  const complain = lines.some((m) => m.key === active) ? `\n<p class="complain no-print"><a href="/feedback/new?screen=${active}">이 화면이 불편해요</a></p>` : '';
  return `<!doctype html>
<html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)} · 예제상사</title><link rel="stylesheet" href="/style.css"></head>
<body>
${pausedNotice(req.paused)}<header class="top">
  <a class="brand" href="/">예제상사 <small>사내 시스템</small></a>
  ${u ? `<form id="find" class="find" method="get" action="/search" role="search"><input type="search" name="q" value="${esc(find)}" maxlength="${QUERY_MAX}" aria-label="게시판, 자료실, 자주 묻는 답에서 찾기" placeholder="게시판·자료실·답"><button>찾기</button></form>
  <nav class="alerts" aria-label="알림과 할 일"><a href="/notifications" title="읽지 않은 알림">알림 <span data-count="unread">${req.counts.unread}</span></a>
    <a href="/approvals?box=todo">결재할 문서 <span data-count="todo">${req.counts.todo}</span></a></nav>
</header>
<details class="menu"><summary>메뉴</summary></details>
<div class="who"><b>${esc(u.displayName)} ${esc(u.title)}</b><span>${esc(u.departmentName)}</span>
  <form method="post" action="/logout"><input type="hidden" name="_csrf" value="${esc(req.csrf)}"><button class="link">로그아웃</button></form></div>` : '</header>'}
<div class="shell">
  ${u ? `<nav class="side">${menu}</nav>` : ''}
  <main>${body}${complain}</main>
</div>
</body></html>`;
}

export const csrfField = (req) => `<input type="hidden" name="_csrf" value="${esc(req.csrf)}">`;

// 없는 것과 볼 수 없는 것을 같은 화면으로 답한다 (있는지 없는지도 알려 주지 않는다).
export function notFound(req, res) {
  res.status(404).send(layout(req, {
    title: '찾을 수 없음',
    body: `<div class="empty"><h1>찾을 수 없습니다</h1><p>문서가 없거나 볼 권한이 없습니다.</p><p><a href="/">홈으로</a></p></div>`,
  }));
}
