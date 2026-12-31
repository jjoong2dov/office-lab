// 결재. 직원이 양식을 골라 문서를 올리고, 앞 단계가 승인해야 다음 단계 차례가 된다.
// 결재선은 양식의 line_mode 를 따른다. manual 은 올린 사람이 고르고, rule 은 approval-line.js 가 정한다 (요청의 approver_ids 는 무시).
// 읽을 수 있는지·지금 내 차례인지·회수할 수 있는지는 policy.js 의 함수만 부른다.
// 처리 순서: 로그인 → 문서가 있나·읽을 수 있나(404) → 끝났나·내 단계가 처리됐나(409) → 그 행동을 할 사람인가(403) → 입력(400) → 변경.
// 변경은 조건 붙은 UPDATE 로만 한다. 문서와 단계를 한 트랜잭션에서 바꾸고, 하나라도 바뀐 행이 없으면 모두 되돌리고 409.
// 늘 문서를 먼저, 단계를 나중에 바꾼다. 동시에 온 처리는 문서 줄에서 차례로 기다리므로 서로 엇갈려 잠기지 않는다.
// 담당이 오늘 결재를 맡겨 두었으면 맡은 사람도 처리한다. 맡기기가 살아 있는지는 처리하는 트랜잭션 안에서 다시 본다.
// 양식의 칸은 버전마다 다르다. 올릴 때는 지금 버전으로만 받고, 상세는 문서가 가리키는 버전으로 그린다 (칸 규칙은 approval-form.js).
// 다시 올리기(?from=, previous_doc_id)는 새 문서다. 원래 문서는 바꾸지 않고, 순서는 404 → 403 → 409 이다.
// 같은 올리기가 또 왔는지는 먼저 찾아보지 않는다. 넣어 보고 DB 의 UNIQUE (requester_id, submit_key) 가 판단한다.
// 참조자(cc_ids)는 결재선이 정해진 뒤 비교하고 문서와 같이 저장한다. 문서함의 조건은 approval-boxes.js 에 있다.
// 문서번호는 마지막 단계가 승인되어 완료될 때만, 완료로 바꾸는 그 UPDATE 에서 붙인다. 번호를 정하는 일은 approval-number.js 에 있다.
// 제목·본문·첨부를 누가 보는지는 policy.js 의 표(canDoApproval)가 등급마다 정한다. 목록과 링크의 제목은 displayTitle 만 거친다.
// 보안 문서에는 참조자를 넣을 수 없다. 첨부는 올린 사람이 진행 중일 때만 붙이고, 파일을 받고 보내는 일은 file-store.js 에 있다.
// 결재와 함께 일어나야 하는 다른 일은 approval-effects.js 에 양식마다 등록되어 있다. 여기서는 무슨 일인지 모르고, 결재를 바꾸는 트랜잭션에서 부르기만 한다.
// 차례와 결과를 알리는 일은 notifications.js 에 있다. 여기서는 결재를 바꾸는 트랜잭션에서 부르기만 한다.
// 기록: 404·403 은 denied, 409·400 과 없는 문서는 기록하지 않는다. 제목·본문·입력값·의견·찾은 글자·파일 이름은 넣지 않는다.
import crypto from 'node:crypto';
import express from 'express';
import { requireLogin } from '../auth.js';
import {
  canReadApproval, canDoApproval, displayTitle, SECURITY_LEVELS, isCcOf, canDecideStep, actsOnBehalfOf, hasFinishedStep,
  canWithdrawApproval, canResubmitApproval, canAttachToApproval, isApproverOf, canSeeDocCost,
} from '../policy.js';
import { isBox, listBox, countBoxes, searchDocs } from '../approval-boxes.js';
import { LIVE_DELEGATIONS, activeDelegateOf } from '../approval-delegation.js';
import { resolveApprovalLine, resolveLineBands } from '../approval-line.js';
import { assignNumber } from '../approval-number.js';
import {
  runEffect, effectDetail, effectPrefill, effectInputs, effectFixedValues, effectSameInputs,
  effectWriteNotices, effectWriteMark, effectDecideMark, effectCostKeys, usesLineAmount, lineAmountOf, EffectRefused,
} from '../approval-effects.js';
import { loadForms, rawValues, checkValues, diffFields, lockCurrentVersionId } from '../approval-form.js';
import { FILE_MAX_BYTES, receiveFile, saveUpload, sendStored } from '../file-store.js';
import { notifyTurn, notifyResult, markDocRead, loadCounts } from '../notifications.js';
import { withTransaction } from '../db.js';
import { employed } from '../employed.js';
import { record } from '../audit.js';
import { layout, esc, fmtDate, fmtSize, csrfField, notFound } from '../views.js';

const TITLE_MAX = 200;
const BODY_MAX = 20000;
const NOTE_MAX = 1000;
const STEPS_MAX = 5;
const CC_MAX = 10;
const SEARCH_MAX = 100;
const DEFAULT_FORM = 'GEN';   // 양식을 고르지 않은 쓰기 화면
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// 다시 올릴 수 있는 상태와, 화면에서 그 상태를 부르는 말
const RESUBMITTABLE = { rejected: '반려된', withdrawn: '회수한' };
const BAD_APPROVER = '없는 사람이나 퇴사한 사람은 결재자로 넣을 수 없습니다. 다시 골라 주세요.';
const BAD_CC = '없는 사람이나 퇴사한 사람은 참조자로 넣을 수 없습니다. 다시 골라 주세요.';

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
const LEVEL_TAGS = {
  normal: `<span class="tag gray">${SECURITY_LEVELS.normal}</span>`,
  confidential: `<span class="tag red">${SECURITY_LEVELS.confidential}</span>`,
};
const STEP_LABELS = {
  waiting: '<span class="tag gray">대기</span>',
  approved: '<span class="tag">승인</span>',
  rejected: '<span class="tag red">반려</span>',
  skipped: '<span class="tag gray">처리 안 함</span>',
};

// 처리 행동마다: 누가 할 수 있는지(policy), 의견을 받는지·꼭 있어야 하는지, 403 안내.
const ACTIONS = {
  approve: { can: canDecideStep, note: 'optional', forbidden: '지금 차례인 결재자나 그 결재를 맡은 사람만 승인할 수 있습니다.' },
  reject: { can: canDecideStep, note: 'required', forbidden: '지금 차례인 결재자나 그 결재를 맡은 사람만 반려할 수 있습니다.' },
  withdraw: { can: canWithdrawApproval, note: 'none', forbidden: '올린 사람만 회수할 수 있습니다.' },
};

// 그사이 다른 처리가 먼저 끝났다. 던지면 트랜잭션이 되돌려지고, 경로가 409 로 답한다.
class Conflict extends Error {}
function mustChange({ rowCount }) {
  if (rowCount === 0) throw new Conflict();
}

// 결재선이나 참조자를 정할 수 없다. 던지면 트랜잭션이 되돌려지고, 경로가 400 으로 이유를 보여 준다.
class BadLine extends Error {}

// 쓰는 사이에 양식의 새 버전이 생겼다. 던지면 트랜잭션이 되돌려지고, 경로가 409 로 쓴 내용을 되돌려 준다.
class StaleForm extends Error {}

// 원래 문서를 이어서 올릴 수 없다. status 는 응답 코드(404, 403, 409, 400), doc 은 원래 문서(없으면 null).
class BadPrevious extends Error {
  constructor(status, doc, text = '') { super(text); this.status = status; this.doc = doc; }
}

const currentStep = (doc) => doc.steps.find((s) => s.step_no === doc.current_step);

// 문서와 결재선·참조자를 한 문장으로 읽는다. 두 번에 나눠 읽으면 그 사이의 처리 때문에 문서와 단계가 어긋나 보일 수 있다.
const DOC_SQL = `
  SELECT d.id, d.doc_no, d.form_id, d.previous_doc_id, nx.id AS next_doc_id, d.requester_id, d.requester_department_name, d.requester_title, d.title, d.body, d.security_level,
         d.status, d.current_step, d.created_at, d.closed_at,
         f.code AS form_code, f.name AS form_name, v.version AS form_version, v.fields AS form_fields, d.field_values,
         u.display_name AS requester_name, u.status AS requester_status, s.steps, c.cc,
         g.delegate_id AS current_delegate_id, g.delegate_name AS current_delegate_name
    FROM approval_docs d
    JOIN approval_forms f ON f.id = d.form_id
    JOIN approval_form_versions v ON v.id = d.form_version_id
    JOIN users u ON u.id = d.requester_id
    LEFT JOIN approval_docs nx ON nx.previous_doc_id = d.id
    LEFT JOIN approval_steps cur ON cur.doc_id = d.id AND cur.step_no = d.current_step
    LEFT JOIN (${LIVE_DELEGATIONS}) g ON g.delegator_id = cur.assignee_id
    CROSS JOIN LATERAL (
      SELECT json_agg(json_build_object(
               'step_no', p.step_no, 'approver_id', p.approver_id, 'approver_name', a.display_name,
               'assignee_id', p.assignee_id, 'assignee_name', t.display_name, 'assignee_title', t.title,
               'assignee_user_status', t.status, 'acted_by', p.acted_by, 'acted_by_name', b.display_name,
               'approver_department_name', p.approver_department_name,
               'approver_title', p.approver_title, 'status', p.status, 'note', p.note, 'acted_at', p.acted_at)
             ORDER BY p.step_no) AS steps
        FROM approval_steps p
        JOIN users a ON a.id = p.approver_id
        JOIN users t ON t.id = p.assignee_id
        LEFT JOIN users b ON b.id = p.acted_by
       WHERE p.doc_id = d.id) s
    CROSS JOIN LATERAL (
      SELECT coalesce(json_agg(json_build_object(
               'user_id', k.user_id, 'name', w.display_name, 'status', w.status,
               'department_name', k.department_name, 'title', k.title)
             ORDER BY w.display_name, k.user_id), '[]') AS cc
        FROM approval_cc k JOIN users w ON w.id = k.user_id
       WHERE k.doc_id = d.id) c`;

