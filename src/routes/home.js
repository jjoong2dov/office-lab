import express from 'express';
import { checkPassword, createSession, destroySession, requireLogin } from '../auth.js';
import { withTransaction } from '../db.js';
import { employed } from '../employed.js';
import { record } from '../audit.js';
import { canSeeOverview } from '../overview.js';
import { layout, esc } from '../views.js';
import { loginPage, keptFrom } from '../login-page.js';
import { PAUSED_MESSAGE, countWrong, dropOldPauses, isPaused, pauseKey } from '../login-pauses.js';
import { safeNext } from '../safe-next.js';
import { loadTodos, sourceKey, sourcesFor } from '../todos.js';
import { dayText } from './tasks.js';

const SHOWN_MAX = 20;   // 할 일을 몇 줄까지 보이나. 나머지는 건수만 적는다
const seoulDay = (at) => new Date(at).toLocaleDateString('sv-SE', { timeZone: 'Asia/Seoul' });   // 'YYYY-MM-DD'
const objectMark = (word) => ((word.charCodeAt(word.length - 1) - 0xac00) % 28 === 0 ? '를' : '을');   // 받침이 없으면 '를'

export function homeRoutes(pool) {
  const r = express.Router();

  r.get('/login', (req, res) => {
    if (req.user) return res.redirect(safeNext(req.query.next));
    res.send(loginPage(req, { next: req.query.next, reset: req.query.reset === '1' }));
  });

  r.post('/login', async (req, res) => {
    const { next, kept_action: action, kept_note: note } = req.body || {};
    const [username, password] = ['username', 'password'].map((k) => (typeof req.body?.[k] === 'string' ? req.body[k] : ''));
    const outcome = await tryLogin(req, res, username, password);
    if (outcome === 'ok') return res.redirect(safeNext(next));
    const [status, error] = outcome === 'paused' ? [429, PAUSED_MESSAGE] : [401, '아이디 또는 비밀번호가 맞지 않습니다.'];
    res.status(status).send(loginPage(req, { error, username, next, kept: keptFrom(action, note) }));
  });

  // 'ok'(세션을 만들었다), 'wrong', 'paused'(여러 번 틀려 멈춤. 60편). 있는 아이디인지는 답으로도 걸리는 시간으로도 알리지 않는다.
  async function tryLogin(req, res, username, password) {
    // 실패 기록에는 누구인지 남기지 않는다 (적어 넣은 아이디도, 그 아이디가 실제로 있는지도).
    const failed = (db) => record(db, req, { action: 'login.fail', result: 'denied', actorId: null });
    const key = await pauseKey(pool, username);
    if (await isPaused(pool, key)) {   // 멈춘 동안에는 비밀번호를 견주지 않는다. 맞는지 틀리는지 짐작할 것이 없다
      await failed(pool);
      return 'paused';
    }
    const { rows: [user] } = username.includes('\0') ? { rows: [] } : await pool.query(   // \0 은 DB 가 받지 못하는 글자
      `SELECT u.id, u.password_hash, ${employed('u')} AS employed FROM users u WHERE u.username = $1`, [username]);
    // 퇴사한 사람과 첫날 전인 사람은 비밀번호가 맞아도 들여보내지 않는다. 응답은 비밀번호가 틀렸을 때와 같다 (어느 쪽인지 알려 주지 않는다).
    let outcome = await checkPassword(password, user?.password_hash) && user.employed ? 'ok' : 'wrong';
    if (outcome === 'ok') {
      // 세션을 만드는 것과 기록을 한 트랜잭션에 넣는다. 아직 req.user 가 없으므로 누구인지는 직접 준다.
      // 확인하는 사이에 비밀번호가 바뀌었으면 들여보내지 않는다 (59편). 줄을 잠그므로, 로그인을 모두 끊을 때 옛 비밀번호로 막 생기던 세션이 빠져나가지 않는다.
      // 확인하는 사이에 멈췄어도 들여보내지 않는다 (60편). 한꺼번에 많이 보내도 5번을 넘겨 맞혀 볼 수 없다.
      outcome = await withTransaction(pool, async (client) => {
        const { rowCount } = await client.query(
          'SELECT 1 FROM users WHERE id = $1 AND password_hash = $2 FOR SHARE', [user.id, user.password_hash]);
        if (rowCount === 0) return 'wrong';
        if (await isPaused(client, key, { lock: true })) {
          await failed(client);
          return 'paused';
        }
        await createSession(client, req, res, user.id);
        await record(client, req, { action: 'login.ok', resourceType: 'user', resourceId: user.id, result: 'ok', actorId: user.id });
        return 'ok';
      });
    }
    if (outcome !== 'wrong') return outcome;
    await dropOldPauses(pool);
    return withTransaction(pool, async (client) => {
      const counted = await countWrong(client, key);
      await failed(client);
      if (counted === 'started') await record(client, req, { action: 'login.pause', actorId: null });
      return counted === 'counted' ? 'wrong' : 'paused';
    });
  }

  r.post('/logout', async (req, res) => {
    await destroySession(pool, req, res);
    res.redirect('/login');
  });

  r.get('/', requireLogin, async (req, res) => {
    // 소속 이력: 최근 것이 위로. 종료일(ends_on)은 그 부서에 더는 속하지 않는 첫날이다. 날짜는 DB 에서 글자로 받아 시간대에 흔들리지 않게 한다.
    const { rows: history } = await pool.query(
      `SELECT d.name AS department_name, a.title,
              to_char(a.starts_on, 'YYYY-MM-DD') AS starts_on, to_char(a.ends_on, 'YYYY-MM-DD') AS ends_on
         FROM org_assignments a JOIN departments d ON d.id = a.department_id
        WHERE a.user_id = $1
        ORDER BY a.starts_on DESC, a.id DESC`, [req.user.id]);
    const { items, failed } = await loadTodos(pool, req.user, { off: req.featuresOff });
    res.send(layout(req, {
      title: '홈', active: 'home',
      body: `<h1>홈</h1>
<p class="lead">${esc(req.user.displayName)} ${esc(req.user.title)}님, 안녕하세요.</p>
${todoSection(req.user, items, failed, req.featuresOff)}
${canSeeOverview(req.user) ? '<p><a class="btn" href="/overview">한눈에 보기</a></p>' : ''}
<details class="card"><summary>내 정보</summary>
<dl><dt>아이디</dt><dd>${esc(req.user.username)}</dd><dt>소속</dt><dd>${esc(req.user.departmentName)}</dd><dt>직급</dt><dd>${esc(req.user.title)}</dd></dl>
<p><a href="/me/password">내 비밀번호 바꾸기</a> · <a href="/me/sessions">내 로그인</a></p></details>
<details class="card"><summary>소속 이력</summary>
<table><thead><tr><th>부서</th><th>직급</th><th>시작일</th><th>종료일 <small>(이날부터 다른 소속)</small></th></tr></thead><tbody>
${history.map((a) => `<tr><td>${esc(a.department_name)}</td><td>${esc(a.title)}</td><td>${esc(a.starts_on)}</td>
<td>${a.ends_on === null ? '<span class="tag">현재</span>' : esc(a.ends_on)}</td></tr>`).join('\n')}
</tbody></table></details>`,
    }));
  });

  return r;
}

