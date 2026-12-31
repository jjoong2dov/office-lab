// 42편 확인: 입사 예정자를 넣으면 부서마다 할 일이 생기고, 로그인은 첫날부터 열린다.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startLab } from './helper.js';
import { hiddenFields, main, ids } from './approvals-helper.js';

let lab, id, yoon, park, lee, choi;
const day = async (n) => (await lab.sql(`SELECT to_char((now() AT TIME ZONE 'Asia/Seoul')::date + $1::int, 'YYYY-MM-DD') AS d`, [n]))[0].d;
const last = (loc) => Number(String(loc).split('/').pop());
const row = async (sql, p) => (await lab.sql(sql, p))[0];
const form = async () => hiddenFields((await yoon.get('/onboarding/new')).text);
const add = async (name, n, dept = id.sales, extra = {}) => {
  const hidden = await form();
  return yoon.post('/onboarding', { ...hidden, display_name: name, department: String(dept), title: '사원', starts_on: await day(n), ...extra });
};
const task = (on, code) => row(`SELECT id::int AS id, to_char(due_on, 'YYYY-MM-DD') AS due, done_by::int AS done_by FROM onboarding_tasks WHERE onboarding_id = $1 AND code = $2`, [on, code]);
const post = async (who, path, fields = {}) => { await who.get('/onboarding'); return who.post(path, fields); };
const account = async (on, username) => { await yoon.get(`/onboarding/${on}`); return yoon.post(`/onboarding/${on}/account`, { username }); };
const first = (html) => html.match(/<code[^>]*data-first-password[^>]*>([^<]+)<\/code>/)?.[1];

before(async () => {
  lab = await startLab(); id = await ids(lab);
  [yoon, park, lee, choi] = await Promise.all(['yoon', 'park', 'lee', 'choi'].map((u) => lab.as(u)));
});
after(async () => { await lab.stop(); });

test('정상: 입사 예정자를 넣으면 부서마다 할 일과 끝낼 날이 생긴다', async () => {
  const res = await add('오하린', 5);
  assert.equal(res.status, 302); const on = last(res.location);
  const list = await lab.sql(`SELECT t.code, d.name, to_char(t.due_on, 'YYYY-MM-DD') AS due FROM onboarding_tasks t JOIN departments d ON d.id = t.department_id WHERE t.onboarding_id = $1`, [on]);
  const by = Object.fromEntries(list.map((t) => [t.code, [t.name, t.due]]));
  assert.deepEqual(by, {
    account: ['경영지원팀', await day(2)], laptop: ['개발팀', await day(2)], desk: ['경영지원팀', await day(4)],
    papers: ['경영지원팀', await day(5)], guide: ['영업팀', await day(4)],
  });
  const html = (await lee.get('/onboarding')).text;
  assert.match(html, new RegExp(`<tr[^>]*data-onboarding="${on}"[^>]*data-left="5"`));
  assert.match(main(html), /오하린/); assert.match(main(html), /D-5/);
});

test('경계: 첫날이 내일이면 이미 지난 끝낼 날은 오늘이 되고, 내 부서 건수에 잡힌다', async () => {
  const on = last((await add('류건우', 1)).location);
  assert.equal((await task(on, 'laptop')).due, await day(0));
  assert.equal((await task(on, 'desk')).due, await day(0));
  const mine = main((await park.get('/onboarding?mine=1')).text);
  assert.match(mine, new RegExp(`data-task="${(await task(on, 'laptop')).id}"`));
  assert.doesNotMatch(mine, new RegExp(`data-task="${(await task(on, 'desk')).id}"`));
  assert.match(mine, /data-state="today"/);
});

