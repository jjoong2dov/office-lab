// 결재 양식의 칸 정의와 입력값의 규칙은 이 파일에만 둔다. 쓰기·저장·상세·양식 관리·가상 데이터가 같은 함수를 쓴다.
// 버전은 더하기만 한다. 지금 버전은 번호가 가장 큰 버전이다.
import { withTransaction } from './db.js';
import { record } from './audit.js';

export const FIELD_TYPES = { text: '글', number: '정수', date: '날짜', amount: '금액(원)' };
export const FIELDS_MAX = 20;
export const LABEL_MAX = 50;
export const KEY_PATTERN = '[a-z][a-z0-9_]{0,29}';
const KEY_RE = new RegExp(`^${KEY_PATTERN}$`);
const TEXT_MAX = 2000;
const TEXT_DEFAULT = 200;
const ATTRS = ['key', 'label', 'type', 'required', 'max_length'];
const PREFIX = 'field_';   // 쓰기 화면의 칸 이름은 field_<key>

const len = (s) => [...s].length;   // 글자 수는 DB 의 char_length 와 같게 센다
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const bad = (error) => ({ ok: false, error });

// 칸 정의를 확인하고 저장할 모양으로 다듬는다. { ok: true, fields } 또는 { ok: false, error }.
// text 의 max_length 가 없으면 200 을 적어 넣는다 (나중에 기본값이 바뀌어도 옛 버전의 뜻이 바뀌지 않게).
export function checkFields(input) {
  if (!Array.isArray(input)) return bad('칸 정의는 JSON 배열이어야 합니다.');
  if (input.length > FIELDS_MAX) return bad(`칸은 ${FIELDS_MAX}개까지 둘 수 있습니다.`);
  const seen = new Set();
  const fields = [];
  for (const [i, f] of input.entries()) {
    const at = `${i + 1}번째 칸`;
    if (!isObject(f)) return bad(`${at}: { } 모양이어야 합니다.`);
    // 오타(예: max_lenght)가 소리 없이 버려지지 않게 모르는 항목은 거부한다.
    const extra = Object.keys(f).find((k) => !ATTRS.includes(k));
    if (extra !== undefined) return bad(`${at}: 쓸 수 없는 항목이 있습니다 (${extra}).`);
    if (typeof f.key !== 'string' || !KEY_RE.test(f.key)) {
      return bad(`${at}: 영문 이름(key)은 영문 소문자로 시작하고 소문자·숫자·밑줄만 써서 30자까지 적어 주세요.`);
    }
    if (seen.has(f.key)) return bad(`${at}: 영문 이름 ${f.key} 이(가) 겹칩니다.`);
    seen.add(f.key);
    const label = typeof f.label === 'string' ? f.label.trim() : '';
    if (len(label) < 1 || len(label) > LABEL_MAX || /\p{Cc}/u.test(label) || !label.isWellFormed()) {
      return bad(`${at}: 칸 이름(label)은 1~${LABEL_MAX}자로 적어 주세요.`);
    }
    if (typeof f.type !== 'string' || !Object.hasOwn(FIELD_TYPES, f.type)) {
      return bad(`${at}: 종류(type)는 ${Object.keys(FIELD_TYPES).join(', ')} 중 하나여야 합니다.`);
    }
    if (typeof f.required !== 'boolean') return bad(`${at}: 필수 여부(required)는 true 나 false 여야 합니다.`);
    const field = { key: f.key, label, type: f.type, required: f.required };
    if (f.type === 'text') {
      const max = f.max_length === undefined ? TEXT_DEFAULT : f.max_length;
      if (!Number.isInteger(max) || max < 1 || max > TEXT_MAX) return bad(`${at}: 최대 글자 수(max_length)는 1~${TEXT_MAX} 이어야 합니다.`);
      field.max_length = max;
    } else if (f.max_length !== undefined) {
      return bad(`${at}: 최대 글자 수(max_length)는 text 칸에만 적을 수 있습니다.`);
    }
    fields.push(field);
  }
  return { ok: true, fields };
}

function isRealDate(v) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || v.startsWith('0000')) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;   // 2026-02-30 은 3월로 넘어가 달라진다
}

// 요청에서 field_<key> 만 모은다: Map(key → 보낸 값). 화면에 되돌려 줄 때도 쓴다.
export function rawValues(body) {
  return new Map(Object.entries(body ?? {}).filter(([k]) => k.startsWith(PREFIX)).map(([k, v]) => [k.slice(PREFIX.length), v]));
}

