// 따로 준 역할(user_roles) 살펴보기 (61편): 한 장에 모으고, 거두거나 까닭을 적고 계속 쓰게 한다.
// 살펴볼 것은 잘못된 권한이라는 뜻이 아니다. 저절로 거두지 않는다.
// 누가 할 수 있는지는 policy.js 가 정한다. 까닭은 role_reviews 에만 두고 기록(audit_events)에는 넣지 않는다.
import { record } from './audit.js';
import { withTransaction } from './db.js';
import { TODAY, employed } from './employed.js';
import { countInto } from './menu-counts.js';
import { lockAdmins, hasOtherAdmin } from './org.js';
import { canKeepRole, canManageUsers } from './policy.js';

export const REVIEW_DAYS = 90;   // 계속 쓰기로 하면 며칠 뒤에 다시 보나. 새로 준 역할의 첫 날짜는 DB 트리거(061)가 정한다
export const REASON_MAX = 200;

// 역할의 우리말 이름과 할 수 있는 일. 실제로 되는지는 policy.js 가 정한다. 역할이 늘면 여기에도 더한다.
export const ROLES = {
  system_admin: { label: '시스템 관리자', can: '부서 이동과 퇴사 처리를 하고, 멈춘 결재를 넘기고, 역할을 거둔다' },
  auditor: { label: '감사 담당', can: '누가 무엇을 했는지의 기록을 본다' },
  form_admin: { label: '양식 관리자', can: '결재 양식의 칸을 바꾼다' },
  leave_admin: { label: '연차 담당', can: '모두의 연차를 보고 조정한다' },
  card_admin: { label: '카드 담당', can: '카드 내역 파일을 가져온다' },
  stock_admin: { label: '재고 담당', can: '품목·거래처·재고를 적고, 출하와 입고를 확정하고, 재고를 조사한다' },
  count_approver: { label: '재고 조사 승인자', can: '재고 조사를 승인하거나 반려한다' },
  cost_viewer: { label: '원가 담당', can: '원가와 이익을 보고, 원가를 넣는다' },
  closer: { label: '마감 담당', can: '판매·재고의 달을 마감한다' },
  payer: { label: '지급 담당', can: '공급처의 명세서를 적고 지급을 요청한다' },
  pay_approver: { label: '지급 승인자', can: '공급처에 보낼 지급을 승인한다' },
  hr_manager: { label: '인사 담당', can: '모두의 직원 정보를 보고, 입사 준비와 인사 발령을 하고, 월 근무를 마감한다' },
  payroll_manager: { label: '급여 담당', can: '모두의 월급을 보고 계산한다' },
  payroll_approver: { label: '급여 확정', can: '모두의 월급을 보고 확정한다' },
  asset_admin: { label: '비품 담당', can: '비품을 넣고, 내주고, 받는다' },
  operator: { label: '운영 담당', can: '매일 도는 백업의 상태와 오류 기록을 보고, 오류를 고쳤는지 표시한다' },
  exporter: { label: '반출 담당', can: '모든 부서의 글, 월급, 연락처와 첨부를 한 묶음으로 꺼내 받는다' },
};
export const roleLabel = (role) => ROLES[role]?.label ?? role;

// 업무 오류. status 는 응답 코드, message 는 화면에 보여 줄 말이다.
export class RoleReviewError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const fail = (status, message) => { throw new RoleReviewError(status, message); };

// 살펴볼 까닭. 없으면 빈 배열이다. 화면과 메뉴의 숫자가 이것 하나를 쓴다. DB 도 시계도 쓰지 않는다.
// 날짜는 'YYYY-MM-DD' 글자이고, today 는 한국 날짜다.
export function whyReview(row, today) {
  const why = [];
  if (Number(row.department_id) !== Number(row.checked_department_id)) why.push('moved');
  if (row.review_on <= today) why.push('due');
  if (row.status === 'left') why.push('left');
  return why;
}

// 모든 역할과 까닭(why). 살펴볼 것이 먼저다. last 는 이 역할을 받은 뒤 마지막으로 계속 쓰기로 한 것이다.
export async function listRoles(db) {
  const { rows } = await db.query(
    `SELECT r.user_id, r.role, r.rev, r.checked_department_id, to_char(r.review_on, 'YYYY-MM-DD') AS review_on,
            to_char(${TODAY}, 'YYYY-MM-DD') AS today,
            u.display_name, u.title, u.status, u.department_id, d.name AS department_name, c.name AS checked_department_name,
            k.reason AS last_reason, k.by_name AS last_by, k.decided_on AS last_on
       FROM user_roles r JOIN users u ON u.id = r.user_id
       JOIN departments d ON d.id = u.department_id JOIN departments c ON c.id = r.checked_department_id
       LEFT JOIN LATERAL (
         SELECT v.reason, b.display_name AS by_name, to_char(v.decided_at AT TIME ZONE 'Asia/Seoul', 'YYYY-MM-DD') AS decided_on
           FROM role_reviews v JOIN users b ON b.id = v.decided_by
          WHERE v.user_id = r.user_id AND v.role = r.role AND v.decided = 'keep' AND v.decided_at >= r.granted_at
          ORDER BY v.id DESC LIMIT 1) k ON true
      ORDER BY u.id, r.role`);
  const all = rows.map((r) => ({ ...r, why: whyReview(r, r.today) }));
  return [...all.filter((r) => r.why.length > 0), ...all.filter((r) => r.why.length === 0)];
}

