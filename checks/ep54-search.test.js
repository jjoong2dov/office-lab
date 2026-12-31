// 54편 확인: 볼 수 없는 것은 결과에도 건수에도 없고, 찾은 말은 기록에 남지 않는다.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startLab } from './helper.js';
import { main, ids } from './approvals-helper.js';

let lab, id, kim, park, snippet;
const total = (t, k) => Number(t.match(new RegExp(`data-kind="${k}"[^>]*data-total="(\\d+)"`))?.[1]);
const hits = (t) => [...t.matchAll(/data-hit="([\w-]+)"/g)].map((m) => m[1]);
const find = async (who, q, extra = '') => { const r = await who.get(`/search?q=${encodeURIComponent(q)}${extra}`); return { status: r.status, t: main(r.text) }; };
const write = async (who, board, title, body) => { await who.get(`/boards/${board}/new`); const r = await who.post(`/boards/${board}/posts`, { title, body }); assert.equal(r.status, 302); return Number(r.location.match(/\d+/)[0]); };
const file = (name, content) => ({ name, content, type: 'application/pdf' });
const up = async (who, title, name, scope = 'mine') => { await who.get('/library/new'); const r = await who.postFile('/library', file(name, title + name), { title, purpose: '거래처 안내용', scope }); assert.equal(r.status, 302); return Number(r.location.match(/\d+/)[0]); };
let sales, all, p1, p2, d1;

before(async () => {
  lab = await startLab(); id = await ids(lab); ({ snippet } = await import('../src/search.js'));
  [kim, park] = await Promise.all(['kim', 'park'].map((u) => lab.as(u)));
  sales = (await lab.sql('SELECT id FROM boards WHERE department_id = $1', [id.sales]))[0].id; all = (await lab.sql('SELECT id FROM boards WHERE department_id IS NULL'))[0].id;
  p1 = await write(kim, sales, '봄 전시회 준비', '부스 배치도는 자료실에 있습니다. 은하전시장 2층입니다.');
  p2 = await write(kim, all, '주차 안내', '은하전시장 지하 주차장을 씁니다. 할인율은 100%_확정 <b>아님</b>');
  d1 = await up(kim, '봄 전시회 배치도', '은하_배치도_최종.pdf');
});
after(async () => { await lab.stop(); });

test('핵심: 게시판과 자료실을 한 번에 찾는다', async () => {
  const { t } = await find(kim, '은하'); assert.equal(total(t, 'post'), 2); assert.equal(total(t, 'doc'), 1);
  assert.deepEqual(hits(t).sort(), [`doc-${d1}`, `post-${p1}`, `post-${p2}`].sort()); assert.match(t, /<mark>은하<\/mark>/);
});

test('핵심: 볼 수 없는 것은 결과에도 건수에도 없고, 있다는 말도 하지 않는다', async () => {
  const { t } = await find(park, '은하'); assert.deepEqual(hits(t), [`post-${p2}`]); assert.equal(total(t, 'post'), 1); assert.equal(total(t, 'doc'), 0);
  const none = (await find(park, '배치도')).t; assert.equal(total(none, 'post') || 0, 0); assert.equal(total(none, 'doc') || 0, 0); assert.doesNotMatch(none, /볼 수 없|권한/);
  await lab.sql('UPDATE org_assignments SET starts_on = current_date - 60'); const { transferUser } = await import('../src/org.js');
  await transferUser(lab.pool, { userId: id.lee, departmentId: id.dev }); assert.equal(total((await find(await lab.as('lee'), '배치도')).t, 'post') || 0, 0, '부서를 옮기면 바로');
});

test('경계: 띄어 쓴 말은 모두 들어 있어야 하고, 제목에 있는 것이 먼저다', async () => {
  assert.deepEqual(hits((await find(kim, '배치도 전시회')).t).filter((h) => h.startsWith('post')), [`post-${p1}`]); assert.equal(hits((await find(kim, '전시회 주차')).t).length, 0);
  const late = await write(kim, sales, '다른 이야기', '주차 자리가 모자랍니다'); const h = hits((await find(kim, '주차')).t); assert.ok(h.indexOf(`post-${p2}`) < h.indexOf(`post-${late}`));
});

