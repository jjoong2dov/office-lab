// 9편 확인: 결재선 — 여러 결재자가 순서대로 처리하고, 차례가 아니면 못 하고, 중간 반려면 문서가 끝나고, 동시에 와도 하나만 반영된다.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startLab } from './helper.js';
import { transferUser, offboardUser } from '../src/org.js';
import { ids, submitDoc, line, docId, main, strip, act, doc, steps, countDocs } from './approvals-helper.js';

let lab, id;
before(async () => {
  lab = await startLab();
  id = await ids(lab);
});
after(async () => { await lab.stop(); });

const approve = (who, loc) => act(who, loc, 'approve', { note: '' });
// lee(영업팀)가 seo → park → yoon 세 단계로 올린다
const three = async (title, body) => {
  const made = await submitDoc(await lab.as('lee'), null, { title, body, approver_ids: line(id, 'seo', 'park', 'yoon') });
  assert.equal(made.status, 302, title);
  assert.match(made.location, /^\/approvals\/\d+$/);
  return made.location;
};

test('정상: 세 단계가 순서대로 승인되면 문서가 완료로 끝난다', async () => {
  const loc = await three('회의실 의자 구매');
  const s0 = await steps(lab, docId(loc));
  assert.deepEqual(s0.map((x) => [x.step_no, x.approver_id, x.approver_department_name, x.approver_title, x.status]),
    [[1, id.seo, '영업팀', '팀장', 'waiting'], [2, id.park, '개발팀', '팀장', 'waiting'], [3, id.yoon, '경영지원팀', '팀장', 'waiting']]);
  const d0 = await doc(lab, docId(loc));
  assert.equal(d0.status, 'in_progress');
  assert.equal(d0.current_step, 1);
  assert.equal(d0.requester_department_name, '영업팀');
  assert.equal(d0.requester_title, '사원');

  const seo = await lab.as('seo');
  assert.match((await seo.get('/approvals?box=todo')).text, /회의실 의자 구매/);
  const lee0 = await lab.as('lee');
  assert.match(main((await lee0.get(loc)).text), /지금 차례[^]*서민재[^]*1\/3/);
  assert.equal((await approve(seo, loc)).status, 302);
  assert.equal((await doc(lab, docId(loc))).current_step, 2);
  assert.match(main((await lee0.get(loc)).text), /지금 차례[^]*박서준[^]*2\/3/);
  assert.match((await lee0.get('/approvals?box=mine')).text, /회의실 의자 구매[^]*?박서준/);
  assert.doesNotMatch((await seo.get('/approvals?box=todo')).text, /회의실 의자 구매/);
  assert.equal((await approve(await lab.as('park'), loc)).status, 302);
  const res = await act(await lab.as('yoon'), loc, 'approve', { note: '예산 안에서 진행' });
  assert.equal(res.status, 302);
  assert.equal(res.location, loc);
  const d = await doc(lab, docId(loc));
  assert.equal(d.status, 'approved');
  assert.equal(d.current_step, null);
  assert.ok(d.closed_at);
  assert.deepEqual((await steps(lab, docId(loc))).map((x) => x.status), ['approved', 'approved', 'approved']);
  const lee = await lab.as('lee');
  assert.match(main((await lee.get(loc)).text), /예산 안에서 진행/);
  assert.match((await lee.get('/approvals?box=mine')).text, /회의실 의자 구매/);
  assert.match((await lee.get('/')).text, /href="\/approvals"/);
});

test('거부: 차례가 아닌 결재자와 올린 사람의 승인은 403 이고 아무것도 바뀌지 않는다', async () => {
  const loc = await three('차례 확인용 구매');
  const before = await doc(lab, docId(loc));
  assert.equal((await approve(await lab.as('park'), loc)).status, 403);
  assert.equal((await act(await lab.as('yoon'), loc, 'reject', { note: '먼저 반려' })).status, 403);
  assert.equal((await approve(await lab.as('lee'), loc)).status, 403);
  assert.deepEqual(await doc(lab, docId(loc)), before);
  assert.ok((await steps(lab, docId(loc))).every((s) => s.status === 'waiting'));
  assert.equal((await (await lab.as('yoon')).get(loc)).status, 200, '차례 전 결재자도 읽는다');
  assert.equal((await act(await lab.as('seo'), loc, 'reject', { note: '  ' })).status, 400, '반려 의견 없음');
  assert.equal((await doc(lab, docId(loc))).current_step, 1);
});

