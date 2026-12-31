// 65편 확인: 한 묶음에 표와 첨부가 다 있고, 스스로 맞는지 보고, 비밀번호는 없고, 반출 담당만 꺼낸다.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { startLab } from './helper.js';
import { main, ids } from './approvals-helper.js';

let lab, id, tmp, B, yoon, choi, dir, url;
const row = async (sql, p) => (await lab.sql(sql, p))[0];
const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const walk = (d, b = d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name), b) : [path.relative(b, path.join(d, e.name))]));
const open = (file) => { const d = fs.mkdtempSync(path.join(tmp, 'x-')); execFileSync('tar', ['-xzf', file, '-C', d]); let r = d; while (!fs.existsSync(path.join(r, '건수.csv'))) { const s = fs.readdirSync(r); if (s.length !== 1) throw new Error('건수.csv 가 없다'); r = path.join(r, s[0]); } return r; };
const build = async (name) => { const f = path.join(tmp, `${name}.tar.gz`); return { f, r: await B.buildBundle({ databaseUrl: url, filesDir: lab.filesDir, outFile: f }) }; };
const wait = async (n) => { for (let i = 0; i < 600; i += 1) { const x = await row('SELECT * FROM exports WHERE id = $1', [n]); if (x.status !== 'running') return x; await new Promise((ok) => setTimeout(ok, 150)); } throw new Error('끝나지 않는다'); };
const ask = async (who, over = {}) => { await who.get(who === yoon ? '/exports' : '/me'); return who.post('/exports', { reason: '프로그램을 바꾸려고', password: 'pass1234', ...over }); };

before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'office-lab-export-')); process.env.EXPORT_DIR = path.join(tmp, 'exports');
  lab = await startLab(); id = await ids(lab); url = process.env.DATABASE_URL; B = await import('../src/export-bundle.js'); [yoon, choi] = await Promise.all(['yoon', 'choi'].map((u) => lab.as(u)));
  const kim = await lab.as('kim'); const board = (await row('SELECT id FROM boards WHERE department_id = $1', [id.sales])).id; await kim.get(`/boards/${board}/new`);
  const at = (await kim.post(`/boards/${board}/posts`, { title: '=1+1 계산식 같은 제목', body: '첫 줄\n둘째 줄, 쉼표' })).location; await kim.get(at); await kim.postFile(`${at}/attachments`, { name: '단가표.csv', content: '가,나\n1,2\n', type: 'text/csv' });
  dir = open((await build('one')).f);
});
after(async () => { await lab?.stop(); fs.rmSync(tmp, { recursive: true, force: true }); delete process.env.EXPORT_DIR; });

test('핵심: 표와 첨부, 설명서, 건수표가 한 묶음에 있고 sha256 이 모두 맞는다', () => {
  const files = walk(dir); for (const f of ['설명서.md', '건수.csv', '확인.txt', '자료/posts.csv', '첨부/목록.csv']) assert.ok(files.includes(f), f);
  const t = fs.readFileSync(path.join(dir, '확인.txt'), 'utf8'); for (const f of files.filter((x) => x !== '확인.txt')) assert.ok(t.includes(sha(path.join(dir, f))), f);
  assert.match(fs.readFileSync(path.join(dir, '첨부/목록.csv'), 'utf8'), /단가표\.csv/); assert.ok(files.filter((f) => f.startsWith('첨부/')).length >= 2);
});

test('핵심: DB 에 있는 표가 빠짐없이 있거나, 뺀 까닭이 건수표에 있다', async () => {
  const names = (await lab.sql(`SELECT tablename AS n FROM pg_tables WHERE schemaname = 'public'`)).map((r) => r.n); const c = fs.readFileSync(path.join(dir, '건수.csv'), 'utf8');
  for (const n of names) assert.ok(c.includes(n), n); assert.ok(fs.existsSync(path.join(dir, '자료/users.csv')));
});

test('핵심: 비밀번호 해시와 로그인이 없다. 모르는 비밀 칸이 생기면 꺼내지 않는다', async () => {
  const all = walk(dir).filter((f) => /\.(csv|md)$/.test(f)).map((f) => fs.readFileSync(path.join(dir, f), 'utf8')).join('\n'); const h = (await row('SELECT password_hash AS h FROM users LIMIT 1')).h;
  assert.ok(!all.includes(h) && !all.includes('scrypt$')); assert.ok(!fs.existsSync(path.join(dir, '자료/sessions.csv')));
  await lab.sql('CREATE TABLE zz_new(id int, api_token text)'); try { await assert.rejects(build('two'), /api_token/); } finally { await lab.sql('DROP TABLE zz_new'); }
});

