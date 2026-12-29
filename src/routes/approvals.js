// 결재. 직원이 결재자를 순서대로 골라 문서를 올리고, 앞 단계가 승인해야 다음 단계 차례가 된다.
// 읽을 수 있는지·지금 내 차례인지·회수할 수 있는지는 policy.js 의 함수만 부른다.
// 처리 순서: 로그인 → 문서가 있나·읽을 수 있나(404) → 끝났나·내 단계가 처리됐나(409) → 그 행동을 할 사람인가(403) → 입력(400) → 변경.
// 변경은 조건 붙은 UPDATE 로만 한다. 문서와 단계를 한 트랜잭션에서 바꾸고, 하나라도 바뀐 행이 없으면 모두 되돌리고 409.
// 늘 문서를 먼저, 단계를 나중에 바꾼다. 동시에 온 처리는 문서 줄에서 차례로 기다리므로 서로 엇갈려 잠기지 않는다.
// 기록: 404·403 은 denied, 409·400 과 없는 문서는 기록하지 않는다. 제목·본문·의견은 넣지 않는다.
import express from 'express';
import { requireLogin } from '../auth.js';
import { canReadApproval, canDecideStep, hasFinishedStep, canWithdrawApproval } from '../policy.js';
import { withTransaction } from '../db.js';
import { record } from '../audit.js';
import { layout, esc, fmtDate, csrfField, notFound } from '../views.js';

const TITLE_MAX = 200;
const BODY_MAX = 20000;
const NOTE_MAX = 1000;
const STEPS_MAX = 5;

// 번호는 숫자만 받는다. 아니면 null.
const parseId = (v) => (/^\d{1,15}$/.test(String(v)) ? Number(v) : null);
// 글자 수는 DB 의 char_length 와 같게 센다.
const len = (s) => [...s].length;
const cleanText = (v) => String(v ?? '').replace(/\r\n/g, '\n').trim();
const leftTag = (status) => (status === 'left' ? ' <span class="tag gray">퇴사</span>' : '');

const DOC_LABELS = {
  in_progress: '<span class="tag amber">진행</span>',
  approved: '<span class="tag">완료</span>',
  rejected: '<span class="tag red">반려</span>',
  withdrawn: '<span class="tag gray">회수</span>',
};
const STEP_LABELS = {
  waiting: '<span class="tag gray">대기</span>',
  approved: '<span class="tag">승인</span>',
  rejected: '<span class="tag red">반려</span>',
  skipped: '<span class="tag gray">처리 안 함</span>',
};

// 처리 행동마다: 누가 할 수 있는지(policy), 의견을 받는지·꼭 있어야 하는지, 403 안내.
const ACTIONS = {
  approve: { can: canDecideStep, note: 'optional', forbidden: '지금 차례인 결재자만 승인할 수 있습니다.' },
  reject: { can: canDecideStep, note: 'required', forbidden: '지금 차례인 결재자만 반려할 수 있습니다.' },
  withdraw: { can: canWithdrawApproval, note: 'none', forbidden: '올린 사람만 회수할 수 있습니다.' },
};

// 그사이 다른 처리가 먼저 끝났다. 던지면 트랜잭션이 되돌려지고, 경로가 409 로 답한다.
class Conflict extends Error {}
function mustChange({ rowCount }) {
  if (rowCount === 0) throw new Conflict();
}

const currentStep = (doc) => doc.steps.find((s) => s.step_no === doc.current_step);

// 문서와 결재선을 한 문장으로 읽는다. 두 번에 나눠 읽으면 그 사이의 처리 때문에 문서와 단계가 어긋나 보일 수 있다.
const DOC_SQL = `
  SELECT d.id, d.requester_id, d.requester_department_name, d.requester_title, d.title, d.body,
         d.status, d.current_step, d.created_at, d.closed_at,
         u.display_name AS requester_name, u.status AS requester_status, s.steps
    FROM approval_docs d
    JOIN users u ON u.id = d.requester_id
    CROSS JOIN LATERAL (
      SELECT json_agg(json_build_object(
               'step_no', p.step_no, 'approver_id', p.approver_id, 'approver_name', a.display_name,
               'approver_user_status', a.status, 'approver_department_name', p.approver_department_name,
               'approver_title', p.approver_title, 'status', p.status, 'note', p.note, 'acted_at', p.acted_at)
             ORDER BY p.step_no) AS steps
        FROM approval_steps p JOIN users a ON a.id = p.approver_id
       WHERE p.doc_id = d.id) s`;

