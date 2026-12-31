// 58편 확인: 틀린 줄이 있으면 아무도 안 들어가고, 넣을 때 다시 보고, 두 번 눌러도 한 번이다.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startLab } from './helper.js';
import { main, ids } from './approvals-helper.js';

let lab, id, yoon, choi, lee, parseRoster, checkRoster;
const HEAD = '아이디,이름,직함,부서,첫날';
const row = async (sql, p) => (await lab.sql(sql, p))[0];
const count = async () => Number((await row('SELECT count(*) AS n FROM users')).n);
const up = async (who, text, name = '명단.csv') => {
  await who.get('/people/import');
  const r = await who.postFile('/people/import', { name, content: Buffer.isBuffer(text) ? text : Buffer.from(text), type: 'text/csv' });
  return { ...r, no: Number(r.location?.match(/\/people\/import\/(\d+)/)?.[1]) };
};
const page = async (who, no) => main((await who.get(`/people/import/${no}`)).text);
const nums = (t) => ['total', 'ok', 'bad', 'skipped'].map((k) => Number(t.match(new RegExp(`<section[^>]*data-${k}="(\\d+)"`))?.[1]));
const badLines = (t) => [...t.matchAll(/<tr[^>]*>/g)].map((m) => m[0]).filter((x) => /data-bad="1"/.test(x)).map((x) => Number(x.match(/data-line="(\d+)"/)[1])).sort((a, b) => a - b);
const press = async (who, no, what) => { await who.get(`/people/import/${no}`); return who.post(`/people/import/${no}/${what}`); };

before(async () => {
  lab = await startLab(); id = await ids(lab); ({ parseRoster, checkRoster } = await import('../src/people-import.js'));
  [yoon, choi, lee] = await Promise.all(['yoon', 'choi', 'lee'].map((u) => lab.as(u)));
});
after(async () => { await lab.stop(); });

test('핵심: 미리 볼 때는 아무도 안 생기고, 넣으면 한 번에 들어간다', async () => {
  const n = await count();
  const { status, no } = await up(yoon, `\ufeff${HEAD}\r\nhong1,홍길순,사원,영업팀,2024-03-04\r\nhong2,"홍, 길동",대리,개발팀,2027. 1. 4.\r\n,,,,\r\n`);
  assert.equal(status, 302); assert.equal(await count(), n);
  assert.deepEqual(nums(await page(yoon, no)), [2, 2, 0, 1]);
  assert.equal((await press(yoon, no, 'apply')).status, 302); assert.equal(await count(), n + 2);
  assert.match(await page(yoon, no), /data-done="2"/);
  const u = await row(`SELECT display_name, title, starts_on::text AS s, (SELECT name FROM departments WHERE id = department_id) AS d FROM users WHERE username = 'hong2'`);
  assert.deepEqual(u, { display_name: '홍, 길동', title: '대리', s: '2027-01-04', d: '개발팀' });
  assert.ok(await row(`SELECT 1 FROM org_assignments a JOIN users u ON u.id = a.user_id WHERE u.username = 'hong1' AND a.ends_on IS NULL`));
});

