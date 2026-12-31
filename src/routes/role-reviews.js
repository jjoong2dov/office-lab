// 역할 살펴보기 화면 (61편). 시스템 관리자만. 아니면 없는 주소와 같은 404 이고, 바꾸려 한 것은 denied 로 남긴다.
import express from 'express';
import { requireLogin } from '../auth.js';
import { record } from '../audit.js';
import { canKeepRole, canManageUsers } from '../policy.js';
import { REASON_MAX, REVIEW_DAYS, ROLES, RoleReviewError, decideRole, listRoles, roleLabel } from '../role-reviews.js';
import { layout, esc, csrfField, notFound } from '../views.js';

const WHY = { moved: '부서가 바뀜', due: '다시 볼 날이 됨', left: '퇴사함' };
const DECIDE_PATH = /^\/(revoke|keep)\/?$/i;

const toNumber = (v, digits) => (typeof v === 'string' && new RegExp(`^\\d{1,${digits}}$`).test(v) ? Number(v) : null);
// 보내온 사람과 역할. 모양이 틀리거나 없는 역할이면 null.
function readTarget(body) {
  const userId = toNumber(body?.user_id, 15);
  const role = body?.role;
  return userId !== null && typeof role === 'string' && Object.hasOwn(ROLES, role) ? { userId, role } : null;
}