// approver_ids 를 순서 있는 글자 목록으로. 같은 이름이 여러 번 온 배열과 쉼표로 이은 글자를 둘 다 받고, 빈 칸은 버린다.
function parseLine(raw) {
  return [raw ?? ''].flat().flatMap((v) => String(v).split(',')).map((v) => v.trim()).filter((v) => v !== '');
}

// 403·409 처럼 짧게 알리는 화면
function message(req, res, code, heading, text, back) {
  res.status(code).send(layout(req, {
    title: heading, active: 'approvals',
    body: `<div class="empty"><h1>${esc(heading)}</h1><p>${esc(text)}</p><p><a href="${esc(back)}">돌아가기</a></p></div>`,
  }));
}

export function approvalRoutes(pool) {
  const r = express.Router();

  // 문서 한 건 (결재선 포함). 없으면 null.
  async function loadDoc(rawId) {
    const id = parseId(rawId);
    if (id === null) return null;
    return (await pool.query(`${DOC_SQL} WHERE d.id = $1`, [id])).rows[0] || null;
  }

  // 결재자로 고를 수 있는 사람: 재직 중인 다른 직원
  async function approverChoices(userId) {
    const { rows } = await pool.query(
      `SELECT u.id, u.display_name, u.title, d.name AS department_name
         FROM users u JOIN departments d ON d.id = u.department_id
        WHERE u.status = 'active' AND u.id <> $1
        ORDER BY d.name, u.display_name`, [userId]);
    return rows;
  }

  // 문서함. todo: 지금 내 차례인 문서, mine: 내가 올린 문서
  r.get('/approvals', requireLogin, async (req, res) => {
    const box = req.query.box ?? 'todo';
    if (box === 'mine') {
      const { rows } = await pool.query(
        `${DOC_SQL} WHERE d.requester_id = $1 ORDER BY d.created_at DESC, d.id DESC`, [req.user.id]);
      return res.send(listPage(req, box, rows));
    }
    if (box !== 'todo') return notFound(req, res);
    // DB 에서는 내가 결재선에 있는 진행 중 문서만 추리고, 내 차례인지는 canDecideStep 이 판단한다.
    const { rows } = await pool.query(
      `${DOC_SQL}
        WHERE d.status = 'in_progress'
          AND EXISTS (SELECT 1 FROM approval_steps m WHERE m.doc_id = d.id AND m.approver_id = $1)
        ORDER BY d.created_at, d.id`, [req.user.id]);
    res.send(listPage(req, box, rows.filter((d) => canDecideStep(req.user, d))));
  });

  // 올리기 화면
  r.get('/approvals/new', requireLogin, async (req, res) => {
    res.send(newPage(req, await approverChoices(req.user.id)));
  });

  // 올리기. 입력이 하나라도 맞지 않으면 400, 아무것도 저장하지 않는다.
  r.post('/approvals', requireLogin, async (req, res) => {
    const title = String(req.body?.title ?? '').trim();
    const body = cleanText(req.body?.body);
    const chosen = parseLine(req.body?.approver_ids);
    const approverIds = chosen.map(parseId);
    const fail = async (error) => res.status(400).send(
      newPage(req, await approverChoices(req.user.id), { error, title, body, chosen }));

    if (len(title) < 1 || len(title) > TITLE_MAX) return fail(`제목은 1~${TITLE_MAX}자로 적어 주세요.`);
    if (len(body) < 1 || len(body) > BODY_MAX) return fail(`본문은 1~${BODY_MAX}자로 적어 주세요.`);
    if (approverIds.length < 1 || approverIds.length > STEPS_MAX) return fail(`결재자는 1~${STEPS_MAX}명을 골라 주세요.`);
    if (approverIds.includes(req.user.id)) return fail('올린 사람 자신은 결재자로 넣을 수 없습니다.');
    const BAD_APPROVER = '없는 사람이나 퇴사한 사람은 결재자로 넣을 수 없습니다. 다시 골라 주세요.';
    if (approverIds.includes(null)) return fail(BAD_APPROVER);
    if (new Set(approverIds).size !== approverIds.length) return fail('같은 사람을 결재선에 두 번 넣을 수 없습니다.');

    // 결재자 줄을 FOR SHARE 로 잠가, 확인한 뒤 저장 전에 퇴사 처리되거나 부서가 바뀌는 일을 막는다.
    // 잠그는 순서는 번호순으로 맞춘다. 소속·직급은 저장하는 순간 DB 에서 읽는다.
    const id = await withTransaction(pool, async (client) => {
      const active = await client.query(
        `SELECT id FROM users WHERE id = ANY($1::bigint[]) AND status = 'active' ORDER BY id FOR SHARE`, [approverIds]);
      if (active.rowCount !== approverIds.length) return null;
      const { rows } = await client.query(
        `INSERT INTO approval_docs(requester_id, requester_department_id, requester_department_name, requester_title,
                                   title, body, current_step)
         SELECT u.id, d.id, d.name, u.title, $2, $3, 1
           FROM users u JOIN departments d ON d.id = u.department_id
          WHERE u.id = $1
         RETURNING id`, [req.user.id, title, body]);
      await client.query(
        `INSERT INTO approval_steps(doc_id, step_no, approver_id, approver_department_id, approver_department_name, approver_title)
         SELECT $1, l.step_no, u.id, d.id, d.name, u.title
           FROM unnest($2::bigint[]) WITH ORDINALITY AS l(user_id, step_no)
           JOIN users u ON u.id = l.user_id
           JOIN departments d ON d.id = u.department_id`, [rows[0].id, approverIds]);
      await record(client, req, { action: 'approval.create', resourceType: 'approval', resourceId: rows[0].id, result: 'ok' });
      return rows[0].id;
    });
    if (id === null) return fail(BAD_APPROVER);
    res.redirect(`/approvals/${id}`);
  });

  // 상세. 없는 문서와 읽을 수 없는 문서는 같은 404 로 답한다 (읽을 수 없는 경우만 거부로 기록).
  r.get('/approvals/:id', requireLogin, async (req, res) => {
    const doc = await loadDoc(req.params.id);
    if (!doc) return notFound(req, res);
    const ok = canReadApproval(req.user, doc);
    await record(pool, req, { action: 'approval.read', resourceType: 'approval', resourceId: doc.id, result: ok ? 'ok' : 'denied' });
    if (!ok) return notFound(req, res);
    res.send(detailPage(req, doc));
  });

  // 승인·반려·회수
  for (const [name, spec] of Object.entries(ACTIONS)) {
    r.post(`/approvals/:id/${name}`, requireLogin, async (req, res) => {
      const doc = await loadDoc(req.params.id);
      if (!doc) return notFound(req, res);
      // 승인·반려 기록에는 그때의 단계 번호만 덧붙인다 (끝난 문서면 비운다).
      const event = {
        action: `approval.${name}`, resourceType: 'approval', resourceId: doc.id,
        detail: name !== 'withdraw' && doc.current_step !== null ? { step: doc.current_step } : {},
      };
      if (!canReadApproval(req.user, doc)) {
        await record(pool, req, { ...event, result: 'denied' });
        return notFound(req, res);
      }
      const back = `/approvals/${doc.id}`;
      const conflict = () => message(req, res, 409, '이미 처리되었습니다',
        '문서가 끝났거나 이 단계가 이미 처리되었습니다. 이번 요청으로 바뀐 것은 없습니다.', back);
      if (doc.status !== 'in_progress' || hasFinishedStep(req.user, doc)) return conflict();
      if (!spec.can(req.user, doc)) {
        await record(pool, req, { ...event, result: 'denied' });
        return message(req, res, 403, '할 수 없는 일입니다', spec.forbidden, back);
      }

      // 의견: 반려는 꼭 1~1000자, 승인은 비워도 된다(비우면 NULL), 회수는 받지 않는다.
      const note = spec.note === 'none' ? '' : cleanText(req.body?.note);
      if (len(note) > NOTE_MAX || (spec.note === 'required' && note === '')) {
        const error = spec.note === 'required' ? `반려 의견을 1~${NOTE_MAX}자로 적어 주세요.` : `의견은 ${NOTE_MAX}자까지 적을 수 있습니다.`;
        return res.status(400).send(detailPage(req, doc, { error, note }));
      }

      // 변경과 ok 기록을 한 트랜잭션에 넣는다. 변경이 되돌려지면 기록도 남지 않는다.
      try {
        await withTransaction(pool, async (client) => {
          if (name === 'withdraw') await withdraw(client, doc);
          else await decideStep(client, req.user, doc, name, note || null);
          await record(client, req, { ...event, result: 'ok' });
        });
      } catch (e) {
        if (e instanceof Conflict) return conflict();
        throw e;
      }
      res.redirect(back);
    });
  }

  return r;
}