// approver_ids, cc_ids 를 순서 있는 글자 목록으로. 같은 이름이 여러 번 온 배열과 쉼표로 이은 글자를 둘 다 받고, 빈 칸은 버린다.
function parseList(raw) {
  return [raw ?? ''].flat().flatMap((v) => String(v).split(',')).map((v) => v.trim()).filter((v) => v !== '');
}

// 양식에 등록된 일이 정한 칸(fixed.values)을 덮어쓴 입력값. 요청이나 원래 문서에 든 그 칸의 값은 버린다.
const withFixed = (raw, fixed) => new Map([...raw, ...Object.entries(fixed?.values ?? {})]);

// 원래 문서(doc)를 이 사람이 이어서 올릴 수 있는지 본다. 안 되면 BadPrevious 를 던진다. 화면·저장 전·저장하는 트랜잭션이 모두 이 함수를 쓴다.
// 이미 이어서 올린 문서가 있는지는 여기서 보지 않는다. 같은 키의 다시 보내기인지를 그보다 먼저 봐야 하기 때문이다.
function checkPrevious(user, doc) {
  if (!doc || !canReadApproval(user, doc)) throw new BadPrevious(404, doc);
  if (!canResubmitApproval(user, doc)) throw new BadPrevious(403, doc, '올린 사람만 고쳐서 다시 올릴 수 있습니다.');
  if (!Object.hasOwn(RESUBMITTABLE, doc.status)) throw new BadPrevious(409, doc, '반려되거나 회수한 문서만 고쳐서 다시 올릴 수 있습니다.');
}
const alreadyContinued = (doc) => new BadPrevious(409, doc, '이 문서는 이미 고쳐서 다시 올렸습니다. 한 문서는 한 번만 이어서 올립니다.');

// 403·409 처럼 짧게 알리는 화면. link 가 있으면 { href, label } 단추를 하나 더 보여 준다.
function message(req, res, code, heading, text, back, link = null) {
  const button = link ? `<p><a class="btn" href="${esc(link.href)}">${esc(link.label)}</a></p>` : '';
  res.status(code).send(layout(req, {
    title: heading, active: 'approvals',
    body: `<div class="empty"><h1>${esc(heading)}</h1><p>${esc(text)}</p>${button}<p><a href="${esc(back)}">돌아가기</a></p></div>`,
  }));
}

