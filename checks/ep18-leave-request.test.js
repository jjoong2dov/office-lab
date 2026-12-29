// 18편 확인: 휴가 신청은 올릴 때 잡히고, 승인되면 사용이 되고, 취소 요청이 승인되면 돌아온다.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startLab } from './helper.js';
import { ids, submitDoc, openForm, submitWith, act, doc, docId, countDocs, main } from './approvals-helper.js';
import { leaveDays } from '../src/leave-days.js';

let lab, id, LEAVE, CANCEL;
before(async () => { lab = await startLab(); id = await ids(lab); LEAVE = id.form.LEAVE; CANCEL = id.form.LEAVE_CANCEL; });
after(async () => { await lab.stop(); });

const ask = (who, from, to, extra = {}) => submitDoc(who, LEAVE, { title: '휴가', field_start_on: from, field_last_on: to, ...extra });
const cancel = (who, no) => submitDoc(who, CANCEL, { title: '휴가 취소', field_leave_no: String(no) });
const approve = (who, loc) => act(who, loc, 'approve', { note: '' });
const reject = (who, loc) => act(who, loc, 'reject', { note: '일정을 다시 정해 주세요.' });
const requestOf = async (loc) => (await lab.sql('SELECT * FROM leave_requests WHERE doc_id = $1', [docId(loc)]))[0];
// [남은 연차, 신청 중, 더 신청할 수 있음]
async function nums(who, on) {
  const html = (await who.get(`/leave?on=${on}`)).text;
  return ['remaining', 'pending', 'available'].map((k) => Number(html.match(new RegExp(`data-leave="${k}"[^>]*>\\s*([-\\d.]+)`))?.[1]));
}

test('정상: 올리면 신청 중으로 잡히고, 승인되면 사용이 된다', async () => {
  const [lee, seo] = [await lab.as('lee'), await lab.as('seo')];
  assert.deepEqual(await nums(lee, '2030-05-06'), [14, 0, 14]);
  const r = await ask(lee, '2030-05-06', '2030-05-07');   // 월, 화
  assert.equal(r.status, 302);
  assert.deepEqual(await nums(lee, '2030-05-06'), [14, 2, 12]);
  assert.equal((await approve(seo, r.location)).status, 302);
  assert.deepEqual(await nums(lee, '2030-05-06'), [12, 0, 12]);
  const req = await requestOf(r.location);
  assert.equal(req.status, 'approved');
  const days = await lab.sql(`SELECT to_char(on_day, 'YYYY-MM-DD') AS d, days::float8 AS n FROM leave_entries WHERE request_id = $1 ORDER BY on_day`, [req.id]);
  assert.deepEqual(days.map((x) => [x.d, x.n]), [['2030-05-06', -1], ['2030-05-07', -1]]);
});

test('정상: 반려되거나 회수하면 잡아 둔 일수가 돌아온다', async () => {
  const [lee, seo] = [await lab.as('lee'), await lab.as('seo')];
  const was = await nums(lee, '2030-06-03');
  const a = await ask(lee, '2030-06-03', '2030-06-05');
  assert.equal((await reject(seo, a.location)).status, 302);
  assert.deepEqual(await nums(lee, '2030-06-03'), was);
  const b = await ask(lee, '2030-06-03', '2030-06-05');
  assert.equal(b.status, 302, '반려된 기간은 다시 올릴 수 있다');
  assert.equal((await act(lee, b.location, 'withdraw')).status, 302);
  assert.deepEqual(await nums(lee, '2030-06-03'), was);
  assert.equal((await requestOf(b.location)).status, 'released');
});