// 지금 단계를 승인하거나 반려한다. 승인이면 다음 단계로 넘기고(마지막 단계면 문서 완료), 반려면 문서를 끝내고 남은 단계를 skipped 로 바꾼다.
async function decideStep(client, user, doc, name, note) {
  const step = doc.current_step;
  const stepStatus = name === 'approve' ? 'approved' : 'rejected';
  const goesOn = name === 'approve' && step < doc.steps.length;
  mustChange(await client.query(
    `UPDATE approval_docs
        SET status = $3, current_step = $4, closed_at = CASE WHEN $5::boolean THEN NULL ELSE now() END
      WHERE id = $1 AND status = 'in_progress' AND current_step = $2`,
    [doc.id, step, goesOn ? 'in_progress' : stepStatus, goesOn ? step + 1 : null, goesOn]));
  mustChange(await client.query(
    `UPDATE approval_steps SET status = $4, note = $5, acted_at = now()
      WHERE doc_id = $1 AND step_no = $2 AND status = 'waiting' AND approver_id = $3`,
    [doc.id, step, user.id, stepStatus, note]));
  if (name === 'reject') await skipRest(client, doc);
}

async function withdraw(client, doc) {
  mustChange(await client.query(
    `UPDATE approval_docs SET status = 'withdrawn', current_step = NULL, closed_at = now()
      WHERE id = $1 AND status = 'in_progress'`, [doc.id]));
  await skipRest(client, doc);
}