export function approvalRoutes(pool, filesDir) {
  const r = express.Router();

  // 문서 한 건 (결재선 포함). 없으면 null. 트랜잭션 안에서는 그 client 를 준다.
  async function loadDoc(rawId, db = pool) {
    const id = parseId(rawId);
    if (id === null) return null;
    return (await db.query(`${DOC_SQL} WHERE d.id = $1`, [id])).rows[0] || null;
  }

  // 결재자나 참조자로 고를 수 있는 사람: 재직 중인 다른 직원
  async function peopleChoices(userId) {
    const { rows } = await pool.query(
      `SELECT u.id, u.display_name, u.title, d.name AS department_name
         FROM users u JOIN departments d ON d.id = u.department_id
        WHERE ${employed('u')} AND u.id <> $1
        ORDER BY d.name, u.display_name`, [userId]);
    return rows;
  }

  // 그 양식의 버전 하나. 번호가 틀렸거나 다른 양식의 버전이면 null.
  async function findVersion(formId, rawId) {
    const id = parseId(rawId);
    if (id === null) return null;
    return (await pool.query(
      'SELECT id, version, fields FROM approval_form_versions WHERE id = $1 AND form_id = $2', [id, formId])).rows[0] || null;
  }
  const findForm = (forms, rawId) => forms.find((f) => Number(f.id) === parseId(rawId)) || null;

  // 이어서 올릴 수 없을 때의 응답. 있는 문서의 404·403 만 거부로 기록한다.
  async function refusePrevious(req, res, { status, doc, message: text }) {
    if (doc && (status === 404 || status === 403)) {
      await record(pool, req, { action: 'approval.create', resourceType: 'approval', resourceId: doc.id, result: 'denied' });
    }
    if (status === 404) return notFound(req, res);
    // 이어서 올린 문서는 같은 사람이 올린 것이라 늘 읽을 수 있다.
    const link = status === 409 && doc.next_doc_id !== null ? { href: `/approvals/${doc.next_doc_id}`, label: '다시 올린 문서 보기' } : null;
    return message(req, res, status, status === 403 ? '할 수 없는 일입니다' : '다시 올릴 수 없습니다', text, `/approvals/${doc.id}`, link);
  }

  // 양식이 더 받는 값(inputs)과, 그것이 정해 고칠 수 없는 칸(fixed). 등록된 일이 거절하면 EffectRefused 다.
  async function readInputs(req, form, source, { previous = null, opening }) {
    const inputs = await effectInputs(pool, form.code, source, previous?.id ?? null);
    return { inputs, fixed: await effectFixedValues(pool, form.code, { userId: req.user.id, inputs, opening }) };
  }
  const refuseInputs = (req, res, e) => {
    if (!(e instanceof EffectRefused)) throw e;
    return message(req, res, e.status, '올릴 수 없습니다', e.message, e.back ?? '/approvals?box=mine');
  };

  // 이어진 문서. 읽는 권한은 문서마다 따로 본다.
  // 이전 문서를 읽을 수 없으면 상태만 남기고, 다시 올린 문서를 읽을 수 없으면 있다는 것도 알리지 않는다.
  async function linkedDocs(user, doc) {
    const previous = doc.previous_doc_id === null ? null : await loadDoc(doc.previous_doc_id);
    const next = doc.next_doc_id === null ? null : await loadDoc(doc.next_doc_id);
    return {
      previous: previous && !canReadApproval(user, previous) ? { hidden: true, status: previous.status } : previous,
      next: next && canReadApproval(user, next) ? next : null,
    };
  }

  // 상세에 보일 첨부. 받을 수 없는 사람에게는 개수만 준다 (파일 이름은 읽지도 않는다).
  async function attachmentsFor(user, doc) {
    if (!canDoApproval(user, doc, 'download')) {
      const { rows } = await pool.query('SELECT count(*)::int AS n FROM approval_attachments WHERE doc_id = $1', [doc.id]);
      return { count: rows[0].n, files: null };
    }
    const { rows } = await pool.query(
      'SELECT id, original_name, size_bytes, created_at FROM approval_attachments WHERE doc_id = $1 ORDER BY id', [doc.id]);
    return { count: rows.length, files: rows };
  }

  // 내가 처리한 문서에서 이어 갈 다음 문서: 결재할 문서 가운데 가장 먼저 올라온 것. 이 문서에 아직 내가 할 일이 있으면 null.
  async function nextTodoFor(user, doc) {
    if (canDecideStep(user, doc) || !doc.steps.some((s) => Number(s.acted_by) === Number(user.id))) return null;
    return (await listBox(pool, user, 'todo')).at(-1) ?? null;
  }

  // 상세 화면에 문서 말고 더 필요한 것
  const detailExtras = async (user, doc) => ({
    nextTodo: await nextTodoFor(user, doc),
    decideMark: canDecideStep(user, doc) ? await effectDecideMark(pool, doc.form_code, { docId: doc.id }) : null,
    links: await linkedDocs(user, doc), attachments: await attachmentsFor(user, doc),
    effect: await effectDetail(pool, doc.form_code, {
      docId: doc.id, isRequester: Number(doc.requester_id) === Number(user.id), isApprover: isApproverOf(user, doc), seesCost: canSeeDocCost(user, doc),
    }),
  });

  // 쓰기 화면. manual 이면 고를 수 있는 사람을, rule 이면 지금 규칙으로 푼 결재선을 보여 준다.
  // 다시 올리기를 처음 열었으면(first) 원래 결재자와 참조자를 골라 두고, 이제 고를 수 없는 사람은 빼고 알려 준다.
  async function renderNew(req, forms, form, values = {}) {
    const people = await peopleChoices(req.user.id);
    const can = new Set(people.map((p) => String(p.id)));
    const first = Boolean(values.previous && !values.chosen);
    const page = { ...values, people, ccPeople: people, mark: await effectWriteMark(pool, form.code, { user: req.user }) };
    let taken;   // 결재선에 든 사람
    if (form.line_mode === 'manual') {
      if (first) {
        const line = values.previous.steps;
        page.chosen = line.map((s) => String(s.approver_id)).filter((id) => can.has(id));
        page.dropped = line.filter((s) => !can.has(String(s.approver_id))).map((s) => s.approver_name);
      }
      taken = new Set(page.chosen);
    } else {
      const who = { formId: form.id, requesterId: req.user.id };
      page.bands = usesLineAmount(form.code) ? await resolveLineBands(pool, who)
        : [{ from: 0, below: null, line: await resolveApprovalLine(pool, who) }];
      const lines = page.bands.map((b) => b.line).filter((l) => l.ok);
      const { rows } = await pool.query(
        'SELECT id, display_name FROM users WHERE id = ANY($1::bigint[])', [lines.flatMap((l) => l.steps.map((s) => s.approverId))]);
      const names = new Map(rows.map((u) => [Number(u.id), u.display_name]));
      for (const l of lines) l.steps = l.steps.map((s) => ({ ...s, name: names.get(s.approverId) }));
      // 어느 금액이든 결재선에 드는 사람. 금액에 따라 드는 사람은 참조자로 고를 수 있고, 겹치는지는 올릴 때 본다.
      const inLine = lines.map((l) => new Set(l.steps.map((s) => String(s.approverId))));
      taken = new Set([...(inLine[0] ?? [])].filter((id) => inLine.every((s) => s.has(id))));
      page.ccPeople = people.filter((p) => !taken.has(String(p.id)));   // 결재선이 이미 정해져 있으므로 거기 든 사람은 빼고 보여 준다
    }
    if (first) {
      const ok = (c) => can.has(String(c.user_id)) && !taken.has(String(c.user_id));
      page.cc = values.previous.cc.filter(ok).map((c) => String(c.user_id));
      page.ccDropped = values.previous.cc.filter((c) => !ok(c)).map((c) => c.name);
    }
    return newPage(req, forms, form, page);
  }

  // 문서함 네 개. box 가 없으면 todo. 찾을 글자(q)가 있으면 문서함 대신 열 수 있는 문서 전체에서 찾은 목록이다.
  r.get('/approvals', requireLogin, async (req, res) => {
    // PostgreSQL 의 text 에는 NUL 글자를 넣을 수 없으므로 뺀다.
    const q = String(req.query.q ?? '').replaceAll('\0', '').trim();
    if (len(q) > SEARCH_MAX) {
      return message(req, res, 400, '찾을 글자가 너무 깁니다', `찾을 글자는 1~${SEARCH_MAX}자로 적어 주세요.`, '/approvals');
    }
    if (q !== '') {
      const [docs, counts] = await Promise.all([searchDocs(pool, req.user, q), countBoxes(pool, req.user)]);
      return res.send(listPage(req, { q, docs, counts }));
    }
    const box = req.query.box ?? 'todo';
    if (!isBox(box)) return notFound(req, res);
    const [docs, counts] = await Promise.all([listBox(pool, req.user, box), countBoxes(pool, req.user)]);
    res.send(listPage(req, { box, docs, counts }));
  });

  // 올리기 화면. ?form=<양식 번호> 가 없으면 일반 결재.
  // ?from=<문서 번호> 면 그 문서를 고쳐서 다시 올리는 화면이고, 양식은 그 문서의 것이다.
  r.get('/approvals/new', requireLogin, async (req, res) => {
    const forms = await loadForms(pool);
    if (req.query.from !== undefined) {
      const previous = await loadDoc(req.query.from);
      try {
        checkPrevious(req.user, previous);
        if (previous.next_doc_id !== null) throw alreadyContinued(previous);
      } catch (e) {
        if (e instanceof BadPrevious) return refusePrevious(req, res, e);
        throw e;
      }
      // 원래 문서의 내용을 보여 주므로 읽은 것으로 기록한다.
      await record(pool, req, { action: 'approval.read', resourceType: 'approval', resourceId: previous.id, result: 'ok' });
      const own = forms.find((f) => f.id === previous.form_id);
      // 지금 버전의 칸에 있는 값만 옮긴다.
      const raw = new Map(own.fields.filter((f) => Object.hasOwn(previous.field_values, f.key))
        .map((f) => [f.key, String(previous.field_values[f.key])]));
      let given;
      try {
        given = await readInputs(req, own, req.query, { previous, opening: true });
      } catch (e) { return refuseInputs(req, res, e); }
      return res.send(await renderNew(req, forms, own, {
        previous, title: previous.title, body: previous.body, level: previous.security_level, raw: withFixed(raw, given.fixed), ...given,
      }));
    }
    const form = req.query.form === undefined ? forms.find((f) => f.code === DEFAULT_FORM) : findForm(forms, req.query.form);
    if (!form) return notFound(req, res);
    let given;
    try {
      given = await readInputs(req, form, req.query, { opening: true });
    } catch (e) { return refuseInputs(req, res, e); }
    const filled = given.fixed ?? await effectPrefill(pool, form.code, { userId: req.user.id, query: req.query });
    res.send(await renderNew(req, forms, form, filled ? { title: filled.title, raw: new Map(Object.entries(filled.values)), ...given } : {}));
  });

  // 올리기. 옛 버전으로 왔으면 409, 입력이 하나라도 맞지 않으면 400. 어느 경우든 아무것도 저장하지 않는다.
  // 같은 키로 이미 올린 문서가 있으면, 내용이 같을 때는 그 문서로 보내고 다를 때는 409.
  r.post('/approvals', requireLogin, async (req, res) => {
    const forms = await loadForms(pool);
    const form = findForm(forms, req.body?.form_id);
    if (!form) return message(req, res, 400, '올릴 수 없습니다', '없는 결재 양식입니다. 양식을 다시 골라 주세요.', '/approvals/new');
    const byRule = form.line_mode === 'rule';
    const title = String(req.body?.title ?? '').trim();
    const body = cleanText(req.body?.body);
    // rule 양식에서는 요청에 온 결재자를 읽지도 않는다.
    const chosen = byRule ? [] : parseList(req.body?.approver_ids);
    const chosenIds = chosen.map(parseId);
    // 참조자는 순서가 없는 집합이다. 같은 번호는 한 번으로 치고, 번호순으로 맞춰 둔다.
    const cc = parseList(req.body?.cc_ids);
    let ccIds = [...new Set(cc.map(parseId))].sort((a, b) => a - b);
    // 등급. 고르지 않으면 일반이고, 없는 등급은 아래에서 400 이다.
    const level = req.body?.security_level === undefined ? 'normal' : String(req.body.security_level);

    // 원래 문서를 먼저 본다. 아래의 400 화면이 그 문서의 반려 이유를 보여 주므로, 읽을 수 있는 사람인지부터 가린다.
    const rawPrevious = req.body?.previous_doc_id;
    let previous = null;
    if (rawPrevious !== undefined && rawPrevious !== '') {
      try {
        previous = await loadDoc(rawPrevious);
        checkPrevious(req.user, previous);
        if (previous.form_id !== form.id) throw new BadPrevious(400, previous, '원래 문서와 같은 양식으로만 다시 올릴 수 있습니다.');
      } catch (e) {
        if (e instanceof BadPrevious) return refusePrevious(req, res, e);
        throw e;
      }
    }

    // 양식에 등록된 일이 정하는 칸은 요청에 무엇이 왔든 거기서 정한 값을 쓴다.
    let given;
    try {
      given = await readInputs(req, form, req.body, { previous, opening: false });
    } catch (e) { return refuseInputs(req, res, e); }
    const raw = withFixed(rawValues(req.body), given.fixed);

    // 원래 문서의 참조자는 쓰기 화면에 미리 골라져 있다. 보안 문서로 올릴 때는 그 사람들을 빼고, 새로 고른 참조자가 있으면 아래에서 400 이다.
    if (previous && level === 'confidential') ccIds = ccIds.filter((id) => !previous.cc.some((c) => Number(c.user_id) === id));

    const sentKey = req.body?.submit_key;
    const submitKey = typeof sentKey === 'string' && UUID_RE.test(sentKey) ? sentKey : null;
    // 저장하지 않았으므로 되돌려 주는 화면은 같은 키를 그대로 쓴다 (키가 틀렸으면 새로 만든다).
    const fail = async (error) => res.status(400).send(
      await renderNew(req, forms, form, { error, title, body, level, chosen, cc, raw, previous, submitKey, ...given }));
    if (submitKey === null) return fail('올리기 키가 없거나 모양이 틀립니다. 아래 내용을 확인하고 다시 올려 주세요.');

    if (!Object.hasOwn(SECURITY_LEVELS, level)) return fail('없는 등급입니다. 일반과 보안 가운데 하나를 골라 주세요.');

    const sent = await findVersion(form.id, req.body?.form_version_id);
    if (!sent) return fail('양식의 버전을 알 수 없습니다. 아래 내용을 확인하고 다시 올려 주세요.');
    const stale = async () => {
      const now = (await loadForms(pool)).find((f) => f.id === form.id);
      const ccNames = (await peopleChoices(req.user.id)).filter((p) => ccIds.includes(Number(p.id))).map((p) => p.display_name);
      res.status(409).send(stalePage(req, now, sent, { title, body, level, raw, previous, ccNames, inputs: given.inputs }));
    };
    // 올리기가 아니라 "참조자 고르기" 단추다. 저장하지 않고, 쓰던 내용 그대로 고르는 목록을 펼친 쓰기 화면을 준다.
    if (req.body?.pick_cc !== undefined) {
      if (sent.id !== form.version_id) return stale();
      return res.send(await renderNew(req, forms, form, { title, body, level, chosen, cc, raw, previous, submitKey, pickCc: true, ...given }));
    }
    // 옛 버전으로 왔어도 이미 올린 것을 다시 보낸 요청일 수 있다. 그래서 여기서 바로 409 로 답하지 않고, 저장하는 트랜잭션에서 키를 본 뒤에 버전을 본다.
    // 입력이 틀렸을 때는 옛 버전이면 409, 지금 버전이면 400 이다. 옛 버전으로 쓴 입력을 지금 버전의 규칙으로 따지지 않는다.
    const invalid = (error) => (sent.id !== form.version_id ? stale() : fail(error));

    if (len(title) < 1 || len(title) > TITLE_MAX) return invalid(`제목은 1~${TITLE_MAX}자로 적어 주세요.`);
    if (len(body) < 1 || len(body) > BODY_MAX) return invalid(`본문은 1~${BODY_MAX}자로 적어 주세요.`);
    const checked = checkValues(sent.fields, raw);
    if (!checked.ok) return invalid(checked.error);
    if (!byRule) {
      if (chosenIds.length < 1 || chosenIds.length > STEPS_MAX) return invalid(`결재자는 1~${STEPS_MAX}명을 골라 주세요.`);
      if (chosenIds.includes(req.user.id)) return invalid('올린 사람 자신은 결재자로 넣을 수 없습니다.');
      if (chosenIds.includes(null)) return invalid(BAD_APPROVER);
      if (new Set(chosenIds).size !== chosenIds.length) return invalid('같은 사람을 결재선에 두 번 넣을 수 없습니다.');
    }
    if (level === 'confidential' && ccIds.length > 0) {
      return invalid('보안 문서에는 참조자를 넣을 수 없습니다. 고른 참조자를 모두 빼거나 등급을 일반으로 바꿔 주세요.');
    }
    if (ccIds.length > CC_MAX) return invalid(`참조자는 ${CC_MAX}명까지 고를 수 있습니다.`);
    if (ccIds.includes(null)) return invalid(BAD_CC);
    if (ccIds.includes(req.user.id)) return invalid('올린 사람 자신은 참조자로 넣을 수 없습니다.');

    let saved;   // { id, sameContent }. 새로 올렸으면 sameContent 는 true
    try {
      saved = await withTransaction(pool, async (client) => {
        // 원래 문서를 잠그고 다시 본다. 같은 문서를 이어 올리는 요청은 여기서 차례로 기다린다.
        if (previous) {
          await client.query('SELECT id FROM approval_docs WHERE id = $1 FOR UPDATE', [previous.id]);
          checkPrevious(req.user, await loadDoc(previous.id, client));
        }
        // 문서에 적는 소속과 아래에서 푸는 결재선이 어긋나지 않게, 올린 사람의 부서 이동을 먼저 막는다.
        await lockActiveUsers(client, [req.user.id]);
        // 문서를 먼저 넣어 키의 자리를 잡고, 버전과 결재선은 그다음에 본다. 어긋나면 던져서 문서까지 되돌린다.
        // 이 순서라야 다시 보낸 요청이 그사이 바뀐 양식·부서장·퇴사 때문에 거부되지 않고 처음 문서로 간다.
        // 같은 키가 동시에 오면 뒤의 것은 앞의 것이 끝날 때까지 여기서 기다린다. 소속·직급은 저장하는 순간 DB 에서 읽는다.
        const { rows } = await client.query(
          `INSERT INTO approval_docs(form_id, requester_id, requester_department_id, requester_department_name, requester_title,
                                     title, body, current_step, form_version_id, field_values, previous_doc_id, submit_key, security_level)
           SELECT $4, u.id, d.id, d.name, u.title, $2, $3, 1, $5, $6::jsonb, $7, $8, $9
             FROM users u JOIN departments d ON d.id = u.department_id
            WHERE u.id = $1
           ON CONFLICT (requester_id, submit_key) DO NOTHING
           RETURNING id`,
          [req.user.id, title, body, form.id, sent.id, JSON.stringify(checked.values), previous?.id ?? null, submitKey, level]);
        if (rows.length === 0) {
          const found = await findSubmitted(client, {
            requesterId: req.user.id, submitKey, formId: form.id, versionId: sent.id, title, body, level,
            values: checked.values, previousId: previous?.id ?? null, approverIds: byRule ? null : chosenIds, ccIds,
          });
          const sameInputs = await effectSameInputs(client, form.code, { docId: found.id, inputs: given.inputs });
          return { ...found, sameContent: found.sameContent && sameInputs };
        }
        // 확인한 뒤 저장 전에 새 버전이 생겼을 수 있으므로, 양식을 잠그고 다시 본다.
        if (await lockCurrentVersionId(client, form.id) !== sent.id) throw new StaleForm();
        const approverIds = byRule ? await lockRuleLine(client, {
          formId: form.id, requesterId: req.user.id, amount: lineAmountOf(form.code, checked.values),
        }) : await lockChosenLine(client, chosenIds);
        await lockCc(client, ccIds, approverIds);
        await client.query(
          `INSERT INTO approval_steps(doc_id, step_no, approver_id, approver_department_id, approver_department_name, approver_title,
                                      assignee_id)
           SELECT $1, l.step_no, u.id, d.id, d.name, u.title, u.id
             FROM unnest($2::bigint[]) WITH ORDINALITY AS l(user_id, step_no)
             JOIN users u ON u.id = l.user_id
             JOIN departments d ON d.id = u.department_id`, [rows[0].id, approverIds]);
        await client.query(
          `INSERT INTO approval_cc(doc_id, user_id, department_id, department_name, title)
           SELECT $1, u.id, d.id, d.name, u.title
             FROM users u JOIN departments d ON d.id = u.department_id
            WHERE u.id = ANY($2::bigint[])`, [rows[0].id, ccIds]);
        // 다시 보낸 요청은 위에서 돌아갔으므로 문서 하나에 한 번만 부른다.
        await runEffect('submitted', client, form.code, {
          docId: rows[0].id, requesterId: req.user.id, values: checked.values, actorId: req.user.id, req, inputs: given.inputs,
        });
        await notifyTurn(client, { docId: rows[0].id, actorId: req.user.id });
        await record(client, req, {
          action: 'approval.create', resourceType: 'approval', resourceId: rows[0].id, result: 'ok',
          detail: {
            ...(previous ? { previous_doc_id: Number(previous.id) } : {}),
            ...(ccIds.length > 0 ? { cc: ccIds.length } : {}),
            ...(level === 'confidential' ? { security_level: level } : {}),
          },
        });
        return { id: rows[0].id, sameContent: true };
      });
    } catch (e) {
      if (e instanceof StaleForm) return stale();
      if (e instanceof BadLine || e instanceof EffectRefused) return fail(e.message);
      if (e instanceof BadPrevious) return refusePrevious(req, res, e);
      // 다른 키로 이미 이어서 올렸다. 같은 키였다면 ON CONFLICT 가 먼저 받아 여기까지 오지 않는다.
      if (e.code === '23505' && e.constraint === 'approval_docs_previous_doc_key') {
        return refusePrevious(req, res, alreadyContinued(await loadDoc(previous.id)));
      }
      throw e;
    }
    const url = `/approvals/${saved.id}`;
    if (!saved.sameContent) {
      return message(req, res, 409, '이미 올린 화면입니다',
        '이 쓰기 화면으로는 다른 내용의 문서를 이미 올렸습니다. 이번에 보낸 내용은 저장하지 않았습니다. 새 문서로 올리려면 쓰기 화면을 새로 열어 주세요.',
        '/approvals?box=mine', { href: url, label: '먼저 올린 문서 보기' });
    }
    res.redirect(url);
  });

  // 상세. 없는 문서와 읽을 수 없는 문서는 같은 404 로 답한다 (읽을 수 없는 경우만 거부로 기록).
  r.get('/approvals/:id', requireLogin, async (req, res) => {
    const doc = await loadDoc(req.params.id);
    if (!doc) return notFound(req, res);
    const ok = canReadApproval(req.user, doc);
    await record(pool, req, { action: 'approval.read', resourceType: 'approval', resourceId: doc.id, result: ok ? 'ok' : 'denied' });
    if (!ok) return notFound(req, res);
    // 이 화면의 위쪽 숫자에도 방금 읽은 것이 빠지게 다시 센다.
    if (await markDocRead(pool, { userId: req.user.id, docId: doc.id })) req.counts = await loadCounts(pool, req.user.id);
    res.send(detailPage(req, doc, await detailExtras(req.user, doc)));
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
        '문서가 끝났거나, 이 단계가 이미 처리되었거나, 맡은 결재가 끝났습니다. 이번 요청으로 바뀐 것은 없습니다.', back);
      // 앞 단계를 처리한 사람이 다음 단계도 처리할 수 있다 (맡은 사람이 결재선에도 있을 때). 지금 할 수 있는 사람은 409 로 막지 않는다.
      const can = spec.can(req.user, doc);
      if (doc.status !== 'in_progress' || (!can && hasFinishedStep(req.user, doc))) return conflict();
      // 폼을 연 뒤 단계가 넘어갔으면 409. 맡은 앞 단계의 승인을 두 번 눌러 자기 단계까지 승인되는 일을 막는다.
      const seenStep = req.body?.step;
      if (name !== 'withdraw' && can && seenStep !== undefined && String(seenStep) !== String(doc.current_step)) return conflict();
      if (!can) {
        await record(pool, req, { ...event, result: 'denied' });
        return message(req, res, 403, '할 수 없는 일입니다', spec.forbidden, back);
      }

      // 의견: 반려는 꼭 1~1000자, 승인은 비워도 된다(비우면 NULL), 회수는 받지 않는다.
      const note = spec.note === 'none' ? '' : cleanText(req.body?.note);
      if (len(note) > NOTE_MAX || (spec.note === 'required' && note === '')) {
        const error = spec.note === 'required' ? `반려 의견을 1~${NOTE_MAX}자로 적어 주세요.` : `의견은 ${NOTE_MAX}자까지 적을 수 있습니다.`;
        return res.status(400).send(detailPage(req, doc, { error, note, failed: name, ...await detailExtras(req.user, doc) }));
      }

      // 변경과 ok 기록을 한 트랜잭션에 넣는다. 변경이 되돌려지면 기록도 남지 않는다.
      try {
        await withTransaction(pool, async (client) => {
          const ctx = { docId: doc.id, requesterId: doc.requester_id, values: doc.field_values, actorId: req.user.id, req };
          if (name === 'approve') await runEffect('beforeApprove', client, doc.form_code, ctx);
          if (name === 'withdraw') await withdraw(client, doc);
          else await decideStep(client, req.user, doc, name, note || null);
          // 중간 단계의 승인에는 할 일이 없다. 위의 변경이 성공했으므로 doc 의 단계는 읽을 때 그대로였다.
          const effect = name !== 'approve' ? 'released' : doc.current_step === doc.steps.length ? 'approved' : null;
          if (effect) await runEffect(effect, client, doc.form_code, ctx);
          // 회수는 올린 사람이 한 일이라 알리지 않는다.
          const news = { docId: doc.id, actorId: req.user.id };
          if (name === 'reject') await notifyResult(client, { ...news, kind: 'rejected' });
          else if (effect === 'approved') await notifyResult(client, { ...news, kind: 'approved' });
          else if (name === 'approve') await notifyTurn(client, news);
          const behalf = name === 'withdraw' ? null : actsOnBehalfOf(req.user, doc);
          const detail = behalf === null ? event.detail : { ...event.detail, on_behalf_of: behalf };
          await record(client, req, { ...event, detail, result: 'ok' });
        });
      } catch (e) {
        if (e instanceof Conflict) return conflict();
        if (e instanceof EffectRefused) return message(req, res, 409, '처리할 수 없습니다', e.message, back);
        throw e;
      }
      res.redirect(back);
    });
  }

  // 첨부 붙이기. 순서: 로그인 → 읽을 수 있나(404) → 올린 사람인가(403) → 진행 중인가(409) → 본문 읽기 → CSRF → 파일 확인 → 저장.
  // 진행 중인지까지 본문을 읽기 전에 보므로, 여기서 거부된 파일은 디스크에 닿지도 않는다.
  const attachUrl = (req) => `/approvals/${req.approval.id}`;
  const attachConflict = (req, res) => message(req, res, 409, '첨부할 수 없습니다',
    '진행 중인 문서에만 파일을 붙일 수 있습니다. 붙인 것은 없습니다.', attachUrl(req));
  r.post('/approvals/:id/attachments', requireLogin,
    async (req, res, next) => {
      const doc = await loadDoc(req.params.id);
      if (!doc) return notFound(req, res);
      const denied = () => record(pool, req, { action: 'approval.attachment_create', resourceType: 'approval', resourceId: doc.id, result: 'denied' });
      if (!canReadApproval(req.user, doc)) {
        await denied();
        return notFound(req, res);
      }
      req.approval = doc;
      if (!canAttachToApproval(req.user, doc)) {
        await denied();
        return message(req, res, 403, '할 수 없는 일입니다', '올린 사람만 파일을 붙일 수 있습니다.', attachUrl(req));
      }
      if (doc.status !== 'in_progress') return attachConflict(req, res);
      next();
    },
    receiveFile(filesDir, (req, res, status, text) => message(req, res, status, '첨부할 수 없습니다', text, attachUrl(req))),
    async (req, res) => {
      try {
        await saveUpload(req.file, (f) => withTransaction(pool, async (client) => {
          // 파일을 받는 사이에 끝났을 수 있으므로 문서를 잠그고 다시 본다. 승인·반려·회수는 이 트랜잭션이 끝날 때까지 기다린다.
          mustChange(await client.query(
            `SELECT id FROM approval_docs WHERE id = $1 AND status = 'in_progress' FOR SHARE`, [req.approval.id]));
          // 양식에 등록된 일이 이 파일을 막거나 종류를 정할 수 있다. 막으면 saveUpload 가 디스크의 파일도 지운다.
          const checked = await runEffect('beforeAttach', client, req.approval.form_code, { docId: req.approval.id, head: f.head });
          const { rows } = await client.query(
            `INSERT INTO approval_attachments(doc_id, storage_key, original_name, size_bytes, content_type, uploaded_by)
             VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`, [req.approval.id, f.key, f.name, f.size, checked?.contentType ?? f.type, req.user.id]);
          await record(client, req, {
            action: 'approval.attachment_create', resourceType: 'approval_attachment', resourceId: rows[0].id, result: 'ok',
          });
        }));
      } catch (e) {
        if (e instanceof Conflict) return attachConflict(req, res);
        if (e instanceof EffectRefused) return message(req, res, e.status, '첨부할 수 없습니다', e.message, attachUrl(req));
        throw e;
      }
      res.redirect(attachUrl(req));
    });

  // 첨부 받기. 문서를 읽을 수 없으면 없는 첨부와 같은 404, 읽을 수 있지만 받을 수 없으면 403.
  r.get('/approvals/attachments/:attId/download', requireLogin, async (req, res, next) => {
    const id = parseId(req.params.attId);
    const att = id === null ? undefined : (await pool.query(
      'SELECT id, doc_id, storage_key, original_name, content_type FROM approval_attachments WHERE id = $1', [id])).rows[0];
    if (!att) return notFound(req, res);
    const doc = await loadDoc(att.doc_id);
    const log = (result) => record(pool, req, {
      action: 'approval.attachment_download', resourceType: 'approval_attachment', resourceId: att.id, result,
    });
    if (!canReadApproval(req.user, doc)) {
      await log('denied');
      return notFound(req, res);
    }
    if (!canDoApproval(req.user, doc, 'download')) {
      await log('denied');
      return message(req, res, 403, '받을 수 없습니다', noDownloadText(doc), `/approvals/${doc.id}`);
    }
    if (!await sendStored(res, next, filesDir, att, () => log('ok'))) return notFound(req, res);
  });

  return r;
}

