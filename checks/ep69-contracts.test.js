// 69편 확인: 끝나는 날이 아니라 통지기한으로 챙기고, 본 것·정한 것·통지한 것은 서로 다르다.
import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { startLab } from './helper.js';
import { main, ids } from './approvals-helper.js';
import { day, idOf } from './orders-helper.js';
import { offboardUser } from '../src/org.js';

let lab, id, moon, yoon, choi, lee, seo, C;
const row = async (sql, p) => (await lab.sql(sql, p))[0];
const c = (n) => row(`SELECT *, to_char(told_on, 'YYYY-MM-DD') AS told, to_char(ends_on, 'YYYY-MM-DD') AS ends FROM contracts WHERE id = $1`, [n]);
const make = async (f = {}) => { await yoon.get('/contracts/new'); const r = await yoon.post('/contracts', { name: '3층 복사기 렌털', other_side: '가상렌털', kind: 'rental', ends_on: await day(lab, 50), notice_on: await day(lab, 20), basis: '제7조 2항', owner_id: String(id.moon), ...f }); return r.status === 302 ? idOf(r.location) : r.status; };
const act = async (who, n, what, f = {}) => { await who.get('/contracts'); return who.post(`/contracts/${n}/${what}`, { rev: String((await c(n)).rev), ...f }); };
const state = async (who, n, box = '') => main((await who.get(`/contracts${box}`)).text).match(new RegExp(`<tr[^>]*data-contract="${n}"[^>]*>`))?.[0].match(/data-state="(\w+)"/)?.[1];
const home = async (who, n) => new RegExp(`data-todo="contract-${n}"`).test(main((await who.get('/')).text));
const K = (f = {}) => ({ ends_on: '2027-03-31', notice_on: '2027-02-28', seen_on: null, decision: null, told_on: null, closed: false, ...f });

beforeEach(async () => { lab = await startLab(); id = await ids(lab); C = await import('../src/contracts.js'); [moon, yoon, choi, lee, seo] = await Promise.all(['moon', 'yoon', 'choi', 'lee', 'seo'].map((u) => lab.as(u))); });
afterEach(async () => { await lab?.stop(); });

test('핵심: 통지기한 30일 앞부터 나온다. 끝나는 날로 세지 않는다', () => {
  assert.equal(C.contractState(K(), '2027-01-28'), null); assert.equal(C.contractState(K(), '2027-01-29'), 'decide'); assert.equal(C.contractState(K(), '2027-02-28'), 'decide'); assert.equal(C.contractState(K(), '2027-03-01'), 'over');
  assert.equal(C.contractState(K({ decision: 'stop' }), '2027-02-10'), 'tell'); assert.equal(C.contractState(K({ decision: 'stop' }), '2027-03-01'), 'over', '정했어도 알리지 않았으면'); assert.equal(C.contractState(K({ decision: 'stop', told_on: '2027-02-10' }), '2027-03-01'), null);
  assert.equal(C.contractState(K({ decision: 'keep' }), '2027-03-01'), null); assert.equal(C.contractState(K({ decision: 'keep' }), '2027-04-01'), 'ended'); assert.equal(C.contractState(K({ notice_on: null }), '2027-01-01'), 'unknown'); assert.equal(C.contractState(K({ ends_on: null }), '2027-03-01'), 'over'); assert.equal(C.contractState(K({ closed: true }), '2027-05-01'), null);
});

test('핵심: 봤음은 7일만 숨기고, 기한이 가까우면 숨기지 않는다', () => {
  const s = (seen, today) => C.needsLook(K({ seen_on: seen }), today); assert.equal(s('2027-02-01', '2027-02-07'), false); assert.equal(s('2027-02-01', '2027-02-08'), true);
  assert.equal(s('2027-02-20', '2027-02-20'), false, '8일 남음'); assert.equal(s('2027-02-21', '2027-02-21'), true, '7일 남음'); assert.equal(C.needsLook(K({ seen_on: '2027-03-01' }), '2027-03-01'), true, '지난 것'); assert.equal(C.needsLook(K({ seen_on: '2027-02-10', decision: 'stop' }), '2027-02-10'), true);
});

