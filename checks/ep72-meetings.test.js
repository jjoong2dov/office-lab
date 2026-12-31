// 72편 확인: 안 끝난 일이 복사되지 않고 다음 회의에 이어지고, 참석하지 않은 회의의 이야기는 보이지 않는다.
import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { startLab } from './helper.js';
import { main, ids, hiddenFields } from './approvals-helper.js';
import { day, idOf } from './orders-helper.js';
import { offboardUser } from '../src/org.js';

let lab, id, lee, kim, seo, park, M;
const row = async (sql, p) => (await lab.sql(sql, p))[0];
const a = async (n) => row(`SELECT status, rev, owner_id::int, to_char(due_on, 'YYYY-MM-DD') AS due FROM meeting_actions WHERE id = $1`, [n]);
const count = async (t) => Number((await row(`SELECT count(*) AS n FROM ${t}`)).n);
const make = async (who, f = {}, acts = []) => { const h = hiddenFields((await who.get('/meetings/new')).text); const o = { ...h, series: '', series_name: '', held_on: await day(lab, 0), people: `${id.kim},${id.seo}`, notes: '이야기글', decisions: '', ...f }; if (!o.series && !o.series_name && !('series_name' in f)) o.series_name = '월요일 영업 회의'; acts.forEach(([b, w, d], i) => Object.assign(o, { [`action_${i + 1}`]: b, [`owner_${i + 1}`]: String(id[w] ?? w), [`due_${i + 1}`]: d })); const r = await who.post('/meetings', o); return r.status === 302 ? idOf(r.location) : r.status; };
const page = async (who, n) => main((await who.get(`/meetings/${n}`)).text);
const series = async (n) => String((await row('SELECT series_id FROM meetings WHERE id = $1', [n])).series_id);
const actions = async (n) => (await lab.sql('SELECT id::int FROM meeting_actions WHERE meeting_id = $1 ORDER BY id', [n])).map((r) => r.id);
const act = async (who, n, what, f = {}) => { await who.get('/meetings'); return who.post(`/meetings/actions/${n}/${what}`, { note: '', rev: String((await a(n)).rev), ...f }); };
const carried = (t) => [...t.matchAll(/data-carried="(\d+)"/g)].map((m) => Number(m[1]));

beforeEach(async () => { lab = await startLab(); id = await ids(lab); M = await import('../src/meetings.js'); [lee, kim, seo, park] = await Promise.all(['lee', 'kim', 'seo', 'park'].map((u) => lab.as(u))); });
afterEach(async () => { await lab?.stop(); });

test('핵심: 안 끝난 일만 다음 회의에 이어지고, 복사되지 않는다', async () => {
  const w = await day(lab, -7), later = await day(lab, 3); const one = await make(lee, { held_on: w }, [['견적 다시 보내기', 'kim', await day(lab, -1)], ['견본 사진 받기', 'lee', later], ['명함 주문', 'seo', await day(lab, -2)]]); const [x, y, z] = await actions(one);
  assert.equal((await act(seo, z, 'done', { note: '주문함' })).status, 302); const two = await make(lee, { series: await series(one), notes: '둘째' }); assert.deepEqual(carried(await page(lee, two)), [x, y]); assert.equal(await count('meeting_actions'), 3);
  assert.equal((await act(kim, x, 'done')).status, 302); assert.match(await page(lee, one), new RegExp(`data-action="${x}"[^>]*data-status="done"`), '지난 회의에서도 지금 상태'); const t = await page(lee, two); assert.match(t, new RegExp(`data-carried="${x}"[^>]*data-status="done"`));
  assert.ok(t.indexOf('data-carried') < t.indexOf('둘째'), '이야기보다 위'); const three = await make(lee, { series: await series(one) }); assert.deepEqual(carried(await page(lee, three)), [y]); assert.match(await page(lee, three), /2번째 이어짐/); assert.equal((await a(y)).due, later, '날짜는 그대로');
});

test('핵심: 할 일에는 누가와 언제까지가 꼭 있어야 한다. 하나라도 빠지면 회의도 저장되지 않는다', async () => {
  const d = await day(lab, 3); for (const x of [['견적', '', d], ['견적', 'kim', ''], ['', 'kim', d], ['견적', 'park', d], ['견적', 'kim', await day(lab, -1)]]) assert.equal(await make(lee, {}, [x]), 400, JSON.stringify(x)); assert.equal(await count('meetings'), 0); assert.equal(await count('meeting_series'), 0);
});

test('핵심: 참석자만 보고, 새로 온 사람은 이어진 일만 보고 앞 회의는 못 본다', async () => {
  const one = await make(lee, { held_on: await day(lab, -7), notes: '앞회의비밀이야기' }, [['견적 다시 보내기', 'kim', await day(lab, 1)]]); assert.equal((await park.get(`/meetings/${one}`)).status, 404); assert.equal((await act(park, (await actions(one))[0], 'done')).status, 404);
  const two = await make(lee, { series: await series(one), people: String(id.park) }); const t = await page(park, two); assert.match(t, /견적 다시 보내기/); assert.doesNotMatch(t, /앞회의비밀이야기/); assert.doesNotMatch(t, new RegExp(`/meetings/${one}\\b`)); assert.equal((await park.get(`/meetings/${one}`)).status, 404); assert.equal((await seo.get(`/meetings/${two}`)).status, 404, '이번에 참석하지 않은 부서장');
});

