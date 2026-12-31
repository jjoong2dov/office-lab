// 57편 확인: 홈은 원래 화면과 같은 것을 보여 주고, 한 종류를 못 불러와도 나머지는 보인다.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startLab } from './helper.js';
import { main, ids, submitDoc, act as decide, docId } from './approvals-helper.js';

let lab, id, C, T;
const row = async (sql, p) => (await lab.sql(sql, p))[0];
const day = async (n) => (await row(`SELECT to_char((now() AT TIME ZONE 'Asia/Seoul')::date + $1::int, 'YYYY-MM-DD') AS d`, [n])).d;
const home = async (who) => { const r = await C[who].get('/'); return { status: r.status, t: main(r.text), all: r.text }; };
const todos = (t) => [...t.matchAll(/data-todo="([\w-]+)"/g)].map((m) => m[1]);
const count = (t) => Number(t.match(/data-todos="(\d+)"/)?.[1]);
const task = async (from, to, n, title) => { await C[from].get('/tasks/new'); const r = await C[from].post('/tasks', { assignee: String(id[to]), title, body: '부탁합니다', due_on: await day(n) }); return Number(r.location.match(/\d+/)[0]); };
let doc, a, b, post;

before(async () => {
  lab = await startLab(); id = await ids(lab); C = {}; T = await import('../src/todos.js');
  await Promise.all(['kim', 'lee', 'seo', 'jung', 'choi', 'moon', 'park'].map(async (u) => { C[u] = await lab.as(u); }));
  doc = docId((await submitDoc(C.lee, undefined, { title: '토너 구매', approver_ids: String(id.seo) })).location);
  a = await task('jung', 'seo', 4, '화면 문구 확인'); b = await task('jung', 'seo', 0, '전시 사진 고르기');
  post = Number((await row(`SELECT p.id FROM posts p JOIN boards b ON b.id = p.board_id WHERE b.department_id IS NULL AND p.author_id = $1 LIMIT 1`, [id.choi])).id); await C.choi.get('/boards'); assert.equal((await C.choi.post(`/posts/${post}/notice`)).status, 302);
  const nb = (await row(`SELECT id FROM assets WHERE code = 'NB-01'`)).id; await lab.sql(`INSERT INTO asset_loans(asset_id, user_id, from_on, due_on) VALUES ($1, $2, $3::date, $4::date)`, [nb, id.seo, await day(-5), await day(-1)]);
  await lab.sql(`UPDATE asset_loans SET status = 'out', handed_by = $2, handed_at = now() WHERE asset_id = $1 AND status = 'booked'`, [nb, id.moon]);   // 55편 규칙: 대여는 예약으로 시작한다
});
after(async () => { await lab.stop(); });

test('핵심: 결재·업무 요청·공지·비품에서 내가 할 일만, 늦은 것부터', async () => {
  const { t } = await home('seo'); const l = todos(t); assert.equal(count(t), l.length);
  assert.match(l[0], /^asset-/); assert.equal(l[1], `task-${b}`); assert.equal(l[2], `task-${a}`); assert.ok(l.includes(`approval-${doc}`)); assert.ok(l.includes(`notice-${post}`)); assert.match(t, /data-todo="asset-\d+"[^>]*data-late="1"/);
  assert.ok(!todos((await home('lee')).t).includes(`approval-${doc}`));
});

