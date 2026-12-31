// 46편 확인: 일한 시간과 휴가를 나눠 세고, 마감한 뒤에는 정정이 옆에 붙는다.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startLab } from './helper.js';
import { main, ids } from './approvals-helper.js';

let lab, id, M, wd, yoon, jung, park, lee, seo, choi;
const row = async (sql, p) => (await lab.sql(sql, p))[0];
const num = (tag, k) => Number(tag?.match(new RegExp(`data-${k}="(-?\\d+)"`))?.[1]);
const person = async (who, u) => (await who.get(`/work-months?month=${M}`)).text.match(new RegExp(`<tr[^>]*data-person="${id[u]}"[^>]*>`))?.[0];
const oneDay = async (who, u, n) => (await who.get(`/work-months/${M}/${id[u]}`)).text.match(new RegExp(`<tr[^>]*data-day="${wd[n - 1]}"[^>]*>`))?.[0];
const vals = (tag) => [num(tag, 'regular'), num(tag, 'extra'), num(tag, 'leave')];
const post = async (who, path, f = {}) => { await who.get('/work-months'); return who.post(path, f); };
const verdict = (who, u, n, kind, f) => post(who, `/work-checks/${id[u]}/${wd[n - 1]}/${kind}/verdict`, { verdict: 'not_worked', start_at: '', end_at: '', basis: '확인함', ...f });
const close = (who = yoon, m = M) => post(who, `/work-months/${m}/close`);
const adjust = (who, u, f) => post(who, `/work-months/${M}/${id[u]}/adjust`, { on: wd[2], field: 'extra', minutes: '90', reason: '빠진 작업 확인', ...f });

before(async () => {
  lab = await startLab(); id = await ids(lab);
  M = (await row(`SELECT to_char(date_trunc('month', (now() AT TIME ZONE 'Asia/Seoul')::date) - interval '1 day', 'YYYY-MM') AS m`)).m;
  const { fillMonth } = await import('../scripts/sample-month.js'); await fillMonth(lab.pool, M);
  wd = (await lab.sql(`SELECT to_char(d, 'YYYY-MM-DD') AS d FROM generate_series(($1 || '-01')::date, ($1 || '-01')::date + interval '1 month - 1 day', interval '1 day') d
    WHERE extract(isodow FROM d) < 6 AND NOT EXISTS (SELECT 1 FROM company_holidays h WHERE h.on_day = d::date) ORDER BY d`, [M])).map((x) => x.d);
  [yoon, jung, park, lee, seo, choi] = await Promise.all(['yoon', 'jung', 'park', 'lee', 'seo', 'choi'].map((u) => lab.as(u)));
});
after(async () => { await lab.stop(); });

test('핵심: 반차 쓴 날은 일한 4시간과 휴가 4시간이고, 더해서 8시간이라고 하지 않는다', async () => {
  const t = await oneDay(yoon, 'han', 10); assert.ok(num(t, 'regular') <= 240 && num(t, 'regular') >= 180); assert.equal(num(t, 'leave'), 240);
  const p = await person(yoon, 'han'); assert.equal(num(p, 'leave'), 240); assert.equal(num(p, 'regular'), 480 * (wd.length - 1) + num(t, 'regular'));
});

test('정상: 보통 날은 480분이고 조금 일찍 오거나 늦게 간 것은 저절로 더하지 않는다', async () => {
  assert.deepEqual(vals(await oneDay(yoon, 'han', 2)), [480, 0, 0]);
  assert.equal(num(await person(yoon, 'jung'), 'open'), 2); assert.equal(num(await person(yoon, 'han'), 'open'), 0);
});

test('거부: 남은 확인거리가 있으면 마감되지 않고, 무엇이 남았는지 나온다', async () => {
  const res = await close(); assert.equal(res.status, 409); assert.match(res.text, /정유나/); assert.match(res.text, /문가영/);
  assert.equal(Number((await row('SELECT count(*) AS n FROM work_closings')).n), 0);
  assert.equal((await adjust(yoon, 'jung', {})).status, 409, '마감 전에는 정정이 아니라 결론');
});

