// 78편 확인: 결재 중인 돈까지 빼고 남은 돈을 보이고, 반려되면 저절로 돌아오며, 남의 줄은 부서장만 본다.
import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { startLab } from './helper.js';
import { main, ids, submitDoc, act, docId } from './approvals-helper.js';
import { day } from './orders-helper.js';

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40)]);
let lab, id, month, kim, lee, seo, yoon, moon, park, B;
const row = async (sql, p) => (await lab.sql(sql, p))[0];
const mon = async (n) => (await row(`SELECT to_char(date_trunc('month', now() AT TIME ZONE 'Asia/Seoul') + $1::int * interval '1 month', 'YYYY-MM') AS m`, [n])).m;
const set = async (amount, f = {}, who = yoon) => { await who.get('/budgets'); return who.post('/budgets', { department_id: String(id.sales), month, amount: String(amount), reason: '', rev: '0', ...f }); };
const claim = async (who, amount, spent) => { const r = await submitDoc(who, id.form.EXPENSE, { title: '확인용 경비', field_spent_on: spent ?? await day(lab, 0), field_amount: String(amount), field_category: '교통', field_reason: '확인용까닭글자' }); assert.equal(r.status, 302); await who.get(r.location); await who.postFile(`${r.location}/attachments`, { name: '영수증.png', content: PNG, type: 'image/png' }); return r.location; };
const nums = (html, dept = id.sales) => { const t = main(html).match(new RegExp(`<dl[^>]*data-budget="${dept}"[^>]*>`))?.[0]; return t && ['amount', 'approved', 'pending', 'left'].map((k) => { const v = t.match(new RegExp(`data-${k}="([^"]*)"`))[1]; return v === 'none' ? null : Number(v); }); };
const see = async (who, q = '') => nums((await who.get(`/budgets${q}`)).text);
const lines = async (who, q = '') => [...main((await who.get(`/budgets${q}`)).text).matchAll(/data-claim="(\d+)"/g)].length;

beforeEach(async () => { lab = await startLab(); id = await ids(lab); month = await mon(0); B = await import('../src/budgets.js'); [kim, lee, seo, yoon, moon, park] = await Promise.all(['kim', 'lee', 'seo', 'yoon', 'moon', 'park'].map((u) => lab.as(u))); });
afterEach(async () => { await lab?.stop(); });

test('핵심: 남은 돈은 예산에서 결재 난 것과 결재 중인 것을 모두 뺀다', () => {
  const c = [{ status: 'payable', amount: 100 }, { status: 'confirmed', amount: 50 }, { status: 'pending', amount: 200 }, { status: 'rejected', amount: 999 }, { status: 'withdrawn', amount: 999 }];
  assert.deepEqual(B.budgetNumbers(500, c), { approved: 150, pending: 200, left: 150 }); assert.equal(B.budgetNumbers(300, c).left, -50); assert.equal(B.budgetNumbers(null, c).left, null); assert.deepEqual(B.budgetNumbers(0, []), { approved: 0, pending: 0, left: 0 }); assert.equal(B.budgetMonth({ submitted_on: '2027-01-02', spent_on: '2026-12-31' }), '2027-01');
});

test('핵심: 올리면 결재 중으로, 승인되면 결재 난 것으로 옮겨 가고 남은 돈은 같다', async () => {
  const [, a0, p0] = await see(lee); assert.equal((await set(500000)).status, 302); const l0 = 500000 - a0 - p0; assert.deepEqual(await see(lee), [500000, a0, p0, l0]);
  const loc = await claim(lee, 45000); assert.deepEqual(await see(kim), [500000, a0, p0 + 45000, l0 - 45000]); assert.equal((await act(seo, loc, 'approve', { note: '' })).status, 302); assert.deepEqual(await see(kim), [500000, a0 + 45000, p0, l0 - 45000]);
});

test('핵심: 반려되면 남은 돈이 저절로 돌아온다', async () => {
  await set(500000); const before = await see(lee), loc = await claim(lee, 60000); assert.equal((await see(lee))[3], before[3] - 60000); assert.equal((await act(seo, loc, 'reject', { note: '영수증이 다름' })).status, 302); assert.deepEqual(await see(lee), before);
});

