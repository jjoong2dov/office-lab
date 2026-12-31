// 47편 확인: 줄마다 근거가 있고, 요율이나 조건이 없으면 0원이 아니라 멈춘다.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startLab } from './helper.js';
import { main, ids } from './approvals-helper.js';

let lab, id, M, days, dain, choi, yoon, lee, jungId;
const row = async (sql, p) => (await lab.sql(sql, p))[0];
const num = (tag, k) => { const m = tag?.match(new RegExp(`data-${k}="(-?\\d+)"`)); return m ? Number(m[1]) : undefined; };
const tr = async (u, m = M) => (await choi.get(`/payroll?month=${m}`)).text.match(new RegExp(`<tr[^>]*data-person="${u}"[^>]*>`))?.[0];
const lines = async (u) => { const t = (await choi.get(`/payroll/${M}/${u}`)).text; return { text: main(t), by: Object.fromEntries([...t.matchAll(/<tr[^>]*data-line="(\w+)"[^>]*>/g)].map((m) => [m[1], num(m[0], 'amount')])) }; };
const post = async (who, path, f = {}) => { await who.get('/'); return who.post(path, f); };
const addMonth = async (m, n) => (await row(`SELECT to_char(($1 || '-01')::date + make_interval(months => $2), 'YYYY-MM') AS m`, [m, n])).m;

before(async () => {
  lab = await startLab(); id = await ids(lab); jungId = id.jung;
  M = (await row(`SELECT to_char(date_trunc('month', (now() AT TIME ZONE 'Asia/Seoul')::date) - interval '1 day', 'YYYY-MM') AS m`)).m;
  days = Number((await row(`SELECT extract(day FROM ($1 || '-01')::date + interval '1 month - 1 day') AS n`, [M])).n);
  const { fillPay } = await import('../scripts/sample-pay.js'); await fillPay(lab.pool, M); await fillPay(lab.pool, M);
  dain = (await row(`SELECT id::int AS id FROM users WHERE username = 'dain'`)).id;
  [choi, yoon, lee] = await Promise.all(['choi', 'yoon', 'lee'].map((u) => lab.as(u)));
});
after(async () => { await lab.stop(); });

test('정상: 한 달을 다 일한 사람은 줄의 합이 총액과 같고 근거가 있다', async () => {
  const t = await tr(id.lee); assert.deepEqual([num(t, 'gross'), num(t, 'deduct'), num(t, 'net')].map(Math.abs), [2600000, 130000, 2470000]);
  const l = await lines(id.lee); assert.deepEqual(l.by, { base: 2400000, allowance: 200000, a: -104000, b: -26000 });
  assert.match(l.text, /2,600,000원 × 4%/); assert.match(l.text, /학습용/);
});

test('핵심: 16일에 입사한 사람은 재직한 날로 나누고, 식이 보인다', async () => {
  const worked = days - 15; const l = await lines(dain);
  assert.equal(l.by.base, Math.floor(2400000 * worked / days)); assert.equal(l.by.allowance, Math.floor(200000 * worked / days));
  assert.match(l.text, new RegExp(`2,400,000원 × ${worked}일 ÷ ${days}일`)); assert.match(l.text, /달력 날짜로 나눕니다/);
  const g = l.by.base + l.by.allowance; assert.equal(l.by.a, -Math.floor(g * 4 / 100)); assert.equal(num(await tr(dain), 'gross'), g);
});

test('핵심: 정한 시간 밖에 확인된 시간이 있으면 금액을 적기 전에는 끝나지 않는다. 0원과 안 적은 것은 다르다', async () => {
  const t = await tr(jungId); assert.ok(num(t, 'blocked') >= 1); assert.equal(num(t, 'net'), undefined);
  assert.match((await lines(jungId)).text, /150분|2시간 30분/);
  assert.equal((await post(choi, `/payroll/${M}/${jungId}/extra`, { amount: '50000', source: ' ' })).status, 400);
  assert.equal((await post(choi, `/payroll/${M}/${jungId}/extra`, { amount: '0', source: '대체 휴무로 주기로 함' })).status, 302);
  assert.equal(num(await tr(jungId), 'gross'), 2600000);
  assert.equal((await post(choi, `/payroll/${M}/${jungId}/extra`, { amount: '51230', source: '급여 프로그램 계산값' })).status, 302);
  const l = await lines(jungId); assert.equal(l.by.extra, 51230); assert.equal(l.by.a, -Math.floor(2651230 * 0.04)); assert.match(l.text, /급여 프로그램 계산값/);
});

