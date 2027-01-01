// 알림. notifications 를 읽고 바꾸는 일은 이 파일에만 둔다.
// 알림은 사본이고 할 일의 기준은 결재 문서다. 알림을 읽거나 알림이 없어도 결재할 문서는 달라지지 않는다.
// notify* 는 결재를 바꾸는 트랜잭션의 client 로 부른다. 결재가 되돌려지면 알림도 남지 않는다.
// 같은 일(받는 사람·문서·종류·단계)은 DB 의 UNIQUE 가 하나로 막는다. 이미 있으면 결재를 막지 않고 넘어간다.
// actorId(그 일을 한 사람)에게는 알리지 않는다. 불편 모음의 답만은 글을 적은 사람 모두에게 간다.
import { LIVE_DELEGATIONS } from './approval-delegation.js';
import { TODO_COUNT, docsByIds } from './approval-boxes.js';
import { countInto } from './menu-counts.js';

export const LIST_MAX = 50;

// 지금 단계의 차례가 됐다: 담당과, 지금 그 담당의 결재를 맡고 있는 사람.
// 올린 사람은 맡은 사람이어도 자기 문서를 처리할 수 없으므로 뺀다 (policy.js 의 canDecideStep 과 같다).
export async function notifyTurn(client, { docId, actorId }) {
  await client.query(
    `INSERT INTO notifications(user_id, kind, doc_id, step_no)
     SELECT r.user_id, 'turn', d.id, s.step_no
       FROM approval_docs d
       JOIN approval_steps s ON s.doc_id = d.id AND s.step_no = d.current_step
       LEFT JOIN (${LIVE_DELEGATIONS}) g ON g.delegator_id = s.assignee_id
       CROSS JOIN LATERAL (VALUES (s.assignee_id), (g.delegate_id)) AS r(user_id)
      WHERE d.id = $1 AND r.user_id IS NOT NULL AND r.user_id NOT IN ($2, d.requester_id)
     ON CONFLICT DO NOTHING`, [docId, actorId]);
}

// 문서가 끝났다: 올린 사람. kind 는 approved 나 rejected 다.
export async function notifyResult(client, { docId, kind, actorId }) {
  await client.query(
    `INSERT INTO notifications(user_id, kind, doc_id)
     SELECT d.requester_id, $2, d.id FROM approval_docs d WHERE d.id = $1 AND d.requester_id <> $3
     ON CONFLICT DO NOTHING`, [docId, kind, actorId]);
}

// 멈춘 단계가 넘어왔다: 새 담당.
export async function notifyHanded(client, { docId, stepNo, toUserId, actorId }) {
  if (Number(toUserId) === Number(actorId)) return;
  await client.query(
    `INSERT INTO notifications(user_id, kind, doc_id, step_no) VALUES ($1, 'handed', $2, $3)
     ON CONFLICT DO NOTHING`, [toUserId, docId, stepNo]);
}

// 자주 묻는 답을 맡게 됐다 (97편): 새로 맡은 사람. 질문은 저장하지 않고 볼 때 읽는다.
export async function notifyFaqOwner(client, { faqId, toUserId, actorId }) {
  if (Number(toUserId) === Number(actorId)) return;
  await client.query(`INSERT INTO notifications(user_id, kind, faq_id) VALUES ($1, 'faq', $2)`, [toUserId, faqId]);
}

// 내가 적은 불편의 묶음이 끝났다 (99편): 글을 적은 사람마다 하나. 여러 개 적었어도, 끝낸 사람이 스스로 적은 것이어도 하나다. 글은 넣지 않는다.
export async function notifyTopicClosed(client, { topicId }) {
  await client.query(
    `INSERT INTO notifications(user_id, kind, topic_id) SELECT DISTINCT f.actor_id, 'feedback', f.topic_id FROM feedbacks f WHERE f.topic_id = $1`, [topicId]);
}

// 위쪽의 숫자 두 개: { unread, todo }. todo 는 문서함과 같은 조건으로 센다.
const COUNTS = {
  unread: '(SELECT count(*)::int FROM notifications n WHERE n.user_id = $1 AND n.read_at IS NULL)',
  todo: TODO_COUNT,
};
export async function loadCounts(db, userId) {
  return (await db.query(`SELECT ${COUNTS.unread} AS unread, ${COUNTS.todo} AS todo`, [userId])).rows[0];
}

// 로그인한 요청마다 숫자를 읽어 둔다. 화면 틀(views.js 의 layout)이 req.counts 를 보여 준다.
export function withCounts(pool) {
  return async (req, res, next) => {
    if (req.user) {
      for (const [key, sql] of Object.entries(COUNTS)) {   // 따로 센다. 하나를 못 세도 다른 하나는 보인다
        await countInto(pool, req, key, async (db) => (await db.query(`SELECT ${sql} AS n`, [req.user.id])).rows[0].n);
      }
    }
    next();
  };
}

// 내 알림 가운데 최근 것과 그 문서(doc)나 질문(faq_*), 불편 묶음(topic_*). 문서는 한 번에 읽고, 제목을 보여도 되는지는 화면이 policy.js 로 정한다.
export async function listNotifications(db, user) {
  const { rows } = await db.query(
    `SELECT n.id, n.kind, n.doc_id, n.step_no, n.created_at, n.read_at IS NULL AS unread,
            n.faq_id, f.question AS faq_question, f.owner_id AS faq_owner_id, f.status AS faq_status,
            n.topic_id, t.title AS topic_title, t.status AS topic_status
       FROM notifications n LEFT JOIN faqs f ON f.id = n.faq_id LEFT JOIN feedback_topics t ON t.id = n.topic_id WHERE n.user_id = $1 ORDER BY n.id DESC LIMIT ${LIST_MAX}`, [user.id]);
  const docs = new Map((await docsByIds(db, [...new Set(rows.map((n) => n.doc_id).filter((v) => v !== null))])).map((d) => [d.id, d]));
  return rows.map((n) => ({ ...n, doc: docs.get(n.doc_id) }));
}

// 그 문서의 내 알림을 읽음으로. 바뀐 것이 있으면 true. 이미 읽은 시각은 바꾸지 않는다.
export async function markDocRead(db, { userId, docId }) {
  const { rowCount } = await db.query(
    'UPDATE notifications SET read_at = now() WHERE user_id = $1 AND doc_id = $2 AND read_at IS NULL', [userId, docId]);
  return rowCount > 0;
}

// 그 질문의 내 알림을 읽음으로 (97편). 바뀐 것이 있으면 true.
export async function markFaqRead(db, { userId, faqId }) {
  const { rowCount } = await db.query(
    'UPDATE notifications SET read_at = now() WHERE user_id = $1 AND faq_id = $2 AND read_at IS NULL', [userId, faqId]);
  return rowCount > 0;
}

// 그 묶음의 내 알림을 읽음으로 (99편). 바뀐 것이 있으면 true.
export async function markTopicRead(db, { userId, topicId }) {
  const { rowCount } = await db.query(
    'UPDATE notifications SET read_at = now() WHERE user_id = $1 AND topic_id = $2 AND read_at IS NULL', [userId, topicId]);
  return rowCount > 0;
}

// 번호가 upto 까지인 내 알림을 읽음으로.
export async function markReadUpTo(db, { userId, upto }) {
  await db.query('UPDATE notifications SET read_at = now() WHERE user_id = $1 AND id <= $2 AND read_at IS NULL', [userId, upto]);
}