// 할 일 (57편). 무엇이 할 일이고 어떤 순서인지는 todos.js 가 정한다. 여기에는 끝냄 버튼이 없다. 끝난 것은 원래 화면이 정한다.
function todoSection(user, items, failed, off) {
  const sources = sourcesFor(user, undefined, off);
  const counts = sources.map(sourceKey).filter((key) => !failed.includes(key)).map((key) => `${key}:${items.filter((t) => t.source === key).length}`);
  const labels = Object.fromEntries(sources.map((s) => [sourceKey(s), s.label]));
  const year = seoulDay(new Date()).slice(0, 4);
  const when = (t) => (t.due === null ? `${dayText(seoulDay(t.since), year)}부터`
    : `${dayText(t.due, year)}까지${t.late ? ' <span class="tag red">기한 지남</span>' : ''}`);
  const row = (t) => `<li data-todo="${t.kind}-${t.id}" data-late="${t.late ? 1 : 0}"><span class="tag gray">${labels[t.source]}</span> <a href="${t.href}">${esc(t.title)}</a> <b>${esc(t.action)}</b>
<p class="meta">${when(t)}${t.waiting ? ` · ${esc(t.waiting)} 님이 기다립니다` : ''}</p></li>`;
  const failure = (s) => `<p class="error" data-failed="${sourceKey(s)}">${s.label}${objectMark(s.label)} 불러오지 못했습니다. <a href="${s.href}">${s.label} 화면</a>에서 확인해 주세요.</p>`;
  const list = items.length ? `<ol class="todos">
${items.slice(0, SHOWN_MAX).map(row).join('\n')}
</ol>` : `<p>${failed.length ? '불러온 것 가운데에는 할 일이 없습니다.' : '지금 할 일이 없습니다.'}</p>`;
  return `<section class="card" data-todos="${items.length}" data-counts="${counts.join(' ')}"><h2>지금 내가 할 일</h2>
${sources.filter((s) => failed.includes(sourceKey(s))).map(failure).join('\n')}
${list}
${items.length > SHOWN_MAX ? `<p>그 밖에 ${items.length - SHOWN_MAX}건</p>` : ''}
<p class="meta">순서: 기한이 지난 것, 오늘까지인 것, 그 뒤 기한이 이른 것, 기한이 없는 것. 기한이 같거나 없으면 오래 기다린 것이 먼저입니다. 일을 끝내면 저절로 빠집니다.</p>
<p class="meta">모든 할 일이 아닙니다. 모으는 것은 ${sources.length}가지입니다: ${sources.map((s) => `<a href="${s.href}">${s.what}</a>`).join(', ')}.연차, 경비, 근무 확인, 판매 기록 같은 일은 왼쪽 메뉴의 각 화면에서 확인하세요.</p></section>`;
}
