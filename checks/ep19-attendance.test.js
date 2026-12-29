// 19편 확인: 찍는 시각은 서버 시각이고, 정정은 원래 기록 옆에 붙는다.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startLab } from './helper.js';
import { ids, submitDoc, openForm, act, doc, docId, countDocs, main } from './approvals-helper.js';

let lab, id, FIX, today;
before(async () => {
  lab = await startLab(); id = await ids(lab); FIX = id.form.ATT_FIX;
  today = await day(0);
});
after(async () => { await lab.stop(); });

const day = async (n) => (await lab.sql(`SELECT to_char((now() AT TIME ZONE 'Asia/Seoul')::date + $1::int, 'YYYY-MM-DD') AS d`, [n]))[0].d;
const fix = (who, workOn, kind, time, extra = {}) => submitDoc(who, FIX,
  { title: '출퇴근 정정', field_work_on: workOn, field_kind: kind, field_time: time, field_reason: '찍는 것을 잊었습니다', ...extra });
const approve = (who, loc) => act(who, loc, 'approve', { note: '' });
const reject = (who, loc) => act(who, loc, 'reject', { note: '시각을 다시 확인해 주세요.' });
const punch = async (who, kind, extra = {}) => { await who.get('/attendance'); return who.post('/attendance/punch', { kind, ...extra }); };
const punches = (user, on) => lab.sql(
  `SELECT kind, to_char(punched_at AT TIME ZONE 'Asia/Seoul', 'HH24:MI') AS t, punched_at FROM attendance_punches WHERE user_id = $1 AND work_on = $2 ORDER BY kind`, [user, on]);
