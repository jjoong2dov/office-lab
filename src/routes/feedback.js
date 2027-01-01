// 불편 모음 화면 (99편): 묶음의 목록과 하나, 적기, 내가 적은 것, 시스템 관리자의 안 묶은 글.
// 먼저 볼 순서는 feedback.js 가, 누가 무엇을 보고 할 수 있는지는 policy.js 가 정한다. 여기서는 그것을 그리기만 한다.
import crypto from 'node:crypto';
import express from 'express';
import { requireLogin } from '../auth.js';
import { record } from '../audit.js';
import {
  DOING_MAX, KINDS, RANK_TEXT, REASON_MAX, RESULT_MAX, STATUSES, STUCK_MAX, TITLE_MAX,
  blankFeedback, changeTopic, createFeedback, createTopic, listMine, listTopics, loadInbox, loadTopic, screenLabel, topicOf,
} from '../feedback.js';
import { MENU, menuOf } from '../menu.js';
import { loadCounts, markTopicRead } from '../notifications.js';
import { isKey } from '../orders.js';
import { canManageFeedback } from '../policy.js';
import { TaskError } from '../tasks.js';
import { layout, esc, csrfField, fmtDate, notFound } from '../views.js';

const NEW_FIELDS = ['screen', 'doing', 'stuck', 'submit_key'];
const TOPIC_FIELDS = ['screen', 'title', 'submit_key'];
const CHANGE_FIELDS = ['rev', 'feedback_id', 'status', 'result'];
const pick = (from, names) => Object.fromEntries(names.map((k) => [k, typeof from?.[k] === 'string' ? from[k] : '']));
const errorLine = (text) => (text ? `<p class="error" role="alert">${esc(text)}</p>` : '');
const resourceId = (v) => (/^\d{1,15}$/.test(v ?? '') ? v : null);

const TAGS = { open: '', done: '', held: ' amber' };
const statusTag = (t) => `<span class="tag${TAGS[t.status]}">${STATUSES[t.status]}</span>`;
const counted = (t) => `글 ${t.count} · 사람 ${t.people}`;
const KEEP_OUT = '고객 이름과 비밀번호는 적지 마세요.';
const PUBLIC = '재직자 모두가 봅니다. 적은 글이나 사람 이름을 옮겨 적지 마세요.';

const keyField = (values, fresh) => `<input type="hidden" name="submit_key" value="${!fresh && isKey(values?.submit_key) ? values.submit_key : crypto.randomUUID()}" autocomplete="off">`;
const options = (lines, chosen) => lines.map((m) => `<option value="${m.key}"${m.key === chosen ? ' selected' : ''}>${esc(m.label)}</option>`).join('');

// 적은 글의 속. 지운 글에는 까닭이 나온다 (본인과 시스템 관리자만 여기까지 온다).
const postBody = (f) => `<dl><dt>하려던 일</dt><dd class="reason">${esc(f.doing)}</dd><dt>막힌 곳</dt><dd class="reason">${esc(f.stuck)}</dd></dl>
${f.blanked_at ? `<p class="meta">시스템 관리자가 ${fmtDate(f.blanked_at)}에 지웠습니다. 까닭: ${esc(f.blank_reason)}</p>` : ''}`;
const answer = (t) => `<p class="post-body">${esc(t.result)}</p>`;