// 문서는 열 수 있지만 첨부를 받을 수 없는 사람에게 하는 안내. 끝난 문서에는 이제 차례가 오지 않는다.
const noDownloadText = (doc) => (doc.status === 'in_progress'
  ? '첨부는 차례가 오면 받을 수 있습니다' : '차례가 오기 전에 문서가 끝나 첨부를 받을 수 없습니다');

// 그 키로 이미 올린 문서와, 이번에 온 내용이 그 문서와 같은지. 비교는 저장된 모양 그대로 DB 가 한다.
// rule 양식의 결재선은 올린 사람이 보낸 내용이 아니므로 보지 않는다 (approverIds 가 null). 문서의 상태도 보지 않는다.
async function findSubmitted(client, { requesterId, submitKey, formId, versionId, title, body, level, values, previousId, approverIds, ccIds }) {
  const { rows } = await client.query(
    `SELECT d.id, (d.form_id = $3 AND d.form_version_id = $4 AND d.title = $5 AND d.body = $6
                   AND d.field_values = $7::jsonb AND d.previous_doc_id IS NOT DISTINCT FROM $8::bigint
                   AND ($9::bigint[] IS NULL
                        OR ARRAY(SELECT s.approver_id FROM approval_steps s WHERE s.doc_id = d.id ORDER BY s.step_no) = $9::bigint[])
                   AND ARRAY(SELECT c.user_id FROM approval_cc c WHERE c.doc_id = d.id ORDER BY c.user_id) = $10::bigint[]
                   AND d.security_level = $11
                  ) AS same_content
       FROM approval_docs d WHERE d.requester_id = $1 AND d.submit_key = $2`,
    [requesterId, submitKey, formId, versionId, title, body, JSON.stringify(values), previousId, approverIds, ccIds, level]);
  return { id: rows[0].id, sameContent: rows[0].same_content };
}