test('경계: 계산식 같은 글자는 그대로 두지 않고, 새 표는 저절로 들어간다', async () => {
  const p = fs.readFileSync(path.join(dir, '자료/posts.csv'), 'utf8'); assert.ok(p.startsWith('\ufeff')); assert.doesNotMatch(p, /(^|[,"\n])=1\+1/m); assert.ok(p.includes('=1+1 계산식 같은 제목'));
  await lab.sql('CREATE TABLE zz_new(id int, name text)'); await lab.sql(`INSERT INTO zz_new VALUES (1, '새 표')`); try { assert.match(fs.readFileSync(path.join(open((await build('three')).f), '자료/zz_new.csv'), 'utf8'), /새 표/); } finally { await lab.sql('DROP TABLE zz_new'); }
});

test('핵심: 묶음이 상했으면 확인에서 걸린다', async () => {
  const { f } = await build('four'); assert.equal((await B.verifyBundle(f)).ok, true); const d = open(f); fs.appendFileSync(path.join(d, '자료/users.csv'), 'x,y\r\n'); const g = path.join(tmp, 'bad.tar.gz'); execFileSync('tar', ['-czf', g, '-C', d, '.']);
  const v = await B.verifyBundle(g); assert.equal(v.ok, false); assert.ok(v.problems.join().includes('users'));
});

test('경계: 첨부가 하나라도 없으면 실패하고, 묶음을 남기지 않는다', async () => {
  const k = (await row('SELECT storage_key::text AS k FROM attachments ORDER BY id DESC LIMIT 1')).k; const f = path.join(lab.filesDir, k); fs.renameSync(f, `${f}.x`);
  try { await assert.rejects(build('five')); assert.equal(fs.existsSync(path.join(tmp, 'five.tar.gz')), false); } finally { fs.renameSync(`${f}.x`, f); }
});

test('핵심: 모든 표를 한 시점에서 읽는다', async () => {
  await lab.sql('CREATE TABLE zz_a(i int)'); await lab.sql('CREATE TABLE zz_z(i int)'); let stop = false; const add = (async () => { let i = 0; while (!stop) { i += 1; const c = await lab.pool.connect(); try { await c.query('BEGIN'); await c.query('INSERT INTO zz_a VALUES ($1)', [i]); await c.query('INSERT INTO zz_z VALUES ($1)', [i]); await c.query('COMMIT'); } finally { c.release(); } } })();
  try { const d = open((await build('six')).f); const n = (t) => fs.readFileSync(path.join(d, `자료/${t}.csv`), 'utf8').trim().split(/\r?\n/).length; assert.equal(n('zz_a'), n('zz_z')); } finally { stop = true; await add; await lab.sql('DROP TABLE zz_a, zz_z'); }
});

test('경계: 만드는 중에 또 만들 수 없다. 앱이 꺼져 멈춘 것은 실패로 적는다', async () => {
  await lab.sql(`INSERT INTO exports(requested_by, reason, started_at, status) VALUES ($1, '연습', now(), 'running')`, [id.yoon]); const n = (await row('SELECT max(id) AS n FROM exports')).n;
  await yoon.get('/exports'); assert.equal((await row('SELECT status FROM exports WHERE id = $1', [n])).status, 'failed'); await yoon.get('/exports'); const body = { reason: '두 번', password: 'pass1234' };
  const r = await Promise.all([yoon.post('/exports', body), yoon.post('/exports', body)]); assert.deepEqual(r.map((x) => x.status).sort(), [302, 409]); assert.equal((await yoon.get('/boards')).status, 200); await wait((await row('SELECT max(id) AS n FROM exports')).n); await lab.sql('DELETE FROM exports');
  fs.rmSync(process.env.EXPORT_DIR, { recursive: true, force: true }); fs.mkdirSync(process.env.EXPORT_DIR, { recursive: true, mode: 0o700 });
});

test('거부: 반출 담당만, 까닭과 비밀번호가 있어야. 시스템 관리자도 404', async () => {
  assert.equal((await choi.get('/exports')).status, 404); assert.equal((await ask(choi)).status, 404); assert.equal((await ask(yoon, { reason: ' ' })).status, 400); assert.equal((await ask(yoon, { password: '틀림' })).status, 400);
  assert.equal(await row('SELECT 1 AS x FROM exports'), undefined); assert.ok(await row(`SELECT 1 AS x FROM audit_events WHERE actor_id = $1 AND action = 'export.request' AND result = 'denied'`, [id.choi]));
});

test('정상: 만든 사람만 받고, 24시간이 지나면 지워진다', async () => {
  assert.equal((await ask(yoon)).status, 302); const n = (await row('SELECT max(id) AS n FROM exports')).n; const x = await wait(n); assert.equal(x.status, 'ready', x.fail_reason);
  const f = await yoon.get(`/exports/${n}/file`, { raw: true }); assert.equal(f.status, 200); assert.equal(crypto.createHash('sha256').update(f.body).digest('hex'), x.sha256);
  await lab.sql(`INSERT INTO user_roles(user_id, role) VALUES ($1, 'exporter')`, [id.choi]); assert.equal((await choi.get(`/exports/${n}/file`)).status, 404);
  await lab.sql(`UPDATE exports SET expires_at = now() - interval '1 minute' WHERE id = $1`, [n]); assert.match(main((await yoon.get('/exports')).text), /data-status="expired"/); assert.notEqual((await yoon.get(`/exports/${n}/file`)).status, 200); assert.deepEqual(walk(process.env.EXPORT_DIR), []);
});
