// 63편 확인: 멈춘 동안 저장 요청이 막히고, 하던 저장은 끝나고, 되돌리기는 DB 를 건드리지 않는다.
import test, { before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startLab } from './helper.js';
import { main, ids } from './approvals-helper.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
let lab, id, P, R, kim, jung, apps, board;
const row = async (sql, p) => (await lab.sql(sql, p))[0];
const posts = async () => Number((await row('SELECT count(*) AS n FROM posts')).n);
const write = async (title) => { await kim.get(`/boards/${board}/new`); return kim.post(`/boards/${board}/posts`, { title, body: '내용' }); };
const folder = (name, { drop, add } = {}) => { const d = path.join(apps, name); fs.mkdirSync(path.join(d, 'migrations'), { recursive: true }); fs.writeFileSync(path.join(d, 'package.json'), JSON.stringify({ version: name.slice(1) })); for (const f of fs.readdirSync(path.join(ROOT, 'migrations'))) if (f !== drop) fs.copyFileSync(path.join(ROOT, 'migrations', f), path.join(d, 'migrations', f)); if (add) fs.writeFileSync(path.join(d, 'migrations', add), 'SELECT 1;'); return d; };
const cur = () => path.basename(fs.realpathSync(path.join(apps, 'current')));
const last = () => fs.readdirSync(path.join(ROOT, 'migrations')).filter((f) => f.endsWith('.sql')).sort().at(-1);
const rel = (name, over = {}) => R.release({ appsDir: apps, folder: path.join(apps, name), databaseUrl: process.env.DATABASE_URL, backupFn: async () => ({ status: 'ok' }), healthFn: async () => true, ...over });

before(async () => {
  lab = await startLab(); id = await ids(lab); [kim, jung] = await Promise.all(['kim', 'jung'].map((u) => lab.as(u)));
  P = await import('../src/pause.js'); R = await import('../scripts/release.js'); board = (await row('SELECT id FROM boards WHERE department_id = $1', [id.sales])).id;
});
after(async () => { try { await P?.resume(lab.pool); } finally { await lab?.stop(); } });
beforeEach(async () => { await P.resume(lab.pool); apps = fs.mkdtempSync(path.join(os.tmpdir(), 'office-lab-apps-')); folder('v1'); fs.symlinkSync(path.join(apps, 'v1'), path.join(apps, 'current')); });

test('핵심: 멈춘 동안 저장은 안 되고, 보는 것은 된다. 열면 다시 된다', async () => {
  const n = await posts(); await kim.get(`/boards/${board}/new`); await P.pause(lab.pool, { reason: '새 버전을 올립니다' });
  const r = await kim.post(`/boards/${board}/posts`, { title: '멈춘 동안', body: '내용' }); assert.equal(r.status, 503); assert.match(r.text, /저장되지 않았습니다/); assert.equal(await posts(), n);
  const g = await kim.get('/boards'); assert.equal(g.status, 200); assert.match(g.text, /data-paused/); assert.match(g.text, /새 버전을 올립니다/);
  const c = await lab.as('lee'); assert.equal((await c.get('/boards')).status, 200);
  await P.resume(lab.pool); assert.equal((await write('다시 됨')).status, 302); assert.doesNotMatch((await kim.get('/boards')).text, /data-paused/);
});

const until = async (f, what) => { for (let i = 0; i < 100; i += 1) { if (await f()) return; await new Promise((ok) => setTimeout(ok, 100)); } throw new Error(what); };
// posts 를 잠가 저장 하나를 붙잡아 둔다. 저장이 정말 posts 를 기다릴 때까지 본다. 끝나면 언제나 푼다.
async function holding(title, f) {
  const hold = await lab.pool.connect(); let saving;
  try {
    await hold.query('BEGIN'); await hold.query('LOCK TABLE posts IN ACCESS EXCLUSIVE MODE'); saving = kim.post(`/boards/${board}/posts`, { title, body: '내용' });
    await until(async () => (await hold.query(`SELECT 1 FROM pg_locks WHERE relation = 'posts'::regclass AND NOT granted`)).rowCount > 0, '저장이 시작되지 않는다');
    await f(async () => { await hold.query('COMMIT'); return saving; });
  } finally { await hold.query('ROLLBACK').catch(() => {}); hold.release(); await saving?.catch?.(() => {}); }
}

