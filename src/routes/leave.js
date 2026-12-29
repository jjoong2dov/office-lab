// 연차 화면: 내 연차, 전체 목록(연차 담당), 한 사람의 근거와 조정.
// 볼 수 없는 사람의 연차는 없는 주소와 같은 404 로 답한다.
import express from 'express';
import { requireLogin } from '../auth.js';
import { canReadLeave, canAdjustLeave, canManageLeave } from '../policy.js';
import { seoulToday } from '../approval-delegation.js';
import { findLeaveUser, listLeaveUsers, balancesOf, addAdjustment, isLeaveDay, LeaveError, REASON_MAX, ADJUST_MAX } from '../leave.js';
import { record } from '../audit.js';
import { layout, esc, csrfField, notFound } from '../views.js';

const KIND_LABELS = {
  grant: '<span class="tag">발생</span>',
  use: '<span class="tag gray">사용</span>',
  adjust: '<span class="tag amber">조정</span>',
};
const BAD_DAY = '기준일은 실제로 있는 날을 2027-01-31 모양으로 적어 주세요.';
const NOTICE = `<p class="notice"><b>가상 규칙</b> · 발생 일수와 규칙은 계산을 보여 주려고 지어낸 것입니다. 실제 연차는 법과 회사 규정을 확인해야 합니다.</p>`;

const parseId = (v) => (/^\d{1,15}$/.test(String(v)) ? Number(v) : null);
const signed = (n) => (n > 0 ? `+${n}` : String(n));

const dayForm = (action, on) => `<form class="row search" method="get" action="${action}">
<label class="check">기준일 <input type="date" name="on" value="${esc(on)}" required></label><button class="primary">보기</button></form>`;

// 남은 숫자와 그 근거. 계산할 수 없으면 이유를 적는다.
function balanceCard(user, balance, on, { open = false } = {}) {
  if (!balance) {
    const why = user.hired_on ? `기준일 ${on} 은 입사일(${user.hired_on})보다 앞이라 연차가 없습니다.`
      : '입사일이 등록되어 있지 않아 연차를 계산할 수 없습니다.';
    return `<div class="card"><p class="meta">${esc(why)}</p></div>`;
  }
  const line = (l) => `<tr data-leave-line="${l.kind}"><td class="day">${esc(l.on_day)}</td><td>${KIND_LABELS[l.kind]}</td>
<td class="num">${signed(l.days)}</td><td class="reason">${esc(l.reason)}</td><td class="num">${l.total}</td></tr>`;
  return `<div class="card">
<details class="leave"${open ? ' open' : ''}><summary>남은 연차 <strong data-leave="remaining">${balance.remaining}</strong>일 <small>근거 보기</small></summary>
<table><thead><tr><th>날짜</th><th>구분</th><th class="num">일수</th><th>이유</th><th class="num">여기까지의 합</th></tr></thead><tbody>
${balance.lines.map(line).join('\n')}
</tbody></table></details>
<dl class="fields"><dt>입사일</dt><dd>${esc(user.hired_on)}</dd>
<dt>이 연차의 기간</dt><dd>${esc(balance.periodStart)} ~ ${esc(balance.periodEnd)} <span class="meta">남은 연차는 다음 해로 넘어가지 않습니다.</span></dd>
<dt>다음 발생</dt><dd>${esc(balance.next.on_day)} 에 ${balance.next.days}일</dd></dl>
<p class="meta">이 기간 안의 기록은 기준일보다 뒤의 것도 모두 더하고 뺍니다.</p></div>`;
}