// 메뉴의 관리 옆 숫자: 살펴볼 것. 시스템 관리자에게만.
export function withRoleReviews(pool) {
  return async (req, res, next) => {
    if (canManageUsers(req.user)) {
      await countInto(pool, req, 'roles', async (db) => (await listRoles(db)).filter((r) => r.why.length > 0).length);
    }
    next();
  };
}

function readReason(raw, needed) {
  const text = String(raw ?? '').replace(/\s+/g, ' ').trim();
  if (needed && text === '') fail(400, '계속 쓰는 까닭을 적어 주세요.');
  if ([...text].length > REASON_MAX) fail(400, `까닭은 ${REASON_MAX}자까지 적을 수 있습니다.`);
  if (/\p{Cc}/u.test(text)) fail(400, '까닭에 쓸 수 없는 글자가 있습니다.');
  return text === '' ? null : text;
}

const CHANGED = '보고 있는 사이에 바뀌었습니다. 아래의 지금 상태를 보고 다시 정해 주세요.';

// 역할 하나를 거두거나(revoke) 계속 쓰게(keep) 한다. userId 와 rev 는 숫자다 (rev 를 읽지 못했으면 null).
// 정하는 일은 모두 lockAdmins 로 차례로 된다. 그래서 두 관리자가 서로를 동시에 거두어도 뒤의 것은 앞의 결과를 보고 거절된다.
export async function decideRole(pool, { kind, userId, role, rev, reason, req }) {
  const keep = kind === 'keep';
  await withTransaction(pool, async (client) => {
    await lockAdmins(client);
    // 기다리는 동안 이 사람의 관리자 역할을 다른 사람이 거두었을 수 있다.
    const { rowCount: still } = await client.query(
      `SELECT 1 FROM user_roles r JOIN users u ON u.id = r.user_id WHERE u.id = $1 AND r.role = 'system_admin' AND ${employed('u')}`, [req.user.id]);
    if (still === 0) fail(409, '그사이에 시스템 관리자가 아니게 되어 정하지 못했습니다.');
    // 부서 이동과 섞이지 않게 사람의 줄을 먼저 잠근다 (org.js 의 transferIn 도 사람 → 역할 순서다).
    const { rows: [person] } = await client.query(
      `SELECT u.id, u.status, u.department_id, ${employed('u')} AS employed FROM users u WHERE u.id = $1 FOR SHARE`, [userId]);
    if (!person) fail(404, '없는 직원입니다.');
    if (keep && !canKeepRole(req.user, person)) fail(403, '자기 역할은 스스로 계속 쓰기로 할 수 없습니다. 다른 시스템 관리자가 정해야 합니다.');
    const { rows: [row] } = await client.query('SELECT rev FROM user_roles WHERE user_id = $1 AND role = $2 FOR UPDATE', [userId, role]);
    if (!row || row.rev !== rev) fail(409, CHANGED);
    if (keep && person.status === 'left') fail(409, '퇴사한 사람의 역할은 계속 쓰기로 할 수 없습니다. 거두어 주세요.');
    if (!keep && role === 'system_admin' && person.employed && !await hasOtherAdmin(client, userId)) {
      fail(409, '재직 중인 마지막 시스템 관리자라 거둘 수 없습니다.');
    }
    const text = readReason(reason, keep);
    let reviewOn = null;
    if (keep) {
      ({ rows: [{ review_on: reviewOn }] } = await client.query(
        `UPDATE user_roles SET review_on = ${TODAY} + $3::int, checked_department_id = $4, rev = rev + 1
          WHERE user_id = $1 AND role = $2 RETURNING to_char(review_on, 'YYYY-MM-DD') AS review_on`,
        [userId, role, REVIEW_DAYS, person.department_id]));
    } else {
      await client.query('DELETE FROM user_roles WHERE user_id = $1 AND role = $2', [userId, role]);
    }
    await client.query(
      'INSERT INTO role_reviews(user_id, role, decided, reason, decided_by, review_on) VALUES ($1, $2, $3, $4, $5, $6::date)',
      [userId, role, kind, text, req.user.id, reviewOn]);
    await record(client, req, { action: `role.${kind}`, resourceType: 'user', resourceId: userId, detail: { role } });
  });
}
