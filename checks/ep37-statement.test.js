// 37편 확인: 잔액표는 줄을 더한 값과 같고, 확정한 표는 안 바뀌며, 다른 줄만 골라 준다. 약속은 날짜와 들어온 돈으로 센다.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startLab } from './helper.js';
import { main, hiddenFields } from './approvals-helper.js';
import { refs, day, idOf, order, ship } from './orders-helper.js';
import { matchLines } from '../src/statement-match.js';

let lab, r, lee, moon, yoon, choi, seo, jung, G, N;
before(async () => {
  lab = await startLab(); r = await refs(lab); [G, N] = [r.partner['가람문구'], r.partner['나래디자인']];
  [lee, moon, yoon, choi, seo, jung] = await Promise.all(['lee', 'moon', 'yoon', 'choi', 'seo', 'jung'].map((u) => lab.as(u)));
});
after(async () => { await lab.stop(); });

const num = (html, name) => Number(html.match(new RegExp(`data-${name}="(-?\\d+)"`))?.[1]);
const rows = (html, attr) => [...html.matchAll(new RegExp(`<tr[^>]*data-${attr}[^>]*>`, 'g'))].map((m) => ({ amount: num(m[0], 'amount'), running: num(m[0], 'running') }));
const range = async (a = -60, b = 0) => `from=${await day(lab, a)}&to=${await day(lab, b)}`;
const statement = async (p, q) => (await lee.get(`/partners/${p}/statement?${q ?? await range()}`)).text;
const pay = async (partner, amount, on = 0, name = '입금자') => {
  const hidden = hiddenFields((await choi.get('/payments/new')).text);
  const res = await choi.post('/payments', { ...hidden, payer_name: name, partner: String(partner), paid_on: await day(lab, on), amount: String(amount), memo: '' });
  assert.equal(res.status, 302); return idOf(res.location);
};
const sell = async (partner, qty, price) => {
  const o = idOf((await order(lab, lee, partner, [['PEN-BK', qty, price]])).location);
  await ship(lab, moon, o, { 'PEN-BK': qty });
  const id = (await lab.sql('SELECT max(id)::int AS id FROM shipments'))[0].id;
  await yoon.get('/sales'); assert.equal((await yoon.post('/sales', { shipment: String(id) })).status, 302);
  return id;
};
const takeBack = async (id, qty) => { const hidden = hiddenFields((await moon.get(`/shipments/${id}/return`)).text); assert.equal((await moon.post(`/shipments/${id}/returns`, { ...hidden, on: await day(lab, 0), reason: '색이 다름', qty_1: String(qty) })).status, 302); };
const contact = async (who, p, f = {}) => { await who.get(`/partners/${p}/contacts`); return who.post(`/partners/${p}/contacts`, { contacted_on: await day(lab, 0), method: 'phone', note: '담당자와 통화', promise_on: '', promise_amount: '', ...f }); };
const promise = async (p) => (await lee.get(`/partners/${p}/contacts`)).text.match(/data-promise="(\w+)"/)?.[1];
const alerted = async (who, p) => (await who.get('/notifications')).text.includes(`data-late-promise="${p}"`);
const freeze = async (who, p, from, to) => { await who.get(`/partners/${p}/statement`); return who.post(`/partners/${p}/statements`, { from, to }); };

test('핵심: 시작 전 잔액 + 오간 것 = 기준일의 잔액', async () => {
  const s = await sell('가람문구', 10, 2000);
  await takeBack(s, 3);
  await pay(G, 5000);
  const html = await statement(G);
  const lines = rows(html, 'line');
  assert.equal(num(html, 'opening'), 0);
  assert.deepEqual(lines.map((l) => l.amount).sort((a, b) => a - b), [-320000, -6600, -5000, 22000, 330000]);
  let run = 0;
  for (const l of lines) { run += l.amount; assert.equal(l.running, run); }
  assert.equal(num(html, 'closing'), run);
  const later = await statement(G, await range(-1, 0));
  assert.equal(num(later, 'opening'), 10000, '330,000 - 320,000');
  assert.equal(num(later, 'closing'), run);
  const csv = (await lee.get(`/partners/${G}/statement.csv?${await range()}`)).text;
  assert.match(csv, /-6600/);
  assert.match(main(html), /법적인 확인서가 아/);
});