test('핵심: 회의록을 고쳐도 할 일이 또 생기지 않는다. 고치는 것은 적은 사람만', async () => {
  const n = await make(lee, { decisions: '금요일에 보낸다\n\n값은 그대로' }, [['견적', 'kim', await day(lab, 1)]]); assert.equal([...(await page(kim, n)).matchAll(/data-decision/g)].length, 2); const edit = async (who, over = {}) => { await who.get(`/meetings/${n}`); return who.post(`/meetings/${n}/edit`, { notes: '고침', decisions: '금요일에 보낸다', rev: String((await row('SELECT rev FROM meetings WHERE id = $1', [n])).rev), ...over }); };
  assert.equal((await edit(kim)).status, 403); assert.equal((await edit(lee, { rev: '99' })).status, 409); assert.equal((await edit(lee)).status, 302); assert.equal(await count('meeting_actions'), 1); assert.equal([...(await page(kim, n)).matchAll(/data-decision/g)].length, 1);
});

test('경계: 맡은 사람과 회의록을 적은 사람만 끝낸다. 안 하기로 하거나 미루려면 까닭이 있어야', async () => {
  const n = (await actions(await make(lee, {}, [['견적', 'kim', await day(lab, 1)]])))[0]; assert.equal((await act(seo, n, 'done')).status, 403); assert.equal((await act(kim, n, 'drop')).status, 400); assert.equal((await act(kim, n, 'due', { due_on: await day(lab, 5) })).status, 400);
  assert.equal((await act(kim, n, 'due', { due_on: await day(lab, 5), note: '거래처 휴가' })).status, 302); assert.equal((await a(n)).due, await day(lab, 5)); assert.equal((await act(lee, n, 'drop', { note: '필요 없어짐' })).status, 302); assert.equal((await act(kim, n, 'done')).status, 409); await assert.rejects(lab.sql('DELETE FROM meeting_action_log'));
});

test('경계: 참석한 적 없는 묶음은 고를 수 없고, 이름이 같아도 합쳐지지 않는다', async () => {
  const one = await make(lee, {}, [['견적', 'kim', await day(lab, 1)]]); assert.equal(await make(park, { series: await series(one), people: '' }), 404); const other = await make(park, { series_name: '월요일 영업 회의', people: '' }); assert.notEqual(await series(other), await series(one)); assert.deepEqual(carried(await page(park, other)), []);
});

test('경계: 고르는 규칙은 날짜순이고, 동시에 적어도 회의마다 이어진다', async () => {
  const l = [{ id: 1, status: 'open', due_on: '2027-01-20' }, { id: 2, status: 'open', due_on: '2027-01-08' }, { id: 3, status: 'open', due_on: '2027-01-11' }]; const r = M.carriedToShow(l, '2027-01-11'); assert.deepEqual(r.top.map((x) => x.id), [2, 3, 1]); assert.deepEqual(r.rest, []);
  const one = await make(lee, {}, [['견적', 'kim', await day(lab, 1)]]), s = await series(one); const two = await Promise.all([make(lee, { series: s }), make(kim, { series: s, people: String(id.lee) })]); for (const n of two) assert.deepEqual(carried(await page(lee, n)), await actions(one));
});

test('경계: 두 번 눌러도 회의는 하나. 홈에 나오고, 퇴사한 사람의 일은 다른 참석자로 바꾼다', async () => {
  const h = hiddenFields((await lee.get('/meetings/new')).text), f = { ...h, series: '', series_name: '주간 회의', held_on: await day(lab, 0), people: `${id.kim},${id.seo}`, notes: '글자비밀', decisions: '', action_1: '견적', owner_1: String(id.kim), due_1: await day(lab, 1) }; const r = await Promise.all([1, 2].map(() => lee.post('/meetings', f))); assert.ok(r.every((x) => x.status === 302)); assert.equal(await count('meetings'), 1); assert.equal(await count('meeting_actions'), 1);
  const n = (await actions(idOf(r[0].location)))[0]; assert.match(main((await kim.get('/')).text), new RegExp(`data-todo="action-${n}"`)); assert.equal((await act(lee, n, 'owner', { owner_id: String(id.seo) })).status, 409, '아직 재직 중'); await offboardUser(lab.pool, { userId: id.kim }); assert.match(await page(lee, idOf(r[0].location)), /맡은 사람 없음/); assert.equal((await act(lee, n, 'owner', { owner_id: String(id.seo) })).status, 302); assert.equal((await a(n)).owner_id, id.seo);
  assert.equal(Number((await row(`SELECT count(*) AS n FROM audit_events WHERE detail::text ~ '글자비밀|견적'`)).n), 0);
});
