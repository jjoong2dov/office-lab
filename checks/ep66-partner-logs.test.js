// 66편 확인: 다음 연락일이 되면 담당에게 나오고, 그 줄에서 그때 메모로 간다. 끝낼 때까지 남는다.
import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { startLab } from './helper.js';
import { main, ids, hiddenFields } from './approvals-helper.js';
import { refs, day } from './orders-helper.js';
import { transferUser } from '../src/org.js';

let lab, id, P, lee, kim, seo, moon;
const row = async (sql, p) => (await lab.sql(sql, p))[0];
const add = async (who, partner, f = {}) => { const h = hiddenFields((await who.get(`/partners/${P[partner]}/logs`)).text); return who.post(`/partners/${P[partner]}/logs`, { submit_key: h.submit_key ?? '', talked_on: await day(lab, 0), method: 'phone', body: '견본을 보고 싶다고 함', next_on: '', next_what: '', closes: '', ...f }); };
const last = async () => row('SELECT id::int, created_by::int FROM partner_logs ORDER BY id DESC LIMIT 1');
const follow = async () => row(`SELECT id::int, status, rev, log_id::int, done_log_id::int, to_char(due_on, 'YYYY-MM-DD') AS due FROM partner_follows ORDER BY id DESC LIMIT 1`);
const logs = async (who, partner) => [...main((await who.get(`/partners/${P[partner]}/logs`)).text).matchAll(/data-log="(\d+)"/g)].map((m) => Number(m[1]));
const line = async (who, no, box = '') => main((await who.get(`/follow-ups${box}`)).text).match(new RegExp(`<tr[^>]*data-follow="${no}"[^>]*>[\\s\\S]*?</tr>`))?.[0] ?? '';
const n = async (t) => Number((await row(`SELECT count(*) AS n FROM ${t}`)).n);

beforeEach(async () => { lab = await startLab(); id = await ids(lab); P = (await refs(lab)).partner; [lee, kim, seo, moon] = await Promise.all(['lee', 'kim', 'seo', 'moon'].map((u) => lab.as(u))); });
afterEach(async () => { await lab?.stop(); });

test('핵심: 다음 연락일이 오늘이면 담당의 연락할 곳과 홈에 나오고, 그때 메모로 이어진다', async () => {
  assert.equal((await add(lee, '가람문구', { next_on: await day(lab, 0), next_what: '견본 도착했는지 묻기' })).status, 302);
  const f = await follow(), l = await last(); const t = await line(lee, f.id);
  assert.match(t, /data-late="0"/); assert.match(t, /견본 도착했는지 묻기/); assert.match(t, new RegExp(`/partners/${P['가람문구']}/logs#log-${l.id}`));
  assert.match(main((await lee.get('/')).text), /data-todo="follow-\d+"/); assert.equal(await line(kim, f.id), '');
});

test('핵심: 지나면 늦음으로 남고, 내일 것은 아직 안 나온다', async () => {
  await add(lee, '가람문구', { next_on: await day(lab, 1), next_what: '다시 전화' }); const f = await follow();
  assert.equal(await line(lee, f.id), ''); assert.notEqual(await line(lee, f.id, '?box=later'), '');
  await lab.sql('UPDATE partner_follows SET due_on = $2 WHERE id = $1', [f.id, await day(lab, -2)]); assert.match(await line(lee, f.id), /data-late="1"/);
});

test('핵심: 새 기록을 적으면서 끝내면 함께 저장되고, 이미 끝난 것이면 기록도 남지 않는다', async () => {
  await add(lee, '가람문구', { next_on: await day(lab, 0), next_what: '전화' }); const f = await follow();
  assert.equal((await add(lee, '가람문구', { body: '견본 받았다고 함', closes: String(f.id) })).status, 302); const g = await follow();
  assert.equal(g.status, 'done'); assert.equal(g.done_log_id, (await last()).id); assert.equal(await line(lee, f.id), '');
  const before = await n('partner_logs'); assert.equal((await add(lee, '가람문구', { closes: String(f.id) })).status, 409); assert.equal(await n('partner_logs'), before);
});

test('핵심: 적은 사람과 담당만 본다. 담당이 바뀌면 새 담당이 지난 것까지 본다', async () => {
  await add(lee, '가람문구'); const a = (await last()).id; await add(seo, '가람문구', { body: '대신 받은 전화', next_on: await day(lab, 0), next_what: '남몰래할일' }); const b = (await last()).id;
  assert.deepEqual((await logs(lee, '가람문구')).sort((x, y) => x - y), [a, b]); assert.deepEqual(await logs(seo, '가람문구'), [b]); assert.deepEqual(await logs(kim, '가람문구'), []);
  assert.doesNotMatch((await kim.get(`/partners/${P['가람문구']}/logs`)).text, /견본을 보고|대신 받은|남몰래할일/, '메모도 할 일도 새어 나가지 않는다');
  assert.equal((await moon.get(`/partners/${P['가람문구']}/logs`)).status, 404); assert.equal((await moon.get('/follow-ups')).status, 404);
  const o = await row('SELECT rev FROM partner_owners WHERE partner_id = $1', [P['가람문구']]); await seo.get(`/partners/${P['가람문구']}/logs`);
  assert.equal((await seo.post(`/partners/${P['가람문구']}/owner`, { user_id: String(id.kim), rev: String(o.rev) })).status, 302);
  assert.deepEqual((await logs(kim, '가람문구')).sort((x, y) => x - y), [a, b]); assert.deepEqual(await logs(lee, '가람문구'), [a]);
});