async function skipRest(client, doc) {
  await client.query(`UPDATE approval_steps SET status = 'skipped' WHERE doc_id = $1 AND status = 'waiting'`, [doc.id]);
}

function listPage(req, box, docs) {
  const mine = box === 'mine';
  const tab = (key, label) => `<a class="btn${key === box ? '' : ' ghost'}" href="/approvals?box=${key}">${label}</a>`;
  const row = (d) => {
    const now = currentStep(d);
    const turn = now ? `${esc(now.approver_name)}${leftTag(now.approver_user_status)}` : '<span class="meta">-</span>';
    const who = mine ? `<td>${turn}</td>`
      : `<td>${esc(d.requester_name)}${leftTag(d.requester_status)}</td><td>${esc(d.requester_department_name)}</td>`;
    const progress = now ? ` <span class="meta">${now.step_no}/${d.steps.length}단계</span>` : '';
    return `<tr><td><a href="/approvals/${d.id}">${esc(d.title)}</a></td>${who}
<td>${DOC_LABELS[d.status]}${progress}</td><td class="meta">${esc(fmtDate(d.created_at))}</td></tr>`;
  };
  return layout(req, {
    title: '결재', active: 'approvals',
    body: `<div class="bar"><h1>결재</h1><div class="row"><a class="btn" href="/approvals/new">결재 올리기</a></div></div>
<p class="lead">문서는 올린 사람과 결재선에 있는 사람만 볼 수 있습니다.</p>
<div class="row tabs">${tab('todo', '결재할 문서')}${tab('mine', '내가 올린 문서')}</div>
${docs.length ? `<table><thead><tr><th>제목</th>${mine ? '<th>지금 차례</th>' : '<th>올린 사람</th><th>소속</th>'}<th>상태</th><th>올린 날</th></tr></thead><tbody>
${docs.map(row).join('\n')}
</tbody></table>` : `<div class="card"><p class="meta">${mine ? '올린 문서가 없습니다.' : '지금 결재할 문서가 없습니다.'}</p></div>`}`,
  });
}

