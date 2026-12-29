// 문서함 네 개. 어느 문서가 어느 문서함에 나오는지는 이 파일에만 둔다. 목록과 건수가 같은 조건을 쓴다.
// 네 조건을 합치면 policy.js 의 canReadApproval 과 같은 규칙이어야 한다 (checks/ep14 가 모든 사람 × 모든 문서로 본다).
// 읽는 규칙을 바꿀 때는 두 곳을 같이 고친다.
import { LIVE_DELEGATIONS } from './approval-delegation.js';

// $1 은 보는 사람, d 는 approval_docs 다.
const BOXES = {
  // 지금 단계의 담당이 나이거나, 그 담당의 결재를 내가 오늘 맡고 있다.
  // 자기가 올린 문서는 맡은 사람이어도 처리할 수 없다 (policy.js 의 canDecideStep 과 같다).
  todo: `d.status = 'in_progress' AND d.requester_id <> $1
     AND (d.id, d.current_step) IN (
           SELECT s.doc_id, s.step_no FROM approval_steps s
            WHERE s.assignee_id = $1
               OR s.assignee_id IN (SELECT g.delegator_id FROM (${LIVE_DELEGATIONS}) g WHERE g.delegate_id = $1))`,
  line: 'd.id IN (SELECT s.doc_id FROM approval_steps s WHERE s.approver_id = $1 OR s.assignee_id = $1 OR s.acted_by = $1)',
  mine: 'd.requester_id = $1',
  cc: 'd.id IN (SELECT c.doc_id FROM approval_cc c WHERE c.user_id = $1)',
};

export const isBox = (box) => typeof box === 'string' && Object.hasOwn(BOXES, box);

// 문서함의 목록. 최신이 위다. 목록에 보여 줄 것만 읽는다 (본문·입력값·의견은 읽지 않는다).
export async function listBox(db, user, box) {
  if (!isBox(box)) throw new Error(`없는 문서함입니다: ${box}`);
  const { rows } = await db.query(
    `SELECT d.id, d.title, d.status, d.created_at, d.current_step, d.requester_department_name,
            f.name AS form_name, u.display_name AS requester_name, u.status AS requester_status,
            cur.assignee_id, a.display_name AS assignee_name, a.status AS assignee_status,
            (SELECT count(*)::int FROM approval_steps s WHERE s.doc_id = d.id) AS step_count,
            EXISTS (SELECT 1 FROM approval_docs nx WHERE nx.previous_doc_id = d.id) AS continued
       FROM approval_docs d
       JOIN approval_forms f ON f.id = d.form_id
       JOIN users u ON u.id = d.requester_id
       LEFT JOIN approval_steps cur ON cur.doc_id = d.id AND cur.step_no = d.current_step
       LEFT JOIN users a ON a.id = cur.assignee_id
      WHERE ${BOXES[box]}
      ORDER BY d.created_at DESC, d.id DESC`, [user.id]);
  return rows;
}

// 문서함마다 몇 건인지: { todo, line, mine, cc }
export async function countBoxes(db, user) {
  const counts = Object.entries(BOXES)
    .map(([box, where]) => `(SELECT count(*)::int FROM approval_docs d WHERE ${where}) AS ${box}`);
  return (await db.query(`SELECT ${counts.join(', ')}`, [user.id])).rows[0];
}