// 입력값을 그 버전의 정의로 확인한다. { ok: true, values } 또는 { ok: false, error }. values 에는 입력한 칸만 들어간다.
export function checkValues(fields, raw) {
  const known = new Set(fields.map((f) => f.key));
  for (const key of raw.keys()) if (!known.has(key)) return bad('이 양식에 없는 칸이 들어 있습니다. 쓰기 화면을 새로 열어 주세요.');
  const values = {};
  for (const f of fields) {
    const given = raw.get(f.key) ?? '';
    if (typeof given !== 'string') return bad(`${f.label}: 값을 하나만 보내 주세요.`);
    const v = given.replace(/\r\n/g, '\n').trim();
    if (v === '') {
      if (f.required) return bad(`${f.label}: 꼭 써야 하는 칸입니다.`);
      continue;
    }
    if (f.type === 'text') {
      if (len(v) > f.max_length) return bad(`${f.label}: ${f.max_length}자까지 적을 수 있습니다.`);
      if (v.includes('\0')) return bad(`${f.label}: 저장할 수 없는 글자가 들어 있습니다.`);
      values[f.key] = v;
    } else if (f.type === 'date') {
      if (!isRealDate(v)) return bad(`${f.label}: 실제로 있는 날짜를 2026-01-31 모양으로 적어 주세요.`);
      values[f.key] = v;
    } else {
      if (!(f.type === 'amount' ? /^\d{1,15}$/ : /^-?\d{1,15}$/).test(v)) {
        return bad(`${f.label}: ${f.type === 'amount' ? '0 이상의 정수를' : '정수를'} 쉼표 없이 숫자로만, 15자리까지 적어 주세요.`);
      }
      values[f.key] = Number(v);
    }
  }
  return { ok: true, values };
}

// 두 버전의 차이. 같은 칸인지는 영문 이름(key)으로 본다.
export function diffFields(before, after) {
  const old = new Map(before.map((f) => [f.key, f]));
  const now = new Set(after.map((f) => f.key));
  return {
    added: after.filter((f) => !old.has(f.key)),
    removed: before.filter((f) => !now.has(f.key)),
    changed: after.filter((f) => old.has(f.key) && ATTRS.some((a) => f[a] !== old.get(f.key)[a]))
      .map((f) => ({ before: old.get(f.key), after: f })),
  };
}

// 모든 양식과 그 지금 버전.
export async function loadForms(db) {
  return (await db.query(
    `SELECT f.id, f.code, f.name, f.line_mode, v.id AS version_id, v.version, v.fields
       FROM approval_forms f
       JOIN LATERAL (SELECT id, version, fields FROM approval_form_versions
                      WHERE form_id = f.id ORDER BY version DESC LIMIT 1) v ON true
      ORDER BY f.id`)).rows;
}

// 문서를 저장하는 트랜잭션에서 부른다. 양식 줄을 잠가, 확인한 뒤 저장이 끝날 때까지 새 버전이 생기지 않게 한다.
// 잠그기를 기다린 뒤의 값을 보려고 번호는 따로 읽는다.
export async function lockCurrentVersionId(client, formId) {
  await client.query('SELECT id FROM approval_forms WHERE id = $1 FOR SHARE', [formId]);
  const { rows } = await client.query(
    'SELECT id FROM approval_form_versions WHERE form_id = $1 ORDER BY version DESC LIMIT 1', [formId]);
  return rows[0]?.id ?? null;
}

// 새 버전을 만들 수 없다. status 는 응답 코드(404, 400), message 는 화면에 보여 줄 이유다.
export class FormError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

// 새 버전을 더한다. build(지금 버전의 칸) 이 새 버전의 칸 정의를 돌려준다.
// 양식 줄을 먼저 잠그고 읽으므로, 동시에 와도 번호가 겹치지 않고 "칸 하나 더하기" 도 서로를 덮지 않는다.
export async function createVersion(pool, { formId, build, req }) {
  return withTransaction(pool, async (client) => {
    const { rowCount } = await client.query('SELECT id FROM approval_forms WHERE id = $1 FOR UPDATE', [formId]);
    if (rowCount === 0) throw new FormError(404, '없는 양식입니다.');
    const last = (await client.query(
      'SELECT version, fields FROM approval_form_versions WHERE form_id = $1 ORDER BY version DESC LIMIT 1', [formId])).rows[0];
    const checked = checkFields(build(last?.fields ?? []));
    if (!checked.ok) throw new FormError(400, checked.error);
    const version = (last?.version ?? 0) + 1;
    await client.query(
      'INSERT INTO approval_form_versions(form_id, version, fields, created_by) VALUES ($1, $2, $3::jsonb, $4)',
      [formId, version, JSON.stringify(checked.fields), req.user.id]);
    await record(client, req, {
      action: 'form.version_create', resourceType: 'approval_form', resourceId: formId, result: 'ok', detail: { version },
    });
    return version;
  });
}
