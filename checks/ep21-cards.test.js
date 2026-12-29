// 21편 확인: 카드 결제 한 건은 진행 중이거나 승인된 청구 하나에만 이어진다.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { startLab } from './helper.js';
import { ids, submitWith, openForm, act, doc, docId, countDocs, main } from './approvals-helper.js';
import { parseCsv } from '../src/csv-read.js';

const HEAD = '카드끝4자리,승인번호,승인일,가맹점,금액,원승인번호';
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40)]);
let lab, id, EXP;
before(async () => { lab = await startLab(); id = await ids(lab); EXP = id.form.EXPENSE; });
after(async () => { await lab.stop(); });

const day = async (n) => (await lab.sql(`SELECT to_char((now() AT TIME ZONE 'Asia/Seoul')::date + $1::int, 'YYYY-MM-DD') AS d`, [n]))[0].d;
const tx = async (user, merchant) => (await lab.sql(
  `SELECT t.*, t.id::int AS id, to_char(t.approved_on, 'YYYY-MM-DD') AS on_day FROM card_transactions t JOIN cards c ON c.id = t.card_id
    WHERE c.user_id = $1 AND t.merchant = $2 AND t.amount > 0 ORDER BY t.id`, [user, merchant]))[0];
const statusOf = async (who, no) => (await who.get('/cards')).text.match(new RegExp(`<tr[^>]*data-tx="${no}"[\\s\\S]*?data-tx-status="(\\w+)"`))?.[1];
const claimTx = async (who, no, extra = {}) => {
  const { hidden } = await openForm(who, `${EXP}&card_tx=${no}`);
  return submitWith(who, hidden, EXP, { title: '카드 사용', field_category: '식비', field_reason: '거래처 식사', card_tx: String(no), ...extra });
};
const receipt = async (who, loc) => { await who.get(loc); return who.postFile(`${loc}/attachments`, { name: '영수증.png', content: PNG, type: 'image/png' }); };
const approve = (who, loc) => act(who, loc, 'approve', { note: '' });
const reject = (who, loc) => act(who, loc, 'reject', { note: '다시 확인해 주세요.' });
const claimOf = async (loc) => (await lab.sql(`SELECT *, to_char(spent_on, 'YYYY-MM-DD') AS on_day FROM expense_claims WHERE doc_id = $1`, [docId(loc)]))[0];
const importCsv = async (who, lines, head = HEAD) => {
  await who.get('/cards/import');
  return who.postFile('/cards/import', { name: 'card.csv', content: '\ufeff' + [head, ...lines].join('\n'), type: 'text/csv' });
};
const count = async () => Number((await lab.sql('SELECT count(*) AS n FROM card_transactions'))[0].n);
const result = (html, k) => Number(html.match(new RegExp(`data-import="${k}"[^>]*>\\s*(\\d+)`))?.[1]);

test('정상: 카드 결제로 청구하면 금액과 날짜는 카드 내역에서 오고, 승인되면 확인 완료가 된다', async () => {
  const [lee, seo] = [await lab.as('lee'), await lab.as('seo')];
  const t = await tx(id.lee, '가온식당');
  assert.equal(await statusOf(lee, t.id), 'open');
  const r = await claimTx(lee, t.id, { field_amount: '1', field_spent_on: await day(0) });
  assert.equal(r.status, 302);
  const c = await claimOf(r.location);
  assert.deepEqual([Number(c.amount), c.on_day], [48000, t.on_day], '보낸 금액과 날짜는 쓰지 않는다');
  assert.equal(await statusOf(lee, t.id), 'claimed');
  await receipt(lee, r.location);
  assert.equal((await approve(seo, r.location)).status, 302);
  assert.equal((await claimOf(r.location)).status, 'confirmed');
  assert.match((await lee.get('/expenses')).text, /data-amount="0"/, '지급 대기 합계에는 들어가지 않는다');
});

