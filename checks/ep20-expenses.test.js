// 20편 확인: 금액이 결재선을 정하고, 영수증이 있어야 승인되고, 승인되면 지급 대기가 된다.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { startLab } from './helper.js';
import { ids, submitDoc, act, doc, docId, steps, countDocs, main } from './approvals-helper.js';
import { sniffReceipt } from '../src/file-sniff.js';

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40)]);
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(40)]);
const PDF = Buffer.from('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n');
let lab, id, EXP, yesterday;
before(async () => {
  lab = await startLab(); id = await ids(lab); EXP = id.form.EXPENSE;
  yesterday = await day(-1);
});
after(async () => { await lab.stop(); });

const day = async (n) => (await lab.sql(`SELECT to_char((now() AT TIME ZONE 'Asia/Seoul')::date + $1::int, 'YYYY-MM-DD') AS d`, [n]))[0].d;
const claim = (who, amount, extra = {}) => submitDoc(who, EXP,
  { title: '거래처 방문 교통비', field_spent_on: yesterday, field_amount: String(amount), field_category: '교통', field_reason: '기차 왕복', ...extra });
const attach = async (who, loc, content = PNG, name = '영수증.png', type = 'image/png') => { await who.get(loc); return who.postFile(`${loc}/attachments`, { name, content, type }); };
const approve = (who, loc) => act(who, loc, 'approve', { note: '' });
const people = async (loc) => (await steps(lab, docId(loc))).map((s) => s.approver_id);
const claimOf = async (loc) => (await lab.sql('SELECT * FROM expense_claims WHERE doc_id = $1', [docId(loc)]))[0];
const files = () => fs.readdirSync(lab.filesDir).length;
const attachments = async (loc) => lab.sql('SELECT * FROM approval_attachments WHERE doc_id = $1 ORDER BY id', [docId(loc)]);

test('핵심: 기준 미만은 팀장 한 명, 기준부터는 두 명이 결재한다', async () => {
  const lee = await lab.as('lee');
  assert.deepEqual(await people((await claim(lee, 45000)).location), [id.seo]);
  assert.deepEqual(await people((await claim(lee, 99999)).location), [id.seo]);
  assert.deepEqual(await people((await claim(lee, 100000)).location), [id.seo, id.yoon]);
  assert.deepEqual(await people((await claim(lee, 230000)).location), [id.seo, id.yoon]);
});

test('정상: 영수증을 붙이고 승인되면 지급 대기가 되고, 내 경비에 합계가 나온다', async () => {
  const [kim, seo] = [await lab.as('kim'), await lab.as('seo')];
  const r = await claim(kim, 45000);
  assert.equal(r.status, 302);
  assert.match(main((await kim.get(r.location)).text), /영수증을 붙여 주세요/);
  assert.equal((await attach(kim, r.location)).status, 302);
  assert.equal((await approve(seo, r.location)).status, 302);
  assert.equal((await claimOf(r.location)).status, 'payable');
  const html = (await kim.get('/expenses')).text;
  assert.match(html, /data-expense="payable"[^>]*data-amount="45000"|data-amount="45000"[^>]*data-expense="payable"/);
  assert.match(html, /지급 대기/);
  assert.match(html, /돈을 보냈다는 뜻이 아닙니다/);
  assert.ok(!(await (await lab.as('lee')).get('/expenses')).text.includes(`data-claim="${(await claimOf(r.location)).id}"`), '남의 청구');
});

test('핵심: 영수증이 없으면 승인할 수 없고, 반려는 할 수 있다', async () => {
  const [jung, park] = [await lab.as('jung'), await lab.as('park')];
  const r = await claim(jung, 30000);
  const res = await approve(park, r.location);
  assert.equal(res.status, 409);
  assert.match(res.text, /영수증이 없어/);
  assert.equal((await doc(lab, docId(r.location))).status, 'in_progress');
  assert.equal((await act(park, r.location, 'reject', { note: '영수증을 붙여 주세요.' })).status, 302);
  assert.equal((await claimOf(r.location)).status, 'released');
});