test('경계: 토·일과 회사 쉬는 날은 세지 않는다', async () => {
  assert.deepEqual(leaveDays('2027-05-07', '2027-05-11', ['2027-05-10']), ['2027-05-07', '2027-05-11']);
  assert.deepEqual(leaveDays('2027-05-08', '2027-05-10', ['2027-05-10']), []);
  const lee = await lab.as('lee');
  const r = await ask(lee, '2027-05-07', '2027-05-11');   // 금 ~ 화, 월요일은 창립 기념일
  assert.equal(r.status, 302);
  assert.equal(Number((await requestOf(r.location)).days), 2);
  const n = await countDocs(lab);
  assert.equal((await ask(lee, '2027-05-15', '2027-05-16')).status, 400, '쉬는 날뿐');
  assert.equal(await countDocs(lab), n);
});

test('핵심: 신청 중인 일수까지 빼고, 더 신청할 수 있는 만큼만 받는다', async () => {
  const jung = await lab.as('jung');   // 2030-02-28 부터 14일
  assert.equal((await ask(jung, '2030-07-01', '2030-07-12')).status, 302);   // 10일
  assert.deepEqual(await nums(jung, '2030-07-01'), [14, 10, 4]);
  const n = await countDocs(lab);
  const over = await ask(jung, '2030-08-05', '2030-08-09', { field_reason: '쓰던 사유' });   // 5일
  assert.equal(over.status, 400);
  assert.match(main(over.text), /쓰던 사유/);
  assert.equal(await countDocs(lab), n, '문서도 남지 않는다');
  assert.equal((await ask(jung, '2030-08-05', '2030-08-08')).status, 302);   // 4일
  assert.deepEqual(await nums(jung, '2030-07-01'), [14, 14, 0]);
});

test('핵심: 두 신청이 동시에 와도 합이 넘지 않고, 같은 화면을 두 번 보내면 한 번만 잡힌다', async () => {
  const kim = await lab.as('kim');   // 2030-06-01 부터 14일
  const [a, b] = [await openForm(kim, LEAVE), await openForm(kim, LEAVE)];
  const both = await Promise.all([
    submitWith(kim, a.hidden, LEAVE, { field_start_on: '2030-07-01', field_last_on: '2030-07-12' }),
    submitWith(kim, b.hidden, LEAVE, { field_start_on: '2030-08-05', field_last_on: '2030-08-16' })]);
  assert.deepEqual(both.map((r) => r.status).sort(), [302, 400]);
  assert.deepEqual(await nums(kim, '2030-07-01'), [14, 10, 4]);
  const { hidden } = await openForm(kim, LEAVE);
  const f = { field_start_on: '2030-09-02', field_last_on: '2030-09-02' };
  const twice = await Promise.all([submitWith(kim, hidden, LEAVE, f), submitWith(kim, hidden, LEAVE, f)]);
  assert.deepEqual(twice.map((r) => r.status), [302, 302]);
  assert.equal(twice[0].location, twice[1].location);
  assert.deepEqual(await nums(kim, '2030-07-01'), [14, 11, 3]);
});

test('거부: 겹치는 기간, 거꾸로 된 기간, 기념일을 넘는 기간은 올릴 수 없다', async () => {
  const moon = await lab.as('moon');   // 기념일 8월 31일
  assert.equal((await ask(moon, '2030-10-07', '2030-10-08')).status, 302);
  const n = await countDocs(lab);
  for (const [from, to] of [['2030-10-08', '2030-10-09'], ['2030-10-15', '2030-10-14'], ['2030-08-29', '2030-09-02'], ['2020-01-06', '2020-01-06']]) {
    assert.equal((await ask(moon, from, to)).status, 400, `${from} ~ ${to}`);
  }
  assert.equal(await countDocs(lab), n);
});

