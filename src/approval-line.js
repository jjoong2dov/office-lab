// 결재선 규칙을 사람으로 푸는 일은 이 파일에만 둔다. 쓰기 화면의 미리 보기와 저장이 같은 함수를 쓴다.
// 부서장은 직급 글자가 아니라 department_heads 의 지금 줄로 찾는다.
import { employed } from './employed.js';

// 이 사람이 이 양식에서 쓰는 규칙 줄(r). 올린 사람 부서 전용 규칙이 한 줄이라도 있으면 그것만, 없으면 모든 부서 규칙(department_id NULL)이다.
// 어느 쪽인지는 금액을 보기 전에 정한다. 전용 규칙이 모두 금액에 걸려 빠져도 모든 부서 규칙으로 넘어가지 않는다.
const MY_RULES = `
       FROM users me
       JOIN approval_line_rules r ON r.form_id = $1
        AND r.department_id IS NOT DISTINCT FROM (
              SELECT max(own.department_id) FROM approval_line_rules own
               WHERE own.form_id = $1 AND own.department_id = me.department_id)`;

// 양식과 올린 사람의 부서와 금액으로 결재선을 푼다. 금액이 min_amount 이상인 단계만 붙는다. 금액이 없으면 0 으로 보므로 min_amount 가 0 인 단계만 붙는다.
// db 는 pool 이나 트랜잭션 client 둘 다 받는다. 잠그지는 않는다 (저장하는 쪽이 잠근다).
//   { ok: true, steps: [{ approverId, departmentId, departmentName, title }] }  순서가 곧 단계 번호(1부터)다.
//   { ok: false, error }  error 는 화면에 그대로 보여 줄 이유다.
export async function resolveApprovalLine(db, { formId, requesterId, amount = 0 }) {
  const fail = (error) => ({ ok: false, error });

  // 단계마다 부서장을 찾을 부서와, 그 부서의 오늘 부서장(없으면 NULL)을 붙인다.
  const { rows } = await db.query(
    `SELECT t.id AS department_id, t.name AS department_name,
            h.id AS head_id, h.display_name, h.title, h.employed, h.department_id AS head_department_id
${MY_RULES}
       JOIN departments t ON t.id = CASE r.approver_kind WHEN 'requester_head' THEN me.department_id ELSE r.approver_department_id END
       LEFT JOIN LATERAL (
              SELECT u.*, ${employed('u')} AS employed FROM department_heads dh JOIN users u ON u.id = dh.user_id
               WHERE dh.department_id = t.id AND dh.starts_on <= current_date
                 AND (dh.ends_on IS NULL OR dh.ends_on > current_date)
               ORDER BY dh.starts_on DESC, dh.id DESC LIMIT 1) h ON true
      WHERE me.id = $2 AND r.min_amount <= $3
      ORDER BY r.step_no`, [formId, requesterId, amount]);
  if (rows.length === 0) return fail('이 양식에 쓸 결재선 규칙이 없습니다. 관리자에게 알려 주세요.');

  const steps = [];
  const seen = new Set([String(requesterId)]);   // 올린 사람 본인의 단계는 건너뛴다
  for (const r of rows) {
    const dept = r.department_name;
    // 풀 수 없는 단계가 하나라도 있으면 건너뛰지 않고 멈춘다. 결재 단계가 소리 없이 빠지면 안 된다.
    if (r.head_id === null) return fail(`${dept}의 부서장 자리가 비어 있어 결재선을 정할 수 없습니다.`);
    if (!r.employed) return fail(`${dept}의 부서장 ${r.display_name}님이 퇴사했거나 첫날 전이라 결재선을 정할 수 없습니다.`);
    if (String(r.head_department_id) !== String(r.department_id)) {
      return fail(`${dept}의 부서장 ${r.display_name}님이 지금 다른 부서에 있어 결재선을 정할 수 없습니다.`);
    }
    if (seen.has(String(r.head_id))) continue;   // 같은 사람은 처음 단계 하나만
    seen.add(String(r.head_id));
    steps.push({ approverId: Number(r.head_id), departmentId: Number(r.department_id), departmentName: dept, title: r.title });
  }
  if (steps.length === 0) return fail('올린 사람 본인을 빼면 결재할 사람이 없어 올릴 수 없습니다.');
  return { ok: true, steps };
}

// 금액 구간마다 푼 결재선 (쓰기 화면의 미리 보기). [{ from, below, line }] 이고 from 이상 below 미만이다. 마지막 구간의 below 는 null.
export async function resolveLineBands(db, { formId, requesterId }) {
  const { rows } = await db.query(
    `SELECT DISTINCT r.min_amount::float8 AS amount ${MY_RULES} WHERE me.id = $2 AND r.min_amount > 0 ORDER BY 1`, [formId, requesterId]);
  const starts = [0, ...rows.map((r) => r.amount)];
  const bands = [];
  for (const [i, from] of starts.entries()) {
    bands.push({ from, below: starts[i + 1] ?? null, line: await resolveApprovalLine(db, { formId, requesterId, amount: from }) });
  }
  return bands;
}
