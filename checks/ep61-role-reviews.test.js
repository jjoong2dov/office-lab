// 61편 확인: 옮긴 사람의 역할은 살펴볼 것이 되고, 저절로 거두지 않고, 거두면 다음부터 안 된다.
import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { startLab } from './helper.js';
import { main, ids } from './approvals-helper.js';
import { transferUser, offboardUser } from '../src/org.js';

let lab, id, choi, moon, yoon, R;
const row = async (sql, p) => (await lab.sql(sql, p))[0];
const line = async (who, n, role) => { const t = main((await who.get('/admin/roles')).text); const m = t.match(new RegExp(`<tr[^>]*data-role-row="${id[n]}:${role}"[^>]*>`)); return m && (m[0].match(/data-why="([^"]*)"/)?.[1] ?? '').split(' ').filter(Boolean); };
const act = async (who, what, n, role, over = {}) => { await who.get(who === choi ? '/admin/roles' : '/boards'); const r = await row('SELECT rev FROM user_roles WHERE user_id = $1 AND role = $2', [id[n], role]); return who.post(`/admin/roles/${what}`, { user_id: String(id[n]), role, rev: String(r?.rev ?? 1), reason: '인계가 끝날 때까지', ...over }); };
const has = async (n, role) => Boolean(await row('SELECT 1 AS x FROM user_roles WHERE user_id = $1 AND role = $2', [id[n], role]));

beforeEach(async () => { lab = await startLab(); id = await ids(lab); R = await import('../src/role-reviews.js'); [choi, moon, yoon] = await Promise.all(['choi', 'moon', 'yoon'].map((u) => lab.as(u))); });
afterEach(async () => { await lab.stop(); });

test('핵심: 부서를 옮기면 받은 역할이 살펴볼 것이 된다. 저절로 거두지 않는다', async () => {
  assert.deepEqual(await line(choi, 'moon', 'stock_admin'), []); await transferUser(lab.pool, { userId: id.moon, departmentId: id.dev });
  assert.deepEqual(await line(choi, 'moon', 'stock_admin'), ['moved']); assert.equal(await has('moon', 'stock_admin'), true); assert.deepEqual(await line(choi, 'yoon', 'closer'), []);
});

test('핵심: 거두면 다시 로그인하지 않아도 다음부터 안 된다', async () => {
  assert.equal((await moon.get('/forms')).status, 200); assert.equal((await act(choi, 'revoke', 'moon', 'form_admin')).status, 302);
  assert.equal((await moon.get('/forms')).status, 404); assert.equal((await moon.get('/boards')).status, 200); assert.equal(await line(choi, 'moon', 'form_admin'), null);
});

test('핵심: 계속 쓰기는 까닭이 있어야 하고, 90일 뒤에 다시 본다', async () => {
  await transferUser(lab.pool, { userId: id.moon, departmentId: id.dev });
  assert.equal((await act(choi, 'keep', 'moon', 'stock_admin', { reason: '  ' })).status, 400); assert.equal((await act(choi, 'keep', 'moon', 'stock_admin', { reason: '가'.repeat(201) })).status, 400);
  assert.equal((await act(choi, 'keep', 'moon', 'stock_admin')).status, 302); assert.deepEqual(await line(choi, 'moon', 'stock_admin'), []);
  const r = await row(`SELECT (r.review_on - (v.decided_at AT TIME ZONE 'Asia/Seoul')::date) AS d, r.checked_department_id AS dep FROM user_roles r JOIN role_reviews v ON v.user_id = r.user_id AND v.role = r.role WHERE r.user_id = $1 AND r.role = 'stock_admin'`, [id.moon]);
  assert.equal(Number(r.d), R.REVIEW_DAYS); assert.equal(Number(r.dep), id.dev);
});

test('경계: 다시 볼 날이 오늘이면 살펴볼 것이다', async () => {
  const set = (n) => lab.sql(`UPDATE user_roles SET review_on = (now() AT TIME ZONE 'Asia/Seoul')::date + $2::int WHERE user_id = $1 AND role = 'closer'`, [id.yoon, n]);
  await set(1); assert.deepEqual(await line(choi, 'yoon', 'closer'), []); await set(0); assert.deepEqual(await line(choi, 'yoon', 'closer'), ['due']);
});

test('거부: 자기 역할을 스스로 계속 쓰기로 할 수 없다. 관리자가 아니면 404', async () => {
  assert.equal((await act(choi, 'keep', 'choi', 'payer')).status, 403);
  assert.equal((await yoon.get('/admin/roles')).status, 404); assert.equal((await act(yoon, 'revoke', 'moon', 'stock_admin')).status, 404); assert.equal(await has('moon', 'stock_admin'), true);
  assert.ok(await row(`SELECT 1 AS x FROM audit_events WHERE actor_id = $1 AND action = 'role.revoke' AND result = 'denied'`, [id.yoon]));
});

test('경계: 마지막 시스템 관리자는 거둘 수 없다. 동시에 둘을 거두어도 하나는 남는다', async () => {
  assert.equal((await act(choi, 'revoke', 'choi', 'system_admin')).status, 409);
  await lab.sql(`INSERT INTO user_roles(user_id, role, checked_department_id, review_on) VALUES ($1, 'system_admin', $2, current_date + 90)`, [id.park, id.dev]); const park = await lab.as('park');
  await park.get('/admin/roles'); await choi.get('/admin/roles');
  await Promise.all([choi.post('/admin/roles/revoke', { user_id: String(id.park), role: 'system_admin', rev: '1' }), park.post('/admin/roles/revoke', { user_id: String(id.choi), role: 'system_admin', rev: String((await row(`SELECT rev FROM user_roles WHERE user_id = $1 AND role = 'system_admin'`, [id.choi])).rev) })]);
  assert.equal(Number((await row(`SELECT count(*) AS n FROM user_roles WHERE role = 'system_admin'`)).n), 1);
});

test('경계: 보고 있는 사이에 바뀌었으면 409. 남긴 것은 고치거나 지울 수 없다', async () => {
  assert.equal((await act(choi, 'revoke', 'moon', 'card_admin', { rev: '99' })).status, 409); assert.equal(await has('moon', 'card_admin'), true);
  assert.equal((await act(choi, 'keep', 'moon', 'card_admin')).status, 302); await assert.rejects(lab.sql(`UPDATE role_reviews SET reason = 'x'`)); await assert.rejects(lab.sql('DELETE FROM role_reviews'));
  assert.ok((await lab.sql(`SELECT detail::text AS d FROM audit_events WHERE action LIKE 'role.%'`)).every((e) => !e.d.includes('인계')));
});

test('경계: 퇴사했는데 역할이 남아 있으면 살펴볼 것이다', async () => {
  await offboardUser(lab.pool, { userId: id.moon }); if (!await has('moon', 'card_admin')) return;
  assert.ok((await line(choi, 'moon', 'card_admin')).includes('left'));
});