test('핵심: 홈의 건수는 원래 화면의 건수와 같다', async () => {
  for (const who of ['seo', 'kim', 'park', 'moon']) { const h = (await home(who)).t; const n = (k) => Number(h.match(/data-counts="([^"]*)"/)?.[1].match(new RegExp(`${k}:(\\d+)`))?.[1]);
    const box = main((await C[who].get('/approvals?box=todo')).text); assert.equal(n('approval'), new Set([...box.matchAll(/href="\/approvals\/(\d+)"/g)].map((m) => m[1])).size, who);
    assert.equal(n('task'), [...main((await C[who].get('/tasks?box=turn')).text).matchAll(/data-task="/g)].length, who); }
});

test('핵심: 일을 끝내면 목록에서 저절로 빠진다', async () => {
  assert.equal((await decide(C.seo, `/approvals/${doc}`, 'approve', { note: '' })).status, 302); await C.seo.get(`/tasks/${b}`); await C.seo.post(`/tasks/${b}/accept`); assert.ok(todos((await home('seo')).t).includes(`task-${b}`), '받기만 한 일은 아직 내 차례');
  await C.seo.get(`/tasks/${b}`); await C.seo.post(`/tasks/${b}/ask`, { note: '몇 장인가요?' }); await C.seo.get(`/posts/${post}`); await C.seo.post(`/posts/${post}/notice/ack`, { version: '1' });
  const l = todos((await home('seo')).t); for (const x of [`approval-${doc}`, `task-${b}`, `notice-${post}`]) assert.ok(!l.includes(x), x); assert.ok(todos((await home('jung')).t).includes(`task-${b}`), '물어본 일은 부탁한 사람에게');
});

test('경계: 보안 문서는 제목이 나오지 않는다', async () => {
  const f = await submitDoc(C.lee, undefined, { title: '연봉 협의 자료', approver_ids: String(id.seo), security_level: 'confidential' }); assert.equal(f.status, 302);
  const { t } = await home('seo'); assert.ok(todos(t).includes(`approval-${docId(f.location)}`)); assert.doesNotMatch(t, /연봉 협의/); assert.match(t, /보안 문서/);
});

test('핵심: 한 종류를 못 불러와도 나머지는 보이고, 0건이라고 하지 않는다', async () => {
  await lab.sql('ALTER TABLE tasks RENAME TO tasks_away');
  try { const r = await home('seo'); assert.equal(r.status, 200); assert.match(r.t, /data-failed="task"/); assert.match(r.t, /불러오지 못했습니다/); assert.ok(todos(r.t).some((x) => x.startsWith('asset-'))); assert.doesNotMatch(r.all, /tasks_away|does not exist|relation/);
    const m = await home('moon'); assert.doesNotMatch(m.t, /지금 할 일이 없습니다/); assert.equal((await C.seo.get('/boards')).status, 200, '메뉴의 숫자를 못 세도 다른 화면은 열린다');
  } finally { await lab.sql('ALTER TABLE tasks_away RENAME TO tasks'); }
  assert.doesNotMatch((await home('seo')).t, /data-failed/);
});

test('경계: 오래 걸리는 종류는 기다리지 않는다', async () => {
  const slow = { kind: 'slow', label: '느린 것', href: '/', load: () => new Promise((ok) => setTimeout(() => ok([]), 3000)) }; const s = Date.now();
  const r = await T.loadTodos(lab.pool, { id: id.kim, departmentId: id.sales, roles: [] }, { sources: [slow, ...T.SOURCES.filter((x) => x.kind === 'notice')], timeoutMs: 300 });
  assert.ok(Date.now() - s < 2000); assert.deepEqual(r.failed, ['slow']); assert.ok(r.items.some((x) => x.kind === 'notice' || String(x.href).includes('/posts/')));
  const stuck = { kind: 'stuck', label: '멈춘 것', href: '/', load: (db) => db.query('SELECT pg_sleep(20)').then(() => []) };
  const many = await Promise.all(Array.from({ length: 12 }, () => T.loadTodos(lab.pool, { id: id.kim, departmentId: id.sales, roles: [] }, { sources: [stuck], timeoutMs: 300 }))); assert.ok(many.every((x) => x.failed.includes('stuck')));
  await new Promise((ok) => setTimeout(ok, 1500)); const busy = await lab.sql(`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND state = 'active' AND query LIKE '%pg_sleep(20)%' AND pid <> pg_backend_pid()`); assert.equal(busy[0].n, 0, 'DB 에서도 멈춰야 한다');
});

test('경계: 순서는 늦음, 오늘, 앞으로, 기한 없음은 오래된 것부터', async () => {
  const mk = (id2, due, since) => ({ id: id2, due, since }); const out = T.sortTodos([mk(1, null, '2027-01-03T00:00:00Z'), mk(2, '2027-01-20', '2027-01-01T00:00:00Z'), mk(3, null, '2027-01-01T00:00:00Z'), mk(4, '2027-01-05', '2027-01-01T00:00:00Z'), mk(5, '2027-01-10', '2027-01-01T00:00:00Z')], '2027-01-10');
  assert.deepEqual(out.map((x) => x.id), [4, 5, 2, 3, 1]);
});

test('경계: 20줄을 넘으면 나머지는 수로, 할 일이 없으면 무엇을 모으는지', async () => {
  for (let i = 0; i < 23; i++) await lab.sql(`WITH t AS (INSERT INTO tasks(title, body, requester_id, assignee_id, due_on, status) VALUES ($1, '본문', $2, $3, current_date + 9, 'waiting') RETURNING id) INSERT INTO task_events(task_id, actor_id, kind) SELECT id, $2, 'create' FROM t`, [`많은 일 ${i}`, id.jung, id.park]);
  const p = await home('park'); assert.equal(todos(p.t).length, 20); assert.match(p.t, /그 밖에 \d+건/); assert.ok(count(p.t) >= 23);
  await C.choi.get('/'); const c = await home('choi'); if (!todos(c.t).length) assert.match(c.t, /지금 할 일이 없습니다/); assert.match(c.t, /모든 할 일이 아닙니다/); assert.match(c.t, /소속 이력/);
});
