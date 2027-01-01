// 90편 확인: 보낸 것으로 셈한 금액과 적은 금액을 따로 맞추고, 기록이 없다고 안 끊었다고 하지 않는다.
import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { startLab } from './helper.js';
import { main, ids, hiddenFields } from './approvals-helper.js';
import { day, order, ship, idOf } from './orders-helper.js';

const row = async (sql, p) => (await lab.sql(sql, p))[0];
const has = (html, ...want) => (html.match(/<\w+[^>]*>/g) ?? []).some((t) => want.every((w) => t.includes(w)));
let lab, id, lee, moon, yoon, T;
const sent = async (qty = 10, price = 1230, on = 0) => { const o = idOf((await order(lab, lee, '가람문구', [['PEN-BK', qty, price]], { on: await day(lab, on) })).location); assert.equal((await ship(lab, moon, o, { 'PEN-BK': qty }, { on: await day(lab, on) })).status, 302); return { order: o, id: (await row('SELECT max(id)::int AS id FROM shipments')).id }; };
const save = async (s, f = {}, who = moon) => { const h = hiddenFields((await who.get(`/tax-records/${s.id}`)).text); return who.post(`/tax-records/${s.id}`, { ...h, issued_on: await day(lab, 0), supply: '12300', vat: '1230', tail: '', ...f }); };
const rec = (s) => row('SELECT * FROM tax_records WHERE shipment_id = $1 AND voided_at IS NULL', [s.id]);
const page = async (s) => main((await moon.get(`/tax-records/${s.id}`)).text);

beforeEach(async () => { lab = await startLab(); id = await ids(lab); T = await import('../src/tax-records.js'); [lee, moon, yoon] = await Promise.all(['lee', 'moon', 'yoon'].map((u) => lab.as(u))); });

test('핵심: 공급가와 세액을 따로 맞추고, 11일째부터 확인할 것이다', () => {
  const S = (f) => T.recordState({ shipped_on: '2027-03-01', returned: false, supply: 10000, vat: 1000, record: null, ...f }, f.today ?? '2027-03-05');
  assert.equal(S({ record: { supply: 10000, vat: 1000 } }), 'ok'); assert.equal(S({ record: { supply: 10100, vat: 900 } }), 'diff', '합계만 같다'); assert.equal(S({ today: '2027-03-11' }), 'wait'); assert.equal(S({ today: '2027-03-12' }), 'check'); assert.equal(S({ returned: true, record: { supply: 10000, vat: 1000 } }), 'apart'); assert.equal(S({ returned: true, today: '2027-04-30' }), 'apart');
});

test('핵심: 적으면 바로 맞춰 보고, 다르면 얼마가 다른지 보인다', async () => {
  const s = await sent(); assert.match(await page(s), /data-state="wait"/); assert.match(await page(s), /12,300/); assert.equal((await save(s, { vat: '1130' })).status, 302); const h = await page(s); assert.ok(has(h, 'data-state="diff"', 'data-supply-diff="0"', 'data-vat-diff="-100"')); assert.equal((await save(s)).status, 409);
  const r = await rec(s); assert.equal((await moon.post(`/tax-records/${s.id}/void`, { record_id: String(r.id), rev: String(r.rev), reason: ' ' })).status, 400); assert.equal((await moon.post(`/tax-records/${s.id}/void`, { record_id: String(r.id), rev: String(r.rev), reason: '세액을 잘못 옮김' })).status, 302); assert.equal((await save(s)).status, 302); assert.ok(has(await page(s), 'data-state="ok"', 'data-supply-diff="0"', 'data-vat-diff="0"')); assert.equal(Number((await row('SELECT count(*) AS n FROM tax_records WHERE shipment_id = $1', [s.id])).n), 2);
});

test('핵심: 세액은 원 아래를 버린다', async () => {
  const s = await sent(3, 333); assert.equal((await save(s, { supply: '999', vat: '99' })).status, 302); assert.ok(has(await page(s), 'data-state="ok"'));
});

test('경계: 동시에 두 번 적어도 기록은 하나다', async () => {
  const s = await sent(); const a = hiddenFields((await moon.get(`/tax-records/${s.id}`)).text), b = hiddenFields((await yoon.get(`/tax-records/${s.id}`)).text); const f = { issued_on: await day(lab, 0), supply: '12300', vat: '1230', tail: 'A1B2' };
  const got = (await Promise.all([moon.post(`/tax-records/${s.id}`, { ...a, ...f }), yoon.post(`/tax-records/${s.id}`, { ...b, ...f })])).map((r) => r.status).sort(); assert.deepEqual(got, [302, 409]); await assert.rejects(lab.sql('DELETE FROM tax_records')); await assert.rejects(lab.sql('UPDATE tax_records SET supply = 1')); const r = await rec(s); const x = { record_id: String(r.id), rev: String(r.rev), reason: '다시 적기' }; assert.deepEqual((await Promise.all([moon, yoon].map((w) => w.post(`/tax-records/${s.id}/void`, x)))).map((v) => v.status).sort(), [302, 409]); await assert.rejects(lab.sql('DELETE FROM tax_records'), '무른 것도 못 지운다');
});

test('경계: 취소한 출하는 목록에 없고, 틀린 값은 400', async () => {
  const s = await sent(), k = await sent(); for (const f of [{ supply: '-1' }, { vat: '1.5' }, { supply: '' }, { issued_on: '2027-02-30' }, { tail: '12' }]) assert.equal((await save(s, f)).status, 400, JSON.stringify(f)); assert.equal((await save(s, { issued_on: await day(lab, 1) })).status, 400);
  await moon.get(`/orders/${k.order}`); assert.equal((await moon.post(`/shipments/${k.id}/cancel`, { reason: '잘못 눌렀음' })).status, 302); const t = main((await moon.get('/tax-records')).text); assert.match(t, new RegExp(`data-shipment="${s.id}"`)); assert.doesNotMatch(t, new RegExp(`data-shipment="${k.id}"`));
});

test('거부: 경영지원팀만 보고, 없는 출하는 404', async () => {
  const s = await sent(); assert.equal((await lee.get('/tax-records')).status, 403); assert.equal((await lee.get(`/tax-records/${s.id}`)).status, 403); assert.equal((await lee.post(`/tax-records/${s.id}`, { supply: '1', vat: '0', issued_on: await day(lab, 0) })).status, 403); assert.equal((await moon.get('/tax-records/999999')).status, 404); const t = (await moon.get('/tax-records')).text; assert.doesNotMatch(main(t), /안 끊었/);
});
afterEach(async () => { await lab?.stop(); });
