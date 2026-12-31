// 51편 확인: 휴가·회의는 원래 있던 곳에서 읽고, 까닭과 제목은 다른 사람에게 나가지 않는다.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startLab } from './helper.js';
import { main, ids, submitDoc, act } from './approvals-helper.js';

let lab, id, kim, lee, seo, park, D, D2, weekBoard;
const row = async (sql, p) => (await lab.sql(sql, p))[0];
const today = async () => (await row(`SELECT to_char((now() AT TIME ZONE 'Asia/Seoul')::date, 'YYYY-MM-DD') AS d`)).d;
const shift = (d, n) => new Date(Date.parse(d) + n * 86400e3).toISOString().slice(0, 10);
const monday = (d) => shift(d, -((new Date(d).getUTCDay() + 6) % 7));
const add = async (who, f) => { await who.get('/calendar/new'); return who.post('/calendar', { kind: 'out', on: D, start: '13:00', end: '15:00', title: '나래디자인 견적 설명', ...f }); };
const board = (viewer, on = D, dept = id.sales) => weekBoard(lab.pool, { id: id[viewer] }, { departmentId: dept, monday: monday(on) });
const cell = async (viewer, u, on = D) => (await board(viewer, on)).find((r) => Number(r.user_id) === id[u])?.days[on] || [];
const cal = async (who, on = D, dept = id.sales) => main((await who.get(`/calendar?dept=${dept}&week=${on}`)).text);
const cells = (html, day) => Number(html.match(new RegExp(`data-day="${day}"[^>]*data-away="(\\d+)"`))?.[1]);

before(async () => {
  lab = await startLab(); id = await ids(lab);
  ({ weekBoard } = await import('../src/calendar.js'));
  [kim, lee, seo, park] = await Promise.all(['kim', 'lee', 'seo', 'park'].map((u) => lab.as(u)));
  // 두 주 뒤의 화요일과 수요일. 쉬는 날이면 한 주 더.
  D = shift(monday(await today()), 15);
  while ((await lab.sql('SELECT 1 FROM company_holidays WHERE on_day BETWEEN $1::date AND $1::date + 1', [D])).length) D = shift(D, 7);
  D2 = shift(D, 1);
});
after(async () => { await lab.stop(); });

test('핵심: 결재가 끝난 휴가만 달력에 나오고, 까닭은 나오지 않는다', async () => {
  const f = await submitDoc(lee, id.form.LEAVE, { title: '하루 휴가', field_start_on: D, field_last_on: D, field_reason: '병원 검사' });
  assert.equal(f.status, 302); assert.deepEqual(await cell('kim', 'lee'), [], '신청만 한 휴가는 안 보인다');
  assert.equal((await act(seo, f.location, 'approve', { note: '' })).status, 302);
  const c = await cell('park', 'lee'); assert.equal(c.length, 1); assert.equal(c[0].kind, 'off');
  assert.ok(!JSON.stringify(await board('park')).includes('병원'));
  const html = await cal(park); assert.match(html, /쉼/); assert.doesNotMatch(html, /병원|연차 휴가|하루 휴가/); assert.equal(cells(html, D), 1); assert.equal(cells(html, D2), 0);
});

test('핵심: 회의실 예약이 저절로 나오고, 취소하면 바로 사라진다', async () => {
  const room = (await row(`SELECT id FROM rooms WHERE name = '작은 회의실'`)).id;
  await lab.sql(`INSERT INTO room_bookings(room_id, user_id, title, starts_at, ends_at) VALUES ($1, $2, '가격 인상 논의', ($3 || ' 10:00')::timestamp AT TIME ZONE 'Asia/Seoul', ($3 || ' 11:00')::timestamp AT TIME ZONE 'Asia/Seoul')`, [room, id.kim, D]);
  const c = await cell('park', 'kim'); assert.equal(c[0].kind, 'meeting'); assert.equal(c[0].start, '10:00'); assert.equal(c[0].room, '작은 회의실');
  assert.ok(!('title' in c[0])); assert.doesNotMatch(await cal(park), /가격 인상/);
  await lab.sql(`UPDATE room_bookings SET cancelled_at = now() WHERE title = '가격 인상 논의'`);
  assert.deepEqual(await cell('park', 'kim'), []);
});

