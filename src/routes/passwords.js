// 비밀번호 화면 (59편): 인사 담당의 번호 주기, 번호를 받은 사람의 새 비밀번호, 내 비밀번호 바꾸기.
import crypto from 'node:crypto';
import express from 'express';
import { requireLogin } from '../auth.js';
import { record } from '../audit.js';
import {
  CHECKED_HOW, CODE_MINUTES, PASSWORD_MAX, PASSWORD_MIN, PasswordError, WRONG_MAX, changePassword, issueCode, resetPassword,
} from '../passwords.js';
import { findPerson } from '../people.js';
import { canGivePasswordCode, canManagePeople } from '../policy.js';
import { layout, esc, csrfField, fmtDate, notFound } from '../views.js';

const textOf = (v) => (typeof v === 'string' ? v : '');
const errorLine = (error) => (error ? `<p class="error" role="alert">${esc(error)}</p>` : '');
const NOT_SELF = '자기 번호는 스스로 줄 수 없습니다. 다른 인사 담당에게 받으세요. 인사 담당이 한 사람뿐인 회사는 이 규칙을 그대로 쓸 수 없습니다.';
const ISSUER_FIRST = '번호를 준 담당이 본인보다 먼저 그 번호를 쓸 수 있습니다. 앱은 막지 못하고, 누가 언제 번호를 주었는지 기록만 남습니다.';
const RULES = `<p class="meta">${PASSWORD_MIN}자에서 ${PASSWORD_MAX}자까지. 아이디가 들어 있거나 많은 사람이 쓰는 비밀번호는 받지 않습니다. 특수문자를 꼭 넣지 않아도 되고, 띄어쓰기도 됩니다.</p>`;
const NEW_FIELDS = `<label>새 비밀번호 <input name="password" type="password" autocomplete="new-password" required></label>
<label>새 비밀번호 한 번 더 <input name="password2" type="password" autocomplete="new-password" required></label>`;

// 직원 상세(people.js)에 넣는 조각. 인사 담당에게만 부른다. 열쇠는 화면을 그릴 때마다 새로 만든다.
export function passwordCodeSection(req, person) {
  const choices = Object.entries(CHECKED_HOW)
    .map(([key, label]) => `<label class="check"><input type="radio" name="checked_how" value="${key}" required> ${label}</label>`).join('\n');
  const form = `<p class="meta">한 번만 쓰는 번호를 만들어 본인에게 알려 줍니다. 새 비밀번호는 본인이 자기 화면에서 적습니다. ${CODE_MINUTES}분 동안 쓸 수 있고, 새 번호를 주면 앞의 번호는 못 씁니다.</p>
<form method="post" action="/people/${person.id}/password-code">${csrfField(req)}<input type="hidden" name="issue_key" value="${crypto.randomUUID()}" autocomplete="off">
<fieldset class="level"><legend>본인인지 어떻게 확인했나요</legend>
${choices}</fieldset>
<p class="meta">앱이 확인하는 것이 아닙니다. 담당이 확인했다고 적는 것이고, 기록에 남습니다.</p>
<button class="primary">번호 만들기</button></form>
<p class="meta">${ISSUER_FIRST}</p>`;
  let inside = form;
  if (!canGivePasswordCode(req.user, person)) inside = `<p class="notice">${NOT_SELF}</p>`;
  else if (!person.employed) inside = '<p class="meta">재직 중인 사람에게만 줄 수 있습니다.</p>';
  return `<section class="card" data-password-section><h2>비밀번호 번호 주기</h2>
${inside}</section>`;
}

// 로그인하지 않은 사람이 쓰는 화면이라 세션의 CSRF 토큰이 없다. 브라우저가 붙인 머리글이 다른 사이트를 가리키면 막는다. 머리글이 없으면 통과한다.
function fromOtherSite(req) {
  const site = req.headers['sec-fetch-site'];
  if (site !== undefined && site !== 'same-origin' && site !== 'none') return true;
  const { origin } = req.headers;
  if (origin === undefined) return false;
  return !URL.canParse(origin) || new URL(origin).host !== String(req.headers.host).toLowerCase();
}

