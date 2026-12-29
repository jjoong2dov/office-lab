// 12편 확인: 양식 버전 — 양식을 고치면 새 버전이 더해지고, 올라간 문서는 올린 순간의 버전으로 열리고 검증된다.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startLab } from './helper.js';
import { ids, openForm, submitDoc, submitWith, docId, main, doc, countDocs } from './approvals-helper.js';

let lab, id;
before(async () => {
  lab = await startLab();
  id = await ids(lab);
});
after(async () => { await lab.stop(); });

const current = async (formId) => (await lab.sql(
  `SELECT id::int AS id, version FROM approval_form_versions WHERE form_id = $1 ORDER BY version DESC LIMIT 1`, [formId]))[0];
const versionCount = async () => Number((await lab.sql('SELECT count(*) AS n FROM approval_form_versions'))[0].n);
const newVersion = async (admin, formId, fields) => {
  await admin.get(`/forms/${formId}`);
  return admin.post(`/forms/${formId}/versions`, { fields: typeof fields === 'string' ? fields : JSON.stringify(fields) });
};
const TRIP_V2 = [
  { key: 'place', label: '방문 도시', type: 'text', required: true, max_length: 50 },
  { key: 'start_on', label: '출발일', type: 'date', required: true },
  { key: 'purpose', label: '출장 목적', type: 'text', required: true, max_length: 200 },
];
const PUR_V2 = [
  { key: 'item', label: '품목', type: 'text', required: false, max_length: 100 },
  { key: 'amount', label: '금액', type: 'amount', required: false },
  { key: 'project', label: '프로젝트 코드', type: 'text', required: false, max_length: 20 },
];

test('정상: 쓰기 화면에 지금 버전의 칸이 나오고, 문서는 그 버전과 입력값을 저장한다', async () => {
  const kim = await lab.as('kim');
  const v = await current(id.form.PUR);
  assert.equal(v.version, 1);
  const { page, hidden } = await openForm(kim, id.form.PUR);
  assert.match(main(page.text), /name="field_item"/);
  assert.match(main(page.text), /name="field_amount"/);
  assert.equal(Number(hidden.form_version_id), v.id);
  const made = await submitWith(kim, hidden, id.form.PUR, { title: '노트북 거치대 구매', field_item: ' 노트북 거치대 ', field_amount: ' 45000 ' });
  assert.equal(made.status, 302);
  const d = await doc(lab, docId(made.location));
  assert.equal(Number(d.form_version_id), v.id);
  assert.deepEqual(d.field_values, { item: '노트북 거치대', amount: 45000 });
  const detail = main((await kim.get(made.location)).text);
  assert.match(detail, /품목/);
  assert.match(detail, /노트북 거치대/);
  assert.match(detail, /v1/);
});

test('정상: 새 버전을 만들면 새 문서는 새 칸으로 올라간다', async () => {
  const moon = await lab.as('moon');
  assert.equal((await newVersion(moon, id.form.PUR, PUR_V2)).status, 302);
  assert.equal((await current(id.form.PUR)).version, 2);
  const kim = await lab.as('kim');
  assert.match(main((await openForm(kim, id.form.PUR)).page.text), /name="field_project"/);
  const made = await submitDoc(kim, id.form.PUR, { title: '프로젝트 장비', field_item: '모니터', field_project: 'P-2026-07' });
  assert.equal(made.status, 302);
  assert.deepEqual((await doc(lab, docId(made.location))).field_values, { item: '모니터', project: 'P-2026-07' });
  assert.match(main((await kim.get(made.location)).text), /프로젝트 코드/);
});

