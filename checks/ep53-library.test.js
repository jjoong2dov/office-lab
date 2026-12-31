// 53편 확인: 지금 쓰는 파일은 하나고, 옛 버전을 보고 고친 파일은 새 파일을 덮지 못한다.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { backup } from '../scripts/backup.js';
import { restore } from '../scripts/restore.js';
import { verifyRestore } from '../scripts/verify-restore.js';
import { startLab } from './helper.js';
import { main, ids } from './approvals-helper.js';

let lab, id, kim, lee, park, seo, doc;
const row = async (sql, p) => (await lab.sql(sql, p))[0];
const f = (content, name = '견적서_최종.xlsx') => ({ name, content, type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
const make = async (who, title, file, scope = 'mine') => { await who.get('/library/new'); return who.postFile('/library', file, { title, purpose: '거래처에 보내는 견적서 양식', scope }); };
const put = async (who, no, base, file, note = '단가를 고침') => { await who.get(`/library/${no}`); return who.postFile(`/library/${no}/files`, file, { base_version: String(base), change_note: note }); };
const versions = async (no) => (await lab.sql('SELECT version::int AS v FROM library_files WHERE doc_id = $1 ORDER BY version', [no])).map((r) => r.v);
const current = async (who, no) => Number(main((await who.get(`/library/${no}`)).text).match(/data-current="(\d+)"/)?.[1]);
const disk = () => fs.readdirSync(lab.filesDir).length;

before(async () => {
  lab = await startLab(); id = await ids(lab);
  [kim, lee, park, seo] = await Promise.all(['kim', 'lee', 'park', 'seo'].map((u) => lab.as(u)));
  const r = await make(kim, '견적서 양식', f('v1')); assert.equal(r.status, 302, r.text.slice(0, 300)); doc = Number(r.location.match(/\d+/)[0]);
});
after(async () => { await lab.stop(); });

test('핵심: 새 파일을 올리면 버전이 늘고, 지금 쓰는 파일은 언제나 하나다', async () => {
  assert.equal(await current(lee, doc), 1);
  assert.equal((await put(lee, doc, 1, f('v2'))).status, 302); assert.equal(await current(kim, doc), 2); assert.deepEqual(await versions(doc), [1, 2]);
  assert.equal((await kim.get(`/library/${doc}/files/current`, { raw: true })).body.toString(), 'v2');
  assert.equal((await kim.get(`/library/${doc}/files/1`, { raw: true })).body.toString(), 'v1');
  const t = main((await kim.get(`/library/${doc}`)).text); assert.match(t, /data-file-version="1"/); assert.match(t, /지금 쓰는 파일이 아닙니다|지난 파일/); assert.match(t, /단가를 고침/);
});

test('핵심: 옛 버전을 보고 고친 파일은 저장되지 않고, 그 사이 누가 무엇을 고쳤는지 보인다', async () => {
  const n = disk(); const r = await put(seo, doc, 1, f('v1 을 고친 것'), '문구 수정');
  assert.equal(r.status, 409); assert.match(r.text, /이도윤/); assert.match(r.text, /단가를 고침/); assert.match(r.text, /문구 수정/);
  assert.deepEqual(await versions(doc), [1, 2]); assert.equal(disk(), n, '거절된 파일이 디스크에 남지 않는다');
  assert.equal((await put(seo, doc, '', f('안 고름'))).status, 400); assert.match(main((await seo.get(`/library/${doc}`)).text), /<select[^>]*name="base_version"/);
});

test('경계: 두 사람이 동시에 올려도 하나만 된다', async () => {
  await kim.get(`/library/${doc}`); await lee.get(`/library/${doc}`); const n = disk();
  const r = await Promise.all([kim, lee, kim, lee].map((w, i) => w.postFile(`/library/${doc}/files`, f(`동시 ${i}`), { base_version: '2', change_note: '동시' })));
  assert.deepEqual(r.map((x) => x.status).sort(), [302, 409, 409, 409]); assert.deepEqual(await versions(doc), [1, 2, 3]); assert.equal(disk(), n + 1);
});

test('거부: 내용이 같은 파일, 고친 것을 안 적은 파일', async () => {
  const now = (await kim.get(`/library/${doc}/files/current`, { raw: true })).body; const n = disk();
  assert.equal((await put(kim, doc, 3, f(now, '이름만바꿈.xlsx'))).status, 409); assert.equal((await put(kim, doc, 3, f('새것'), ' ')).status, 400);
  assert.deepEqual(await versions(doc), [1, 2, 3]); assert.equal(disk(), n);
});

test('핵심: 내려받는 이름은 앱이 제목과 버전으로 만든다', async () => {
  const cd = decodeURIComponent((await lee.get(`/library/${doc}/files/2`, { raw: true })).headers.get('content-disposition'));
  assert.match(cd, /견적서 양식_v2\.xlsx/); assert.doesNotMatch(cd, /최종/);
});

test('거부: 볼 수 없는 부서에는 목록에도 없고 파일도 404', async () => {
  assert.doesNotMatch(main((await park.get('/library')).text), new RegExp(`data-doc="${doc}"`));
  for (const p of ['', '/files/1', '/files/current']) assert.equal((await park.get(`/library/${doc}${p}`)).status, 404);
  assert.equal((await put(park, doc, 3, f('x'))).status, 404);
  assert.ok(await row(`SELECT 1 FROM audit_events WHERE action = 'library.read' AND result = 'denied' AND actor_id = $1`, [id.park]));
  const all = await make(kim, '회사 소개서', f('소개', '소개.pdf'), 'all'); const no = Number(all.location.match(/\d+/)[0]);
  assert.equal((await park.get(`/library/${no}`)).status, 200); assert.equal((await put(park, no, 1, f('소개 2', '소개.pdf'))).status, 302);
  assert.equal((await make(lee, '견적서 양식', f('또'))).status, 409);
});

test('핵심: 그만 쓰기는 담당자만, 그만 쓴 문서에는 올릴 수 없다', async () => {
  await lee.get(`/library/${doc}`); assert.equal((await lee.post(`/library/${doc}/stop`, { note: '안 씀' })).status, 403);
  await kim.get(`/library/${doc}`); assert.equal((await kim.post(`/library/${doc}/stop`, { note: '' })).status, 400); assert.equal((await kim.post(`/library/${doc}/stop`, { note: '새 양식으로 바뀜' })).status, 302);
  assert.doesNotMatch(main((await lee.get('/library')).text), new RegExp(`data-doc="${doc}"`)); assert.match(main((await lee.get('/library?stopped=1')).text), new RegExp(`data-doc="${doc}"`));
  assert.match(main((await lee.get(`/library/${doc}`)).text), /그만 쓴 문서/); assert.equal((await put(lee, doc, 3, f('늦은 것'))).status, 409);
  await kim.get(`/library/${doc}`); const twin = await make(lee, '견적서 양식', f('쌍둥이')); assert.equal(twin.status, 302); assert.equal((await kim.post(`/library/${doc}/resume`, {})).status, 409);
  const no = twin.location.match(/\d+/)[0]; await lee.get(`/library/${no}`); await lee.post(`/library/${no}/stop`, { note: '겹침' }); await kim.get(`/library/${doc}`); assert.equal((await kim.post(`/library/${doc}/resume`, {})).status, 302); assert.equal((await put(lee, doc, 3, f('다시'))).status, 302);
});

test('거부: 이력은 고치거나 지울 수 없고, 기록에 이름이 없다', async () => {
  await assert.rejects(lab.sql('DELETE FROM library_files')); await assert.rejects(lab.sql(`UPDATE library_files SET change_note = 'x'`)); await assert.rejects(lab.sql('DELETE FROM library_docs'));
  const ev = await lab.sql(`SELECT action, detail::text AS d FROM audit_events WHERE action LIKE 'library.%'`);
  for (const a of ['create', 'replace', 'conflict', 'download', 'stop', 'resume']) assert.ok(ev.some((e) => e.action === `library.${a}`), a);
  assert.ok(ev.every((e) => !/견적|단가|최종/.test(e.d)));
});

test('경계: 백업하고 다른 DB 에 복원해도 모든 버전이 그대로다', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'office-lab-library-')); const u = new URL(process.env.DATABASE_URL); const name = `${u.pathname.slice(1)}_lib`; const url = new URL(u); url.pathname = `/${name}`;
  await lab.sql(`DROP DATABASE IF EXISTS "${name}"`); await lab.sql(`CREATE DATABASE "${name}"`);
  try {
    const dir = await backup({ databaseUrl: process.env.DATABASE_URL, filesDir: lab.filesDir, outDir: path.join(tmp, 'backups') }); const filesDir = path.join(tmp, 'files');
    await restore({ backupDir: dir, databaseUrl: url.href, filesDir });
    const keys = await lab.sql('SELECT storage_key, sha256 FROM library_files'); assert.ok(keys.length >= 6);
    for (const k of keys) assert.equal(crypto.createHash('sha256').update(fs.readFileSync(path.join(filesDir, k.storage_key))).digest('hex'), k.sha256);
    assert.equal((await verifyRestore({ backupDir: dir, databaseUrl: url.href, filesDir })).ok, true);
    fs.writeFileSync(path.join(filesDir, keys[0].storage_key), '망가진 파일'); assert.equal((await verifyRestore({ backupDir: dir, databaseUrl: url.href, filesDir })).ok, false, '자료실 파일이 달라진 것도 찾아낸다');
  } finally { await lab.sql(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`); fs.rmSync(tmp, { recursive: true, force: true }); }
});
