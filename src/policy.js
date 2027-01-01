// 권한 판단은 이 파일에만 둔다. 경로(routes)는 직접 비교하지 않고 여기 함수를 부른다.
import { employed } from './employed.js';
import { WRITEOFF_FREE_MAX } from './payments.js';

// 게시판을 볼 수 있는가 (읽기·쓰기 공통).
// 게시판의 department_id 가 NULL(전 직원 게시판)이거나 사용자의 부서와 같을 때만 true.
export function canReadBoard(user, board) {
  if (!user || !board) return false;
  if (board.department_id === null || board.department_id === undefined) return true;
  // pg 는 bigint 를 문자열로 돌려주므로 숫자로 맞춰 비교한다.
  return Number(board.department_id) === Number(user.departmentId);
}

// 위의 canReadBoard 와 아래 canReadLibraryDoc 의 규칙을 SQL 로 적은 것 (54편). 셋은 늘 같은 결과여야 하므로 하나를 바꾸면 모두 바꾼다.
// 건수까지 맞아야 하는 곳(찾기, 자료실 목록)은 읽은 뒤에 거르지 않고 이 조건을 WHERE 에 넣는다. 부서 칸의 이름과, 사용자의 부서 번호가 든 자리($1)를 받는다.
export const readableDept = (column, param) => `(${column} IS NULL OR ${column} = ${param})`;

// 글에 파일을 붙일 수 있는가. 글쓴이만 true.
// 글을 볼 수 있는지는 따로 canReadBoard 로 먼저 본다 (부서를 옮긴 글쓴이는 거기서 막힌다).
export function canAttachToPost(user, post) {
  if (!user || !post) return false;
  return Number(post.author_id) === Number(user.id);
}

// 이 글에 확인받기(50편)를 켤 수 있는가. 글쓴이만 true. 글을 볼 수 있는지는 canReadBoard 로 먼저 본다.
export function canOpenNotice(user, post) {
  if (!user || !post) return false;
  return Number(post.author_id) === Number(user.id);
}

// 이 공지의 담당자인가. 본문을 고치고 누가 아직인지 보는 것은 담당자만 한다. 부서장도, 시스템 관리자도 아니다.
export function canManageNotice(user, notice) {
  if (!user || !notice) return false;
  return Number(notice.owner_id) === Number(user.id);
}

// 계정·조직을 관리할 수 있는가 (관리 화면: 부서 이동, 퇴사 처리).
// roles 에 system_admin 이 있을 때만 true. 이 역할이 주는 것은 이것 하나뿐이다 — 게시판 열람은 위의 canReadBoard 가 따로 정한다.
export function canManageUsers(user) {
  return Boolean(user && Array.isArray(user.roles) && user.roles.includes('system_admin'));
}

// 이 사람의 역할을 계속 쓰기로 정할 수 있는가 (61편). 시스템 관리자만 true 이고, 자기 것은 false.
// 거두는 것은 canManageUsers 면 자기 것도 된다.
export function canKeepRole(user, person) {
  return Boolean(person) && canManageUsers(user) && !same(person.id, user.id);
}