test('핵심: 새 요율은 시작하는 달부터 쓰이고 지난달은 지난 요율로 남는다', async () => {
  const next = await addMonth(M, 1);
  assert.equal((await post(choi, '/payroll/rates', { code: 'a', from_month: next, percent: '4.5' })).status, 302);
  assert.equal((await post(choi, '/payroll/rates', { code: 'a', from_month: next, percent: '5' })).status, 409);
  assert.equal((await lines(id.lee)).by.a, -104000);
  assert.equal((await post(choi, '/payroll/terms', { user: String(id.lee), from_month: next, base: '2500000', allowance: '200000' })).status, 302);
  assert.equal((await lines(id.lee)).by.base, 2400000);
});

test('핵심: 요율이나 급여 조건이 없으면 0원으로 계산하지 않고 멈춘다 (계산 함수)', async () => {
  const { calcPay } = await import('../src/pay-calc.js');
  const input = { month: '2026-11', person: { hired_on: '2025-03-03', left_on: null }, term: { base: 2400000, allowance: 200000 }, rates: { a: '0.0400', b: '0.0100' }, work: { extra: 0, absent: 0 }, extraInput: null, others: [] };
  const ok = calcPay(input); assert.equal(ok.net, 2470000); assert.deepEqual(ok.blocks, []);
  for (const bad of [{ rates: { a: '0.0400' } }, { rates: {} }, { term: null }, { work: null }]) {
    const r = calcPay({ ...input, ...bad }); assert.ok(r.blocks.length >= 1); assert.equal(r.net, null); assert.equal(r.gross, null);
  }
  const odd = calcPay({ ...input, term: { base: 2400001, allowance: 7 }, person: { hired_on: '2026-11-16', left_on: null } });
  assert.ok(odd.lines.every((l) => Number.isInteger(l.amount))); assert.equal(odd.lines.find((l) => l.code === 'base').amount, 1200000);
  assert.deepEqual(calcPay(input), ok);
});

test('정상: 결근은 저절로 빼지 않고 보여 주기만 한다. 기타 줄은 취소하면 빠진다', async () => {
  const l = await lines(id.moon); assert.equal(l.by.base, 2400000); assert.match(l.text, /결근 1일/);
  assert.equal((await post(choi, `/payroll/${M}/${id.moon}/other`, { label: '결근 1일', amount: '-80000', reason: '급여 규정 확인' })).status, 302);
  assert.equal(num(await tr(id.moon), 'gross'), 2520000);
  const n = (await row('SELECT max(id)::int AS id FROM pay_other_lines')).id;
  assert.equal((await post(choi, `/payroll/${M}/${id.moon}/other/${n}/cancel`)).status, 302); assert.equal(num(await tr(id.moon), 'gross'), 2600000);
  await assert.rejects(lab.sql('DELETE FROM pay_other_lines')); await assert.rejects(lab.sql('UPDATE pay_rates SET rate = 0'));
});

test('거부: 급여 담당과 확정 담당만 보고, 적는 것은 급여 담당만 한다', async () => {
  assert.equal((await yoon.get(`/payroll/${M}/${id.lee}`)).status, 200);
  assert.equal((await post(yoon, `/payroll/${M}/${id.lee}/other`, { label: '상여', amount: '1000', reason: '확인' })).status, 403);
  for (const u of ['lee', 'seo', 'moon', 'han']) { const who = await lab.as(u); assert.equal((await who.get('/payroll')).status, 403); assert.equal((await who.get(`/payroll/${M}/${id[u]}`)).status, 403); }
  const p = (await choi.get(`/people/${id.lee}`)).text; assert.match(p, /data-field="staff_no"/); assert.doesNotMatch(p, /data-field="phone"/);
});

test('경계: 마감하지 않은 달은 계산하지 않는다. 기록에 금액과 글이 없다', async () => {
  assert.equal((await choi.get(`/payroll?month=${await addMonth(M, -1)}`)).status, 409);
  const res = await choi.get(`/payroll/${M}/${id.lee}`); assert.match(res.headers.get('cache-control') || '', /no-store/);
  const all = JSON.stringify(await lab.sql(`SELECT action, detail FROM audit_events WHERE action LIKE 'payroll.%'`));
  assert.match(all, /payroll.view/); assert.doesNotMatch(all, /51230|2400000|급여 프로그램|80000/);
});