test('핵심: 넘어도 막지 않고, 쓰는 화면과 결재 화면이 같은 남은 돈을 보인다', async () => {
  const [, a0, p0] = await see(lee); await set(a0 + p0 + 30000); assert.match(main((await lee.get(`/approvals/new?form=${id.form.EXPENSE}`)).text), /data-budget-left="30000"/); const loc = await claim(lee, 80000); const t = main((await seo.get(loc)).text); assert.match(t, /data-budget-left="-50000"/, '그 문서를 두 번 빼지 않는다'); assert.match(t, /50,000원 많습니다/); assert.equal((await act(seo, loc, 'approve', { note: '' })).status, 302);
});

test('거부: 부서원은 자기 줄만, 부서장은 모두, 다른 부서는 없는 주소', async () => {
  await set(500000); const k0 = await lines(kim), s0 = await lines(seo); await claim(lee, 30000); assert.equal(await lines(kim), k0); assert.equal(await lines(seo), s0 + 1); const t = main((await kim.get('/budgets')).text); assert.doesNotMatch(t, /이도윤|확인용까닭글자/); assert.match(t, /다른 사람/);
  assert.equal((await park.get(`/budgets?department=${id.sales}`)).status, 404); assert.equal((await moon.get(`/budgets?department=${id.sales}`)).status, 404); const y = main((await yoon.get(`/budgets?department=${id.sales}`)).text); assert.ok(nums(y)); assert.doesNotMatch(y, /data-claim=/, '경영지원팀 부서장도 다른 부서의 줄은 못 본다'); assert.match(main((await yoon.get('/budgets')).text), new RegExp(`data-dept="${id.sales}"`));
});

test('경계: 정하지 않은 달은 0원이 아니고, 옛 화면이면 409, 지난달은 바꾸지 못한다', async () => {
  assert.equal((await see(lee))[0], null); assert.equal((await see(lee))[3], null); assert.equal((await set(500000)).status, 302); assert.equal((await set(600000)).status, 409); assert.equal((await set(600000, { rev: '1' })).status, 400, '바꿀 때는 까닭'); assert.equal((await set(600000, { rev: '1', reason: '행사가 있음' })).status, 302); assert.equal((await see(lee))[0], 600000); assert.equal((await set(1, { month: await mon(-1) })).status, 409); assert.equal((await set(700000, { month: await mon(1) })).status, 302);
  const g = await lab.sql('SELECT l.old_amount::int AS a, l.new_amount::int AS b FROM dept_budget_log l JOIN dept_budgets d ON d.id = l.budget_id WHERE d.month = $1 ORDER BY l.id', [`${month}-01`]); assert.deepEqual(g, [{ a: null, b: 500000 }, { a: 500000, b: 600000 }]); await assert.rejects(lab.sql('DELETE FROM dept_budget_log'));
});

test('경계: 부서를 옮겨도 이미 올린 것은 올린 때의 부서에 남는다', async () => {
  await set(500000); await claim(lee, 40000); const before = await see(seo); await lab.sql('UPDATE users SET department_id = $2 WHERE id = $1', [id.lee, id.dev]); assert.deepEqual(await see(seo), before);
});

test('거부: 정하는 사람과 틀린 값, 감사 기록에 금액이 없다', async () => {
  for (const w of [seo, lee, moon]) assert.equal((await set(1, {}, w)).status, 403); for (const a of ['-1', '1.5', '', '1000000001']) assert.equal((await set(a)).status, 400, a); assert.equal((await yoon.get('/budgets?month=2027-13')).status, 400); assert.equal((await yoon.get('/budgets?month=abc')).status, 400); await set(123456); assert.equal(Number((await row(`SELECT count(*) AS n FROM audit_events WHERE action = 'budget.set'`)).n), 1); assert.equal(Number((await row(`SELECT count(*) AS n FROM audit_events WHERE detail::text LIKE '%123456%'`)).n), 0);
});
