// 84편 확인: 같은 기계의 같은 증상은 한 건이고, 고쳐지면 겪은 사람 모두에게 나온다.
import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { startLab } from './helper.js';
import { main, ids, hiddenFields } from './approvals-helper.js';
import { day, idOf } from './orders-helper.js';

let lab, id, C, P, M;
const row = async (sql, p) => (await lab.sql(sql, p))[0];
const q = (n) => row('SELECT * FROM faults WHERE id = $1', [n]);
const people = async (n) => (await lab.sql('SELECT user_id::int AS u FROM fault_people WHERE fault_id = $1 ORDER BY user_id', [n])).map((r) => r.u);
const machine = async (code, name = '2층 프린터') => { await C.moon.get('/machines'); const r = await C.moon.post('/machines', { code, name, place: '2층 복도' }); return r.status === 302 ? Number((await row('SELECT id FROM machines WHERE code = $1', [code])).id) : r.status; };
const report = async (u, f = {}) => { await C[u].get('/faults/new'); return C[u].post('/faults', { machine_id: String(M), symptom: 'jam', note: '', ...f }); };
const act = async (u, n, what, f = {}) => { await C[u].get('/faults'); return C[u].post(`/faults/${n}/${what}`, { rev: String((await q(n)).rev), ...f }); };
const line = async (u, n) => main((await C[u].get('/faults')).text).match(new RegExp(`<tr[^>]*data-fault="${n}"[^>]*>`))?.[0] ?? '';
const home = async (u, n) => new RegExp(`data-todo="fault-${n}"`).test(main((await C[u].get('/')).text));
const kinds = async (n) => (await lab.sql('SELECT kind FROM fault_events WHERE fault_id = $1 ORDER BY id', [n])).map((r) => r.kind);
const fixedAgo = (n, hours) => lab.sql('UPDATE faults SET fixed_at = now() - make_interval(hours => $2) WHERE id = $1', [n, hours]);

beforeEach(async () => { lab = await startLab(); id = await ids(lab); P = await import('../src/faults.js'); C = {}; for (const u of ['kim', 'lee', 'seo', 'park', 'jung', 'moon', 'yoon']) C[u] = await lab.as(u); M = await machine('M-01'); });
afterEach(async () => { await lab?.stop(); });

test('핵심: 다섯 명이 동시에 신고해도 한 건에 다섯 명이다', async () => {
  const r = await Promise.all(['kim', 'lee', 'seo', 'park', 'jung'].map((u) => report(u))); assert.ok(r.every((x) => x.status === 302), r.map((x) => x.status).join()); const n = idOf(r[0].location); assert.ok(r.every((x) => idOf(x.location) === n)); assert.equal((await people(n)).length, 5); assert.match(await line('kim', n), /data-people="5"/); assert.equal((await report('kim', { note: '또 걸림' })).status, 302); assert.equal((await people(n)).length, 5, '한 사람은 한 번만 센다');
});

test('핵심: 고쳤다고 하면 모두의 홈에 나오고, 본인이 확인해야 사라진다', async () => {
  const n = idOf((await report('kim')).location); await report('lee'); assert.equal((await act('kim', n, 'fix', { note: '종이 뺌' })).status, 403); assert.equal((await act('moon', n, 'fix', { note: ' ' })).status, 400); assert.equal((await C.kim.post(`/faults/${n}/told`)).status, 409, '아직 안 고쳤다'); assert.equal((await act('moon', n, 'fix', { note: '걸린 종이를 뺌' })).status, 302); for (const u of ['kim', 'lee']) assert.equal(await home(u, n), true, u); assert.equal(await home('seo', n), false);
  await C.kim.get(`/faults/${n}`); assert.equal(await home('kim', n), true, '열기만 해서는 그대로'); assert.equal((await C.kim.post(`/faults/${n}/told`)).status, 302); assert.equal(await home('kim', n), false); assert.equal(await home('lee', n), true); assert.equal((await C.seo.post(`/faults/${n}/told`)).status, 403);
});

test('핵심: 하루 안에 또 고장 나면 앞 신고를 다시 열고, 지나면 새 신고다', async () => {
  const now = new Date(), h = (n) => new Date(now - n * 3600e3); assert.equal(P.reopensPrevious(h(12), now), true); assert.equal(P.reopensPrevious(h(24 * 8), now), false);
  const n = idOf((await report('kim')).location); await act('moon', n, 'fix', { note: '첫 번째 고침' }); await fixedAgo(n, 12); assert.equal(idOf((await report('lee')).location), n); const x = await q(n); assert.equal(x.status, 'open'); assert.equal(Number(x.reopened), 1); assert.equal(await home('kim', n), false, '다시 열리면 고쳤다는 말이 사라진다'); assert.deepEqual(await kinds(n), ['report', 'fix', 'reopen']); assert.match(main((await C.kim.get(`/faults/${n}`)).text), /첫 번째 고침/); assert.equal((await people(n)).length, 2);
  await act('moon', n, 'fix', { note: '두 번째' }); assert.equal(await home('kim', n), true); await fixedAgo(n, 24 * 8); assert.notEqual(idOf((await report('lee')).location), n);
});