test('핵심: 틀린 줄이 하나라도 있으면 넣기가 없고, 줄 번호와 까닭이 나온다', async () => {
  const n = await count();
  const { no } = await up(yoon, `${HEAD}\nok1,가나다,사원,영업팀,2024-01-02\nkim,이미있음,사원,영업팀,2024-01-02\ndup1,하나,사원,영업팀,2024-01-02\ndup1,둘,사원,개발팀,2024-01-02\nbad5,다섯,사원,영업,2024-01-02\nbad6,여섯,사원,영업팀,2024-02-30\nBad 7,,사원,영업팀,2024-01-02\n`);
  const t = await page(yoon, no);
  assert.deepEqual(nums(t), [7, 1, 6, 0]); assert.deepEqual(badLines(t), [3, 4, 5, 6, 7, 8]);
  assert.doesNotMatch(t, /\/apply"/); assert.equal((await press(yoon, no, 'apply')).status, 409); assert.equal(await count(), n);
});

test('핵심: 넣을 때 다시 본다. 그 사이 같은 아이디가 생기면 아무도 안 들어간다', async () => {
  const { no } = await up(yoon, `${HEAD}\nlate1,하나,사원,영업팀,2024-01-02\nlate2,둘,사원,영업팀,2024-01-02\n`);
  await lab.sql(`INSERT INTO users(username, display_name, title, password_hash, department_id) SELECT 'late2', '먼저', '사원', 'x', id FROM departments LIMIT 1`);
  const n = await count(); assert.equal((await press(yoon, no, 'apply')).status, 409); assert.equal(await count(), n);
  assert.equal(await row(`SELECT 1 FROM users WHERE username = 'late1'`), undefined);
});

test('핵심: 미리 본 뒤에 부서 이름이 바뀌면 아무도 안 들어간다. 다른 인사 담당은 남의 미리 보기를 못 본다', async () => {
  const { no } = await up(yoon, `${HEAD}\ndept1,하나,사원,개발팀,2024-01-02\ndept2,둘,사원,영업팀,2024-01-02\n`); const n = await count();
  await lab.sql(`INSERT INTO user_roles(user_id, role) VALUES ($1, 'hr_manager') ON CONFLICT DO NOTHING`, [id.lee]);
  assert.equal((await lee.get('/people/import')).status, 200); assert.equal((await lee.get(`/people/import/${no}`)).status, 404); for (const w of ['apply', 'drop']) assert.equal((await lee.post(`/people/import/${no}/${w}`)).status, 404);
  await lab.sql(`DELETE FROM user_roles WHERE user_id = $1 AND role = 'hr_manager'`, [id.lee]);
  await lab.sql(`UPDATE departments SET name = '개발1팀' WHERE name = '개발팀'`); try { assert.equal((await press(yoon, no, 'apply')).status, 409); assert.equal(await count(), n); } finally { await lab.sql(`UPDATE departments SET name = '개발팀' WHERE name = '개발1팀'`); }
});

test('경계: 동시에 두 번 눌러도 한 번만 들어가고, 줄 내용은 지워진다', async () => {
  const { no } = await up(yoon, `${HEAD}\ntwice1,하나,사원,영업팀,2024-01-02\n`); const n = await count(); await page(yoon, no);
  const r = await Promise.all([1, 2].map(() => yoon.post(`/people/import/${no}/apply`)));
  assert.ok(r.every((x) => x.status === 302), JSON.stringify(r.map((x) => x.status))); assert.equal(await count(), n + 1);
  assert.equal(await row('SELECT 1 FROM people_import_rows WHERE import_id = $1', [no]), undefined);
});

test('핵심: 넣은 사람은 아직 로그인할 수 없다', async () => {
  const { no } = await up(yoon, `${HEAD}\nnopass,새사람,사원,영업팀,2024-01-02\n`); await press(yoon, no, 'apply');
  for (const p of ['pass1234', 'nopass', '', 'x']) { const c = lab.anon(); await c.get('/login'); await c.post('/login', { username: 'nopass', password: p }); assert.notEqual((await c.get('/me')).status, 200); assert.equal((await c.get('/boards')).status, 302); }
});

test('거부: 모르는 칸, 빠진 칸, 너무 긴 파일은 통째로 받지 않는다', async () => {
  for (const t of [`${HEAD},비밀번호\na1b,가,사원,영업팀,2024-01-02,1234\n`, '아이디,이름,직함,부서\na1b,가,사원,영업팀\n', `아이디,${HEAD}\n`, '', `${HEAD}\n${Array.from({ length: 501 }, (_, i) => `p${i}a,가,사원,영업팀,2024-01-02`).join('\n')}\n`]) assert.equal((await up(yoon, t)).status, 400, t.slice(0, 40));
});

test('경계: 칸 순서가 달라도, 그냥 CSV(EUC-KR)여도 읽는다', async () => {
  const { rows } = parseRoster(Buffer.concat([Buffer.from([0xc0, 0xcc, 0xb8, 0xa7]), Buffer.from(','), Buffer.from([0xbe, 0xc6, 0xc0, 0xcc, 0xb5, 0xf0]), Buffer.from(','), Buffer.from([0xc1, 0xf7, 0xc7, 0xd4]), Buffer.from(','), Buffer.from([0xba, 0xce, 0xbc, 0xad]), Buffer.from(','), Buffer.from([0xc3, 0xb9, 0xb3, 0xaf]), Buffer.from('\r\n'), Buffer.from([0xc8, 0xab]), Buffer.from(',euckr1,'), Buffer.from([0xbb, 0xe7, 0xbf, 0xf8]), Buffer.from(','), Buffer.from([0xbf, 0xb5, 0xbe, 0xf7, 0xc6, 0xc0]), Buffer.from(',2024/1/2\r\n')]));
  assert.equal(rows.length, 1);
  const [r] = checkRoster(rows, { departments: ['영업팀'], usernames: [], today: '2027-06-01' });
  assert.deepEqual(r.problems, []); assert.equal(r.line, 2);
  const far = checkRoster(parseRoster(Buffer.from(`${HEAD}\nfar1,가,사원,영업팀,2028-06-02\n`)).rows, { departments: ['영업팀'], usernames: [], today: '2027-06-01' });
  assert.equal(far[0].problems.length, 1);
});

test('경계: 30분이 지나면 넣을 수 없고 내용이 지워진다. 그만두어도 지워진다', async () => {
  const { no } = await up(yoon, `${HEAD}\nold1,하나,사원,영업팀,2024-01-02\n`); await lab.sql(`UPDATE people_imports SET expires_at = now() - interval '1 minute' WHERE id = $1`, [no]);
  assert.equal((await press(yoon, no, 'apply')).status, 409); await yoon.get('/people/import');
  const b = await up(yoon, `${HEAD}\nold2,하나,사원,영업팀,2024-01-02\n`); assert.equal((await press(yoon, b.no, 'drop')).status, 302);
  assert.equal(await row('SELECT 1 FROM people_import_rows WHERE import_id = ANY($1)', [[no, b.no]]), undefined); assert.equal(await row(`SELECT 1 FROM users WHERE username IN ('old1','old2')`), undefined);
});

test('거부: 인사 담당만. 기록과 백업에 이름이 없다', async () => {
  const { no } = await up(yoon, `${HEAD}\nsecret9,비밀이름,사원,영업팀,2024-01-02\n`);
  for (const who of [choi, lee]) { assert.equal((await who.get('/people/import')).status, 404); assert.equal((await who.get(`/people/import/${no}`)).status, 404); await who.get('/boards'); assert.equal((await who.post(`/people/import/${no}/apply`)).status, 404); }
  await press(yoon, no, 'apply');
  const ev = await lab.sql(`SELECT detail::text AS d, result FROM audit_events WHERE action LIKE 'people.import%'`);
  assert.ok(ev.length > 0 && ev.some((e) => e.result === 'denied')); assert.ok(ev.every((e) => !/secret9|비밀이름|명단/.test(e.d)));
  const s = await yoon.get('/people/import/sample.csv'); assert.equal(s.status, 200); assert.equal(s.body.subarray(0, 3).toString('hex'), 'efbbbf'); assert.match(s.text, /아이디,이름,직함,부서,첫날/);
  const { SKIP_TABLES } = await import('../scripts/backup-common.js'); assert.ok(SKIP_TABLES.includes('people_import_rows'));
});
