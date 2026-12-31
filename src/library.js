// 자료실 (53편): library_docs, library_files 를 읽고 바꾸는 일은 이 파일에만 둔다.
// 지금 쓰는 파일은 가장 큰 버전이다. 옛 버전을 보고 고친 파일은 addFile 이 받지 않는다.
// 누가 볼 수 있고 누가 담당자인지는 policy.js 가 정한다. 기록(audit_events)에 제목·파일 이름·적은 글은 넣지 않는다.
import crypto from 'node:crypto';
import fs from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { record } from './audit.js';
import { readTx, withTransaction } from './db.js';
import { saveUpload } from './file-store.js';
import { canManageLibraryDoc, canReadLibraryDoc, readableDept } from './policy.js';

export const TITLE_MAX = 80;   // 내려받는 파일 이름에 들어가므로, 한글로도 파일 이름 길이(255바이트) 안에 들게
export const PURPOSE_MAX = 200;
export const NOTE_MAX = 200;
const FIRST_NOTE = '처음 올림';

// 업무 오류. status 는 응답 코드, message 는 화면에 보여 줄 말이다. conflict 는 옛 버전을 보고 고친 파일일 때만 { base, current }.
export class LibraryError extends Error {
  constructor(status, message, conflict = null) { super(message); this.status = status; this.conflict = conflict; }
}
const fail = (status, message, conflict) => { throw new LibraryError(status, message, conflict); };

// ── 읽기 ─────────────────────────────────────
const DOC = `
  SELECT d.id, d.title, d.purpose, d.department_id, d.owner_id, d.created_at, d.stopped_at, d.stop_note,
         p.name AS department_name, o.display_name AS owner_name, o.status = 'left' AS owner_left
    FROM library_docs d LEFT JOIN departments p ON p.id = d.department_id JOIN users o ON o.id = d.owner_id`;
const FILES = `
  SELECT f.doc_id, f.version, f.storage_key, f.original_name, f.size_bytes, f.content_type, f.change_note, f.created_at,
         u.display_name AS uploader_name
    FROM library_files f JOIN users u ON u.id = f.uploaded_by`;

// 이 사람이 볼 수 있는 문서 모두 (그만 쓴 것까지). file 은 지금 쓰는 파일이다.
export async function listDocs(pool, user) {
  const { docs, files } = await readTx(pool, async (db) => ({
    docs: (await db.query(`${DOC} WHERE ${readableDept('d.department_id', '$1')} ORDER BY d.title, d.id`, [user.departmentId])).rows,
    files: (await db.query(`${FILES} WHERE f.version = (SELECT max(version) FROM library_files WHERE doc_id = f.doc_id)`)).rows,
  }));
  const current = new Map(files.map((f) => [f.doc_id, f]));
  return docs.map((d) => ({ ...d, file: current.get(d.id) }));
}

// 한 건과 모든 버전. files 는 새것부터이고 files[0] 이 지금 쓰는 파일이다. 없으면 null. 볼 수 있는지는 부르는 쪽이 본다.
export async function loadDoc(pool, docId) {
  if (!/^\d{1,15}$/.test(docId)) return null;
  return readTx(pool, async (db) => {
    const { rows: [doc] } = await db.query(`${DOC} WHERE d.id = $1`, [docId]);
    if (!doc) return null;
    return { ...doc, files: (await db.query(`${FILES} WHERE f.doc_id = $1 ORDER BY f.version DESC`, [doc.id])).rows };
  });
}

// 내려받는 이름: 제목_v3.xlsx. 파일 이름에 쓸 수 없는 글자와 보이지 않는 글자는 _ 로 바꾼다. 확장자는 올린 파일의 것이다.
export function downloadName(title, file) {
  const ext = file.original_name.match(/.(\.[\p{L}\p{N}]{1,15})$/u)?.[1] ?? '';
  return `${title.replace(/[\\/:*?"<>|\p{Cc}\p{Cf}]/gu, '_')}_v${file.version}${ext}`;
}

// ── 쓰기 ─────────────────────────────────────
// 한 줄 글을 다듬고 길이를 본다. 맥에서 온 풀어쓴 한글(NFD)이 다른 제목이 되지 않게 모아쓴다. 글자 수는 DB 의 char_length 와 같게 센다.
function readText(raw, name, max) {
  const text = raw.normalize('NFC').replace(/\s+/g, ' ').trim();
  if (text === '' || [...text].length > max) fail(400, `‘${name}’ 칸을 1~${max}자로 적어 주세요.`);
  if (/\p{Cc}/u.test(text)) fail(400, `‘${name}’ 칸에 쓸 수 없는 글자가 있습니다.`);
  return text;
}

async function sha256Of(file) {
  const hash = crypto.createHash('sha256');
  await pipeline(fs.createReadStream(file.path), hash);
  return hash.digest('hex');
}

const SAME_TITLE = '같은 곳에 같은 제목의 문서가 이미 쓰이고 있습니다.';
// 같은 제목은 DB 의 부분 UNIQUE 하나로 막는다. 먼저 찾아보고 넣으면 동시에 온 둘이 모두 통과한다.
async function uniqueTitle(message, work) {
  try {
    return await work();
  } catch (e) {
    if (e.code === '23505' && e.constraint === 'library_docs_title_key') fail(409, message);
    throw e;
  }
}

