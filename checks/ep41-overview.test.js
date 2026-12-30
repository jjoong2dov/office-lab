// 41편 확인: 칸의 숫자는 눌러 들어간 목록의 합과 같고, 앞 편들의 화면과도 같다. 못 보는 칸은 아예 없다.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startLab } from './helper.js';
import { main, hiddenFields } from './approvals-helper.js';
import { refs, day, idOf, order, ship } from './orders-helper.js';

const KEYS = ['sales', 'margin', 'loss', 'received', 'receivable', 'late', 'credit', 'unlinked', 'payable', 'paid'];
const PERIOD = ['sales', 'margin', 'loss', 'received', 'paid'];
let lab, r, lee, moon, yoon, choi, jung, G;
const num = (html, name) => { const m = html.match(new RegExp(`data-${name}="(-?\\d+)"`)); return m ? Number(m[1]) : undefined; };
const tags = (html, attr) => [...html.matchAll(new RegExp(`<tr[^>]*data-${attr}[^>]*>`, 'g'))].map((m) => m[0]);
const cards = async (who) => Object.fromEntries([...(await who.get('/overview')).text.matchAll(/<a[^>]*data-card="(\w+)"[^>]*>/g)].map((m) => [m[1], num(m[0], 'amount')]));
const sum = (list) => list.reduce((n, t) => n + num(t, 'amount'), 0);
const pay = async (amount, partner, on = 0) => {
  const hidden = hiddenFields((await choi.get('/payments/new')).text);
  const res = await choi.post('/payments', { ...hidden, payer_name: '보낸이', partner: partner ? String(partner) : '', paid_on: await day(lab, on), amount: String(amount), memo: '' });
  assert.equal(res.status, 302); return idOf(res.location);
};
const bill = async (no, supply) => {
  const D = r.partner['다온종이'];
  const hidden = hiddenFields((await choi.get(`/bills/new?partner=${D}`)).text);
  const res = await choi.post('/bills', { ...hidden, partner: String(D), bill_no: no, billed_on: await day(lab, 0), supply: String(supply), tax: String(supply / 10), due_on: await day(lab, 20), memo: '' });
  assert.equal(res.status, 302); const id = idOf(res.location);
  await choi.get(`/bills/${id}`); assert.equal((await choi.post(`/bills/${id}/accept`, { note: '먼저 받은 물건' })).status, 302);
  return id;
};

before(async () => {
  lab = await startLab(); r = await refs(lab); G = r.partner['가람문구'];
  [lee, moon, yoon, choi, jung] = await Promise.all(['lee', 'moon', 'yoon', 'choi', 'jung'].map((u) => lab.as(u)));
  const o = idOf((await order(lab, lee, '가람문구', [['PEN-BK', 10, 700]])).location);
  await ship(lab, moon, o, { 'PEN-BK': 10 });
  const s = (await lab.sql('SELECT max(id)::int AS id FROM shipments'))[0].id;
  await choi.get('/sales'); assert.equal((await choi.post('/sales', { shipment: String(s) })).status, 302);
  await pay(5000, G); await pay(1234, null);
  const id = await bill('OV-1', 100000);
  await choi.get(`/bills/${id}`);
  const hidden = hiddenFields((await choi.get(`/bills/${id}`)).text);
  assert.equal((await choi.post(`/bills/${id}/payments`, { ...hidden, amount: '30000' })).status, 302);
  const p = (await lab.sql('SELECT max(id)::int AS id FROM payments_out'))[0].id;
  assert.equal((await choi.post(`/bills/payments/${p}/done`, { sent_on: await day(lab, 0), bank_ref: 'R-9' })).status, 302);
});
after(async () => { await lab.stop(); });

