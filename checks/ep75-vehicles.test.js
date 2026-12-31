// 75편 확인: 앞 기록과 다르면 두 숫자를 그대로 남기고, 작은 것은 언제나 확인할 것에 나온다.
import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { startLab } from './helper.js';
import { main, ids, hiddenFields } from './approvals-helper.js';
import { day } from './orders-helper.js';

let lab, id, car, kim, lee, moon, V;
const row = async (sql, p) => (await lab.sql(sql, p))[0];
const trips = () => lab.sql('SELECT *, driver_id::int AS driver, start_km::int AS s, end_km::int AS e, prev_km::int AS prev FROM vehicle_trips WHERE vehicle_id = $1 ORDER BY id', [car]);
const last = async () => (await trips()).at(-1);
const start = async (who, km, f = {}) => { const h = hiddenFields((await who.get(`/vehicles/${car}`)).text); return who.post(`/vehicles/${car}/trips`, { ...h, start_km: String(km), purpose: '거래처 방문', gap_reason: '', ...f }); };
const act = async (who, t, what, f = {}) => { await who.get('/vehicles'); return who.post(`/vehicles/trips/${t.id}/${what}`, { rev: String((await row('SELECT rev FROM vehicle_trips WHERE id = $1', [t.id])).rev), ...f }); };
const drive = async (who, from, to, why = '') => { const r = await start(who, from, { gap_reason: why }); assert.equal(r.status, 302, r.text?.slice(0, 200)); const e = await act(who, await last(), 'end', { end_km: String(to) }); assert.equal(e.status, 302); return last(); };
const gaps = async () => (main((await moon.get('/vehicles')).text).match(/<tr[^>]*data-gap="\d+"[^>]*>/g) ?? []).map((t) => [Number(t.match(/data-gap="(\d+)"/)[1]), t.match(/data-gap-kind="(\w+)"/)[1]]);

// 한 태그에 이 속성들이 모두 있나(순서는 상관없다)
const has = (html, ...want) => (html.match(/<\w+[^>]*>/g) ?? []).some((t) => want.every((w) => t.includes(w)));

beforeEach(async () => {
  lab = await startLab(); id = await ids(lab); V = await import('../src/vehicles.js'); [kim, lee, moon] = await Promise.all(['kim', 'lee', 'moon'].map((u) => lab.as(u)));
  await moon.get('/vehicles/new'); const r = await moon.post('/vehicles', { name: '확인용 차', start_km: '1000' }); assert.equal(r.status, 302); car = (await row(`SELECT id FROM vehicles WHERE name = '확인용 차'`)).id;
});
afterEach(async () => { await lab?.stop(); });

test('핵심: 앞 기록과 이어지면 그냥 되고, 돌아오면 다음 사람의 앞 기록이 된다', async () => {
  const t = await drive(lee, 1000, 1030); assert.equal(t.prev, 1000); assert.equal(t.e, 1030); assert.equal(t.driver, id.lee); const u = await drive(kim, 1030, 1040); assert.equal(u.prev, 1030); assert.ok(has(main((await lee.get('/vehicles')).text), `data-vehicle="${car}"`, 'data-out="0"', 'data-km="1040"')); assert.deepEqual(await gaps(), []);
});

test('핵심: 다르면 한 번 멈추고, 까닭을 적으면 두 숫자가 그대로 남는다', async () => {
  await drive(lee, 1000, 1030); const r = await start(kim, 1070); assert.equal(r.status, 400); const m = main(r.text); assert.match(m, /1,?030/); assert.match(m, /40/); assert.match(m, /value="1070"/); assert.match(m, /거래처 방문/); assert.equal((await trips()).length, 1);
  assert.equal((await start(kim, 1070, { gap_reason: '모름' })).status, 302); const [a, b] = await trips(); assert.equal(a.e, 1030, '앞 사람의 기록은 그대로'); assert.equal(b.s, 1070); assert.equal(b.prev, 1030); assert.equal(b.gap_reason, '모름');
});

test('핵심: 작은 것은 언제나, 큰 것은 1km 부터 확인할 것이다', async () => {
  assert.equal(V.gapToCheck({ prev_km: 1030, start_km: 1030 }), null); assert.equal(V.gapToCheck({ prev_km: 1030, start_km: 1031 }), 'more'); assert.equal(V.gapToCheck({ prev_km: 1030, start_km: 1029 }), 'less');
  await drive(lee, 1000, 1030); const a = await drive(kim, 1031, 1050, '주차장 옮김'), b = await drive(lee, 1045, 1060, '앞이 잘못 적힘'); assert.deepEqual((await gaps()).sort((x, y) => x[0] - y[0]), [[Number(a.id), 'more'], [Number(b.id), 'less']]);
  assert.equal((await act(kim, a, 'check', { note: '봄' })).status, 403); assert.equal((await act(moon, a, 'check', { note: ' ' })).status, 400); assert.equal((await act(moon, a, 'check', { note: '물어봄' })).status, 302); assert.deepEqual(await gaps(), [[Number(b.id), 'less']]); assert.equal((await trips())[1].s, 1031);
});

