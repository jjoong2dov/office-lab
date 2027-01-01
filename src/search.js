// 한 번에 찾기 (54편): 게시판 글과 자료실 문서, 자주 묻는 답(97편). 읽기만 하고, 표를 따로 만들지 않는다.
// 볼 수 있는지는 찾는 SQL 의 WHERE 에 넣는다(policy.js 의 readableDept). 찾은 뒤에 거르면 건수가 볼 수 없는 것을 알려 준다.
// 찾은 말은 어디에도 남기지 않는다. 오류의 글에도 넣지 않는다 (app.js 가 오류를 로그에 적는다).
import { FAQ_SEARCH } from './faqs.js';
import { readableDept } from './policy.js';

export const QUERY_MAX = 50;
export const WORDS_MAX = 5;
export const ROWS_MAX = 20;   // 종류마다
const QUERY_MIN = 2;
const BEFORE = 40;            // 자른 글에서 찾은 말 앞에 두는 글자
const SNIPPET_MAX = 140;

// 적은 것을 말로 나눈다 → { words, error }. 비었으면 둘 다 비어 있다.
// 맥에서 온 풀어쓴 한글(NFD)은 모아쓴다. 글자 수는 띄어쓰기를 빼고 두 글자부터, 넣고 50자까지다.
export function readWords(q) {
  const text = q.normalize('NFC').replace(/[\s\p{Cc}]+/gu, ' ').trim();
  if (text === '') return { words: [], error: '' };
  if ([...text.replaceAll(' ', '')].length < QUERY_MIN) return { words: [], error: '두 글자 이상 적어 주세요.' };
  const words = [...new Map(text.split(' ').map((w) => [w.toLowerCase(), w])).values()];   // 같은 말은 한 번만
  if (words.length > WORDS_MAX || [...text].length > QUERY_MAX) {
    return { words: [], error: `말은 ${WORDS_MAX}개까지, 전체 ${QUERY_MAX}자까지 적을 수 있습니다.` };
  }
  return { words, error: '' };
}

// 모든 말이 columns 가운데 어딘가에 들어 있다. 말은 $2 부터다 ($1 은 부서). %, _, \ 는 그 글자 그대로 찾는다.
const hasAll = (words, ...columns) => words.map((_, i) => `(${columns.map((c) => `${c} ILIKE $${i + 2}`).join(' OR ')})`).join(' AND ');
const pattern = (word) => `%${word.replace(/[\\%_]/g, '\\$&')}%`;

const result = (rows) => ({ total: Number(rows[0]?.total ?? 0), rows: rows.map(({ total, ...r }) => ({ ...r, id: Number(r.id) })) });

// → { words, error, posts: { total, rows }, docs: { total, rows }, faqs: { total, rows } }. total 은 볼 수 있는 것 모두, rows 는 앞의 ROWS_MAX 건이다.
// posts 의 줄: id, title, body(공지면 가장 최근 버전), board_name, created_at
// docs 의 줄: id, version, title, purpose, file_name, created_at(파일을 올린 때), past(지난 파일), stopped(그만 쓴 문서).
//   history 가 아니면 지금 쓰는 파일만 본다. history 면 파일 하나(버전)가 한 줄이다.
// faqs 의 줄: id, question, body, from_on. 재직자 모두가 보고, history 와 상관없이 지금 답만 본다.
export async function search(db, user, q, { history = false } = {}) {
  const { words, error } = readWords(q);
  if (!words.length) return { words, error, posts: result([]), docs: result([]), faqs: result([]) };
  const params = [user.departmentId, ...words.map(pattern)];

  const body = 'coalesce(n.body, p.body)';
  const posts = await db.query(
    `SELECT p.id, p.title, ${body} AS body, b.name AS board_name, p.created_at, count(*) OVER () AS total
       FROM posts p JOIN boards b ON b.id = p.board_id
       LEFT JOIN LATERAL (SELECT v.body FROM post_notice_versions v WHERE v.post_id = p.id ORDER BY v.version DESC LIMIT 1) n ON true
      WHERE ${readableDept('b.department_id', '$1')} AND ${hasAll(words, 'p.title', body)}
      ORDER BY (${hasAll(words, 'p.title')}) DESC, p.created_at DESC, p.id DESC LIMIT ${ROWS_MAX}`, params);

  // 파일 이름은 올린 그대로 저장돼 있어(53편) 풀어쓴 한글일 수 있다. 견줄 때 모아쓴다.
  const name = 'normalize(f.original_name, NFC)';
  const past = 'f.version < (SELECT max(m.version) FROM library_files m WHERE m.doc_id = d.id)';
  const docs = await db.query(
    `SELECT d.id, f.version, d.title, d.purpose, ${name} AS file_name, f.created_at,
            ${past} AS past, d.stopped_at IS NOT NULL AS stopped, count(*) OVER () AS total
       FROM library_docs d JOIN library_files f ON f.doc_id = d.id
      WHERE ${readableDept('d.department_id', '$1')} AND ${hasAll(words, 'd.title', 'd.purpose', name)}
        ${history ? '' : `AND d.stopped_at IS NULL AND NOT ${past}`}
      ORDER BY (${hasAll(words, 'd.title')}) DESC, f.created_at DESC, d.id DESC, f.version DESC LIMIT ${ROWS_MAX}`, params);

  // 부서가 없는 것은 모두에게 보인다는 같은 조건을 쓴다
  const faqs = await db.query(
    `SELECT q.id, q.question, q.body, q.from_on, count(*) OVER () AS total FROM (${FAQ_SEARCH}) q
      WHERE ${readableDept('NULL::bigint', '$1')} AND ${hasAll(words, 'q.question', 'q.body')}
      ORDER BY (${hasAll(words, 'q.question')}) DESC, q.sort_on DESC, q.id DESC LIMIT ${ROWS_MAX}`, params);

  return { words, error, posts: result(posts.rows), docs: result(docs.rows), faqs: result(faqs.rows) };
}

// ── 자른 글과 표시. DB 를 쓰지 않는다. HTML 은 만들지 않는다 ─────────────────
const finder = (words) => new RegExp([...words].sort((a, b) => b.length - a.length)   // 긴 말부터 맞춰 본다
  .map((w) => w.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&')).join('|'), 'giu');

// 글 전체를 찾은 말과 나머지로 나눈다 → [{ text, hit }]
export function mark(text, words) {
  if (!words.length) return [{ text, hit: false }];
  const out = [];
  let at = 0;
  for (const m of text.matchAll(finder(words))) {
    if (m.index > at) out.push({ text: text.slice(at, m.index), hit: false });
    out.push({ text: m[0], hit: true });
    at = m.index + m[0].length;
  }
  if (at < text.length) out.push({ text: text.slice(at), hit: false });
  return out;
}

// 처음 찾은 말의 앞뒤를 한 줄로 자른다 → [{ text, hit }]. 찾은 말이 없으면 빈 배열.
export function snippet(text, words) {
  const line = text.replace(/\s+/g, ' ').trim();
  const first = words.length ? line.search(finder(words)) : -1;
  if (first < 0) return [];
  // 글자(코드 포인트)로 세어 자른다. 이모지가 반으로 잘리지 않는다.
  const before = [...line.slice(0, first)];
  const from = Math.max(0, before.length - BEFORE);
  const rest = [...before.slice(from), ...line.slice(first)];
  const cut = rest.slice(0, SNIPPET_MAX).join('');
  return [
    ...(from > 0 ? [{ text: '…', hit: false }] : []),
    ...mark(cut, words),
    ...(rest.length > SNIPPET_MAX ? [{ text: '…', hit: false }] : []),
  ];
}
