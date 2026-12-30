// 38편 확인: 받은 것과 명세서가 다르면 멈추고, 남은 만큼만 나가고, 큰돈은 다른 사람이 본다. 승인은 이체가 아니다.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startLab } from './helper.js';
import { main, hiddenFields } from './approvals-helper.js';
import { HQ, refs, day, idOf } from './orders-helper.js';

let lab, r, lee, moon, yoon, choi, D, PO;
before(async () => {
  lab = await startLab(); r = await refs(lab); D = r.partner['다온종이'];
  [lee, moon, yoon, choi] = await Promise.all(['lee', 'moon', 'yoon', 'choi'].map((u) => lab.as(u)));
  PO = (await lab.sql('SELECT id::int AS id FROM purchase_orders ORDER BY id LIMIT 1'))[0].id;
});
after(async () => { await lab.stop(); });

const num = (html, name) => Number(html.match(new RegExp(`data-${name}="(-?\\d+)"`))?.[1]);
const receive = async (qty, damaged = 0) => {
  const hidden = hiddenFields((await moon.get(`/purchases/${PO}`)).text);
  const res = await moon.post(`/purchases/${PO}/receipts`, { ...hidden, warehouse: String(r.wh[HQ]), on: await day(lab, 0), qty: String(qty), damaged: String(damaged), note: damaged ? '모서리가 젖음' : '' });
  assert.equal(res.status, 302);
  return (await lab.sql('SELECT max(id)::int AS id FROM receipts'))[0].id;
};
const bill = async (who, no, supply, receipts, f = {}) => {
  const hidden = hiddenFields((await who.get(`/bills/new?partner=${D}`)).text);
  const body = new URLSearchParams([...Object.entries({ _csrf: who.csrf, ...hidden, partner: String(D), bill_no: no, billed_on: await day(lab, 0), supply: String(supply), tax: String(Math.floor(supply / 10)), due_on: await day(lab, 20), memo: '', ...f }), ...receipts.map((x) => ['receipt', String(x)])]);
  const res = await fetch(`${lab.base}/bills`, { method: 'POST', body, redirect: 'manual', headers: { cookie: who.cookie, 'content-type': 'application/x-www-form-urlencoded' } });
  return { status: res.status, text: await res.text(), location: res.headers.get('location') };
};
const made = async (...a) => { const res = await bill(choi, ...a); assert.equal(res.status, 302, main(res.text)); return idOf(res.location); };
const view = async (id) => (await choi.get(`/bills/${id}`)).text;
const act = async (who, id, what, f) => { const hidden = hiddenFields((await who.get(`/bills/${id}`)).text); return who.post(`/bills/${id}/${what}`, { ...hidden, ...f }); };
const ask = (id, amount, who = choi) => act(who, id, 'payments', { amount: String(amount) });
const last = async () => (await lab.sql('SELECT *, id::int AS id FROM payments_out ORDER BY payments_out.id DESC LIMIT 1'))[0];
const step = async (who, p, what, f = {}) => { await who.get('/bills'); return who.post(`/bills/payments/${p}/${what}`, f); };
const done = async (p, f = {}) => step(choi, p, 'done', { sent_on: await day(lab, 0), bank_ref: 'R-1', ...f });
let big, small;

test('핵심: 60상자를 받았는데 63상자 값이 적혀 있으면 지급을 요청할 수 없다', async () => {
  const rc = await receive(60, 3);
  big = await made('A-100', 63 * 15000, [rc]);
  const html = await view(big);
  assert.deepEqual([num(html, 'expected'), num(html, 'supply'), num(html, 'gap'), num(html, 'payable')], [900000, 945000, 45000, 1039500]);
  assert.equal((await ask(big, 1000)).status, 409);
  assert.equal((await act(choi, big, 'reduce', { amount: '49500', note: ' ' })).status, 400);
  assert.equal((await act(choi, big, 'reduce', { amount: '49500', note: '젖은 3상자는 빼기로 전화로 합의' })).status, 302);
  assert.equal(num(await view(big), 'payable'), 990000);
  assert.match(main(html), /저절로 줄지 않|저절로 없어지지 않/);
});

test('핵심: 남은 금액보다 많이 요청하지 못한다. 동시에 해도 마찬가지다', async () => {
  assert.equal((await ask(big, 990001)).status, 409);
  assert.equal((await ask(big, 600000)).status, 302);
  assert.equal((await last()).status, 'approved', '100만 원보다 작으면 요청과 함께 승인');
  await Promise.all([choi.get(`/bills/${big}`), choi.get(`/bills/${big}`)]);
  const res = await Promise.all([ask(big, 390000), ask(big, 390000)]);
  assert.deepEqual(res.map((x) => x.status).sort(), [302, 409]);
  assert.equal(num(await view(big), 'left'), 0);
});

