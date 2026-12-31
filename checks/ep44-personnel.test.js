// 44편 확인: 발령은 그날이 되면 한 번만 반영되고, 밀려도 날짜는 발령 날짜다.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startLab } from './helper.js';
import { main, ids, submitDoc, act, steps, docId } from './approvals-helper.js';

let lab, id, yoon, lee, seo, kim, choi, jung, apply;
const row = async (sql, p) => (await lab.sql(sql, p))[0];
const day = async (n) => (await row(`SELECT to_char((now() AT TIME ZONE 'Asia/Seoul')::date + $1::int, 'YYYY-MM-DD') AS d`, [n])).d;
const put = async (user, dept, title, n, extra = {}) => {
  await yoon.get(`/personnel/new?user=${id[user]}`);
  return yoon.post('/personnel', { user: String(id[user]), department: String(dept), title, effective_on: await day(n), successor: '', reason: '조직 변경', ...extra });
};
const last = async () => row(`SELECT id::int AS id, status, fail_reason FROM personnel_orders ORDER BY id DESC LIMIT 1`);
const status = async (n) => (await row('SELECT status FROM personnel_orders WHERE id = $1', [n])).status;
const now = (u) => row(`SELECT d.name, u.title FROM users u JOIN departments d ON d.id = u.department_id WHERE u.id = $1`, [id[u]]);
const open = (u) => row(`SELECT to_char(starts_on, 'YYYY-MM-DD') AS s FROM org_assignments WHERE user_id = $1 AND ends_on IS NULL`, [id[u]]);
// 날짜가 지난 것처럼 만든다
const pull = async (n, back) => lab.sql('UPDATE personnel_orders SET effective_on = $2::date WHERE id = $1', [n, await day(back)]);
const post = async (who, path, f = {}) => { await who.get('/personnel'); return who.post(path, f); };

before(async () => {
  lab = await startLab(); id = await ids(lab);
  // 처음 자료의 소속은 오늘 시작이다. 밀린 발령을 만들 수 있게 지난달부터 있던 것으로 한다.
  await lab.sql(`UPDATE org_assignments SET starts_on = current_date - 60`); await lab.sql(`UPDATE department_heads SET starts_on = current_date - 60`);
  ({ applyDueOrders: apply } = await import('../src/personnel.js'));
  [yoon, lee, seo, kim, choi, jung] = await Promise.all(['yoon', 'lee', 'seo', 'kim', 'choi', 'jung'].map((u) => lab.as(u)));
});
after(async () => { await lab.stop(); });

test('핵심: 미리 넣은 발령은 그날이 될 때까지 아무것도 바꾸지 않는다', async () => {
  assert.equal((await put('lee', id.dev, '사원', 3)).status, 302);
  const o = await last(); assert.equal(o.status, 'scheduled');
  await lee.get('/'); assert.equal((await now('lee')).name, '영업팀');
  assert.deepEqual(await apply(lab.pool, { today: await day(2) }), []); assert.equal((await now('lee')).name, '영업팀');
  assert.match(main((await yoon.get('/personnel')).text), new RegExp(`data-order="${o.id}"[^>]*data-status="scheduled"`));
});

test('핵심: 날짜가 되면 아무 화면이나 열 때 반영되고, 이력의 날짜는 발령 날짜다', async () => {
  const o = await last(); await pull(o.id, -2);
  const [a, b] = await Promise.all([lee.get('/boards'), kim.get('/')]);
  assert.equal(a.status, 200); assert.equal(b.status, 200);
  assert.equal((await now('lee')).name, '개발팀'); assert.equal((await open('lee')).s, await day(-2));
  assert.equal(await status(o.id), 'applied');
  const n = await lab.sql('SELECT 1 FROM org_assignments WHERE user_id = $1', [id.lee]);
  assert.deepEqual(await apply(lab.pool, {}), []); await lee.get('/');
  assert.equal((await lab.sql('SELECT 1 FROM org_assignments WHERE user_id = $1', [id.lee])).length, n.length);
  assert.equal((await row(`SELECT actor_id FROM audit_events WHERE action = 'personnel.apply' ORDER BY id DESC LIMIT 1`)).actor_id, null);
});

test('경계: 밀린 발령 여럿은 날짜 순서대로 반영된다', async () => {
  await put('jung', id.sales, '대리', 5); const a = await last();
  await put('jung', id.ops, '대리', 6); const b = await last();
  await pull(b.id, 0); await pull(a.id, -1);
  assert.deepEqual((await apply(lab.pool, {})).map(Number), [a.id, b.id]);
  assert.deepEqual(await now('jung'), { name: '경영지원팀', title: '대리' });
  const hist = await lab.sql(`SELECT d.name FROM org_assignments a JOIN departments d ON d.id = a.department_id WHERE a.user_id = $1 ORDER BY a.starts_on, a.id`, [id.jung]);
  assert.deepEqual(hist.map((h) => h.name).slice(-3), ['개발팀', '영업팀', '경영지원팀']);
});

