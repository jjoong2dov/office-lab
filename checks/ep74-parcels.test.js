// 74편 확인: 대신 가져간 것과 본인이 받은 것은 다르고, 누가 언제 가져갔는지 받을 사람에게 보인다.
import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { startLab } from './helper.js';
import { main, ids, hiddenFields } from './approvals-helper.js';
import { day, idOf } from './orders-helper.js';

let lab, id, kim, lee, moon, park, seo;
const row = async (sql, p) => (await lab.sql(sql, p))[0];
const p = (n) => row('SELECT *, owner_id::int AS owner, holder_id::int AS holder FROM parcels WHERE id = $1', [n]);
const make = async (f = {}, who = moon) => { const h = hiddenFields((await who.get('/parcels/new')).text); const r = await who.post('/parcels', { ...h, owner_id: String(id.kim), kind: 'parcel', place: '1층 안내실 둘째 선반', arrived_on: await day(lab, 0), ...f }); return r.status === 302 ? idOf(r.location) : r.status; };
const act = async (who, n, what, f = {}) => { await who.get('/parcels'); return who.post(`/parcels/${n}/${what}`, { rev: String((await p(n)).rev), ...f }); };
const line = async (who, box, n) => main((await who.get(`/parcels?box=${box}`)).text).match(new RegExp(`<tr[^>]*data-parcel="${n}"[^>]*>`))?.[0] ?? '';
const home = async (who, n) => new RegExp(`data-todo="parcel-${n}"`).test(main((await who.get('/')).text));
const kinds = async (n) => (await lab.sql('SELECT kind FROM parcel_events WHERE parcel_id = $1 ORDER BY id', [n])).map((r) => r.kind);

beforeEach(async () => { lab = await startLab(); id = await ids(lab); [kim, lee, moon, park, seo] = await Promise.all(['kim', 'lee', 'moon', 'park', 'seo'].map((u) => lab.as(u))); });
afterEach(async () => { await lab?.stop(); });

test('핵심: 도착한 것을 적으면 받을 사람 홈에 나오고, 본인이 가져가면 끝난다', async () => {
  const n = await make(); assert.equal(await home(kim, n), true); assert.equal(await home(lee, n), false); assert.match(await line(kim, 'mine', n), /data-status="here"/);
  assert.equal((await act(kim, n, 'take')).status, 302); const x = await p(n); assert.equal(x.status, 'done'); assert.equal(x.holder, null); assert.equal(await home(kim, n), false); assert.deepEqual(await kinds(n), ['arrive', 'take']);
});

test('핵심: 같은 부서 사람이 가져가면 끝난 것이 아니라, 누가 가지고 있는지 받을 사람에게 보인다', async () => {
  const n = await make(); assert.notEqual(await line(lee, 'team', n), ''); assert.equal((await act(lee, n, 'take')).status, 302); const x = await p(n); assert.equal(x.status, 'held'); assert.equal(x.holder, id.lee);
  assert.equal(await home(kim, n), true, '아직 본인이 받지 않았다'); assert.match(main((await kim.get(`/parcels/${n}`)).text), /이도윤/); assert.equal((await act(lee, n, 'got')).status, 403, '대신 가져간 사람은 끝낼 수 없다');
  assert.equal((await act(kim, n, 'got')).status, 302); assert.equal((await p(n)).status, 'done'); assert.equal(await home(kim, n), false); assert.deepEqual(await kinds(n), ['arrive', 'take', 'got']);
});

test('핵심: 가져갈 수 있는 사람은 본인과 같은 부서다', async () => {
  const { canTakeParcel } = await import('../src/policy.js'); const x = { kind: 'parcel', owner_id: 1, owner_department_id: 10 };
  assert.equal(canTakeParcel({ id: 1, departmentId: 10 }, x), true); assert.equal(canTakeParcel({ id: 2, departmentId: 10 }, x), true); assert.equal(canTakeParcel({ id: 3, departmentId: 20 }, x), false); assert.equal(canTakeParcel(null, x), false); assert.equal(canTakeParcel({ id: '1', departmentId: 20 }, x), true, '번호가 글자로 와도 본인이다');
  const n = await make(); assert.equal((await act(moon, n, 'take')).status, 403, '경영지원팀은 보지만 가져가지는 못한다'); assert.equal((await act(park, n, 'take')).status, 404, '다른 부서에는 없는 주소'); assert.equal((await park.get(`/parcels/${n}`)).status, 404);
});

