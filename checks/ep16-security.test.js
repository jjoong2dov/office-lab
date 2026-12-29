// 16편 확인: 보안 문서와 첨부 — 제목·본문·첨부를 표대로 나눠 보여 주고, 보안 문서에는 참조자를 넣을 수 없다.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startLab } from './helper.js';
import { ids, openForm, submitDoc, submitWith, hiddenFields, line, docId, main, strip, act, doc, rows, countDocs } from './approvals-helper.js';

const BOXES = ['todo', 'line', 'mine', 'cc'];
const PEOPLE = ['kim', 'lee', 'park', 'jung', 'choi', 'han', 'seo', 'yoon', 'moon'];
const SECRET = '연봉 조정안 검토';
let lab, id, R, N, rAtt, nAtt;

const approve = (who, loc) => act(who, loc, 'approve', { note: '' });
const attach = async (who, loc, file = { name: '비교표.csv', content: 'a,b\n1,2\n', type: 'text/csv' }) => {
  await who.get(loc);
  return who.postFile(`${loc}/attachments`, file);
};
const download = (who, att) => who.get(`/approvals/attachments/${att}/download`, { raw: true });
const attCount = async () => Number((await lab.sql('SELECT count(*) AS n FROM approval_attachments'))[0].n);
const attOf = async (loc) => Number((await lab.sql('SELECT id FROM approval_attachments WHERE doc_id = $1 ORDER BY id LIMIT 1', [docId(loc)]))[0].id);

before(async () => {
  lab = await startLab();
  id = await ids(lab);
  const lee = await lab.as('lee');
  R = (await submitDoc(lee, null, { title: SECRET, body: '연봉 본문 내용', security_level: 'confidential', approver_ids: line(id, 'seo', 'yoon') })).location;
  N = (await submitDoc(lee, null, { title: '일반 사무용품', approver_ids: line(id, 'seo', 'yoon'), cc_ids: String(id.jung) })).location;
  assert.equal((await attach(lee, R)).status, 302);
  assert.equal((await attach(lee, N)).status, 302);
  rAtt = await attOf(R);
  nAtt = await attOf(N);
});
after(async () => { await lab.stop(); });

test('정상: 등급을 고르지 않으면 일반이고, 일반 문서의 첨부는 열 수 있는 사람이 모두 받는다', async () => {
  assert.equal((await doc(lab, docId(N))).security_level, 'normal');
  for (const who of ['lee', 'seo', 'yoon', 'jung']) {
    const res = await download(await lab.as(who), nAtt);
    assert.equal(res.status, 200, who);
    assert.equal(res.body.toString('utf8'), 'a,b\n1,2\n');
    assert.match(res.headers.get('content-disposition') || '', /attachment/);
    assert.match(res.headers.get('cache-control') || '', /no-store/);
  }
  assert.equal((await download(await lab.as('kim'), nAtt)).status, 404);
});

test('핵심: 보안 문서는 결재선만 열고, 첨부는 차례가 온 결재자부터 받는다', async () => {
  const [lee, seo, yoon] = await Promise.all(['lee', 'seo', 'yoon'].map((u) => lab.as(u)));
  for (const c of [lee, seo, yoon]) assert.match(main((await c.get(R)).text), new RegExp(SECRET));
  assert.equal((await download(lee, rAtt)).status, 200);
  assert.equal((await download(seo, rAtt)).status, 200);
  assert.equal((await download(yoon, rAtt)).status, 403, '아직 차례가 아니다');
  const wait = main((await yoon.get(R)).text);
  assert.match(wait, /차례가 오면 받을 수 있습니다/);
  assert.doesNotMatch(wait, /비교표/);
  await approve(seo, R);
  assert.equal((await download(yoon, rAtt)).status, 200, '차례가 왔다');
  assert.equal((await download(seo, rAtt)).status, 200, '처리한 뒤에도');
  for (const who of ['kim', 'jung', 'choi', 'han', 'moon']) {
    const c = await lab.as(who);
    const res = await c.get(R);
    assert.equal(res.status, 404, who);
    assert.equal(strip(res.text), strip((await c.get('/approvals/99999999')).text), who);
    assert.equal((await download(c, rAtt)).status, 404, who);
  }
});