test('거부: 부서장은 후임을 골라야 하고, 후임은 그 부서 사람이어야 한다', async () => {
  const none = await put('seo', id.dev, '팀장', 4); assert.equal(none.status, 400); assert.match(none.text, /후임/);
  assert.equal((await put('seo', id.dev, '팀장', 4, { successor: String(id.moon) })).status, 400);
  assert.equal((await put('seo', id.dev, '팀장', 4, { successor: String(id.seo) })).status, 400);
});

test('핵심: 이미 올린 결재는 옮긴 사람에게 남고, 새 문서는 후임에게 간다', async () => {
  const old = await submitDoc(kim, undefined, { approver_ids: String(id.seo) });
  assert.equal(old.status, 302);
  const page = main((await yoon.get(`/personnel/new?user=${id.seo}`)).text);
  assert.ok(Number(page.match(/data-waiting="(\d+)"/)?.[1]) >= 1);
  assert.equal((await put('seo', id.dev, '팀장', 4, { successor: String(id.kim) })).status, 302);
  const o = await last(); await pull(o.id, 0); await seo.get('/');
  assert.equal((await now('seo')).name, '개발팀');
  const head = await row('SELECT user_id::int AS u FROM department_heads WHERE department_id = $1 AND ends_on IS NULL', [id.sales]);
  assert.equal(head.u, id.kim);
  assert.equal((await steps(lab, docId(old.location)))[0].approver_id, id.seo);
  assert.equal((await act(seo, old.location, 'approve', { note: '' })).status, 302);
});

test('경계: 부서장을 겸하게 하면 새 부서의 부서장이 바뀐다', async () => {
  assert.equal((await put('choi', id.sales, '팀장', 7, { becomes_head: '1' })).status, 302);
  const o = await last(); await pull(o.id, 0); await choi.get('/');
  const heads = await lab.sql('SELECT user_id::int AS u FROM department_heads WHERE department_id = $1 AND ends_on IS NULL', [id.sales]);
  assert.deepEqual(heads.map((h) => h.u), [id.choi]); assert.equal((await now('choi')).title, '팀장');
});

test('거부: 같은 날 발령 둘, 지난 날짜, 바뀌는 것 없는 발령', async () => {
  assert.equal((await put('han', id.dev, '사원', 9)).status, 302); const o = await last();
  assert.equal((await put('han', id.sales, '사원', 9)).status, 409);
  assert.equal((await put('han', id.sales, '사원', 0)).status, 400); assert.equal((await put('han', id.sales, '사원', -1)).status, 400);
  assert.equal((await put('moon', id.ops, '사원', 9)).status, 400);
  assert.equal((await post(yoon, `/personnel/${o.id}/cancel`)).status, 302); assert.equal(await status(o.id), 'cancelled');
  assert.equal((await put('han', id.sales, '사원', 9)).status, 302, '취소한 날에는 다시 넣을 수 있다');
});

test('경계: 반영 전에 퇴사하면 그 발령만 실패로 남고, 다른 사람의 화면과 발령은 막히지 않는다', async () => {
  const { offboardUser } = await import('../src/org.js');
  const h = await last(); assert.equal((await put('moon', id.dev, '사원', 9)).status, 302); const m = await last();
  await offboardUser(lab.pool, { userId: id.han }); await pull(h.id, -1); await pull(m.id, 0);
  assert.equal((await lee.get('/')).status, 200);
  assert.equal(await status(h.id), 'failed'); assert.equal(await status(m.id), 'applied');
  assert.ok((await row('SELECT fail_reason FROM personnel_orders WHERE id = $1', [h.id])).fail_reason);
  assert.equal((await post(yoon, `/personnel/${m.id}/cancel`)).status, 409);
  assert.equal((await post(yoon, `/personnel/${h.id}/cancel`)).status, 302);
  await assert.rejects(lab.sql('DELETE FROM personnel_orders'));
});

test('핵심: 예정된 발령은 본인과 인사 담당에게만 보인다', async () => {
  assert.equal((await put('kim', id.dev, '과장', 20, {})).status, 302);
  const at = `/people/${id.kim}`;
  assert.match(main((await kim.get(at)).text), /예정된 발령/); assert.match(main((await yoon.get(at)).text), /예정된 발령/);
  for (const who of [lee, seo, choi]) assert.doesNotMatch(main((await who.get(at)).text), /예정된 발령/);
  for (const who of [lee, choi]) assert.equal((await who.get('/personnel')).status, 403);
  assert.equal((await post(lee, '/personnel', { user: String(id.kim) })).status, 403);
});