// 사용자 줄을 FOR SHARE 로 잠가, 확인한 뒤 저장 전에 퇴사 처리되거나 부서가 바뀌는 일을 막는다. 잠그는 순서는 번호순으로 맞춘다.
// 재직 중인 사람 수를 돌려준다.
async function lockActiveUsers(client, userIds) {
  const { rowCount } = await client.query(
    `SELECT u.id FROM users u WHERE u.id = ANY($1::bigint[]) AND ${employed('u')} ORDER BY u.id FOR SHARE`, [userIds]);
  return rowCount;
}

// manual: 올린 사람이 고른 결재자를 잠그고 그대로 쓴다.
async function lockChosenLine(client, approverIds) {
  if (await lockActiveUsers(client, approverIds) !== approverIds.length) throw new BadLine(BAD_APPROVER);
  return approverIds;
}

// 참조자를 잠그고, 정해진 결재선과 겹치지 않는지 본다.
async function lockCc(client, ccIds, approverIds) {
  if (await lockActiveUsers(client, ccIds) !== ccIds.length) throw new BadLine(BAD_CC);
  if (ccIds.some((id) => approverIds.includes(id))) throw new BadLine('결재선에 있는 사람은 참조자로 넣을 수 없습니다. 이미 문서를 읽을 수 있습니다.');
}

// rule: 규칙으로 풀어 누구를 잠글지 알아낸 뒤, 올린 사람과 결재자를 잠그고 다시 푼다.
// 잠그기를 기다리는 사이 부서 이동·퇴사·부서장 변경이 끝났을 수 있으므로, 두 번이 다르면 올리지 않는다.
async function lockRuleLine(client, { formId, requesterId, amount }) {
  const resolve = async () => {
    const line = await resolveApprovalLine(client, { formId, requesterId, amount });
    if (!line.ok) throw new BadLine(line.error);
    return line.steps.map((s) => s.approverId);
  };
  const before = await resolve();
  await lockActiveUsers(client, [requesterId, ...before]);
  const after = await resolve();
  if (before.join() !== after.join()) throw new BadLine('올리는 사이에 결재선이 바뀌었습니다. 아래 결재선을 확인하고 다시 올려 주세요.');
  return after;
}

// 지금 단계를 담당이나 맡은 사람이 승인하거나 반려한다. 승인이면 다음 단계로 넘기고(마지막 단계면 번호를 붙여 문서 완료), 반려면 문서를 끝내고 남은 단계를 skipped 로 바꾼다.
async function decideStep(client, user, doc, name, note) {
  const step = doc.current_step;
  const stepStatus = name === 'approve' ? 'approved' : 'rejected';
  const goesOn = name === 'approve' && step < doc.steps.length;
  const number = name === 'approve' && !goesOn ? await numberFor(client, doc) : null;
  mustChange(await client.query(
    `UPDATE approval_docs
        SET status = $3, current_step = $4, closed_at = CASE WHEN $5::boolean THEN NULL ELSE now() END,
            doc_year = $6, doc_seq = $7, doc_no = $8
      WHERE id = $1 AND status = 'in_progress' AND current_step = $2`,
    [doc.id, step, goesOn ? 'in_progress' : stepStatus, goesOn ? step + 1 : null, goesOn,
      number?.year ?? null, number?.seq ?? null, number?.docNo ?? null]));
  // 읽을 때의 담당이 그대로일 때만 바뀐다 (그사이 넘겨졌으면 409).
  const assigneeId = currentStep(doc).assignee_id;
  mustChange(await client.query(
    `UPDATE approval_steps SET status = $4, note = $5, acted_at = now(), acted_by = $6
      WHERE doc_id = $1 AND step_no = $2 AND status = 'waiting' AND assignee_id = $3`,
    [doc.id, step, assigneeId, stepStatus, note, user.id]));
  // 맡은 사람이면 맡기기가 아직 살아 있는지 잠그고 다시 본다. 그사이 거뒀으면 모두 되돌린다.
  if (actsOnBehalfOf(user, doc) !== null && await activeDelegateOf(client, assigneeId, { lock: true }) !== user.id) throw new Conflict();
  if (name === 'reject') await skipRest(client, doc);
}

