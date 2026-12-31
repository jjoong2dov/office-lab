// 문서함 네 개. 어느 문서가 어느 문서함에 나오는지는 이 파일에만 둔다. 목록과 건수가 같은 조건을 쓴다.
// 네 조건을 합치면 policy.js 의 canReadApproval 과 같은 규칙이어야 한다 (checks/ep14 가 모든 사람 × 모든 문서로 본다).
// 읽는 규칙을 바꿀 때는 두 곳을 같이 고친다. 찾기도 네 조건을 합친 것 안에서만 한다.
// 목록의 제목은 여기서 가리지 않는다. 화면이 policy.js 의 displayTitle 을 거치고, 그 판단에 쓰는 칸(steps, cc, current_delegate_id)을 같이 읽는다.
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
  // 보안 문서에는 참조자가 없지만(DB 트리거), 있더라도 참조자는 못 읽는다는 규칙까지 policy.js 와 같게 적는다.
  cc: `d.security_level = 'normal' AND d.id IN (SELECT c.doc_id FROM approval_cc c WHERE c.user_id = $1)`,
};

export const isBox = (box) => typeof box === 'string' && Object.hasOwn(BOXES, box);

// 목록에 보여 줄 것만 읽는다 (본문·입력값·의견은 읽지 않는다). policy.js 가 판단에 쓰는 칸은 모두 들어 있다.
const LIST_SQL = `
     SELECT d.id, d.doc_no, d.title, d.security_level, d.status, d.created_at, d.current_step, d.requester_id, d.requester_department_name,
            f.name AS form_name, u.display_name AS requester_name, u.status AS requester_status,
            cur.assignee_id, a.display_name AS assignee_name, a.status AS assignee_status,
            g.delegate_id AS current_delegate_id,
            (SELECT json_agg(json_build_object('step_no', s.step_no, 'approver_id', s.approver_id, 'assignee_id', s.assignee_id,
                                               'acted_by', s.acted_by, 'status', s.status, 'acted_at', s.acted_at))
               FROM approval_steps s WHERE s.doc_id = d.id) AS steps,
            (SELECT coalesce(json_agg(json_build_object('user_id', c.user_id)), '[]') FROM approval_cc c WHERE c.doc_id = d.id) AS cc,
            EXISTS (SELECT 1 FROM approval_docs nx WHERE nx.previous_doc_id = d.id) AS continued
       FROM approval_docs d
       JOIN approval_forms f ON f.id = d.form_id
       JOIN users u ON u.id = d.requester_id
       LEFT JOIN approval_steps cur ON cur.doc_id = d.id AND cur.step_no = d.current_step
       LEFT JOIN users a ON a.id = cur.assignee_id
       LEFT JOIN (${LIVE_DELEGATIONS}) g ON g.delegator_id = cur.assignee_id`;

// 조건에 맞는 문서의 목록. 최신이 위다. params 는 $2 부터다.
async function listDocs(db, user, where, params = []) {
  const { rows } = await db.query(
    `${LIST_SQL} WHERE ${where} ORDER BY d.created_at DESC, d.id DESC`, [user.id, ...params]);
  return rows;
}

// 번호로 고른 문서들. 읽을 수 있는지는 보지 않으므로 부르는 쪽이 canReadApproval 로 걸러야 한다 (알림함이 쓴다).
export async function docsByIds(db, ids) {
  return (await db.query(`${LIST_SQL} WHERE d.id = ANY($1::bigint[])`, [ids])).rows;
}

// 문서함 하나의 목록
export async function listBox(db, user, box) {
  if (!isBox(box)) throw new Error(`없는 문서함입니다: ${box}`);
  return listDocs(db, user, BOXES[box]);
}

// 열 수 있는 문서(네 문서함을 합친 것) 안에서 찾는다. 문서번호는 앞부분이 맞으면, 제목은 글자가 들어 있으면 찾고, 대소문자는 가리지 않는다.
// 보안 문서는 제목으로 찾지 않는다. 찾아지는 것만으로 제목에 그 글자가 있다는 것을 알려 주기 때문이다.
// LIKE 를 쓰지 않으므로 % 와 _ 도 글자 그대로다.
export async function searchDocs(db, user, q) {
  const readable = Object.values(BOXES).map((where) => `(${where})`).join(' OR ');
  return listDocs(db, user,
    `(${readable}) AND (starts_with(lower(d.doc_no), lower($2::text))
       OR (d.security_level = 'normal' AND strpos(lower(d.title), lower($2::text)) > 0))`, [q]);
}

// 문서함 하나의 건수를 세는 SQL 조각. $1 은 보는 사람이다.
const countSql = (box) => `(SELECT count(*)::int FROM approval_docs d WHERE ${BOXES[box]})`;
export const TODO_COUNT = countSql('todo');   // 모든 화면 위쪽의 숫자 (notifications.js)

// 문서함마다 몇 건인지: { todo, line, mine, cc }
export async function countBoxes(db, user) {
  const counts = Object.keys(BOXES).map((box) => `${countSql(box)} AS ${box}`);
  return (await db.query(`SELECT ${counts.join(', ')}`, [user.id])).rows[0];
}
