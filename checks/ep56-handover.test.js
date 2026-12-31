// 56편 확인: 넘기면 부탁은 새 담당자에게 이어지고, 넘길 사람에게도 본문은 보이지 않는다.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startLab } from './helper.js';
import { main, ids } from './approvals-helper.js';

let lab, id, C;
const row = async (sql, p) => (await lab.sql(sql, p))[0];
const day = async (n) => (await row(`SELECT to_char((now() AT TIME ZONE 'Asia/Seoul')::date + $1::int, 'YYYY-MM-DD') AS d`, [n])).d;
const make = async (who, to, title) => { await C[who].get('/tasks/new'); const r = await C[who].post('/tasks', { assignee: String(id[to]), title, body: '비밀스러운 본문', due_on: await day(5) }); assert.equal(r.status, 302); return Number(r.location.match(/\d+/)[0]); };
const act = async (who, no, what, f = {}) => { await C[who].get(`/tasks/${no}`); return C[who].post(`/tasks/${no}/${what}`, f); };
const page = async (who, u) => { const r = await C[who].get(u ? `/handover?user=${id[u]}` : '/handover'); return { status: r.status, t: main(r.text) }; };
const post = async (who, u, nos, to, note = '사진은 게시판에 있습니다') => { await C[who].get('/tasks'); const b = new URLSearchParams({ _csrf: C[who].csrf, user: String(id[u]), to: to ? String(id[to]) : '', note }); for (const n of nos) b.append('task_ids', String(n));
  const r = await fetch(`${lab.base}/handover`, { method: 'POST', body: b, redirect: 'manual', headers: { cookie: C[who].cookie, 'content-type': 'application/x-www-form-urlencoded' } }); return { status: r.status, text: await r.text() }; };
const task = (no) => row('SELECT status, requester_id::int AS r, assignee_id::int AS a FROM tasks WHERE id = $1', [no]);
let t1, t2, t3;

before(async () => {
  lab = await startLab(); id = await ids(lab); C = {};
  await lab.sql('UPDATE org_assignments SET starts_on = current_date - 60'); await lab.sql('UPDATE department_heads SET starts_on = current_date - 60');
  await Promise.all(['kim', 'lee', 'seo', 'jung', 'park', 'choi', 'yoon', 'han', 'moon'].map(async (u) => { C[u] = await lab.as(u); }));
  t1 = await make('jung', 'lee', '견적 확인'); t2 = await make('han', 'lee', '연락처 정리'); t3 = await make('lee', 'park', '화면 수정'); await act('lee', t1, 'accept'); await act('lee', t1, 'ask', { note: '몇 개인가요?' });
});
after(async () => { await lab.stop(); });

test('핵심: 본인은 언제나, 부서장은 평소에는 볼 수 없다', async () => {
  const { status, t } = await page('lee'); assert.equal(status, 200); assert.match(t, new RegExp(`data-task="${t1}"[^>]*data-side="assignee"`)); assert.match(t, new RegExp(`data-task="${t3}"[^>]*data-side="requester"`));
  for (const who of ['seo', 'yoon', 'choi', 'kim']) assert.equal((await page(who, 'lee')).status, 404, who);
  assert.equal((await post('seo', 'lee', [t1], 'kim')).status, 404); assert.equal((await task(t1)).a, id.lee);
});

test('핵심: 맡은 일을 넘기면 바로 새 담당자의 일이 되고, 상태와 차례는 그대로다', async () => {
  assert.equal((await post('lee', 'lee', [t1], 'kim')).status, 302); assert.deepEqual(await task(t1), { status: 'asking', r: id.jung, a: id.kim });
  const j = main((await C.jung.get(`/tasks/${t1}`)).text); assert.match(j, /사진은 게시판에 있습니다/); assert.match(j, /이도윤/); assert.match(j, /김하늘/); assert.match(j, /data-turn="me"/);
  assert.equal((await act('jung', t1, 'answer', { note: '세 개입니다' })).status, 302);
  assert.match(main((await C.kim.get('/tasks?box=turn')).text), new RegExp(`data-task="${t1}"`)); assert.match(main((await C.kim.get(`/tasks/${t1}`)).text), /몇 개인가요/);
});

test('경계: 옛 담당자는 자기가 맡았던 때까지만 보고, 처리할 수 없다', async () => {
  const r = await C.lee.get(`/tasks/${t1}`); assert.equal(r.status, 200); assert.match(main(r.text), /몇 개인가요/); assert.doesNotMatch(main(r.text), /세 개입니다/);
  assert.ok([403, 404].includes((await act('lee', t1, 'done', { note: '끝' })).status)); assert.equal((await task(t1)).status, 'doing');
  assert.doesNotMatch(main((await C.lee.get('/tasks?box=mine')).text), new RegExp(`data-task="${t1}"`));
});

