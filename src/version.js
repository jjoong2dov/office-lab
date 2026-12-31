// 지금 도는 코드의 버전과, 코드의 migration 목록이 DB 와 같은지 (63편).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readWithin } from './db.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

export const readVersion = (folder) => JSON.parse(fs.readFileSync(path.join(folder, 'package.json'), 'utf8')).version;
export const migrationFiles = (folder) => fs.readdirSync(path.join(folder, 'migrations')).filter((f) => f.endsWith('.sql')).sort();

// 켤 때 한 번 읽는다. 도는 중에 폴더가 바뀌어도, 도는 것은 켤 때의 코드다.
export const VERSION = readVersion(root);
const FILES = migrationFiles(root);

// 이름만 견준다. 적용한 뒤에 파일의 내용을 고친 것은 알지 못한다.
export async function compareMigrations(files, db) {
  const applied = (await db.query('SELECT name FROM schema_migrations')).rows.map((r) => r.name).sort();
  const onlyInDb = applied.filter((n) => !files.includes(n));
  const onlyInCode = files.filter((n) => !applied.includes(n));
  return { same: onlyInDb.length === 0 && onlyInCode.length === 0, onlyInDb, onlyInCode };
}

// GET /healthz. 로그인 없이 열리므로 되는지와 버전만 답한다. 안 되는 까닭은 서버 로그에만 남긴다.
export function healthz(pool) {
  return async (req, res) => {
    let ok = false;
    try {
      const { same, onlyInDb, onlyInCode } = await readWithin(pool, 2000, (db) => compareMigrations(FILES, db));
      ok = same;
      if (!same) console.error(`healthz: migration 목록이 다릅니다. DB 에만: ${onlyInDb.join(', ') || '없음'} / 코드에만: ${onlyInCode.join(', ') || '없음'}`);
    } catch (e) {
      console.error(`healthz: DB 를 확인하지 못했습니다: ${e.message}`);
    }
    res.set('Cache-Control', 'no-store').status(ok ? 200 : 503).json({ ok, version: VERSION });
  };
}
