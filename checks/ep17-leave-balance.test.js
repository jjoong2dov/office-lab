// 17편 확인: 남은 연차는 발생·사용·조정의 합이고, 규칙이 바뀌어도 지난 발생은 그대로다.
// 기대값은 달력을 보고 손으로 계산해 적었다 (앱의 계산 함수로 만들지 않는다).
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startLab } from './helper.js';
import { leaveBalance } from '../src/leave-calc.js';
import { addLeaveRules } from '../src/leave.js';

const RULES = [{ effective_from: '2000-01-01', min_years: 0, days: 12 }, { effective_from: '2000-01-01', min_years: 3, days: 14 }];
const calc = (hiredOn, on, entries = [], rules = RULES) => leaveBalance({ hiredOn, rules, entries, on });
const remaining = (html) => html.match(/data-leave="remaining"[^>]*>\s*([-\d.]+)/)?.[1];
const linesOf = (html) => [...html.matchAll(/data-leave-line="(\w+)"/g)].map((m) => m[1]);
let lab, uid;

before(async () => {
  lab = await startLab();
  uid = Object.fromEntries((await lab.sql('SELECT id, username FROM users')).map((u) => [u.username, Number(u.id)]));
});
after(async () => { await lab.stop(); });

const adjust = async (who, name, fields) => {
  await who.get('/leave');
  return who.post(`/leave/users/${uid[name]}/adjust`, fields);
};
const entryCount = async () => Number((await lab.sql('SELECT count(*) AS n FROM leave_entries'))[0].n);

test('정상: 이도윤 사원의 남은 연차는 12 - 2 - 0.5 + 1 = 10.5 이고 근거가 같이 나온다', async () => {
  const html = (await (await lab.as('lee')).get('/leave?on=2027-02-04')).text;
  assert.equal(remaining(html), '10.5');
  assert.deepEqual(linesOf(html), ['grant', 'use', 'use', 'adjust', 'use']);
  for (const word of ['2026-03-03', '2027-03-02', '휴일 행사 근무', '오후 반차', '가상 규칙']) assert.ok(html.includes(word), word);
});

test('정상: 손으로 계산한 표와 같다', () => {
  // [입사일, 기준일, 시작, 끝, 햇수, 발생, 다음 발생일, 다음 일수]
  const table = [
    ['2022-06-01', '2027-02-04', '2026-06-01', '2027-05-31', 4, 14, '2027-06-01', 14],
    ['2025-03-03', '2027-02-04', '2026-03-03', '2027-03-02', 1, 12, '2027-03-03', 12],
    ['2025-03-03', '2028-03-02', '2027-03-03', '2028-03-02', 2, 12, '2028-03-03', 14],
    ['2020-01-31', '2027-01-30', '2026-01-31', '2027-01-30', 6, 14, '2027-01-31', 14],
    ['2026-08-31', '2026-08-31', '2026-08-31', '2027-08-30', 0, 12, '2027-08-31', 12],
  ];
  for (const [hired, on, start, end, years, granted, nextDay, nextDays] of table) {
    const b = calc(hired, on);
    assert.deepEqual([b.periodStart, b.periodEnd, b.years, b.granted, b.next.on_day, b.next.days],
      [start, end, years, granted, nextDay, nextDays], `${hired} → ${on}`);
  }
});

test('경계: 기념일 전날까지는 지난해 연차이고, 기념일부터 새 연차다', () => {
  const entries = [{ kind: 'use', on_day: '2027-03-02', days: -1, reason: '' }, { kind: 'use', on_day: '2027-03-03', days: -2, reason: '' }];
  assert.equal(calc('2025-03-03', '2027-03-02', entries).remaining, 11);
  assert.equal(calc('2025-03-03', '2027-03-03', entries).remaining, 10);
  assert.equal(calc('2025-03-03', '2025-03-02'), null, '입사 전');
  assert.equal(calc(null, '2027-03-02'), null, '입사일 없음');
});

test('경계: 2월 29일 입사자의 기념일은 2월 29일이 없는 해에는 2월 28일이다', () => {
  assert.equal(calc('2024-02-29', '2027-02-27').periodStart, '2026-02-28');
  assert.equal(calc('2024-02-29', '2027-02-28').periodStart, '2027-02-28');
  assert.equal(calc('2024-02-29', '2027-02-28').years, 3);
  assert.equal(calc('2024-02-29', '2028-02-28').periodStart, '2027-02-28');
  assert.equal(calc('2024-02-29', '2028-02-29').periodStart, '2028-02-29');
});

test('핵심: 줄마다의 합이 이어지고 마지막 합이 남은 연차다. 앞으로 쓸 날도 미리 뺀다', () => {
  const b = calc('2025-03-03', '2026-04-01', [
    { kind: 'use', on_day: '2026-12-24', days: -0.5, reason: '반차' },
    { kind: 'adjust', on_day: '2026-05-04', days: 1, reason: '행사' },
    { kind: 'use', on_day: '2026-03-02', days: -3, reason: '지난해 것' },
  ]);
  assert.deepEqual(b.lines.map((l) => [l.kind, l.on_day, l.days, l.total]),
    [['grant', '2026-03-03', 12, 12], ['adjust', '2026-05-04', 1, 13], ['use', '2026-12-24', -0.5, 12.5]]);
  assert.deepEqual([b.granted, b.used, b.adjusted, b.remaining], [12, 0.5, 1, 12.5]);
});

