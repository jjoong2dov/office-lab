// 공지 확인의 주소 (50편). 모두 /posts/<번호>/notice 아래에 있고, 글을 찾고 그리는 일은 boards.js 의 것을 같이 쓴다.
// 순서: 로그인 → 글을 볼 수 있나(404) → 공지인가(404) → 이 일을 할 사람인가(403) → 입력(400)과 버전(409).
import express from 'express';
import { requireLogin } from '../auth.js';
import { record } from '../audit.js';
import { NoticeError, ackNotice, loadNotice, loadPeople, openNotice, reviseNotice } from '../notices.js';
import { canManageNotice, canOpenNotice } from '../policy.js';
import { layout, esc, notFound } from '../views.js';
import { findPost, sendPost } from './boards.js';
import { peopleBody } from './notice-views.js';

const textOf = (v) => (typeof v === 'string' ? v : '');

export function noticeRoutes(pool) {
  const r = express.Router();

  const refuse = (req, res, status, message) => res.status(status).send(layout(req, {
    title: '공지 확인', active: 'boards',
    body: `<h1>공지 확인</h1>
<p class="error">${esc(message)}</p>
<p><a class="btn ghost" href="/posts/${req.post.id}">글로 돌아가기</a></p>`,
  }));

  // 할 수 없는 사람의 403. action 이 있으면 거부로 기록한다.
  async function forbid(req, res, action, message) {
    if (action) await record(pool, req, { action, resourceType: 'post', resourceId: req.post.id, result: 'denied' });
    return refuse(req, res, 403, message);
  }

  // 볼 수 있는 글을 찾아 req.post 에 둔다. 없거나 볼 수 없으면 같은 404 다.
  const withPost = (action) => async (req, res, next) => {
    req.post = await findPost(pool, req, req.params.id, action);
    return req.post ? next() : notFound(req, res);
  };
  // 공지까지 찾는다. 공지가 아닌 글도 404 다.
  const withNotice = (action) => [requireLogin, withPost(action), async (req, res, next) => {
    req.notice = await loadNotice(pool, req.post.id, req.user.id);
    return req.notice ? next() : notFound(req, res);
  }];

  r.post('/posts/:id/notice', requireLogin, withPost('notice.open'), async (req, res) => {
    if (!canOpenNotice(req.user, req.post)) return forbid(req, res, 'notice.open', '글쓴이만 확인받기를 켤 수 있습니다.');
    try {
      await openNotice(pool, { post: req.post, req });
    } catch (e) {
      if (e instanceof NoticeError) return refuse(req, res, e.status, e.message);
      throw e;
    }
    res.redirect(`/posts/${req.post.id}`);
  });

  r.post('/posts/:id/notice/ack', withNotice('notice.ack'), async (req, res) => {
    if (req.notice.mine === 'none') return forbid(req, res, 'notice.ack', '이 공지의 확인 대상이 아닙니다.');
    try {
      await ackNotice(pool, { notice: req.notice, version: req.body?.version, req });
    } catch (e) {
      if (!(e instanceof NoticeError)) throw e;
      if (e.status !== 409) return refuse(req, res, e.status, e.message);
      return sendPost(pool, req, res, req.post, { status: 409, ack: { message: e.message, seen: Number(req.body.version) } });
    }
    res.redirect(`/posts/${req.post.id}`);
  });

  r.post('/posts/:id/notice/revise', withNotice('notice.revise'), async (req, res) => {
    if (!canManageNotice(req.user, req.notice)) return forbid(req, res, 'notice.revise', '이 공지의 담당자만 고칠 수 있습니다.');
    const values = { body: textOf(req.body?.body), what_changed: textOf(req.body?.what_changed), again: req.body?.again === '1', version: textOf(req.body?.version) };
    try {
      await reviseNotice(pool, { notice: req.notice, values, req });
    } catch (e) {
      if (!(e instanceof NoticeError)) throw e;
      return sendPost(pool, req, res, req.post, { status: e.status, revise: { message: e.message, values, stale: e.status === 409 } });
    }
    res.redirect(`/posts/${req.post.id}`);
  });

  r.get('/posts/:id/notice/people', withNotice('post.read'), async (req, res) => {
    if (!canManageNotice(req.user, req.notice)) return forbid(req, res, null, '누가 확인했는지는 이 공지의 담당자만 봅니다.');
    res.set('Cache-Control', 'private, no-store');
    res.send(layout(req, {
      title: `확인 현황 · ${req.post.title}`, active: 'boards',
      body: peopleBody(req.post, await loadPeople(pool, req.post.id, req.post)),
    }));
  });

  return r;
}