test('거부: 결재선 밖 사람은 같은 부서·시스템 관리자·감사 담당이라도 읽지도 처리하지도 못한다', async () => {
  const loc = await three('거래처 접대비 사전 승인', '접대 예정 금액은 따로 보고합니다');
  for (const who of ['kim', 'choi', 'han', 'jung']) {
    const c = await lab.as(who);
    const res = await c.get(loc);
    assert.equal(res.status, 404, who);
    assert.doesNotMatch(res.text, /거래처 접대비 사전 승인|접대 예정 금액/, who);
    assert.equal(strip(res.text), strip((await c.get('/approvals/99999999')).text), who);
    for (const b of ['todo', 'mine']) assert.doesNotMatch((await c.get(`/approvals?box=${b}`)).text, /거래처 접대비 사전 승인/, who);
    for (const a of ['approve', 'reject', 'withdraw']) assert.equal((await c.post(`${loc}/${a}`, { note: 'x' })).status, 404, `${who} ${a}`);
  }
  assert.equal((await doc(lab, docId(loc))).status, 'in_progress');
  assert.equal((await (await lab.as('kim')).get('/approvals?box=nothing')).status, 404);
});

test('핵심: 중간에 반려되면 뒤 단계는 처리 안 함으로 남고 문서는 반려로 끝난다', async () => {
  const loc = await three('중간 반려 확인');
  await approve(await lab.as('seo'), loc);
  assert.equal((await act(await lab.as('park'), loc, 'reject', { note: '사양을 다시 정해 주세요' })).status, 302);
  const d = await doc(lab, docId(loc));
  assert.equal(d.status, 'rejected');
  assert.equal(d.current_step, null);
  assert.ok(d.closed_at);
  assert.deepEqual((await steps(lab, docId(loc))).map((s) => s.status), ['approved', 'rejected', 'skipped']);
  const yoon = await lab.as('yoon');
  assert.doesNotMatch((await yoon.get('/approvals?box=todo')).text, /중간 반려 확인/);
  assert.equal((await approve(yoon, loc)).status, 409);
  assert.equal((await act(await lab.as('lee'), loc, 'withdraw')).status, 409);
  assert.deepEqual(await doc(lab, docId(loc)), d);
});

test('핵심: 같은 단계에 승인과 반려가 동시에 와도 하나만 반영된다', async () => {
  const loc = await three('동시 결재 확인');
  const a = await lab.as('seo');
  const b = await lab.as('seo');
  await a.get(loc);
  await b.get(loc);
  const results = await Promise.all([
    a.post(`${loc}/approve`, { note: '승인' }),
    b.post(`${loc}/reject`, { note: '반려' }),
    a.post(`${loc}/approve`, { note: '승인 두 번째' }),
    b.post(`${loc}/approve`, { note: '승인 세 번째' }),
  ]);
  assert.deepEqual(results.map((r) => r.status).sort(), [302, 409, 409, 409]);
  const d = await doc(lab, docId(loc));
  const s = await steps(lab, docId(loc));
  if (s[0].status === 'approved') {
    assert.equal(d.current_step, 2);
    assert.deepEqual(s.slice(1).map((x) => x.status), ['waiting', 'waiting']);
  } else {
    assert.equal(d.status, 'rejected');
    assert.deepEqual(s.map((x) => x.status), ['rejected', 'skipped', 'skipped']);
  }
  const ev = await lab.sql(
    `SELECT count(*) AS n FROM audit_events WHERE resource_type = 'approval' AND resource_id = $1
        AND action IN ('approval.approve','approval.reject') AND result = 'ok'`, [docId(loc)]);
  assert.equal(Number(ev[0].n), 1);
});

test('정상: 올린 사람은 진행 중인 문서를 회수하고, 남은 단계는 처리 안 함이 된다', async () => {
  const loc = await three('회수 확인');
  await approve(await lab.as('seo'), loc);
  assert.equal((await act(await lab.as('park'), loc, 'withdraw')).status, 403);
  assert.equal((await act(await lab.as('lee'), loc, 'withdraw')).status, 302);
  assert.equal((await doc(lab, docId(loc))).status, 'withdrawn');
  assert.deepEqual((await steps(lab, docId(loc))).map((s) => s.status), ['approved', 'skipped', 'skipped']);
  assert.equal((await approve(await lab.as('park'), loc)).status, 409);
});

test('경계: 같은 사람 두 번, 올린 사람 본인, 퇴사자, 없는 사람, 빈 결재선, 6단계는 올릴 수 없다', async () => {
  await offboardUser(lab.pool, { userId: id.han });
  const lee = await lab.as('lee');
  const n = await countDocs(lab);
  const bad = [
    line(id, 'seo', 'park', 'seo'),
    line(id, 'seo', 'lee'),
    line(id, 'seo', 'han'),
    `${id.seo},99999999`,
    '',
    'abc',
    line(id, 'seo', 'park', 'yoon', 'kim', 'jung', 'choi'),
  ];
  for (const approverIds of bad) {
    assert.equal((await submitDoc(lee, null, { title: '결재선 오류', approver_ids: approverIds })).status, 400, approverIds);
  }
  assert.equal((await submitDoc(lee, null, { title: '   ', approver_ids: line(id, 'seo') })).status, 400);
  assert.equal(await countDocs(lab), n);
  const five = await submitDoc(lee, null, { title: '다섯 단계', approver_ids: line(id, 'seo', 'park', 'yoon', 'kim', 'jung') });
  assert.equal(five.status, 302);
  assert.equal((await steps(lab, docId(five.location))).length, 5);
});

