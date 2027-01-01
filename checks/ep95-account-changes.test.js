// 95편 확인: 전부터 알던 연락처로 물은 것만 확인이고, 그런 적 없다고 하면 멈춘다.
import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { startLab } from './helper.js';
import { main, ids, hiddenFields } from './approvals-helper.js';
import { day, idOf, refs } from './orders-helper.js';

const row = async (sql, p) => (await lab.sql(sql, p))[0];
const has = (html, ...want) => (html.match(/<\w+[^>]*>/g) ?? []).some((t) => want.every((w) => t.includes(w)));
let lab, R, lee, moon, yoon, P;
const q = (n) => row('SELECT * FROM account_changes WHERE id = $1', [n]);
const make = async (f = {}, who = moon) => { const h = hiddenFields((await who.get('/account-changes/new')).text); const r = await who.post('/account-changes', { ...h, partner_id: String(R.partner['다온종이']), came_by: 'mail', came_on: await day(lab, 0), tail: '4821', note: '', ...f }); return r.status === 302 ? idOf(r.location) : r.status; };
const act = async (who, n, what, f = {}) => { await who.get(`/account-changes/${n}`); return who.post(`/account-changes/${n}/${what}`, { rev: String((await q(n)).rev), ...f }); };
const ask = (n, via, result, who = yoon) => act(who, n, 'checks', { via, result, note: '담당자에게 물어봄' });
const state = async (n) => main((await moon.get(`/account-changes/${n}`)).text).match(/data-state="(\w+)"/)?.[1];
const todo = async (n) => new RegExp(`data-change="${n}"`).test(main((await moon.get('/account-changes')).text));

beforeEach(async () => { lab = await startLab(); R = await refs(lab); P = await import('../src/account-changes.js'); [lee, moon, yoon] = await Promise.all(['lee', 'moon', 'yoon'].map((u) => lab.as(u))); });

test('핵심: 알던 연락처로 물어 맞다고 한 것만 확인됨이고, 아니라고 하면 풀리지 않는다', () => {
  const S = (...c) => P.checkState({ created_by: 1, checks: c.map(([via, result]) => ({ via, result, checked_by: 2 })) }); assert.equal(S(), 'unverified'); assert.equal(S(['given', 'yes']), 'unverified'); assert.equal(S(['known', 'none']), 'unverified'); assert.equal(S(['known', 'yes']), 'verified'); assert.equal(S(['known', 'no'], ['known', 'yes']), 'denied'); assert.equal(S(['known', 'yes'], ['known', 'no']), 'denied'); assert.equal(S(['given', 'no']), 'unverified'); assert.equal(P.checkState({ created_by: 2, checks: [{ via: 'known', result: 'yes', checked_by: '2' }] }), 'verified', '적은 사람이 물어도 된다');
});

test('핵심: 연락에 적힌 번호로 물은 것은 남지만 확인이 아니다', async () => {
  const n = await make(); assert.equal(await state(n), 'unverified'); assert.equal((await ask(n, 'given', 'yes')).status, 302); assert.equal(await state(n), 'unverified'); assert.equal(await todo(n), true); assert.equal((await act(moon, n, 'done')).status, 409); assert.equal((await ask(n, 'known', 'yes')).status, 302); assert.equal(await state(n), 'verified'); assert.equal(await todo(n), false); assert.equal((await act(moon, n, 'done')).status, 302); assert.equal((await q(n)).status, 'done'); assert.equal((await ask(n, 'known', 'no')).status, 409);
});

test('핵심: 그런 적 없다고 하면 멈추라고 나오고 끝낼 수 없다', async () => {
  const n = await make(); await ask(n, 'known', 'no'); await ask(n, 'known', 'yes'); assert.equal(await state(n), 'denied'); assert.match(main((await moon.get(`/account-changes/${n}`)).text), /멈추세요/); assert.equal((await act(moon, n, 'done')).status, 409); assert.equal(await todo(n), true); assert.equal((await act(moon, n, 'cancel', { reason: '' })).status, 400); assert.equal((await act(moon, n, 'cancel', { reason: '거래처와 다시 이야기함' })).status, 302);
});

test('경계: 계좌 번호 전체는 저장되지 않는다', async () => {
  for (const f of [{ tail: '48211' }, { tail: '48' }, { tail: 'abcd' }, { note: '110-2345-678901 로 바꿔 달라고 함' }, { note: '1234 5678 9012' }, { came_by: 'fax' }, { came_on: await day(lab, 1) }, { partner_id: '999999' }]) assert.equal(await make(f), 400, JSON.stringify(f)); assert.equal(Number((await row('SELECT count(*) AS n FROM account_changes')).n), 0); assert.ok(![400, 403, 409].includes(await make({ note: '7월부터 바뀐다고 함' }))); const n = await make(); assert.equal((await act(yoon, n, 'checks', { via: 'known', result: 'yes', note: '110 2345 678901' })).status, 400);
});

test('경계: 확인 기록은 고치거나 지울 수 없고, 옛 화면은 409', async () => {
  const n = await make(); await ask(n, 'known', 'yes'); await assert.rejects(lab.sql(`UPDATE account_change_checks SET result = 'no'`)); await assert.rejects(lab.sql('DELETE FROM account_change_checks')); assert.equal((await moon.post(`/account-changes/${n}/done`, { rev: String(Number((await q(n)).rev) + 7) })).status, 409); assert.equal((await act(moon, n, 'checks', { via: 'known', result: 'maybe', note: '가' })).status, 400);
});

test('거부: 경영지원팀만 보고, 앱이 거래처를 바꾸지 않는다', async () => {
  const cols = (await lab.sql(`SELECT column_name FROM information_schema.columns WHERE table_name = 'account_changes'`)).map((c) => c.column_name); assert.ok(!cols.some((c) => /account_no|number|photo|file/.test(c)), cols.join()); const n = await make(); assert.equal((await lee.get('/account-changes')).status, 403); assert.equal((await lee.get(`/account-changes/${n}`)).status, 404); assert.equal((await moon.get('/account-changes/999999')).status, 404); const before = await lab.sql('SELECT * FROM partners ORDER BY id'); await ask(n, 'known', 'yes'); await act(moon, n, 'done'); assert.deepEqual(await lab.sql('SELECT * FROM partners ORDER BY id'), before);
});
afterEach(async () => { await lab?.stop(); });