function newPage(req, approvers, { error = '', title = '', body = '', chosen = [] } = {}) {
  const option = (a, i) => `<option value="${a.id}"${String(a.id) === chosen[i] ? ' selected' : ''}>${esc(a.display_name)} ${esc(a.title)} (${esc(a.department_name)})</option>`;
  const pick = (_, i) => `<label>${i + 1}단계${i === 0 ? '' : ' <small>(없으면 비워 두세요)</small>'} <select name="approver_ids"${i === 0 ? ' required' : ''}>
<option value="">고르세요</option>
${approvers.map((a) => option(a, i)).join('\n')}
</select></label>`;
  return layout(req, {
    title: '결재 올리기', active: 'approvals',
    body: `<h1>결재 올리기</h1>
<p class="lead">올린 뒤에는 제목·본문·결재선을 고칠 수 없습니다. 고치려면 회수하고 새로 올립니다.</p>
<form class="card" method="post" action="/approvals">
${csrfField(req)}
${error ? `<p class="error">${esc(error)}</p>` : ''}
<label>제목 <input name="title" value="${esc(title)}" maxlength="${TITLE_MAX}" required autofocus></label>
<label>본문 <textarea name="body" maxlength="${BODY_MAX}" required>${esc(body)}</textarea></label>
<h2>결재선</h2>
<p class="meta">1단계부터 차례대로 결재합니다. 같은 사람을 두 번 넣을 수 없습니다.</p>
${Array.from({ length: STEPS_MAX }, pick).join('\n')}
<div class="row"><button class="primary">올리기</button><a class="btn ghost" href="/approvals?box=mine">취소</a></div>
</form>`,
  });
}

function detailPage(req, doc, { error = '', note = '' } = {}) {
  const now = currentStep(doc);
  const url = `/approvals/${doc.id}`;
  const dash = '<span class="meta">-</span>';
  const turn = now ? `<p class="notice">지금 차례: <b>${esc(now.approver_name)} ${esc(now.approver_title)}</b>${leftTag(now.approver_user_status)} (${now.step_no}/${doc.steps.length}단계)</p>` : '';
  const stepRow = (s) => `<tr${s === now ? ' class="now" aria-current="step"' : ''}><td>${s.step_no}</td><td>${esc(s.approver_name)}${leftTag(s.approver_user_status)}</td>
<td>${esc(s.approver_department_name)} ${esc(s.approver_title)}</td><td>${s === now ? '<span class="tag amber">지금 차례</span>' : STEP_LABELS[s.status]}</td>
<td class="meta">${s.acted_at ? esc(fmtDate(s.acted_at)) : dash}</td><td class="post-body">${s.note ? esc(s.note) : dash}</td></tr>`;
  const decideForm = canDecideStep(req.user, doc) ? `<form class="card" method="post" action="${url}/approve">
<h2>내 결재</h2>
${csrfField(req)}
${error ? `<p class="error">${esc(error)}</p>` : ''}
<label>의견 <small>(반려할 때는 꼭 적어 주세요)</small> <textarea name="note" maxlength="${NOTE_MAX}">${esc(note)}</textarea></label>
<div class="row"><button class="primary">승인</button><button class="danger" formaction="${url}/reject">반려</button></div>
</form>` : '';
  const withdrawForm = doc.status === 'in_progress' && canWithdrawApproval(req.user, doc) ? `<form class="card" method="post" action="${url}/withdraw">
${csrfField(req)}
<p class="meta">진행 중인 문서는 회수할 수 있습니다. 내용이나 결재선을 고치려면 회수하고 새로 올립니다.</p>
<div class="row"><button class="danger">회수</button></div>
</form>` : '';
  return layout(req, {
    title: doc.title, active: 'approvals',
    body: `<p class="meta"><a href="/approvals">결재</a></p>
<div class="bar"><h1>${esc(doc.title)}</h1>${DOC_LABELS[doc.status]}</div>
${turn}
<div class="card"><dl>
<dt>올린 사람</dt><dd>${esc(doc.requester_name)} ${esc(doc.requester_title)}${leftTag(doc.requester_status)} · <span class="tag">${esc(doc.requester_department_name)}</span></dd>
<dt>올린 시각</dt><dd>${esc(fmtDate(doc.created_at))}</dd>
<dt>끝난 시각</dt><dd>${doc.closed_at ? esc(fmtDate(doc.closed_at)) : dash}</dd>
</dl></div>
<div class="card post-body">${esc(doc.body)}</div>
<h2>결재선</h2>
<table><thead><tr><th>단계</th><th>결재자</th><th>부서·직급</th><th>상태</th><th>처리 시각</th><th>의견</th></tr></thead><tbody>
${doc.steps.map(stepRow).join('\n')}
</tbody></table>
${decideForm}
${withdrawForm}
<p><a class="btn ghost" href="/approvals">목록으로</a></p>`,
  });
}
