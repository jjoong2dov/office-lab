// 52편 확인: 물어볼 말을 적어야 차례가 넘어가고, 답을 적으면 돌아온다.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startLab } from './helper.js';
import { main, ids } from './approvals-helper.js';

let lab, id, kim, jung, seo, choi, turnOf;
const row = async (sql, p) => (await lab.sql(sql, p))[0];
const day = async (n) => (await row(`SELECT to_char((now() AT TIME ZONE 'Asia/Seoul')::date + $1::int, 'YYYY-MM-DD') AS d`, [n])).d;
const make = async (who, to, n = 5, f = {}) => { await who.get('/tasks/new'); const r = await who.post('/tasks', { assignee: String(id[to]), title: '제품 사진 3장', body: '제안서에 넣을 사진이 필요합니다.', due_on: await day(n), ...f }); return { ...r, no: Number(r.location?.match(/\d+/)?.[0]) }; };
const act = async (who, no, what, f = {}) => { await who.get(`/tasks/${no}`); return who.post(`/tasks/${no}/${what}`, f); };
const task = (no) => row(`SELECT id, status, requester_id::int, assignee_id::int, to_char(due_on, 'YYYY-MM-DD') AS due FROM tasks WHERE id = $1`, [no]);
const turn = async (who, no) => main((await who.get(`/tasks/${no}`)).text).match(/data-turn="(\w+)"/)?.[1];
const line = async (who, box, no) => main((await who.get(`/tasks?box=${box}`)).text).match(new RegExp(`<tr[^>]*data-task="${no}"[^>]*>`))?.[0] || '';

before(async () => {
  lab = await startLab(); id = await ids(lab); ({ turnOf } = await import('../src/tasks.js'));
  [kim, jung, seo, choi] = await Promise.all(['kim', 'jung', 'seo', 'choi'].map((u) => lab.as(u)));
});
after(async () => { await lab.stop(); });

test('핵심: 부탁하면 맡은 사람 차례, 물어보면 부탁한 사람 차례, 답하면 다시 맡은 사람 차례', async () => {
  const { status, no } = await make(kim, 'jung'); assert.equal(status, 302);
  assert.equal(await turn(jung, no), 'me'); assert.equal(await turn(kim, no), 'other');
  assert.equal((await act(jung, no, 'accept')).status, 302);
  assert.equal((await act(jung, no, 'ask', { note: ' ' })).status, 400); assert.equal((await task(no)).status, 'doing', '물어볼 말이 없으면 넘어가지 않는다');
  assert.equal((await act(jung, no, 'ask', { note: '앞면만 있으면 되나요?' })).status, 302);
  assert.equal(turnOf(await task(no)), id.kim); assert.equal(await turn(kim, no), 'me');
  assert.match(await line(kim, 'turn', no), /data-turn="me"/); assert.equal(await line(jung, 'turn', no), '');
  assert.equal((await act(kim, no, 'answer', { note: '' })).status, 400);
  assert.equal((await act(kim, no, 'answer', { note: '앞면과 옆면이요' })).status, 302);
  assert.equal((await task(no)).status, 'doing'); assert.equal(await turn(jung, no), 'me');
  const t = main((await jung.get(`/tasks/${no}`)).text); assert.match(t, /앞면만 있으면 되나요/); assert.match(t, /앞면과 옆면이요/);
});

test('핵심: 기한은 까닭과 함께 바뀌고, 부탁한 사람에게 새 소식으로 보인다', async () => {
  const { no } = await make(kim, 'jung', 3); await act(jung, no, 'accept'); await kim.get(`/tasks/${no}`);
  const [a, b] = [await day(3), await day(6)];
  assert.equal((await act(jung, no, 'due', { due_on: b, note: '' })).status, 400); assert.equal((await task(no)).due, a);
  assert.equal((await act(jung, no, 'due', { due_on: b, note: '촬영 장비가 목요일에 들어옵니다' })).status, 302); assert.equal((await task(no)).due, b);
  assert.match(await line(kim, 'asked', no), /data-news="1"/);
  const t = main((await kim.get(`/tasks/${no}`)).text); assert.match(t, new RegExp(`data-due="${b}"`)); assert.match(t, /촬영 장비가 목요일/); assert.match(t, /data-event="due"/);
  assert.match(await line(kim, 'asked', no), /data-news="0"/); assert.doesNotMatch(await line(jung, 'mine', no), /data-news="1"/);
  assert.equal((await act(kim, no, 'due', { due_on: a, note: '빨리' })).status, 403);
  assert.equal((await act(jung, no, 'due', { due_on: b, note: '같은 날' })).status, 400);
});

