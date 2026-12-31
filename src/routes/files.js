// 첨부 파일. 올리기와 내려받기 두 경로뿐이고, 둘 다 그 글의 게시판으로 canReadBoard() 를 거친다.
// 파일은 filesDir 에 서버가 만든 이름(UUID)으로 두고, 받는 길은 내려받기 주소 하나뿐이다. 받고 보내는 일은 file-store.js 가 한다.
// 올리기·내려받기는 허용된 것도 거부된 것도 기록한다 (audit.js). 기록에 파일 이름은 넣지 않는다.
import express from 'express';
import { requireLogin } from '../auth.js';
import { canReadBoard, canAttachToPost } from '../policy.js';
import { receiveFile, saveUpload, sendStored } from '../file-store.js';
import { withTransaction } from '../db.js';
import { record } from '../audit.js';
import { layout, esc, notFound } from '../views.js';

// multipart 본문을 받는 주소는 글의 첨부, 결재 문서의 첨부(routes/approvals.js), 카드 파일 가져오기(routes/cards.js), 통장 파일 올리기(routes/bank-files.js), 상대의 표와 견주기(routes/statements.js), 자료실의 새 문서와 새 파일(routes/library.js), 직원 명단 올리기(routes/people-import.js) 여덟뿐이다. app.js 가 이 밖의 multipart POST 를 막는 데 쓴다.
// 여기에 주소를 더하면 그 경로는 반드시 receiveFile() 로 본문을 읽고 토큰을 검사해야 한다.
export const UPLOAD_PATH = /^\/(?:(?:posts|approvals)\/\d+\/attachments|(?:cards|payments|people)\/import|partners\/\d+\/statement\/compare|library(?:\/\d+\/files)?)\/?$/i;

// 주소의 id 는 숫자만 받는다. 아니면 null (→ 404).
const parseId = (v) => (/^\d{1,15}$/.test(String(v)) ? Number(v) : null);

export function fileRoutes(pool, filesDir) {
  const r = express.Router();

  const fail = (req, res, status, message) => res.status(status).send(layout(req, {
    title: '첨부 파일', active: 'boards',
    body: `<h1>첨부 파일</h1>
<p class="error">${esc(message)}</p>
<p><a class="btn ghost" href="/posts/${req.post.id}">글로 돌아가기</a></p>`,
  }));

  // 파일 올리기. 순서: 로그인 → 글을 볼 수 있나(404) → 글쓴이인가(403) → 본문 읽기 → CSRF → 파일 확인 → 저장.
  // 권한은 본문을 읽기 전에 본다. 그래서 볼 수 없는 사람·글쓴이가 아닌 사람의 파일은 디스크에 닿지도 않는다.
  r.post('/posts/:id/attachments', requireLogin,
    async (req, res, next) => {
      const id = parseId(req.params.id);
      if (id === null) return notFound(req, res);
      const { rows } = await pool.query(
        `SELECT p.id, p.author_id, b.id AS board_id, b.department_id
           FROM posts p JOIN boards b ON b.id = p.board_id
          WHERE p.id = $1`, [id]);
      const p = rows[0];
      if (!p) return notFound(req, res);
      // 거부(볼 수 없는 글 404, 글쓴이가 아님 403)는 그 글을 대상으로 기록한다. 없는 글은 기록하지 않는다.
      const denied = () => record(pool, req, { action: 'attachment.create', resourceType: 'post', resourceId: p.id, result: 'denied' });
      if (!canReadBoard(req.user, { id: p.board_id, department_id: p.department_id })) {
        await denied();
        return notFound(req, res);
      }
      if (!canAttachToPost(req.user, p)) {
        await denied();
        return res.status(403).send('글쓴이만 파일을 붙일 수 있습니다.');
      }
      req.post = p;
      next();
    },
    receiveFile(filesDir, fail),
    async (req, res) => {
      // 첨부 줄과 기록을 한 트랜잭션에 넣는다. 기록의 대상은 새로 생긴 첨부 번호다.
      await saveUpload(req.file, (f) => withTransaction(pool, async (client) => {
        const { rows } = await client.query(
          `INSERT INTO attachments(post_id, storage_key, original_name, size_bytes, content_type)
           VALUES ($1, $2, $3, $4, $5)
           RETURNING id`, [req.post.id, f.key, f.name, f.size, f.type]);
        await record(client, req, { action: 'attachment.create', resourceType: 'attachment', resourceId: rows[0].id, result: 'ok' });
      }));
      res.redirect(`/posts/${req.post.id}`);
    });

  // 내려받기. 없는 첨부와 볼 수 없는 첨부는 같은 404 로 답한다.
  r.get('/attachments/:id/download', requireLogin, async (req, res, next) => {
    const id = parseId(req.params.id);
    if (id === null) return notFound(req, res);
    const { rows } = await pool.query(
      `SELECT a.id, a.storage_key, a.original_name, a.content_type, b.id AS board_id, b.department_id
         FROM attachments a JOIN posts p ON p.id = a.post_id
         JOIN boards b ON b.id = p.board_id
        WHERE a.id = $1`, [id]);
    const a = rows[0];
    if (!a) return notFound(req, res);
    const log = (result) => record(pool, req, { action: 'attachment.download', resourceType: 'attachment', resourceId: a.id, result });
    // 첨부가 실제로 있는데 볼 수 없을 때만 거부로 기록한다.
    if (!canReadBoard(req.user, { id: a.board_id, department_id: a.department_id })) {
      await log('denied');
      return notFound(req, res);
    }
    if (!await sendStored(res, next, filesDir, a, () => log('ok'))) return notFound(req, res);
  });

  return r;
}
