// 10편 확인: 결재선 자동 지정 — 양식과 올린 사람의 부서로 규칙이 결재선을 잡고, 올리는 순간 사람으로 고정된다.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startLab } from './helper.js';
import * as org from '../src/org.js';
import { ids, openForm, submitDoc, line, docId, main, act, steps, countDocs } from './approvals-helper.js';

let lab, id;
before(async () => {
  lab = await startLab();
  id = await ids(lab);
});
after(async () => { await lab.stop(); });

const approvers = async (location) => (await steps(lab, docId(location))).map((s) => s.approver_id);

test('정상: 영업팀 사원의 구매 요청에 정해진 두 단계가 미리 보이고, 그대로 저장된다', async () => {
  const lee = await lab.as('lee');
  const { page, hidden } = await openForm(lee, id.form.PUR);
  const preview = main(page.text);
  assert.ok(preview.indexOf('서민재') >= 0 && preview.indexOf('윤소희') > preview.indexOf('서민재'), '서민재 → 윤소희 순서');
  assert.equal(Number(hidden.form_id), id.form.PUR);
  const made = await submitDoc(lee, id.form.PUR, { title: '복사 용지 구매' });
  assert.equal(made.status, 302);
  const s = await steps(lab, docId(made.location));
  assert.deepEqual(s.map((x) => [x.step_no, x.approver_id, x.approver_department_name, x.approver_title]),
    [[1, id.seo, '영업팀', '팀장'], [2, id.yoon, '경영지원팀', '팀장']]);
});

test('핵심: 부서 전용 규칙이 있으면 그것을, 없으면 모든 부서 규칙을 쓴다', async () => {
  const kim = await submitDoc(await lab.as('kim'), id.form.TRIP, { title: '대구 거래처 방문' });
  assert.equal(kim.status, 302);
  assert.deepEqual(await approvers(kim.location), [id.seo, id.yoon]);
  const jung = await lab.as('jung');
  assert.doesNotMatch(main((await openForm(jung, id.form.TRIP)).page.text), /윤소희/);
  const dev = await submitDoc(jung, id.form.TRIP, { title: '판교 세미나 참석' });
  assert.equal(dev.status, 302);
  assert.deepEqual(await approvers(dev.location), [id.park]);
});

test('정상: 부서장 본인이 올리면 자기 단계는 빠지고, 같은 사람은 한 번만, 결재선이 비면 올릴 수 없다', async () => {
  const park = await lab.as('park');
  const own = await submitDoc(park, id.form.PUR, { title: '개발 서버 증설' });
  assert.equal(own.status, 302);
  assert.deepEqual((await steps(lab, docId(own.location))).map((s) => [s.step_no, s.approver_id]), [[1, id.yoon]]);
  const han = await submitDoc(await lab.as('han'), id.form.PUR, { title: '사무용품 구매' });
  assert.equal(han.status, 302);
  assert.deepEqual((await steps(lab, docId(han.location))).map((s) => [s.step_no, s.approver_id]), [[1, id.yoon]]);
  const n = await countDocs(lab);
  assert.equal((await submitDoc(park, id.form.TRIP, { title: '혼자 끝내는 출장' })).status, 400);
  assert.equal((await submitDoc(await lab.as('yoon'), id.form.PUR, { title: '혼자 끝내는 구매' })).status, 400);
  assert.equal((await submitDoc(park, 99999999, { title: '없는 양식' })).status, 400);
  assert.equal(await countDocs(lab), n);
  assert.equal((await park.get('/approvals/new?form=99999999')).status, 404);
});

test('거부: 규칙 양식에 결재자 목록을 끼워 보내도 규칙 결과가 쓰이고, 일반 결재는 고른 대로다', async () => {
  const lee = await lab.as('lee');
  const forced = await submitDoc(lee, id.form.PUR, { title: '결재자 끼워 보내기', approver_ids: line(id, 'choi') });
  assert.equal(forced.status, 302);
  assert.deepEqual(await approvers(forced.location), [id.seo, id.yoon]);
  const manual = await submitDoc(lee, null, { title: '일반 결재', approver_ids: line(id, 'park', 'kim') });
  assert.equal(manual.status, 302);
  assert.deepEqual(await approvers(manual.location), [id.park, id.kim]);
  const form = (await lab.sql('SELECT f.code FROM approval_docs d JOIN approval_forms f ON f.id = d.form_id WHERE d.id = $1', [docId(manual.location)]))[0];
  assert.equal(form.code, 'GEN');
});