test('경계: 증상이나 기계가 다르면 다른 건이고, 그 밖은 묶지 않는다', async () => {
  const a = idOf((await report('kim')).location), b = idOf((await report('lee', { symptom: 'power' })).location); assert.notEqual(a, b); const other = await machine('M-02', '3층 복합기'); assert.notEqual(idOf((await report('lee', { machine_id: String(other) })).location), a);
  assert.equal((await report('kim', { symptom: 'etc' })).status, 400, '그 밖은 한 줄을 적는다'); const e1 = idOf((await report('kim', { symptom: 'etc', note: '이상한 소리' })).location), e2 = idOf((await report('lee', { symptom: 'etc', note: '글자가 번짐' })).location); assert.notEqual(e1, e2); assert.equal(idOf((await report('kim', { symptom: 'etc', note: '이상한 소리' })).location), e1, '두 번 눌러도 하나'); for (const f of [{ symptom: 'fire' }, { machine_id: '99999' }, { note: 'ㄱ'.repeat(101) }]) assert.equal((await report('kim', f)).status, 400);
});

test('핵심: 누가 신고했는지는 경영지원팀에게만 보인다', async () => {
  const n = idOf((await report('kim', { note: '김의한줄' })).location); await report('lee', { note: '이의한줄' }); const see = async (u) => main((await C[u].get(`/faults/${n}`)).text); const mine = await see('lee'); assert.match(mine, /data-people="2"/); assert.match(mine, /이의한줄/); assert.doesNotMatch(mine, /김하늘|김의한줄/); const other = await see('park'); assert.doesNotMatch(other, /김하늘|이도윤|의한줄/); const ops = await see('moon'); assert.match(ops, /김하늘/); assert.match(ops, /이의한줄/); assert.match(await line('lee', n), /data-mine="1"/); assert.match(await line('park', n), /data-mine="0"/); assert.equal(await home('moon', n), true);
});

test('경계: 잘못 묶인 사람을 떼어 내면 그 증상의 건으로 옮긴다', async () => {
  const n = idOf((await report('kim')).location); assert.equal((await act('moon', n, 'split', { user_id: String(id.kim), symptom: 'power' })).status, 409, '한 명뿐'); await report('lee'); assert.equal((await act('kim', n, 'split', { user_id: String(id.lee), symptom: 'power' })).status, 403); assert.equal((await act('moon', n, 'split', { user_id: String(id.lee), symptom: 'jam' })).status, 400, '같은 증상'); const r = await act('moon', n, 'split', { user_id: String(id.lee), symptom: 'power' }); assert.equal(r.status, 302); const m = idOf(r.location); assert.notEqual(m, n); assert.deepEqual(await people(n), [id.kim]); assert.deepEqual(await people(m), [id.lee]); assert.equal((await q(m)).symptom, 'power'); assert.ok((await kinds(n)).includes('split'));
});

test('거부: 기계는 경영지원팀만 넣고, 안 쓰는 기계에는 신고할 수 없다', async () => {
  assert.equal((await C.kim.get('/machines')).status, 403); assert.equal((await C.kim.post('/machines', { code: 'X', name: 'x', place: 'x' })).status, 403); assert.equal(await machine('M-01'), 400, '같은 번호'); assert.equal(await machine(' '), 400); assert.equal((await C.moon.post(`/machines/${M}/active`, { active: '0' })).status, 302); assert.equal((await report('kim')).status, 400);
});

test('경계: 옛 화면이면 409, 이력은 고칠 수 없고 감사 기록에 글이 없다', async () => {
  const n = idOf((await report('kim', { note: '한줄글자' })).location); assert.equal((await act('moon', n, 'fix', { note: '고침글자', rev: '99' })).status, 409); assert.equal((await act('moon', n, 'fix', { note: '고침글자' })).status, 302); assert.equal((await act('moon', n, 'fix', { note: '또' })).status, 409); await assert.rejects(lab.sql('DELETE FROM fault_events')); await assert.rejects(lab.sql(`UPDATE fault_events SET kind = 'fix'`)); assert.equal(Number((await row(`SELECT count(*) AS n FROM audit_events WHERE detail::text ~ '한줄글자|고침글자'`)).n), 0);
});
