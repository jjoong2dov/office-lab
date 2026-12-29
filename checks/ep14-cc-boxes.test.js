// 14편 확인: 참조자와 문서함 — 참조자는 읽기만 하고, 문서함 목록·건수에 나오는 문서와 열리는 문서가 정확히 같다.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startLab } from './helper.js';
import { transferUser, offboardUser } from '../src/org.js';
import { ids, openForm, submitDoc, submitWith, line, docId, main, strip, act, rows, counts, countDocs } from './approvals-helper.js';

const BOXES = ['todo', 'line', 'mine', 'cc'];
const PEOPLE = ['kim', 'lee', 'park', 'jung', 'choi', 'han', 'seo', 'yoon', 'moon'];
let lab, id, d;

const approve = (who, loc) => act(who, loc, 'approve', { note: '' });
const box = async (who, name) => (await who.get(`/approvals?box=${name}`)).text;
const ccOf = (did) => lab.sql(`SELECT user_id::int AS user_id, department_name, title FROM approval_cc WHERE doc_id = $1 ORDER BY user_id`, [did]);
before(async () => {
  lab = await startLab();
  id = await ids(lab);
  const [kim, lee, jung, seo, yoon, park] = await Promise.all(['kim', 'lee', 'jung', 'seo', 'yoon', 'park'].map((u) => lab.as(u)));
  d = {};
  d.d1 = (await submitDoc(lee, id.form.PUR, { title: '참조 진행 중 문서', cc_ids: String(id.jung) })).location;   // seo → yoon, jung 참조
  d.d2 = (await submitDoc(kim, id.form.PUR, { title: '참조 완료 문서', cc_ids: String(id.park) })).location;
  await approve(seo, d.d2);
  await approve(yoon, d.d2);
  d.d3 = (await submitDoc(kim, id.form.TRIP, { title: '반려된 출장' })).location;
  await act(seo, d.d3, 'reject', { note: '일정 조정' });
  d.d4 = (await submitDoc(jung, id.form.TRIP, { title: '개발팀 완료 출장' })).location;
  await approve(park, d.d4);
  d.d5 = (await submitDoc(lee, null, { title: '일반 결재 진행 중', approver_ids: line(id, 'park', 'kim') })).location;
});
after(async () => { await lab.stop(); });