test('경계: 올린 뒤 결재자가 부서를 옮기거나 퇴사해도 결재선에는 그때 부서·직급이 남는다', async () => {
  const loc = await three('부서 이동 뒤 결재');
  await transferUser(lab.pool, { userId: id.yoon, departmentId: id.sales, title: '과장' });
  const s = await steps(lab, docId(loc));
  assert.equal(s[2].approver_id, id.yoon);
  assert.equal(s[2].approver_department_name, '경영지원팀');
  assert.equal(s[2].approver_title, '팀장');
  await offboardUser(lab.pool, { userId: id.park });
  const lee = await lab.as('lee');
  const page = main((await lee.get(loc)).text);
  assert.match(page, /퇴사/);
  assert.match(page, /경영지원팀/);
  assert.doesNotMatch(page, /과장/);
  assert.equal((await act(lee, loc, 'withdraw')).status, 302, '퇴사한 결재자의 문서는 올린 사람이 회수한다');
});

test('기록: 단계마다 처리가 남고, 차례 아닌 시도와 밖의 사람은 거부로 남으며, 내용은 남지 않는다', async () => {
  const made = await submitDoc(await lab.as('lee'), null, {
    title: '기록 확인용 비밀 제목', body: '기록 확인용 비밀 본문', approver_ids: line(id, 'seo', 'kim'),
  });
  const loc = made.location;
  await approve(await lab.as('kim'), loc);              // 차례 아님 → 403 denied
  await (await lab.as('jung')).get(loc);                 // 결재선 밖 → 404 denied
  await act(await lab.as('seo'), loc, 'approve', { note: '기록 확인용 비밀 의견' });
  await (await lab.as('seo')).post(`${loc}/approve`, { note: 'x' });   // 409 — 기록하지 않는다
  const ev = await lab.sql(
    `SELECT action, result, actor_id, detail FROM audit_events WHERE resource_type = 'approval' AND resource_id = $1 ORDER BY id`, [docId(loc)]);
  const has = (action, result, actor) => ev.some((e) => e.action === action && e.result === result && Number(e.actor_id) === actor);
  assert.ok(has('approval.create', 'ok', id.lee));
  assert.ok(has('approval.approve', 'denied', id.kim));
  assert.ok(has('approval.read', 'denied', id.jung));
  const ok = ev.filter((e) => e.action === 'approval.approve' && e.result === 'ok');
  assert.equal(ok.length, 1);
  assert.equal(Number(ok[0].detail.step), 1);
  const dump = JSON.stringify(await lab.sql(`SELECT * FROM audit_events WHERE resource_type = 'approval'`));
  for (const t of ['기록 확인용 비밀 제목', '기록 확인용 비밀 본문', '기록 확인용 비밀 의견']) assert.ok(!dump.includes(t), t);
});

test('경계: 끝난 문서와 단계는 DB 에서 고치거나 지울 수 없다', async () => {
  const done = (await lab.sql(`SELECT id FROM approval_docs WHERE status = 'approved' ORDER BY id LIMIT 1`))[0].id;
  const open = (await lab.sql(`SELECT id FROM approval_docs WHERE status = 'in_progress' ORDER BY id LIMIT 1`))[0].id;
  await assert.rejects(lab.sql(`UPDATE approval_docs SET status = 'in_progress', current_step = 1, closed_at = NULL WHERE id = $1`, [done]));
  await assert.rejects(lab.sql(`UPDATE approval_steps SET status = 'rejected', note = '뒤늦은 반려' WHERE doc_id = $1`, [done]));
  await assert.rejects(lab.sql(`UPDATE approval_docs SET title = '몰래 바꾼 제목' WHERE id = $1`, [open]));
  await assert.rejects(lab.sql(`UPDATE approval_steps SET approver_id = $2 WHERE doc_id = $1 AND step_no = 1`, [open, id.choi]));
  await assert.rejects(lab.sql(`DELETE FROM approval_steps WHERE doc_id = $1`, [open]));
  await assert.rejects(lab.sql(`DELETE FROM approval_docs WHERE id = $1`, [done]));
  assert.ok(Number((await lab.sql(`SELECT count(*) AS n FROM approval_steps WHERE doc_id = $1`, [open]))[0].n) > 0);
});