test('핵심: 미루면 언제에서 언제로인지 남는다. 까닭이 없으면 안 된다', async () => {
  await add(lee, '가람문구', { next_on: await day(lab, 0), next_what: '전화' }); const f = await follow(), to = await day(lab, 3); await lee.get(`/partners/${P['가람문구']}/logs`);
  assert.equal((await lee.post(`/follow-ups/${f.id}/move`, { due_on: to, reason: ' ', rev: String(f.rev) })).status, 400);
  assert.equal((await lee.post(`/follow-ups/${f.id}/move`, { due_on: to, reason: '담당이 휴가라고 함', rev: String(f.rev) })).status, 302);
  assert.equal((await follow()).due, to); assert.equal((await row('SELECT to_char(old_on, \'YYYY-MM-DD\') AS d FROM partner_follow_moves WHERE follow_id = $1', [f.id])).d, f.due);
  assert.equal((await lee.post(`/follow-ups/${f.id}/move`, { due_on: await day(lab, 4), reason: '또', rev: String(f.rev) })).status, 409, '옛 화면');
});

test('거부: 담당이 아니면 끝내거나 미룰 수 없다. 못 보는 사람에게는 없는 주소다', async () => {
  await add(seo, '가람문구', { next_on: await day(lab, 0), next_what: '전화' }); const f = await follow(); const x = { reason: '안 함', rev: String(f.rev) };
  await seo.get('/follow-ups'); assert.equal((await seo.post(`/follow-ups/${f.id}/drop`, x)).status, 403); await kim.get('/follow-ups'); assert.equal((await kim.post(`/follow-ups/${f.id}/drop`, x)).status, 404);
  await lee.get('/follow-ups'); assert.equal((await lee.post(`/follow-ups/${f.id}/drop`, x)).status, 302); assert.equal((await follow()).status, 'dropped');
});

test('경계: 날짜와 할 일은 함께, 지난날은 안 되고, 담당이 없으면 아무것도 남지 않는다', async () => {
  const before = await n('partner_logs');
  assert.equal((await add(lee, '가람문구', { next_on: await day(lab, 1) })).status, 400); assert.equal((await add(lee, '가람문구', { next_on: await day(lab, -1), next_what: '전화' })).status, 400);
  assert.equal((await add(lee, '가람문구', { talked_on: await day(lab, 1) })).status, 400); assert.equal((await add(lee, '가람문구', { body: '  ' })).status, 400);
  assert.equal((await add(lee, '다온종이', { next_on: await day(lab, 1), next_what: '전화' })).status, 400); assert.equal(await n('partner_logs'), before);
  assert.equal((await add(lee, '다온종이')).status, 302);
});

test('경계: 같은 화면에서 두 번 눌러도 한 건. 기록은 고칠 수 없고 감사 기록에 메모가 없다', async () => {
  const h = hiddenFields((await lee.get(`/partners/${P['가람문구']}/logs`)).text); const f = { ...h, talked_on: await day(lab, 0), method: 'visit', body: '비밀스런이야기', next_on: '', next_what: '', closes: '' }; const before = await n('partner_logs');
  const r = await Promise.all([1, 2].map(() => lee.post(`/partners/${P['가람문구']}/logs`, f))); assert.ok(r.every((x) => x.status === 302)); assert.equal(await n('partner_logs'), before + 1);
  await assert.rejects(lab.sql(`UPDATE partner_logs SET body = 'x'`)); await assert.rejects(lab.sql('DELETE FROM partner_logs'));
  assert.equal(Number((await row(`SELECT count(*) AS n FROM audit_events WHERE detail::text LIKE '%비밀스런%'`)).n), 0);
});

test('경계: 담당이 다른 부서로 가면 담당으로 치지 않는다', async () => {
  const need = async () => [...main((await seo.get('/partners')).text).matchAll(/담당을 정해 주세요/g)].length; const before = await need();
  await transferUser(lab.pool, { userId: id.lee, departmentId: id.dev });
  assert.equal((await lee.get(`/partners/${P['가람문구']}/logs`)).status, 404); assert.equal(await need(), before + 1);
});
