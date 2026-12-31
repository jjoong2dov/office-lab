// 직원 정보의 어느 칸을 누가 보는가. 이 표 한 곳에만 적는다. 목록·상세·찾기·내려받기가 모두 여기서 만든 SQL 을 쓴다.
// 볼 수 없는 칸은 화면에서 가리는 것이 아니라 DB 가 값을 돌려주지 않는다. 앱은 그 값을 받은 적이 없다.
import { canManagePayroll, canManagePeople } from './policy.js';

// 묶음마다 보는 사람. 하나라도 맞으면 그 묶음의 칸을 모두 본다. 시스템 관리자(system_admin)는 어디에도 없다.
const GROUPS = {
  public: ['everyone'],
  work: ['self', 'head', 'hr', 'payroll'],
  personal: ['self', 'hr'],
};

// 칸. 적은 순서대로 보인다. sql 의 별칭은 u(users), d(departments), p(people)이고, 빈 값은 빈 글자다.
export const FIELDS = [
  { name: 'display_name', label: '이름', group: 'public', sql: 'u.display_name' },
  { name: 'department', label: '부서', group: 'public', sql: 'd.name' },
  { name: 'title', label: '직급', group: 'public', sql: 'u.title' },
  { name: 'ext', label: '회사 안 번호', group: 'public', sql: 'p.ext' },
  { name: 'staff_no', label: '사번', group: 'work', sql: 'p.staff_no' },
  { name: 'hired_on', label: '입사일', group: 'work', sql: `coalesce(to_char(u.hired_on, 'YYYY-MM-DD'), '')` },
  { name: 'phone', label: '휴대전화', group: 'personal', sql: 'p.phone' },
  { name: 'email', label: '개인 이메일', group: 'personal', sql: 'p.email' },
  { name: 'address', label: '우편 받을 주소', group: 'personal', sql: 'p.address' },
];
export const labelOf = (name) => FIELDS.find((f) => f.name === name).label;

// 보는 사람의 뜻. $1~$5 는 viewerParams 의 순서다. 로그인한 사람의 부서와 부서장인지는 요청마다 DB 에서 다시 읽는다(auth.js).
const VIEWERS = {
  everyone: 'true',
  self: 'u.id = $1::bigint',
  head: '($2::boolean AND u.department_id = $3::bigint)',   // 지금 그 부서의 부서장
  hr: '$4::boolean',   // 인사 담당
  payroll: '$5::boolean',   // 급여 담당 (47편)
};
export const viewerParams = (user) => [user.id, user.isHead === true, user.departmentId, canManagePeople(user), canManagePayroll(user)];

const canSee = (group) => `(${GROUPS[group].map((who) => VIEWERS[who]).join(' OR ')})`;

// SELECT 목록: 볼 수 있을 때만 값이 나오는 칸들과, 묶음마다 볼 수 있는지(can_<묶음>)
export const FIELD_COLUMNS = [
  ...FIELDS.map((f) => `CASE WHEN ${canSee(f.group)} THEN ${f.sql} END AS ${f.name}`),
  ...Object.keys(GROUPS).map((g) => `${canSee(g)} AS can_${g}`),
].join(',\n       ');

// 찾기 조건: 볼 수 있는 칸에 그 글자가 들어 있는가. param 은 찾을 말의 자리($6 같은)다.
export const matches = (param) => `(${FIELDS.map((f) => `(${canSee(f.group)} AND position(lower(${param}::text) IN lower(${f.sql})) > 0)`).join('\n    OR ')})`;

// 읽은 한 사람에게서 볼 수 있는 칸인가. 빈 값과 볼 수 없는 칸을 가르는 데 쓴다.
export const isVisible = (person, field) => person[`can_${field.group}`] === true;
export const visibleFields = (person) => FIELDS.filter((f) => isVisible(person, f));
// 여러 사람 가운데 한 사람이라도 볼 수 있는 칸
export const headerFields = (people) => FIELDS.filter((f) => people.some((p) => isVisible(p, f)));