test('핵심: 규칙이 바뀌어도 이미 지난 기념일의 발생은 그대로다', () => {
  const rules = [...RULES, { effective_from: '2027-03-01', min_years: 0, days: 15 }];
  assert.equal(calc('2025-03-03', '2027-03-02', [], rules).granted, 12);
  assert.equal(calc('2025-03-03', '2027-03-02', [], rules).next.days, 15);
  assert.equal(calc('2025-03-03', '2027-03-03', [], rules).granted, 15);
  assert.equal(calc('2024-02-29', '2027-04-01', [], rules).granted, 14, '적용 시작 전날의 기념일');
  assert.equal(calc('2018-04-02', '2027-04-02', [], rules).granted, 15, '새 규칙 한 벌에는 3년 줄이 없다');
});

test('거부: 새 규칙은 내일 이후로만, 0년 줄이 있어야 더해진다', async () => {
  const n = async () => Number((await lab.sql('SELECT count(*) AS n FROM leave_rules'))[0].n);
  const was = await n();
  const today = (await lab.sql(`SELECT to_char(now() AT TIME ZONE 'Asia/Seoul', 'YYYY-MM-DD') AS d`))[0].d;
  await assert.rejects(addLeaveRules(lab.pool, { effectiveFrom: today, rows: [{ min_years: 0, days: 15 }] }));
  await assert.rejects(addLeaveRules(lab.pool, { effectiveFrom: '2099-01-01', rows: [{ min_years: 3, days: 15 }] }));
  await assert.rejects(addLeaveRules(lab.pool, { effectiveFrom: '2099-01-01', rows: [{ min_years: 0, days: 15 }, { min_years: 3, days: 15.3 }] }));
  assert.equal(await n(), was, '하나라도 틀리면 아무것도 넣지 않는다');
  await addLeaveRules(lab.pool, { effectiveFrom: '2099-01-01', rows: [{ min_years: 0, days: 15 }, { min_years: 3, days: 16.5 }] });
  assert.equal(await n(), was + 2);
  await assert.rejects(addLeaveRules(lab.pool, { effectiveFrom: '2099-01-01', rows: [{ min_years: 0, days: 20 }] }));
});

test('정상: 연차 담당은 모두를 보고 조정한다. 잘못 넣은 조정은 반대 조정으로 되돌린다', async () => {
  const yoon = await lab.as('yoon');
  const list = (await yoon.get('/leave/users?on=2027-02-04')).text;
  for (const name of ['김하늘', '이도윤', '문가영']) assert.ok(list.includes(name), name);
  const page = `/leave/users/${uid.kim}?on=2027-02-04`;
  assert.equal(remaining((await yoon.get(page)).text), '11');
  const res = await adjust(yoon, 'kim', { on_day: '2027-02-01', days: '1.5', reason: '토요일 행사 <근무>' });
  assert.equal(res.status, 302);
  const html = (await yoon.get(page)).text;
  assert.equal(remaining(html), '12.5');
  assert.ok(html.includes('토요일 행사 &lt;근무&gt;'));
  assert.equal((await adjust(yoon, 'kim', { on_day: '2027-02-01', days: '-1.5', reason: '잘못 넣어 되돌림' })).status, 302);
  assert.equal(remaining((await (await lab.as('kim')).get('/leave?on=2027-02-04')).text), '11');
  const [log] = await lab.sql(`SELECT * FROM audit_events WHERE action = 'leave.adjust' AND result = 'ok' ORDER BY id LIMIT 1`);
  assert.equal(Number(log.resource_id), uid.kim);
  assert.deepEqual(log.detail, { days: 1.5 });
});

test('거부: 다른 사람의 연차는 연차 담당만 본다. 담당도 자기 연차는 조정하지 못한다', async () => {
  const was = await entryCount();
  const f = { on_day: '2027-02-01', days: '1', reason: '시험' };
  for (const who of ['seo', 'choi', 'han', 'lee']) {
    const c = await lab.as(who);
    assert.equal((await c.get('/leave/users')).status, 404, who);
    assert.equal((await c.get(`/leave/users/${uid.kim}`)).status, 404, who);
    assert.equal((await adjust(c, 'kim', f)).status, 404, who);
  }
  const yoon = await lab.as('yoon');
  assert.equal((await adjust(yoon, 'yoon', f)).status, 403);
  for (const bad of [{ days: '0' }, { days: '0.3' }, { days: '31' }, { days: 'x' }, { reason: '  ' }, { on_day: '2027-02-30' }, { on_day: '2020-01-01' }]) {
    assert.equal((await adjust(yoon, 'kim', { ...f, ...bad })).status, 400, JSON.stringify(bad));
  }
  assert.equal((await yoon.get('/leave?on=2027-13-01')).status, 400);
  assert.equal(await entryCount(), was);
});

test('거부: 기록과 규칙은 DB 에서도 고치거나 지울 수 없다', async () => {
  for (const t of ['leave_entries', 'leave_rules']) {
    await assert.rejects(lab.sql(`UPDATE ${t} SET days = days`), t);
    await assert.rejects(lab.sql(`DELETE FROM ${t}`), t);
  }
  await assert.rejects(lab.sql(`INSERT INTO leave_entries(user_id, kind, on_day, days, reason) VALUES ($1, 'use', '2027-02-01', 1, '')`, [uid.kim]));
  await assert.rejects(lab.sql(`INSERT INTO leave_entries(user_id, kind, on_day, days, reason) VALUES ($1, 'adjust', '2027-02-01', 1, ' ')`, [uid.kim]));
});
