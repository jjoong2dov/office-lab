// 로그인 화면. 로그인 경로(routes/home.js)와, 로그인이 끊긴 채 누른 승인·반려(auth.js 의 requireLogin)가 같이 쓴다.
import { layout, esc } from './views.js';
import { safeNext } from './safe-next.js';

const ACTION_NAMES = { approve: '승인', reject: '반려' };

// 처리하지 못한 승인·반려. 모르는 값이면 null.
// 적던 글은 POST 본문으로만 오간다. 주소에는 넣지 않는다 (주소는 기록에 남기 쉽다).
export function keptFrom(action, note) {
  if (typeof action !== 'string' || !Object.hasOwn(ACTION_NAMES, action)) return null;
  return { action, note: typeof note === 'string' ? note : '' };
}

// kept 가 있으면 처리되지 않았다는 것과 적던 글을 보여 준다. 비밀번호를 틀려도 사라지지 않게 숨은 칸으로 같이 보낸다.
export function loginPage(req, { error = '', username = '', next = '/', kept = null } = {}) {
  const to = safeNext(next);
  const name = kept && ACTION_NAMES[kept.action];
  const written = kept?.note ? `<p>적던 ${kept.action === 'reject' ? '반려 이유' : '의견'}입니다. 저장되지 않았으니 로그인하기 전에 복사해 두세요.</p>
<textarea readonly aria-label="적던 글">
${esc(kept.note)}</textarea>` : '';
  const notice = kept ? `<div class="notice"><p><b>아직 처리되지 않았습니다.</b> 로그인이 끊겨 ${name}하지 않았습니다. 다시 로그인하면 그 문서로 돌아갑니다. ${name}은 문서에서 다시 눌러야 합니다.</p>
${written}</div>
<input type="hidden" name="kept_action" value="${esc(kept.action)}"><input type="hidden" name="kept_note" value="${esc(kept.note)}">` : '';
  return layout(req, {
    title: '로그인',
    body: `<form class="login card" method="post" action="/login">
<h1>로그인</h1>
${notice}
${error ? `<p class="error">${esc(error)}</p>` : ''}
${to === '/' ? '' : `<input type="hidden" name="next" value="${esc(to)}">`}
<label>아이디 <input name="username" value="${esc(username)}"${kept ? '' : ' autofocus'} required></label>
<label>비밀번호 <input name="password" type="password" required></label>
<button class="primary">로그인</button>
<p class="hint">예제 계정: kim, lee, park, jung, choi, han · 비밀번호 pass1234</p>
</form>`,
  });
}