export function leaveRoutes(pool) {
  const r = express.Router();
  r.use('/leave', requireLogin);

  // ?on= 이 없으면 오늘. 날짜가 아니면(여러 번 적었거나 비어 있어도) ok 가 false 이고, 화면에는 오늘을 채워 둔다.
  async function readOn(req) {
    const given = req.query.on;
    if (given !== undefined && isLeaveDay(given)) return { ok: true, on: given };
    return { ok: given === undefined, on: await seoulToday(pool) };
  }

  r.get('/leave', async (req, res) => {
    const { ok, on } = await readOn(req);
    const user = await findLeaveUser(pool, req.user.id);
    const [balance] = ok ? await balancesOf(pool, [user], on) : [];
    res.status(ok ? 200 : 400).send(layout(req, {
      title: '연차', active: 'leave',
      body: `<h1>연차</h1>
${dayForm('/leave', on)}
${ok ? balanceCard(user, balance, on) : `<p class="error">${BAD_DAY}</p>`}
${NOTICE}`,
    }));
  });

  r.get('/leave/users', async (req, res) => {
    if (!canManageLeave(req.user)) return notFound(req, res);
    const { ok, on } = await readOn(req);
    const users = ok ? await listLeaveUsers(pool) : [];
    const balances = await balancesOf(pool, users, on);
    const row = (u, b) => `<tr><td>${esc(u.display_name)} ${esc(u.title)}</td><td>${esc(u.department_name)}</td><td class="day">${esc(u.hired_on ?? '-')}</td>
${b ? `<td class="num">${b.granted}</td><td class="num">${b.used}</td><td class="num">${signed(b.adjusted)}</td>` : '<td class="num">-</td><td class="num">-</td><td class="num">-</td>'}
<td class="num"><a href="/leave/users/${u.id}?on=${esc(on)}">${b ? `<b>${b.remaining}</b>` : '이유 보기'}</a></td></tr>`;
    res.status(ok ? 200 : 400).send(layout(req, {
      title: '연차 관리', active: 'leave-admin',
      body: `<h1>연차 관리</h1>
<p class="lead">재직 중인 사람의 연차입니다. 남은 숫자를 누르면 근거와 조정 폼이 나옵니다.</p>
${dayForm('/leave/users', on)}
${ok ? `<table><thead><tr><th>이름</th><th>부서</th><th>입사일</th><th class="num">발생</th><th class="num">사용</th><th class="num">조정</th><th class="num">남음</th></tr></thead><tbody>
${users.map((u, i) => row(u, balances[i])).join('\n')}
</tbody></table>` : `<p class="error">${BAD_DAY}</p>`}
${NOTICE}`,
    }));
  });

  // 한 사람의 화면. error 와 form 은 조정이 거절됐을 때 되돌려 주는 이유와 적은 값이다. dayOk 가 false 면 기준일이 틀린 것이다.
  async function userPage(req, user, on, { error = '', form = {}, dayOk = true } = {}) {
    const [balance] = dayOk ? await balancesOf(pool, [user], on) : [];
    const own = Number(user.id) === req.user.id;
    const adjustForm = canAdjustLeave(req.user, user.id) ? `<form class="card" method="post" action="/leave/users/${user.id}/adjust">
${csrfField(req)}
<h2>조정</h2>
${error ? `<p class="error">${esc(error)}</p>` : ''}
<p class="meta">기록은 고치거나 지울 수 없습니다. 잘못 넣었으면 반대 부호로 하나 더 넣습니다.</p>
<label>날짜 <input type="date" name="on_day" value="${esc(form.on_day ?? on)}" required></label>
<label>일수 <small>(더하면 1.5, 빼면 -1.5)</small> <input type="number" name="days" min="-${ADJUST_MAX}" max="${ADJUST_MAX}" step="0.5" value="${esc(form.days ?? '')}" required></label>
<label>이유 <small>(본인에게도 보입니다)</small> <input name="reason" maxlength="${REASON_MAX}" value="${esc(form.reason ?? '')}" required></label>
<button class="primary">조정하기</button>
</form>` : '';
    return layout(req, {
      title: `${user.display_name} · 연차`, active: canManageLeave(req.user) ? 'leave-admin' : 'leave',
      body: `${canManageLeave(req.user) ? `<p class="meta"><a href="/leave/users?on=${esc(on)}">연차 관리</a></p>` : ''}
<h1>${esc(user.display_name)} ${esc(user.title)}의 연차 ${user.status === 'left' ? '<span class="tag gray">퇴사</span>' : ''}</h1>
<p class="lead">${esc(user.department_name)}</p>
${dayForm(`/leave/users/${user.id}`, on)}
${dayOk ? balanceCard(user, balance, on, { open: true }) : `<p class="error">${BAD_DAY}</p>`}
${own && canManageLeave(req.user) ? '<p class="meta">자기 연차는 조정할 수 없습니다. 다른 연차 담당에게 맡기세요.</p>' : ''}
${adjustForm}
${NOTICE}`,
    });
  }

  r.get('/leave/users/:id', async (req, res) => {
    const id = parseId(req.params.id);
    const user = id !== null && canReadLeave(req.user, id) ? await findLeaveUser(pool, id) : null;
    if (!user) return notFound(req, res);
    const { ok, on } = await readOn(req);
    res.status(ok ? 200 : 400).send(await userPage(req, user, on, { dayOk: ok }));
  });

  // 응답 순서: 404(볼 수 없음) → 403(자기 것) → 400. 없는 직원을 향한 요청은 기록하지 않는다.
  r.post('/leave/users/:id/adjust', async (req, res) => {
    const id = parseId(req.params.id);
    const user = id === null ? null : await findLeaveUser(pool, id);
    if (!user) return notFound(req, res);
    if (!canAdjustLeave(req.user, user.id)) {
      await record(pool, req, { action: 'leave.adjust', resourceType: 'user', resourceId: user.id, result: 'denied' });
      if (!canReadLeave(req.user, user.id)) return notFound(req, res);
      return res.status(403).send(layout(req, {
        title: '조정할 수 없음', active: 'leave',
        body: '<div class="empty"><h1>조정할 수 없습니다</h1><p>자기 연차는 조정할 수 없습니다.</p><p><a href="/leave">내 연차로</a></p></div>',
      }));
    }
    const field = (name) => String(req.body?.[name] ?? '').trim();
    const form = { on_day: field('on_day'), days: field('days'), reason: field('reason') };
    try {
      await addAdjustment(pool, { userId: user.id, onDay: form.on_day, days: form.days, reason: form.reason, req });
    } catch (e) {
      if (!(e instanceof LeaveError)) throw e;
      if (e.status === 404) return notFound(req, res);
      // 적은 날짜가 쓸 수 있는 날이면 그 해의 근거를, 아니면 오늘의 근거를 같이 보여 준다.
      const on = isLeaveDay(form.on_day) && user.hired_on && form.on_day >= user.hired_on ? form.on_day : await seoulToday(pool);
      return res.status(e.status).send(await userPage(req, user, on, { error: e.message, form }));
    }
    res.redirect(`/leave/users/${user.id}?on=${form.on_day}`);
  });

  return r;
}
