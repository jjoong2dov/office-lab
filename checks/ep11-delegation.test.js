// 11편 확인: 대신 결재 — 기간을 정해 맡기면 맡은 사람이 처리하고 두 이름이 남으며, 퇴사한 결재자의 단계는 관리자가 제목·본문 없이 넘긴다.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startLab } from './helper.js';
import { offboardUser } from '../src/org.js';
import { ids, submitDoc, line, docId, main, act, doc, rows } from './approvals-helper.js';

let lab, id;
before(async () => {
  lab = await startLab();
  id = await ids(lab);
});
after(async () => { await lab.stop(); });

const approve = (who, loc) => act(who, loc, 'approve', { note: '' });
const day = async (offset) => (await lab.sql(
  `SELECT to_char((now() AT TIME ZONE 'Asia/Seoul')::date + $1::int, 'YYYY-MM-DD') AS d`, [offset]))[0].d;
// from, last: 오늘부터 며칠 뒤인지. 둘 다 포함한다.
const delegate = async (who, delegateId, from, last) => {
  await who.get('/approvals/delegations');
  return who.post('/approvals/delegations', { delegate_id: String(delegateId), starts_on: await day(from), last_on: await day(last) });
};
const lastDelegation = async (delegator) => Number((await lab.sql(
  'SELECT max(id) AS id FROM approval_delegations WHERE delegator_id = $1', [delegator]))[0].id);
const revoke = async (who, did) => {
  await who.get('/approvals/delegations');
  return who.post(`/approvals/delegations/${did}/revoke`, {});
};
const stepRows = (did) => lab.sql(
  `SELECT step_no, approver_id::int AS approver_id, assignee_id::int AS assignee_id, acted_by::int AS acted_by, status
     FROM approval_steps WHERE doc_id = $1 ORDER BY step_no`, [did]);
const todo = async (who) => rows((await who.get('/approvals')).text);
const reassign = async (admin, did, userId) => {
  await admin.get('/admin/approvals/stuck');
  return admin.post(`/admin/approvals/${did}/reassign`, { user_id: String(userId) });
};

test('정상: 맡긴 기간 안에 맡은 사람이 처리하고, 원래 결재자와 처리한 사람이 둘 다 남는다', async () => {
  assert.equal((await delegate(await lab.as('yoon'), id.moon, 0, 2)).status, 302);
  const made = await submitDoc(await lab.as('lee'), id.form.PUR, { title: '휴가 중 결재' });
  const moon = await lab.as('moon');
  assert.equal((await moon.get(made.location)).status, 404, '아직 윤소희 차례가 아니다');
  await approve(await lab.as('seo'), made.location);
  assert.ok((await todo(moon)).includes(docId(made.location)));
  const page = await moon.get(made.location);
  assert.equal(page.status, 200);
  assert.match(main(page.text), /윤소희/);
  assert.equal((await approve(moon, made.location)).status, 302);
  assert.deepEqual((await stepRows(docId(made.location)))[1],
    { step_no: 2, approver_id: id.yoon, assignee_id: id.yoon, acted_by: id.moon, status: 'approved' });
  assert.equal((await doc(lab, docId(made.location))).status, 'approved');
  const seen = main((await (await lab.as('lee')).get(made.location)).text);
  assert.match(seen, /윤소희/);
  assert.match(seen, /대신: 문가영/);
  assert.equal((await moon.get(made.location)).status, 200, '직접 처리한 문서는 계속 읽는다');
});

test('경계: 마지막 날까지는 되고, 다음 날부터는 안 되며, 시작하기 전에도 안 된다', async () => {
  const add = (who, whom, from, last) => lab.sql(
    `INSERT INTO approval_delegations(delegator_id, delegate_id, starts_on, last_on)
     VALUES ($1, $2, (now() AT TIME ZONE 'Asia/Seoul')::date + $3::int, (now() AT TIME ZONE 'Asia/Seoul')::date + $4::int)`, [who, whom, from, last]);
  await add(id.park, id.jung, -3, -1);   // 어제가 마지막 날
  await add(id.park, id.kim, 0, 0);      // 오늘 하루
  await add(id.park, id.han, 1, 3);      // 내일부터
  const made = await submitDoc(await lab.as('lee'), null, { title: '기간 확인', approver_ids: line(id, 'park') });
  for (const name of ['jung', 'han']) {
    const c = await lab.as(name);
    assert.equal((await c.get(made.location)).status, 404, name);
    assert.equal((await c.post(`${made.location}/approve`, { note: '' })).status, 404, name);
    assert.ok(!(await todo(c)).includes(docId(made.location)), name);
  }
  const kim = await lab.as('kim');
  assert.ok((await todo(kim)).includes(docId(made.location)));
  assert.equal((await approve(kim, made.location)).status, 302);
  assert.equal((await stepRows(docId(made.location)))[0].acted_by, id.kim);
});