test('핵심: 결론대로 세어진다 (고친 시각, 늦은 퇴근, 점심에 일한 것, 결근, 휴가인데 온 날)', async () => {
  await verdict(park, 'jung', 3, 'missing_out', { verdict: 'fixed', start_at: '09:00', end_at: '17:00' });
  await verdict(park, 'jung', 8, 'late_out', { verdict: 'worked', start_at: '18:00', end_at: '20:30' });
  await verdict(yoon, 'moon', 5, 'missing_day', { basis: '연락 없이 나오지 않음' });
  await verdict(yoon, 'choi', 12, 'on_leave', { basis: '물건만 가지러 옴' });
  await jung.get('/work-checks'); await jung.post('/work-checks/self', { on: wd[3], answer: '점심에 전화 응대', start_at: '12:00', end_at: '12:40' });
  await verdict(park, 'jung', 4, 'self', { verdict: 'worked', start_at: '12:00', end_at: '12:40' });
  assert.deepEqual(vals(await oneDay(yoon, 'jung', 3)), [420, 0, 0]);
  assert.deepEqual(vals(await oneDay(yoon, 'jung', 8)), [480, 150, 0]);
  assert.deepEqual(vals(await oneDay(yoon, 'jung', 4)), [520, 0, 0]);
  assert.deepEqual(vals(await oneDay(yoon, 'moon', 5)), [0, 0, 0]);
  assert.deepEqual(vals(await oneDay(yoon, 'choi', 12)), [0, 0, 480]);
});

test('핵심: 동시에 마감해도 하나만 되고, 마감한 뒤 규칙이나 기록이 바뀌어도 마감본은 그대로다', async () => {
  const left = Object.fromEntries([...(await yoon.get(`/work-checks?month=${M}`)).text.matchAll(/data-check="([^"]+)"[^>]*data-state="(\w+)"/g)].map((m) => [m[1], m[2]]));
  for (const [k, state] of Object.entries(left)) {
    if (state === 'decided') continue;
    const [u, on, kind] = k.split(':'); const who = Number(u) === id.yoon ? seo : [id.lee, id.kim].includes(Number(u)) ? seo : Number(u) === id.jung ? park : yoon;
    await who.get('/work-checks'); await who.post(`/work-checks/${u}/${on}/${kind}/verdict`, { verdict: 'not_worked', start_at: '', end_at: '', basis: '확인함' });
  }
  const other = await lab.as('yoon'); await yoon.get('/work-months'); await other.get('/work-months');
  const res = await Promise.all([yoon, other].map((w) => w.post(`/work-months/${M}/close`)));
  assert.deepEqual(res.map((r) => r.status).sort(), [302, 409]);
  const p = await person(yoon, 'jung');
  await lab.sql(`INSERT INTO leave_entries(user_id, kind, on_day, days, reason, created_by) VALUES ($1, 'use', $2::date, -1, '', NULL)`, [id.jung, wd[5]]);
  assert.equal(await person(yoon, 'jung'), p);
  assert.match(main((await yoon.get(`/work-months?month=${M}`)).text), /마감 뒤에 달라진 것/);
  await assert.rejects(lab.sql('UPDATE work_closing_days SET regular = 0')); await assert.rejects(lab.sql('DELETE FROM work_closings'));
});

test('거부: 마감한 달에는 답과 결론을 적지 못한다', async () => {
  await lee.get('/work-checks');
  assert.equal((await lee.post('/work-checks/self', { on: wd[1], answer: '점심에 일함', start_at: '12:00', end_at: '12:30' })).status, 409);
  assert.equal((await verdict(park, 'jung', 8, 'late_out', {})).status, 409);
});

test('핵심: 정정은 마감본 옆에 붙고 합계에만 더해진다', async () => {
  const [d, p] = [await oneDay(yoon, 'jung', 3), await person(yoon, 'jung')];
  assert.equal((await adjust(yoon, 'jung', {})).status, 302);
  assert.equal(await oneDay(yoon, 'jung', 3), d, '마감본의 줄은 그대로');
  assert.equal(num(await person(yoon, 'jung'), 'extra'), num(p, 'extra') + 90);
  assert.match(main((await jung.get(`/work-months/${M}/${id.jung}`)).text), /data-adjust="\d+"[\s\S]*빠진 작업 확인/);
  assert.equal((await adjust(yoon, 'jung', { minutes: '-600' })).status, 400); assert.equal((await adjust(yoon, 'jung', { reason: ' ' })).status, 400);
  assert.equal((await adjust(yoon, 'yoon', {})).status, 403); assert.equal((await adjust(park, 'jung', {})).status, 403);
});

test('경계: 본인과 부서장만 보고, 이번 달은 마감하지 못한다', async () => {
  assert.ok(await person(park, 'jung')); assert.ok(await person(jung, 'jung')); assert.equal(await person(lee, 'jung'), undefined); assert.equal(await person(choi, 'jung'), undefined);
  assert.equal((await lee.get(`/work-months/${M}/${id.jung}`)).status, 404);
  const now = (await row(`SELECT to_char((now() AT TIME ZONE 'Asia/Seoul')::date, 'YYYY-MM') AS m`)).m;
  assert.equal((await close(yoon, now)).status, 400); assert.equal((await close(choi)).status, 403); assert.equal((await close()).status, 409);
});