test('경계: 특수 글자는 그대로 찾고, 글 안의 꺾쇠가 화면을 깨지 않는다', async () => {
  assert.deepEqual(hits((await find(kim, '100%_확정')).t), [`post-${p2}`]); assert.equal(hits((await find(kim, '%%')).t).length, 0); assert.equal(hits((await find(kim, '__')).t).length, 0);
  assert.doesNotMatch((await find(kim, '확정')).t, /<b>아님/);
  const r = await find(kim, '"><script>x'); assert.equal(r.status, 200); assert.doesNotMatch(r.t, /<script>x/);
});

test('거부: 짧은 말, 빈 칸', async () => {
  const a = await find(kim, '은'); assert.equal(a.status, 200); assert.match(a.t, /두 글자 이상/); assert.equal(hits(a.t).length, 0);
  assert.equal((await kim.get('/search')).status, 200); assert.equal((await lab.anon().get('/search?q=은하')).status, 302);
});

test('핵심: 지난 파일과 그만 쓴 문서는 켜야 나오고, 무엇인지 적힌다', async () => {
  await kim.get(`/library/${d1}`); assert.equal((await kim.postFile(`/library/${d1}/files`, file('부스도면.pdf', '새 도면'), { base_version: '1', change_note: '도면 교체' })).status, 302);
  assert.equal(total((await find(kim, '은하_배치도')).t, 'doc') || 0, 0); const h = await find(kim, '은하_배치도', '&history=1'); assert.ok(hits(h.t).includes(`doc-${d1}-v1`)); assert.match(h.t, /지난 파일/);
  assert.ok(!hits((await find(park, '은하_배치도', '&history=1')).t).length);
  const d2 = await up(kim, '옛날 요금표', '요금.pdf'); await kim.get(`/library/${d2}`); await kim.post(`/library/${d2}/stop`, { note: '바뀜' });
  assert.equal(total((await find(kim, '요금표')).t, 'doc') || 0, 0); assert.match((await find(kim, '요금표', '&history=1')).t, /그만 쓴 문서/);
});

test('경계: 공지는 가장 최근 본문에서 찾는다', async () => {
  await kim.get(`/posts/${p2}`); assert.equal((await kim.post(`/posts/${p2}/notice`)).status, 302); await kim.get(`/posts/${p2}`);
  assert.equal((await kim.post(`/posts/${p2}/notice/revise`, { body: '해오름극장 옆 주차장을 씁니다.', what_changed: '장소', again: '1', version: '1' })).status, 302);
  assert.deepEqual(hits((await find(kim, '해오름')).t), [`post-${p2}`]); assert.ok(!hits((await find(kim, '지하')).t).includes(`post-${p2}`));
});

test('경계: 20건이 넘으면 건수는 모두, 줄은 20개', async () => {
  for (let i = 0; i < 22; i++) await lab.sql(`INSERT INTO posts(board_id, author_id, title, body, author_department_name, author_title) VALUES ($1, $2, $3, '본문', '영업팀', '대리')`, [all, id.kim, `별똥별 소식 ${i}`]);
  const { t } = await find(park, '별똥별'); assert.equal(total(t, 'post'), 22); assert.equal(hits(t).length, 20); assert.match(t, /더 있습니다/);
});

test('핵심: 자른 글은 찾은 말 둘레이고, 찾은 말은 기록에 남지 않는다', async () => {
  const s = snippet(`${'가'.repeat(300)} 은하 ${'나'.repeat(300)}`, ['은하']); assert.ok(s.some((x) => x.hit && x.text === '은하')); assert.ok(s.map((x) => x.text).join('').length < 200);
  const ev = await lab.sql(`SELECT detail::text AS d, resource_id FROM audit_events WHERE action = 'search.run'`); assert.ok(ev.length > 5); assert.ok(ev.every((e) => !/은하|별똥별|total|\d{2}/.test(e.d)));
});
