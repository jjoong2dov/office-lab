// 13편 확인: 반려·회수된 문서를 고쳐 새 문서로 다시 올리고 서로 이어지며, 같은 올리기가 몇 번 와도 문서는 하나만 생긴다.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startLab } from './helper.js';
import { ids, openForm, submitDoc, submitWith, hiddenFields, line, docId, main, doc, steps, act, countDocs } from './approvals-helper.js';

let lab, id;
before(async () => {
  lab = await startLab();
  id = await ids(lab);
});
after(async () => { await lab.stop(); });

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const createEvents = async (did) => Number((await lab.sql(
  `SELECT count(*) AS n FROM audit_events WHERE action = 'approval.create' AND result = 'ok' AND resource_id = $1`, [did]))[0].n);
const withTitle = async (title) => Number((await lab.sql('SELECT count(*) AS n FROM approval_docs WHERE title = $1', [title]))[0].n);

const reject = (who, loc, note = '금액을 다시 확인해 주세요.') => act(who, loc, 'reject', { note });
const reopen = async (who, loc) => {
  const page = await who.get(`/approvals/new?from=${docId(loc)}`);
  return { page, hidden: hiddenFields(page.text) };
};

test('정상: 반려된 문서의 내용과 이유가 쓰기 화면에 채워지고, 새 문서로 올라가 서로 이어진다', async () => {
  const lee = await lab.as('lee');
  const made = await submitDoc(lee, id.form.PUR, { title: '전시용 모니터 구매', body: '전시장에 둘 모니터입니다', field_item: '모니터', field_amount: '900000' });
  await act(await lab.as('seo'), made.location, 'approve', { note: '' });
  assert.equal((await reject(await lab.as('yoon'), made.location, '견적을 두 곳에서 받아 주세요.')).status, 302);
  const before = await doc(lab, docId(made.location));
  assert.match(main((await lee.get(made.location)).text), new RegExp(`/approvals/new\\?from=${docId(made.location)}`));
  const { page, hidden } = await reopen(lee, made.location);
  assert.equal(page.status, 200);
  const html = main(page.text);
  for (const t of ['전시용 모니터 구매', '전시장에 둘 모니터입니다', '900000', '견적을 두 곳에서 받아 주세요.', '윤소희']) assert.ok(html.includes(t), t);
  assert.equal(Number(hidden.previous_doc_id), docId(made.location));
  const again = await submitWith(lee, hidden, id.form.PUR, { title: '전시용 모니터 구매', body: '두 곳 견적을 비교했습니다', field_item: '모니터', field_amount: '780000' });
  assert.equal(again.status, 302);
  assert.notEqual(again.location, made.location);
  const fresh = await doc(lab, docId(again.location));
  assert.equal(Number(fresh.previous_doc_id), docId(made.location));
  assert.equal(fresh.field_values.amount, 780000);
  assert.deepEqual((await steps(lab, docId(again.location))).map((s) => [s.step_no, s.approver_id, s.status]),
    [[1, id.seo, 'waiting'], [2, id.yoon, 'waiting']], '1단계부터 다시');
  assert.deepEqual(await doc(lab, docId(made.location)), before, '원래 문서는 그대로');
  assert.match(main((await lee.get(again.location)).text), /견적을 두 곳에서 받아 주세요\./);
  assert.match(main((await lee.get(made.location)).text), new RegExp(`href="${again.location}"`));
});

test('거부: 진행 중·완료 문서와 남의 문서는 다시 올릴 수 없고, 한 문서에서 두 번 이어 올릴 수 없다', async () => {
  const kim = await lab.as('kim');
  const seo = await lab.as('seo');
  const open = await submitDoc(kim, id.form.PUR, { title: '진행 중인 문서' });
  assert.equal((await reopen(kim, open.location)).page.status, 409);
  const { hidden: blank } = await openForm(kim, id.form.PUR);
  const n = await countDocs(lab);
  const post = async (who, from) => submitWith(who, (await openForm(who, id.form.PUR)).hidden, id.form.PUR, { title: '끼워 보내기', previous_doc_id: String(from) });
  assert.equal((await post(kim, docId(open.location))).status, 409);
  assert.equal((await submitWith(kim, blank, id.form.PUR, { title: '없는 문서', previous_doc_id: '99999999' })).status, 404);
  assert.equal(await countDocs(lab), n);

  await reject(seo, open.location);
  assert.equal((await seo.get(`/approvals/new?from=${docId(open.location)}`)).status, 403, '결재자는 다시 올릴 수 없다');
  assert.equal((await (await lab.as('jung')).get(`/approvals/new?from=${docId(open.location)}`)).status, 404);
  assert.equal((await post(await lab.as('jung'), docId(open.location))).status, 404);
  const a = await reopen(kim, open.location);
  const b = await reopen(kim, open.location);
  const results = await Promise.all([a, b].map(({ hidden }, i) => submitWith(kim, hidden, id.form.PUR, { title: `이어 올리기 ${i}` })));
  assert.deepEqual(results.map((r) => r.status).sort(), [302, 409]);
  assert.equal((await reopen(kim, open.location)).page.status, 409);
});

