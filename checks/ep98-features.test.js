// 98편 확인: 끄면 메뉴·주소·저장·홈이 함께 닫히고, 자료는 그대로 있어 다시 켜면 보인다.
import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { startLab } from './helper.js';
import { main, ids, hiddenFields } from './approvals-helper.js';
import { day } from './orders-helper.js';

const row = async (sql, p) => (await lab.sql(sql, p))[0];
const tagOf = (html, ...want) => (html.match(/<\w+[^>]*>/g) ?? []).find((t) => want.every((w) => t.includes(w))) ?? '';
const attr = (tag, name) => tag.match(new RegExp(`${name}="([^"]*)"`))?.[1];
let lab, id, choi, lee, moon, F;
const f = (key) => row('SELECT * FROM features WHERE key = $1', [key]);
const turn = async (key, state, reason = '우리 회사는 안 씀', who = choi, extra = {}) => { await who.get('/admin/features'); return who.post(`/admin/features/${key}`, { rev: String((await f(key)).rev), state, reason, ...extra }); };
const book = async (who, n = 1, start = '10:00', end = '11:00') => { const h = hiddenFields((await who.get('/rooms/new')).text); const [r] = await lab.sql('SELECT id FROM rooms WHERE active ORDER BY id LIMIT 1'); return who.post('/rooms/bookings', { ...h, room: String(r.id), on: await day(lab, n), start, end, title: '자료 검토' }); };
const parcel = async () => { const h = hiddenFields((await moon.get('/parcels/new')).text); return moon.post('/parcels', { ...h, owner_id: String(id.lee), kind: 'parcel', place: '안내실', arrived_on: await day(lab, 0) }); };
const inMenu = async (who, href) => (await who.get('/')).text.split('<main>')[0].includes(`href="${href}"`);
const line = async (key) => tagOf(main((await choi.get('/admin/features')).text), `data-feature="${key}"`);

beforeEach(async () => { lab = await startLab(); id = await ids(lab); F = await import('../src/features.js'); [choi, lee, moon] = await Promise.all(['choi', 'lee', 'moon'].map((u) => lab.as(u))); });

test('핵심: 끄면 메뉴와 주소가 함께 닫히고, 시스템 관리자에게도 닫힌다', async () => {
  assert.equal(await inMenu(lee, '/vehicles'), true); assert.equal((await turn('vehicles', 'off')).status, 302); assert.equal((await f('vehicles')).state, 'off');
  for (const who of [lee, choi]) { assert.equal(await inMenu(who, '/vehicles'), false); for (const u of ['/vehicles', '/vehicles/new', '/vehicles/1']) { const r = await who.get(u); assert.equal(r.status, 404, u); assert.match(r.text, /data-feature-off="vehicles"/); assert.match(r.text, /지금 쓰지 않는 업무입니다/); assert.doesNotMatch(r.text, /우리 회사는 안 씀/); } }
  assert.equal((await lee.get('/rooms')).status, 200); assert.equal(await inMenu(lee, '/rooms'), true);
});

test('핵심: 꺼진 업무에는 저장도 안 되고, 다시 켜면 있던 자료가 그대로 보인다', async () => {
  assert.equal((await parcel()).status, 302); const n = Number((await row('SELECT max(id) AS n FROM parcels')).n); await lee.get('/parcels'); assert.equal((await lee.post(`/parcels/${n}/take`, { rev: '1' })).status, 302);
  assert.equal((await turn('parcels', 'off')).status, 302); assert.equal((await moon.post('/parcels', { owner_id: String(id.lee), kind: 'parcel', place: '안내실', arrived_on: await day(lab, 0) })).status, 404); assert.equal(Number((await row('SELECT count(*) AS n FROM parcels')).n), 1);
  assert.equal((await turn('parcels', 'on', '')).status, 302); assert.equal((await lee.get(`/parcels/${n}`)).status, 200); assert.equal(await inMenu(lee, '/parcels'), true);
});

test('핵심: 남은 일이 있으면 끌 수 없고 몇 건인지 보인다', async () => {
  assert.equal((await book(lee)).status, 302); assert.equal(attr(await line('rooms'), 'data-left'), '1'); assert.equal((await turn('rooms', 'off')).status, 409); assert.equal((await f('rooms')).state, 'on'); assert.equal((await lee.get('/rooms')).status, 200);
  const b = await row('SELECT id FROM room_bookings'); await lee.get(`/rooms?on=${await day(lab, 1)}`); assert.equal((await lee.post(`/rooms/bookings/${b.id}/cancel`, {})).status, 302); assert.equal(attr(await line('rooms'), 'data-left'), '0'); assert.equal((await turn('rooms', 'off')).status, 302);
  assert.equal(F.canTurnOff(0), true); assert.equal(F.canTurnOff(1), false);
});

test('경계: 교육은 오늘 여는 것까지, 택배는 아직 못 받은 것이 남은 일이다', async () => {
  const course = async (n) => lab.sql(`INSERT INTO courses(name, held_on, place, seats, wait_max, closes_on, owner_id) VALUES ('안전 교육', $1, '회의실', 5, 0, $1, $2)`, [await day(lab, n), id.moon]);
  await course(-1); assert.equal(attr(await line('courses'), 'data-left'), '0'); await course(0); assert.equal(attr(await line('courses'), 'data-left'), '1'); assert.equal((await turn('courses', 'off')).status, 409);
  await parcel(); assert.equal(attr(await line('parcels'), 'data-left'), '1'); assert.equal((await turn('parcels', 'off')).status, 409); assert.equal(attr(await line('vehicles'), 'data-left'), '0');
});

test('경계: 끄는 것과 새로 저장하는 것이 동시에 와도 꺼진 업무에 남은 일이 생기지 않는다', async () => {
  const [a, b] = await Promise.all([turn('rooms', 'off'), book(lee)]); assert.ok((a.status === 302 && b.status === 404) || (a.status === 409 && b.status === 302), `${a.status} ${b.status}`);
  const left = Number((await row('SELECT count(*) AS n FROM room_bookings WHERE cancelled_at IS NULL')).n); const { state } = await f('rooms'); assert.ok(!(state === 'off' && left > 0), `${state} ${left}`); assert.ok(state === 'off' || left === 1);
});

test('경계: 시스템 관리자만 바꾸고, 까닭·상태·옛 화면을 본다', async () => {
  assert.equal((await lee.get('/admin/features')).status, 404); assert.equal((await turn('courses', 'off', '안 씀', lee)).status, 404); assert.equal((await turn('courses', 'off', '')).status, 400); assert.equal((await turn('courses', 'off', '가'.repeat(201))).status, 400); assert.equal((await turn('courses', 'on')).status, 409);
  await choi.get('/admin/features'); assert.equal((await choi.post('/admin/features/approvals', { rev: '1', state: 'off', reason: '안 씀' })).status, 404); const old = String((await f('courses')).rev); assert.equal((await turn('courses', 'off')).status, 302); assert.equal((await turn('courses', 'on', '', choi, { rev: old })).status, 409); assert.equal(attr(await line('courses'), 'data-state'), 'off');
  await assert.rejects(lab.sql('UPDATE feature_events SET reason = NULL')); await assert.rejects(lab.sql('DELETE FROM feature_events'));
  const ev = JSON.stringify(await lab.sql(`SELECT * FROM audit_events WHERE action IN ('feature.on', 'feature.off')`)); assert.match(ev, /feature\.off/); assert.doesNotMatch(ev, /우리 회사는/);
});
afterEach(async () => { await lab?.stop(); });
