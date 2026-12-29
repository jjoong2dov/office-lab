// 22편 확인: 같은 회의실의 겹치는 시간은 동시에 눌러도 하나만 예약된다.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startLab } from './helper.js';
import { ids, main } from './approvals-helper.js';
import { freeSlots } from '../src/room-times.js';

let lab, id, room, D;
before(async () => {
  lab = await startLab(); id = await ids(lab);
  room = Object.fromEntries((await lab.sql('SELECT id::int AS id, name FROM rooms')).map((r) => [r.name, r.id]));
  D = await day(10);
});
after(async () => { await lab.stop(); });

const day = async (n) => (await lab.sql(`SELECT to_char((now() AT TIME ZONE 'Asia/Seoul')::date + $1::int, 'YYYY-MM-DD') AS d`, [n]))[0].d;
const book = async (who, start, end, extra = {}) => {
  await who.get('/rooms/new');
  return who.post('/rooms/bookings', { room: String(room['큰 회의실']), on: D, start, end, title: '자료 검토', ...extra });
};
const list = (where = 'true', values = []) => lab.sql(
  `SELECT id::int AS id, to_char(starts_at AT TIME ZONE 'Asia/Seoul', 'HH24:MI') AS s, user_id::int AS user_id FROM room_bookings
    WHERE cancelled_at IS NULL AND to_char(starts_at AT TIME ZONE 'Asia/Seoul', 'YYYY-MM-DD') = '${D}' AND ${where} ORDER BY starts_at, id`, values);
const cancel = async (who, no) => { await who.get(`/rooms?on=${D}`); return who.post(`/rooms/bookings/${no}/cancel`, {}); };

test('핵심: 두 사람이 같은 시간을 동시에 예약해도 하나만 된다', async () => {
  const [lee, jung] = [await lab.as('lee'), await lab.as('jung')];
  await Promise.all([lee.get('/rooms/new'), jung.get('/rooms/new')]);
  const res = await Promise.all([0, 1, 2, 3, 4, 5].map((n) => (n % 2 ? lee : jung).post('/rooms/bookings',
    { room: String(room['큰 회의실']), on: D, start: '10:00', end: '11:00', title: `회의 ${n}` })));
  assert.deepEqual(res.map((r) => r.status).sort(), [302, 409, 409, 409, 409, 409]);
  assert.equal((await list()).length, 1);
});

test('경계: 끝나는 시각과 시작하는 시각이 같으면 되고, 30분이라도 겹치면 안 된다', async () => {
  const kim = await lab.as('kim');
  assert.equal((await book(kim, '11:00', '12:00')).status, 302);
  assert.equal((await book(kim, '09:30', '10:00')).status, 302);
  assert.equal((await book(kim, '11:30', '12:30')).status, 409);
  assert.equal((await book(kim, '08:00', '12:00')).status, 409, '감싸는 예약');
  assert.equal((await book(kim, '10:00', '11:00', { room: String(room['작은 회의실']) })).status, 302, '다른 회의실');
});

test('정상: 겹치면 쓰던 내용과 비어 있는 시간을 알려 준다', async () => {
  const han = await lab.as('han');
  const r = await book(han, '10:00', '11:00', { title: '상반기 계획' });
  assert.equal(r.status, 409);
  const html = main(r.text);
  assert.match(html, /상반기 계획/);
  const free = [...html.matchAll(/data-free="(\d\d:\d\d)"/g)].map((m) => m[1]);
  assert.ok(free.length >= 1 && free.length <= 3);
  const taken = (await list('room_id = $1', [room['큰 회의실']])).map((b) => b.s);
  assert.ok(free.every((f) => !taken.includes(f)));
  assert.equal((await book(han, free[0], `${String(Number(free[0].slice(0, 2)) + 1).padStart(2, '0')}${free[0].slice(2)}`)).status, 302);
});

test('정상: 비어 있는 시간 계산을 손으로 센 값과 견준다', () => {
  const free = freeSlots([{ start: '09:00', end: '18:00' }], 60).map((s) => `${s.start}-${s.end}`);
  assert.deepEqual(free, ['08:00-09:00', '18:00-19:00', '18:30-19:30', '19:00-20:00']);
  assert.deepEqual(freeSlots([{ start: '08:00', end: '20:00' }], 30), []);
  assert.equal(freeSlots([], 240).length, 17);
});