test('핵심: 하던 저장이 끝난 뒤에야 멈춘다', async () => {
  await kim.get(`/boards/${board}/new`);
  await holding('하던 저장', async (finish) => {
    let done = false; const p = P.pause(lab.pool, { reason: '올리기', waitMs: 15000 }).then(() => { done = true; }); await new Promise((ok) => setTimeout(ok, 700)); assert.equal(done, false);
    assert.equal((await finish()).status, 302); await p;
  });
  assert.equal(await P.isPaused(lab.pool), true); assert.ok(await row(`SELECT 1 AS x FROM posts WHERE title = '하던 저장'`));
});

test('경계: 기다려도 안 끝나면 멈춤을 도로 푼다', async () => {
  await kim.get(`/boards/${board}/new`);
  await holding('오래 걸림', async (finish) => { await assert.rejects(P.pause(lab.pool, { reason: '올리기', waitMs: 500 })); assert.equal((await finish()).status, 302); });
  assert.equal(await P.isPaused(lab.pool), false);
});

test('핵심: 멈춤 → 백업 → 확인이 다 돼야 새 버전으로 바뀐다', async () => {
  folder('v2'); let r = await rel('v2'); assert.equal(r.ok, false); assert.equal(cur(), 'v1');
  await P.pause(lab.pool, { reason: '올리기' });
  r = await rel('v2', { backupFn: async () => ({ status: 'failed', reason: '공간 부족' }) }); assert.equal(r.ok, false); assert.equal(cur(), 'v1');
  r = await rel('v2', { healthFn: async () => false }); assert.equal(r.ok, false); assert.equal(cur(), 'v1');
  r = await rel('v2'); assert.equal(r.ok, true); assert.equal(cur(), 'v2'); assert.equal(await P.isPaused(lab.pool), true);
});

test('핵심: 되돌리면 코드만 바뀌고, 방금 입력한 것은 그대로다', async () => {
  folder('v2'); await P.pause(lab.pool, { reason: '올리기' }); await rel('v2'); await P.resume(lab.pool); await write('올린 뒤에 쓴 글'); const n = await posts();
  const r = await R.rollback({ appsDir: apps, databaseUrl: process.env.DATABASE_URL }); assert.equal(r.ok, true); assert.equal(cur(), 'v1'); assert.equal(await posts(), n); assert.ok(await row(`SELECT 1 AS x FROM posts WHERE title = '올린 뒤에 쓴 글'`));
});

test('거부: 앞 버전과 DB 의 migration 이 다르면 되돌리지 않고, 무엇이 다른지 알린다', async () => {
  folder('v2'); fs.rmSync(path.join(apps, 'v1', 'migrations', last())); await P.pause(lab.pool, { reason: '올리기' }); await rel('v2');
  const r = await R.rollback({ appsDir: apps, databaseUrl: process.env.DATABASE_URL }); assert.equal(r.ok, false); assert.ok(r.reason.includes(last())); assert.equal(cur(), 'v2');
});

test('정상: /healthz 는 버전만 알리고, 운영 화면은 운영 담당만', async () => {
  const r = await fetch(`${lab.base}/healthz`); assert.equal(r.status, 200); assert.deepEqual(Object.keys(await r.json()).sort(), ['ok', 'version']);
  assert.equal((await jung.get('/ops/releases')).status, 200); assert.match(main((await jung.get('/ops/releases')).text), /지금 버전/); assert.equal((await kim.get('/ops/releases')).status, 404);
});