test('핵심: 본 것, 정한 것, 통지한 것은 서로 다르다', async () => {
  const n = await make(); assert.equal(await state(moon, n), 'decide'); assert.equal(await home(moon, n), true); assert.equal((await act(moon, n, 'seen')).status, 302); assert.equal(await home(moon, n), false); assert.equal((await c(n)).decision, null); assert.equal(await state(moon, n), 'decide', '목록의 표시는 그대로');
  assert.equal((await act(moon, n, 'told', { told_on: await day(lab, 0), told_how: 'paper' })).status, 409, '그만 쓰기로 정하지 않았다'); assert.equal((await act(moon, n, 'decide', { decision: 'stop', reason: ' ' })).status, 400);
  assert.equal((await act(moon, n, 'decide', { decision: 'stop', reason: '안 씀' })).status, 302); assert.equal(await state(moon, n), 'tell'); assert.equal((await c(n)).told, null); assert.equal((await act(moon, n, 'told', { told_on: await day(lab, 1), told_how: 'paper' })).status, 400);
  assert.equal((await act(moon, n, 'told', { told_on: await day(lab, 0), told_how: 'paper' })).status, 302); assert.equal(await state(moon, n), 'none');
  await act(moon, n, 'decide', { decision: 'keep', reason: '다시 씀' }); assert.equal((await c(n)).told, null); await act(moon, n, 'decide', { decision: 'stop', reason: '안 씀' }); assert.equal(await state(moon, n), 'tell', '앞의 통지를 새 결정에 쓰지 않는다');
});

test('핵심: 모르는 날짜는 확인 필요로 남고, 앱이 채우지 않는다', async () => {
  const n = await make({ notice_on: '', basis: '' }); assert.equal(await state(moon, n), 'unknown'); assert.equal((await c(n)).notice_on, null); assert.equal(await home(moon, n), true);
  assert.equal(await make({ basis: '' }), 400, '근거 없는 통지기한'); assert.equal(await make({ notice_on: await day(lab, 51) }), 400);
});

test('핵심: 연장되면 새 날짜로 다시 시작하고 앞의 것은 이력에 남는다', async () => {
  const n = await make(), old = (await c(n)).ends; await act(moon, n, 'decide', { decision: 'keep', reason: '더 씀' }); await yoon.get('/contracts');
  assert.equal((await act(yoon, n, 'renew', { ends_on: await day(lab, 400), notice_on: await day(lab, 370), basis: '제7조 2항' })).status, 302); const k = await c(n); assert.equal(k.decision, null); assert.equal(k.ends, await day(lab, 400));
  assert.ok(await row('SELECT 1 AS x FROM contract_events WHERE contract_id = $1 AND old::text LIKE $2', [n, `%${old}%`])); await assert.rejects(lab.sql('DELETE FROM contract_events'));
});

test('경계: 14일 안으로 남으면 부서장에게도 나온다', async () => {
  const a = await make({ owner_id: String(id.lee), notice_on: await day(lab, 15) }), b = await make({ owner_id: String(id.lee), notice_on: await day(lab, 14) });
  assert.equal(await home(seo, a), false); assert.equal(await home(seo, b), true); assert.equal(await home(choi, b), false); assert.equal((await act(seo, b, 'told', { told_on: await day(lab, 0), told_how: 'mail' })).status, 403); assert.equal((await act(seo, b, 'decide', { decision: 'keep', reason: '더 씀' })).status, 302);
});

test('거부: 볼 수 없는 사람은 404, 맡지 않은 사람은 정할 수 없다', async () => {
  const n = await make(); assert.equal((await lee.get(`/contracts/${n}`)).status, 404); assert.equal((await act(lee, n, 'seen')).status, 404); assert.equal((await choi.get(`/contracts/${n}`)).status, 200); assert.equal((await act(choi, n, 'decide', { decision: 'keep', reason: 'x' })).status, 403);
  assert.equal((await act(moon, n, 'seen', { rev: '99' })).status, 409); assert.equal(Number((await row(`SELECT count(*) AS n FROM audit_events WHERE action LIKE 'contract.%' AND detail::text LIKE '%복사기%'`)).n), 0);
});

test('경계: 끝내면 더 바꿀 수 없다. 맡은 사람이 퇴사하면 정해 달라고 나온다', async () => {
  const n = await make(), m = await make({ name: '정수기 렌털' }); assert.equal((await act(yoon, n, 'close')).status, 302); assert.equal((await act(moon, n, 'seen')).status, 409); assert.equal(await state(yoon, n), undefined);
  await offboardUser(lab.pool, { userId: id.moon }); assert.match(main((await yoon.get('/contracts?box=look')).text), /맡은 사람을 정해 주세요/); assert.notEqual(await state(yoon, m, '?box=look'), undefined);
});