test('핵심: 칸의 숫자는 거래처 목록의 합, 한 건 목록의 합과 같다', async () => {
  const all = await cards(yoon);
  assert.deepEqual(Object.keys(all).sort(), [...KEYS].sort());
  for (const key of KEYS) {
    const html = (await yoon.get(`/overview/${key}`)).text;
    const rows = tags(html, 'partner=');
    assert.equal(num(html, 'total'), all[key], key);
    assert.equal(sum(rows), all[key], `${key} 거래처 합`);
    for (const row of rows) {
      const one = (await yoon.get(`/overview/${key}?partner=${num(row, 'partner')}`)).text;
      assert.equal(sum(tags(one, 'item')), num(row, 'amount'), `${key} 한 건 합`);
      assert.equal(num(one, 'total'), num(row, 'amount'));
    }
  }
});

test('핵심: 앞 편들의 화면과 같은 숫자다', async () => {
  const all = await cards(yoon);
  const dues = (await yoon.get('/dues')).text, margins = (await yoon.get(`/margins?month=${(await day(lab, 0)).slice(0, 7)}`)).text;
  assert.equal(all.receivable, num(dues, 'total-balance'));
  assert.equal(all.late, num(dues, 'total-late'));
  assert.equal(all.credit, num(dues, 'total-credit'));
  assert.equal(all.unlinked, num((await yoon.get('/payments')).text, 'total-left'));
  assert.equal(all.payable, num((await yoon.get('/bills')).text, 'total-left'));
  assert.equal(all.margin, num(margins, 'margin'));
  assert.equal(all.loss, num(margins, 'loss'));
  assert.equal(all.paid, 30000);
  assert.ok(all.unlinked >= 6234 && all.receivable > 0 && all.payable > 0);
});

test('핵심: 한 건까지 누르면 그 화면으로 간다', async () => {
  for (const [key, partner, to] of [['receivable', G, /href="\/dues\/\d+"/], ['payable', r.partner['다온종이'], /href="\/bills\/\d+"/], ['unlinked', 0, /href="\/payments\/\d+"/], ['margin', G, /href="\/margins\/\d+"/]]) {
    const html = main((await yoon.get(`/overview/${key}?partner=${partner}`)).text) && (await yoon.get(`/overview/${key}?partner=${partner}`)).text;
    const link = html.match(to)?.[0];
    assert.ok(link, key);
    assert.equal((await yoon.get(link.slice(6, -1))).status, 200);
  }
  assert.match((await yoon.get('/overview/unlinked')).text, /모르는 돈/);
});

test('핵심: 못 보는 칸은 빈칸도 아니고 아예 없다', async () => {
  const mine = await cards(lee);
  assert.ok('receivable' in mine && 'sales' in mine);
  for (const key of ['margin', 'loss', 'payable', 'paid']) { assert.ok(!(key in mine), key); assert.equal((await lee.get(`/overview/${key}`)).status, 403, key); }
  assert.doesNotMatch(main((await lee.get('/overview')).text), /판매차익|줄 돈/);
  const cho = await cards(choi);
  assert.ok('payable' in cho && !('margin' in cho));
  assert.equal((await jung.get('/overview')).status, 403);
  assert.equal((await yoon.get('/overview/nope')).status, 404);
});

test('경계: 기간 숫자와 오늘 숫자를 나눠 적고, 지난달 것은 기간 칸에 안 들어간다', async () => {
  const html = (await yoon.get('/overview')).text;
  for (const m of html.matchAll(/<a[^>]*data-card="(\w+)"[^>]*>/g)) assert.equal(m[0].match(/data-kind="(\w+)"/)[1], PERIOD.includes(m[1]) ? 'period' : 'asof', m[1]);
  assert.match(main(html), /부가세 뺌/); assert.match(main(html), /부가세 넣음/); assert.match(main(html), /통장 잔액/);
  const start = await cards(yoon);
  await pay(7777, G, -40);
  const next = await cards(yoon);
  assert.equal(next.received, start.received);
  assert.equal(next.unlinked, start.unlinked + 7777);
});