test('핵심: 옛 문서는 옛 버전의 칸 이름과 값 그대로 열린다', async () => {
  const jung = await lab.as('jung');
  const old = await submitDoc(jung, id.form.TRIP, { title: '부산 출장', field_place: '부산', field_start_on: '2026-12-01' });
  assert.equal(old.status, 302);
  const oldRow = await doc(lab, docId(old.location));
  assert.equal((await newVersion(await lab.as('moon'), id.form.TRIP, TRIP_V2)).status, 302);
  const page = main((await jung.get(old.location)).text);
  assert.match(page, /출장지/);
  assert.match(page, /부산/);
  assert.doesNotMatch(page, /방문 도시|출장 목적/);
  assert.deepEqual(await doc(lab, docId(old.location)), oldRow);
  assert.equal((await submitDoc(jung, id.form.TRIP, { title: '광주 출장', field_place: '광주', field_start_on: '2026-12-03' })).status, 400, '새 버전의 필수 칸');
  const fresh = await submitDoc(jung, id.form.TRIP, { title: '광주 출장', field_place: '광주', field_start_on: '2026-12-03', field_purpose: '장비 설치' });
  assert.equal(fresh.status, 302);
  const freshPage = main((await jung.get(fresh.location)).text);
  assert.match(freshPage, /방문 도시/);
  assert.match(freshPage, /v2/);
});

test('정상: 칸 하나 더하기 — 휴가 신청에 필수 칸을 더해도 지난 신청서는 그대로고, 새 신청에는 그 칸이 꼭 있어야 한다', async () => {
  const lee = await lab.as('lee');
  const leave = id.form.LEAVE;
  const seeded = (await lab.sql('SELECT * FROM approval_docs WHERE form_id = $1 ORDER BY id LIMIT 1', [leave]))[0];
  assert.equal(seeded.status, 'approved');
  const { hidden } = await openForm(lee, leave);
  const moon = await lab.as('moon');
  await moon.get(`/forms/${leave}`);
  const add = (f) => moon.post(`/forms/${leave}/fields`, f);
  assert.equal((await add({ label: '업무를 맡을 사람', key: 'handover', type: 'text', required: '1' })).status, 302);
  assert.equal((await add({ label: '겹치는 이름', key: 'handover', type: 'text' })).status, 400);
  assert.equal((await current(leave)).version, 2);
  assert.equal((await (await lab.as('choi')).post(`/forms/${leave}/fields`, { label: '가', key: 'a', type: 'text' })).status, 404);

  const old = main((await lee.get(`/approvals/${seeded.id}`)).text);
  assert.match(old, /개인 일정/);
  assert.doesNotMatch(old, /업무를 맡을 사람/);

  const n = await countDocs(lab);
  const days = { field_start_on: '2027-01-21', field_last_on: '2027-01-22' };
  const late = await submitWith(lee, hidden, leave, { title: '쓰던 휴가 신청', ...days, field_reason: '쓰던 내용 남기기' });
  assert.equal(late.status, 409);
  assert.match(main(late.text), /업무를 맡을 사람/, '무엇이 더해졌는지');
  assert.match(main(late.text), /쓰던 내용 남기기/, '쓰던 내용');
  assert.equal((await submitDoc(lee, leave, { title: '빈 필수 칸', ...days })).status, 400);
  assert.equal(await countDocs(lab), n);
  const made = await submitDoc(lee, leave, { title: '1월 휴가', ...days, field_handover: '김하늘' });
  assert.equal(made.status, 302);
  assert.match(main((await lee.get(made.location)).text), /업무를 맡을 사람/);
});

test('거부: 쓰기 화면을 연 사이에 양식이 고쳐졌으면 옛 버전으로는 올릴 수 없다 (409)', async () => {
  const kim = await lab.as('kim');
  const { hidden } = await openForm(kim, id.form.PUR);
  assert.equal((await newVersion(await lab.as('moon'), id.form.PUR, PUR_V2)).status, 302);
  const n = await countDocs(lab);
  assert.equal((await submitWith(kim, hidden, id.form.PUR, { title: '옛 버전으로 올린 구매', field_item: '의자' })).status, 409);
  assert.equal(await countDocs(lab), n);
  assert.equal((await submitDoc(kim, id.form.PUR, { title: '새 버전으로 올린 구매', field_item: '의자' })).status, 302);
});

