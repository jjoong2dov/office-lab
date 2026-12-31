// 파일 폴더에 받고 보내는 일. 게시판 첨부(routes/files.js)와 결재 첨부(routes/approvals.js)가 같이 쓴다.
// 권한은 보지 않는다. 부르는 경로가 먼저 본다. 디스크의 이름은 서버가 만든 UUID 이고, 올린 파일 이름은 경로에 쓰지 않는다.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import multer from 'multer';
import { csrfOk, CSRF_MESSAGE } from './auth.js';

export const FILE_MAX_BYTES = 5 * 1024 * 1024;
const NAME_MAX = 255;

// 올린 파일 이름은 화면과 내려받기 머리글에만 쓴다. 경로 부분과 제어 문자를 떼고 길이를 자른다.
function cleanName(raw) {
  const base = String(raw ?? '').split(/[\\/]/).pop().replace(/[\u0000-\u001f\u007f]/g, '').trim();
  return [...base].slice(0, NAME_MAX).join('') || '이름 없음';
}

// 종류(content_type)는 올린 쪽이 보낸 값이다. 모양이 맞을 때만 쓰고 아니면 일반 파일로 둔다.
const cleanType = (raw) => (/^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/i.test(String(raw ?? ''))
  ? String(raw).toLowerCase() : 'application/octet-stream');

// Content-Disposition. 한글 이름은 filename*=UTF-8''... 로 싣고, 옛 브라우저용 ASCII 이름도 같이 준다.
export function contentDisposition(name) {
  const ascii = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  const utf8 = encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename="${ascii}"; filename*=UTF-8''${utf8}`;
}

// 파일의 맨 앞 bytes 바이트. 파일이 더 짧으면 있는 만큼만 준다.
async function readHead(file, bytes = 16) {
  const handle = await fs.promises.open(file.path);
  try {
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(bytes), 0, bytes, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

// 메모리로 받은 파일(inMemory)은 path 가 없어 지울 것이 없다.
const removeFile = (file) => (file?.path ?fs.promises.rm(file.path, { force: true }) : Promise.resolve());

// 파일 하나(필드 file)를 받는 미들웨어. 본문을 읽은 뒤 CSRF 토큰을 검사하고(403), 파일이 없으면 400, maxBytes 를 넘으면 413.
// fail(req, res, status, message) 은 오류 화면이다. 통과하면 req.file 이 있고, 저장하는 쪽은 아래 saveUpload 를, 읽기만 하는 쪽은 takeUpload 를 쓴다.
// inMemory 면 디스크에 쓰지 않고 내용을 req.file.buffer 로 준다. filesDir 은 쓰지 않는다. maxBytes 만큼 메모리를 쓰므로 작은 파일에만 쓴다.
export function receiveFile(filesDir, fail, { maxBytes = FILE_MAX_BYTES, inMemory = false } = {}) {
  const upload = multer({
    storage: inMemory ? multer.memoryStorage() : multer.diskStorage({
      destination: filesDir,
      filename: (req, file, cb) => cb(null, crypto.randomUUID()),
    }),
    limits: { fileSize: maxBytes, files: 1, fields: 10, fieldSize: 10 * 1024, parts: 12 },
    defParamCharset: 'utf8',   // 한글 파일 이름이 깨지지 않게
  }).single('file');

  return (req, res, next) => upload(req, res, async (err) => {
    try {
      // 크기를 넘기거나 형식이 맞지 않는 요청. 쓰다 만 파일은 multer 가 지운다.
      if (err instanceof multer.MulterError) {
        return err.code === 'LIMIT_FILE_SIZE'
          ? fail(req, res, 413, `파일은 ${maxBytes / 1024 / 1024}MB 까지 올릴 수 있습니다.`)
          : fail(req, res, 400, '파일을 하나만 골라 다시 올려 주세요.');
      }
      if (err) return next(err);
      // multipart 는 본문을 읽은 지금에야 토큰을 알 수 있다. 틀리면 올라온 파일을 지운다.
      if (!csrfOk(req)) {
        await removeFile(req.file);
        return res.status(403).send(CSRF_MESSAGE);
      }
      if (!req.file) return fail(req, res, 400, '올릴 파일을 골라 주세요.');
      next();
    } catch (e) { next(e); }
  });
}

// 받은 파일의 줄을 DB 에 넣는다. head 는 파일 앞부분이다. save({ key, name, size, type, head }) 가 오류를 던지면 디스크의 파일도 지우고 다시 던진다.
export async function saveUpload(file, save) {
  try {
    return await save({
      key: file.filename, name: cleanName(file.originalname), size: file.size, type: cleanType(file.mimetype), head: await readHead(file),
    });
  } catch (e) {
    await removeFile(file);
    throw e;
  }
}

// 받은 파일을 읽고 바로 지운다 (읽지 못해도 지운다). 내용(Buffer)을 돌려준다.
export async function takeUpload(file) {
  try {
    return await fs.promises.readFile(file.path);
  } finally {
    await removeFile(file);
  }
}

// 첨부 줄(storage_key, original_name, content_type)의 파일을 보낸다. 디스크에 파일이 없으면 아무것도 보내지 않고 false.
// beforeSend 는 보내기 직전에 부른다 (디스크에 파일이 없어 보내지 못한 것은 내려받기로 기록하지 않는다).
export async function sendStored(res, next, filesDir, row, beforeSend) {
  // 경로는 DB 의 storage_key(UUID)로만 만든다.
  const file = path.join(filesDir, row.storage_key);
  const stat = await fs.promises.stat(file).catch(() => null);
  if (!stat || !stat.isFile()) return false;
  await beforeSend();
  res.set({
    'Content-Type': row.content_type,
    'Content-Length': String(stat.size),
    'Content-Disposition': contentDisposition(row.original_name),
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'private, no-store',
  });
  const stream = fs.createReadStream(file);
  stream.on('error', (e) => (res.headersSent ? res.destroy(e) : next(e)));
  stream.pipe(res);
  return true;
}
