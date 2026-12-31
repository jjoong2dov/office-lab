// 넘기기: 퇴사한 담당에게 멈춘 단계를 시스템 관리자가 다른 사람에게 넘긴다. 권한(canManageUsers)은 경로가 먼저 본다.
// 제목·본문·올린 사람은 밖으로 내보내지 않는다. 관리자는 문서를 볼 수 없는 사람이다.
import { record } from './audit.js';
import { withTransaction } from './db.js';
import { employed } from './employed.js';
import { notifyHanded } from './notifications.js';

// 업무 오류. 경로가 status 로 답하고 message 를 화면에 보여 준다.
export class ReassignError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

// 지금 단계의 담당이 퇴사한 진행 중 문서. 기다린 시간은 그 단계의 차례가 된 때(앞 단계 처리 시각, 1단계면 올린 시각)부터다.
export async function listStuckSteps(db) {
  const { rows } = await db.query(
    `SELECT d.id, f.name AS form_name, s.step_no, u.display_name AS assignee_name,
            floor(extract(epoch FROM now() - coalesce(prev.acted_at, d.created_at)))::int AS waited_seconds
       FROM approval_docs d
       JOIN approval_forms f ON f.id = d.form_id
       JOIN approval_steps s ON s.doc_id = d.id AND s.step_no = d.current_step
       JOIN users u ON u.id = s.assignee_id
       LEFT JOIN approval_steps prev ON prev.doc_id = d.id AND prev.step_no = d.current_step - 1
      WHERE d.status = 'in_progress' AND u.status = 'left'
      ORDER BY coalesce(prev.acted_at, d.created_at), d.id`);
  return rows;
}

// 확인 순서: 문서가 있나(404) → 넘길 수 있는 단계인가(409) → 받을 수 있는 사람인가(400).
// 문서 줄을 먼저 잠근다. 결재 처리·회수도 문서 줄부터 바꾸므로 서로 차례로 기다린다.
export async function reassignStep(pool, { docId, toUserId, req } = {}) {
  return withTransaction(pool, async (client) => {
    const doc = docId === null ? undefined : (await client.query(
      'SELECT id, requester_id, status, current_step FROM approval_docs WHERE id = $1 FOR UPDATE', [docId])).rows[0];
    if (!doc) throw new ReassignError(404, '없는 문서입니다.');

    const { rows: steps } = await client.query(
      `SELECT s.step_no, s.approver_id, s.assignee_id, u.status AS assignee_status
         FROM approval_steps s JOIN users u ON u.id = s.assignee_id WHERE s.doc_id = $1`, [doc.id]);
    const now = steps.find((s) => s.step_no === doc.current_step);
    if (doc.status !== 'in_progress' || now?.assignee_status !== 'left') {
      throw new ReassignError(409, '이미 끝났거나, 지금 담당이 재직 중인 문서는 넘길 수 없습니다.');
    }

    // 확인한 뒤 저장 전에 퇴사하지 않게 받을 사람을 잠근다.
    const to = toUserId === null ? undefined : (await client.query(
      `SELECT u.id FROM users u WHERE u.id = $1 AND ${employed('u')} FOR SHARE`, [toUserId])).rows[0];
    if (!to) throw new ReassignError(400, '재직 중인 사람을 골라 주세요.');
    const taken = [doc.requester_id, ...steps.flatMap((s) => [s.approver_id, s.assignee_id])];
    // 둘 중 어느 쪽인지는 알려 주지 않는다. 관리자는 누가 올렸는지 볼 수 없다.
    if (taken.includes(to.id)) {
      throw new ReassignError(400, '그 문서를 올린 사람이나 이미 결재선에 있는 사람에게는 넘길 수 없습니다. 다른 사람을 골라 주세요.');
    }

    await client.query('UPDATE approval_steps SET assignee_id = $3 WHERE doc_id = $1 AND step_no = $2', [doc.id, now.step_no, to.id]);
    await notifyHanded(client, { docId: doc.id, stepNo: now.step_no, toUserId: to.id, actorId: req.user.id });
    await record(client, req, {
      action: 'approval.reassign', resourceType: 'approval', resourceId: doc.id, result: 'ok',
      detail: { step: now.step_no, from_user_id: Number(now.assignee_id), to_user_id: Number(to.id) },
    });
  });
}