test('핵심: 취소 요청이 승인될 때까지는 사용한 것이고, 승인되면 반대 기록으로 돌아온다', async () => {
  const [han, yoon] = [await lab.as('han'), await lab.as('yoon')];
  const r = await ask(han, '2031-03-10', '2031-03-11');
  await approve(yoon, r.location);
  const no = (await requestOf(r.location)).id;
  const page = (await han.get('/leave?on=2031-03-10')).text;
  assert.match(page, new RegExp(`data-leave-request="${no}"`));
  assert.match(page, new RegExp(`leave=${no}`), '취소 요청 링크');
  assert.equal((await openForm(han, `${CANCEL}&leave=${no}`)).page.status, 200);
  const was = await nums(han, '2031-03-10');
  const c = await cancel(han, no);
  assert.equal(c.status, 302);
  assert.deepEqual(await nums(han, '2031-03-10'), was, '아직 사용한 것이다');
  assert.equal((await cancel(han, no)).status, 400, '취소 요청은 하나만');
  assert.equal((await approve(yoon, c.location)).status, 302);
  assert.deepEqual(await nums(han, '2031-03-10'), [was[0] + 2, 0, was[2] + 2]);
  assert.match((await han.get('/leave?on=2031-03-10')).text, /data-leave-line="cancel"/);
  assert.equal(Number((await lab.sql('SELECT count(*) AS n FROM leave_entries WHERE request_id = $1', [no]))[0].n), 4, '원래 기록도 남는다');
  assert.equal((await cancel(han, no)).status, 400, '이미 취소됐다');
  assert.equal((await ask(han, '2031-03-10', '2031-03-10')).status, 302, '취소한 날은 다시 신청할 수 있다');
});

test('거부: 이미 시작한 휴가와 남의 휴가는 취소할 수 없고, 취소가 반려되면 휴가는 그대로다', async () => {
  const [lee, seo, kim] = [await lab.as('lee'), await lab.as('seo'), await lab.as('kim')];
  const [old] = await lab.sql(`SELECT id FROM leave_requests WHERE user_id = $1 AND start_on = '2026-11-19'`, [id.lee]);
  assert.ok(old, '처음 자료의 휴가');
  await lab.sql('SELECT 1');
  const today = (await lab.sql(`SELECT to_char(now() AT TIME ZONE 'Asia/Seoul', 'YYYY-MM-DD') AS d`))[0].d;
  assert.ok(today >= '2026-11-19');
  assert.equal((await cancel(lee, old.id)).status, 400, '이미 시작했다');
  const r = await ask(lee, '2030-11-04', '2030-11-04');
  const no = (await requestOf(r.location)).id;
  assert.equal((await cancel(lee, no)).status, 400, '아직 승인 전이면 취소 요청이 아니라 회수다');
  await approve(seo, r.location);
  assert.equal((await cancel(kim, no)).status, 400, '남의 휴가');
  const was = await nums(lee, '2030-11-04');
  const c = await cancel(lee, no);
  await reject(seo, c.location);
  assert.deepEqual(await nums(lee, '2030-11-04'), was);
  assert.equal((await cancel(lee, no)).status, 302, '반려된 뒤에는 다시 요청할 수 있다');
});

test('핵심: 연차를 바꾸지 못하면 승인도 되지 않는다', async () => {
  const [park, lee, seo] = [await lab.as('park'), await lab.as('lee'), await lab.as('seo')];
  assert.ok(park);
  const r = await ask(lee, '2030-12-02', '2030-12-02');
  await lab.sql(`ALTER TABLE leave_entries ADD CONSTRAINT check_fail CHECK (on_day <> '2030-12-02') NOT VALID`);
  const err = console.error; console.error = () => {};
  try { assert.equal((await approve(seo, r.location)).status, 500); } finally { console.error = err; }
  const d = await doc(lab, docId(r.location));
  assert.deepEqual([d.status, d.doc_no], ['in_progress', null]);
  assert.equal((await requestOf(r.location)).status, 'pending');
  await lab.sql('ALTER TABLE leave_entries DROP CONSTRAINT check_fail');
  assert.equal((await approve(seo, r.location)).status, 302, '고친 뒤에는 그대로 승인된다');
});

test('거부: 신청의 내용과 끝난 상태는 DB 에서도 바꿀 수 없다', async () => {
  await assert.rejects(lab.sql('UPDATE leave_requests SET days = days + 1'));
  await assert.rejects(lab.sql(`UPDATE leave_requests SET status = 'pending' WHERE status = 'approved'`));
  await assert.rejects(lab.sql('DELETE FROM leave_requests'));
});
