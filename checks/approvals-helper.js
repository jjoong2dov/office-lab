// 시즌 2(결재) 확인 공통. 9편 준비 때 checks/ 에 같이 넣는다 (이름이 *.test.js 가 아니라 따로 돌지 않는다).
// 앞 편의 확인이 뒤 편에서도 그대로 돌게, 쓰기 화면의 숨은 칸(type="hidden")은 모두 읽어서 그대로 보낸다
// (10편의 form_id, 11편의 form_version_id, 12편의 submit_key 처럼 뒤 편에서 늘어나는 칸).

// 가상 계정·부서·양식의 번호. 양식 표는 10편부터 있다.
export async function ids(lab) {
  const one = async (sql, p) => {
    const r = (await lab.sql(sql, p))[0];
    return r ? Number(r.id) : undefined;
  };
  const out = {};
  for (const u of ['kim', 'lee', 'park', 'jung', 'choi', 'han', 'seo', 'yoon', 'moon']) {
    out[u] = await one('SELECT id FROM users WHERE username = $1', [u]);
  }
  out.sales = await one('SELECT id FROM departments WHERE name = $1', ['영업팀']);
  out.dev = await one('SELECT id FROM departments WHERE name = $1', ['개발팀']);
  out.ops = await one('SELECT id FROM departments WHERE name = $1', ['경영지원팀']);
  out.form = {};
  const has = await lab.sql(`SELECT to_regclass('public.approval_forms') IS NOT NULL AS ok`);
  if (has[0].ok) for (const f of await lab.sql('SELECT id, code FROM approval_forms')) out.form[f.code] = Number(f.id);
  return out;
}

const decode = (s) => s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

// <main> 안의 숨은 칸을 { name: value } 로. _csrf 는 클라이언트가 따로 넣는다.
export function hiddenFields(html) {
  const part = html.includes('<main>') ? html.split('<main>')[1] : html;
  const out = {};
  for (const m of part.matchAll(/<input\b[^>]*>/gi)) {
    const attrs = {};
    for (const a of m[0].matchAll(/([\w-]+)\s*=\s*"([^"]*)"/g)) attrs[a[1].toLowerCase()] = a[2];
    if ((attrs.type || '').toLowerCase() !== 'hidden' || !attrs.name || attrs.name === '_csrf') continue;
    out[attrs.name] = decode(attrs.value ?? '');
  }
  return out;
}

// 쓰기 화면을 연다. formId 가 없으면 9편의 /approvals/new (10편부터는 결재선을 직접 고르는 일반 결재 양식).
export async function openForm(who, formId) {
  const page = await who.get(formId ? `/approvals/new?form=${formId}` : '/approvals/new');
  return { page, hidden: hiddenFields(page.text) };
}
// 이미 연 쓰기 화면의 숨은 칸으로 올린다 (같은 화면에서 두 번 누르는 경우). extra 의 값이 숨은 칸보다 앞선다.
export function submitWith(who, hidden, formId, { title = '결재 확인용 문서', body = '확인용 본문입니다', ...extra } = {}) {
  const fields = { ...hidden, title, body, ...extra };
  if (formId) fields.form_id = String(formId);
  return who.post('/approvals', fields);
}
// 쓰기 화면을 열고 바로 올린다.
export async function submitDoc(who, formId, fields = {}) {
  const { hidden } = await openForm(who, formId);
  return submitWith(who, hidden, formId, fields);
}
// 결재자 username 목록 → approver_ids 값 ("3,7,8")
export const line = (id, ...names) => names.map((n) => id[n]).join(',');

export const docId = (location) => Number(String(location).split('/').pop());
export const main = (text) => (text.includes('<main>') ? text.split('<main>')[1] : text);
export const strip = (t) => t.replace(/name="_csrf" value="[^"]*"/g, '');

// 상세를 한 번 열어 CSRF 토큰을 받은 뒤 처리한다.
export async function act(who, path, action, fields = {}) {
  await who.get(path);
  return who.post(`${path}/${action}`, fields);
}

export async function doc(lab, id) {
  return (await lab.sql('SELECT * FROM approval_docs WHERE id = $1', [id]))[0];
}
export async function steps(lab, id) {
  return lab.sql(
    `SELECT step_no, approver_id::int AS approver_id, approver_department_name, approver_title, status, note, acted_at
       FROM approval_steps WHERE doc_id = $1 ORDER BY step_no`, [id]);
}
export async function countDocs(lab) {
  return Number((await lab.sql('SELECT count(*) AS n FROM approval_docs'))[0].n);
}
// 문서함 목록의 줄(data-doc-id)과 탭 건수(<span class="count" data-box="...">n</span>)
export const rows = (html) => [...html.matchAll(/<tr\b[^>]*data-doc-id="(\d+)"/g)].map((m) => Number(m[1]));
export const counts = (html) => {
  const out = {};
  for (const m of html.matchAll(/<span\b([^>]*)>\s*(\d+)\s*<\/span>/g)) {
    const b = m[1].match(/data-box="(\w+)"/);
    if (b && /class="[^"]*\bcount\b/.test(m[1])) out[b[1]] = Number(m[2]);
  }
  return out;
};