test('핵심: 외근 제목은 본인에게만 있고, 다른 사람에게는 칸 자체가 없다', async () => {
  assert.equal((await add(kim)).status, 302);
  const mine = (await cell('kim', 'kim'))[0]; const other = (await cell('seo', 'kim'))[0];
  assert.equal(mine.title, '나래디자인 견적 설명'); assert.equal(other.kind, 'out'); assert.equal(other.end, '15:00'); assert.ok(!('title' in other));
  assert.match(await cal(kim), /나래디자인/); assert.doesNotMatch(await cal(seo), /나래디자인/); assert.match(await cal(seo), /data-kind="out"/);
});

test('거부: 바쁨에는 이유를 적을 수 없다', async () => {
  const r = await add(kim, { kind: 'busy', title: '면접', on: D2 }); assert.equal(r.status, 400);
  assert.equal((await add(kim, { kind: 'busy', title: '', on: D2, start: '09:00', end: '10:00' })).status, 302);
  assert.equal((await cell('seo', 'kim', D2))[0].kind, 'busy');
  await assert.rejects(lab.sql(`INSERT INTO calendar_entries(user_id, kind, title, starts_at, ends_at) VALUES ($1, 'busy', '면접', now(), now() + interval '1 minute')`, [id.kim]));
  assert.match(await cal(kim), /이유를 적는 칸은 없습니다/);
});

test('거부: 지난 날, 60일 뒤, 거꾸로 된 시간, 제목 없는 외근', async () => {
  const t = await today();
  for (const f of [{ on: shift(t, -1) }, { on: shift(t, 61) }, { start: '15:00', end: '13:00' }, { start: '13:10' }, { title: ' ' }, { on: '2027-02-30' }, { kind: 'leave' }]) {
    const r = await add(kim, f); assert.equal(r.status, 400, JSON.stringify(f));
  }
  assert.match((await add(kim, { start: '15:00', end: '13:00', title: '되돌려 줄 제목' })).text, /되돌려 줄 제목/);
});

test('거부: 남의 일정은 지울 수 없고, 지운 것은 다시 지울 수 없다', async () => {
  const e = (await row(`SELECT id FROM calendar_entries WHERE user_id = $1 AND kind = 'out' LIMIT 1`, [id.kim])).id;
  await seo.get('/calendar'); await kim.get('/calendar');
  assert.equal((await seo.post(`/calendar/${e}/cancel`, {})).status, 404);
  assert.equal((await kim.post(`/calendar/${e}/cancel`, {})).status, 302); assert.equal((await kim.post(`/calendar/${e}/cancel`, {})).status, 409);
  assert.equal((await cell('kim', 'kim')).length, 0); await assert.rejects(lab.sql('DELETE FROM calendar_entries'));
});

test('경계: 내 줄이 맨 위고, 다른 부서도 보이고, 이상한 주소는 이번 주다', async () => {
  const names = (h) => [...h.matchAll(/김하늘|이도윤|서민재/g)].map((m) => m[0]);
  const body = (h) => h.slice(h.indexOf('<tbody'));
  assert.equal(names(body(await cal(kim)))[0], '김하늘'); assert.equal(names(body(await cal(lee)))[0], '이도윤');
  assert.equal((await park.get(`/calendar?dept=${id.ops}`)).status, 200);
  const t = await today(); const html = main((await kim.get('/calendar?week=abc')).text); assert.ok(Number.isInteger(cells(html, monday(t))));
  assert.ok(!Number.isInteger(cells(html, shift(monday(t), 5))), '토요일 칸은 없다');
  assert.equal((await cal(kim, shift(D, 3))).includes(`data-day="${D}"`), true, '그 주의 아무 날이나');
});

test('경계: 퇴사한 사람은 나오지 않는다', async () => {
  const { offboardUser } = await import('../src/org.js');
  await lab.sql('UPDATE org_assignments SET starts_on = current_date - 60');
  assert.ok((await board('kim', D, id.dev)).some((r) => Number(r.user_id) === id.jung));
  await offboardUser(lab.pool, { userId: id.jung });
  assert.ok(!(await board('kim', D, id.dev)).some((r) => Number(r.user_id) === id.jung));
});

test('핵심: 회의실을 잡을 때 그날 쉬는 사람이 보인다', async () => {
  const n = async (on) => Number(main((await kim.get(`/rooms/new?on=${on}`)).text).match(/data-off-count="(\d+)"/)?.[1]);
  assert.equal(await n(D), 1); assert.match(main((await kim.get(`/rooms/new?on=${D}`)).text), /이도윤/); assert.equal(await n(D2), 0);
  const ev = await lab.sql(`SELECT action, detail::text AS d FROM audit_events WHERE action LIKE 'calendar.%'`);
  assert.ok(ev.length >= 2); assert.ok(ev.every((e) => !/나래|busy|바쁨/.test(e.d)));
});
