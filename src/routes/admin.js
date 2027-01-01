// 관리 화면: 직원 목록, 부서 이동, 퇴사 처리, 퇴사한 담당에게 멈춘 결재 넘기기.
// 모든 경로가 서버에서 canManageUsers() 를 거친다. 아니면 없는 주소와 같은 404 로 답한다.
// 여기서 주는 것은 계정·조직 관리뿐이다. 게시판 열람은 여전히 canReadBoard 가 정한다.
// 부서 이동·퇴사 처리의 ok 기록은 org.js 가 변경과 같은 트랜잭션에서 남긴다. 관리자가 아닌 사람의 시도는 여기서 denied 로 남긴다.
import express from 'express';
import { requireLogin } from '../auth.js';
import { canManageServices, canManageUsers } from '../policy.js';
import { transferUser, offboardUser } from '../org.js';
import { listStuckSteps, reassignStep, ReassignError } from '../approval-reassign.js';
import { countHandover } from '../handover.js';
import { roleLabel } from '../role-reviews.js';
import { countSeatsOf } from '../services.js';
import { record } from '../audit.js';
import { beforeStart, employed } from '../employed.js';
import { layout, esc, csrfField, notFound } from '../views.js';

const TITLE_MAX = 50;
// 변경을 하는 주소 (/admin 뒤쪽). 관리자가 아닌 사람의 시도를 기록할 때 쓴다.
const CHANGE_PATH = /^\/users\/(\d{1,15})\/(transfer|offboard)\/?$/i;
const REASSIGN_PATH = /^\/approvals\/(\d{1,15})\/reassign\/?$/i;

// 주소의 id 는 숫자만 받는다. 아니면 null (→ 404).
const parseId = (v) => (/^\d{1,15}$/.test(String(v)) ? Number(v) : null);
const len = (s) => [...s].length;
// 기다린 시간을 큰 단위 두 개까지 (예: 3일 4시간)
function fmtWait(seconds) {
  const m = Math.floor(seconds / 60);
  if (m < 60) return `${m}분`;
  if (m < 24 * 60) return `${Math.floor(m / 60)}시간 ${m % 60}분`;
  return `${Math.floor(m / 1440)}일 ${Math.floor((m % 1440) / 60)}시간`;
}
const statusTag = (u) => {
  if (u.status === 'left') return '<span class="tag gray">퇴사</span>';
  return u.before_start ? `<span class="tag amber">첫날 전</span> <span class="meta">${u.starts_on} 부터</span>` : '<span class="tag">재직</span>';
};
const roleTags = (roles) => roles.map((r) => `<span class="tag amber">${esc(roleLabel(r))}</span>`).join(' ');