test('핵심: 원래 결재자와 맡은 사람이 동시에 승인해도 하나만 반영된다', async () => {
  const made = await submitDoc(await lab.as('lee'), id.form.PUR, { title: '동시 처리 확인' });
  await approve(await lab.as('seo'), made.location);
  const yoon = await lab.as('yoon');
  const moon = await lab.as('moon');
  await yoon.get(made.location);
  await moon.get(made.location);
  const results = await Promise.all([yoon, moon].map((c) => c.post(`${made.location}/approve`, { note: '' })));
  assert.equal(results.filter((r) => r.status === 302).length, 1);
  assert.ok(results.every((r) => [302, 404, 409].includes(r.status)), JSON.stringify(results.map((r) => r.status)));
  const ev = await lab.sql(
    `SELECT count(*) AS n FROM audit_events WHERE action = 'approval.approve' AND result = 'ok' AND resource_id = $1`, [docId(made.location)]);
  assert.equal(Number(ev[0].n), 2, '1단계와 2단계 한 번씩');
});

test('정상: 맡긴 것을 거두면 바로 끝나고, 다시 맡길 수 있다', async () => {
  const yoon = await lab.as('yoon');
  const moon = await lab.as('moon');
  const made = await submitDoc(await lab.as('lee'), id.form.PUR, { title: '거두기 확인' });
  await approve(await lab.as('seo'), made.location);
  assert.equal((await moon.get(made.location)).status, 200);
  const did = await lastDelegation(id.yoon);
  assert.equal((await revoke(moon, did)).status, 404, '맡은 사람은 거둘 수 없다');
  assert.equal((await revoke(yoon, did)).status, 302);
  assert.equal((await revoke(yoon, did)).status, 409, '두 번 거둘 수 없다');
  assert.equal((await moon.get(made.location)).status, 404);
  assert.equal((await moon.post(`${made.location}/approve`, { note: '' })).status, 404);
  assert.ok(!(await todo(moon)).includes(docId(made.location)));
  assert.equal((await delegate(yoon, id.moon, 0, 4)).status, 302, '거둔 뒤 같은 기간에 다시');
  assert.equal((await approve(moon, made.location)).status, 302);
  await assert.rejects(lab.sql('UPDATE approval_delegations SET last_on = last_on + 1 WHERE id = $1', [did]));
  await assert.rejects(lab.sql('UPDATE approval_delegations SET revoked_at = NULL WHERE id = $1', [did]));
  await assert.rejects(lab.sql('DELETE FROM approval_delegations WHERE id = $1', [did]));
});

test('거부: 또 맡기기·자기 자신·없는 사람·잘못된 기간은 400, 같은 사람의 기간 겹침은 409', async () => {
  const count = async () => Number((await lab.sql('SELECT count(*) AS n FROM approval_delegations'))[0].n);
  const n = await count();
  const seo = await lab.as('seo');
  assert.equal((await delegate(await lab.as('moon'), id.choi, 0, 2)).status, 400, '맡은 사람이 또 맡긴다');
  assert.equal((await delegate(seo, id.yoon, 1, 2)).status, 400, '맡겨 둔 사람에게 맡긴다');
  assert.equal((await delegate(seo, id.seo, 0, 2)).status, 400, '자기 자신');
  assert.equal((await delegate(seo, 99999999, 0, 2)).status, 400, '없는 사람');
  assert.equal((await delegate(seo, id.kim, 3, 2)).status, 400, '마지막 날이 먼저');
  assert.equal((await delegate(seo, id.kim, -5, -1)).status, 400, '이미 지난 기간');
  await seo.get('/approvals/delegations');
  assert.equal((await seo.post('/approvals/delegations', { delegate_id: String(id.kim), starts_on: '2027-02-30', last_on: '2027-03-02' })).status, 400);
  assert.equal((await delegate(await lab.as('yoon'), id.jung, 4, 6)).status, 409, '마지막 날 하루가 겹친다');
  assert.equal(await count(), n);
});

test('거부: 자기가 올린 문서는 맡은 사람이어도 처리할 수 없다', async () => {
  const moon = await lab.as('moon');
  const made = await submitDoc(moon, null, { title: '맡은 사람이 올린 문서', approver_ids: line(id, 'yoon') });
  assert.equal(made.status, 302);
  assert.ok(!(await todo(moon)).includes(docId(made.location)));
  assert.equal((await approve(moon, made.location)).status, 403);
  assert.equal((await approve(await lab.as('yoon'), made.location)).status, 302, '맡겨 두었어도 원래 결재자는 처리한다');
});