test('거부: 상대에게, 지금 담당자에게, 퇴사한 사람에게, 말없이 넘길 수 없다', async () => {
  assert.equal((await post('lee', 'lee', [t2], 'han')).status, 400); assert.equal((await post('lee', 'lee', [t2], 'lee')).status, 400); assert.equal((await post('lee', 'lee', [t2], 'kim', ' ')).status, 400); assert.equal((await post('lee', 'lee', [], 'kim')).status, 400);
  assert.equal((await post('lee', 'lee', [t3], 'jung')).status, 400, '부탁한 일은 같은 부서 사람에게만');
});

test('경계: 여러 건 가운데 하나라도 안 되면 모두 그대로다', async () => {
  const r = await post('lee', 'lee', [t2, t1], 'seo'); assert.equal(r.status, 409); assert.equal((await task(t2)).a, id.lee); assert.equal((await task(t1)).a, id.kim);
});

test('핵심: 퇴사하면 부서장과 인사 담당이 제목까지만 보고 넘긴다', async () => {
  const { offboardUser } = await import('../src/org.js');
  await C.choi.get(`/admin/users/${id.lee}`); const adm = main((await C.choi.get(`/admin/users/${id.lee}`)).text); assert.match(adm, /안 넘긴 업무 2건/); assert.doesNotMatch(adm, /연락처 정리/);
  await offboardUser(lab.pool, { userId: id.lee });
  assert.match(main((await C.han.get(`/tasks/${t2}`)).text), /맡은 사람이 퇴사했습니다/);
  for (const who of ['seo', 'yoon']) { const { status, t } = await page(who, 'lee'); assert.equal(status, 200, who); assert.match(t, /연락처 정리/); assert.doesNotMatch(t, /비밀스러운/); }
  for (const who of ['choi', 'park', 'kim']) assert.equal((await page(who, 'lee')).status, 404, who);
  assert.equal((await C.seo.get(`/tasks/${t2}`)).status, 404, '상세는 열 수 없다');
  assert.equal((await post('seo', 'lee', [t2], 'kim')).status, 302); assert.equal((await post('yoon', 'lee', [t3], 'kim')).status, 302);
  assert.deepEqual([(await task(t2)).a, (await task(t3)).r], [id.kim, id.kim]); assert.equal(Number((await page('seo', 'lee')).t.match(/data-open="(\d+)"/)?.[1]), 0);
});

test('핵심: 발령이 예정되면 부서장도 볼 수 있고, 안 돌려준 비품이 함께 보인다', async () => {
  const no = await make('han', 'jung', '서버 문의'); assert.equal((await page('park', 'jung')).status, 404);
  const a = (await row(`SELECT id FROM assets WHERE code = 'NB-03'`)).id; await lab.sql(`INSERT INTO asset_loans(asset_id, user_id, from_on, due_on) VALUES ($1, $2, $3::date, $4::date)`, [a, id.jung, await day(0), await day(2)]);
  await lab.sql(`UPDATE asset_loans SET status = 'out', handed_by = $2, handed_at = now() WHERE asset_id = $1 AND status = 'booked'`, [a, id.moon]);   // 55편 규칙: 대여는 예약으로 시작한다
  await C.yoon.get(`/personnel/new?user=${id.jung}`); assert.equal((await C.yoon.post('/personnel', { user: String(id.jung), department: String(id.sales), title: '사원', effective_on: await day(3), successor: '', reason: '조직 변경' })).status, 302);
  const { status, t } = await page('park', 'jung'); assert.equal(status, 200); assert.match(t, /서버 문의/); assert.match(t, /NB-03/); assert.equal(Number(t.match(/data-assets="(\d+)"/)?.[1]), 1); assert.equal((await page('seo', 'jung')).status, 404);
  assert.equal((await post('park', 'jung', [no], 'kim')).status, 302);
});

test('경계: 동시에 두 사람에게 넘겨도 하나만 된다', async () => {
  const no = await make('han', 'kim', '하나만'); const r = await Promise.all([post('kim', 'kim', [no], 'seo'), post('kim', 'kim', [no], 'moon')]);
  assert.deepEqual(r.map((x) => x.status).sort(), [302, 409]); assert.equal((await lab.sql(`SELECT 1 FROM task_events WHERE task_id = $1 AND kind = 'handover'`, [no])).length, 1);
});

test('거부: 이력 없이 담당자를 바꿀 수 없고, 기록에 말이 없다', async () => {
  await assert.rejects(lab.sql('UPDATE tasks SET assignee_id = $2 WHERE id = $1', [t2, id.moon]));
  const ev = await lab.sql(`SELECT action, result, detail::text AS d FROM audit_events WHERE action IN ('task.handover', 'handover.read')`); assert.ok(ev.filter((e) => e.action === 'task.handover').length >= 5); assert.ok(ev.some((e) => e.action === 'handover.read' && e.result === 'denied')); assert.ok(ev.every((e) => !/사진|견적|연락처/.test(e.d)));
});