// 완료될 문서의 번호. 문서 줄을 먼저 잠그고 아직 완료할 수 있는지 본 뒤에 카운터를 올린다 (잠그는 순서는 늘 문서 → 카운터).
// 완료 시각은 트랜잭션의 now() 다. 위의 UPDATE 가 넣는 closed_at 과 같은 값이라 번호의 연도와 어긋나지 않는다.
async function numberFor(client, doc) {
  const locked = await client.query(
    `SELECT now() AS at FROM approval_docs WHERE id = $1 AND status = 'in_progress' AND current_step = $2 FOR UPDATE`,
    [doc.id, doc.current_step]);
  mustChange(locked);
  return assignNumber(client, { formId: doc.form_id, at: locked.rows[0].at });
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

const BOX_TABS = [
  { key: 'todo', label: '결재할 문서', empty: '지금 결재할 문서가 없습니다.' },
  { key: 'line', label: '결재선에 있는 문서', empty: '결재선에 든 문서가 없습니다.' },
  { key: 'mine', label: '내가 올린 문서', empty: '올린 문서가 없습니다.' },
  { key: 'cc', label: '참고할 문서', empty: '참조자로 지정된 문서가 없습니다.' },
];

// 문서함(box)이나 찾은 결과(q)의 목록. 둘 중 하나만 온다.
function listPage(req, { box = null, q = '', docs, counts }) {
  const tab = (t) => `<a class="btn${t.key === box ? '' : ' ghost'}" href="/approvals?box=${t.key}"${t.key === box ? ' aria-current="page"' : ''}>${t.label} <span class="count" data-box="${t.key}">${counts[t.key]}</span></a>`;
  const row = (d) => {
    // 결재할 문서인데 담당이 내가 아니면 맡아서 처리하는 것이다.
    const behalf = box === 'todo' && Number(d.assignee_id) !== Number(req.user.id) ? ` <span class="tag amber">${esc(d.assignee_name)} 대신</span>` : '';
    // 이어서 올린 문서가 있다는 것은 올린 사람에게만 보인다. 다른 사람은 그 문서를 못 읽을 수 있다.
    const again = box === 'mine' && d.continued ? ' <span class="tag gray">다시 올림</span>' : '';
    const turn = d.status === 'in_progress'
      ? `<br><span class="meta">${d.current_step}/${d.steps.length}단계 · ${esc(d.assignee_name)}</span>${leftTag(d.assignee_status)}` : '';
    return `<tr data-doc-id="${d.id}"><td class="doc-no" data-label="문서번호">${esc(d.doc_no ?? '-')}</td><td data-label="양식">${esc(d.form_name)}</td><td data-label="제목"><a href="/approvals/${d.id}">${esc(displayTitle(req.user, d))}</a>${behalf}${again}</td>
<td data-label="올린 사람">${esc(d.requester_name)}${leftTag(d.requester_status)} <span class="meta">(${esc(d.requester_department_name)})</span></td>
<td data-label="상태">${DOC_LABELS[d.status]}${turn}</td><td class="meta" data-label="올린 날">${esc(fmtDate(d.created_at))}</td></tr>`;
  };
  const empty = box === null ? '찾은 문서가 없습니다.' : BOX_TABS.find((t) => t.key === box).empty;
  return layout(req, {
    title: '결재', active: 'approvals',
    body: `<div class="bar"><h1>결재</h1><div class="row"><a class="btn ghost" href="/approvals/delegations">맡기기</a><a class="btn" href="/approvals/new">결재 올리기</a></div></div>
<p class="lead">문서는 올린 사람, 결재선에 있는 사람, 결재를 맡은 사람, 참조자만 볼 수 있습니다.</p>
<form class="row search" method="get" action="/approvals" role="search">
<input type="search" name="q" value="${esc(q)}" maxlength="${SEARCH_MAX}" placeholder="문서번호나 제목" aria-label="문서번호나 제목으로 찾기"><button class="primary">찾기</button>
</form>
<div class="row tabs">${BOX_TABS.map(tab).join('')}</div>
${box === null ? `<p>"${esc(q)}" 로 찾은 문서 ${docs.length}건 <span class="meta">보안 문서는 문서번호로만 찾습니다.</span></p>` : ''}
${docs.length ? `<table class="cards"><thead><tr><th>문서번호</th><th>양식</th><th>제목</th><th>올린 사람</th><th>상태</th><th>올린 날</th></tr></thead><tbody>
${docs.map(row).join('\n')}
</tbody></table>` : `<div class="card"><p class="meta">${empty}</p></div>`}`,
  });
}

// 쓰기 화면의 입력 칸 하나. 브라우저의 검사는 편의일 뿐이고, 서버가 checkValues 로 다시 본다.
// fixed 면 고칠 수 없는 칸이다. 화면에서 고쳐 보내도 서버는 그 값을 읽지 않는다.
function fieldInput(f, raw, fixed) {
  const value = esc(raw.get(f.key) ?? '');
  const attrs = `name="field_${esc(f.key)}"${f.required ? ' required' : ''}${fixed ? ' readonly' : ''}`;
  const label = `${esc(f.label)}${f.required ? '' : ' <small>(선택)</small>'}`;
  if (f.type === 'text' && f.max_length > 200) return `<label>${label} <textarea ${attrs} maxlength="${f.max_length}">${value}</textarea></label>`;
  if (f.type === 'text') return `<label>${label} <input ${attrs} value="${value}" maxlength="${f.max_length}"></label>`;
  if (f.type === 'date') return `<label>${label} <input type="date" ${attrs} value="${value}"></label>`;
  const amount = f.type === 'amount';
  const hint = amount ? '원, 쉼표 없이 숫자만' : '정수, 쉼표 없이 숫자만';
  return `<label>${label} <small>(${hint})</small>
<input ${attrs} value="${value}" inputmode="${amount ? 'numeric' : 'text'}" pattern="\\s*${amount ? '' : '-?'}\\d{1,15}\\s*" title="${hint}"></label>`;
}

// 저장된 입력값을 읽기 좋게. 금액에만 쉼표와 "원"을 붙인다.
function showValue(f, values) {
  if (!Object.hasOwn(values, f.key)) return '<span class="meta">-</span>';
  const v = values[f.key];
  return esc(f.type === 'amount' ? `${v.toLocaleString('ko-KR')}원` : v);
}

// 무엇을 승인하는지 한 줄: 올린 사람 · 양식 · 금액. 금액 칸이 여럿이면 어느 금액인지 칸 이름을 붙인다.
function approvalSummary(doc) {
  const amounts = doc.form_fields.filter((f) => f.type === 'amount' && Object.hasOwn(doc.field_values, f.key));
  const won = (f) => `${amounts.length > 1 ? `${f.label} ` : ''}${doc.field_values[f.key].toLocaleString('ko-KR')}원`;
  return [doc.requester_name, doc.form_name, ...amounts.map(won)].join(' · ');
}

// 쓰는 동안 양식이 바뀌었을 때(409). 무엇이 바뀌었는지와 방금 쓴 내용을 보여 준다. now 는 지금 양식, sent 는 쓰던 버전이다.
function stalePage(req, now, sent, { title, body, level, raw, previous, ccNames, inputs }) {
  const again = `/approvals/new?${new URLSearchParams(previous ? { from: previous.id } : { form: now.id, ...inputs })}`;
  const { added, removed, changed } = diffFields(sent.fields, now.fields);
  const name = (f) => `<b>${esc(f.label)}</b>`;
  const change = ({ before, after }) => (before.label !== after.label
    ? `${name(before)} → ${name(after)}` : `${name(after)} (쓰는 규칙이 바뀜)`);
  const changes = [
    added.length ? `<dt>더해진 칸</dt><dd>${added.map((f) => `${name(f)}${f.required ? ' (필수)' : ''}`).join(', ')}</dd>` : '',
    removed.length ? `<dt>빠진 칸</dt><dd>${removed.map(name).join(', ')}</dd>` : '',
    changed.length ? `<dt>바뀐 칸</dt><dd>${changed.map(change).join(', ')}</dd>` : '',
  ].join('');
  const written = (label, value) => `<dt>${esc(label)}</dt><dd class="post-body">${value === '' ? '<span class="meta">-</span>' : esc(value)}</dd>`;
  return layout(req, {
    title: '양식이 바뀌었습니다', active: 'approvals',
    body: `<h1>쓰는 동안 양식이 바뀌었습니다</h1>
<p class="notice">${esc(now.name)} 양식이 v${sent.version}에서 v${now.version}로 바뀌어 올리지 않았습니다. 저장된 것은 없습니다.</p>
<div class="card"><h2>바뀐 것</h2>
${changes ? `<dl class="fields">${changes}</dl>` : '<p class="meta">더해지거나 빠진 칸은 없습니다. 새 화면에서 다시 올려 주세요.</p>'}</div>
<p><a class="btn" href="${esc(again)}" target="_blank" rel="noopener">새 양식으로 쓰기</a>
<span class="meta">새 창으로 열립니다. 아래 내용을 보면서 옮겨 적으세요.</span></p>
<div class="card"><h2>방금 쓴 내용</h2>
<dl class="fields">${written('등급', SECURITY_LEVELS[level])}${written('제목', title)}${sent.fields.map((f) => written(f.label, raw.get(f.key) ?? '')).join('')}${written('본문', body)}${ccNames.length ? written('참조', ccNames.join(', ')) : ''}</dl></div>`,
  });
}

// 원래 문서가 어떻게 끝났는지: 반려면 누가 어떤 이유로 반려했는지, 회수면 회수했다는 것.
function closedReason(doc) {
  const s = doc.steps.find((p) => p.status === 'rejected');
  if (!s) return '<p>올린 사람이 회수했습니다.</p>';
  const behalf = s.acted_by !== s.assignee_id ? ` (${esc(s.assignee_name)} 대신)` : '';
  return `<p><b>${esc(s.acted_by_name)}</b>${behalf} · ${s.step_no}단계에서 반려 · <span class="meta">${esc(fmtDate(s.acted_at))}</span></p>
<p class="post-body">${esc(s.note)}</p>`;
}

// 상세의 이어진 문서 칸. 읽을 수 없는 이전 문서는 링크와 이유 대신 한 줄만 보여 준다.
function linksCard(user, { previous, next }) {
  const docLink = (d) => `<a href="/approvals/${d.id}">${esc(displayTitle(user, d))}</a> ${DOC_LABELS[d.status]}`;
  const parts = [];
  if (previous?.hidden) parts.push(`<p class="meta">${RESUBMITTABLE[previous.status]} 문서를 고쳐 다시 올린 문서입니다</p>`);
  else if (previous) parts.push(`<h2>이전 문서</h2><p>${docLink(previous)}</p>${closedReason(previous)}`);
  if (next) parts.push(`<h2>다시 올린 문서</h2><p>${docLink(next)}</p>`);
  return parts.length ? `<div class="card">${parts.join('\n')}</div>` : '';
}

// people 은 manual 양식에서 결재자로 고를 수 있는 사람, ccPeople 은 참조자로 고를 수 있는 사람, bands 는 rule 양식에서 금액 구간마다 푼 결재선이다 (금액이 결재선을 바꾸지 않는 양식은 하나).
// previous 는 다시 올리기일 때의 원래 문서, dropped·ccDropped 는 원래 결재자·참조자 중 이제 고를 수 없는 사람이다.
// inputs 는 숨은 칸으로 같이 보낼 값, fixed 는 그것이 정해 고칠 수 없는 칸이다 (approval-effects.js 의 inputKeys, fixedValues).
// submitKey 를 주지 않으면 새로 만든다. 화면 하나가 올리기 한 번이다.
function newPage(req, forms, form, {
  error = '', title = '', body = '', level = 'normal', chosen = [], people = [], bands = null, raw = new Map(),
  previous = null, dropped = [], submitKey = null, cc = [], ccPeople = [], ccDropped = [], pickCc = false,
  inputs = {}, fixed = null, mark = null,
} = {}) {
  const tab = (f) => `<a class="btn${f === form ? '' : ' ghost'}" href="/approvals/new?form=${f.id}">${esc(f.name)}</a>`;
  const option = (a, i) => `<option value="${a.id}"${String(a.id) === chosen[i] ? ' selected' : ''}>${esc(a.display_name)} ${esc(a.title)} (${esc(a.department_name)})</option>`;
  const pick = (_, i) => `<label>${i + 1}단계${i === 0 ? '' : ' <small>(없으면 비워 두세요)</small>'} <select name="approver_ids"${i === 0 ? ' required' : ''}>
<option value="">고르세요</option>
${people.map((a) => option(a, i)).join('\n')}
</select></label>`;
  const manualLine = () => `<p class="meta">1단계부터 차례대로 결재합니다. 같은 사람을 두 번 넣을 수 없습니다.</p>
${dropped.length ? `<p class="notice">원래 결재자 ${dropped.map((n) => `<b>${esc(n)}</b>`).join(', ')}님은 지금 고를 수 없어 뺐습니다. 결재선을 확인해 주세요.</p>` : ''}
${Array.from({ length: STEPS_MAX }, pick).join('\n')}`;
  // 구간이 하나면 단계마다 한 줄, 여럿이면 구간마다 한 줄이다.
  const line = bands?.length === 1 ? bands[0].line : null;
  const won = (n) => `${n.toLocaleString('ko-KR')}원`;
  const range = (b) => [b.from > 0 ? `${won(b.from)} 이상` : '', b.below !== null ? `${won(b.below)} 미만` : ''].filter(Boolean).join(' ');
  const bandRow = (b) => `<tr><td data-label="금액">${range(b)}</td><td data-label="결재자">${b.line.ok
    ? b.line.steps.map((s, i) => `${i + 1}단계 <b>${esc(s.name)}</b> <span class="meta">${esc(s.departmentName)} ${esc(s.title)}</span>`).join('<br>')
    : `<span class="error">${esc(b.line.error)}</span>`}</td></tr>`;
  const bandLine = () => `<p class="meta">양식과 내 부서와 금액에 따라 자동으로 정해지며 고칠 수 없습니다. 올리는 순간의 금액과 기준, 부서장으로 다시 정합니다.</p>
<table class="cards"><thead><tr><th>금액</th><th>결재자</th></tr></thead><tbody>
${bands.map(bandRow).join('\n')}
</tbody></table><br>`;
  const ruleLine = () => (line.ok ? `<p class="meta">양식과 내 부서에 따라 자동으로 정해지며 고칠 수 없습니다. 올리는 순간의 부서장으로 다시 정합니다.</p>
<table class="cards"><thead><tr><th>단계</th><th>결재자</th><th>부서</th><th>직급</th></tr></thead><tbody>
${line.steps.map((s, i) => `<tr><td data-label="단계">${i + 1}</td><td data-label="결재자">${esc(s.name)}</td><td data-label="부서">${esc(s.departmentName)}</td><td data-label="직급">${esc(s.title)}</td></tr>`).join('\n')}
</tbody></table><br>` : `<p class="error">${esc(line.error)}</p>
<p class="meta">결재선이 정해져야 올릴 수 있습니다.</p>`);
  // 결재선이 자동인 양식에서는 단추를 눌러야 참조자 목록을 펼친다. 전 직원 이름이 결재선 미리 보기와 섞여 보이지 않게 한다.
  const ccOption = (p) => `<label class="check"><input type="checkbox" name="cc_ids" value="${p.id}"${cc.includes(String(p.id)) ? ' checked' : ''}>${esc(p.display_name)} ${esc(p.title)} (${esc(p.department_name)})</label>`;
  const ccList = !bands || pickCc || cc.length > 0
    ? `<div class="picks" role="group" aria-labelledby="cc">${ccPeople.map(ccOption).join('\n')}</div>`
    : '<p><button class="btn ghost" name="pick_cc" value="1" formaction="/approvals#cc" formnovalidate>참조자 고르기</button></p>';
  const canSubmit = !bands || bands.some((b) => b.line.ok);
  // 결재선을 풀지 못한 이유는 결재선 자리에 한 번만 보여 준다.
  const topError = error && error !== line?.error ? `<p class="error">${esc(error)}</p>` : '';
  return layout(req, {
    title: `${form.name} ${previous ? '다시 ' : ''}올리기`, active: 'approvals',
    body: `<h1>${esc(form.name)} ${previous ? '고쳐서 다시 ' : ''}올리기</h1>
${previous ? `<div class="card"><h2>${RESUBMITTABLE[previous.status]} 문서</h2>
<p><a href="/approvals/${previous.id}">${esc(displayTitle(req.user, previous))}</a> ${DOC_LABELS[previous.status]}</p>
${closedReason(previous)}
<p class="meta">새 문서로 올라가며 결재는 1단계부터 다시 합니다. 원래 문서는 그대로 남습니다. 첨부는 옮기지 않으므로 올린 뒤 새로 붙여 주세요.</p></div>` : `<div class="row tabs">${forms.map(tab).join('')}</div>`}
<p class="meta">올린 뒤에는 등급·제목·입력한 칸·본문·결재선·참조자를 고칠 수 없습니다. 고치려면 회수한 뒤 고쳐서 다시 올립니다.</p>
${[fixed?.notice, ...effectWriteNotices(form.code)].filter(Boolean).map((n) => `<p class="notice">${esc(n)}</p>`).join('\n')}
${markLine(mark)}
<form class="card" method="post" action="/approvals">
${csrfField(req)}
<input type="hidden" name="form_id" value="${form.id}">
<input type="hidden" name="form_version_id" value="${form.version_id}">
<input type="hidden" name="submit_key" value="${esc(submitKey ?? crypto.randomUUID())}" autocomplete="off">
${previous ? `<input type="hidden" name="previous_doc_id" value="${previous.id}">` : ''}
${Object.entries(inputs).map(([key, value]) => `<input type="hidden" name="${esc(key)}" value="${esc(value)}">`).join('\n')}
${topError}
<fieldset class="level"><legend>등급</legend>
${Object.entries(SECURITY_LEVELS).map(([key, label]) => `<label class="check"><input type="radio" name="security_level" value="${key}"${key === level ? ' checked' : ''} required>${label}</label>`).join('\n')}
<p class="notice when-confidential">참조자를 넣을 수 없고, 목록에 제목이 나오지 않습니다.${previous?.cc.length ? ' 원래 문서의 참조자는 골라져 있어도 넣지 않습니다.' : ''}</p></fieldset>
<label>제목 <input name="title" value="${esc(title)}" maxlength="${TITLE_MAX}" required autofocus></label>
${form.fields.map((f) => fieldInput(f, raw, Object.hasOwn(fixed?.values ?? {}, f.key))).join('\n')}
<label>본문 <textarea name="body" maxlength="${BODY_MAX}" required>${esc(body)}</textarea></label>
<h2>결재선</h2>
${!bands ? manualLine() : line ? ruleLine() : bandLine()}
<h2 id="cc">참조 <small>(선택)</small></h2>
<p class="meta">참조자는 올린 순간부터 문서를 읽기만 합니다. ${CC_MAX}명까지 고를 수 있고, 결재선에 있는 사람은 넣을 수 없습니다. 보안 문서에는 넣을 수 없습니다.</p>
${ccDropped.length ? `<p class="notice">원래 참조자 ${ccDropped.map((n) => `<b>${esc(n)}</b>`).join(', ')}님은 퇴사했거나 결재선에 있어 뺐습니다.</p>` : ''}
${ccList}
<div class="row">${canSubmit ? '<button class="primary">올리기</button>' : ''}<a class="btn ghost" href="${previous ? `/approvals/${previous.id}` : '/approvals?box=mine'}">취소</a></div>
</form>`,
  });
}

// 양식에 등록된 일이 보이는 표시 하나 (approval-effects.js 의 writeMark, decideMark)
const markLine = (mark) => (mark ? `<p class="notice" data-${mark.name}="${esc(mark.value)}">${esc(mark.text)}</p>` : '');

// 상세의 첨부 칸. files 가 null 이면 받을 수 없는 사람이고, 개수만 보인다. closed 는 양식에 등록된 일이 첨부를 더 받지 않는 이유다.
function attachmentsCard(req, doc, { count, files }, closed = '') {
  const mayAttach = doc.status === 'in_progress' && canAttachToApproval(req.user, doc);
  const canAttach = mayAttach && !closed;
  if (count === 0 && !canAttach) return '';
  const row = (f) => `<tr><td data-label="이름">${esc(f.original_name)}</td><td class="meta" data-label="크기">${esc(fmtSize(f.size_bytes))}</td><td class="meta" data-label="붙인 시각">${esc(fmtDate(f.created_at))}</td>
<td data-label="내려받기"><a href="/approvals/attachments/${f.id}/download">내려받기</a></td></tr>`;
  let list = '<p class="meta">첨부가 없습니다.</p>';
  if (files === null) list = `<p>첨부 ${count}개</p><p class="notice">${noDownloadText(doc)}</p>`;
  else if (count > 0) {
    list = `<table class="cards"><thead><tr><th>이름</th><th>크기</th><th>붙인 시각</th><th>내려받기</th></tr></thead><tbody>
${files.map(row).join('\n')}
</tbody></table>`;
  }
  return `<div class="card"><h2>첨부</h2>
${list}
${canAttach ? `<form method="post" action="/approvals/${doc.id}/attachments" enctype="multipart/form-data">
${csrfField(req)}
<label>파일 올리기 <input type="file" name="file" required></label>
<p class="hint">한 번에 파일 하나, ${FILE_MAX_BYTES / 1024 / 1024}MB 까지 올릴 수 있습니다. 붙인 뒤에는 지울 수 없습니다.</p>
<div class="row"><button class="primary">올리기</button></div>
</form>` : mayAttach ? `<p class="hint">${esc(closed)}</p>` : ''}</div>`;
}

// 양식에 등록된 일이 상세에 덧붙이는 칸 (approval-effects.js 의 detail)
function effectCard(effect) {
  if (!effect) return '';
  return `<div class="card"><h2>${esc(effect.title)}</h2>
${[effect.notice, ...(effect.notices ?? [])].filter(Boolean).map((n) => `<p class="notice">${esc(n)}</p>`).join('\n')}
<dl class="fields">${effect.rows.map(([label, value]) => `<dt>${esc(label)}</dt><dd>${esc(value)}</dd>`).join('')}</dl></div>`;
}

function detailPage(req, doc, { error = '', note = '', failed = '', links, attachments, effect, decideMark, nextTodo }) {
  const now = currentStep(doc);
  const url = `/approvals/${doc.id}`;
  const dash = '<span class="meta">-</span>';
  // 문서를 읽을 수는 있지만 값은 볼 수 없는 칸 (참조자에게 매입 단가)
  const hiddenKeys = canSeeDocCost(req.user, doc) ? [] : effectCostKeys(doc.form_code);
  // 넘긴 단계의 직급은 받은 사람의 지금 직급이다 (당시 직급은 원래 결재자의 것만 남긴다).
  const moved = (s) => s.assignee_id !== s.approver_id;
  // 맡은 사람이 있어도 처리할 수 없으면(자기가 올린 문서) 안내하지 않는다.
  const standIn = canDecideStep({ id: doc.current_delegate_id }, doc) ? ` (대신 결재할 수 있는 사람: ${esc(doc.current_delegate_name)})` : '';
  const turn = now ? `<p class="notice">지금 차례: <b>${esc(now.assignee_name)} ${esc(moved(now) ? now.assignee_title : now.approver_title)}</b>${leftTag(now.assignee_user_status)} (${now.step_no}/${doc.steps.length}단계)${standIn}</p>` : '';
  const docNo = doc.doc_no ? `<p>문서번호 <b class="doc-no">${esc(doc.doc_no)}</b></p>`
    : doc.status === 'in_progress' ? '<p class="meta">완료되면 번호가 붙습니다</p>' : '';
  const behalf = actsOnBehalfOf(req.user, doc) !== null;
  const people = (s) => {
    const from = moved(s) ? `${esc(s.approver_name)} → ` : '';
    const by = s.acted_by !== null && s.acted_by !== s.assignee_id ? `<br><span class="meta">대신: ${esc(s.acted_by_name)}</span>` : '';
    return `${from}${esc(s.assignee_name)}${leftTag(s.assignee_user_status)}${by}`;
  };
  const stepRow = (s) => `<tr${s === now ? ' class="now" aria-current="step"' : ''}><td data-label="단계">${s.step_no}</td><td data-label="결재자">${people(s)}</td>
<td data-label="부서·직급">${esc(s.approver_department_name)} ${esc(s.approver_title)}</td><td data-label="상태">${s === now ? '<span class="tag amber">지금 차례</span>' : STEP_LABELS[s.status]}</td>
<td class="meta" data-label="처리 시각">${s.acted_at ? esc(fmtDate(s.acted_at)) : dash}</td><td class="post-body" data-label="의견">${s.note ? esc(s.note) : dash}</td></tr>`;
  // 승인과 반려는 폼이 따로다. 반려는 펼쳐야 이유 칸과 단추가 나온다. 거절된 폼에만 이유(error)와 적은 글을 되돌려 준다.
  const canDecide = canDecideStep(req.user, doc);
  const problem = (name) => (error && failed === name ? `<p class="error">${esc(error)}</p>` : '');
  const written = (name) => (failed === name ? esc(note) : '');
  const hidden = canDecide ? `${csrfField(req)}<input type="hidden" name="step" value="${now.step_no}">` : '';
  const decideForm = canDecide ? `<section id="decide">
${markLine(decideMark)}
<form class="card" method="post" action="${url}/approve">
<h2>${behalf ? '대신 결재' : '내 결재'}</h2>
${behalf ? `<p class="notice">${esc(now.assignee_name)}님의 결재를 맡아 대신 처리합니다. 처리한 사람으로 내 이름이 남습니다.</p>` : ''}
${hidden}
${problem('approve')}
<label>의견 <small>(선택)</small> <textarea name="note" maxlength="${NOTE_MAX}">${written('approve')}</textarea></label>
<p class="what">${esc(approvalSummary(doc))} 승인</p>
<button class="primary">승인</button>
</form>
<details class="card reject"${failed === 'reject' ? ' open' : ''}><summary>반려하기</summary>
<form method="post" action="${url}/reject">
${hidden}
${problem('reject')}
<label>반려 이유 <small>(꼭 적어 주세요)</small> <textarea name="note" maxlength="${NOTE_MAX}" required>${written('reject')}</textarea></label>
<button class="danger">반려</button>
</form></details>
</section>` : '';
  const withdrawForm = doc.status === 'in_progress' && canWithdrawApproval(req.user, doc) ? `<form class="card" method="post" action="${url}/withdraw">
${csrfField(req)}
<p class="meta">진행 중인 문서는 회수할 수 있습니다. 내용이나 결재선을 고치려면 회수한 뒤 고쳐서 다시 올립니다.</p>
<div class="row"><button class="danger">회수</button></div>
</form>` : '';
  // 참조자가 지금 차례를 맡았거나 넘겨받았으면 처리할 수 있으므로 이 안내를 하지 않는다.
  const readOnly = isCcOf(req.user, doc) && !canDecideStep(req.user, doc) ? '<p class="notice">참조자는 읽기만 할 수 있습니다</p>' : '';
  const canResubmit = Object.hasOwn(RESUBMITTABLE, doc.status) && doc.next_doc_id === null && canResubmitApproval(req.user, doc);
  const resubmit = canResubmit ? `<a class="btn" href="/approvals/new?from=${doc.id}">고쳐서 다시 올리기</a>` : '';
  return layout(req, {
    // 창 제목은 탭과 방문 기록에 남으므로 목록의 제목과 같게 가린다.
    title: displayTitle(req.user, doc), active: 'approvals',
    body: `<p class="meta"><a href="/approvals">결재</a></p>
<div class="bar"><h1>${esc(doc.title)}</h1><div class="row">${LEVEL_TAGS[doc.security_level]}${DOC_LABELS[doc.status]}</div></div>
${docNo}
${nextTodo ? `<p class="ok">내가 처리한 문서입니다. <a class="btn" href="/approvals/${nextTodo.id}">다음 결재할 문서</a></p>` : ''}
<div class="card"><dl>
<dt>올린 사람</dt><dd>${esc(doc.requester_name)} ${esc(doc.requester_title)}${leftTag(doc.requester_status)} · <span class="tag">${esc(doc.requester_department_name)}</span></dd>
<dt>양식</dt><dd>${esc(doc.form_name)} <span class="tag gray">v${doc.form_version}</span></dd>
<dt>올린 시각</dt><dd>${esc(fmtDate(doc.created_at))}</dd>
<dt>끝난 시각</dt><dd>${doc.closed_at ? esc(fmtDate(doc.closed_at)) : dash}</dd>
</dl></div>
${turn}
${canDecide && error ? `<p class="error">처리하지 않았습니다. ${esc(error)}</p>` : ''}
${canDecide ? '<p><a class="btn ghost" href="#decide">결재하러 내려가기</a></p>' : ''}
${doc.form_fields.length ? `<div class="card"><dl class="fields">
${doc.form_fields.map((f) => `<dt>${esc(f.label)}</dt><dd class="post-body">${hiddenKeys.includes(f.key) ? '<span class="meta">볼 권한이 없습니다</span>' : showValue(f, doc.field_values)}</dd>`).join('\n')}
</dl></div>` : ''}
${effectCard(effect)}
<div class="card post-body">${esc(doc.body)}</div>
<h2>결재선</h2>
<table class="cards"><thead><tr><th>단계</th><th>결재자</th><th>부서·직급</th><th>상태</th><th>처리 시각</th><th>의견</th></tr></thead><tbody>
${doc.steps.map(stepRow).join('\n')}
</tbody></table>
${attachmentsCard(req, doc, attachments, effect?.attachClosed)}
${doc.cc.length ? `<div class="card"><h2>참조</h2>
<ul>${doc.cc.map((c) => `<li>${esc(c.name)}${leftTag(c.status)} <span class="meta">${esc(c.department_name)} ${esc(c.title)}</span></li>`).join('')}</ul></div>` : ''}
${linksCard(req.user, links)}
${readOnly}
${decideForm}
${withdrawForm}
<div class="row">${resubmit}<a class="btn ghost" href="/approvals">목록으로</a></div>`,
  });
}