test('정상: 회수한 문서도 다시 올리고, 다시 올리기를 두 번 눌러도 문서는 하나다', async () => {
  const kim = await lab.as('kim');
  const made = await submitDoc(kim, null, { title: '회수한 일반 결재', approver_ids: line(id, 'seo') });
  assert.equal((await act(kim, made.location, 'withdraw')).status, 302);
  const { hidden } = await reopen(kim, made.location);
  const fields = { title: '고친 일반 결재', approver_ids: line(id, 'park') };
  const [a, b] = await Promise.all([1, 2].map(() => submitWith(kim, hidden, null, fields)));
  assert.deepEqual([a.status, b.status], [302, 302]);
  assert.equal(a.location, b.location);
  const park = await lab.as('park');
  const page = main((await park.get(a.location)).text);
  assert.doesNotMatch(page, new RegExp(`href="${made.location}"`), '원래 문서를 못 읽는 결재자');
  assert.match(page, /회수한 문서를 고쳐/);
  assert.equal((await park.get(made.location)).status, 404);
});

test('정상: 쓰기 화면을 열 때마다 새 올리기 키가 숨은 칸에 들어 있다', async () => {
  const kim = await lab.as('kim');
  const a = (await openForm(kim, id.form.PUR)).hidden.submit_key;
  const b = (await openForm(kim, id.form.PUR)).hidden.submit_key;
  const c = (await openForm(kim, null)).hidden.submit_key;
  for (const k of [a, b, c]) assert.match(k, UUID);
  assert.equal(new Set([a, b, c]).size, 3);
});

test('정상: 같은 키로 두 번 보내면 문서는 하나이고, 두 번째는 그 문서로 간다', async () => {
  const kim = await lab.as('kim');
  const { hidden } = await openForm(kim, id.form.PUR);
  const fields = { title: '두 번 누른 구매 요청', body: '마우스 열 개', field_item: '마우스' };
  const first = await submitWith(kim, hidden, id.form.PUR, fields);
  const second = await submitWith(kim, hidden, id.form.PUR, fields);
  assert.equal(first.status, 302);
  assert.equal(second.status, 302);
  assert.equal(second.location, first.location);
  assert.equal(await withTitle('두 번 누른 구매 요청'), 1);
  assert.equal((await doc(lab, docId(first.location))).submit_key, hidden.submit_key);
});

test('핵심: 같은 키로 동시에 열 번 보내도 문서·결재선·기록은 한 벌만 생긴다', async () => {
  const lee = await lab.as('lee');
  const { hidden } = await openForm(lee, id.form.PUR);
  const fields = { title: '동시에 열 번 온 요청', body: '같은 요청이 열 번 왔다' };
  const n = await countDocs(lab);
  const results = await Promise.all(Array.from({ length: 10 }, () => submitWith(lee, hidden, id.form.PUR, fields)));
  assert.deepEqual(results.map((r) => r.status), Array(10).fill(302));
  assert.equal(new Set(results.map((r) => r.location)).size, 1);
  assert.equal(await countDocs(lab), n + 1);
  const did = docId(results[0].location);
  assert.deepEqual((await steps(lab, did)).map((s) => s.approver_id), [id.seo, id.yoon]);
  assert.equal(await createEvents(did), 1);
});

