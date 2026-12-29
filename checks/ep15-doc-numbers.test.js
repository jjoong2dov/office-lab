// 15편 확인: 문서번호 — 완료되는 순간 붙고, 동시에 완료되거나 중간에 실패해도 빈 번호·겹치는 번호가 없으며, 찾기는 열 수 있는 문서 안에서만 한다.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startLab } from './helper.js';
import { ids, submitDoc, docId, main, act, doc, steps, rows } from './approvals-helper.js';

let lab, id, year;
before(async () => {
  lab = await startLab();
  id = await ids(lab);
  year = (await lab.sql(`SELECT extract(year FROM now() AT TIME ZONE 'Asia/Seoul')::int AS y`))[0].y;
});
after(async () => { await lab.stop(); });

const approve = (who, loc) => act(who, loc, 'approve', { note: '' });
// kim 이 구매 요청을 올리고 1단계(seo)까지 승인한다. 2단계(yoon)가 승인하면 완료된다.
async function halfway(title) {
  const made = await submitDoc(await lab.as('kim'), id.form.PUR, { title });
  assert.equal(made.status, 302);
  assert.equal((await approve(await lab.as('seo'), made.location)).status, 302);
  return made.location;
}
async function finished(title) {
  const loc = await halfway(title);
  assert.equal((await approve(await lab.as('yoon'), loc)).status, 302);
  return loc;
}
const seqs = async (formId) => (await lab.sql(
  'SELECT doc_seq FROM approval_docs WHERE form_id = $1 AND doc_year = $2 ORDER BY doc_seq', [formId, year])).map((r) => r.doc_seq);
const counter = async (formId) => (await lab.sql(
  'SELECT last_no FROM approval_doc_counters WHERE form_id = $1 AND year = $2', [formId, year]))[0]?.last_no ?? 0;
const gapless = async (formId) => {
  const got = await seqs(formId);
  assert.deepEqual(got, Array.from({ length: got.length }, (_, i) => i + 1));
  return got;
};

test('정상: 가상 데이터의 완료 문서도 번호를 갖고, 진행 중 문서에는 번호가 없다', async () => {
  for (const r of await lab.sql('SELECT status, doc_no FROM approval_docs')) assert.equal(r.doc_no !== null, r.status === 'approved', JSON.stringify(r));
  const gen = await lab.sql(`SELECT doc_no FROM approval_docs WHERE form_id = $1 AND status = 'approved'`, [id.form.GEN]);
  assert.deepEqual(gen.map((r) => r.doc_no), [`GEN-${year}-0001`]);
});

test('정상: 최종 승인되면 번호가 붙고, 그 전에는 없다', async () => {
  const kim = await lab.as('kim');
  const made = await submitDoc(kim, id.form.PUR, { title: '번호 확인용 구매' });
  assert.equal((await doc(lab, docId(made.location))).doc_no, null);
  assert.match(main((await kim.get(made.location)).text), /완료되면 번호가 붙습니다/);
  await approve(await lab.as('seo'), made.location);
  assert.equal((await doc(lab, docId(made.location))).doc_no, null);
  await approve(await lab.as('yoon'), made.location);
  const d = await doc(lab, docId(made.location));
  assert.equal(d.doc_no, `PUR-${year}-${String(d.doc_seq).padStart(4, '0')}`);
  assert.equal(d.doc_year, year);
  assert.match(main((await kim.get(made.location)).text), new RegExp(d.doc_no));
  assert.match((await kim.get('/approvals?box=mine')).text, new RegExp(d.doc_no));
});

test('정상: 반려·회수된 문서에는 번호가 없고, 다음 완료 문서는 빈 번호 없이 이어진다', async () => {
  const a = await doc(lab, docId(await finished('반려 앞의 완료 문서')));
  const rejected = await halfway('반려될 문서');
  assert.equal((await act(await lab.as('yoon'), rejected, 'reject', { note: '예산 초과' })).status, 302);
  const kim = await lab.as('kim');
  const withdrawn = await submitDoc(kim, id.form.PUR, { title: '회수될 문서' });
  assert.equal((await act(kim, withdrawn.location, 'withdraw')).status, 302);
  const b = await doc(lab, docId(await finished('반려 뒤의 완료 문서')));
  assert.equal((await doc(lab, docId(rejected))).doc_no, null);
  assert.equal((await doc(lab, docId(withdrawn.location))).doc_no, null);
  assert.equal(b.doc_seq, a.doc_seq + 1);
});

test('정상: 번호는 양식마다 따로 센다', async () => {
  const before = await counter(id.form.PUR);
  const made = await submitDoc(await lab.as('jung'), id.form.TRIP, { title: '대전 출장' });
  assert.equal((await approve(await lab.as('park'), made.location)).status, 302);
  assert.equal((await doc(lab, docId(made.location))).doc_no, `TRIP-${year}-0001`);
  assert.equal(await counter(id.form.PUR), before);
});

test('핵심: 동시에 스무 건을 승인해도 번호가 빈틈없이 이어지고 겹치지 않는다', async () => {
  const locs = [];
  for (let i = 1; i <= 20; i += 1) locs.push(await halfway(`동시 완료 ${i}`));
  const y1 = await lab.as('yoon');
  const y2 = await lab.as('yoon');
  const results = await Promise.all(locs.map((loc, i) => (i % 2 ? y2 : y1).post(`${loc}/approve`, { note: '' })));
  assert.deepEqual(results.map((r) => r.status), Array(20).fill(302));
  const got = await gapless(id.form.PUR);
  assert.equal(await counter(id.form.PUR), got.length);
  const nos = (await lab.sql('SELECT doc_no FROM approval_docs WHERE doc_no IS NOT NULL')).map((r) => r.doc_no);
  assert.equal(new Set(nos).size, nos.length);
});

