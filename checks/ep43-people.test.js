// 43편 확인: 같은 직원 정보라도 보는 사람마다 칸이 다르고, 볼 수 없는 칸은 찾기와 내려받기에도 없다.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startLab } from './helper.js';
import { main, ids } from './approvals-helper.js';

let lab, id, lee, kim, seo, yoon, choi, jung;
const row = async (sql, p) => (await lab.sql(sql, p))[0];
const person = async (who, n) => (await who.get(`/people/${id[n]}`)).text;
const fields = (html) => [...new Set([...main(html).matchAll(/<dd[^>]*data-field="(\w+)"/g)].map((m) => m[1]))].sort();
const PUB = ['department', 'display_name', 'ext', 'title'], WORK = ['hired_on', 'staff_no'], PER = ['address', 'email', 'phone'];
const people = (n) => row('SELECT * FROM people WHERE user_id = $1', [id[n]]);
const save = async (who, over = {}) => {
  await who.get('/people/me');
  const me = await row(`SELECT p.* FROM people p JOIN users u ON u.id = p.user_id WHERE u.username = $1`, [who.name]);
  return who.post('/people/me', { ext: me.ext, phone: me.phone, email: me.email, address: me.address, ...over });
};
const ask = async (who, field, value, reason = '서류와 다릅니다') => { await who.get(`/people/${id[who.name]}`); return who.post('/people/me/requests', { field, value, reason }); };
const lastRequest = async () => (await row('SELECT max(id)::int AS id FROM people_requests')).id;
const decide = async (who, n, action, note = '확인함') => { await who.get('/people'); return who.post(`/people/requests/${n}/${action}`, { note }); };

before(async () => {
  lab = await startLab(); id = await ids(lab);
  [lee, kim, seo, yoon, choi, jung] = await Promise.all(['lee', 'kim', 'seo', 'yoon', 'choi', 'jung'].map(async (u) => Object.assign(await lab.as(u), { name: u })));
});
after(async () => { await lab.stop(); });

test('핵심: 같은 사람을 열어도 본인·부서장·인사 담당·다른 직원에게 보이는 칸이 다르다', async () => {
  assert.deepEqual(fields(await person(lee, 'lee')), [...PUB, ...WORK, ...PER].sort());
  assert.deepEqual(fields(await person(yoon, 'lee')), [...PUB, ...WORK, ...PER].sort());
  assert.deepEqual(fields(await person(seo, 'lee')), [...PUB, ...WORK].sort());
  assert.deepEqual(fields(await person(kim, 'lee')), PUB);
  // 47편부터 choi 는 급여 담당도 맡아 사번과 입사일을 본다. 여기서는 그 역할을 빼고, 시스템 관리자라는 이유로 보이는 칸이 없는지 본다.
  const pay = await lab.sql(`DELETE FROM user_roles WHERE user_id = $1 AND role = 'payroll_manager' RETURNING role`, [id.choi]);
  const seen = fields(await person(choi, 'lee'));
  for (const { role } of pay) await lab.sql('INSERT INTO user_roles(user_id, role) VALUES ($1, $2)', [id.choi, role]);
  assert.deepEqual(seen, PUB, '시스템 관리자');
});

test('핵심: 볼 수 없는 값과 이름표가 응답 어디에도 없다', async () => {
  const p = await people('lee');
  for (const who of [kim, choi, seo]) {
    const detail = main(await person(who, 'lee')), list = main((await who.get('/people')).text);
    for (const v of [p.phone, p.email, p.address]) { assert.ok(!detail.includes(v), v); assert.ok(!list.includes(v), v); }
    assert.doesNotMatch(detail, /휴대전화|개인 이메일/);
  }
  assert.ok(!main(await person(kim, 'lee')).includes(p.staff_no));
});

test('핵심: 볼 수 없는 칸의 값으로는 찾아지지 않는다', async () => {
  const p = await people('lee'); const tr = new RegExp(`data-person="${id.lee}"`);
  const find = async (who, q) => main((await who.get(`/people?q=${encodeURIComponent(q)}`)).text);
  assert.match(await find(yoon, p.phone), tr);
  assert.match(await find(kim, '이도윤'), tr);
  for (const v of [p.phone, p.email.slice(0, 6), p.address, p.staff_no]) assert.doesNotMatch(await find(kim, v), tr, v);
  assert.match(await find(seo, p.staff_no), tr); assert.doesNotMatch(await find(seo, p.phone), tr);
});

test('경계: 내려받기도 같은 칸이다', async () => {
  const p = await people('lee');
  const mine = (await kim.get('/people.csv')).text, hr = (await yoon.get('/people.csv')).text;
  assert.ok(!mine.includes(p.phone) && mine.includes('이도윤')); assert.ok(hr.includes(p.phone) && hr.includes(p.staff_no));
  assert.ok(mine.includes((await people('kim')).phone), '자기 것은 있다');
});

