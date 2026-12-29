// 실제로 쓰기 전 확인: 연습용 DB 가 아니면 지우거나 넣지 않는다. 시스템 관리자는 자기 자신을 옮기지 못한다.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { startLab } from './helper.js';
import { reset } from '../scripts/reset.js';
import { seed } from '../scripts/seed.js';

const root = fileURLToPath(new URL('..', import.meta.url));
let lab, practice, salesBoard, id;
const made = [];

before(async () => {
  lab = await startLab();
  practice = process.env.PRACTICE_DB;
  const one = async (sql, v) => (await lab.sql(sql, [v]))[0].id;
  salesBoard = await one(`SELECT b.id FROM boards b JOIN departments d ON d.id = b.department_id WHERE d.name = $1`, '영업팀');
  id = {
    choi: await one('SELECT id FROM users WHERE username = $1', 'choi'),
    lee: await one('SELECT id FROM users WHERE username = $1', 'lee'),
    sales: await one('SELECT id FROM departments WHERE name = $1', '영업팀'),
    dev: await one('SELECT id FROM departments WHERE name = $1', '개발팀'),
  };
});
after(async () => {
  for (const name of made) await lab.sql(`DROP DATABASE IF EXISTS "${name}"`);
  await lab.stop();
});

async function withDb(url, fn) {
  const p = new pg.Pool({ connectionString: url, max: 1 });
  try { return await fn(p); } finally { await p.end(); }
}
// 지워졌는지 알 수 있게 표 하나만 든 DB 를 새로 만든다.
async function markedDb(tag) {
  const name = `${practice}_${tag}_${crypto.randomBytes(4).toString('hex')}`;
  await lab.sql(`CREATE DATABASE "${name}"`);
  made.push(name);
  const u = new URL(process.env.DATABASE_URL);
  u.pathname = `/${name}`;
  await withDb(u.toString(), (p) => p.query('CREATE TABLE keep_me AS SELECT 1 AS n'));
  return { name, url: u.toString() };
}
const tables = (url) => withDb(url, async (p) => (await p.query(
  `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY 1`)).rows.map((r) => r.table_name));
// PRACTICE_DB 를 빈 글자로 주면 .env 의 값으로 채워지지 않는다 (없는 것과 같다).
const runScript = (file, env) => {
  const r = spawnSync(process.execPath, [`scripts/${file}`], { cwd: root, env: { ...process.env, ...env }, encoding: 'utf8' });
  return { code: r.status, out: r.stdout + r.stderr };
};
async function withPractice(value, fn) {
  const old = process.env.PRACTICE_DB;
  if (value === undefined) delete process.env.PRACTICE_DB; else process.env.PRACTICE_DB = value;
  try { return await fn(); } finally { process.env.PRACTICE_DB = old; }
}

test('거부: 다른 DB 에 연결돼 있으면 reset·seed·check 가 멈추고, 연결된 DB 이름을 알려 준다', async () => {
  const other = await markedDb('other');
  for (const file of ['reset.js', 'seed.js', 'practice-db.js']) {
    const r = runScript(file, { DATABASE_URL: other.url });
    assert.equal(r.code, 1, file);
    assert.ok(r.out.includes(other.name), `${file}: ${r.out}`);
    assert.deepEqual(await tables(other.url), ['keep_me'], file);
  }
});

test('거부: PRACTICE_DB 가 없으면 연습용 DB 라도 멈추고 아무것도 바뀌지 않는다', async () => {
  await lab.sql(`INSERT INTO departments(name) VALUES ('지워지면 안 되는 부서')`);
  const count = async () => (await lab.sql(
    `SELECT (SELECT count(*) FROM departments) AS d, (SELECT count(*) FROM users) AS u, (SELECT count(*) FROM posts) AS p`))[0];
  const was = await count();
  for (const file of ['reset.js', 'seed.js', 'practice-db.js']) {
    const r = runScript(file, { PRACTICE_DB: '' });
    assert.equal(r.code, 1, file);
    assert.ok(r.out.includes(practice), `${file}: ${r.out}`);
  }
  await withPractice(undefined, async () => {
    await assert.rejects(reset(lab.pool), /멈췄습니다/);
    await assert.rejects(seed(lab.pool), /멈췄습니다/);
  });
  assert.deepEqual(await count(), was);
});

