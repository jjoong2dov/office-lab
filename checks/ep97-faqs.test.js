// 97편 확인: 고쳐도 앞 답이 남고, 12달이 지나면 틀렸다고 하지 않고 다시 확인하게 한다.
import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { startLab } from './helper.js';
import { main, ids, hiddenFields } from './approvals-helper.js';
import { day, idOf } from './orders-helper.js';

const row = async (sql, p) => (await lab.sql(sql, p))[0];
const has = (html, ...want) => (html.match(/<\w+[^>]*>/g) ?? []).some((t) => want.every((w) => t.includes(w)));
let lab, id, kim, lee, moon, park, F;
const q = (n) => row('SELECT * FROM faqs WHERE id = $1', [n]);
const make = async (f = {}, who = moon) => { const h = hiddenFields((await who.get('/faqs/new')).text); const r = await who.post('/faqs', { ...h, question: '휴가 신청은 어떻게 하나요?', body: '첫답글자', from_on: await day(lab, -10), owner_id: String(id.moon), basis: '취업규칙 3장', ...f }); return r.status === 302 ? idOf(r.location) : r.status; };
const act = async (who, n, what, f = {}) => { await who.get(`/faqs/${n}`); return who.post(`/faqs/${n}/${what}`, { rev: String((await q(n)).rev), ...f }); };
const page = async (n, who = lee) => main((await who.get(`/faqs/${n}`)).text);
const now = (h) => h.match(/<article[^>]*data-version="(\d+)"/)?.[1];
const home = async (who, n) => new RegExp(`data-todo="faq-${n}"`).test(main((await who.get('/')).text));

beforeEach(async () => { lab = await startLab(); id = await ids(lab); F = await import('../src/faqs.js'); [kim, lee, moon, park] = await Promise.all(['kim', 'lee', 'moon', 'park'].map((u) => lab.as(u))); });

test('핵심: 열두 달 뒤 같은 날까지는 괜찮고, 달의 끝을 넘지 않는다', () => {
  assert.equal(F.addMonths('2027-08-31', 6), '2028-02-29'); assert.equal(F.addMonths('2026-08-31', 6), '2027-02-28'); assert.equal(F.addMonths('2027-01-15', 12), '2028-01-15'); assert.equal(F.needsRecheck('2027-01-15', '2028-01-15'), false); assert.equal(F.needsRecheck('2027-01-15', '2028-01-16'), true); assert.equal(F.needsRecheck('2028-02-29', '2029-02-28'), false); assert.equal(F.needsRecheck('2028-02-29', '2029-03-01'), true);
});

test('핵심: 고치면 새 차수가 되고 앞 답이 남는다', async () => {
  const n = await make(); assert.equal(now(await page(n)), '1'); assert.equal((await act(moon, n, 'edit', { body: '둘째답글자', from_on: await day(lab, 0), basis: '바뀐 규칙' })).status, 302); const h = await page(n); assert.equal(now(h), '2'); assert.match(h, /둘째답글자/); assert.ok(has(h, 'data-old-version="1"')); assert.match(h, /첫답글자/); await assert.rejects(lab.sql(`UPDATE faq_versions SET body = '바꿈'`)); await assert.rejects(lab.sql('DELETE FROM faq_versions'));
});

test('핵심: 아직 안 온 날부터 바뀌는 답은 그날 전까지 앞 답이 지금 답이다', async () => {
  const n = await make(); assert.equal((await act(moon, n, 'edit', { body: '둘째답글자', from_on: await day(lab, 5), basis: '바뀔 규칙' })).status, 302); const h = await page(n); assert.equal(now(h), '1'); assert.match(h, /둘째답글자/); assert.match(h, /부터 바뀜/); assert.equal((await act(moon, n, 'edit', { body: '셋째답글자', from_on: await day(lab, 6), basis: '또 바뀜' })).status, 409); assert.equal((await act(moon, n, 'withdraw', { reason: '날을 잘못 적음' })).status, 302); assert.equal(now(await page(n)), '1'); assert.equal((await act(moon, n, 'edit', { body: '셋째답글자', from_on: await day(lab, 0), basis: '다시 적음' })).status, 302); assert.equal(now(await page(n)), '3');
});

test('핵심: 확인하려면 무엇을 봤는지 적어야 하고, 확인해 달라는 말이 풀린다', async () => {
  const n = await make(); assert.equal(await home(moon, n), false); assert.equal((await lee.post(`/faqs/${n}/doubts`, { body: '남긴말글자' })).status, 302); assert.equal((await lee.post(`/faqs/${n}/doubts`, { body: '고친말글자' })).status, 302); assert.equal(Number((await row('SELECT count(*) AS n FROM faq_doubts WHERE faq_id = $1', [n])).n), 1); assert.equal(await home(moon, n), true); assert.doesNotMatch(await page(n, park), /고친말글자/); assert.match(await page(n, moon), /고친말글자/);
  assert.equal((await act(moon, n, 'check', { basis: '' })).status, 400); assert.equal((await act(moon, n, 'check', { basis: '담당자에게 물어봄' })).status, 302); assert.equal(await home(moon, n), false); assert.equal(now(await page(n)), '1');
});

test('경계: 맡은 사람만 고치고, 넘기면 새 사람이 고친다', async () => {
  const n = await make(); const e = async () => ({ body: '둘째답글자', from_on: await day(lab, 0), basis: '규칙' }); assert.equal((await act(lee, n, 'edit', await e())).status, 403); assert.equal((await act(lee, n, 'check', { basis: '봄' })).status, 403); assert.equal((await act(lee, n, 'owner', { owner_id: String(id.lee) })).status, 403); assert.equal((await act(moon, n, 'owner', { owner_id: String(id.lee) })).status, 302); assert.equal((await act(moon, n, 'edit', await e())).status, 403); assert.equal((await act(lee, n, 'edit', await e())).status, 302); assert.equal((await lee.post(`/faqs/${n}/check`, { rev: String(Number((await q(n)).rev) + 7), basis: '봄' })).status, 409);
});

test('경계: 내린 답은 목록에서 빠지고, 틀린 값은 400', async () => {
  const n = await make(); assert.equal((await act(moon, n, 'retire', { reason: '' })).status, 400); assert.equal((await act(moon, n, 'retire', { reason: '이제 안 씀' })).status, 302); assert.doesNotMatch(main((await lee.get('/faqs')).text), new RegExp(`data-faq="${n}"`)); assert.match(await page(n), /내린 답/); assert.equal((await act(moon, n, 'check', { basis: '봄' })).status, 409); for (const f of [{ question: '' }, { body: ' ' }, { basis: '' }, { owner_id: '999999' }, { from_on: '2027-02-30' }, { from_on: await day(lab, 1) }]) assert.equal(await make(f), 400, JSON.stringify(f));
});
afterEach(async () => { await lab?.stop(); });