test('거부: 정의에 없는 칸, 필수 칸 누락, 길이 초과, 버전 번호 오류는 400 이고 아무것도 저장하지 않는다', async () => {
  const kim = await lab.as('kim');
  const n = await countDocs(lab);
  const trip = { field_place: '울산', field_start_on: '2026-12-10', field_purpose: '현장 점검' };
  assert.equal((await submitDoc(kim, id.form.PUR, { title: '없는 칸', field_secret: '몰래 넣은 값' })).status, 400);
  assert.equal((await submitDoc(kim, id.form.TRIP, { title: '빈 필수 칸', ...trip, field_place: '   ' })).status, 400);
  assert.equal((await submitDoc(kim, id.form.TRIP, { title: '너무 긴 도시', ...trip, field_place: '가'.repeat(51) })).status, 400);
  assert.equal((await submitDoc(kim, id.form.TRIP, { title: '없는 날짜', ...trip, field_start_on: '2026-02-30' })).status, 400);
  const { hidden } = await openForm(kim, id.form.PUR);
  const { form_version_id: _drop, ...noVersion } = hidden;
  assert.equal((await submitWith(kim, noVersion, id.form.PUR, { title: '버전 없음' })).status, 400);
  assert.equal((await submitDoc(kim, id.form.PUR, { title: '다른 양식의 버전', form_version_id: String((await current(id.form.TRIP)).id) })).status, 400);
  assert.equal(await countDocs(lab), n);
  assert.equal((await submitDoc(kim, id.form.TRIP, { title: '맞게 쓴 출장', ...trip, field_place: '가'.repeat(50) })).status, 302);
});

test('경계: 금액 칸에 글자·쉼표·지수 표기·소수·음수·아주 큰 수', async () => {
  const kim = await lab.as('kim');
  const n = await countDocs(lab);
  for (const v of ['만이천원', '12,000', '1e5', '100.5', '-100', '1234567890123456']) {
    assert.equal((await submitDoc(kim, id.form.PUR, { title: '금액 확인', field_amount: v })).status, 400, v);
  }
  assert.equal(await countDocs(lab), n);
  const big = await submitDoc(kim, id.form.PUR, { title: '큰 금액', field_amount: '123456789012345' });
  assert.equal(big.status, 302);
  assert.equal((await doc(lab, docId(big.location))).field_values.amount, 123456789012345);
});

test('거부: 양식 관리는 form_admin 만 하고, 시스템 관리자도 404 이며, form_admin 도 문서는 못 읽는다', async () => {
  const n = await versionCount();
  for (const who of ['choi', 'kim', 'han']) {
    const c = await lab.as(who);
    assert.equal((await c.get('/forms')).status, 404, who);
    assert.equal((await c.get(`/forms/${id.form.PUR}`)).status, 404, who);
    assert.equal((await c.post(`/forms/${id.form.PUR}/versions`, { fields: '[]' })).status, 404, who);
  }
  assert.equal(await versionCount(), n);
  const ev = await lab.sql(`SELECT result FROM audit_events WHERE action = 'form.version_create' AND actor_id = $1`, [id.choi]);
  assert.ok(ev.some((e) => e.result === 'denied'));
  const moon = await lab.as('moon');
  const list = await moon.get('/forms');
  assert.equal(list.status, 200);
  assert.match(list.text, /구매 요청/);
  assert.match((await moon.get('/')).text, /href="\/forms"/);
  assert.doesNotMatch((await (await lab.as('choi')).get('/')).text, /href="\/forms"/);
  const made = await submitDoc(await lab.as('kim'), id.form.PUR, { title: '양식 관리자도 못 보는 문서' });
  assert.equal((await moon.get(made.location)).status, 404);
});