test('핵심: 끝난 일은 한 줄을 남기고, 7일 안에 다시 부탁할 수 있다', async () => {
  const { no } = await make(kim, 'jung'); await act(jung, no, 'accept');
  assert.equal((await act(jung, no, 'done', { note: '' })).status, 400); assert.equal((await act(kim, no, 'done', { note: '끝' })).status, 403);
  assert.equal((await act(jung, no, 'done', { note: '개발팀 게시판에 올렸습니다' })).status, 302);
  assert.equal(turnOf(await task(no)), null); assert.equal(await line(jung, 'turn', no), ''); assert.notEqual(await line(kim, 'closed', no), '');
  assert.equal((await act(kim, no, 'reopen', { due_on: await day(4), note: '옆면이 빠졌습니다' })).status, 302);
  assert.deepEqual([(await task(no)).status, (await task(no)).due], ['doing', await day(4)]);
  await act(jung, no, 'done', { note: '다 올렸습니다' }); await lab.sql(`UPDATE tasks SET closed_at = now() - interval '8 days' WHERE id = $1`, [no]);
  assert.equal((await act(kim, no, 'reopen', { due_on: await day(4), note: '또' })).status, 409);
});

test('경계: 돌려보내기는 받기 전에만, 취소는 부탁한 사람만', async () => {
  const a = await make(kim, 'jung'); assert.equal((await act(jung, a.no, 'return', { note: '' })).status, 400);
  assert.equal((await act(jung, a.no, 'return', { note: '사진은 외부 업체가 찍습니다' })).status, 302); assert.equal((await task(a.no)).status, 'cancelled');
  assert.match(main((await kim.get(`/tasks/${a.no}`)).text), /외부 업체/);
  const b = await make(kim, 'jung'); await act(jung, b.no, 'accept');
  assert.equal((await act(jung, b.no, 'return', { note: '못 합니다' })).status, 409); assert.equal((await act(jung, b.no, 'cancel')).status, 403);
  assert.equal((await act(kim, b.no, 'cancel')).status, 302); assert.equal((await act(jung, b.no, 'done', { note: '끝' })).status, 409);
});

test('경계: 동시에 끝내고 취소해도 하나만 된다', async () => {
  const { no } = await make(kim, 'jung'); await act(jung, no, 'accept'); await kim.get(`/tasks/${no}`); await jung.get(`/tasks/${no}`);
  const r = await Promise.all([kim.post(`/tasks/${no}/cancel`), jung.post(`/tasks/${no}/done`, { note: '끝' }), jung.post(`/tasks/${no}/done`, { note: '끝' })]);
  assert.deepEqual(r.map((x) => x.status).sort(), [302, 409, 409]);
  assert.equal((await lab.sql(`SELECT 1 FROM task_events WHERE task_id = $1 AND kind IN ('done','cancel')`, [no])).length, 1);
});

test('거부: 두 사람이 아니면 부서장도 시스템 관리자도 404', async () => {
  const { no } = await make(kim, 'jung');
  for (const who of [seo, choi]) { assert.equal((await who.get(`/tasks/${no}`)).status, 404); assert.equal((await act(who, no, 'accept')).status, 404); for (const box of ['turn', 'mine', 'asked', 'closed']) assert.equal(await line(who, box, no), ''); }
});

test('거부: 자기에게, 퇴사한 사람에게, 지난 날짜로는 부탁할 수 없다', async () => {
  assert.equal((await make(kim, 'kim')).status, 400); assert.equal((await make(kim, 'jung', -1)).status, 400); assert.equal((await make(kim, 'jung', 400)).status, 400);
  const { offboardUser } = await import('../src/org.js'); await offboardUser(lab.pool, { userId: id.moon }); assert.equal((await make(kim, 'moon')).status, 400);
  const r = await make(kim, 'jung', 3, { title: '', body: '되돌려 줄 글' }); assert.equal(r.status, 400); assert.match(r.text, /되돌려 줄 글/);
});

test('경계: 늦은 것이 표시되고, 메뉴에는 내 차례 수만', async () => {
  const { no } = await make(seo, 'choi', 0); await lab.sql(`UPDATE tasks SET due_on = due_on - 2 WHERE id = $1`, [no]);
  assert.match(await line(choi, 'turn', no), /data-late="1"/); assert.match(main((await choi.get('/tasks')).text), /2일 지남/);
  const menu = async (who) => (await who.get('/boards')).text.match(/href="\/tasks"[^]*?<\/a>/)?.[0] || '';
  assert.match(await menu(choi), /1/); assert.doesNotMatch(await menu(seo), /\d/);
});

test('거부: 이력은 고치거나 지울 수 없고, 기록에 글이 없다', async () => {
  await assert.rejects(lab.sql('DELETE FROM task_events')); await assert.rejects(lab.sql(`UPDATE task_events SET note = 'x'`)); await assert.rejects(lab.sql('DELETE FROM tasks'));
  const ev = await lab.sql(`SELECT action, detail::text AS d FROM audit_events WHERE action LIKE 'task.%'`);
  for (const k of ['create', 'accept', 'ask', 'answer', 'due', 'done', 'reopen', 'return', 'cancel']) assert.ok(ev.some((e) => e.action === `task.${k}`), k);
  assert.ok(ev.every((e) => !/사진|앞면|촬영/.test(e.d)));
});
