// 양식 관리: 양식 목록, 버전 목록, 칸 하나 더하기, JSON 으로 새 버전 만들기.
// 모든 경로가 서버에서 canManageForms() 를 거친다. 아니면 없는 주소와 같은 404 로 답한다.
// 여기서 주는 것은 양식의 칸 정의뿐이다. 결재 문서는 여전히 canReadApproval 이 정한다.
// 칸 정의의 규칙과 저장, ok 기록은 approval-form.js 가 맡는다. 양식 관리자가 아닌 사람의 시도는 여기서 denied 로 남긴다.
import express from 'express';
import { requireLogin } from '../auth.js';
import { canManageForms } from '../policy.js';
import { loadForms, createVersion, FormError, FIELD_TYPES, LABEL_MAX, KEY_PATTERN } from '../approval-form.js';
import { record } from '../audit.js';
import { layout, esc, fmtDate, csrfField, notFound } from '../views.js';

const CHANGE_PATH = /^\/(\d{1,15})\/(versions|fields)\/?$/i;   // 변경을 하는 주소 (/forms 뒤쪽)

const parseId = (v) => (/^\d{1,15}$/.test(String(v)) ? Number(v) : null);
const str = (v) => (typeof v === 'string' ? v.trim() : '');

// 사람이 고치기 쉬운 순서로 적은 JSON (jsonb 는 항목 순서를 지키지 않는다)
const toJson = (fields) => JSON.stringify(
  fields.map(({ key, label, type, required, max_length }) => ({ key, label, type, required, max_length })), null, 2);