// 결재 양식을 관리할 수 있는가. roles 에 form_admin 이 있을 때만 true.
// system_admin 과는 따로다. 이 역할이 있다고 결재 문서를 더 읽지는 못한다 (아래 canReadApproval 은 역할을 보지 않는다).
export function canManageForms(user) {
  return Boolean(user && Array.isArray(user.roles) && user.roles.includes('form_admin'));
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

// 업무 요청(52편)을 볼 수 있는가. 부탁한 사람과 맡은 사람 두 사람만 true. 부서도 역할도 보지 않는다.
// 볼 수 있는 두 사람이 무엇을 할 수 있는지는 상태에 달려 있어 tasks.js 의 표(MOVES)가 정한다.
export function canReadTask(user, task) {
  if (!user || !task) return false;
  const me = Number(user.id);
  return me === Number(task.requester_id) || me === Number(task.assignee_id);
}

// 이 업무 요청의 이력을 어디까지 볼 수 있는가 (56편). 볼 수 없으면 null 이다. task.events 에 이력이 번호순으로 있어야 한다.
// 지금의 두 사람은 처음부터 끝까지(until 이 null). 넘겨받은 사람도 앞사람 때의 이력을 본다.
// 전에 맡았던 사람은 자기 손을 떠난 이력(until)까지만 보고 처리는 못 한다. 전에 부탁했던 사람은 넘긴 뒤에 볼 수 없다.
export function taskReach(user, task) {
  if (!user || !task) return null;
  if (canReadTask(user, task)) return { until: null };
  const left = task.events.findLast((e) => e.kind === 'handover' && e.side === 'assignee' && same(e.from_user_id, user.id));
  return left ? { until: Number(left.id) } : null;
}

// 이 사람의 남은 업무를 보고 넘길 수 있는가 (56편). person 은 handover.js 의 factsOf 가 읽은 것이다.
// 본인은 언제나. 퇴사했거나 옮기는 발령이 예정됐으면 지금 부서의 부서장, 30일 안에 반영된 발령으로 옮겼으면 옛 부서의 부서장. 그 때에는 인사 담당도.
// 부서장과 인사 담당에게는 제목·상대·끝날 날·상태만 보인다. 상세(taskReach)가 열리는 것은 아니다.
export function canHandOverFor(user, person) {
  if (!user || !person) return false;
  if (same(person.user_id, user.id)) return true;
  const leaving = person.has_left || person.is_moving;
  const moved = person.old_department_id !== null;
  if (!leaving && !moved) return false;
  if (isHr(user)) return true;
  return Boolean(user.isHead) && ((leaving && same(person.department_id, user.departmentId)) || (moved && same(person.old_department_id, user.departmentId)));
}

// 자료실의 문서(53편)를 볼 수 있는가. 전 직원 문서이거나 지금 내 부서의 문서일 때만 true. 새 파일로 바꾸는 것도 볼 수 있으면 된다.
// 담당자라도 부서를 옮기면 볼 수 없다. 시스템 관리자도 더 보지 못한다.
export function canReadLibraryDoc(user, doc) {
  if (!user || !doc) return false;
  return doc.department_id === null || Number(doc.department_id) === Number(user.departmentId);
}

// 이 문서를 그만 쓰거나 다시 쓸 수 있는가. 볼 수 있는 담당자만 true.
export function canManageLibraryDoc(user, doc) {
  return canReadLibraryDoc(user, doc) && Number(doc.owner_id) === Number(user.id);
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

// 결재 문서(doc)에는 requester_id, security_level, status, current_step, 결재선 steps(각 step_no, approver_id, assignee_id, acted_by, status)와
// current_delegate_id(지금 단계 담당의 결재를 오늘 맡고 있는 사람, 없으면 null), 참조자 cc(각 user_id)가 들어 있다.
//   approver_id 원래 결재자, assignee_id 지금 담당(넘기면 바뀐다), acted_by 실제로 처리한 사람.
const same = (a, b) => a !== null && a !== undefined && Number(a) === Number(b);
const currentStepOf = (doc) => doc.steps.find((s) => Number(s.step_no) === Number(doc.current_step));

const isRequester = (user, doc) => same(doc.requester_id, user.id);
// 그 단계의 사람: 원래 결재자, 지금 담당(넘겨받은 사람), 실제로 처리한 사람(맡아서 처리한 사람 포함)
const isOnStep = (user, s) => same(s.approver_id, user.id) || same(s.assignee_id, user.id) || same(s.acted_by, user.id);
// 지금 단계를 오늘 맡고 있는 사람. 맡은 기간이 끝나거나 거두거나 단계가 넘어가면 바로 아니게 된다.
const isStandIn = (user, doc) => same(doc.current_delegate_id, user.id);
// 결재선: 모든 단계의 사람(차례가 오기 전에도)과 지금 맡고 있는 사람
const isInLine = (user, doc) => isStandIn(user, doc) || doc.steps.some((s) => isOnStep(user, s));
// 차례가 온 적이 있는 단계는 1단계이거나 바로 앞 단계가 승인된 단계다. 반려·회수로 끝나 skipped 가 된 단계도 이것으로 가린다.
const turnCame = (doc, s) => Number(s.step_no) === 1
  || doc.steps.some((p) => Number(p.step_no) === Number(s.step_no) - 1 && p.status === 'approved');
const hadTurn = (user, doc) => isStandIn(user, doc) || doc.steps.some((s) => isOnStep(user, s) && turnCame(doc, s));

// 올린 사람이 아니면서 결재선에 있는 사람인가. 결재자에게만 하는 안내를 고르는 데 쓴다.
export const isApproverOf = (user, doc) => Boolean(user && doc) && !isRequester(user, doc) && isInLine(user, doc);

// 결재 문서의 표: 등급마다 누가 무엇을 할 수 있는가. 결재 문서의 제목·본문·첨부를 누가 보는지는 이 표 하나로만 정한다.
//   read 문서 열기(제목·본문·입력값), list_title 목록·찾기·이어진 문서 링크의 제목, download 첨부 받기.
// 같은 부서도, 시스템 관리자도, 감사 담당도 없다 (역할을 보지 않는다).
// read 를 바꾸면 문서함의 SQL 조건(approval-boxes.js)도 같이 바꾼다.
const readNormal = (user, doc) => isRequester(user, doc) || isInLine(user, doc) || isCcOf(user, doc);
const APPROVAL_RULES = {
  normal: {
    read: readNormal,
    list_title: readNormal,
    download: readNormal,
  },
  confidential: {
    read: (user, doc) => isRequester(user, doc) || isInLine(user, doc),
    list_title: () => false,
    download: (user, doc) => isRequester(user, doc) || hadTurn(user, doc),
  },
};

// 표에 없는 등급이나 action 은 모두 false.
export function canDoApproval(user, doc, action) {
  if (!user || !doc || !Object.hasOwn(APPROVAL_RULES, doc.security_level)) return false;
  const rules = APPROVAL_RULES[doc.security_level];
  return Object.hasOwn(rules, action) && rules[action](user, doc);
}

export const canReadApproval = (user, doc) => canDoApproval(user, doc, 'read');

// 등급의 이름. 고를 수 있는 등급은 이 둘뿐이다.
export const SECURITY_LEVELS = { normal: '일반', confidential: '보안' };

// 목록·찾기·이어진 문서 링크에 나오는 제목은 모두 이 함수를 거친다. 볼 수 없으면 제목 대신 적을 말을 준다.
export function displayTitle(user, doc) {
  if (canDoApproval(user, doc, 'list_title')) return doc.title;
  return doc.security_level === 'confidential' ? '보안 문서' : '볼 수 없는 문서';
}

// 첨부를 붙일 수 있는가. 올린 사람만 true. 진행 중인지는 경로가 따로 본다 (403 이 아니라 409).
export function canAttachToApproval(user, doc) {
  if (!user || !doc) return false;
  return isRequester(user, doc);
}

// 이 문서의 참조자인가. 참조자는 진행 중에도 끝난 뒤에도 읽지만, 이것만으로 승인·반려·회수는 할 수 없다.
export function isCcOf(user, doc) {
  if (!user || !doc) return false;
  return doc.cc.some((c) => same(c.user_id, user.id));
}

// 지금 내 차례인가. 상세의 폼과 처리가 모두 이 함수를 부른다. 결재할 문서 목록(approval-boxes.js 의 todo)은 같은 규칙을 SQL 로 적은 것이다.
// 문서가 진행 중이고, current_step 단계의 담당이거나 오늘 그 담당의 결재를 맡고 있을 때만 true.
// 자기가 올린 문서는 맡은 사람이어도 처리할 수 없다.
export function canDecideStep(user, doc) {
  if (!user || !doc || doc.status !== 'in_progress') return false;
  if (same(doc.requester_id, user.id)) return false;
  const now = currentStepOf(doc);
  return Boolean(now) && (same(now.assignee_id, user.id) || same(doc.current_delegate_id, user.id));
}

// 처리한다면 누구를 대신하는가. 맡은 사람이면 담당의 번호, 담당 자신이거나 처리할 수 없으면 null.
export function actsOnBehalfOf(user, doc) {
  if (!canDecideStep(user, doc)) return null;
  const now = currentStepOf(doc);
  return same(now.assignee_id, user.id) ? null : Number(now.assignee_id);
}

// 내 단계(내가 담당이거나 내가 처리한 단계)가 이미 처리됐는가. 권한이 아니라 응답을 고르는 데 쓴다 (이미 처리했으면 403 이 아니라 409).
export function hasFinishedStep(user, doc) {
  if (!user || !doc) return false;
  return doc.steps.some((s) => s.status !== 'waiting' && (same(s.assignee_id, user.id) || same(s.acted_by, user.id)));
}

// 회수할 수 있는가. 올린 사람만 true. 진행 중인지는 경로가 DB 의 조건으로 막는다.
export function canWithdrawApproval(user, doc) {
  if (!user || !doc) return false;
  return Number(user.id) === Number(doc.requester_id);
}

// 고쳐서 다시 올릴 수 있는가. 올린 사람만 true. 반려·회수된 문서인지, 이미 이어서 올렸는지는 경로가 따로 본다 (403 이 아니라 409).
export function canResubmitApproval(user, doc) {
  if (!user || !doc) return false;
  return Number(user.id) === Number(doc.requester_id);
}

// 모두의 연차를 보고 관리할 수 있는가 (연차 관리 화면). roles 에 leave_admin 이 있을 때만 true.
// 부서장도, 시스템 관리자도 아니다.
export function canManageLeave(user) {
  return Boolean(user && Array.isArray(user.roles) && user.roles.includes('leave_admin'));
}

// 카드 내역 파일을 가져올 수 있는가. roles 에 card_admin 이 있을 때만 true.
// 이 역할이 있다고 다른 사람의 카드 내역을 보지는 못한다 (목록은 늘 자기 카드만 읽는다).
export function canImportCards(user) {
  return Boolean(user && Array.isArray(user.roles) && user.roles.includes('card_admin'));
}

// 품목·거래처·재고 기록(처음 재고, 들어옴·나감, 되돌리기)을 넣고 바꿀 수 있는가. roles 에 stock_admin 이 있을 때만 true.
// 보는 것은 로그인한 직원 모두 할 수 있어 따로 묻지 않는다.
export function canManageItems(user) {
  return Boolean(user && Array.isArray(user.roles) && user.roles.includes('stock_admin'));
}

// 주문. 부서는 지금 소속의 이름으로 본다. 보는 것은 로그인한 직원 모두 할 수 있어 따로 묻지 않는다.
const SALES = '영업팀';
const SUPPORT = '경영지원팀';

// 주문을 넣고, 나머지를 마무리하고, 취소할 수 있는가. 영업팀이면 만든 사람이 아니어도 된다.
export function canManageOrders(user) {
  return Boolean(user) && user.departmentName === SALES;
}

// 출하를 확정하고, 취소하고, 반품을 받고 살펴볼 수 있는가. 재고 담당만 true.
export function canShip(user) {
  return canManageItems(user);
}

// 다시 주문할 것(79편)을 볼 수 있는가. 재고 담당과 경영지원팀만 true. 아니면 403 이 아니라 없는 주소와 같은 404 다.
export function canSeeReorder(user) {
  return canManageItems(user) || (Boolean(user) && user.departmentName === SUPPORT);
}

// 발주한 물건을 받고, 입고를 취소하고, 나머지를 마무리할 수 있는가. 재고 담당만 true. 발주를 올리는 것은 결재라 여기서 묻지 않는다.
export function canReceive(user) {
  return canManageItems(user);
}

// 재고 조사를 시작하고, 세고, 승인을 요청하고, 그만둘 수 있는가. 재고 담당만 true.
export function canCountStock(user) {
  return canManageItems(user);
}

const isCountApprover = (user) => Boolean(user && Array.isArray(user.roles) && user.roles.includes('count_approver'));

// 재고 조사를 볼 수 있는가. 재고 담당과 재고 조사 승인자만 true.
export function canReadCounts(user) {
  return canCountStock(user) || isCountApprover(user);
}

// 이 조사를 승인·반려할 수 있는가. 승인자만 true 이고, 자기가 시작했거나 한 줄이라도 센 조사는 false.
// 승인을 기다리는 조사인지는 counts.js 가 따로 본다 (403 이 아니라 409).
export function canApproveCount(user, count) {
  if (!count || !isCountApprover(user)) return false;
  return ![count.started_by, ...count.counter_ids].some((id) => same(id, user.id));
}

// 판매 가격과 판매 금액을 볼 수 있는가. 영업팀과 경영지원팀만 true. 원가와 매입 단가는 아래 canSeeCost 다.
export function canSeePrice(user) {
  return Boolean(user) && [SALES, SUPPORT].includes(user.departmentName);
}

// 견적(67편)을 볼 수 있는가. 판매 가격을 보는 사람과 같다. 아니면 403 이 아니라 없는 주소와 같은 404 다.
export function canReadQuotes(user) {
  return canSeePrice(user);
}

// 견적을 만들고, 고치고, 보낸 것으로 기록할 수 있는가. 영업팀이면 만든 사람이 아니어도 된다.
export function canManageQuotes(user) {
  return Boolean(user) && user.departmentName === SALES;
}

// 확인을 기다리는 견적을 돌려보낼 수 있는가. 영업팀 부서장만 true.
export function canSendBackQuote(user) {
  return canManageQuotes(user) && user.isHead === true;
}

// 이 차수를 확인할 수 있는가. 영업팀 부서장만 true 이고, 자기가 만든 견적이나 자기가 마지막으로 적은 차수는 false.
// 확인을 기다리는지는 quotes.js 가 따로 본다 (403 이 아니라 409).
export function canApproveQuote(user, quote, version) {
  return Boolean(quote) && canSendBackQuote(user) && !same(quote.created_by, user.id) && !same(version?.written_by, user.id);
}

// 판매 가격을 넣을 수 있는가. 영업팀만 true.
export function canSetPrice(user) {
  return Boolean(user) && user.departmentName === SALES;
}

// 원가와 그것을 거꾸로 계산할 수 있는 값(이익, 이익률, 재고 금액, 매입 단가와 매입 금액)을 볼 수 있는가. roles 에 cost_viewer 가 있을 때만 true.
// 시스템 관리자도, 부서장도, 재고 담당도 아니다. 원가를 넣는 것도 이 사람이다.
export function canSeeCost(user) {
  return Boolean(user && Array.isArray(user.roles) && user.roles.includes('cost_viewer'));
}

// 이 폐기를 확인할 수 있는가. 원가 담당만 true 이고, 자기가 검수해서 버린 것은 false.
// 확인이 필요한 폐기인지는 margins.js 가 따로 본다 (403 이 아니라 409).
export function canReviewLoss(user, loss) {
  return Boolean(loss) && canSeeCost(user) && !same(loss.checked_by, user.id);
}

// 이 결재 문서에 적힌 매입 단가를 볼 수 있는가. 자기가 적었거나 승인할 숫자이므로 올린 사람과 결재선의 사람은 역할이 없어도 본다.
// 참조자는 문서를 읽어도 단가는 못 본다. 문서를 읽을 수 있는지는 canReadApproval 이 따로 본다.
export function canSeeDocCost(user, doc) {
  if (!user || !doc) return false;
  return canSeeCost(user) || isRequester(user, doc) || isInLine(user, doc);
}

// 출하를 판매로 적을 수 있는가. 경영지원팀만 true.
export function canRecordSales(user) {
  return Boolean(user) && user.departmentName === SUPPORT;
}

// 판매 기록과 아직 적지 않은 출하를 볼 수 있는가. 영업팀과 경영지원팀만 true.
export function canReadSales(user) {
  return Boolean(user) && [SALES, SUPPORT].includes(user.departmentName);
}

// 받을 돈을 볼 수 있는가. 판매를 보는 사람과 같다.
export function canReadDues(user) {
  return canReadSales(user);
}

// 거래처의 잔액표를 확정할 수 있는가. 경영지원팀만 true. 잔액표와 연락 기록을 보고, 연락을 적는 것은 canReadDues 다.
export function canFreezeStatement(user) {
  return Boolean(user) && user.departmentName === SUPPORT;
}

// 약속한 날이 많이 지난 거래처를 알림함에서 보는가. 지금 영업팀과 경영지원팀의 부서장만 true.
export function canSeeLatePromises(user) {
  return Boolean(user) && user.isHead === true && [SALES, SUPPORT].includes(user.departmentName);
}

// 거래처 연락 기록(66편)의 화면을 쓸 수 있는가. 영업팀만 true. 어느 거래처에든 적을 수 있다. 돈의 약속을 적는 연락 기록(37편, canReadDues)과는 따로다.
export function canUsePartnerLogs(user) {
  return Boolean(user) && user.departmentName === SALES;
}

// 거래처의 담당이 될 수 있는 사람(SQL 조건): 영업팀의 재직자. users 의 별칭을 받는다.
// 담당으로 적혀 있어도 이 조건에 맞지 않으면 담당으로 치지 않는다. 아래 함수들의 owner 는 이 조건을 거친 지금 담당({ user_id })이나 null 이다.
export const partnerOwnerOk = (u) => `(${employed(u)} AND ${u}.department_id IN (SELECT id FROM departments WHERE name = '${SALES}'))`;

// 이 연락 기록(과 거기 딸린 다음 연락)을 볼 수 있는가. 적은 사람과 그 거래처의 지금 담당만 true. 부서장도 아니다.
export function canReadPartnerLog(user, log, owner) {
  if (!log || !canUsePartnerLogs(user)) return false;
  return same(log.created_by, user.id) || same(owner?.user_id, user.id);
}

// 위의 규칙을 SQL 로 적은 것. 둘은 늘 같은 결과여야 하므로 하나를 바꾸면 같이 바꾼다. 영업팀인지는 부르기 전에 canUsePartnerLogs 로 본다.
// 기록의 별칭과, 보는 사람의 번호, 지금 담당의 번호(없으면 NULL)가 든 자리를 받는다.
export const readablePartnerLog = (log, me, owner) => `(${log}.created_by = ${me} OR coalesce(${owner} = ${me}, false))`;

// 이 거래처의 다음 연락을 끝내고 미룰 수 있는가. 지금 담당만 true. 적은 사람이어도 담당이 아니면 false.
export function canCloseFollow(user, owner) {
  return canUsePartnerLogs(user) && same(owner?.user_id, user.id);
}

// 이 거래처의 담당을 바꿀 수 있는가. 지금 담당과 영업팀 부서장만 true. 담당이 없으면 부서장만.
export function canChangePartnerOwner(user, owner) {
  return canUsePartnerLogs(user) && (user.isHead === true || same(owner?.user_id, user.id));
}

// 계약(69편). contract 에는 owner_id(맡은 사람)와 head_id(맡은 사람의 지금 부서의 부서장, 없으면 null)가 있다.
export const isContractOwner = (user, contract) => Boolean(user && contract) && same(contract.owner_id, user.id);
export const isContractHead = (user, contract) => Boolean(user && contract) && same(contract.head_id, user.id);

// 계약을 넣고, 고치고, 연장이나 끝냄을 적을 수 있는가. 경영지원팀만 true.
export function canManageContracts(user) {
  return Boolean(user) && user.departmentName === SUPPORT;
}

// 이 계약을 볼 수 있는가. 경영지원팀, 맡은 사람, 맡은 사람의 지금 부서장만 true. 아니면 없는 주소와 같은 404 다.
export function canReadContract(user, contract) {
  if (!user || !contract) return false;
  return canManageContracts(user) || isContractOwner(user, contract) || isContractHead(user, contract);
}

// 위의 규칙을 SQL 로 적은 것. 둘은 늘 같은 결과여야 하므로 하나를 바꾸면 같이 바꾼다.
// 계약의 별칭과, 보는 사람의 번호, 그 사람이 canManageContracts 인지가 든 자리를 받는다.
export const readableContract = (c, me, manages) => `(${manages} OR ${c}.owner_id = ${me} OR coalesce(${c}.head_id = ${me}, false))`;

// '봤음' 을 누르고, 상대에게 통지한 것을 적을 수 있는가. 맡은 사람과 경영지원팀만 true. 부서장은 아니다.
export function canTellContract(user, contract) {
  return isContractOwner(user, contract) || (Boolean(contract) && canManageContracts(user));
}

// 계속 쓸지 정할 수 있는가. 맡은 사람과 그 부서장만 true. 경영지원팀이라고 되지 않는다.
export function canDecideContract(user, contract) {
  return isContractOwner(user, contract) || isContractHead(user, contract);
}

// 메뉴와 홈에 계약이 나오는가. seesContracts(볼 계약이 있나)는 contracts.js 의 withContracts 가 요청마다 넣는다.
export function canSeeContracts(user) {
  return canManageContracts(user) || Boolean(user?.seesContracts);
}

// 고객 문의(70편)를 보고, 새로 적고, 고객이 한 말과 메모를 적을 수 있는가. 영업팀이면 맡은 사람이 아니어도 된다. 아니면 없는 주소와 같은 404 다.
export function canUseInquiries(user) {
  return Boolean(user) && user.departmentName === SALES;
}

// 문의를 맡을 수 있는 사람(SQL 조건): 영업팀의 재직자. 거래처의 담당과 같은 조건이다.
export const inquiryOwnerOk = partnerOwnerOk;

// 답한 것으로 적고, 답할 날과 맡은 사람을 바꾸고, 끝낼 수 있는가. 맡은 사람과 영업팀 부서장만 true.
export function canAnswerInquiry(user, inquiry) {
  return Boolean(inquiry) && canUseInquiries(user) && (user.isHead === true || same(inquiry.owner_id, user.id));
}

// 매달 하는 일(71편)을 볼 수 있는가. 지금 그 부서의 사람만 true. 아니면 없는 주소와 같은 404 다.
// routine 은 일이나 그 회차다. 둘 다 department_id 와 owner_id 가 있다. 아래의 함수들은 모두 볼 수 있는 사람 가운데에서 정한다.
export function canReadRoutine(user, routine) {
  return Boolean(user && routine) && same(routine.department_id, user.departmentId);
}
const isRoutineLead = (user, routine) => canReadRoutine(user, routine) && (user.isHead === true || same(routine.owner_id, user.id));

// 매달 하는 일을 맡을 수 있는 사람(SQL 조건): 그 부서의 재직자. users 와 routines 의 별칭을 받는다.
export const routineOwnerOk = (u, r) => `(${employed(u)} AND ${u}.department_id = ${r}.department_id)`;

// 규칙을 고치고 그만둘 수 있는가. 만든 사람, 맡은 사람, 부서장만 true.
export function canManageRoutine(user, routine) {
  return isRoutineLead(user, routine) || (canReadRoutine(user, routine) && same(routine.created_by, user.id));
}

// 회차를 한 것으로 적을 수 있는가. 부서 사람이면 누구나. 맡은 사람이 아니면 화면에 '대신 함' 으로 나온다.
export const canDoRun = canReadRoutine;

// 회차를 건너뛸 수 있는가. 그 회차를 맡은 사람과 부서장만 true.
export const canSkipRun = isRoutineLead;

// 한 것으로 적은 것을 되돌릴 수 있는가. 한 사람, 그 회차를 맡은 사람, 부서장만 true. 며칠 안인지는 routines.js 가 따로 본다 (403 이 아니라 409).
export function canUndoRun(user, run) {
  return isRoutineLead(user, run) || (canReadRoutine(user, run) && same(run.done_by, user.id));
}

// 이미 생긴 회차의 맡은 사람을 바꿀 수 있는가. 부서장만 true.
export function canChangeRunOwner(user, run) {
  return canReadRoutine(user, run) && user.isHead === true;
}

// 처음 받을 돈(이 화면을 쓰기 전부터 있던 외상값)을 넣을 수 있는가. 경영지원팀만 true.
export function canAddOpeningDue(user) {
  return Boolean(user) && user.departmentName === SUPPORT;
}

// 입금을 적고, 잇고, 풀고, 취소하고, 충당하고, 통장 파일을 올려 확인 필요한 줄을 정할 수 있는가. 경영지원팀만 true. 보는 것은 canReadDues 다.
export function canRecordPayment(user) {
  return Boolean(user) && user.departmentName === SUPPORT;
}

// 이만큼의 차액을 정리할 수 있는가. 한도까지는 입금을 적는 사람 누구나, 그보다 크면 그 가운데 마감 담당만 true. 한도는 payments.js 에 있다.
export function canWriteOff(user, amount) {
  return canRecordPayment(user) && (amount <= WRITEOFF_FREE_MAX || canCloseMonth(user));
}

// 달을 마감할 수 있는가. roles 에 closer 가 있을 때만 true. 부서장이라고, 시스템 관리자라고 되지 않는다.
export function canCloseMonth(user) {
  return Boolean(user && Array.isArray(user.roles) && user.roles.includes('closer'));
}

// 마감한 달에서 빠진 것을 정정으로 적을 수 있는가. 경영지원팀만 true.
export function canCorrect(user) {
  return Boolean(user) && user.departmentName === SUPPORT;
}

// 마감과 정정을 볼 수 있는가. 경영지원팀과 마감 담당만 true.
export function canReadClosing(user) {
  return canCorrect(user) || canCloseMonth(user);
}

// 부서의 달 예산(78편)을 정하고 바꿀 수 있는가. 경영지원팀 부서장만 true. 자기 부서 것도 된다.
export function canSetBudget(user) {
  return Boolean(user) && user.isHead === true && user.departmentName === SUPPORT;
}

// 이 부서의 예산과 세 숫자를 볼 수 있는가. 지금 그 부서의 사람과, 예산을 정하는 사람만 true. 아니면 없는 주소와 같은 404 다.
export function canSeeBudget(user, departmentId) {
  return Boolean(user) && (same(departmentId, user.departmentId) || canSetBudget(user));
}

// 이 부서에서 올린 경비를 남의 것까지 줄마다 볼 수 있는가. 그 부서의 부서장만 true. 예산을 정하는 사람도 다른 부서의 줄은 못 본다.
export function canSeeBudgetLines(user, departmentId) {
  return Boolean(user) && user.isHead === true && same(departmentId, user.departmentId);
}

// 공급처의 명세서를 적고, 차이를 정하고, 지급을 요청하고, 이체한 결과를 적을 수 있는가. roles 에 payer 가 있을 때만 true.
// 원가 담당이라고 되지 않는다. 이 역할이 있다고 다른 화면의 원가(canSeeCost)가 보이지도 않는다.
export function canManagePayables(user) {
  return Boolean(user && Array.isArray(user.roles) && user.roles.includes('payer'));
}

const isPayApprover = (user) => Boolean(user && Array.isArray(user.roles) && user.roles.includes('pay_approver'));

// 이 지급을 승인할 수 있는가. 지급 승인자만 true 이고, 자기가 요청한 지급은 false.
// 승인을 기다리는 지급인지는 payables.js 가 따로 본다 (403 이 아니라 409).
export function canApprovePayment(user, payment) {
  if (!payment || !isPayApprover(user)) return false;
  return !same(payment.requested_by, user.id);
}

// 아직 보내지 않은 지급을 그만둘 수 있는가. 지급 담당과, 승인하지 않기로 한 지급 승인자만 true.
export function canStopPayment(user) {
  return canManagePayables(user) || isPayApprover(user);
}

// 줄 돈(명세서와 지급)을 볼 수 있는가. 지급 담당과 지급 승인자, 원가 담당만 true.
export function canReadPayables(user) {
  return canManagePayables(user) || isPayApprover(user) || canSeeCost(user);
}

// 입사 예정자를 넣고, 계정을 만들고, 입사함으로 바꾸고, 취소할 수 있는가. roles 에 hr_manager 가 있을 때만 true.
// 계정을 관리하는 system_admin 과는 따로다. 보는 것은 로그인한 직원 모두 할 수 있어 따로 묻지 않는다.
export function canManageOnboarding(user) {
  return Boolean(user && Array.isArray(user.roles) && user.roles.includes('hr_manager'));
}

// 입사 준비의 이 할 일을 끝내고 되돌릴 수 있는가. 지금 맡은 부서에 있는 사람만 true. 인사 담당이라고 다른 부서 일을 끝내지는 못한다.
// 이미 끝냈는지, 손으로 끝낼 수 있는 일인지는 onboarding.js 가 따로 본다 (403 이 아니라 409).
export function canDoOnboardingTask(user, task) {
  return Boolean(user && task) && same(task.department_id, user.departmentId);
}

// 인사 담당으로서 직원 정보를 보고, 이름·입사일 요청을 볼 수 있는가. roles 에 hr_manager 가 있을 때만 true. 시스템 관리자도, 연차 담당도 아니다.
// 어느 칸을 누가 보는지는 people-fields.js 의 표에 있다. 연락처를 고치는 것은 본인뿐이라 따로 묻지 않는다.
export function canManagePeople(user) {
  return Boolean(user && Array.isArray(user.roles) && user.roles.includes('hr_manager'));
}

// 이 이름·입사일 요청을 처리할 수 있는가. 인사 담당만 true 이고, 자기 요청은 false.
// 아직 처리 안 된 요청인지는 people.js 가 따로 본다 (403 이 아니라 409).
export function canDecidePeopleRequest(user, request) {
  return Boolean(request) && canManagePeople(user) && !same(request.user_id, user.id);
}

// 이 사람에게 비밀번호를 다시 정하는 번호(59편)를 줄 수 있는가. 인사 담당만 true 이고, 자기 것은 false.
// 재직 중인지는 passwords.js 가 따로 본다 (403 이 아니라 409).
export function canGivePasswordCode(user, person) {
  return Boolean(person) && canManagePeople(user) && !same(person.id, user.id);
}

// 인사 발령을 보고, 넣고, 취소하고, 다시 시도할 수 있는가. roles 에 hr_manager 가 있을 때만 true. 바로 옮기는 시스템 관리자(canManageUsers)와는 따로다.
export function canManagePersonnel(user) {
  return Boolean(user && Array.isArray(user.roles) && user.roles.includes('hr_manager'));
}

// 이 직원에게 예정된 발령이 있는지 볼 수 있는가. 본인과 인사 담당만 true. 아니면 있다는 것도 알리지 않는다.
export function canSeeScheduledOrders(user, targetUserId) {
  if (!user) return false;
  return same(targetUserId, user.id) || canManagePersonnel(user);
}

const isHr = (user) => Boolean(user && Array.isArray(user.roles) && user.roles.includes('hr_manager'));

// 근무 확인(45편). person 에는 user_id, is_hr(인사 담당인가), head_id(지금 속한 부서의 부서장), other_head_id(번호가 가장 작은 다른 부서의 부서장)가 있다.
// 이 사람의 확인거리에 결론을 적을 수 있는가. 자기 것은 누구도 못 한다. 부서장이 정하고, 부서장 자신의 것은 인사 담당이 정한다.
// 그 부서장이 인사 담당이기도 하면 다른 부서의 부서장 한 명이 정한다. 부서장이 비어 있을 때도 부서장 자신의 것과 같은 길로 간다.
export function canDecideWorkCheck(user, person) {
  if (!user || !person || same(person.user_id, user.id)) return false;
  if (person.head_id !== null && !same(person.head_id, person.user_id)) return same(person.head_id, user.id);
  if (person.is_hr) return same(person.other_head_id, user.id);
  return isHr(user);
}

// 확인거리에 답할 수 있는가. 본인만 true. 부서장도 인사 담당도 대신 적지 못한다.
export function canAnswerWorkCheck(user, person) {
  return Boolean(user && person) && same(person.user_id, user.id);
}

// 이 사람의 근무 확인을 볼 수 있는가. 본인, 지금 속한 부서의 부서장, 인사 담당, 그리고 결론을 적어야 하는 사람만 true.
export function canReadWorkCheck(user, person) {
  if (!user || !person) return false;
  return canAnswerWorkCheck(user, person) || same(person.head_id, user.id) || isHr(user) || canDecideWorkCheck(user, person);
}

// 이 사람의 월 근무(46편)를 볼 수 있는가. 본인, 지금 속한 부서의 부서장, 인사 담당만 true. person 은 근무 확인과 같은 모양이다.
// 확인거리의 결론만 맡은 다른 부서의 부서장(other_head_id)은 그 확인거리만 보고 한 달치는 보지 못한다.
export function canReadWorkMonth(user, person) {
  if (!user || !person) return false;
  return same(person.user_id, user.id) || same(person.head_id, user.id) || isHr(user);
}

// 월 근무를 마감할 수 있는가. 인사 담당만 true. 판매·재고의 마감(canCloseMonth)과는 따로다.
export function canCloseWorkMonth(user) {
  return isHr(user);
}

// 마감한 달의 이 사람 것에 정정을 적을 수 있는가. 인사 담당만 true 이고, 자기 것은 false.
export function canAdjustWorkMonth(user, person) {
  return Boolean(person) && isHr(user) && !same(person.user_id, user.id);
}

// 월급(47편)을 계산하고, 급여 조건과 요율을 넣고, 수당과 기타 줄을 적을 수 있는가. roles 에 payroll_manager 가 있을 때만 true.
// 직원 정보의 업무 칸(사번, 입사일)도 모두의 것을 본다. 개인 칸은 아니다 (people-fields.js).
export function canManagePayroll(user) {
  return Boolean(user && Array.isArray(user.roles) && user.roles.includes('payroll_manager'));
}

// 월급 화면을 볼 수 있는가. 급여 담당과 급여 확정(payroll_approver)만 true. 시스템 관리자도, 인사 담당도, 본인도 아니다.
export function canReadPayroll(user) {
  return canManagePayroll(user) || canDecidePayroll(user);
}

// 올라온 월급을 확정하거나 돌려보낼 수 있는가 (48편). 자기가 올린 것은 확정하지 못하는데, 그것은 올린 사람을 아는 pay-runs.js 가 막는다.
export function canDecidePayroll(user) {
  return Boolean(user && Array.isArray(user.roles) && user.roles.includes('payroll_approver'));
}

// 달라진 사람에 '봤음' 을 누를 수 있는가. person { userId, approver(급여 확정 담당인가) }, run { submitted_by }.
// 누구도 자기 것은 못 누른다. 올린 사람이 아닌 급여 확정 담당이 누르고, 급여 확정 담당의 것은 급여 담당도 누른다.
export function canMarkPaySeen(user, person, run) {
  if (!user || same(person.userId, user.id)) return false;
  return (canDecidePayroll(user) && !same(run.submitted_by, user.id)) || (person.approver && canManagePayroll(user));
}

// 이 명세서(49편)가 자기 것인가. 본인은 까닭 없이 본다. 제공했는지는 payslips.js 가 따로 본다.
export function isOwnPayslip(user, slip) {
  return Boolean(user && slip) && same(slip.user_id, user.id);
}

// 남의 명세서를 까닭을 적고 열 수 있는가. 급여 담당과 급여 확정 담당만 true. 시스템 관리자나 인사 담당이라는 이유로는 안 된다.
export function canOpenPayslip(user, slip) {
  return Boolean(slip) && canReadPayroll(user) && !isOwnPayslip(user, slip);
}

// 이 직원의 연차를 볼 수 있는가. 본인과 연차 담당만 true.
export function canReadLeave(user, targetUserId) {
  if (!user) return false;
  return same(targetUserId, user.id) || canManageLeave(user);
}

// 이 직원의 연차를 조정할 수 있는가. 연차 담당만 true 이고, 자기 연차는 담당이어도 false.
export function canAdjustLeave(user, targetUserId) {
  return canManageLeave(user) && !same(targetUserId, user.id);
}

// 비품(55편)을 넣고, 내주고, 쓰지 않음으로 바꿀 수 있는가. roles 에 asset_admin 이 있을 때만 true. 재고 담당(stock_admin)과는 따로다.
// 누가 무엇을 빌려 쓰고 있는지는 재직자 모두가 보므로 따로 묻지 않는다.
export function canManageAssets(user) {
  return Boolean(user && Array.isArray(user.roles) && user.roles.includes('asset_admin'));
}

// 돌아온 물건을 '받았음' 할 수 있는가. 비품 담당만 true 이고, 자기가 빌린 것은 담당이어도 false.
export function canReceiveLoan(user, loan) {
  return Boolean(loan) && canManageAssets(user) && !same(loan.user_id, user.id);
}

// '반납했어요' 를 누를 수 있는가. 빌린 본인만 true. 담당도 대신 누르지 않는다 (물건을 손에 받았으면 바로 '받았음' 이다).
export function canReturnLoan(user, loan) {
  return Boolean(user && loan) && same(loan.user_id, user.id);
}

// 예약을 취소할 수 있는가. 예약한 본인과 비품 담당만 true.
export function canCancelLoan(user, loan) {
  return Boolean(user && loan) && (same(loan.user_id, user.id) || canManageAssets(user));
}

// 어디에 두었는지와 상태 메모를 볼 수 있는가. 빌린 본인과 비품 담당만 true.
export function canSeeLoanNotes(user, loan) {
  return Boolean(user && loan) && (same(loan.user_id, user.id) || canManageAssets(user));
}

// 회의록(72편)을 볼 수 있는가. 그 회의의 참석자만 true 이고, 부서장이어도 참석하지 않았으면 false. people_ids 에는 적은 사람도 들어 있다.
export function canReadMeeting(user, meeting) {
  return Boolean(user && meeting) && meeting.people_ids.some((id) => same(id, user.id));
}

// 회의록을 고칠 수 있는가. 적은 사람만 true.
export function canEditMeeting(user, meeting) {
  return canReadMeeting(user, meeting) && same(meeting.written_by, user.id);
}

// 회의의 할 일에서 맡은 사람을 바꿀 수 있는가. 그 일이 처음 적혔거나 이어진 회의의 회의록을 적은 사람만 true.
// 맡은 사람이 정말 퇴사했는지는 meetings.js 가 따로 본다 (403 이 아니라 409).
export function canChangeActionOwner(user, action) {
  return Boolean(user && action) && action.writer_ids.some((id) => same(id, user.id));
}

// 회의의 할 일을 끝내고, 안 하기로 하고, 날짜를 바꿀 수 있는가. 맡은 사람과 위의 회의록을 적은 사람만 true.
export function canChangeAction(user, action) {
  return canChangeActionOwner(user, action) || (Boolean(user && action) && same(action.owner_id, user.id));
}

// 교육(73편)을 만들 수 있는가. 경영지원팀만 true. 보고 신청하는 것은 재직자 누구나 된다.
export function canCreateCourse(user) {
  return Boolean(user) && user.departmentName === SUPPORT;
}

// 교육의 명단을 보고, 정원을 늘리고, 교육을 취소할 수 있는가. 담당(만든 사람)만 true. 같은 경영지원팀이어도 false.
export function canManageCourse(user, course) {
  return Boolean(user && course) && same(course.owner_id, user.id);
}

// 택배(74편)를 가져갈 수 있는가. 받을 사람 본인과, 지금 받을 사람과 같은 부서인 사람만 true. 화면의 단추와 저장이 모두 이것을 쓴다.
// 상태와 받을 사람의 퇴사는 보지 않는다. 그것은 아무도 못 하는 일이라 parcels.js 가 409 로 먼저 답한다.
export function canTakeParcel(user, parcel) {
  return Boolean(user && parcel) && (same(parcel.owner_id, user.id) || same(parcel.owner_department_id, user.departmentId));
}

// 대신 가져간 사람에게서 '받았음' 을 누를 수 있는가. 받을 사람만 true. 대신 가져간 사람은 끝낼 수 없다.
export function canGetParcel(user, parcel) {
  return Boolean(user && parcel) && same(parcel.owner_id, user.id);
}

// '여기 다시 둠' 을 누를 수 있는가. 지금 대신 가지고 있는 사람만 true.
export function canPutBackParcel(user, parcel) {
  return Boolean(user && parcel) && same(parcel.holder_id, user.id);
}

// 택배를 모두 보고 돌려보낼 수 있는가. 경영지원팀만 true.
export function canManageParcels(user) {
  return Boolean(user) && user.departmentName === SUPPORT;
}

// 둔 곳을 옮겨 적을 수 있는가. 적은 사람, 받을 사람, 경영지원팀만 true.
export function canMoveParcel(user, parcel) {
  return Boolean(user && parcel) && (same(parcel.created_by, user.id) || same(parcel.owner_id, user.id) || canManageParcels(user));
}

// 택배 하나를 볼 수 있는가. 받을 사람, 적은 사람, 지금 가지고 있는 사람, 경영지원팀은 늘 true.
// 지금 받을 사람과 같은 부서인 사람은 안 끝난 것과 자기가 가져간 적이 있는 것만 true. taker_ids 는 가져간 적이 있는 사람들이다.
export function canSeeParcel(user, parcel) {
  if (!user || !parcel) return false;
  if (canMoveParcel(user, parcel) || canPutBackParcel(user, parcel)) return true;
  return same(parcel.owner_department_id, user.departmentId)
    && (['here', 'held'].includes(parcel.status) || parcel.taker_ids.some((id) => same(id, user.id)));
}

// 회사 차(75편)를 넣고, 사용 중지하고, 확인할 것을 보고 확인할 수 있는가. 경영지원팀만 true.
export function canManageVehicles(user) {
  return Boolean(user) && user.departmentName === SUPPORT;
}

// 누가 언제 어디에 갔는지와 까닭을 볼 수 있는가. 탄 사람과 경영지원팀만 true. 끝난 운행도 같다. 나머지에게는 숫자만 보인다.
export function canReadTrip(user, trip) {
  return Boolean(user && trip) && (same(trip.driver_id, user.id) || canManageVehicles(user));
}

// 돌아온 계기판을 적거나 고칠 수 있는가. 볼 수 있는 사람과 같다: 탄 사람과, 대신 적는 경영지원팀.
export const canWriteTrip = canReadTrip;

// 고장 신고(84편)의 기계를 넣고, 고쳤다고 적고, 잘못 묶인 사람을 떼어 내고, 누가 신고했는지 볼 수 있는가. 경영지원팀만 true.
// 신고하고 목록을 보는 것은 재직자 누구나 되므로 따로 묻지 않는다.
export function canManageFaults(user) {
  return Boolean(user) && user.departmentName === SUPPORT;
}

// 방문 손님(85편)을 모두 보고, '지금 옴' 으로 바로 적고, 지울 때가 된 기록을 지울 수 있는가. 경영지원팀만 true.
// 오기로 한 손님을 적는 것은 재직자 누구나 되므로 따로 묻지 않는다.
export function canManageVisits(user) {
  return Boolean(user) && user.departmentName === SUPPORT;
}

// '왔음' 과 '나감' 을 누를 수 있는가. 만날 사람과 경영지원팀만 true. 적은 사람이라고 되지 않는다.
export function canReceiveVisit(user, visit) {
  return Boolean(user && visit) && (same(visit.host_id, user.id) || canManageVisits(user));
}

// 방문을 볼 수 있는가. 만날 사람, 적은 사람, 경영지원팀만 true. 아니면 없는 주소와 같은 404 다. 손님 이름은 필요한 사람만 본다.
// 목록은 visits.js 의 seenRows 가 같은 규칙을 SQL 로 적은 것이다. 하나를 바꾸면 같이 바꾼다.
export function canReadVisit(user, visit) {
  return canReceiveVisit(user, visit) || (Boolean(user && visit) && same(visit.created_by, user.id));
}

// 취소할 수 있는가. 볼 수 있는 사람과 같다: 적은 사람, 만날 사람, 경영지원팀.
export const canCancelVisit = canReadVisit;

// 재직증명서(86편)를 모두 볼 수 있는가. 경영지원팀만 true. 신청은 재직자 누구나 자기 것만 되므로 따로 묻지 않는다.
export function canManageCertificates(user) {
  return Boolean(user) && user.departmentName === SUPPORT;
}

// 증명서를 볼 수 있는가. 본인과 경영지원팀만 true. 아니면 없는 주소와 같은 404 다.
export function canReadCertificate(user, cert) {
  return Boolean(user && cert) && (same(cert.user_id, user.id) || canManageCertificates(user));
}

// 내주고, 돌려보내고, 취소할 수 있는가. 경영지원팀만 true 이고 본인 것은 false.
export function canIssueCertificate(user, cert) {
  return Boolean(cert) && canManageCertificates(user) && !same(cert.user_id, user.id);
}

// 신청을 거둘 수 있는가. 본인만 true.
export function canWithdrawCertificate(user, cert) {
  return Boolean(user && cert) && same(cert.user_id, user.id);
}

// 도장(88편)의 담당인가. 경영지원팀만 true. 모두의 신청을 보고, 찍은 부수를 바로잡는다. 신청은 재직자 누구나 되므로 따로 묻지 않는다.
// 지금 상태에서 되는 일인지는 stamps.js 가 따로 본다 (403 이 아니라 409).
export function canManageStamps(user) {
  return Boolean(user) && user.departmentName === SUPPORT;
}

// 이 신청을 한 사람인가. 고치고 그만두는 것은 이 사람만 한다.
export function isStampOwner(user, stamp) {
  return Boolean(user && stamp) && same(stamp.created_by, user.id);
}

// 우리 부서의 신청을 모아 볼 수 있는가. 부서장만 true.
export function canSeeTeamStamps(user) {
  return Boolean(user) && user.isHead === true;
}

// 신청 하나를 볼 수 있는가. 신청한 사람, 신청한 때 부서의 지금 부서장, 경영지원팀만 true. 아니면 없는 주소와 같은 404 다.
export function canReadStamp(user, stamp) {
  if (!user || !stamp) return false;
  return isStampOwner(user, stamp) || canManageStamps(user) || (canSeeTeamStamps(user) && same(stamp.department_id, user.departmentId));
}

// 찍어도 된다고 확인하거나 돌려보낼 수 있는가. 경영지원팀만 true 이고 자기 신청은 false.
export function canCheckStamp(user, stamp) {
  return Boolean(stamp) && canManageStamps(user) && !isStampOwner(user, stamp);
}

// 찍었다고 적을 수 있는가. 신청한 사람과 경영지원팀만 true. 부서장은 아니다.
export function canUseStamp(user, stamp) {
  return Boolean(stamp) && (isStampOwner(user, stamp) || canManageStamps(user));
}

// 허락과 다른 것을 살펴본 것으로 할 수 있는가. 경영지원팀만 true 이고, 마지막으로 부수를 적은 사람은 false.
export function canReviewStamp(user, stamp) {
  return Boolean(stamp) && canManageStamps(user) && !same(stamp.counted_by, user.id);
}

// 유료 프로그램(89편)과 그 값, 누가 자리를 가졌는지를 보고, 넣고, 바꿀 수 있는가. 경영지원팀만 true. 맡은 사람이 아니어도 모두 된다.
// 자기가 가진 자리는 누구나 '내 자리' 에서 보고 답하므로 따로 묻지 않는다.
export function canManageServices(user) {
  return Boolean(user) && user.departmentName === SUPPORT;
}

// 프로그램을 맡을 수 있는 사람(SQL 조건): 경영지원팀의 재직자. users 의 별칭을 받는다.
export const serviceOwnerOk = (u) => `(${employed(u)} AND ${u}.department_id = (SELECT id FROM departments WHERE name = '${SUPPORT}'))`;

// 메뉴에 '내 자리' 를 보일까. hasSeats 는 services.js 의 withServices 가 넣는다.
export function hasOwnSeats(user) {
  return Boolean(user) && user.hasSeats === true;
}

// 세금계산서를 끊었다는 기록(90편)을 보고, 적고, 무를 수 있는가. 경영지원팀만 true. 적은 사람이 아니어도 무를 수 있다.
export function canManageTaxRecords(user) {
  return Boolean(user) && user.departmentName === SUPPORT;
}

// 출장비(91편). 회사 차의 운행(canReadTrip)과는 다른 것이다. trip 에는 user_id 가 들어 있다.
// 모두의 출장비를 보고 정산하는 사람인가. 경영지원팀만 true.
export function canManageTripMoney(user) {
  return Boolean(user) && user.departmentName === SUPPORT;
}

// 간 사람 본인인가. 쓴 돈을 적고, 빼고, 내는 것은 본인만 한다.
export function isTripOwner(user, trip) {
  return Boolean(user && trip) && same(trip.user_id, user.id);
}

// 볼 수 있는가. 본인과 경영지원팀만 true. 부서장도 아니다. 아니면 없는 주소와 같은 404 다.
export function canReadTripMoney(user, trip) {
  return Boolean(trip) && (isTripOwner(user, trip) || canManageTripMoney(user));
}

// 미리 준 돈을 적고, 줄을 정하고, 되돌리고, 확정할 수 있는가. 경영지원팀만 true 이고 자기 출장은 false.
export function canHandleTripMoney(user, trip) {
  return Boolean(trip) && canManageTripMoney(user) && !isTripOwner(user, trip);
}

// 값 비교(92편). check 에는 created_by 가 들어 있다.
// 모두의 비교를 볼 수 있는가. 경영지원팀만 true. 남의 것은 보기만 한다.
export function canSeeAllPriceChecks(user) {
  return Boolean(user) && user.departmentName === SUPPORT;
}

// 만든 사람인가. 받은 값을 넣고, 고치고, 빼고, 고르고, 그만두는 것은 만든 사람만 한다.
export function isPriceCheckOwner(user, check) {
  return Boolean(user && check) && same(check.created_by, user.id);
}

// 볼 수 있는가. 만든 사람과 경영지원팀만 true. 아니면 없는 주소와 같은 404 다.
export function canReadPriceCheck(user, check) {
  return Boolean(check) && (isPriceCheckOwner(user, check) || canSeeAllPriceChecks(user));
}

// 들어올 물건(93편). 이 주문을 볼 수 있는가. 주문은 로그인한 직원 모두가 보므로(27편) 지금은 늘 true 다.
// 주문을 보는 규칙이 생기면 여기를 바꾼다. 들어올 물건의 목록, 숫자, 저장이 모두 이것을 묻는다.
export function canReadOrder(user, order) {
  return Boolean(user && order);
}

// 발주에 들어올 날을 적을 수 있는가. 재고 담당만 true.
export function canSetArrival(user) {
  return canManageItems(user);
}

// 주문을 발주에 잇고, 약속한 날을 고치고, 연락함을 적을 수 있는가. 그 주문을 만든 사람(order_by)과 재고 담당만 true.
export function canHandleWait(user, order) {
  return Boolean(user && order) && (same(order.order_by, user.id) || canManageItems(user));
}

// 이은 것을 끊을 수 있는가. 이은 사람(created_by)과 재고 담당만 true. 주문을 만든 사람이어도 남이 이은 것은 못 끊는다.
export function canUnlinkWait(user, wait) {
  return Boolean(user && wait) && (same(wait.created_by, user.id) || canManageItems(user));
}

// 묶음 찾기(94편)를 보고, 묶음을 올리고, 연락을 적고, 끝낼 수 있는가. 재고 담당과 경영지원팀만 true.
// 아니면 목록은 403, 살펴볼 묶음 하나는 없는 주소와 같은 404 다.
export function canSeeLotChecks(user) {
  return canManageItems(user) || (Boolean(user) && user.departmentName === SUPPORT);
}

// 계좌 변경 확인(95편)을 보고, 적고, 물어본 것을 남기고, 닫을 수 있는가. 경영지원팀만 true.
// 아니면 목록과 새로 적기는 403, 하나는 없는 주소와 같은 404 다.
export function canSeeAccountChanges(user) {
  return Boolean(user) && user.departmentName === SUPPORT;
}

// 횟수권(96편)을 부서와 상관없이 모두 볼 수 있는가. 경영지원팀만 true.
export function canSeeAllPasses(user) {
  return Boolean(user) && user.departmentName === SUPPORT;
}

// 횟수권 하나를 보고 줄을 적을 수 있는가. 지금 부서가 만든 때 넣어 둔 부서와 같은 사람과 경영지원팀. 만든 사람도 부서를 옮기면 못 본다.
// 아니면 없는 주소와 같은 404 다.
export function canSeePass(user, pass) {
  return Boolean(user && pass) && (same(pass.department_id, user.departmentId) || canSeeAllPasses(user));
}

// 자주 묻는 답(97편)을 맡고 있는가. 답을 고치고, 확인하고, 거두는 것은 이 사람만 한다. 보는 것과 적는 것, 말을 남기는 것은 재직자 누구나다.
export function ownsFaq(user, faq) {
  return Boolean(user && faq) && same(faq.owner_id, user.id);
}

// 맡은 사람이 퇴사한 질문을 챙기는가. 경영지원팀만 true.
export function canAssignFaqs(user) {
  return Boolean(user) && user.departmentName === SUPPORT;
}

// 맡은 사람을 바꿀 수 있는가. 맡은 사람이 스스로 넘기고, 퇴사했을 때만 경영지원팀이 정한다.
export function canHandOverFaq(user, faq) {
  return ownsFaq(user, faq) || (Boolean(faq?.owner_left) && canAssignFaqs(user));
}

// 질문을 내릴 수 있는가. 맡은 사람과 경영지원팀.
export function canRetireFaq(user, faq) {
  return ownsFaq(user, faq) || canAssignFaqs(user);
}

// '다른 것 같아요' 로 남긴 말과 누가 남겼는지를 볼 수 있는가. 남긴 사람, 맡은 사람, 경영지원팀. 나머지는 건수만 안다.
export function canSeeFaqDoubt(user, faq, doubt) {
  return Boolean(user && doubt) && (same(doubt.actor_id, user.id) || ownsFaq(user, faq) || canAssignFaqs(user));
}

// 불편 모음(99편)의 글을 묶고, 빼고, 묶음을 끝내고, 잘못 적힌 글을 지울 수 있는가. 시스템 관리자만 true. 아니면 없는 주소와 같은 404 다.
export function canManageFeedback(user) {
  return canManageUsers(user);
}

// 적은 글과 적은 사람을 볼 수 있는가. 본인과 시스템 관리자. 묶음의 제목, 글 수, 사람 수, 답은 재직자 모두가 본다.
export function canReadFeedback(user, feedback) {
  return Boolean(user && feedback) && (same(feedback.actor_id, user.id) || canManageFeedback(user));
}

// 수리 접수(76편)를 보고, 받고, 바꿀 수 있는가. 영업팀이면 맡은 사람이 아니어도 모두 된다. 아니면 없는 주소와 같은 404 다.
export function canUseRepairs(user) {
  return Boolean(user) && user.departmentName === SALES;
}

// 맡긴 물건을 맡을 수 있는 사람(SQL 조건): 영업팀의 재직자. 거래처의 담당과 같은 조건이다.
export const repairOwnerOk = partnerOwnerOk;

// 운영 화면(매일 도는 백업의 상태, 버전과 멈춤, 오류)을 볼 수 있는가. roles 에 operator 가 있을 때만 true. 시스템 관리자라고 보이지 않는다.
export function canSeeOps(user) {
  return Boolean(user && Array.isArray(user.roles) && user.roles.includes('operator'));
}

// 맡길 때 볼 한 장(100편)을 보고, 글을 쓰고, 해 봄을 적을 수 있는가. 운영 담당과 시스템 관리자. 아니면 없는 주소와 같은 404 다.
// 시스템 관리자에게 열리는 것은 이 한 장뿐이다. 다른 운영 화면은 위의 canSeeOps 가 정한다.
export function canSeeHandbook(user) {
  return canSeeOps(user) || canManageUsers(user);
}

// 업무 자료를 한 묶음으로 꺼낼 수 있는가 (65편). roles 에 exporter 가 있을 때만 true. 시스템 관리자라고 되지 않는다.
export function canExport(user) {
  return Boolean(user && Array.isArray(user.roles) && user.roles.includes('exporter'));
}

// 만들어 둔 묶음을 받을 수 있는가. 만든 사람만 true 이고, 그사이에 역할을 거두었으면 false.
export function canDownloadExport(user, made) {
  return Boolean(made) && canExport(user) && same(made.requested_by, user.id);
}