export function roleReviewRoutes(pool) {
  const r = express.Router();

  // 할 수 없는 사람의 시도. 그 직원이 실제로 있을 때만 남긴다.
  async function denied(req, kind, target) {
    const { rowCount } = await pool.query('SELECT 1 FROM users WHERE id = $1', [target.userId]);
    if (rowCount > 0) {
      await record(pool, req, { action: `role.${kind}`, resourceType: 'user', resourceId: target.userId, result: 'denied', detail: { role: target.role } });
    }
  }

  r.use('/admin/roles', requireLogin, async (req, res, next) => {
    if (canManageUsers(req.user)) return next();
    const m = req.method === 'POST' ? req.path.match(DECIDE_PATH) : null;
    const target = m && readTarget(req.body);
    if (target) await denied(req, m[1].toLowerCase(), target);
    notFound(req, res);
  });

  // form: 저장하지 못했을 때 적던 까닭을 그 줄에 남긴다.
  async function page(req, { error = '', form = null } = {}) {
    const rows = await listRoles(pool);
    const row = (x) => {
      const key = `${x.user_id}:${x.role}`;
      const mayKeep = canKeepRole(req.user, { id: x.user_id }) && x.status !== 'left';
      const kept = form && form.userId === Number(x.user_id) && form.role === x.role ? String(form.reason ?? '') : '';
      return `<tr data-role-row="${key}" data-why="${x.why.join(' ')}">
<td><a href="/admin/users/${x.user_id}">${esc(x.display_name)}</a> ${esc(x.title)}${x.why.map((w) => `<br><span class="tag amber">${WHY[w]}</span>`).join('')}</td>
<td>${esc(x.department_name)}</td><td>${esc(x.checked_department_name)}</td>
<td><b>${esc(roleLabel(x.role))}</b><br><span class="meta">${esc(ROLES[x.role]?.can ?? '')}</span></td>
<td class="day">${x.review_on}</td>
<td>${x.last_on ? `<p class="meta">${x.last_on} ${esc(x.last_by)} 님이 계속 쓰기로 함: ${esc(x.last_reason)}</p>` : ''}
<form class="row" method="post" action="/admin/roles/${mayKeep ? 'keep' : 'revoke'}">${csrfField(req)}
<input type="hidden" name="user_id" value="${x.user_id}"><input type="hidden" name="role" value="${esc(x.role)}"><input type="hidden" name="rev" value="${x.rev}">
${mayKeep ? `<input name="reason" value="${esc(kept)}" maxlength="${REASON_MAX * 2}" aria-label="계속 쓰는 까닭" placeholder="계속 쓰는 까닭" required>
<button class="primary">계속 쓰기</button>
<button class="danger" formaction="/admin/roles/revoke" formnovalidate>거두기</button>`
    : `<button class="danger">거두기</button>
<span class="meta">${x.status === 'left' ? '퇴사한 사람이라 거두기만 됩니다.' : '내 역할은 다른 시스템 관리자가 계속 쓰기로 정합니다.'}</span>`}</form></td></tr>`;
    };
    const table = (list) => `<table class="lines"><thead><tr><th>이름</th><th>지금 부서</th><th>마지막으로 살펴본 때의 부서</th><th>역할 · 이 역할로 할 수 있는 일</th><th>다음에 볼 날</th><th>정하기</th></tr></thead><tbody>
${list.map(row).join('\n')}
</tbody></table>`;
    const todo = rows.filter((x) => x.why.length > 0);
    const rest = rows.filter((x) => x.why.length === 0);
    return layout(req, {
      title: '역할 살펴보기', active: 'admin',
      body: `<p class="meta"><a href="/admin/users">직원 목록</a></p>
<h1>역할 살펴보기</h1>
<p class="lead">살펴볼 것은 <b>잘못된 권한이라는 뜻이 아닙니다.</b> 옮긴 뒤에도 그 일을 맡을 수 있습니다. 저절로 거두지 않으니 보고 정해 주세요.</p>
${error ? `<p class="error">${esc(error)}</p>` : ''}
<h2>살펴볼 것 ${todo.length}건</h2>
${todo.length ? table(todo) : '<div class="card"><p class="meta">지금 살펴볼 것이 없습니다.</p></div>'}
<h2>나머지 ${rest.length}건</h2>
${rest.length ? table(rest) : '<div class="card"><p class="meta">나머지 역할이 없습니다.</p></div>'}
<div class="card"><h2>알아 둘 것</h2><ul>
<li>거두면 그 사람이 <b>다음에 누를 때부터</b> 안 됩니다. 그 사람이 맡고 있던, 끝나지 않은 일은 옮기지 않습니다. 이어서 할 사람을 따로 정해 주세요.</li>
<li>계속 쓰기로 하면 지금 부서를 기준으로 고쳐 적고 ${REVIEW_DAYS}일 뒤에 다시 봅니다.</li>
<li>여기에는 <b>따로 준 역할</b>만 있습니다. 부서 사람이라서 보이는 것과 부서장이라서 되는 것은 <a href="/admin/users">관리</a>에서, 자료실 담당은 <a href="/library">자료실</a>에서 봐 주세요.</li>
<li>이 기능을 넣기 전에 부서를 옮긴 것은 저절로 찾지 못합니다. 그때 있던 역할은 넣은 날의 부서부터 견줍니다.</li>
<li>역할을 새로 주는 화면은 없습니다. 거둔 역할을 여기서 되돌릴 수도 없습니다.</li>
</ul></div>`,
    });
  }

  r.get('/admin/roles', async (req, res) => { res.send(await page(req)); });

  for (const kind of ['revoke', 'keep']) {
    r.post(`/admin/roles/${kind}`, async (req, res) => {
      const target = readTarget(req.body);
      if (!target) return notFound(req, res);
      const { reason } = req.body;
      try {
        await decideRole(pool, { kind, ...target, rev: toNumber(req.body.rev, 9), reason, req });
      } catch (e) {
        if (!(e instanceof RoleReviewError)) throw e;
        if (e.status === 404) return notFound(req, res);
        if (e.status === 403) await denied(req, kind, target);
        return res.status(e.status).send(await page(req, { error: e.message, form: { ...target, reason } }));
      }
      // 자기 관리자 역할을 거두었으면 이 화면을 더 볼 수 없다.
      const gone = kind === 'revoke' && target.role === 'system_admin' && target.userId === req.user.id;
      res.redirect(gone ? '/' : '/admin/roles');
    });
  }

  return r;
}
