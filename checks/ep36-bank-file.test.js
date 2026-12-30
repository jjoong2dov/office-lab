// 36편 확인: 파일의 돈은 모두 어딘가에 있고, 같은 거래는 한 번만, 후보는 내지만 저절로 정하지 않는다.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startLab } from './helper.js';
import { main, hiddenFields } from './approvals-helper.js';
import { refs, day, idOf } from './orders-helper.js';

const HEAD = '거래일,거래번호,보낸이름,입금액,출금액,적요';
let lab, r, lee, yoon, choi, D1, D2;
before(async () => { lab = await startLab(); r = await refs(lab); [lee, yoon, choi] = await Promise.all(['lee', 'yoon', 'choi'].map((u) => lab.as(u))); D1 = await day(lab, -1); D2 = await day(lab, -2); });
after(async () => { await lab.stop(); });

const post = async (who, lines, head = HEAD) => { await who.get('/payments/import'); return who.postFile('/payments/import', { name: 'bank.csv', content: '\ufeff' + [head, ...lines].join('\n'), type: 'text/csv' }); };
const n = (html, k) => Number(html.match(new RegExp(`data-import="${k}"[^>]*>\\s*(\\d+)`))?.[1]);
const num = (html, name) => Number(html.match(new RegExp(`data-${name}="(-?\\d+)"`))?.[1]);
const upload = async (who, lines) => { const res = await post(who, lines); assert.equal(res.status, 302, main(res.text ?? '')); const html = (await who.get(res.location)).text; return { html, at: res.location, added: n(html, 'added'), same: n(html, 'same'), check: n(html, 'check'), out: n(html, 'out') }; };
const count = async (table = 'payments_in') => (await lab.sql(`SELECT count(*)::int AS n FROM ${table}`))[0].n;
const byName = async (name) => (await lab.sql('SELECT * , id::int AS id FROM payments_in WHERE payer_name = $1 ORDER BY payments_in.id DESC', [name]))[0];
const suggest = async (id) => Object.fromEntries([...(await choi.get(`/payments/${id}`)).text.matchAll(/<li[^>]*data-suggest="(\d+)"[^>]*>/g)].map((m) => [Number(m[1]), m[0].match(/data-why="([^"]*)"/)[1].split(' ').sort()]));
const setPartner = async (id, name) => { await choi.get(`/payments/${id}`); const res = await choi.post(`/payments/${id}/partner`, { partner: String(r.partner[name]) }); assert.equal(res.status, 302); };
const rowIds = (html) => [...html.matchAll(/<tr[^>]*data-row="(\d+)"/g)].map((m) => Number(m[1]));

test('핵심: 파일의 입금은 새로 넣음·이미 있음·확인 필요로 모두 나뉘고 합계가 같다', async () => {
  const start = await count();
  const a = await upload(choi, [`${D2},T-1,가람문구,320000,,`, `${D1},T-2,나래디자인,"154,000",,3월분`, `${D1},T-3,정하나,88000,,`, `${D1},,모르는사람,12300,,`, `${D1},T-9,전기료,,50000,`]);
  assert.deepEqual([a.added, a.same, a.check, a.out], [3, 0, 1, 1], '손으로 적은 320,000원과 같은 줄은 확인 필요');
  assert.equal(num(a.html, 'file-total'), 320000 + 154000 + 88000 + 12300);
  assert.equal(num(a.html, 'sum-total'), num(a.html, 'file-total'));
  assert.equal(await count(), start + 3);
  const [row] = rowIds(a.html);
  const mine = await byName('가람문구');
  await choi.get(a.at);
  assert.equal((await choi.post(`/payments/rows/${row}/same`, { payment: String((await byName('정하나')).id) })).status, 409, '내용이 다른 입금');
  assert.equal((await choi.post(`/payments/rows/${row}/same`, { payment: String(mine.id) })).status, 302);
  assert.equal((await choi.post(`/payments/rows/${row}/new`, {})).status, 409, '이미 정했다');
  assert.equal(await count(), start + 3);
});

test('핵심: 기간이 겹치는 다른 파일을 올려도 같은 거래는 한 번만 들어간다', async () => {
  const start = await count();
  const b = await upload(yoon, [`${D2},T-1,가람문구,320000,,`, `${D1},T-3,정하나,88000,,`, `${D1},T-4,나래디자인,7000,,`]);
  assert.deepEqual([b.added, b.same, b.check], [1, 2, 0]);
  assert.equal(num(b.html, 'sum-total'), 415000);
  assert.equal(await count(), start + 1);
  assert.equal((await post(yoon, [`${D2},T-1,가람문구,320000,,`, `${D1},T-3,정하나,88000,,`, `${D1},T-4,나래디자인,7000,,`])).status, 409, '똑같은 파일');
  const c = await upload(yoon, [`${D1},T-4,나래디자인,7001,,`]);
  assert.deepEqual([c.added, c.same, n(c.html, 'differs')], [0, 1, 1]);
  assert.equal((await lab.sql(`SELECT amount::int AS a FROM payments_in WHERE amount IN (7000, 7001)`)).length, 1);
});

test('핵심: 겹치는 파일을 동시에 올려도 하나만 들어간다', async () => {
  const start = await count();
  await Promise.all([choi.get('/payments/import'), yoon.get('/payments/import')]);
  const res = await Promise.all([post(choi, [`${D1},T-50,동시,1000,,`, `${D1},T-51,동시둘,2000,,`]), post(yoon, [`${D1},T-51,동시둘,2000,,`, `${D1},T-50,동시,1000,,`, `${D1},T-52,동시셋,3000,,`])]);
  assert.deepEqual(res.map((x) => x.status), [302, 302]);
  assert.equal(await count(), start + 3);
});

test('핵심: 거래번호 없이 똑같은 줄은 지우지도 넣지도 않고 사람에게 묻는다', async () => {
  const start = await count();
  const a = await upload(choi, [`${D1},,모르는사람,12300,,`, `${D1},T-60,새사람,100,,`]);
  assert.deepEqual([a.added, a.check], [1, 1]);
  assert.equal(await count(), start + 1);
  assert.equal(num(a.html, 'sum-total'), 12400);
  const [row] = rowIds(a.html);
  await Promise.all([choi.get(a.at), yoon.get(a.at)]);
  const res = await Promise.all([choi.post(`/payments/rows/${row}/new`, {}), yoon.post(`/payments/rows/${row}/new`, {})]);
  assert.deepEqual(res.map((x) => x.status).sort(), [302, 409]);
  assert.equal(await count(), start + 2, '두 번 보낸 돈');
});

test('핵심: 후보와 근거를 보이지만 거래처를 저절로 정하지 않는다', async () => {
  const [G, N] = [r.partner['가람문구'], r.partner['나래디자인']];
  await upload(choi, [`${D1},T-70,(주) 나래 디자인,500,,`, `${D1},T-71,정하나,601,,`, `${D1},T-72,아무개,330000,,`]);
  const [a, b, c] = [await byName('(주) 나래 디자인'), (await lab.sql('SELECT id::int AS id FROM payments_in WHERE amount = 601'))[0], await byName('아무개')];
  assert.deepEqual([a.partner_id, c.partner_id], [null, null]);
  assert.deepEqual(await suggest(a.id), { [N]: ['name'] });
  assert.deepEqual(await suggest(b.id), {}, '아직 정한 적이 없다');
  assert.deepEqual(await suggest(c.id), { [G]: ['amount'] });
  await setPartner((await lab.sql('SELECT id::int AS id FROM payments_in WHERE amount = 88000'))[0].id, '나래디자인');
  assert.deepEqual(await suggest(b.id), { [N]: ['remembered'] });
  assert.equal((await lab.sql('SELECT count(*)::int AS n FROM due_settlements'))[0].n, 0);
});

test('경계: 한 줄이라도 틀리면 아무것도 넣지 않고 줄 번호를 알린다', async () => {
  const start = [await count(), await count('bank_rows'), await count('bank_imports')];
  const good = `${D1},T-80,정상,100,,`;
  for (const bad of [`${D1},T-81,이름`, `2027-02-30,T-81,이름,100,,`, `${await day(lab, 1)},T-81,이름,100,,`, `${D1},T-81,이름,1.5,,`, `${D1},T-81,이름,0,,`, `${D1},T-81,이름,-5,,`, `${D1},T-81,이름,100,100,`, `${D1},T-81,이름,,,`, `${D1},T-81,,100,,`, `${D1},T-80,또,100,,`]) {
    const res = await post(choi, [good, bad]);
    assert.equal(res.status, 400, bad);
    assert.match(main(res.text), /3/, '줄 번호');
  }
  assert.equal((await post(choi, [good], '날짜,이름,금액')).status, 400);
  assert.deepEqual([await count(), await count('bank_rows'), await count('bank_imports')], start);
});

test('권한과 DB: 경영지원팀만 올리고, 줄은 다시 바뀌지 않는다', async () => {
  assert.equal((await lee.get('/payments/import')).status, 403);
  assert.equal((await post(lee, [`${D1},T-90,x,1,,`])).status, 403);
  for (const q of ['DELETE FROM bank_rows', 'UPDATE bank_rows SET payment_id = NULL WHERE payment_id IS NOT NULL', 'UPDATE bank_rows SET amount = 1']) await assert.rejects(lab.sql(q), undefined, q);
  const rows = await lab.sql(`SELECT detail::text AS d FROM audit_events WHERE action LIKE 'bank.%'`);
  assert.ok(rows.length > 4);
  for (const x of rows) assert.doesNotMatch(x.d, /정하나|나래|88000/);
});