test('경계: 승인 처리 중 오류가 나면 번호도 쓰이지 않는다', async () => {
  const loc = await halfway('완료 중 실패할 문서');
  const did = docId(loc);
  const before = await counter(id.form.PUR);
  // 확인용: 이 문서를 완료로 바꾸는 순간에만 실패하는 트리거를 잠깐 건다.
  await lab.sql(`CREATE FUNCTION zz_check_fail_once() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN IF NEW.id = ${Number(did)} AND NEW.status = 'approved' THEN RAISE EXCEPTION '확인용 실패'; END IF; RETURN NEW; END; $$`);
  await lab.sql('CREATE TRIGGER zz_check_fail_once BEFORE UPDATE ON approval_docs FOR EACH ROW EXECUTE FUNCTION zz_check_fail_once()');
  const yoon = await lab.as('yoon');
  let res;
  try {
    res = await approve(yoon, loc);
  } finally {
    await lab.sql('DROP TRIGGER zz_check_fail_once ON approval_docs');
    await lab.sql('DROP FUNCTION zz_check_fail_once()');
  }
  assert.ok(res.status >= 500, `실패해야 한다 (${res.status})`);
  const d = await doc(lab, did);
  assert.equal(d.status, 'in_progress');
  assert.equal(d.doc_no, null);
  assert.deepEqual((await steps(lab, did)).map((s) => s.status), ['approved', 'waiting']);
  assert.equal(await counter(id.form.PUR), before);
  const ev = await lab.sql(
    `SELECT count(*) AS n FROM audit_events WHERE action = 'approval.approve' AND result = 'ok' AND resource_id = $1 AND actor_id = $2`, [did, id.yoon]);
  assert.equal(Number(ev[0].n), 0);
  assert.equal((await approve(yoon, loc)).status, 302);
  assert.equal((await doc(lab, did)).doc_seq, before + 1);
  await gapless(id.form.PUR);
});

test('경계: 서울 시간 12월 31일 밤과 1월 1일 새벽의 연도', async () => {
  const { seoulYear } = await import('../src/approval-number.js');
  assert.equal(seoulYear(new Date('2026-12-31T14:59:59Z')), 2026);   // 서울 12/31 23:59:59
  assert.equal(seoulYear(new Date('2026-12-31T15:00:00Z')), 2027);   // 서울 1/1 00:00:00
  assert.equal(seoulYear(new Date('2027-01-01T08:00:00Z')), 2027);
});

test('거부: 붙은 번호는 DB 에서 고칠 수 없고, 진행 중 문서에 번호를 넣을 수 없으며, 못 읽는 사람에게는 번호도 안 보인다', async () => {
  const done = (await lab.sql(`SELECT id FROM approval_docs WHERE status = 'approved' ORDER BY id LIMIT 1`))[0].id;
  await assert.rejects(lab.sql(`UPDATE approval_docs SET doc_no = 'PUR-1999-0001' WHERE id = $1`, [done]));
  const open = (await lab.sql(`SELECT id FROM approval_docs WHERE status = 'in_progress' ORDER BY id LIMIT 1`))[0].id;
  await assert.rejects(lab.sql(`UPDATE approval_docs SET doc_no = 'PUR-1999-0002', doc_year = 1999, doc_seq = 2 WHERE id = $1`, [open]));
  const d = await doc(lab, docId(await finished('번호도 숨겨야 하는 문서')));
  for (const who of ['park', 'choi', 'han']) {
    const c = await lab.as(who);
    for (const b of ['todo', 'line', 'mine', 'cc']) assert.doesNotMatch((await c.get(`/approvals?box=${b}`)).text, new RegExp(d.doc_no), who);
    assert.equal((await c.get(`/approvals/${d.id}`)).status, 404, who);
  }
});

test('정상: 번호나 제목으로 찾고, 못 여는 문서는 번호가 맞아도 없는 번호와 똑같이 답한다', async () => {
  const loc = await finished('찾기 확인용 100% 구매');
  const d = await doc(lab, docId(loc));
  const find = async (who, q) => (await (await lab.as(who)).get(`/approvals?q=${encodeURIComponent(q)}`));
  for (const who of ['kim', 'seo', 'yoon']) {
    assert.deepEqual(rows((await find(who, ` ${d.doc_no.toLowerCase()} `)).text), [Number(d.id)], who);
    assert.deepEqual(rows((await find(who, '확인용 100%')).text), [Number(d.id)], who);
  }
  const hidden = await find('park', d.doc_no);
  const none = await find('park', 'PUR-1999-0001');
  assert.deepEqual(rows(hidden.text), []);
  assert.equal(main(hidden.text).replaceAll(d.doc_no, 'X'), main(none.text).replaceAll('PUR-1999-0001', 'X'));
  assert.ok(!rows((await find('kim', 'PUR_')).text).length, '_ 는 글자 그대로');
  assert.equal((await find('kim', '가'.repeat(101))).status, 400);
  assert.equal(rows((await find('kim', '  ')).text).join(), rows((await (await lab.as('kim')).get('/approvals')).text).join());
});

test('핵심: 찾기에 나오는 문서는 모두 열 수 있는 문서다', async () => {
  for (const who of ['kim', 'lee', 'park', 'jung', 'choi', 'han', 'seo', 'yoon', 'moon']) {
    const c = await lab.as(who);
    for (const x of rows((await c.get('/approvals?q=-')).text).concat(rows((await c.get(`/approvals?q=${encodeURIComponent('완료')}`)).text))) {
      assert.equal((await c.get(`/approvals/${x}`)).status, 200, `${who} ${x}`);
    }
  }
});