test('핵심: 확정한 표는 그대로이고, 다시 확정하면 새 버전이다', async () => {
  const [from, to] = [await day(lab, -60), await day(lab, 0)];
  const a = await freeze(yoon, N, from, to);
  assert.equal(a.status, 302);
  const first = (await lee.get(a.location)).text;
  assert.doesNotMatch(first, /data-changed="true"/);
  await pay(N, 1234, -1);
  const again = (await lee.get(a.location)).text;
  assert.equal(num(again, 'closing'), num(first, 'closing'));
  assert.match(again, /data-changed="true"/);
  const res = await Promise.all([freeze(yoon, N, from, to), freeze(choi, N, from, to)]);
  assert.deepEqual(res.map((x) => x.status), [302, 302]);
  assert.deepEqual((await lab.sql('SELECT version FROM partner_statements WHERE partner_id = $1 ORDER BY version', [N])).map((x) => x.version), [1, 2, 3]);
  assert.equal(num((await lee.get(res[0].location)).text, 'closing'), num(first, 'closing') - 1234);
});

test('핵심: 짝짓기는 한 줄을 한 번만 쓰고, 날짜가 가까운 것부터 잇는다', () => {
  const l = (on, amount, label = '') => ({ on, amount, label });
  const a = matchLines([l('2027-03-01', 100), l('2027-03-03', 100), l('2027-03-05', -30)], [l('2027-03-03', 100), l('2027-03-05', 30), l('2027-03-09', 100)]);
  assert.equal(a.pairs.length, 1);
  assert.deepEqual(a.oursOnly.map((x) => [x.on, x.amount]), [['2027-03-01', 100], ['2027-03-05', -30]]);
  assert.deepEqual(a.theirsOnly.map((x) => [x.on, x.amount]), [['2027-03-05', 30], ['2027-03-09', 100]]);
  assert.equal(matchLines([l('2027-02-27', 5)], [l('2027-03-02', 5)]).pairs.length, 1, '3일 뒤');
  assert.equal(matchLines([l('2027-02-27', 5)], [l('2027-03-03', 5)]).pairs.length, 0, '4일 뒤');
});

test('핵심: 상대 표에 빠진 반품 한 줄을 찾아 준다', async () => {
  const from = await day(lab, -60), to = await day(lab, 0), d = await day(lab, 0);
  const send = async (lines, head = '날짜,내용,금액') => { await lee.get(`/partners/${G}/statement`); return lee.postFile(`/partners/${G}/statement/compare`, { name: 'partner.csv', content: '\ufeff' + [head, ...lines].join('\n'), type: 'text/csv' }, { from, to }); };
  const good = [`${await day(lab, -45)},이월,330000`, `${await day(lab, -2)},송금,-320000`, `${d},볼펜,22000`, `${d},송금,"-5,000"`];
  const res = await send(good);
  assert.equal(res.status, 200);
  assert.equal(num(res.text, 'matched'), 4);
  assert.deepEqual(rows(res.text, 'ours-only').map((x) => x.amount), [-6600]);
  assert.deepEqual(rows(res.text, 'theirs-only'), []);
  assert.deepEqual(rows((await send([...good, `${d},모르는 것,777`])).text, 'theirs-only').map((x) => x.amount), [777]);
  for (const bad of [`${d},x`, '2027-02-30,x,1', `${d},x,1.5`]) { const b = await send([good[0], bad]); assert.equal(b.status, 400, bad); assert.match(main(b.text), /3/); }
  assert.equal((await send(good, 'a,b,c')).status, 400);
});