export function formRoutes(pool) {
  const r = express.Router();

  r.use('/forms', requireLogin, async (req, res, next) => {
    if (canManageForms(req.user)) return next();
    const m = req.method === 'POST' ? req.path.match(CHANGE_PATH) : null;
    if (m) {
      const { rows } = await pool.query('SELECT id FROM approval_forms WHERE id = $1', [Number(m[1])]);
      if (rows[0]) {
        await record(pool, req, { action: 'form.version_create', resourceType: 'approval_form', resourceId: rows[0].id, result: 'denied' });
      }
    }
    notFound(req, res);
  });

  async function findForm(rawId) {
    const id = parseId(rawId);
    return (await loadForms(pool)).find((f) => Number(f.id) === id) || null;
  }

  // field 는 "칸 하나 더하기" 에, json 은 JSON 칸에 되돌려 줄 값이다.
  async function formPage(req, form, { error = '', field = {}, json = null } = {}) {
    const { rows: versions } = await pool.query(
      `SELECT v.version, v.fields, v.created_at, u.display_name
         FROM approval_form_versions v LEFT JOIN users u ON u.id = v.created_by
        WHERE v.form_id = $1 ORDER BY v.version DESC`, [form.id]);
    const fieldRow = (f) => `<tr><td>${esc(f.label)}</td><td>${esc(f.key)}</td>
<td>${esc(FIELD_TYPES[f.type])}${f.type === 'text' ? ` <span class="meta">${esc(f.max_length)}자까지</span>` : ''}</td><td>${f.required ? '필수' : '선택'}</td></tr>`;
    const versionRow = (v) => `<tr><td>v${v.version}${v.version === form.version ? ' <span class="tag">지금</span>' : ''}</td>
<td>${v.fields.length ? v.fields.map((f) => esc(f.label)).join(', ') : '<span class="meta">칸 없음</span>'}</td>
<td>${v.display_name === null ? '<span class="meta">-</span>' : esc(v.display_name)}</td><td class="meta">${esc(fmtDate(v.created_at))}</td></tr>`;
    return layout(req, {
      title: `${form.name} · 양식 관리`, active: 'forms',
      body: `<p class="meta"><a href="/forms">양식 관리</a></p>
<div class="bar"><h1>${esc(form.name)}</h1><span class="tag">v${form.version}</span></div>
<p class="lead">고치면 새 버전이 더해집니다. 이미 올라간 문서는 올린 때의 버전 그대로 남습니다.</p>
${error ? `<p class="error">${esc(error)}</p>` : ''}
<h2>지금 버전의 칸</h2>
${form.fields.length ? `<table><thead><tr><th>칸 이름</th><th>영문 이름</th><th>종류</th><th>필수</th></tr></thead><tbody>
${form.fields.map(fieldRow).join('\n')}
</tbody></table>` : '<div class="card"><p class="meta">칸이 없습니다. 제목과 본문만 씁니다.</p></div>'}
<form class="card" method="post" action="/forms/${form.id}/fields">
${csrfField(req)}
<h2>칸 하나 더하기</h2>
<p class="meta">지금 버전의 맨 뒤에 더해 새 버전을 만듭니다. 글 칸은 200자까지 쓸 수 있습니다.</p>
<label>칸 이름 <input name="label" value="${esc(str(field.label))}" maxlength="${LABEL_MAX}" required></label>
<label>영문 이름 <small>(영문 소문자로 시작, 소문자·숫자·밑줄만 30자까지. 예: handover)</small>
<input name="key" value="${esc(str(field.key))}" maxlength="30" pattern="${KEY_PATTERN}" autocapitalize="none" required></label>
<label>종류 <select name="type" required>
${Object.entries(FIELD_TYPES).map(([k, v]) => `<option value="${k}"${k === field.type ? ' selected' : ''}>${esc(v)}</option>`).join('\n')}
</select></label>
<label class="check"><input type="checkbox" name="required" value="1"${field.required === '1' ? ' checked' : ''}> 꼭 써야 하는 칸</label>
<button class="primary">더하기</button>
</form>
<details class="card"${json === null ? '' : ' open'}><summary>JSON 으로 고치기 (칸을 빼거나 순서를 바꿀 때)</summary>
<form method="post" action="/forms/${form.id}/versions">
${csrfField(req)}
<label>칸 정의 <textarea name="fields" class="code" spellcheck="false" required>${esc(json ?? toJson(form.fields))}</textarea></label>
<button class="primary">새 버전 만들기</button>
</form></details>
<h2>버전</h2>
<table><thead><tr><th>버전</th><th>칸</th><th>만든 사람</th><th>만든 때</th></tr></thead><tbody>
${versions.map(versionRow).join('\n')}
</tbody></table>`,
    });
  }

  r.get('/forms', async (req, res) => {
    const forms = await loadForms(pool);
    res.send(layout(req, {
      title: '양식 관리', active: 'forms',
      body: `<h1>양식 관리</h1>
<p class="lead">결재 양식의 입력 칸을 관리합니다. 이 화면을 쓸 수 있다고 결재 문서가 보이지는 않습니다.</p>
<table><thead><tr><th>이름</th><th>코드</th><th>지금 버전</th></tr></thead><tbody>
${forms.map((f) => `<tr><td><a href="/forms/${f.id}">${esc(f.name)}</a></td><td>${esc(f.code)}</td><td>v${f.version}</td></tr>`).join('\n')}
</tbody></table>`,
    }));
  });

  r.get('/forms/:id', async (req, res) => {
    const form = await findForm(req.params.id);
    if (!form) return notFound(req, res);
    res.send(await formPage(req, form));
  });

  // 새 버전을 만들고 양식 화면으로. 정의가 규칙에 맞지 않으면 400 으로 입력한 것을 되돌려 준다.
  async function change(req, res, build, input) {
    const formId = parseId(req.params.id);
    if (formId === null) return notFound(req, res);
    try {
      await createVersion(pool, { formId, build, req });
    } catch (e) {
      if (!(e instanceof FormError)) throw e;
      const form = e.status === 400 ? await findForm(formId) : null;
      if (!form) return notFound(req, res);
      return res.status(400).send(await formPage(req, form, { error: e.message, ...input }));
    }
    res.redirect(`/forms/${formId}`);
  }

  // 체크하지 않은 체크 상자는 오지 않는다. 1 이 아닌 값은 그대로 넘겨 칸 정의의 규칙에 걸리게 한다.
  const checkbox = (v) => {
    if (v === undefined) return false;
    return v === '1' ? true : v;
  };

  r.post('/forms/:id/fields', async (req, res) => {
    const { label, key, type, required } = req.body ?? {};
    const field = { label, key: str(key), type, required: checkbox(required) };
    await change(req, res, (fields) => [...fields, field], { field: { label, key, type, required } });
  });

  r.post('/forms/:id/versions', async (req, res) => {
    const json = typeof req.body?.fields === 'string' ? req.body.fields : '';
    await change(req, res, () => {
      try {
        return JSON.parse(json);
      } catch {
        throw new FormError(400, '칸 정의를 JSON 으로 읽을 수 없습니다. 쉼표와 따옴표를 확인해 주세요.');
      }
    }, { json });
  });

  return r;
}