test('정상: 상세와 문서함 목록에 양식 이름이 나온다', async () => {
  const lee = await lab.as('lee');
  const made = await submitDoc(lee, id.form.TRIP, { title: '양식 이름 확인' });
  assert.match(main((await lee.get(made.location)).text), /출장 신청/);
  assert.match((await lee.get('/approvals?box=mine')).text, /출장 신청/);
});

test('경계: DB 가 한 부서에 부서장 둘을 막고, 올린 문서의 양식을 바꾸지 못하게 막는다', async () => {
  await assert.rejects(lab.sql(
    `INSERT INTO department_heads(department_id, user_id, starts_on) VALUES ($1, $2, current_date)`, [id.sales, id.kim]));
  const open = (await lab.sql(`SELECT id FROM approval_docs WHERE status = 'in_progress' AND form_id = $1 LIMIT 1`, [id.form.PUR]))[0].id;
  await assert.rejects(lab.sql('UPDATE approval_docs SET form_id = $2 WHERE id = $1', [open, id.form.GEN]));
});

test('경계: 올린 뒤 부서장이 바뀌어도 그 문서의 결재선은 그대로이고, 새 문서는 새 부서장에게 간다', async () => {
  const lee = await lab.as('lee');
  const before = await submitDoc(lee, id.form.PUR, { title: '부서장 바뀌기 전' });
  await org.setDepartmentHead(lab.pool, { departmentId: id.sales, userId: id.kim });
  assert.deepEqual(await approvers(before.location), [id.seo, id.yoon]);
  assert.equal((await act(await lab.as('seo'), before.location, 'approve', { note: '' })).status, 302, '옛 부서장이 그대로 결재한다');
  const after = await submitDoc(lee, id.form.PUR, { title: '부서장 바뀐 뒤' });
  assert.deepEqual(await approvers(after.location), [id.kim, id.yoon]);
  const ev = await lab.sql(`SELECT result, detail FROM audit_events WHERE action = 'department.head_change' AND resource_id = $1`, [id.sales]);
  assert.equal(ev.length, 1);
  assert.equal(ev[0].result, 'ok');
  const heads = await lab.sql(`SELECT user_id::int AS u, ends_on FROM department_heads WHERE department_id = $1 ORDER BY id`, [id.sales]);
  assert.deepEqual(heads.map((h) => [h.u, h.ends_on === null]), [[id.seo, false], [id.kim, true]]);
});

test('거부: 부서장이 공석이면 올릴 수 없고 아무것도 저장되지 않는다', async () => {
  await org.setDepartmentHead(lab.pool, { departmentId: id.dev, userId: null });
  const jung = await lab.as('jung');
  const n = await countDocs(lab);
  const preview = await jung.get(`/approvals/new?form=${id.form.TRIP}`);
  assert.equal(preview.status, 200);
  assert.equal((await submitDoc(jung, id.form.TRIP, { title: '부서장 없는 출장' })).status, 400);
  assert.equal(await countDocs(lab), n);
  const ev = await lab.sql(`SELECT count(*) AS n FROM audit_events WHERE action = 'approval.create' AND actor_id = $1`, [id.jung]);
  const before = Number(ev[0].n);
  assert.equal((await submitDoc(jung, id.form.TRIP, { title: '부서장 없는 출장 두 번째' })).status, 400);
  assert.equal(Number((await lab.sql(`SELECT count(*) AS n FROM audit_events WHERE action = 'approval.create' AND actor_id = $1`, [id.jung]))[0].n), before);
});

test('경계: 부서장이 퇴사했거나 다른 부서로 옮겼으면 올릴 수 없다', async () => {
  await org.transferUser(lab.pool, { userId: id.yoon, departmentId: id.sales });
  const n = await countDocs(lab);
  assert.equal((await submitDoc(await lab.as('han'), id.form.PUR, { title: '부서장이 옮긴 부서' })).status, 400);
  await org.offboardUser(lab.pool, { userId: id.kim });   // 지금 영업팀 부서장
  assert.equal((await submitDoc(await lab.as('lee'), id.form.TRIP, { title: '부서장이 퇴사한 부서' })).status, 400);
  assert.equal(await countDocs(lab), n);
});