test('핵심: 같은 결제를 동시에 두 번 청구해도 하나만 된다', async () => {
  const kim = await lab.as('kim');
  const t = await tx(id.kim, '누리숙박');
  const [a, b] = [await openForm(kim, `${EXP}&card_tx=${t.id}`), await openForm(kim, `${EXP}&card_tx=${t.id}`)];
  const f = { field_category: '숙박', field_reason: '출장', card_tx: String(t.id) };
  const res = await Promise.all([submitWith(kim, a.hidden, EXP, f), submitWith(kim, b.hidden, EXP, f)]);
  assert.deepEqual(res.map((r) => r.status).sort(), [302, 400]);
  assert.equal((await claimTx(kim, t.id)).status, 400);
  assert.equal(Number((await lab.sql('SELECT count(*) AS n FROM card_claim_links WHERE transaction_id = $1', [t.id]))[0].n), 1);
});

test('정상: 반려되면 같은 결제로 다시 청구할 수 있고, 지난 연결은 남는다', async () => {
  const [lee, seo] = [await lab.as('lee'), await lab.as('seo')];
  const t = await tx(id.lee, '다온문구');
  const a = await claimTx(lee, t.id);
  await reject(seo, a.location);
  assert.equal(await statusOf(lee, t.id), 'open');
  assert.equal((await claimTx(lee, t.id)).status, 302);
  const links = await lab.sql('SELECT active FROM card_claim_links WHERE transaction_id = $1 ORDER BY id', [t.id]);
  assert.deepEqual(links.map((l) => l.active), [false, true]);
});

test('거부: 남의 결제, 기한이 지난 결제는 청구할 수 없다', async () => {
  const [lee, kim] = [await lab.as('lee'), await lab.as('kim')];
  const n = await countDocs(lab);
  const late = await tx(id.lee, '한들서점');
  assert.equal(await statusOf(lee, late.id), 'late');
  assert.equal((await claimTx(lee, late.id)).status, 400);
  assert.equal((await claimTx(kim, (await tx(id.lee, '나루주유소')).id)).status, 400);
  assert.equal((await claimTx(kim, 99999999)).status, 400);
  assert.ok(!(await kim.get('/cards')).text.includes('나루주유소'));
  assert.equal(await countDocs(lab), n);
});

test('핵심: 겹치는 파일을 다시 가져와도 늘지 않고, 같은 가게 같은 금액이라도 승인번호가 다르면 다른 결제다', async () => {
  const [moon, lee] = [await lab.as('moon'), await lab.as('lee')];
  assert.equal(Number((await lab.sql(`SELECT count(*) AS n FROM card_transactions WHERE merchant = '다온문구' AND amount = 32000`))[0].n), 2);
  const on = await day(-1);
  const lines = [`1111,A900,${on},"마루택시, 1호",18000,`, `1111,A901,${on},"마루택시, 1호",18000,`];
  const first = await importCsv(moon, lines);
  assert.equal(first.status, 200);
  assert.deepEqual([result(first.text, 'added'), result(first.text, 'same')], [2, 0]);
  const n = await count();
  const again = await importCsv(moon, [...lines, `9999,A902,${on},모르는가게,1000,`]);
  assert.deepEqual([result(again.text, 'added'), result(again.text, 'same')], [0, 2]);
  assert.doesNotMatch(main(again.text), /모르는가게/, '모르는 카드의 내용은 보이지 않는다');
  assert.equal(await count(), n);
  assert.ok((await lee.get('/cards')).text.includes('마루택시, 1호'));
  const log = (await lab.sql(`SELECT detail FROM audit_events WHERE action = 'card.import' AND result = 'ok' ORDER BY id DESC LIMIT 1`))[0];
  assert.deepEqual(log.detail, { added: 0, same: 2, skipped: 1 });
});