test('경계: 두 사람이 동시에 가져가도 한 사람만 된다', async () => {
  const n = await make(); await Promise.all([lee.get('/parcels'), seo.get('/parcels')]); const rev = String((await p(n)).rev);
  const r = await Promise.all([lee, seo].map((w) => w.post(`/parcels/${n}/take`, { rev }))); assert.deepEqual(r.map((x) => x.status).sort(), [302, 409]); assert.equal((await kinds(n)).filter((k) => k === 'take').length, 1);
  const who = (await p(n)).holder === id.lee ? '이도윤' : '서민재'; assert.match(r.find((x) => x.status === 409).text, new RegExp(who));
});

test('경계: 잘못 가져간 것은 다시 두고, 두 기록이 모두 남는다', async () => {
  const n = await make(); await act(lee, n, 'take'); assert.equal((await act(kim, n, 'putback', { place: '회의실' })).status, 403); assert.equal((await act(lee, n, 'putback', { place: ' ' })).status, 400); assert.equal((await act(lee, n, 'putback', { place: '2층 복사기 옆' })).status, 302);
  const x = await p(n); assert.equal(x.status, 'here'); assert.equal(x.place, '2층 복사기 옆'); assert.equal(x.holder, null); assert.deepEqual(await kinds(n), ['arrive', 'take', 'putback']); assert.equal((await act(lee, n, 'putback', { place: '또' })).status, 409);
  await act(kim, n, 'take'); assert.equal((await act(kim, n, 'putback', { place: '1층' })).status, 409, '본인이 받은 것은 끝난 것');
});

test('거부: 돌려보내기는 경영지원팀이 까닭을 적고, 가져간 것은 돌려보내지 못한다', async () => {
  const n = await make(); assert.equal((await act(kim, n, 'back', { reason: '모름' })).status, 403); assert.equal((await act(moon, n, 'back', { reason: ' ' })).status, 400); await act(lee, n, 'take'); assert.equal((await act(moon, n, 'back', { reason: '주소가 틀림' })).status, 409);
  const m = await make(); assert.equal((await act(moon, m, 'back', { reason: '주소가 틀림' })).status, 302); assert.equal((await p(m)).status, 'back'); assert.equal(await home(kim, m), false); assert.equal((await kim.get('/parcels?box=all')).status, 403); assert.equal((await act(moon, m, 'move', { place: '창고' })).status, 409);
});

test('경계: 이레가 지나도 있으면 오래 있음이고, 오늘이나 지난 7일만 적는다', async () => {
  const n = await make(); assert.match(await line(moon, 'all', n), /data-old="0"/); await lab.sql('UPDATE parcels SET arrived_on = $2 WHERE id = $1', [n, await day(lab, -7)]); assert.match(await line(moon, 'all', n), /data-old="0"/, '7일 전 도착'); await lab.sql('UPDATE parcels SET arrived_on = $2 WHERE id = $1', [n, await day(lab, -8)]); assert.match(await line(moon, 'all', n), /data-old="1"/);
  assert.equal(await make({ arrived_on: await day(lab, 1) }), 400); assert.equal(await make({ arrived_on: await day(lab, -8) }), 400); assert.equal(await make({ kind: 'food' }), 400); assert.equal(await make({ place: ' ' }), 400); assert.equal(await make({ owner_id: '99999' }), 400);
});

test('경계: 두 번 눌러도 한 건, 옛 화면이면 409, 이력은 고칠 수 없고 감사 기록에 글이 없다', async () => {
  const h = hiddenFields((await moon.get('/parcels/new')).text), f = { ...h, owner_id: String(id.kim), kind: 'mail', place: '둔곳글자', arrived_on: await day(lab, 0) }; const r = await Promise.all([1, 2].map(() => moon.post('/parcels', f))); assert.ok(r.every((x) => x.status === 302)); assert.equal(r[0].location, r[1].location);
  const n = idOf(r[0].location); assert.equal((await act(kim, n, 'take', { rev: '99' })).status, 409); await assert.rejects(lab.sql('DELETE FROM parcel_events')); await assert.rejects(lab.sql(`UPDATE parcel_events SET kind = 'got'`)); assert.equal(Number((await row(`SELECT count(*) AS n FROM audit_events WHERE detail::text LIKE '%둔곳글자%'`)).n), 0);
});