// 표에서 그 날의 한 칸 (태그를 뺀 글자)
async function cell(who, on, kind) {
  const row = (await who.get('/attendance')).text.match(new RegExp(`<tr[^>]*data-work-on="${on}"[\\s\\S]*?</tr>`))?.[0] ?? '';
  return (row.match(new RegExp(`<td[^>]*data-att="${kind}"[^>]*>([\\s\\S]*?)</td>`))?.[1] ?? '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
}
// 퇴근이 빠진 날 (처음 자료)
const missing = async () => (await lab.sql(
  `SELECT to_char(max(work_on), 'YYYY-MM-DD') AS d FROM attendance_punches WHERE user_id = $1 AND kind = 'in' AND work_on < $2::date`, [id.lee, today]))[0].d;
// 기록을 직접 넣는다 (지난 날을 만들 때만)
const put = (user, on, kind, time) => lab.sql(
  `INSERT INTO attendance_punches(user_id, work_on, kind, punched_at) VALUES ($1, $2::date, $3, ($2 || ' ' || $4)::timestamp AT TIME ZONE 'Asia/Seoul')`, [user, on, kind, time]);

test('핵심: 찍는 시각은 서버 시각이다. 요청에 든 시각은 쓰지 않고, 두 번 눌러도 처음 것이 남는다', async () => {
  const moon = await lab.as('moon');
  const res = await punch(moon, 'in', { time: '07:00', punched_at: '2020-01-01T07:00:00+09:00', work_on: '2020-01-01' });
  assert.equal(res.status, 302);
  const [first] = await punches(id.moon, today);
  const [{ gap }] = await lab.sql('SELECT abs(extract(epoch FROM now() - $1::timestamptz))::float8 AS gap', [first.punched_at]);
  assert.ok(gap < 30, `지금과의 차이 ${gap}초`);
  assert.equal((await punch(moon, 'in')).status, 302);
  const again = await punches(id.moon, today);
  assert.equal(again.length, 1);
  assert.equal(String(again[0].punched_at), String(first.punched_at));
  assert.equal((await punch(moon, 'lunch')).status, 400);
  assert.equal(Number((await lab.sql(`SELECT count(*) AS n FROM audit_events WHERE action = 'attendance.punch' AND actor_id = $1`, [id.moon]))[0].n), 1);
});

test('정상: 퇴근이 빠진 날을 정정하면, 승인된 뒤에 원래 기록과 나란히 보인다', async () => {
  const [lee, seo] = [await lab.as('lee'), await lab.as('seo')];
  const on = await missing();
  assert.deepEqual((await punches(id.lee, on)).map((p) => p.kind), ['in'], '처음 자료: 퇴근 없음');
  assert.match(await cell(lee, on, 'out'), /기록 없음/);
  const form = await openForm(lee, `${FIX}&work_on=${on}&kind=out`);
  assert.ok(form.page.text.includes(on) && form.page.text.includes('퇴근'), '날짜와 종류가 채워진다');
  const r = await fix(lee, on, '퇴근', '18:20');
  assert.equal(r.status, 302);
  assert.match(await cell(lee, on, 'out'), /정정 요청 중/);
  assert.doesNotMatch(await cell(lee, on, 'out'), /18:20/, '승인 전에는 반영되지 않는다');
  const seen = main((await seo.get(r.location)).text);
  assert.match(seen, /원래/); assert.match(seen, /18:20/);
  assert.equal((await approve(seo, r.location)).status, 302);
  const after = await cell(lee, on, 'out');
  assert.match(after, /18:20/); assert.match(after, /정정됨/); assert.match(after, /원래 기록 없음/); assert.match(after, /서민재/);
  assert.equal((await punches(id.lee, on)).length, 1, '원래 기록에는 더해지지 않는다');
});

test('핵심: 이미 찍힌 시각을 정정해도 원래 시각은 그대로 남고, 나중에 승인된 것이 인정된다', async () => {
  const [kim, seo] = [await lab.as('kim'), await lab.as('seo')];
  const [{ d: on }] = await lab.sql(`SELECT to_char(max(work_on), 'YYYY-MM-DD') AS d FROM attendance_punches WHERE user_id = $1 AND work_on < $2::date`, [id.kim, today]);
  const was = await punches(id.kim, on);
  const first = was.find((p) => p.kind === 'in').t;
  await approve(seo, (await fix(kim, on, '출근', '08:40')).location);
  await approve(seo, (await fix(kim, on, '출근', '08:30')).location);
  const c = await cell(kim, on, 'in');
  assert.match(c, /^08:30/); assert.match(c, new RegExp(`원래 ${first}`));
  assert.deepEqual(await punches(id.kim, on), was);
});

test('거부: 반려된 정정은 반영되지 않고, 다시 요청할 수 있다. 처리 안 된 요청은 하나뿐이다', async () => {
  const [jung, park] = [await lab.as('jung'), await lab.as('park')];
  const on = await day(-1);
  await put(id.jung, on, 'in', '09:12');
  const r = await fix(jung, on, '출근', '08:58');
  const n = await countDocs(lab);
  assert.equal((await fix(jung, on, '출근', '08:59')).status, 400, '처리 안 된 요청이 있다');
  assert.equal(await countDocs(lab), n);
  assert.equal((await reject(park, r.location)).status, 302);
  assert.equal((await lab.sql('SELECT status FROM attendance_corrections WHERE doc_id = $1', [docId(r.location)]))[0].status, 'released');
  assert.equal((await fix(jung, on, '출근', '08:58')).status, 302);
});

test('경계: 7일 전까지는 되고 8일 전은 안 된다. 앞으로 올 시각도 안 된다', async () => {
  const han = await lab.as('han');
  assert.equal((await fix(han, await day(-7), '출근', '09:00')).status, 302);
  assert.equal((await fix(han, await day(-8), '출근', '09:00')).status, 400);
  assert.equal((await fix(han, await day(1), '출근', '00:00')).status, 400);
});

test('거부: 시각이나 종류의 모양이 틀리거나, 퇴근이 출근보다 빠르면 올릴 수 없다', async () => {
  const choi = await lab.as('choi');
  const on = await day(-2);
  await put(id.choi, on, 'in', '09:00');
  const n = await countDocs(lab);
  for (const [kind, time] of [['점심', '12:00'], ['퇴근', '25:00'], ['퇴근', '6시'], ['퇴근', '08:59'], ['퇴근', '09:00']]) {
    const r = await fix(choi, on, kind, time, { body: '쓰던 본문' });
    assert.equal(r.status, 400, `${kind} ${time}`);
    assert.match(main(r.text), /쓰던 본문/);
  }
  assert.equal(await countDocs(lab), n);
  assert.equal((await fix(choi, on, '퇴근', '09:01')).status, 302);
});

test('핵심: 승인하는 순간에 순서가 거꾸로 되면 승인되지 않고, 반려할 수는 있다', async () => {
  const [moon, yoon] = [await lab.as('moon'), await lab.as('yoon')];
  const on = await day(-3);
  const a = await fix(moon, on, '출근', '10:00');   // 둘 다 기록이 없어 따로 보면 문제가 없다
  const b = await fix(moon, on, '퇴근', '09:30');
  assert.deepEqual([a.status, b.status], [302, 302]);
  assert.equal((await approve(yoon, a.location)).status, 302);
  assert.equal((await approve(yoon, b.location)).status, 409);
  const d = await doc(lab, docId(b.location));
  assert.deepEqual([d.status, d.doc_no], ['in_progress', null]);
  assert.equal((await reject(yoon, b.location)).status, 302);
});

test('거부: 원래 기록과 끝난 정정은 DB 에서도 바꿀 수 없고, 다른 날의 기록으로 넣을 수 없다', async () => {
  await assert.rejects(lab.sql(`UPDATE attendance_punches SET punched_at = now()`));
  await assert.rejects(lab.sql('DELETE FROM attendance_punches'));
  await assert.rejects(lab.sql(`UPDATE attendance_corrections SET corrected_at = corrected_at + interval '1 minute'`));
  await assert.rejects(lab.sql(`UPDATE attendance_corrections SET status = 'pending' WHERE status = 'approved'`));
  await assert.rejects(lab.sql(`INSERT INTO attendance_punches(user_id, work_on, kind, punched_at) VALUES ($1, '2020-01-01', 'in', now())`, [id.lee]));
});