test('정상: 퇴사한 결재자의 단계를 관리자가 넘기고, 받은 사람이 처리한다', async () => {
  const made = await submitDoc(await lab.as('lee'), null, { title: '퇴사자 단계 넘기기', approver_ids: line(id, 'seo', 'han') });
  const did = docId(made.location);
  await approve(await lab.as('seo'), made.location);
  await offboardUser(lab.pool, { userId: id.han });
  const choi = await lab.as('choi');
  const stuck = await choi.get('/admin/approvals/stuck');
  assert.equal(stuck.status, 200);
  assert.match(main(stuck.text), new RegExp(`\\b${did}\\b`));
  assert.equal((await reassign(choi, did, id.jung)).status, 302);
  assert.deepEqual((await stepRows(did))[1], { step_no: 2, approver_id: id.han, assignee_id: id.jung, acted_by: null, status: 'waiting' });
  const jung = await lab.as('jung');
  assert.ok((await todo(jung)).includes(did));
  assert.equal((await approve(jung, made.location)).status, 302);
  assert.equal((await doc(lab, did)).status, 'approved');
  const seen = main((await (await lab.as('lee')).get(made.location)).text);
  assert.match(seen, /한지민/);
  assert.match(seen, /정유나/);
});

test('거부: 관리자는 넘기는 화면에서도 제목·본문을 못 보고, 관리자가 아니면 그 화면이 없다', async () => {
  const made = await submitDoc(await lab.as('lee'), null, { title: '관리자가 보면 안 되는 제목', body: '관리자가 보면 안 되는 본문', approver_ids: line(id, 'park') });
  const did = docId(made.location);
  await offboardUser(lab.pool, { userId: id.park });
  const choi = await lab.as('choi');
  const stuck = await choi.get('/admin/approvals/stuck');
  assert.match(main(stuck.text), new RegExp(`\\b${did}\\b`));
  assert.doesNotMatch(stuck.text, /관리자가 보면 안 되는/);
  assert.equal((await choi.get(made.location)).status, 404);
  for (const who of ['kim', 'moon']) {
    const c = await lab.as(who);
    assert.equal((await c.get('/admin/approvals/stuck')).status, 404, who);
    assert.equal((await c.post(`/admin/approvals/${did}/reassign`, { user_id: String(id.kim) })).status, 404, who);
  }
  assert.equal((await reassign(choi, did, id.lee)).status, 400, '올린 사람');
  assert.equal((await reassign(choi, did, id.han)).status, 400, '퇴사자');
  assert.equal((await reassign(choi, did, 99999999)).status, 400, '없는 사람');
  assert.equal((await reassign(choi, did, id.seo)).status, 302);
  assert.equal((await reassign(choi, did, id.kim)).status, 409, '담당이 재직 중이면 넘길 수 없다');
  const two = await submitDoc(await lab.as('lee'), null, { title: '결재선 확인', approver_ids: line(id, 'kim', 'jung') });
  await offboardUser(lab.pool, { userId: id.kim });
  assert.equal((await reassign(choi, docId(two.location), id.jung)).status, 400, '이미 결재선에 있는 사람');
});

test('기록: 맡기기·거두기·대신 처리·넘기기가 남고, 제목은 남지 않는다', async () => {
  const of = (action, actor) => lab.sql(
    `SELECT result, detail FROM audit_events WHERE action = $1 AND actor_id = $2`, [action, actor]);
  assert.ok((await of('delegation.create', id.yoon)).some((e) => e.result === 'ok' && Number(e.detail.delegate_id) === id.moon));
  assert.ok((await of('delegation.revoke', id.yoon)).some((e) => e.result === 'ok'));
  assert.ok((await of('approval.approve', id.moon)).some((e) => Number(e.detail.on_behalf_of) === id.yoon && Number(e.detail.step) === 2));
  assert.ok((await of('approval.reassign', id.choi)).some((e) => Number(e.detail.from_user_id) === id.han && Number(e.detail.to_user_id) === id.jung));
  assert.ok((await of('approval.reassign', id.moon)).some((e) => e.result === 'denied'));
  const dump = JSON.stringify(await lab.sql('SELECT * FROM audit_events'));
  assert.ok(!dump.includes('관리자가 보면 안 되는'));
  await assert.rejects(lab.sql('UPDATE approval_steps SET approver_id = assignee_id WHERE approver_id <> assignee_id'));
});