test('정상: 연락처는 본인이 고치면 바로 바뀌고, 다른 칸이 같이 와도 바뀌지 않는다', async () => {
  const before_ = await people('lee');
  const res = await save(lee, { phone: '010-0000-7777', staff_no: 'S9999', hired_on: '2001-01-01', title: '사장' });
  assert.equal(res.status, 302);
  const p = await people('lee'); assert.equal(p.phone, '010-0000-7777'); assert.equal(p.staff_no, before_.staff_no);
  assert.ok(main(await person(yoon, 'lee')).includes('010-0000-7777'));
  assert.equal((await row('SELECT title FROM users WHERE id = $1', [id.lee])).title, '사원');
  const log = await lab.sql('SELECT * FROM people_changes WHERE user_id = $1', [id.lee]);
  assert.deepEqual(log.map((l) => l.field), ['phone']); assert.ok(!JSON.stringify(log).includes(before_.phone));
  await assert.rejects(lab.sql('DELETE FROM people_changes'));
  assert.equal((await save(lee, { phone: '전화 주세요' })).status, 400);
  assert.equal((await save(lee, { email: 'lee골뱅이' })).status, 400);
});

test('핵심: 입사일은 요청하고 인사 담당이 받아들여야 바뀐다. 달라지는 연차가 먼저 보인다', async () => {
  const hired = async () => (await row(`SELECT to_char(hired_on, 'YYYY-MM-DD') AS d FROM users WHERE id = $1`, [id.lee])).d;
  const old = await hired();
  assert.equal((await ask(lee, 'hired_on', old)).status, 400);
  assert.equal((await ask(lee, 'hired_on', '2025-02-03')).status, 302); const n = await lastRequest();
  assert.equal((await ask(lee, 'hired_on', '2025-02-04')).status, 409);
  assert.equal(await hired(), old);
  const page = main((await yoon.get('/people/requests')).text);
  for (const t of [old, '2025-02-03', '연차']) assert.ok(page.includes(t), t);
  assert.equal((await lee.get('/people/requests')).status, 403); assert.equal((await decide(choi, n, 'accept')).status, 403);
  assert.equal((await decide(yoon, n, 'accept')).status, 302); assert.equal(await hired(), '2025-02-03');
  assert.equal((await decide(yoon, n, 'accept')).status, 409);
});

test('거부: 자기 요청은 자기가 받아들이지 못하고, 그사이 값이 달라졌으면 받아들여지지 않는다', async () => {
  assert.equal((await ask(yoon, 'display_name', '윤소하')).status, 302);
  assert.equal((await decide(yoon, await lastRequest(), 'accept')).status, 403);
  assert.equal((await ask(kim, 'hired_on', '2022-07-01')).status, 302); const n = await lastRequest();
  await lab.sql(`UPDATE users SET hired_on = '2022-05-02' WHERE id = $1`, [id.kim]);
  assert.equal((await decide(yoon, n, 'accept')).status, 409);
  assert.equal((await decide(yoon, n, 'reject')).status, 302);
});

test('경계: 부서장이 옮기면 다음 요청부터 옛 부서원의 업무 칸을 못 본다', async () => {
  const { transferUser } = await import('../src/org.js');
  await transferUser(lab.pool, { userId: id.seo, departmentId: id.dev });
  assert.deepEqual(fields(await person(seo, 'kim')), PUB);
});

test('정상: 42편에서 만드는 사람에게도 사번이 붙는다. 사번은 바뀌지 않는다', async () => {
  const all = await lab.sql('SELECT p.staff_no FROM users u LEFT JOIN people p ON p.user_id = u.id');
  assert.ok(all.every((p) => /^S\d{4}$/.test(p.staff_no))); assert.equal(new Set(all.map((p) => p.staff_no)).size, all.length);
  await assert.rejects(lab.sql(`UPDATE people SET staff_no = 'S8888' WHERE user_id = $1`, [id.jung]));
  const hidden = (await yoon.get('/onboarding/new')).text.match(/name="submit_key" value="([^"]+)"/)[1];
  const d = (await row(`SELECT to_char((now() AT TIME ZONE 'Asia/Seoul')::date + 3, 'YYYY-MM-DD') AS d`)).d;
  const at = (await yoon.post('/onboarding', { submit_key: hidden, display_name: '새사람', department: String(id.dev), title: '사원', starts_on: d })).location;
  await yoon.get(at); assert.equal((await yoon.post(`${at}/account`, { username: 'newone' })).status, 200);
  assert.match((await row(`SELECT p.staff_no FROM people p JOIN users u ON u.id = p.user_id WHERE u.username = 'newone'`)).staff_no, /^S\d{4}$/);
});

test('기록: 인사 담당이 남의 개인 칸을 열면 남고, 값은 남지 않는다. 자기 것을 열면 남지 않는다', async () => {
  const count = async (who) => Number((await row(`SELECT count(*) AS n FROM audit_events WHERE action = 'people.view_personal' AND actor_id = $1`, [id[who]])).n);
  const [a, b] = [await count('yoon'), await count('jung')];
  await person(yoon, 'jung'); await person(yoon, 'yoon'); await person(jung, 'jung');
  assert.equal(await count('yoon'), a + 1); assert.equal(await count('jung'), b);
  const all = JSON.stringify(await lab.sql(`SELECT detail FROM audit_events WHERE action LIKE 'people.%'`));
  assert.doesNotMatch(all, /010-0000|example\.com|2025-02-03/);
});
