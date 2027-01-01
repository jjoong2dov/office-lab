// 93편 확인: 들어올 날이 바뀌면 기다리는 주문의 상태가 바뀌고, 연락한 것이 다시 풀린다.
import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { startLab } from './helper.js';
import { main, ids, hiddenFields } from './approvals-helper.js';
import { day, order, idOf, refs } from './orders-helper.js';

const row = async (sql, p) => (await lab.sql(sql, p))[0];
const has = (html, ...want) => (html.match(/<\w+[^>]*>/g) ?? []).some((t) => want.every((w) => t.includes(w)));
let lab, id, R, kim, lee, moon, A, PO;
const link = async (o, promised, who = moon) => { const h = hiddenFields((await who.get(`/arrivals/${PO}`)).text); return who.post(`/arrivals/${PO}/waits`, { ...h, order_id: String(o), promised_on: promised }); };
const due = async (on, reason = '', who = moon) => { await who.get(`/arrivals/${PO}`); const last = await row('SELECT id FROM po_dates WHERE purchase_order_id = $1 ORDER BY id DESC LIMIT 1', [PO]); return who.post(`/arrivals/${PO}/dates`, { last_id: last ? String(last.id) : '', due_on: on, reason }); };
const w = (n) => row('SELECT * FROM po_waits WHERE id = $1', [n]);
const wait = async (o) => (await row('SELECT id::int AS id FROM po_waits WHERE order_id = $1 AND unlinked_at IS NULL', [o]))?.id;
const act = async (who, n, what, f = {}) => { await who.get('/arrivals'); return who.post(`/arrivals/waits/${n}/${what}`, { rev: String((await w(n)).rev), ...f }); };
const line = async (n, who = lee) => main((await who.get('/arrivals')).text).match(new RegExp(`<tr[^>]*data-wait="${n}"[^>]*>`))?.[0] ?? '';
const mk = async (code = 'PAPER-A4', partner = '가람문구') => idOf((await order(lab, lee, partner, [[code, 5, 9000]])).location);

beforeEach(async () => { lab = await startLab(); id = await ids(lab); R = await refs(lab); A = await import('../src/arrivals.js'); [kim, lee, moon] = await Promise.all(['kim', 'lee', 'moon'].map((u) => lab.as(u))); PO = (await row(`SELECT p.id::int AS id FROM purchase_orders p JOIN items i ON i.id = p.item_id WHERE i.code = 'PAPER-A4' AND p.status = 'open' ORDER BY p.id LIMIT 1`)).id; });

test('핵심: 들어온 다음 날 보낼 수 있는 것으로 센다', () => {
  assert.equal(A.waitState({ due_on: '2027-03-08', promised_on: '2027-03-09' }), 'ok'); assert.equal(A.waitState({ due_on: '2027-03-09', promised_on: '2027-03-09' }), 'late'); assert.equal(A.waitState({ due_on: '2027-02-28', promised_on: '2027-03-01' }), 'ok'); assert.equal(A.waitState({ due_on: null, promised_on: '2027-03-09' }), 'unknown'); assert.equal(A.waitState({ due_on: '2027-03-05', promised_on: '2027-03-09' }, '2027-03-05'), 'ok'); assert.equal(A.waitState({ due_on: '2027-03-05', promised_on: '2027-03-09' }, '2027-03-06'), 'unknown', '지났는데 안 들어왔다');
});

test('핵심: 날이 미뤄지면 넘길 것 같은 주문이 되고, 앞에 적은 날은 남는다', async () => {
  const o = await mk(); assert.equal((await link(o, await day(lab, 7))).status, 302); const n = await wait(o); assert.match(await line(n), /data-state="unknown"/); assert.equal((await due(await day(lab, 4))).status, 302); assert.match(await line(n), /data-state="ok"/); assert.equal((await due(await day(lab, 8))).status, 400, '두 번째부터는 까닭'); assert.equal((await due(await day(lab, 8), '공장 사정')).status, 302); assert.match(await line(n), /data-state="late"/);
  const h = main((await moon.get(`/arrivals/${PO}`)).text); assert.match(h, new RegExp(`data-date="${await day(lab, 4)}"`)); assert.match(h, new RegExp(`data-date="${await day(lab, 8)}"`)); await assert.rejects(lab.sql('DELETE FROM po_dates'));
});

test('핵심: 연락한 뒤에 날이 또 바뀌면 다시 연락할 것이 된다', async () => {
  const o = await mk(); await link(o, await day(lab, 7)); const n = await wait(o); await due(await day(lab, 8)); assert.match(await line(n), /data-contacted="0"/); assert.equal((await act(lee, n, 'contact', { note: '' })).status, 400); assert.equal((await act(lee, n, 'contact', { note: '이틀 늦는다고 알림' })).status, 302); assert.match(await line(n), /data-contacted="1"/); const old = String((await w(n)).rev); await due(await day(lab, 10), '더 늦어짐'); assert.equal((await lee.post(`/arrivals/waits/${n}/contact`, { rev: old, note: '앞 화면에서' })).status, 409); assert.match(await line(n), /data-contacted="0"/); assert.equal(Number((await row(`SELECT count(*) AS n FROM po_wait_events WHERE wait_id = $1 AND kind = 'contact'`, [n])).n), 1);
});

test('경계: 그 품목이 든 안 끝난 주문만 한 번 잇는다', async () => {
  const other = await mk('PEN-BK'), o = await mk(); assert.equal((await link(other, await day(lab, 7))).status, 409); assert.equal((await link(o, await day(lab, 7))).status, 302); assert.equal((await link(o, await day(lab, 7))).status, 409); const n = await wait(o); assert.equal((await act(lee, n, 'promise', { promised_on: await day(lab, 9), reason: '고객이 괜찮다고 함' })).status, 302); assert.equal((await act(moon, n, 'unlink')).status, 302); assert.equal(await wait(o), undefined); assert.equal((await link(o, await day(lab, 7))).status, 302);
});

test('경계: 늦게 연 화면과 틀린 날은 저장하지 않는다', async () => {
  const last = async () => String((await row('SELECT max(id) AS id FROM po_dates')).id ?? ''); await due(await day(lab, 4)); const old = await last(); await due(await day(lab, 5), '하루 늦음'); await moon.get(`/arrivals/${PO}`); assert.equal((await moon.post(`/arrivals/${PO}/dates`, { last_id: old, due_on: await day(lab, 6), reason: '또 늦음' })).status, 409); assert.equal((await due(await day(lab, -1), '지난 날')).status, 400); assert.equal((await due('', '날을 모른다고 함')).status, 302, '미정으로 돌아갈 수 있다');
});

test('거부: 들어올 날은 재고 담당만 적고, 없는 발주는 404', async () => {
  assert.equal((await due(await day(lab, 4), '', lee)).status, 403); assert.equal((await moon.get('/arrivals/999999')).status, 404); const t = main((await lee.get('/arrivals')).text); assert.doesNotMatch(t, /15,000/, '발주 단가');
});
afterEach(async () => { await lab?.stop(); });