test('핵심: 목록과 찾기 어디에도 보안 문서의 제목이 없고, 제목으로는 찾아지지 않는다', async () => {
  for (const who of ['lee', 'seo', 'yoon']) {
    const c = await lab.as(who);
    let seen = false;
    for (const b of BOXES) {
      const html = (await c.get(`/approvals?box=${b}`)).text;
      assert.ok(!html.includes(SECRET), `${who} ${b}`);
      if (rows(html).includes(docId(R))) { seen = true; assert.match(html, /보안 문서/); }
    }
    assert.ok(seen, who);
    assert.ok(!rows((await c.get(`/approvals?q=${encodeURIComponent('연봉')}`)).text).includes(docId(R)), `${who} 제목으로 찾기`);
  }
  await approve(await lab.as('yoon'), R);
  const no = (await doc(lab, docId(R))).doc_no;
  const found = (await (await lab.as('lee')).get(`/approvals?q=${no}`)).text;
  assert.deepEqual(rows(found), [docId(R)], '번호로는 찾는다');
  assert.ok(!found.includes(SECRET));
  assert.deepEqual(rows((await (await lab.as('kim')).get(`/approvals?q=${no}`)).text), []);
});

test('거부: 보안 문서에는 참조자를 넣을 수 없고, 등급은 올린 뒤 바꿀 수 없다', async () => {
  const lee = await lab.as('lee');
  const n = await countDocs(lab);
  const base = { title: '참조 넣은 보안 문서', approver_ids: line(id, 'seo') };
  assert.equal((await submitDoc(lee, null, { ...base, security_level: 'confidential', cc_ids: String(id.jung) })).status, 400);
  assert.equal((await submitDoc(lee, null, { ...base, security_level: 'top' })).status, 400);
  assert.equal(await countDocs(lab), n);
  await assert.rejects(lab.sql(
    `INSERT INTO approval_cc(doc_id, user_id, department_id, department_name, title) SELECT $1, u.id, d.id, d.name, u.title
       FROM users u JOIN departments d ON d.id = u.department_id WHERE u.id = $2`, [docId(R), id.jung]));
  const made = await submitDoc(lee, null, { ...base, security_level: 'confidential' });
  await assert.rejects(lab.sql(`UPDATE approval_docs SET security_level = 'normal' WHERE id = $1`, [docId(made.location)]));
  const { hidden } = await openForm(lee, null);
  const f = { title: '등급 키 확인', approver_ids: line(id, 'seo') };
  assert.equal((await submitWith(lee, hidden, null, { ...f, security_level: 'confidential' })).status, 302);
  assert.equal((await submitWith(lee, hidden, null, { ...f, security_level: 'normal' })).status, 409);
});

test('정상: 맡은 사람은 차례인 동안 보안 문서와 첨부를 보고, 그 전에는 못 본다', async () => {
  const lee = await lab.as('lee');
  const today = (await lab.sql(`SELECT to_char((now() AT TIME ZONE 'Asia/Seoul')::date, 'YYYY-MM-DD') AS d`))[0].d;
  const yoon = await lab.as('yoon');
  await yoon.get('/approvals/delegations');
  assert.equal((await yoon.post('/approvals/delegations', { delegate_id: String(id.moon), starts_on: today, last_on: today })).status, 302);
  const made = await submitDoc(lee, null, { title: '맡긴 보안 문서 제목', security_level: 'confidential', approver_ids: line(id, 'seo', 'yoon') });
  await attach(lee, made.location);
  const att = await attOf(made.location);
  const moon = await lab.as('moon');
  assert.equal((await moon.get(made.location)).status, 404);
  assert.equal((await download(moon, att)).status, 404);
  await approve(await lab.as('seo'), made.location);
  const todo = (await moon.get('/approvals?box=todo')).text;
  assert.ok(rows(todo).includes(docId(made.location)));
  assert.ok(!todo.includes('맡긴 보안 문서 제목'));
  assert.equal((await moon.get(made.location)).status, 200);
  assert.equal((await download(moon, att)).status, 200);
  assert.equal((await approve(moon, made.location)).status, 302);
  assert.equal((await download(moon, att)).status, 200, '직접 처리한 뒤에도');
});