test('핵심: 맡은 부서만 끝냈다고 누르고, 되돌리면 이유까지 남는다', async () => {
  const on = last((await add('배서윤', 6)).location); const t = await task(on, 'laptop');
  assert.equal((await post(lee, `/onboarding/tasks/${t.id}/done`)).status, 403);
  assert.equal((await post(park, `/onboarding/tasks/${t.id}/done`)).status, 302);
  assert.equal((await post(park, `/onboarding/tasks/${t.id}/done`)).status, 409);
  assert.equal((await task(on, 'laptop')).done_by, id.park);
  assert.equal((await post(park, `/onboarding/tasks/${t.id}/undo`, { note: ' ' })).status, 400);
  assert.equal((await post(park, `/onboarding/tasks/${t.id}/undo`, { note: '다른 노트북이었음' })).status, 302);
  assert.equal((await task(on, 'laptop')).done_by, null);
  const log = await lab.sql('SELECT action, note FROM onboarding_task_log WHERE task_id = $1 ORDER BY id', [t.id]);
  assert.deepEqual(log.map((l) => l.action), ['done', 'undone']); assert.equal(log[1].note, '다른 노트북이었음');
  await assert.rejects(lab.sql('DELETE FROM onboarding_task_log WHERE task_id = $1', [t.id]));
  await assert.rejects(lab.sql('DELETE FROM onboarding_tasks WHERE id = $1', [t.id]));
});

test('거부: 계정 만들기는 손으로 끝내지 못한다', async () => {
  const on = last((await add('남기준', 6)).location);
  const res = await post(choi, `/onboarding/tasks/${(await task(on, 'account')).id}/done`);
  assert.ok([400, 409].includes(res.status)); assert.equal((await task(on, 'account')).done_by, null);
});

test('핵심: 첫날 전에는 맞는 비밀번호도 틀린 비밀번호와 같은 응답이고, 첫날이 되면 바로 열린다', async () => {
  const on = last((await add('신유찬', 4)).location);
  const made = await account(on, 'shinyc');
  assert.equal(made.status, 200); const pw = first(made.text); assert.ok(pw && pw.length >= 10);
  assert.ok((await task(on, 'account')).done_by);
  assert.doesNotMatch((await yoon.get(`/onboarding/${on}`)).text, new RegExp(pw.replace(/[^\w]/g, '\\$&')));
  const u = await row('SELECT id::int AS id, password_hash FROM users WHERE username = $1', ['shinyc']);
  assert.ok(!u.password_hash.includes(pw));
  const strip = (t) => t.replace(/value="[^"]*"/g, '');
  const early = await lab.anon().post('/login', { username: 'shinyc', password: pw });
  const wrong = await lab.anon().post('/login', { username: 'shinyc', password: 'wrong-password' });
  assert.notEqual(early.status, 302); assert.equal(early.status, wrong.status); assert.equal(strip(early.text), strip(wrong.text));
  await lab.sql(`UPDATE users SET starts_on = (now() AT TIME ZONE 'Asia/Seoul')::date WHERE id = $1`, [u.id]);
  assert.equal((await lab.anon().post('/login', { username: 'shinyc', password: pw })).status, 302);
});

test('경계: 소속 이력과 입사일은 첫날부터 시작하고, 첫날 전에는 결재자로 고를 수 없다', async () => {
  const on = last((await add('문채아', 8)).location);
  assert.equal((await account(on, 'chaea')).status, 200);
  const u = await row(`SELECT u.id::int AS id, to_char(u.hired_on, 'YYYY-MM-DD') AS hired, to_char(a.starts_on, 'YYYY-MM-DD') AS starts, a.ends_on
    FROM users u JOIN org_assignments a ON a.user_id = u.id WHERE u.username = 'chaea'`);
  assert.equal(u.hired, await day(8)); assert.equal(u.starts, await day(8)); assert.equal(u.ends_on, null);
  assert.doesNotMatch(main((await lee.get('/approvals/new')).text), /문채아/);
});

