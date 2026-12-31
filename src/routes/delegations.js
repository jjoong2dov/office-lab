// 맡기기 화면: 내가 맡긴 것과 맡은 것의 목록, 새로 맡기기, 거두기. 규칙은 approval-delegation.js 가 확인한다.
import express from 'express';
import { requireLogin } from '../auth.js';
import { createDelegation, revokeDelegation, listDelegations, seoulToday, DelegationError } from '../approval-delegation.js';
import { employed } from '../employed.js';
import { layout, esc, csrfField, notFound } from '../views.js';

const PATH = '/approvals/delegations';
const STATE_LABELS = {
  upcoming: '<span class="tag amber">예정</span>',
  live: '<span class="tag">진행 중</span>',
  ended: '<span class="tag gray">끝남</span>',
  revoked: '<span class="tag gray">거둠</span>',
};

const parseId = (v) => (/^\d{1,15}$/.test(String(v)) ? Number(v) : null);

export function delegationRoutes(pool) {
  const r = express.Router();

  async function page(req, { error = '', form = {} } = {}) {
    const rows = await listDelegations(pool, req.user.id);
    const { rows: people } = await pool.query(
      `SELECT u.id, u.display_name, u.title, d.name AS department_name
         FROM users u JOIN departments d ON d.id = u.department_id
        WHERE ${employed('u')} AND u.id <> $1
        ORDER BY d.name, u.display_name`, [req.user.id]);
    const today = await seoulToday(pool);
    const option = (u) => `<option value="${u.id}"${String(u.id) === form.delegate_id ? ' selected' : ''}>${esc(u.display_name)} ${esc(u.title)} (${esc(u.department_name)})</option>`;
    const revokeForm = (g) => (['upcoming', 'live'].includes(g.state)
      ? `<form class="inline" method="post" action="${PATH}/${g.id}/revoke">${csrfField(req)}<button class="danger">거두기</button></form>` : '');
    const row = (g) => `<tr><td>${esc(g.other_name)} ${esc(g.other_title)}${g.other_status === 'left' ? ' <span class="tag gray">퇴사</span>' : ''}</td>
<td>${esc(g.starts_on)} ~ ${esc(g.last_on)}</td><td>${STATE_LABELS[g.state]}</td>${g.mine ? `<td>${revokeForm(g)}</td>` : ''}</tr>`;
    const table = (mine, who, empty) => {
      const list = rows.filter((g) => g.mine === mine);
      if (!list.length) return `<div class="card"><p class="meta">${empty}</p></div>`;
      return `<table><thead><tr><th>${who}</th><th>기간</th><th>상태</th>${mine ? '<th></th>' : ''}</tr></thead><tbody>
${list.map(row).join('\n')}
</tbody></table><br>`;
    };
    return layout(req, {
      title: '맡기기', active: 'approvals',
      body: `<p class="meta"><a href="/approvals">결재</a></p>
<h1>맡기기</h1>
<p class="lead">맡긴 기간에는 맡은 사람도 내 차례인 문서를 읽고 결재합니다. 나도 그대로 결재할 수 있고, 먼저 처리한 쪽만 반영됩니다.</p>
<form class="card" method="post" action="${PATH}">
${csrfField(req)}
<h2>새로 맡기기</h2>
${error ? `<p class="error">${esc(error)}</p>` : ''}
<label>맡을 사람 <select name="delegate_id" required>
<option value="">고르세요</option>
${people.map(option).join('\n')}
</select></label>
<label>시작하는 날 <input type="date" name="starts_on" value="${esc(form.starts_on ?? today)}" required></label>
<label>마지막 날 <small>(이날까지 맡깁니다)</small> <input type="date" name="last_on" value="${esc(form.last_on ?? today)}" required></label>
<p class="meta">기간은 고칠 수 없습니다. 바꾸려면 거두고 다시 맡깁니다.</p>
<button class="primary">맡기기</button>
</form>
<h2>내가 맡긴 것</h2>
${table(true, '맡은 사람', '맡긴 것이 없습니다.')}
<h2>내가 맡은 것</h2>
${table(false, '맡긴 사람', '맡은 것이 없습니다.')}`,
    });
  }

  r.get(PATH, requireLogin, async (req, res) => { res.send(await page(req)); });

  r.post(PATH, requireLogin, async (req, res) => {
    const field = (name) => String(req.body?.[name] ?? '').trim();
    const form = { delegate_id: field('delegate_id'), starts_on: field('starts_on'), last_on: field('last_on') };
    try {
      await createDelegation(pool, {
        delegatorId: req.user.id, delegateId: parseId(form.delegate_id), startsOn: form.starts_on, lastOn: form.last_on, req,
      });
    } catch (e) {
      if (!(e instanceof DelegationError)) throw e;
      return res.status(e.status).send(await page(req, { error: e.message, form }));
    }
    res.redirect(PATH);
  });

  r.post(`${PATH}/:id/revoke`, requireLogin, async (req, res) => {
    try {
      await revokeDelegation(pool, { id: parseId(req.params.id), delegatorId: req.user.id, req });
    } catch (e) {
      if (!(e instanceof DelegationError)) throw e;
      if (e.status === 404) return notFound(req, res);
      return res.status(e.status).send(await page(req, { error: e.message }));
    }
    res.redirect(PATH);
  });

  return r;
}