test('경계: 이름의 앞부분만 같거나 대소문자가 다르면 멈춘다', async () => {
  for (const value of [practice.slice(0, -1), practice.toUpperCase(), `${practice}x`]) {
    await withPractice(value, () => assert.rejects(reset(lab.pool), /멈췄습니다/, value));
  }
});

test('거부: 확인 스크립트를 하나만 직접 돌려도 다른 DB 에서는 시작하지 않는다', async () => {
  const other = await markedDb('direct');
  await assert.rejects(startLab({ databaseUrl: other.url }), /멈췄습니다/);
  await assert.rejects(startLab({ databaseUrl: other.url, keep: true }), /멈췄습니다/);
  assert.deepEqual(await tables(other.url), ['keep_me']);
  const { scripts } = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.match(scripts.check, /^node scripts\/practice-db\.js && /, 'npm run check 는 DB 확인부터 한다');
});

test('정상: 이름이 같은 DB 와 <DB 이름>_restore_ 로 시작하는 DB 에서는 돈다', async () => {
  assert.equal(runScript('practice-db.js', {}).code, 0);
  const copy = await markedDb('restore');
  const r = runScript('reset.js', { DATABASE_URL: copy.url });
  assert.equal(r.code, 0, r.out);
  const now = await tables(copy.url);
  assert.ok(!now.includes('keep_me') && now.includes('users'));
});

test('핵심: 시스템 관리자가 자기를 옮기면 403, 소속도 게시판도 그대로고 denied 로 남는다', async () => {
  const choi = await lab.as('choi');
  const state = async () => ({
    user: await lab.sql('SELECT department_id, title FROM users WHERE id = $1', [id.choi]),
    history: await lab.sql('SELECT * FROM org_assignments WHERE user_id = $1 ORDER BY id', [id.choi]),
  });
  const events = () => lab.sql(
    `SELECT resource_type, resource_id, result FROM audit_events
      WHERE action = 'user.transfer' AND actor_id = $1 ORDER BY id`, [id.choi]);
  const was = await state();
  assert.equal((await choi.get(`/boards/${salesBoard}`)).status, 404);
  const page = await choi.get(`/admin/users/${id.choi}`);
  assert.doesNotMatch(page.text, new RegExp(`action="/admin/users/${id.choi}/transfer"`));

  // 앞에 0 을 붙인 주소로도 돌아갈 수 없다
  for (const path of [`/admin/users/${id.choi}/transfer`, `/admin/users/0${id.choi}/transfer`]) {
    const n = (await events()).length;
    assert.equal((await choi.post(path, { department_id: String(id.sales), title: '과장' })).status, 403, path);
    const list = await events();
    assert.equal(list.length, n + 1, path);
    const e = list.at(-1);
    assert.equal(e.result, 'denied');
    assert.equal(e.resource_type, 'user');
    assert.equal(Number(e.resource_id), Number(id.choi));
  }
  assert.deepEqual(await state(), was);
  assert.equal((await choi.get(`/boards/${salesBoard}`)).status, 404);
});

test('정상: 다른 직원은 그대로 옮긴다', async () => {
  const choi = await lab.as('choi');
  assert.match((await choi.get(`/admin/users/${id.lee}`)).text, new RegExp(`action="/admin/users/${id.lee}/transfer"`));
  const res = await choi.post(`/admin/users/${id.lee}/transfer`, { department_id: String(id.dev), title: '' });
  assert.equal(res.status, 302);
  assert.equal(String((await lab.sql('SELECT department_id FROM users WHERE id = $1', [id.lee]))[0].department_id), String(id.dev));
});