test('정상: 다시 올릴 때 등급은 미리 골라져 있고, 이어진 문서의 링크에도 제목이 없다', async () => {
  const lee = await lab.as('lee');
  const made = await submitDoc(lee, null, { title: '반려될 비밀 제목', security_level: 'confidential', approver_ids: line(id, 'seo') });
  await act(await lab.as('seo'), made.location, 'reject', { note: '근거를 더 적어 주세요.' });
  const page = await lee.get(`/approvals/new?from=${docId(made.location)}`);
  assert.match(main(page.text), /value="confidential"[^>]*(selected|checked)/);
  const again = await submitWith(lee, hiddenFields(page.text), null, { title: '고친 문서', security_level: 'confidential', approver_ids: line(id, 'seo') });
  assert.equal(again.status, 302);
  assert.ok(!main((await lee.get(again.location)).text).includes('반려될 비밀 제목'));
});

test('경계: 첨부는 올린 사람이 진행 중일 때만, 파일 하나 5MB 까지', async () => {
  const n = await attCount();
  assert.equal((await attach(await lab.as('seo'), N)).status, 403, '결재자');
  assert.equal((await attach(await lab.as('jung'), N)).status, 403, '참조자');
  assert.equal((await attach(await lab.as('kim'), N)).status, 404, '못 여는 사람');
  const lee = await lab.as('lee');
  assert.equal((await attach(lee, R)).status, 409, '끝난 문서');
  await lee.get(N);
  assert.equal((await lee.postFile(`${N}/attachments`, null)).status, 400);
  assert.equal((await attach(lee, N, { name: 'big.bin', content: Buffer.alloc(5 * 1024 * 1024 + 1) })).status, 413);
  assert.equal((await lee.postFile(`${N}/approve`, { name: 'x.txt', content: 'x' })).status, 403, '다른 주소의 multipart');
  assert.equal(await attCount(), n);
  await assert.rejects(lab.sql('DELETE FROM approval_attachments WHERE id = $1', [nAtt]));
});

test('핵심: 등급이 섞여 있어도 문서함에 나오는 문서와 열리는 문서가 같다', async () => {
  const all = (await lab.sql('SELECT id FROM approval_docs ORDER BY id')).map((r) => Number(r.id));
  for (const who of PEOPLE) {
    const c = await lab.as(who);
    const listed = new Set();
    for (const b of BOXES) for (const x of rows((await c.get(`/approvals?box=${b}`)).text)) listed.add(x);
    for (const x of all) assert.equal((await c.get(`/approvals/${x}`)).status === 200, listed.has(x), `${who} 문서 ${x}`);
  }
});

test('기록: 첨부 올리기·받기와 거부가 남고, 제목과 파일 이름은 남지 않는다', async () => {
  const ev = await lab.sql(
    `SELECT action, result, actor_id FROM audit_events WHERE resource_type = 'approval_attachment' AND resource_id = $1`, [rAtt]);
  assert.ok(ev.some((e) => e.action === 'approval.attachment_create' && e.result === 'ok'));
  assert.ok(ev.some((e) => e.action === 'approval.attachment_download' && e.result === 'ok' && Number(e.actor_id) === id.seo));
  assert.ok(ev.some((e) => e.action === 'approval.attachment_download' && e.result === 'denied' && Number(e.actor_id) === id.yoon));
  const made = await lab.sql(`SELECT detail FROM audit_events WHERE action = 'approval.create' AND resource_id = $1`, [docId(R)]);
  assert.equal(made[0].detail.security_level, 'confidential');
  const dump = JSON.stringify(await lab.sql('SELECT * FROM audit_events'));
  for (const t of [SECRET, '비교표', '맡긴 보안 문서 제목']) assert.ok(!dump.includes(t), t);
});