test('핵심: 이름만 바꾼 파일은 받지 않고, 디스크에도 남기지 않는다', async () => {
  assert.equal(sniffReceipt(PNG), 'image/png');
  assert.equal(sniffReceipt(JPG), 'image/jpeg');
  assert.equal(sniffReceipt(PDF), 'application/pdf');
  assert.equal(sniffReceipt(Buffer.from('')), null);
  assert.equal(sniffReceipt(Buffer.from('<html>')), null);
  const lee = await lab.as('lee');
  const r = await claim(lee, 12000);
  const n = files();
  assert.equal((await attach(lee, r.location, '<script>alert(1)</script>', '영수증.png', 'image/png')).status, 400);
  assert.equal((await attach(lee, r.location, '금액,1000', '영수증.csv', 'text/csv')).status, 400);
  assert.equal(files(), n);
  assert.equal((await attachments(r.location)).length, 0);
  assert.equal((await attach(lee, r.location, JPG, '영수증', 'application/octet-stream')).status, 302, '이름이 아니라 내용으로 본다');
  assert.equal((await attachments(r.location))[0].content_type, 'image/jpeg');
  // 다른 양식의 첨부는 그대로다
  const g = await submitDoc(lee, null, { approver_ids: String(id.seo) });
  assert.equal((await attach(lee, g.location, '아무 글', '메모.txt', 'text/plain')).status, 302);
});

test('거부: 첫 결재자가 승인한 뒤에는 영수증을 더 붙일 수 없다', async () => {
  const [lee, seo, yoon] = [await lab.as('lee'), await lab.as('seo'), await lab.as('yoon')];
  const r = await claim(lee, 150000);
  await attach(lee, r.location, PDF, '영수증.pdf', 'application/pdf');
  assert.equal((await approve(seo, r.location)).status, 302);
  const n = files();
  assert.equal((await attach(lee, r.location)).status, 409);
  assert.equal(files(), n);
  assert.equal((await claimOf(r.location)).status, 'pending');
  assert.equal((await approve(yoon, r.location)).status, 302);
  assert.equal((await claimOf(r.location)).status, 'payable');
});

test('경계: 금액과 항목과 날짜가 틀리면 올릴 수 없다', async () => {
  const kim = await lab.as('kim');
  const n = await countDocs(lab);
  for (const a of ['0', '-5000', '1000.5', '10000001', '만원', '']) assert.equal((await claim(kim, a)).status, 400, a);
  assert.equal((await claim(kim, 5000, { field_category: '선물' })).status, 400);
  assert.equal((await claim(kim, 5000, { field_spent_on: await day(1) })).status, 400);
  assert.equal(await countDocs(lab), n);
  assert.equal((await claim(kim, 10000000)).status, 302);
});

test('정상: 같은 날 쓴 돈을 나눠 올리면 결재자에게 합계가 보인다', async () => {
  const [han, yoon] = [await lab.as('han'), await lab.as('yoon')];
  const a = await claim(han, 60000, { title: '첫 번째 청구' });
  assert.doesNotMatch(main((await yoon.get(a.location)).text), /같은 날 청구가 더 있습니다/);
  const b = await claim(han, 60000, { title: '두 번째 청구' });
  const seen = main((await yoon.get(b.location)).text);
  assert.match(seen, /같은 날 청구가 더 있습니다/); assert.match(seen, /120,000/);
  assert.doesNotMatch(seen, /첫 번째 청구/);
  await act(han, a.location, 'withdraw');
  assert.doesNotMatch(main((await yoon.get(b.location)).text), /같은 날 청구가 더 있습니다/, '회수된 것은 뺀다');
});

test('핵심: 기준을 바꿔도 이미 올린 청구의 결재선은 그대로고, 구매 요청은 금액과 관계없다', async () => {
  const lee = await lab.as('lee');
  const old = await claim(lee, 70000);
  await lab.sql('UPDATE approval_line_rules SET min_amount = 50000 WHERE form_id = $1 AND min_amount = 100000', [EXP]);
  assert.deepEqual(await people(old.location), [id.seo]);
  assert.deepEqual(await people((await claim(lee, 70000)).location), [id.seo, id.yoon]);
  assert.deepEqual(await people((await submitDoc(lee, id.form.PUR, { title: '볼펜', field_amount: '1000' })).location), [id.seo, id.yoon]);
});

test('거부: 청구 내용과 끝난 상태는 DB 에서도 바꿀 수 없다', async () => {
  await assert.rejects(lab.sql('UPDATE expense_claims SET amount = amount + 1'));
  await assert.rejects(lab.sql(`UPDATE expense_claims SET status = 'pending' WHERE status = 'payable'`));
  await assert.rejects(lab.sql('DELETE FROM expense_claims'));
});
