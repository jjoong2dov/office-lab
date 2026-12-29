// 권한 판단은 이 파일에만 둔다. 경로(routes)는 직접 비교하지 않고 여기 함수를 부른다.

// 게시판을 볼 수 있는가 (읽기·쓰기 공통).
// 게시판의 department_id 가 NULL(전 직원 게시판)이거나 사용자의 부서와 같을 때만 true.
export function canReadBoard(user, board) {
  if (!user || !board) return false;
  if (board.department_id === null || board.department_id === undefined) return true;
  // pg 는 bigint 를 문자열로 돌려주므로 숫자로 맞춰 비교한다.
  return Number(board.department_id) === Number(user.departmentId);
}

// 글에 파일을 붙일 수 있는가. 글쓴이만 true.
// 글을 볼 수 있는지는 따로 canReadBoard 로 먼저 본다 (부서를 옮긴 글쓴이는 거기서 막힌다).
export function canAttachToPost(user, post) {
  if (!user || !post) return false;
  return Number(post.author_id) === Number(user.id);
}

// 계정·조직을 관리할 수 있는가 (관리 화면: 부서 이동, 퇴사 처리).
// roles 에 system_admin 이 있을 때만 true. 이 역할이 주는 것은 이것 하나뿐이다 — 게시판 열람은 위의 canReadBoard 가 따로 정한다.
export function canManageUsers(user) {
  return Boolean(user && Array.isArray(user.roles) && user.roles.includes('system_admin'));
}

// 기록(감사 기록) 화면을 볼 수 있는가. roles 에 auditor 가 있을 때만 true.
// system_admin 과는 따로다 — 시스템 관리자라고 기록을 볼 수 없다.
export function canReadAudit(user) {
  return Boolean(user && Array.isArray(user.roles) && user.roles.includes('auditor'));
}

// 승인 요청을 볼 수 있는가. 올린 사람과 승인자 두 사람만 true.
// 같은 부서도, 시스템 관리자도, 감사 담당도 볼 수 없다 (역할을 보지 않는다).
export function canReadRequest(user, request) {
  if (!user || !request) return false;
  const me = Number(user.id);
  return me === Number(request.requester_id) || me === Number(request.approver_id);
}

// 승인·반려할 수 있는가. 승인자만 true. 요청의 상태(대기 중인지)는 여기서 보지 않는다 — 경로가 DB 의 조건으로 막는다.
// requester_id <> approver_id 는 DB 가 막지만, 자기 요청을 자기가 처리하는 길은 여기서도 한 번 더 막는다.
export function canDecideRequest(user, request) {
  if (!user || !request) return false;
  return Number(user.id) === Number(request.approver_id) && Number(user.id) !== Number(request.requester_id);
}

// 취소할 수 있는가. 올린 사람만 true. 승인자가 퇴사했어도 올린 사람은 취소할 수 있다.
export function canCancelRequest(user, request) {
  if (!user || !request) return false;
  return Number(user.id) === Number(request.requester_id);
}

// 결재 문서(doc)에는 requester_id, status, current_step, 결재선 steps(각 step_no, approver_id, status)가 들어 있다.

// 결재 문서를 읽을 수 있는가. 올린 사람과 결재선의 모든 사람만 true (차례가 오기 전에도 미리 읽는다).
// 같은 부서도, 시스템 관리자도, 감사 담당도 읽을 수 없다 (역할을 보지 않는다).
export function canReadApproval(user, doc) {
  if (!user || !doc) return false;
  const me = Number(user.id);
  return me === Number(doc.requester_id) || doc.steps.some((s) => Number(s.approver_id) === me);
}

// 지금 내 차례인가. 이 판단은 여기 하나뿐이다 (목록·상세의 폼·처리가 모두 이 함수를 부른다).
// 문서가 진행 중이고 current_step 단계의 결재자가 나일 때만 true.
export function canDecideStep(user, doc) {
  if (!user || !doc || doc.status !== 'in_progress') return false;
  const now = doc.steps.find((s) => Number(s.step_no) === Number(doc.current_step));
  return Boolean(now) && Number(now.approver_id) === Number(user.id);
}

// 내 단계가 이미 처리됐는가. 권한이 아니라 응답을 고르는 데 쓴다 (이미 처리했으면 403 이 아니라 409).
export function hasFinishedStep(user, doc) {
  if (!user || !doc) return false;
  return doc.steps.some((s) => Number(s.approver_id) === Number(user.id) && s.status !== 'waiting');
}

// 회수할 수 있는가. 올린 사람만 true. 진행 중인지는 경로가 DB 의 조건으로 막는다.
export function canWithdrawApproval(user, doc) {
  if (!user || !doc) return false;
  return Number(user.id) === Number(doc.requester_id);
}