test('거부: 이미 있는 아이디, 두 번째 계정, 모양이 틀린 아이디', async () => {
  const on = last((await add('도지훈', 9)).location);
  assert.equal((await account(on, 'lee')).status, 409);
  assert.equal((await account(on, 'A b')).status, 400);
  assert.equal((await account(on, 'dojihoon')).status, 200);
  assert.equal((await account(on, 'dojihoon2')).status, 409);
});

test('핵심: 같은 화면에서 두 번 눌러도 한 명, 동시에 눌러도 한 명', async () => {
  const hidden = await form(); const body = { ...hidden, display_name: '강이레', department: String(id.dev), title: '사원', starts_on: await day(10) };
  const [a, b] = await Promise.all([yoon.post('/onboarding', body), yoon.post('/onboarding', body)]);
  assert.equal(a.status, 302); assert.equal(b.status, 302); assert.equal(a.location, b.location);
  assert.equal(Number((await row(`SELECT count(*) AS n FROM onboardings WHERE display_name = '강이레'`)).n), 1);
});

test('경계: 첫날이 돼야 입사로 바꿀 수 있고, 준비가 안 끝나도 막지 않는다', async () => {
  const later = last((await add('표민서', 3)).location);
  await account(later, 'pyoms'); await yoon.get(`/onboarding/${later}`);
  assert.equal((await yoon.post(`/onboarding/${later}/join`)).status, 409);
  const now = last((await add('진소율', 0)).location);
  await yoon.get(`/onboarding/${now}`); assert.equal((await yoon.post(`/onboarding/${now}/join`)).status, 409, '계정이 없다');
  await account(now, 'jinsy'); await yoon.get(`/onboarding/${now}`);
  assert.equal((await yoon.post(`/onboarding/${now}/join`)).status, 302);
  assert.equal((await row('SELECT status FROM onboardings WHERE id = $1', [now])).status, 'joined');
  assert.match(main((await park.get('/onboarding')).text), new RegExp(`data-task="${(await task(now, 'laptop')).id}"`), '안 끝난 일은 계속 보인다');
});

test('정상: 취소하면 만들어 둔 계정도 막히고 할 일이 목록에서 빠진다', async () => {
  const on = last((await add('탁예준', 0)).location); const pw = first((await account(on, 'takyj')).text);
  await yoon.get(`/onboarding/${on}`);
  assert.equal((await yoon.post(`/onboarding/${on}/cancel`, { note: '오지 않기로 함' })).status, 302);
  assert.notEqual((await lab.anon().post('/login', { username: 'takyj', password: pw })).status, 302);
  assert.doesNotMatch(main((await yoon.get('/onboarding')).text), /탁예준/);
  await yoon.get(`/onboarding/${on}`); assert.equal((await yoon.post(`/onboarding/${on}/cancel`, { note: '또' })).status, 409);
});

test('거부: 인사 담당이 아니면 넣거나 계정을 만들지 못한다. 시스템 관리자도 마찬가지다', async () => {
  for (const who of [choi, lee]) {
    assert.equal((await who.get('/onboarding/new')).status, 403);
    assert.equal((await post(who, '/onboarding', { display_name: '아무개', department: String(id.dev), title: '사원', starts_on: await day(3) })).status, 403);
  }
  const on = last((await add('엄태린', 7)).location);
  assert.equal((await post(choi, `/onboarding/${on}/account`, { username: 'eomtr' })).status, 403);
  assert.equal((await add('지난날', -1)).status, 400); assert.equal((await add('먼날', 400)).status, 400);
});

test('기록: 넣기·계정·입사·취소가 남고, 이름과 아이디는 남지 않는다', async () => {
  const list = await lab.sql(`SELECT action, detail::text AS detail FROM audit_events WHERE action LIKE 'onboarding.%' AND result = 'ok'`);
  for (const a of ['create', 'account', 'join', 'cancel']) assert.ok(list.some((e) => e.action === `onboarding.${a}`), a);
  assert.doesNotMatch(list.map((e) => e.detail).join(' '), /오하린|shinyc|오지 않기로/);
});