test('핵심: 약속은 들어온 돈으로 지켰는지 센다. 받을 날은 그대로다', async () => {
  const due = async () => (await lab.sql(`SELECT string_agg(due_on::text, ',' ORDER BY id) AS d FROM dues WHERE partner_id = $1`, [N]))[0].d;
  const start = await due();
  assert.equal((await contact(lee, N, { contacted_on: await day(lab, -4), promise_on: await day(lab, 0), promise_amount: '50000' })).status, 302);
  assert.equal(await promise(N), 'waiting', '약속한 날 당일');
  await pay(N, 100000, -5);
  assert.equal(await promise(N), 'waiting', '연락하기 전에 들어온 돈은 세지 않는다');
  await pay(N, 50000 - 1234 - 1, 0);
  assert.equal(await promise(N), 'waiting', '1원 모자란다 (앞에서 들어온 1,234원을 더해)');
  await pay(N, 1, 0);
  assert.equal(await promise(N), 'kept');
  assert.equal(await due(), start);
});

test('경계: 약속한 날에서 3일까지는 조용하고, 4일째부터 팀장에게 보인다', async () => {
  const c = async (n) => { assert.equal((await contact(lee, G, { contacted_on: await day(lab, 0), promise_on: await day(lab, 0), promise_amount: '900000' })).status, 302); await lab.sql('ALTER TABLE partner_contacts DISABLE TRIGGER USER'); await lab.sql('UPDATE partner_contacts SET contacted_on = contacted_on - 10, promise_on = promise_on - $1::int WHERE id = (SELECT max(id) FROM partner_contacts)', [n]); await lab.sql('ALTER TABLE partner_contacts ENABLE TRIGGER USER'); };
  await c(3);
  assert.equal(await promise(G), 'late');
  assert.deepEqual([await alerted(seo, G), await alerted(yoon, G)], [false, false]);
  await c(4);
  assert.deepEqual([await alerted(seo, G), await alerted(yoon, G), await alerted(lee, G), await alerted(choi, G)], [true, true, false, false]);
  await contact(lee, G, { promise_on: await day(lab, 5), promise_amount: '900000' });
  assert.equal(await alerted(seo, G), false, '새로 약속하면 빠진다');
  await c(4);
  await pay(G, 900000);
  assert.equal(await promise(G), 'kept');
  assert.equal(await alerted(seo, G), false, '돈이 들어오면 빠진다');
});

test('경계: 날짜와 약속의 모양', async () => {
  for (const f of [{ contacted_on: await day(lab, 1) }, { method: 'sms' }, { note: ' ' }, { promise_on: await day(lab, 3) }, { promise_amount: '1000' }, { promise_on: await day(lab, -1), promise_amount: '1000' }, { promise_on: await day(lab, 3), promise_amount: '0' }]) assert.equal((await contact(lee, G, f)).status, 400, JSON.stringify(f));
  for (const q of [await range(0, -1), await range(0, 1), 'from=abc&to=abc']) assert.equal((await lee.get(`/partners/${G}/statement?${q}`)).status, 400, q);
  assert.equal((await lee.get('/partners/999999/statement')).status, 404);
});

test('권한과 DB: 확정은 경영지원팀, 개발팀은 못 본다', async () => {
  assert.equal((await freeze(lee, G, await day(lab, -1), await day(lab, 0))).status, 403);
  assert.equal((await jung.get(`/partners/${G}/statement`)).status, 403);
  assert.equal((await jung.get(`/partners/${G}/contacts`)).status, 403);
  for (const q of ['UPDATE partner_statements SET closing = 0', 'DELETE FROM partner_contacts']) await assert.rejects(lab.sql(q), undefined, q);
  const rows2 = await lab.sql(`SELECT detail::text AS d FROM audit_events WHERE action IN ('statement.create', 'contact.create')`);
  assert.ok(rows2.length > 4);
  for (const x of rows2) assert.doesNotMatch(x.d, /통화|900000/);
});