test('핵심: 승인은 이체가 아니다. 보낸 날과 확인 번호를 적어야 완료다', async () => {
  const p = await last();
  assert.equal((await done(p.id, { bank_ref: ' ' })).status, 400);
  assert.equal((await done(p.id, { sent_on: await day(lab, 1) })).status, 400);
  assert.equal((await last()).status, 'approved');
  assert.equal((await done(p.id)).status, 302);
  assert.equal((await done(p.id)).status, 409);
  assert.equal((await step(choi, p.id, 'stop', { reason: '잘못 보냄' })).status, 409, '완료한 뒤에는 못 그만둔다');
});

test('핵심: 같은 명세서가 또 오면 지급 이력과 남은 금액을 보여 준다', async () => {
  const n = async () => (await lab.sql('SELECT count(*)::int AS n FROM vendor_bills'))[0].n;
  const start = await n();
  for (const no of ['A-100', 'a100', ' A 100 ']) {
    const res = await bill(choi, no, 945000, []);
    assert.equal(res.status, 409, no);
    assert.ok(res.text.includes(`/bills/${big}`));
    assert.equal(num(res.text, 'left'), 0);
  }
  assert.equal(await n(), start);
});

test('핵심: 합쳐서 100만 원이 되면 요청한 사람이 아닌 승인 담당이 봐야 한다', async () => {
  const id = await made('B-1', 1500000, [], {});
  assert.equal((await ask(id, 1000)).status, 409, '입고와 견주면 차이가 있다');
  assert.equal((await act(choi, id, 'accept', { note: '지난달에 먼저 받은 물건' })).status, 302);
  assert.equal((await ask(id, 600000)).status, 302);
  assert.equal((await last()).status, 'approved');
  assert.equal((await ask(id, 400000)).status, 302);
  const p = await last();
  assert.equal(p.status, 'requested', '나눠도 합쳐서 본다');
  assert.equal((await done(p.id)).status, 409);
  assert.equal((await step(choi, p.id, 'approve')).status, 403);
  assert.equal((await step(yoon, p.id, 'approve')).status, 302);
  assert.equal((await done(p.id)).status, 302);
  assert.equal(num(await view(id), 'left'), 650000);
});

test('경계: 그만두면 남은 금액이 되살아나고, 한 입고는 명세서 하나에만 들어간다', async () => {
  const rc = await receive(10);
  small = await made('C-1', 150000, [rc]);
  assert.equal((await ask(small, 165000)).status, 302);
  const p = await last();
  assert.equal((await step(choi, p.id, 'stop', { reason: '' })).status, 400);
  assert.equal((await step(choi, p.id, 'stop', { reason: '계좌 확인 중' })).status, 302);
  assert.equal(num(await view(small), 'left'), 165000);
  assert.equal((await done(p.id)).status, 409);
  assert.equal((await bill(choi, 'C-2', 150000, [rc])).status, 409);
  await moon.get(`/purchases/${PO}`);
  assert.equal((await moon.post(`/receipts/${rc}/cancel`, { reason: '잘못 적음' })).status, 409, '명세서에 들어간 입고');
  assert.equal((await act(choi, small, 'reduce', { amount: '165001', note: 'x' })).status, 409);
});

test('경계: 명세서의 금액·날짜·거래처', async () => {
  for (const f of [{ supply: '0' }, { supply: '1.5' }, { tax: '-1' }, { bill_no: ' ' }, { bill_no: '-' }, { billed_on: await day(lab, 1) }, { due_on: await day(lab, -1) }, { partner: String(r.partner['가람문구']) }]) assert.equal((await bill(choi, 'Z-1', 1000, [], f)).status, 400, JSON.stringify(f));
  assert.equal((await bill(choi, 'Z-2', 1000, [999999])).status, 400);
  const twin = await bill(choi, 'C-9', 150000, []);
  assert.equal(twin.status, 302);
  assert.match(main((await choi.get(twin.location)).text), /비슷한 명세서/);
});

test('권한: 원가를 봐도 지급은 못 하고, 지급 담당이어도 원가는 못 본다', async () => {
  assert.equal((await bill(yoon, 'Y-1', 1000, [])).status, 403);
  assert.equal((await yoon.get('/bills')).status, 200);
  for (const who of [lee, moon]) assert.equal((await who.get('/bills')).status, 403);
  assert.doesNotMatch((await choi.get('/prices')).text, /15,200/);
});

test('DB와 기록: 남은 금액을 넘기지 못하고, 금액은 바뀌지 않는다', async () => {
  const [{ id: u }] = await lab.sql(`SELECT id FROM users WHERE username = 'choi'`);
  await assert.rejects(lab.sql(`INSERT INTO payments_out(bill_id, amount, status, requested_by, requested_at, submit_key) VALUES ($1, 165001, 'requested', $2, now(), gen_random_uuid())`, [small, u]));
  for (const q of ['UPDATE payments_out SET amount = 1', 'DELETE FROM vendor_bills', 'UPDATE vendor_bills SET total = 1']) await assert.rejects(lab.sql(q), undefined, q);
  const rows = await lab.sql(`SELECT detail::text AS d FROM audit_events WHERE action LIKE 'bill.%' OR action LIKE 'payout.%'`);
  assert.ok(rows.length > 10);
  for (const x of rows) assert.doesNotMatch(x.d, /A-100|합의|945000|R-1/);
});