test('경계: 차 하나에 열린 운행은 하나다', async () => {
  const f = await Promise.all([kim, lee].map(async (w) => ({ ...hiddenFields((await w.get(`/vehicles/${car}`)).text), start_km: '1000', purpose: '은행', gap_reason: '' }))); const r = await Promise.all([kim, lee].map((w, i) => w.post(`/vehicles/${car}/trips`, f[i])));
  assert.deepEqual(r.map((x) => x.status).sort(), [302, 409]); assert.equal((await trips()).length, 1); assert.equal((await start(moon, 1000)).status, 409); await moon.get('/vehicles'); assert.equal((await moon.post(`/vehicles/${car}/stop`, {})).status, 409);
});

test('거부: 돌아온 계기판이 떠날 때보다 작거나 너무 크면 저장하지 않는다', async () => {
  await start(lee, 1000); const t = await last(); assert.equal((await act(lee, t, 'end', { end_km: '999' })).status, 400); assert.equal((await act(lee, t, 'end', { end_km: '3001' })).status, 400); assert.equal((await act(lee, t, 'end', { end_km: '12.5' })).status, 400); assert.equal((await act(kim, t, 'end', { end_km: '1010' })).status, 403);
  assert.equal((await act(lee, t, 'end', { end_km: '1000' })).status, 302, '움직이지 않아도 된다'); assert.equal((await act(lee, t, 'end', { end_km: '1010' })).status, 409); await start(kim, 1000); assert.equal((await act(moon, await last(), 'end', { end_km: '1005' })).status, 302, '경영지원팀이 대신'); assert.equal(Number((await last()).ended_by), id.moon);
});

test('경계: 잘못 적은 끝은 같은 날, 뒤 운행이 없을 때만 고치고 앞의 숫자가 남는다', async () => {
  const t = await drive(lee, 1000, 1300); assert.equal((await act(kim, t, 'fix', { end_km: '1030', reason: '오타' })).status, 403); assert.equal((await act(lee, t, 'fix', { end_km: '1030', reason: ' ' })).status, 400); assert.equal((await act(lee, t, 'fix', { end_km: '990', reason: '오타' })).status, 400); assert.equal((await act(lee, t, 'fix', { end_km: '1030', reason: '오타' })).status, 302);
  assert.equal((await last()).e, 1030); const x = await row('SELECT old_km::int AS a, new_km::int AS b FROM vehicle_trip_fixes WHERE trip_id = $1', [t.id]); assert.deepEqual(x, { a: 1300, b: 1030 }); await assert.rejects(lab.sql('DELETE FROM vehicle_trip_fixes')); await assert.rejects(lab.sql('UPDATE vehicle_trip_fixes SET new_km = 1')); assert.equal((await act(lee, t, 'fix', { end_km: '3001', reason: '오타' })).status, 400);
  await start(kim, 1030); assert.equal((await act(lee, t, 'fix', { end_km: '1031', reason: '오타' })).status, 409); const u = await last(); await act(kim, u, 'end', { end_km: '1040' }); await lab.sql('UPDATE vehicle_trips SET out_on = $2, in_on = $2 WHERE id = $1', [u.id, await day(lab, -1)]); assert.equal((await act(kim, u, 'fix', { end_km: '1041', reason: '오타' })).status, 409, '돌아온 날이 지났다');
});

test('거부: 누가 어디에 갔는지는 탄 사람과 경영지원팀만 본다', async () => {
  await start(lee, 1000, { purpose: '가는곳글자' }); assert.match((await moon.get(`/vehicles/${car}`)).text, /가는곳글자/); assert.match((await lee.get(`/vehicles/${car}`)).text, /가는곳글자/); const t = main((await kim.get(`/vehicles/${car}`)).text); assert.doesNotMatch(t, /가는곳글자|이도윤/); assert.ok(has(main((await kim.get('/vehicles')).text), `data-vehicle="${car}"`, 'data-out="1"'));
  await kim.get('/vehicles'); assert.equal((await kim.post('/vehicles', { name: '몰래', start_km: '1' })).status, 403); assert.equal(Number((await row(`SELECT count(*) AS n FROM audit_events WHERE detail::text LIKE '%가는곳글자%'`)).n), 0);
});

test('경계: 어제 떠나서 안 돌아온 것만 홈에 나오고, 두 번 눌러도 한 번 떠난다', async () => {
  const h = hiddenFields((await lee.get(`/vehicles/${car}`)).text), f = { ...h, start_km: '1000', purpose: '은행', gap_reason: '' }; const r = [await lee.post(`/vehicles/${car}/trips`, f), await lee.post(`/vehicles/${car}/trips`, f)]; assert.ok(r.every((x) => x.status === 302)); assert.equal((await trips()).length, 1);
  const t = await last(), re = new RegExp(`data-todo="trip-${t.id}"`); assert.doesNotMatch((await lee.get('/')).text, re); await lab.sql('UPDATE vehicle_trips SET out_on = $2 WHERE id = $1', [t.id, await day(lab, -1)]); assert.match((await lee.get('/')).text, re); assert.doesNotMatch((await kim.get('/')).text, re);
});
