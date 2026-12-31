// 62편 확인: 다 만들고 확인한 것만 성공이고, 실패한 날은 옛것을 지우지 않고, 마지막 성공이 따로 보인다.
import test, { before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startLab } from './helper.js';
import { main, ids } from './approvals-helper.js';
import { backup } from '../scripts/backup.js';

let lab, id, D, S, out, jung, url;
const row = async (sql, p) => (await lab.sql(sql, p))[0];
const daily = (over = {}) => D.runDaily({ databaseUrl: url, filesDir: lab.filesDir, outDir: out, ...over });
const dirs = () => fs.readdirSync(out).filter((f) => fs.statSync(path.join(out, f)).isDirectory()).sort();
const open = async () => main((await jung.get('/ops/backups')).text);
const box = (t, k) => t.match(new RegExp(`<dl[^>]*data-last="${k}"[^>]*>([\\s\\S]*?)</dl>`))?.[1] ?? '';

before(async () => {
  out = fs.mkdtempSync(path.join(os.tmpdir(), 'office-lab-daily-')); process.env.BACKUP_DIR = out;
  lab = await startLab(); id = await ids(lab); url = process.env.DATABASE_URL; D = await import('../scripts/backup-daily.js'); S = await import('../src/backup-status.js'); jung = await lab.as('jung');
});
after(async () => { await lab.stop(); fs.rmSync(out, { recursive: true, force: true }); delete process.env.BACKUP_DIR; });
beforeEach(async () => { await lab.sql('DELETE FROM backup_runs'); fs.rmSync(out, { recursive: true, force: true }); fs.mkdirSync(out); });

test('핵심: 한 번 돌리면 한 벌이 생기고, 화면에 마지막 성공이 나온다', async () => {
  let t = await open(); assert.match(box(t, 'ok'), /없음/); assert.match(t, /data-late/);
  const r = await daily(); assert.equal(r.status, 'ok'); assert.equal(dirs().length, 1);
  assert.ok(fs.existsSync(path.join(out, dirs()[0], 'manifest.json')));
  t = await open(); assert.doesNotMatch(box(t, 'ok'), /없음/); assert.doesNotMatch(t, /data-late/); assert.match(box(t, 'restore'), /없음/); assert.ok(!t.includes(out));
});

test('핵심: 실패하면 성공으로 적지 않고, 앞의 것을 지우지 않는다', async () => {
  await daily(); const had = dirs();
  const r = await daily({ keep: 1, backupFn: async () => { const e = new Error('no space left postgres://u:secretpw@h/x'); e.code = 'ENOSPC'; throw e; } });
  assert.equal(r.status, 'failed'); assert.equal(r.reason, '공간 부족'); assert.deepEqual(dirs(), had);
  const t = await open(); assert.match(box(t, 'fail'), /공간 부족/); assert.doesNotMatch(box(t, 'ok'), /없음/); assert.ok(!t.includes('secretpw'));
  assert.ok(!fs.readFileSync(path.join(out, 'last-run.json'), 'utf8').includes('secretpw'));
});

test('핵심: 만든 묶음이 목록표와 다르면 실패다', async () => {
  const r = await daily({ backupFn: async (o) => { const d = await backup(o); fs.appendFileSync(path.join(d, 'db.dump'), 'x'); return d; } });
  assert.equal(r.status, 'failed'); assert.equal(r.reason, '확인에서 다름'); assert.match(box(await open(), 'ok'), /없음/);
});

test('경계: 새것 일곱 벌만 남기고, 손으로 만든 것과 모르는 폴더는 그대로다', async () => {
  const hand = await backup({ databaseUrl: url, filesDir: lab.filesDir, outDir: out }); fs.mkdirSync(path.join(out, '메모'));
  const made = []; for (let i = 0; i < 4; i += 1) made.push((await daily({ keep: 2 })).folder);
  const left = dirs(); assert.ok(left.includes(path.basename(hand)) && left.includes('메모')); assert.equal(left.length, 4);
  assert.ok(left.includes(path.basename(made[3])) && left.includes(path.basename(made[2])) && !left.includes(path.basename(made[0])));
});

test('경계: 동시에 둘이 돌면 하나는 건너뛴다. 건너뛴 것은 성공이 아니다', async () => {
  let go; const gate = new Promise((ok) => { go = ok; }); let began; const on = new Promise((ok) => { began = ok; });
  const soon = (p, what) => Promise.race([p, new Promise((_, no) => { setTimeout(() => no(new Error(`${what}: 너무 오래`)), 15000).unref(); })]);
  const a = daily({ backupFn: async (o) => { began(); await gate; return backup(o); } });
  try { await soon(on, '첫째가 시작되지 않는다'); assert.equal((await soon(daily(), '둘째가 기다린다')).status, 'skipped'); } finally { go(); }
  assert.equal((await a).status, 'ok'); assert.equal(dirs().length, 1);
});

test('경계: 도는 중에 꺼진 것은 다음에 중간에 멈춤이 된다', async () => {
  const { id: n } = await row(`INSERT INTO backup_runs(started_at, status) VALUES (now() - interval '1 day', 'running') RETURNING id`);
  assert.match(await open(), /중간에 멈춤/); await daily(); assert.equal((await row('SELECT status FROM backup_runs WHERE id = $1', [n])).status, 'cut');
});

test('핵심: 명령으로 돌려 DB 에 연결하지 못해도, 종료 코드 1 이고 접속 주소를 쓰지 않는다', async () => {
  const { spawnSync } = await import('node:child_process'); const r = spawnSync(process.execPath, ['scripts/backup-daily.js'], { env: { ...process.env, DATABASE_URL: 'postgres://u:secretpw@127.0.0.1:9/x', BACKUP_DIR: out }, encoding: 'utf8', timeout: 30000 });
  assert.equal(r.status, 1); assert.ok(!(r.stdout + r.stderr).includes('secretpw')); assert.match(box(await open(), 'fail'), /DB 에 연결하지 못함/);
  assert.equal((await daily()).status, 'ok'); assert.match(box(await open(), 'fail'), /DB 에 연결하지 못함/);
});

test('경계: 24시간이 지나면 늦은 것이다', () => {
  const now = new Date('2027-06-18T09:00:00+09:00'); const h = (n) => new Date(now.getTime() - n * 3600e3);
  assert.equal(S.isLate(null, now), true); assert.equal(S.isLate(h(S.LATE_HOURS - 0.1), now), false); assert.equal(S.isLate(h(S.LATE_HOURS + 0.1), now), true);
});

test('거부: 운영 담당만 본다. 시스템 관리자도 404', async () => {
  const [choi, lee] = [await lab.as('choi'), await lab.as('lee')];
  for (const w of [choi, lee]) assert.equal((await w.get('/ops/backups')).status, 404);
  const { SKIP_TABLES } = await import('../scripts/backup-common.js'); assert.ok(SKIP_TABLES.includes('backup_runs') && SKIP_TABLES.includes('restore_checks'));
});
void id;