export function passwordRoutes(pool) {
  const r = express.Router();
  const noStore = (req, res, next) => { res.set('Cache-Control', 'no-store'); next(); };

  // ── 번호 주기 (인사 담당) ─────────────────────────────
  // 보는 순서: 권한(404) → 자기 것(403) → 확인 방법과 열쇠(400·409) → 재직 중(409). 뒤의 둘은 issueCode 가 본다.
  r.post('/people/:id/password-code', requireLogin, noStore, async (req, res) => {
    const person = await findPerson(pool, req.user, req.params.id);
    if (!person) return notFound(req, res);
    const denied = () => record(pool, req, { action: 'password.code', resourceType: 'user', resourceId: person.id, result: 'denied' });
    if (!canManagePeople(req.user)) {
      await denied();
      return notFound(req, res);
    }
    const send = (status, body) => res.status(status).send(layout(req, {
      title: '비밀번호 번호', active: 'people',
      body: `<p class="meta"><a href="/people/${person.id}">${esc(person.display_name)} 직원 정보로</a></p>
<h1>비밀번호 번호</h1>
${body}`,
    }));
    if (!canGivePasswordCode(req.user, person)) {
      await denied();
      return send(403, errorLine(NOT_SELF));
    }
    let made;
    try {
      made = await issueCode(pool, { userId: person.id, checkedHow: textOf(req.body?.checked_how), issueKey: textOf(req.body?.issue_key), req });
    } catch (e) {
      if (!(e instanceof PasswordError)) throw e;
      return send(e.status, errorLine(e.message));
    }
    send(200, `<div class="card" role="status"><p>${esc(person.display_name)} ${esc(person.title)}님에게 줄 번호입니다.</p>
<p class="reset-code"><b data-code>${made.code}</b></p>
<p class="notice">이 화면에서 한 번만 보입니다. 새로 고쳐도 다시 나오지 않습니다.</p>
<p>${fmtDate(made.expiresAt)} 까지 ${CODE_MINUTES}분 동안, 한 번만 쓸 수 있습니다. ${WRONG_MAX}번 틀리면 못 씁니다.</p>
<p>본인은 로그인 화면의 <b>번호를 받았어요</b> 를 눌러 아이디와 이 번호, 새 비밀번호를 적습니다. 새 비밀번호는 묻지도 듣지도 마세요.</p>
<p class="meta">${ISSUER_FIRST}</p></div>`);
  });

  // ── 번호로 새 비밀번호 정하기 (로그인하지 않은 사람) ────────────────
  const resetPage = (req, { error = '', username = '' } = {}) => layout(req, {
    title: '새 비밀번호 정하기',
    body: `<form class="login card" method="post" action="/password">
<h1>새 비밀번호 정하기</h1>
${errorLine(error)}
<p class="meta">인사 담당에게 받은 번호를 적습니다. 번호는 받은 때부터 ${CODE_MINUTES}분 동안, 한 번만 쓸 수 있습니다.</p>
<label>아이디 <input name="username" value="${esc(username)}" autocomplete="username" autocapitalize="none" required></label>
<label>받은 번호 <input name="code" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="ABCDE-FGH23" required></label>
${NEW_FIELDS}
${RULES}
<button class="primary">비밀번호 정하기</button>
<p class="meta">정하면 열려 있던 로그인이 모두 끊깁니다. 번호가 안 되면 인사 담당에게 새 번호를 받으세요. ${ISSUER_FIRST}</p>
<p class="hint"><a href="/login">로그인 화면으로</a></p>
</form>`,
  });

  r.get('/password', noStore, (req, res) => { res.send(resetPage(req)); });

  r.post('/password', noStore, async (req, res) => {
    if (fromOtherSite(req)) {
      return res.status(403).send(layout(req, {
        title: '받을 수 없음',
        body: '<div class="empty"><h1>받을 수 없습니다</h1><p>다른 사이트에서 보낸 요청입니다.</p><p><a href="/password">새 비밀번호 정하기</a></p></div>',
      }));
    }
    const [username, code, password, password2] = ['username', 'code', 'password', 'password2'].map((k) => textOf(req.body?.[k]));
    try {
      await resetPassword(pool, { username, code, password, password2, req });
    } catch (e) {
      if (!(e instanceof PasswordError)) throw e;
      return res.status(e.status).send(resetPage(req, { error: e.message, username }));
    }
    res.redirect('/login?reset=1');
  });

  // ── 내 비밀번호 바꾸기 ──────────────────────────────
  const minePage = (req, { error = '', done = false } = {}) => layout(req, {
    title: '내 비밀번호 바꾸기', active: 'people',
    body: `<p class="meta"><a href="/people/me">내 정보</a></p>
<h1>내 비밀번호 바꾸기</h1>
${done ? '<p class="ok" role="status">비밀번호를 바꿨습니다. 다른 곳에 열려 있던 로그인은 끊었습니다.</p>' : ''}${errorLine(error)}
<form class="card" method="post" action="/me/password">${csrfField(req)}
<label>지금 비밀번호 <input name="current" type="password" autocomplete="current-password" required></label>
${NEW_FIELDS}
${RULES}
<button class="primary">바꾸기</button>
<p class="meta">지금 쓰는 이 로그인만 남고 나머지는 끊깁니다. 지금 비밀번호를 잊었으면 인사 담당에게 번호를 받으세요.</p></form>`,
  });

  r.get('/me/password', requireLogin, noStore, (req, res) => { res.send(minePage(req, { done: req.query.done === '1' })); });

  r.post('/me/password', requireLogin, noStore, async (req, res) => {
    const [current, password, password2] = ['current', 'password', 'password2'].map((k) => textOf(req.body?.[k]));
    try {
      await changePassword(pool, { current, password, password2, req });
    } catch (e) {
      if (!(e instanceof PasswordError)) throw e;
      return res.status(e.status).send(minePage(req, { error: e.message }));
    }
    res.redirect('/me/password?done=1');
  });

  return r;
}