test('정상: 참조자는 진행 중에도 문서를 읽고, 상세에 참조 목록이 나온다', async () => {
  assert.deepEqual((await ccOf(docId(d.d1))).map((c) => [c.user_id, c.department_name, c.title]), [[id.jung, '개발팀', '사원']]);
  const jung = await lab.as('jung');
  const page = await jung.get(d.d1);
  assert.equal(page.status, 200);
  const body = main(page.text);
  assert.match(body, /참조 진행 중 문서/);
  assert.match(body, /정유나/);
  assert.doesNotMatch(body, /\/approve"|\/reject"|\/withdraw"/);
});

test('거부: 참조자의 승인·반려·회수는 403 이고 아무것도 바뀌지 않는다', async () => {
  const jung = await lab.as('jung');
  for (const a of ['approve', 'reject', 'withdraw']) assert.equal((await act(jung, d.d1, a, { note: 'x' })).status, 403, a);
  const row = (await lab.sql('SELECT status, current_step FROM approval_docs WHERE id = $1', [docId(d.d1)]))[0];
  assert.deepEqual([row.status, row.current_step], ['in_progress', 1]);
});

test('거부: 참조자가 아닌 같은 부서 직원·시스템 관리자·감사 담당은 404', async () => {
  for (const who of ['kim', 'choi', 'han']) {
    const c = await lab.as(who);
    const res = await c.get(d.d1);
    assert.equal(res.status, 404, who);
    assert.doesNotMatch(res.text, /참조 진행 중 문서/, who);
    assert.equal(strip(res.text), strip((await c.get('/approvals/99999999')).text), who);
  }
});

test('정상: 네 문서함에 각자 맞는 문서가 나온다', async () => {
  const has = async (who, b, loc) => rows(await box(await lab.as(who), b)).includes(docId(loc));
  assert.ok(await has('seo', 'todo', d.d1));
  assert.ok(!(await has('yoon', 'todo', d.d1)), '차례 전');
  assert.ok(await has('yoon', 'line', d.d1));
  assert.ok(await has('yoon', 'line', d.d2), '처리한 문서');
  assert.ok(await has('kim', 'line', d.d5), '차례 전 결재자');
  assert.ok(!(await has('kim', 'todo', d.d5)));
  assert.ok(await has('lee', 'mine', d.d1));
  assert.ok(await has('jung', 'cc', d.d1));
  assert.ok(await has('park', 'cc', d.d2));
  assert.ok(!(await has('lee', 'mine', d.d2)));
  const lee = await lab.as('lee');
  assert.equal(rows((await lee.get('/approvals')).text).join(), rows(await box(lee, 'todo')).join(), 'box 가 없으면 todo');
  assert.equal((await lee.get('/approvals?box=dept')).status, 404, '부서 문서함은 없다');
});

test('정상: 탭의 건수는 그 문서함의 목록 줄 수와 같다', async () => {
  for (const who of ['kim', 'lee', 'park', 'yoon', 'jung', 'seo']) {
    const c = await lab.as(who);
    const shown = counts(await box(c, 'todo'));
    for (const b of BOXES) {
      const html = await box(c, b);
      assert.equal(shown[b], rows(html).length, `${who} ${b}`);
      assert.equal(counts(html)[b], rows(html).length, `${who} ${b} (자기 탭)`);
    }
  }
});

test('핵심: 모든 사람의 문서함 목록이 상세를 열 수 있는 문서와 정확히 같다', async () => {
  const all = (await lab.sql('SELECT id FROM approval_docs ORDER BY id')).map((r) => Number(r.id));
  for (const who of PEOPLE) {
    const c = await lab.as(who);
    const listed = new Set();
    for (const b of BOXES) for (const x of rows(await box(c, b))) listed.add(x);
    for (const x of all) {
      const status = (await c.get(`/approvals/${x}`)).status;
      assert.equal(status === 200, listed.has(x), `${who} 문서 ${x}: 열림 ${status}, 목록 ${listed.has(x)}`);
    }
  }
});

test('핵심: 맡아서 처리하거나 넘겨받은 문서도 문서함과 열리는 문서가 같다', async () => {
  const seo = await lab.as('seo');
  await seo.get('/approvals/delegations');
  const today = (await lab.sql(`SELECT to_char((now() AT TIME ZONE 'Asia/Seoul')::date, 'YYYY-MM-DD') AS d`))[0].d;
  assert.equal((await seo.post('/approvals/delegations', { delegate_id: String(id.moon), starts_on: today, last_on: today })).status, 302);
  const moon = await lab.as('moon');
  const has = async (b, loc) => rows(await box(moon, b)).includes(docId(loc));
  assert.ok(await has('todo', d.d1), '맡은 문서는 결재할 문서에');
  assert.ok(!(await has('line', d.d1)));
  await approve(moon, d.d1);
  assert.ok(!(await has('todo', d.d1)));
  assert.ok(await has('line', d.d1), '대신 처리한 문서는 결재선에 있는 문서에');
  const all = (await lab.sql('SELECT id FROM approval_docs ORDER BY id')).map((r) => Number(r.id));
  const listed = new Set();
  for (const b of BOXES) for (const x of rows(await box(moon, b))) listed.add(x);
  for (const x of all) assert.equal((await moon.get(`/approvals/${x}`)).status === 200, listed.has(x), `moon 문서 ${x}`);
});

test('경계: 결재자·본인·퇴사자·없는 사람은 참조자로 넣을 수 없고, 같은 키로 참조자만 바꿔 보내면 409', async () => {
  await offboardUser(lab.pool, { userId: id.han });
  const kim = await lab.as('kim');
  const n = await countDocs(lab);
  for (const cc of [String(id.seo), String(id.yoon), String(id.kim), String(id.han), '99999999', 'abc']) {
    assert.equal((await submitDoc(kim, id.form.PUR, { title: '참조 오류', cc_ids: cc })).status, 400, cc);
  }
  assert.equal(await countDocs(lab), n);
  const twice = await submitDoc(kim, id.form.PUR, { title: '같은 사람 두 번', cc_ids: `${id.lee},${id.lee}` });
  assert.equal(twice.status, 302);
  assert.deepEqual((await ccOf(docId(twice.location))).map((c) => c.user_id), [id.lee]);

  const { hidden } = await openForm(kim, id.form.PUR);
  const fields = { title: '참조 포함 두 번 보내기', cc_ids: String(id.jung) };
  const first = await submitWith(kim, hidden, id.form.PUR, fields);
  assert.equal((await submitWith(kim, hidden, id.form.PUR, fields)).location, first.location);
  assert.equal((await submitWith(kim, hidden, id.form.PUR, { ...fields, cc_ids: String(id.park) })).status, 409);
});

test('기록: 참조자 열람이 남고, 못 읽는 사람의 시도도 남으며, 제목은 남지 않는다', async () => {
  const ev = await lab.sql(
    `SELECT action, result, actor_id, detail FROM audit_events WHERE resource_type = 'approval' AND resource_id = $1 ORDER BY id`, [docId(d.d1)]);
  assert.equal(ev.find((e) => e.action === 'approval.create').detail.cc, 1);
  assert.ok(ev.some((e) => e.action === 'approval.read' && e.result === 'ok' && Number(e.actor_id) === id.jung));
  assert.ok(ev.some((e) => e.action === 'approval.read' && e.result === 'denied' && Number(e.actor_id) === id.kim));
  assert.ok(!JSON.stringify(await lab.sql('SELECT * FROM audit_events')).includes('참조 진행 중 문서'));
});

test('경계: 참조 목록은 DB 에서 고치거나 지울 수 없고, 참조자가 부서를 옮겨도 계속 읽는다', async () => {
  const did = docId(d.d1);
  await assert.rejects(lab.sql(`UPDATE approval_cc SET department_name = '바꾼 부서' WHERE doc_id = $1`, [did]));
  await assert.rejects(lab.sql('DELETE FROM approval_cc WHERE doc_id = $1', [did]));
  await transferUser(lab.pool, { userId: id.jung, departmentId: id.ops });
  const jung = await lab.as('jung');
  assert.equal((await jung.get(d.d1)).status, 200);
  assert.match(main((await jung.get(d.d1)).text), /개발팀/);
  assert.equal((await ccOf(did))[0].department_name, '개발팀');
});