export function adminRoutes(pool) {
  const r = express.Router();

  // /admin 아래는 전부 여기서 먼저 걸러진다. 로그인하지 않았으면 로그인 화면으로, 관리자가 아니면 404.
  // 관리자가 아닌 사람이 변경을 시도했으면 denied 로 기록한다 (그 직원이나 문서가 실제로 있을 때만).
  r.use('/admin', requireLogin, async (req, res, next) => {
    if (canManageUsers(req.user)) return next();
    const m = req.method === 'POST' ? req.path.match(CHANGE_PATH) : null;
    if (m) {
      const { rows } = await pool.query('SELECT id FROM users WHERE id = $1', [Number(m[1])]);
      if (rows[0]) {
        await record(pool, req, {
          action: `user.${m[2].toLowerCase()}`, resourceType: 'user', resourceId: rows[0].id, result: 'denied',
        });
      }
    }
    const a = req.method === 'POST' ? req.path.match(REASSIGN_PATH) : null;
    if (a) {
      const { rows } = await pool.query('SELECT id FROM approval_docs WHERE id = $1', [Number(a[1])]);
      if (rows[0]) {
        await record(pool, req, { action: 'approval.reassign', resourceType: 'approval', resourceId: rows[0].id, result: 'denied' });
      }
    }
    notFound(req, res);
  });

  // 한 사람과 화면에 필요한 것(소속 이력, 부서 목록)을 읽는다. 없으면 null.
  async function findUser(rawId) {
    const id = parseId(rawId);
    if (id === null) return null;
    const { rows } = await pool.query(
      `SELECT u.id, u.username, u.display_name, u.title, u.status, u.department_id, d.name AS department_name,
              to_char(u.left_on, 'YYYY-MM-DD') AS left_on, to_char(u.starts_on, 'YYYY-MM-DD') AS starts_on, ${beforeStart('u')} AS before_start,
              ARRAY(SELECT role FROM user_roles WHERE user_id = u.id ORDER BY role) AS roles
         FROM users u JOIN departments d ON d.id = u.department_id
        WHERE u.id = $1`, [id]);
    return rows[0] || null;
  }

  async function userPage(req, user, { error = '', form = {} } = {}) {
    // 소속 이력: 최근 것이 위로. 날짜는 DB 에서 글자로 받아 시간대에 흔들리지 않게 한다.
    const { rows: history } = await pool.query(
      `SELECT d.name AS department_name, a.title,
              to_char(a.starts_on, 'YYYY-MM-DD') AS starts_on, to_char(a.ends_on, 'YYYY-MM-DD') AS ends_on
         FROM org_assignments a JOIN departments d ON d.id = a.department_id
        WHERE a.user_id = $1
        ORDER BY a.starts_on DESC, a.id DESC`, [user.id]);
    const { rows: depts } = await pool.query('SELECT id, name FROM departments ORDER BY id');
    const remain = await countHandover(pool, user.id);
    const seats = canManageServices(req.user) ? await countSeatsOf(pool, user.id) : null;   // 유료 프로그램의 자리 (89편). 경영지원팀에게만 보인다
    const active = user.status !== 'left' && !user.before_start;
    const isMe = Number(user.id) === req.user.id;
    const deptId = String(form.department_id ?? user.department_id);
    const title = form.title ?? user.title;
    return layout(req, {
      title: `${user.display_name} · 관리`, active: 'admin',
      body: `<p class="meta"><a href="/admin/users">직원 목록</a></p>
<h1>${esc(user.display_name)} ${esc(user.title)}</h1>
${error ? `<p class="error">${esc(error)}</p>` : ''}
<div class="card"><h2>계정</h2>
<dl><dt>아이디</dt><dd>${esc(user.username)}</dd><dt>소속</dt><dd>${esc(user.department_name)}</dd><dt>직급</dt><dd>${esc(user.title)}</dd>
<dt>상태</dt><dd>${statusTag(user)}${user.left_on ? ` <span class="meta">${esc(user.left_on)} 부터 직원이 아님</span>` : ''}</dd>
<dt>역할</dt><dd>${user.roles.length ? roleTags(user.roles) : '<span class="meta">없음</span>'}</dd></dl></div>
<h2>소속 이력</h2>
<table><thead><tr><th>부서</th><th>직급</th><th>시작일</th><th>종료일 <small>(이날부터 다른 소속)</small></th></tr></thead><tbody>
${history.map((a) => `<tr><td>${esc(a.department_name)}</td><td>${esc(a.title)}</td><td>${esc(a.starts_on)}</td>
<td>${a.ends_on === null ? '<span class="tag">현재</span>' : esc(a.ends_on)}</td></tr>`).join('\n')}
</tbody></table>
<div class="card"><h2>남은 것</h2><p>안 넘긴 업무 ${remain.tasks}건 · 안 돌려준 비품 ${remain.assets}개</p>
<p class="meta">남아 있어도 부서 이동과 퇴사 처리는 할 수 있다. 업무는 본인이 넘기고, 퇴사한 뒤에는 부서장이나 인사 담당이 넘긴다. 시스템 관리자에게는 수만 보인다.</p>
${seats === null ? '' : `<p>유료 프로그램의 자리 <b data-held-seats="${seats}">${seats}개</b></p>
<p class="meta">퇴사 처리를 해도 자리는 저절로 거두지 않는다. <a href="/services">유료 프로그램</a>에서 살펴본다.</p>`}</div>
${active ? `<form class="card" method="post" action="/admin/users/${user.id}/transfer">
${csrfField(req)}
<h2>부서 이동</h2>
<p class="meta">오늘 날짜로 옮긴다. 지난 글에 남은 소속은 바뀌지 않는다.</p>
<label>부서 <select name="department_id" required>
${depts.map((d) => `<option value="${d.id}"${String(d.id) === deptId ? ' selected' : ''}>${esc(d.name)}</option>`).join('\n')}
</select></label>
<label>직급 <input name="title" value="${esc(title)}" maxlength="${TITLE_MAX}"></label>
<button class="primary">옮기기</button>
</form>
<div class="card"><h2>퇴사 처리</h2>
${isMe ? '<p class="notice">자기 자신은 퇴사 처리할 수 없습니다. 다른 시스템 관리자에게 맡기세요.</p>'
    : `<p class="meta">로그인을 막고 열려 있는 로그인도 끊는다. 계정과 쓴 글은 남는다. 되돌리는 화면은 없다.</p>
<form class="inline" method="post" action="/admin/users/${user.id}/offboard">
${csrfField(req)}
<button class="danger">퇴사 처리</button>
</form>`}</div>` : `<p class="notice">${user.before_start ? '아직 첫날 전인 사람입니다. 오지 않게 됐으면 인사 담당이 입사 준비에서 취소합니다.' : '퇴사한 사람입니다.'} 부서 이동과 퇴사 처리를 할 수 없습니다.</p>`}`,
    });
  }

  // org.js 가 던진 업무 오류(문구가 있는 Error)는 400 으로 화면에 보여 준다. DB 오류(code 가 있다)는 그대로 500 으로 넘긴다.
  async function fail(req, res, user, e, form) {
    if (e.code) throw e;
    const fresh = (await findUser(user.id)) || user;
    res.status(400).send(await userPage(req, fresh, { error: e.message, form }));
  }

  // 직원 목록. 퇴사한 사람도 함께 보여 준다.
  r.get('/admin/users', async (req, res) => {
    const { rows } = await pool.query(
      `SELECT u.id, u.username, u.display_name, u.title, u.status, d.name AS department_name,
              to_char(u.starts_on, 'YYYY-MM-DD') AS starts_on, ${beforeStart('u')} AS before_start,
              ARRAY(SELECT role FROM user_roles WHERE user_id = u.id ORDER BY role) AS roles
         FROM users u JOIN departments d ON d.id = u.department_id
        ORDER BY u.status = 'left', d.id, u.id`);
    res.send(layout(req, {
      title: '관리', active: 'admin',
      body: `<div class="bar"><h1>직원 관리</h1><div class="row"><a class="btn ghost" href="/admin/features">쓰는 업무</a><a class="btn ghost" href="/admin/roles">역할 살펴보기</a><a class="btn ghost" href="/admin/approvals/stuck">멈춘 결재 넘기기</a></div></div>
<p class="lead">부서 이동과 퇴사 처리를 한다. 이 화면을 쓸 수 있다고 다른 부서의 글이 보이지는 않는다.</p>
<table><thead><tr><th>이름</th><th>아이디</th><th>부서</th><th>직급</th><th>상태</th><th>역할</th></tr></thead><tbody>
${rows.map((u) => `<tr><td><a href="/admin/users/${u.id}">${esc(u.display_name)}</a></td><td>${esc(u.username)}</td>
<td>${esc(u.department_name)}</td><td>${esc(u.title)}</td><td>${statusTag(u)}</td><td>${roleTags(u.roles)}</td></tr>`).join('\n')}
</tbody></table>`,
    }));
  });

  // 한 사람: 소속 이력, 부서 이동 폼, 퇴사 처리 버튼
  r.get('/admin/users/:id', async (req, res) => {
    const user = await findUser(req.params.id);
    if (!user) return notFound(req, res);
    res.send(await userPage(req, user));
  });

  // 부서 이동. 직급 칸을 비우면 직급은 그대로 둔다.
  r.post('/admin/users/:id/transfer', async (req, res) => {
    const user = await findUser(req.params.id);
    if (!user) return notFound(req, res);
    const form = { department_id: String(req.body?.department_id ?? '').trim(), title: String(req.body?.title ?? '').trim() };
    try {
      const departmentId = parseId(form.department_id);
      if (departmentId === null) throw new Error('부서를 골라 주세요.');
      if (len(form.title) > TITLE_MAX) throw new Error(`직급은 ${TITLE_MAX}자까지 적을 수 있습니다.`);
      await transferUser(pool, { userId: user.id, departmentId, title: form.title === '' ? undefined : form.title, req });
    } catch (e) {
      return fail(req, res, user, e, form);
    }
    res.redirect(`/admin/users/${user.id}`);
  });

  // 퇴사 처리. 자기 자신은 할 수 없다. 재직 중인 마지막 시스템 관리자인지는 offboardUser 가 본다.
  r.post('/admin/users/:id/offboard', async (req, res) => {
    const user = await findUser(req.params.id);
    if (!user) return notFound(req, res);
    try {
      if (Number(user.id) === req.user.id) throw new Error('자기 자신은 퇴사 처리할 수 없습니다.');
      await offboardUser(pool, { userId: user.id, req });
    } catch (e) {
      return fail(req, res, user, e);
    }
    res.redirect(`/admin/users/${user.id}`);
  });

  // 멈춘 결재. 관리자는 문서를 볼 수 없으므로 제목·본문·올린 사람은 화면에 내지 않는다.
  // 받을 사람 칸에는 재직 중인 사람을 모두 넣는다. 고를 수 없는 사람을 빼면 누가 올렸는지, 결재선에 누가 있는지 드러난다.
  async function stuckPage(req, { error = '' } = {}) {
    const rows = await listStuckSteps(pool);
    const { rows: people } = await pool.query(
      `SELECT u.id, u.display_name, u.title, d.name AS department_name
         FROM users u JOIN departments d ON d.id = u.department_id
        WHERE ${employed('u')} ORDER BY d.name, u.display_name`);
    const options = people.map((u) => `<option value="${u.id}">${esc(u.display_name)} ${esc(u.title)} (${esc(u.department_name)})</option>`).join('');
    const row = (s) => `<tr data-doc-id="${s.id}"><td>${s.id}</td><td>${esc(s.form_name)}</td><td>${s.step_no}단계</td>
<td>${esc(s.assignee_name)}</td><td>${fmtWait(s.waited_seconds)}</td>
<td><form class="row" method="post" action="/admin/approvals/${s.id}/reassign">${csrfField(req)}
<select name="user_id" aria-label="받을 사람" required><option value="">고르세요</option>${options}</select><button class="primary">넘기기</button></form></td></tr>`;
    return layout(req, {
      title: '멈춘 결재', active: 'admin',
      body: `<p class="meta"><a href="/admin/users">직원 목록</a></p>
<h1>멈춘 결재</h1>
<p class="lead">지금 단계의 담당이 퇴사한 문서입니다. 받을 사람을 골라 넘깁니다. 문서의 제목과 내용은 관리자에게 보이지 않습니다.</p>
${error ? `<p class="error">${esc(error)}</p>` : ''}
${rows.length ? `<table><thead><tr><th>문서 번호</th><th>양식</th><th>단계</th><th>담당이던 사람</th><th>기다린 시간</th><th>받을 사람</th></tr></thead><tbody>
${rows.map(row).join('\n')}
</tbody></table>` : '<div class="card"><p class="meta">퇴사한 담당에게 멈춘 결재가 없습니다.</p></div>'}`,
    });
  }

  r.get('/admin/approvals/stuck', async (req, res) => { res.send(await stuckPage(req)); });

  r.post('/admin/approvals/:id/reassign', async (req, res) => {
    try {
      await reassignStep(pool, { docId: parseId(req.params.id), toUserId: parseId(req.body?.user_id), req });
    } catch (e) {
      if (!(e instanceof ReassignError)) throw e;
      if (e.status === 404) return notFound(req, res);
      return res.status(e.status).send(await stuckPage(req, { error: e.message }));
    }
    res.redirect('/admin/approvals/stuck');
  });

  return r;
}