export function feedbackRoutes(pool) {
  const r = express.Router();
  r.use('/feedback', requireLogin, (req, res, next) => { res.set('Cache-Control', 'private, no-store'); next(); });

  // 시스템 관리자가 아니면 없는 주소와 같은 404. 바꾸려 한 것이면 what(req) 을 denied 로 남긴다.
  const adminOnly = (what = null) => async (req, res, next) => {
    if (canManageFeedback(req.user)) return next();
    if (what) await record(pool, req, { ...what(req), result: 'denied' });
    notFound(req, res);
  };

  // ── 목록 ───────────────────────────────────
  r.get('/feedback', async (req, res) => {
    const { open, closed } = await listTopics(pool);
    const row = (t) => `<tr data-topic="${t.id}" data-status="${t.status}" data-count="${t.count}" data-people="${t.people}"><td data-label="화면">${esc(screenLabel(t.screen))}</td>
<td class="reason" data-label="제목"><a href="/feedback/topics/${t.id}">${esc(t.title)}</a></td><td class="num" data-label="글 수">${t.count}</td><td class="num" data-label="사람 수">${t.people}</td>${
  t.status === 'open' ? '' : `<td class="reason" data-label="답">${statusTag(t)} <span class="meta">${fmtDate(t.closed_at)}</span>${answer(t)}</td>`}</tr>`;
    const table = (topics, more = '') => `<table class="cards"><thead><tr><th>화면</th><th>제목</th><th class="num">글 수</th><th class="num">사람 수</th>${more}</tr></thead><tbody>
${topics.map(row).join('\n')}
</tbody></table>`;
    res.send(layout(req, {
      title: '불편 모음', active: 'feedback',
      body: `<div class="bar"><h1>불편 모음</h1><div class="row">${canManageFeedback(req.user) ? '<a class="btn ghost" href="/feedback/inbox">안 묶은 글</a>' : ''}<a class="btn ghost" href="/feedback/mine">내가 적은 것</a><a class="btn" href="/feedback/new">불편 적기</a></div></div>
<p class="lead">같은 말끼리 사람이 묶은 것입니다. 적은 글과 적은 사람은 본인과 시스템 관리자만 봅니다.</p>
<h2>먼저 볼 것</h2>
<p class="meta">${RANK_TEXT} 먼저 볼 순서이지, 꼭 이 차례로 고친다는 뜻은 아닙니다.</p>
${open.length ? table(open) : '<div class="card"><p class="meta">열린 묶음이 없습니다.</p></div>'}
<h2>끝난 것</h2>
${closed.length ? table(closed, '<th>답</th>') : '<div class="card"><p class="meta">끝난 묶음이 없습니다.</p></div>'}`,
    }));
  });

  // ── 적기 ───────────────────────────────────
  function newPage(req, values, { error = '', fresh = false } = {}) {
    const lines = menuOf(req.user, req.featuresOff);
    return layout(req, {
      title: '불편 적기', active: 'feedback',
      body: `<p class="meta"><a href="/feedback">불편 모음</a></p><h1>불편 적기</h1>
${errorLine(error)}
<p class="notice">${KEEP_OUT} 적은 글은 고치거나 지울 수 없습니다.</p>
<form class="card" method="post" action="/feedback">${csrfField(req)}${keyField(values, fresh)}
<label>어느 화면 <select name="screen" required><option value="">골라 주세요</option>${options(lines, values.screen)}</select></label>
<label>무엇을 하려고 했나요 <small>(${DOING_MAX}자까지)</small> <input name="doing" value="${esc(values.doing)}" maxlength="${DOING_MAX}" autocomplete="off" required></label>
<label>어디서 막혔나요 <small>(${STUCK_MAX}자까지)</small> <input name="stuck" value="${esc(values.stuck)}" maxlength="${STUCK_MAX}" autocomplete="off" required></label>
<p class="meta">나와 시스템 관리자만 봅니다. 어느 화면인지만 저장하고, 보던 것의 번호나 찾던 말은 저장하지 않습니다. 고쳤거나 미뤘으면 알림으로 답이 옵니다.</p>
<button class="primary">적기</button></form>`,
    });
  }

  // 고를 수 없는 화면이 주소로 오면 비워 두고 고르게 한다.
  r.get('/feedback/new', (req, res) => { res.send(newPage(req, pick(req.query, ['screen']))); });

  r.post('/feedback', async (req, res) => {
    const values = pick(req.body, NEW_FIELDS);
    try {
      await createFeedback(pool, { values, req });
    } catch (e) {
      if (!(e instanceof TaskError)) throw e;
      if (e.status === 403) await record(pool, req, { action: 'feedback.create', resourceType: 'feedback', result: 'denied' });
      return res.status(e.status).send(newPage(req, values, { error: e.message, fresh: e.fresh }));
    }
    res.redirect('/feedback/mine');
  });

  // ── 내가 적은 것 ─────────────────────────────
  r.get('/feedback/mine', async (req, res) => {
    const posts = await listMine(pool, req.user.id);
    const state = ({ topic: t }) => {
      if (!t) return '<p class="meta">적혔습니다. 아직 묶지 않았습니다.</p>';
      return `<p>${statusTag(t)} <a href="/feedback/topics/${t.id}">${esc(t.title)}</a> <span class="meta">${counted(t)}</span></p>${t.status === 'open' ? '' : `<blockquote>${answer(t)}</blockquote>`}`;
    };
    res.send(layout(req, {
      title: '내가 적은 불편', active: 'feedback',
      body: `<p class="meta"><a href="/feedback">불편 모음</a></p><div class="bar"><h1>내가 적은 불편</h1><a class="btn" href="/feedback/new">불편 적기</a></div>
${posts.length ? `<ul class="card own logs">${posts.map((f) => `<li data-feedback="${f.id}"><b>${esc(screenLabel(f.screen))}</b> <span class="meta">${fmtDate(f.created_at)}</span>
${postBody(f)}
${state(f)}</li>`).join('\n')}</ul>` : '<div class="card"><p class="meta">적은 것이 없습니다. 쓰던 화면의 맨 아래에서 바로 적을 수 있습니다.</p></div>'}
<p class="meta">끝난 것이 또 불편하면 새로 적어 주세요.</p>`,
    }));
  });

  // ── 지우기 (시스템 관리자) ────────────────────
  // failed 는 방금 하지 못한 일 { kind, id, values, error }. 적던 것을 돌려준다.
  function blankForm(req, f, failed) {
    if (f.blanked_at) return '';
    const back = failed?.kind === 'blank' && Number(failed.id) === f.id ? failed.values : null;
    return `<details${back ? ' open' : ''}><summary>잘못 적힌 글 지우기</summary><form method="post" action="/feedback/${f.id}/blank">${csrfField(req)}
<label>까닭 <small>(${REASON_MAX}자까지. 적은 사람에게도 보입니다. 지울 말을 옮겨 적지 마세요)</small> <input name="reason" value="${esc(back?.reason)}" maxlength="${REASON_MAX}" autocomplete="off" required></label>
<p class="meta">고객 이름이나 비밀번호가 적혔을 때만 씁니다. 두 칸이 (지움) 으로 바뀌고 되돌릴 수 없습니다. 글 수와 사람 수는 그대로입니다.</p><button class="danger">지우기</button></form></details>`;
  }
  const byline = (f) => `<b>${esc(f.actor)} ${esc(f.actor_title)}</b> <span class="meta">${fmtDate(f.created_at)}</span>`;

  // ── 안 묶은 글 (시스템 관리자) ─────────────────
  // made 는 못 만든 묶음의 { values, error, fresh }.
  async function inboxPage(req, { failed = null, made = null } = {}) {
    const groups = await loadInbox(pool);
    const waiting = groups.map((g) => g.screen);
    const first = MENU.filter((m) => waiting.includes(m.key));
    const rest = MENU.filter((m) => !waiting.includes(m.key));
    // 단추마다 그 묶음의 주소와 rev 를 갖는다. 스크립트 없이도 고른 묶음으로 간다.
    const into = (f, topics) => (topics.length ? `<form class="row" method="post">${csrfField(req)}<input type="hidden" name="feedback_id" value="${f.id}" autocomplete="off"><span>묶음에 넣기:</span>
${topics.map((t) => `<button class="btn ghost" formaction="/feedback/topics/${t.id}/add" name="rev" value="${t.rev}">${esc(t.title)}</button>`).join('\n')}</form>` : '<p class="meta">이 화면에는 열린 묶음이 없습니다. 아래에서 먼저 만들어 주세요.</p>');
    const group = (g) => `<section class="card" id="screen-${g.screen}"><h2>${esc(screenLabel(g.screen))} <span class="count">${g.posts.length}건</span></h2>
<ul class="own logs">${g.posts.map((f) => `<li data-feedback="${f.id}">${byline(f)}
${postBody(f)}
${into(f, g.topics)}
${blankForm(req, f, failed)}</li>`).join('\n')}</ul></section>`;
    return layout(req, {
      title: '안 묶은 글', active: 'feedback',
      body: `<p class="meta"><a href="/feedback">불편 모음</a></p><h1>안 묶은 글</h1>
<p class="lead">같은 화면에서 같은 일이 막힌 글끼리 묶습니다. 저절로 묶이지 않습니다.</p>
${errorLine(failed?.error ?? made?.error)}
${groups.length ? groups.map(group).join('\n') : '<div class="card"><p class="meta">안 묶은 글이 없습니다.</p></div>'}
<section class="card"><h2>묶음 만들기</h2><form method="post" action="/feedback/topics">${csrfField(req)}${keyField(made?.values, made?.fresh)}
<label>어느 화면 <select name="screen" required><option value="">골라 주세요</option>${first.length ? `<optgroup label="안 묶은 글이 있는 화면">${options(first, made?.values.screen)}</optgroup>` : ''}<optgroup label="다른 화면">${options(rest, made?.values.screen)}</optgroup></select></label>
<label>제목 <small>(${TITLE_MAX}자까지. ${PUBLIC})</small> <input name="title" value="${esc(made?.values.title)}" maxlength="${TITLE_MAX}" autocomplete="off" required></label>
<p class="meta">화면과 제목은 나중에 고칠 수 없습니다.</p><button class="primary">만들기</button></form></section>`,
    });
  }

  r.get('/feedback/inbox', adminOnly(), async (req, res) => { res.send(await inboxPage(req)); });

  r.post('/feedback/topics', adminOnly(() => ({ action: 'feedback.topic', resourceType: 'feedback_topic' })), async (req, res) => {
    const values = pick(req.body, TOPIC_FIELDS);
    let id;
    try {
      id = await createTopic(pool, { values, req });
    } catch (e) {
      if (!(e instanceof TaskError)) throw e;
      if (e.status === 404) return notFound(req, res);
      return res.status(e.status).send(await inboxPage(req, { made: { values, error: e.message, fresh: e.fresh } }));
    }
    res.redirect(`/feedback/topics/${id}`);
  });

  // ── 묶음 하나 ─────────────────────────────────
  function topicPage(req, { topic: t, posts }, failed = null) {
    const admin = canManageFeedback(req.user);
    const open = t.status === 'open';
    const act = (kind, inner) => `<form method="post" action="/feedback/topics/${t.id}/${kind}">${csrfField(req)}<input type="hidden" name="rev" value="${t.rev}" autocomplete="off">${inner}</form>`;
    const back = failed?.kind === 'close' ? failed.values : null;
    const choice = (value, hint) => `<label class="check"><input type="radio" name="status" value="${value}"${back?.status === value ? ' checked' : ''} required> ${STATUSES[value]} <small>(${hint})</small></label>`;
    const closeForm = admin && open ? `<section class="card"><h2>끝내고 답하기</h2>${act('close', `${choice('done', '무엇을 어떻게 바꿨는지 적습니다')}
${choice('held', '왜 미뤘는지 적습니다')}
<label>답 <small>(${RESULT_MAX}자까지. ${PUBLIC})</small> <textarea class="short" name="result" maxlength="${RESULT_MAX}" required>${esc(back?.result)}</textarea></label>
<p class="meta">글을 적은 사람마다 알림이 하나 갑니다. 끝내면 되돌릴 수 없고, 글을 넣거나 뺄 수도 없습니다.</p><button class="primary">끝내기</button>`)}</section>` : '';
    const post = (f) => `<li data-feedback="${f.id}">${admin ? byline(f) : `<span class="meta">${fmtDate(f.created_at)}</span>`}
${postBody(f)}
${admin && open ? act('remove', `<input type="hidden" name="feedback_id" value="${f.id}" autocomplete="off"><button class="btn ghost">이 묶음에서 빼기</button>`) : ''}${admin ? blankForm(req, f, failed) : ''}</li>`;
    const nothing = admin ? '들어 있는 글이 없습니다.' : '이 묶음에 내가 적은 글은 없습니다.';
    return layout(req, {
      title: t.title, active: 'feedback',
      body: `<p class="meta"><a href="/feedback">불편 모음</a>${admin ? ' · <a href="/feedback/inbox">안 묶은 글</a>' : ''}</p>
<h1>${esc(t.title)} ${statusTag(t)}</h1>
<p class="lead">${esc(screenLabel(t.screen))} · ${counted(t)}</p>
${errorLine(failed?.error)}
${back && !open && back.result ? `<div class="card"><p class="meta">저장되지 않은, 적던 것입니다.</p><p class="post-body">${esc(back.result)}</p></div>` : ''}
${open ? '' : `<section class="card"><h2>답</h2>${answer(t)}<p class="meta">${fmtDate(t.closed_at)}에 끝냄. 또 불편하면 <a href="/feedback/new?screen=${esc(t.screen)}">새로 적어 주세요</a>.</p></section>`}
<h2>${admin ? '들어 있는 글' : '내가 적은 글'}</h2>
${posts.length ? `<ul class="card own logs">${posts.map(post).join('\n')}</ul>` : `<div class="card"><p class="meta">${nothing}</p></div>`}
${admin ? '' : '<p class="meta">다른 사람이 적은 글은 보이지 않습니다.</p>'}
${closeForm}`,
    });
  }

  r.get('/feedback/topics/:id', async (req, res) => {
    const found = await loadTopic(pool, req.user, req.params.id);
    if (!found) return notFound(req, res);
    // 이 화면의 위쪽 숫자에도 방금 읽은 것이 빠지게 다시 센다.
    if (await markTopicRead(pool, { userId: req.user.id, topicId: found.topic.id })) Object.assign(req.counts, await loadCounts(pool, req.user.id));
    res.send(topicPage(req, found));
  });

  for (const kind of KINDS) {
    const what = (req) => ({
      action: kind === 'close' ? 'feedback.close' : 'feedback.sort', resourceType: 'feedback_topic', resourceId: resourceId(req.params.id), detail: kind === 'close' ? {} : { kind },
    });
    r.post(`/feedback/topics/:id/${kind}`, adminOnly(what), async (req, res) => {
      const { id } = req.params;
      const values = pick(req.body, CHANGE_FIELDS);
      try {
        await changeTopic(pool, { id, kind, values, req });
      } catch (e) {
        if (!(e instanceof TaskError)) throw e;
        const found = e.status === 404 ? null : await loadTopic(pool, req.user, id);
        if (!found) return notFound(req, res);
        const failed = { kind, id, values, error: e.message };
        // 넣기는 안 묶은 글의 화면에서 누르므로 그 화면으로 답한다
        return res.status(e.status).send(kind === 'add' ? await inboxPage(req, { failed }) : topicPage(req, found, failed));
      }
      res.redirect(`/feedback/topics/${Number(id)}`);
    });
  }

  r.post('/feedback/:id/blank', adminOnly((req) => ({ action: 'feedback.blank', resourceType: 'feedback', resourceId: resourceId(req.params.id) })), async (req, res) => {
    const { id } = req.params;
    const values = pick(req.body, ['reason']);
    try {
      await blankFeedback(pool, { id, values, req });
    } catch (e) {
      if (!(e instanceof TaskError)) throw e;
      if (e.status === 404) return notFound(req, res);
      const failed = { kind: 'blank', id, values, error: e.message };
      const topicId = await topicOf(pool, id);   // 묶인 글은 그 묶음의 화면에서 지운다
      return res.status(e.status).send(topicId === null ? await inboxPage(req, { failed }) : topicPage(req, await loadTopic(pool, req.user, topicId), failed));
    }
    res.redirect('/feedback/inbox');
  });

  return r;
}