async function insertFile(client, req, { docId, version, upload, sha256, note }) {
  await client.query(
    `INSERT INTO library_files(doc_id, version, storage_key, original_name, size_bytes, content_type, sha256, change_note, uploaded_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [docId, version, upload.key, upload.name, upload.size, upload.type, sha256, note, req.user.id]);
}

// 새 문서와 첫 파일(v1). 번호를 돌려준다. 거절하면 LibraryError 이고, 받은 파일은 saveUpload 가 지운다.
export async function createDoc(pool, { file, values, req }) {
  return saveUpload(file, async (upload) => {
    const title = readText(values.title, '제목', TITLE_MAX);
    const purpose = readText(values.purpose, '쓰임', PURPOSE_MAX);
    if (!['mine', 'all'].includes(values.scope)) fail(400, '볼 수 있는 곳을 골라 주세요.');
    const sha256 = await sha256Of(file);
    return uniqueTitle(`${SAME_TITLE} 그 문서에 새 파일로 올려 주세요.`, () => withTransaction(pool, async (client) => {
      const { rows: [doc] } = await client.query(
        'INSERT INTO library_docs(title, purpose, department_id, owner_id, created_by) VALUES ($1, $2, $3, $4, $4) RETURNING id',
        [title, purpose, values.scope === 'all' ? null : req.user.departmentId, req.user.id]);
      await insertFile(client, req, { docId: doc.id, version: 1, upload, sha256, note: FIRST_NOTE });
      await record(client, req, { action: 'library.create', resourceType: 'library_doc', resourceId: doc.id });
      return doc.id;
    }));
  });
}

// 문서 줄을 잠그고 다시 읽는다. 같은 문서에 올리기·그만 쓰기·다시 쓰기는 한 번에 하나씩만 한다.
async function lockDoc(client, docId, user) {
  const { rows: [doc] } = await client.query('SELECT id, department_id, owner_id, stopped_at FROM library_docs WHERE id = $1 FOR UPDATE', [docId]);
  if (!canReadLibraryDoc(user, doc)) fail(404, '없는 문서입니다.');
  return doc;
}

// 새 버전을 올린다. base 는 올리는 사람이 보고 고쳤다고 고른 버전이다. 지금 버전과 다르면 409(conflict).
export async function addFile(pool, { docId, file, values, req }) {
  return saveUpload(file, async (upload) => {
    if (!/^[1-9]\d{0,8}$/.test(values.base_version)) fail(400, '어느 파일을 보고 고쳤는지 골라 주세요.');
    const base = Number(values.base_version);
    const note = readText(values.change_note, '무엇을 고쳤는지', NOTE_MAX);
    const sha256 = await sha256Of(file);
    await withTransaction(pool, async (client) => {
      const doc = await lockDoc(client, docId, req.user);
      if (doc.stopped_at) fail(409, '그만 쓴 문서에는 새 파일을 올릴 수 없습니다.');
      // 잠근 뒤에 읽어야 앞사람이 방금 올린 버전이 보인다.
      const { rows: [now] } = await client.query(
        'SELECT version, sha256 FROM library_files WHERE doc_id = $1 ORDER BY version DESC LIMIT 1', [doc.id]);
      if (base > now.version) fail(400, '없는 버전입니다. 어느 파일을 보고 고쳤는지 다시 골라 주세요.');
      if (base !== now.version) {
        fail(409, '다른 사람이 새 파일을 올렸습니다. 지금 쓰는 파일을 확인한 뒤 다시 올려 주세요.', { base, current: now.version });
      }
      if (sha256 === now.sha256) fail(409, '지금 쓰는 파일과 내용이 똑같습니다. 바뀐 것이 없어 저장하지 않았습니다.');
      await insertFile(client, req, { docId: doc.id, version: now.version + 1, upload, sha256, note });
      await record(client, req, { action: 'library.replace', resourceType: 'library_doc', resourceId: doc.id, detail: { version: now.version + 1 } });
    });
  });
}

async function lockAsOwner(client, docId, user) {
  const doc = await lockDoc(client, docId, user);
  if (!canManageLibraryDoc(user, doc)) fail(403, '문서 담당자만 할 수 있는 일입니다.');
  return doc;
}

export async function stopDoc(pool, { docId, values, req }) {
  await withTransaction(pool, async (client) => {
    const doc = await lockAsOwner(client, docId, req.user);
    if (doc.stopped_at) fail(409, '이미 그만 쓴 문서입니다.');
    const note = readText(values.note, '까닭', NOTE_MAX);
    await client.query('UPDATE library_docs SET stopped_at = now(), stop_note = $2 WHERE id = $1', [doc.id, note]);
    await record(client, req, { action: 'library.stop', resourceType: 'library_doc', resourceId: doc.id });
  });
}

export async function resumeDoc(pool, { docId, req }) {
  await uniqueTitle(`${SAME_TITLE} 그 문서를 그만 쓰기 전에는 다시 쓸 수 없습니다.`, () => withTransaction(pool, async (client) => {
    const doc = await lockAsOwner(client, docId, req.user);
    if (!doc.stopped_at) fail(409, '이미 쓰고 있는 문서입니다.');
    await client.query('UPDATE library_docs SET stopped_at = NULL, stop_note = NULL WHERE id = $1', [doc.id]);
    await record(client, req, { action: 'library.resume', resourceType: 'library_doc', resourceId: doc.id });
  }));
}