test('거부: 같은 키에 다른 내용이 오면 409 이고, 처음 문서는 그대로다', async () => {
  const kim = await lab.as('kim');
  const { hidden } = await openForm(kim, id.form.PUR);
  const first = await submitWith(kim, hidden, id.form.PUR, { title: '처음 보낸 제목', body: '처음 본문' });
  const row = await doc(lab, docId(first.location));
  const n = await countDocs(lab);
  assert.equal((await submitWith(kim, hidden, id.form.PUR, { title: '바꿔 보낸 제목', body: '처음 본문' })).status, 409);
  assert.equal((await submitWith(kim, hidden, id.form.PUR, { title: '처음 보낸 제목', body: '처음 본문', field_amount: '1000' })).status, 409);
  const manual = await openForm(kim, null);
  const m1 = await submitWith(kim, manual.hidden, null, { title: '일반 결재', approver_ids: line(id, 'seo') });
  assert.equal(m1.status, 302);
  assert.equal((await submitWith(kim, manual.hidden, null, { title: '일반 결재', approver_ids: line(id, 'park') })).status, 409, '결재자 목록이 다르다');
  assert.equal(await countDocs(lab), n + 1);
  assert.deepEqual(await doc(lab, docId(first.location)), row);
});

test('거부: 키 없이 보내거나 모양이 틀리면 400, 아무것도 저장하지 않는다', async () => {
  const kim = await lab.as('kim');
  const n = await countDocs(lab);
  const { hidden } = await openForm(kim, id.form.PUR);
  const { submit_key: _drop, ...noKey } = hidden;
  assert.equal((await submitWith(kim, noKey, id.form.PUR, { title: '키 없음' })).status, 400);
  assert.equal((await submitWith(kim, hidden, id.form.PUR, { title: '키 모양 틀림', submit_key: '12345' })).status, 400);
  assert.equal((await submitWith(kim, hidden, id.form.PUR, { title: '키 모양 틀림', submit_key: "x' OR '1'='1" })).status, 400);
  assert.equal(await countDocs(lab), n);
});

test('경계: 다른 사람이 같은 키 값을 보내도 내 문서와 섞이지 않는다', async () => {
  const kim = await lab.as('kim');
  const lee = await lab.as('lee');
  const { hidden } = await openForm(kim, id.form.PUR);
  const fields = { title: '같은 키 다른 사람', body: '본문' };
  const a = await submitWith(kim, hidden, id.form.PUR, fields);
  const leeHidden = (await openForm(lee, id.form.PUR)).hidden;
  const b = await submitWith(lee, { ...leeHidden, submit_key: hidden.submit_key }, id.form.PUR, fields);
  assert.equal(a.status, 302);
  assert.equal(b.status, 302);
  assert.notEqual(a.location, b.location);
  assert.equal(Number((await doc(lab, docId(b.location))).requester_id), id.lee);
  assert.equal((await kim.get(b.location)).status, 404, '남의 문서로 보내지 않는다');
});

test('경계: 쓰기 화면을 새로 열어 같은 내용을 올리면 새 문서이고, 회수된 문서의 키로 다시 와도 새로 만들지 않는다', async () => {
  const kim = await lab.as('kim');
  const fields = { title: '정말 두 번 올린 요청', body: '같은 내용' };
  const a = await submitDoc(kim, id.form.PUR, fields);
  const b = await submitDoc(kim, id.form.PUR, fields);
  assert.notEqual(a.location, b.location);
  assert.equal(await withTitle('정말 두 번 올린 요청'), 2);

  const { hidden } = await openForm(kim, id.form.PUR);
  const again = { title: '회수 뒤 다시 온 요청', body: '본문' };
  const first = await submitWith(kim, hidden, id.form.PUR, again);
  assert.equal((await act(kim, first.location, 'withdraw')).status, 302);
  const second = await submitWith(kim, hidden, id.form.PUR, again);
  assert.equal(second.status, 302);
  assert.equal(second.location, first.location);
  assert.equal(await withTitle('회수 뒤 다시 온 요청'), 1);
});

test('핵심: DB 가 같은 사람·같은 키의 두 번째 문서를 막는다', async () => {
  const made = await submitDoc(await lab.as('kim'), id.form.PUR, { title: 'DB 제약 확인' });
  const cols = (await lab.sql(
    `SELECT column_name FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'approval_docs' AND column_name <> 'id'
        AND is_identity = 'NO' AND is_generated = 'NEVER'`)).map((c) => `"${c.column_name}"`).join(', ');
  await assert.rejects(
    lab.sql(`INSERT INTO approval_docs(${cols}) SELECT ${cols} FROM approval_docs WHERE id = $1`, [docId(made.location)]),
    (e) => e.code === '23505');
  await assert.rejects(lab.sql('UPDATE approval_docs SET submit_key = gen_random_uuid() WHERE id = $1', [docId(made.location)]));
});