test('경계: 칸 정의가 규칙에 맞지 않으면 새 버전을 만들지 않는다', async () => {
  const moon = await lab.as('moon');
  const n = await versionCount();
  const f = (o) => JSON.stringify([{ key: 'cost', label: '비용', type: 'number', required: false, ...o }]);
  const bad = [
    '이건 JSON 이 아니다',
    JSON.stringify({ key: 'item' }),
    JSON.stringify([{ key: 'a', label: '가', type: 'text', required: false }, { key: 'a', label: '나', type: 'text', required: false }]),
    f({ type: 'money' }), f({ key: 'Cost' }), f({ label: '' }), f({ required: 'yes' }),
    JSON.stringify([{ key: 'memo', label: '메모', type: 'text', required: false, max_length: 5000 }]),
    JSON.stringify(Array.from({ length: 21 }, (_, i) => ({ key: `f${i}`, label: `칸${i}`, type: 'text', required: false }))),
  ];
  for (const fields of bad) assert.equal((await newVersion(moon, id.form.PUR, fields)).status, 400, fields.slice(0, 50));
  assert.equal((await moon.post('/forms/99999999/versions', { fields: '[]' })).status, 404);
  assert.equal(await versionCount(), n);
});

test('핵심: 동시에 새 버전을 만들어도 버전 번호가 겹치지 않고, 버전과 문서의 버전·입력값은 DB 에서 고칠 수 없다', async () => {
  const a = await lab.as('moon');
  const b = await lab.as('moon');
  await a.get(`/forms/${id.form.GEN}`);
  await b.get(`/forms/${id.form.GEN}`);
  const before = (await current(id.form.GEN)).version;
  const body = { fields: '[]' };
  const results = await Promise.all([a.post(`/forms/${id.form.GEN}/versions`, body), b.post(`/forms/${id.form.GEN}/versions`, body), a.post(`/forms/${id.form.GEN}/versions`, body)]);
  assert.deepEqual(results.map((r) => r.status), [302, 302, 302]);
  const vs = (await lab.sql('SELECT version FROM approval_form_versions WHERE form_id = $1 ORDER BY version', [id.form.GEN])).map((r) => r.version);
  assert.deepEqual(vs, Array.from({ length: before + 3 }, (_, i) => i + 1));

  const v1 = (await lab.sql('SELECT id FROM approval_form_versions WHERE form_id = $1 AND version = 1', [id.form.PUR]))[0].id;
  await assert.rejects(lab.sql(`UPDATE approval_form_versions SET fields = '[]' WHERE id = $1`, [v1]));
  await assert.rejects(lab.sql('DELETE FROM approval_form_versions WHERE id = $1', [v1]));
  const open = (await lab.sql(`SELECT id FROM approval_docs WHERE status = 'in_progress' AND form_id = $1 ORDER BY id LIMIT 1`, [id.form.PUR]))[0].id;
  await assert.rejects(lab.sql(`UPDATE approval_docs SET field_values = '{"amount": 1}' WHERE id = $1`, [open]));
  await assert.rejects(lab.sql('UPDATE approval_docs SET form_version_id = $2 WHERE id = $1', [open, (await current(id.form.PUR)).id]));
});

test('기록: 새 버전은 버전 번호만 남고, 칸 이름과 문서의 입력값은 남지 않는다', async () => {
  const fields = [...PUR_V2, { key: 'memo', label: '기록확인용칸이름', type: 'text', required: false }];
  assert.equal((await newVersion(await lab.as('moon'), id.form.PUR, fields)).status, 302);
  const v = (await current(id.form.PUR)).version;
  const ev = await lab.sql(
    `SELECT result, detail, resource_type, resource_id FROM audit_events WHERE action = 'form.version_create' AND actor_id = $1 ORDER BY id DESC LIMIT 1`, [id.moon]);
  assert.equal(ev[0].result, 'ok');
  assert.equal(ev[0].resource_type, 'approval_form');
  assert.equal(Number(ev[0].resource_id), id.form.PUR);
  assert.equal(Number(ev[0].detail.version), v);
  await submitDoc(await lab.as('kim'), id.form.PUR, { title: '기록 확인', field_memo: '기록확인용입력값' });
  const dump = JSON.stringify(await lab.sql('SELECT * FROM audit_events'));
  assert.ok(!dump.includes('기록확인용칸이름'));
  assert.ok(!dump.includes('기록확인용입력값'));
});