test('핵심: 취소하면 그 시간을 다시 예약할 수 있고, 지난 예약 줄은 남는다', async () => {
  const [moon, lee] = [await lab.as('moon'), await lab.as('lee')];
  const other = { room: String(room['상담실']) };
  assert.equal((await book(moon, '15:00', '16:00', other)).status, 302);
  const [b] = await list('room_id = $1', [room['상담실']]);
  assert.equal((await cancel(lee, b.id)).status, 403);
  assert.equal((await book(lee, '15:00', '16:00', other)).status, 409);
  assert.equal((await cancel(moon, b.id)).status, 302);
  assert.equal((await cancel(moon, b.id)).status, 409);
  assert.equal((await book(lee, '15:00', '16:00', other)).status, 302);
  assert.equal((await lab.sql('SELECT cancelled_at FROM room_bookings WHERE id = $1', [b.id])).length, 1);
  assert.equal((await cancel(moon, 99999999)).status, 404);
  const log = await lab.sql(`SELECT action, result FROM audit_events WHERE resource_type = 'room_booking' AND resource_id::text = $1 ORDER BY id`, [String(b.id)]);
  assert.deepEqual(log.map((l) => `${l.action}:${l.result}`), ['room.book:ok', 'room.cancel:denied', 'room.cancel:ok']);
});

test('거부: 규칙에 안 맞는 시간은 400 이고 줄이 생기지 않는다', async () => {
  const park = await lab.as('park');
  const n = (await lab.sql('SELECT count(*) AS n FROM room_bookings'))[0].n;
  for (const [s, e, extra] of [['13:00', '17:30'], ['13:00', '13:00'], ['14:00', '13:00'], ['13:10', '14:00'], ['07:30', '08:30'], ['19:30', '20:30'], ['25:00', '26:00'],
    ['13:00', '14:00', { title: ' ' }], ['13:00', '14:00', { title: '가'.repeat(101) }], ['13:00', '14:00', { room: '9999' }], ['13:00', '14:00', { on: '2027-02-30' }]]) {
    assert.equal((await book(park, s, e, extra)).status, 400, `${s} ${e}`);
  }
  assert.equal((await book(park, '13:00', '14:00', { on: await day(-1) })).status, 400);
  assert.equal((await book(park, '13:00', '14:00', { on: await day(31) })).status, 400);
  assert.equal((await lab.sql('SELECT count(*) AS n FROM room_bookings'))[0].n, n);
  assert.equal((await book(park, '13:00', '14:00', { on: await day(30) })).status, 302);
  assert.equal((await book(park, '13:00', '17:00')).status, 302, '딱 4시간');
});

test('정상: 하루 시간표에 제목과 예약한 사람이 보이고, 제목의 태그는 글자로 나온다', async () => {
  const [lee, kim] = [await lab.as('lee'), await lab.as('kim')];
  assert.equal((await book(lee, '17:00', '18:00', { title: '<b>주간</b> 회의' })).status, 302);
  const html = main((await kim.get(`/rooms?on=${D}`)).text);
  assert.match(html, /&lt;b&gt;주간/); assert.match(html, /이도윤/); assert.match(html, /17:00/);
  assert.equal((await kim.get('/rooms?on=엉뚱')).status, 200);
  assert.match(main((await kim.get('/rooms/new')).text), /모두에게 보입니다/);
});

test('거부: 겹치는 줄은 DB 에 직접 넣어도 들어가지 않고, 예약 시각은 고칠 수 없다', async () => {
  const [b] = await list('room_id = $1', [room['큰 회의실']]);
  await assert.rejects(lab.sql(`INSERT INTO room_bookings(room_id, user_id, title, starts_at, ends_at)
    SELECT room_id, user_id, 'x', starts_at, ends_at FROM room_bookings WHERE id = $1`, [b.id]), { code: '23P01' });
  await assert.rejects(lab.sql(`UPDATE room_bookings SET ends_at = ends_at + interval '30 minutes' WHERE id = $1`, [b.id]));
  await assert.rejects(lab.sql('DELETE FROM room_bookings WHERE id = $1', [b.id]));
});