test('거부: 한 줄이라도 틀리면 아무것도 넣지 않고, 카드번호 전체는 되돌려 보여 주지 않는다', async () => {
  const [moon, lee] = [await lab.as('moon'), await lab.as('lee')];
  const [n, on] = [await count(), await day(-1)];
  const good = `1111,B100,${on},가온식당,1000,`;
  for (const bad of [`1234567812345678,B101,${on},가온식당,1000,`, `1111,B101,2027-02-30,가온식당,1000,`, `1111,B101,${on},가온식당,10.5,`, `1111,B101,${on},가온식당,0,`, `1111,B101,${on},가온식당,-1000,`, `1111,B101,${on},가온식당`]) {
    const r = await importCsv(moon, [good, bad]);
    assert.equal(r.status, 400, bad);
    assert.match(main(r.text), /3/, '줄 번호');
    assert.doesNotMatch(r.text, /1234567812345678/);
  }
  assert.equal((await importCsv(moon, [good], '카드,번호')).status, 400);
  assert.equal(await count(), n);
  const dir = fs.readdirSync(lab.filesDir).length;
  await importCsv(moon, [good]);
  assert.equal(fs.readdirSync(lab.filesDir).length, dir, '올린 파일은 남기지 않는다');
  assert.equal((await lee.get('/cards/import')).status, 404);
  assert.equal((await lee.postFile('/cards/import', { name: 'a.csv', content: HEAD, type: 'text/csv' })).status, 404);
});

test('핵심: 청구하지 않은 결제가 취소되면 청구할 수 없고, 청구한 뒤 취소되면 승인할 수 없다', async () => {
  const [moon, lee, seo] = [await lab.as('moon'), await lab.as('lee'), await lab.as('seo')];
  const on = await day(-2);
  await importCsv(moon, [`1111,C1,${on},첫가게,10000,`, `1111,C2,${on},둘째가게,20000,`, `1111,C3,${on},셋째가게,30000,`]);
  const [a, b, c] = [await tx(id.lee, '첫가게'), await tx(id.lee, '둘째가게'), await tx(id.lee, '셋째가게')];
  const r = await claimTx(lee, b.id);
  await receipt(lee, r.location);
  const today = await day(0);
  const res = await importCsv(moon, [`1111,C11,${today},첫가게,-10000,C1`, `1111,C12,${today},둘째가게,-20000,C2`, `1111,C13,${today},셋째가게,-5000,C3`, `1111,C14,${today},없는가게,-700,ZZZ`]);
  assert.equal(result(res.text, 'added'), 3);
  assert.equal(await statusOf(lee, a.id), 'cancelled');
  assert.equal(await statusOf(lee, b.id), 'cancelled_claimed');
  assert.equal(await statusOf(lee, c.id), 'check', '부분 취소');
  assert.equal((await claimTx(lee, a.id)).status, 400);
  assert.equal((await claimTx(lee, c.id)).status, 400);
  const no = await approve(seo, r.location);
  assert.equal(no.status, 409);
  assert.match(main((await seo.get(r.location)).text), /승인 취소된 결제/);
  assert.equal((await doc(lab, docId(r.location))).status, 'in_progress');
  assert.equal((await reject(seo, r.location)).status, 302);
  assert.equal(await statusOf(lee, b.id), 'cancelled');
});

test('경계: CSV 의 따옴표와 줄바꿈을 읽고, 카드 없는 청구는 지금처럼 지급 대기가 된다', async () => {
  assert.deepEqual(parseCsv('a,"b,""c""\n줄",\r\n1,2,3\n'), [['a', 'b,"c"\n줄', ''], ['1', '2', '3']]);
  const [jung, park] = [await lab.as('jung'), await lab.as('park')];
  const { hidden } = await openForm(jung, EXP);
  const r = await submitWith(jung, hidden, EXP, { field_spent_on: await day(-1), field_amount: '7000', field_category: '교통', field_reason: '버스' });
  await receipt(jung, r.location);
  await approve(park, r.location);
  assert.equal((await claimOf(r.location)).status, 'payable');
});

test('거부: 결제 내역은 DB 에서도 바꿀 수 없고, 이어진 연결은 하나뿐이다', async () => {
  await assert.rejects(lab.sql('UPDATE card_transactions SET amount = amount + 1'));
  await assert.rejects(lab.sql('DELETE FROM card_transactions'));
  await assert.rejects(lab.sql('UPDATE card_claim_links SET active = true WHERE active = false'));
  await assert.rejects(lab.sql(`INSERT INTO cards(last4, user_id) VALUES ('1234567812345678', $1)`, [id.lee]));
});
