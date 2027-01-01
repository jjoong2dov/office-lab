// 88편 확인: 확인받은 서류에만 찍고, 실제로 찍은 것이 허락과 다르면 따로 모인다.
import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { startLab } from './helper.js';
import { main, ids, hiddenFields } from './approvals-helper.js';
import { day, idOf } from './orders-helper.js';

let lab, id, lee, kim, seo, park, moon, yoon, P;
const row = async (sql, p) => (await lab.sql(sql, p))[0];
const q = (n) => row('SELECT * FROM stamp_requests WHERE id = $1', [n]);
const base = async (f = {}) => ({ doc_title: '거래 기본 계약서', version_label: '3차 수정본', receiver: '가람문구', copies: '2', stamp_on: await day(lab, 0), ...f });
const make = async (f = {}, who = lee) => { const h = hiddenFields((await who.get('/stamps/new')).text); const r = await who.post('/stamps', { ...h, ...(await base(f)) }); return r.status === 302 ? idOf(r.location) : r.status; };
const act = async (who, n, what, f = {}) => { await who.get('/stamps'); return who.post(`/stamps/${n}/${what}`, { rev: String((await q(n)).rev), ...f }); };
const use = async (who, n, copies, reason = '') => act(who, n, 'use', { used_copies: String(copies), used_on: await day(lab, 0), reason });
const line = async (who, box, n) => main((await who.get(`/stamps?box=${box}`)).text).match(new RegExp(`<tr[^>]*data-stamp="${n}"[^>]*>`))?.[0] ?? '';
const home = async (who, n) => new RegExp(`data-todo="stamp-${n}"`).test(main((await who.get('/')).text));
const kinds = async (n) => (await lab.sql('SELECT kind FROM stamp_events WHERE request_id = $1 ORDER BY id', [n])).map((r) => r.kind);
const may = async (who, n) => main((await who.get(`/stamps/${n}`)).text).match(/data-may="(\d)"/)[1];

beforeEach(async () => { lab = await startLab(); id = await ids(lab); P = await import('../src/stamps.js'); [lee, kim, seo, park, moon, yoon] = await Promise.all(['lee', 'kim', 'seo', 'park', 'moon', 'yoon'].map((u) => lab.as(u))); });
afterEach(async () => { await lab?.stop(); });

test('핵심: 확인받기 전에는 찍었다고 적을 수 없고, 확인받았다고 찍은 것은 아니다', async () => {
  assert.equal(P.mayStamp({ checked: false, head_approved: false }), false); assert.equal(P.mayStamp({ checked: true, head_approved: true }), true); const n = await make(); assert.match((await q(n)).stamp_no, /^S-\d{4}-\d{4}$/); assert.equal(await may(lee, n), '0'); assert.equal((await use(lee, n, 2)).status, 409); assert.equal(await home(moon, n), true); assert.equal((await act(lee, n, 'check')).status, 403); assert.equal((await act(moon, n, 'check')).status, 302); let x = await q(n); assert.equal(x.status, 'ready'); assert.equal(x.used_on, null); assert.equal(await may(lee, n), '1'); assert.equal(await home(lee, n), true);
  assert.equal((await use(lee, n, 2)).status, 302); x = await q(n); assert.equal(x.status, 'used'); assert.equal(Number(x.used_by), id.lee); assert.match(await line(lee, 'mine', n), /data-diff="0"/); assert.equal(await home(lee, n), false); assert.deepEqual(await kinds(n), ['ask', 'check', 'use']);
});

test('핵심: 부수가 다르면 까닭을 적고, 다른 사람이 살펴볼 때까지 모인다', async () => {
  assert.equal(P.isMismatch({ status: 'used', copies: 2, used_copies: 3 }), true); assert.equal(P.isMismatch({ status: 'used', copies: 2, used_copies: 2 }), false); assert.equal(P.isMismatch({ status: 'ready', copies: 2, used_copies: null }), false); const n = await make(); await act(moon, n, 'check'); assert.equal((await use(moon, n, 3)).status, 400); assert.equal((await use(moon, n, 3, '보관할 것 1부 더')).status, 302); assert.match(await line(yoon, 'diff', n), /data-diff="1"/); assert.equal(await home(yoon, n), true); assert.equal(await home(moon, n), false); assert.equal((await act(moon, n, 'review')).status, 403, '적은 사람은 살펴본 것으로 못 한다'); assert.equal((await act(yoon, n, 'review')).status, 302); assert.equal(await line(yoon, 'diff', n), ''); assert.equal((await act(yoon, n, 'review')).status, 409);
});

test('핵심: 확인받은 뒤 서류가 바뀌면 다시 확인받는다', async () => {
  const n = await make(); await act(moon, n, 'check'); assert.equal((await act(lee, n, 'change', await base({ stamp_on: await day(lab, 2) }))).status, 302); assert.equal((await q(n)).status, 'ready', '찍을 날만 바뀌면 그대로'); assert.equal((await act(kim, n, 'change', await base())).status, 404); assert.equal((await act(lee, n, 'change', await base({ version_label: '4차 수정본' }))).status, 302); const x = await q(n); assert.equal(x.status, 'asked'); assert.equal(x.checked_by, null); assert.equal((await use(lee, n, 2)).status, 409); assert.equal((await kinds(n)).filter((k) => k === 'check').length, 1); await act(moon, n, 'check'); await use(lee, n, 2); assert.equal((await act(lee, n, 'change', await base())).status, 409);
});

test('핵심: 잘못 적은 것은 지우지 않고 바로잡고, 다르면 다시 살펴본다', async () => {
  const n = await make(); await act(moon, n, 'check'); await use(lee, n, 2); assert.equal((await act(lee, n, 'fix', { used_copies: '4', reason: '잘못 셈' })).status, 403); assert.equal((await act(moon, n, 'fix', { used_copies: '4', reason: ' ' })).status, 400); assert.equal((await act(moon, n, 'fix', { used_copies: '4', reason: '잘못 셈' })).status, 302); assert.equal(Number((await q(n)).used_copies), 4); assert.notEqual(await line(yoon, 'diff', n), ''); await act(yoon, n, 'review'); await act(yoon, n, 'fix', { used_copies: '5', reason: '다시 셈' }); assert.notEqual(await line(moon, 'diff', n), '', '새 수로 다시 살펴본다'); const c = (await lab.sql(`SELECT copies::int AS c FROM stamp_events WHERE request_id = $1 AND kind IN ('use', 'fix') ORDER BY id`, [n])).map((r) => r.c); assert.deepEqual(c, [2, 4, 5]);
});

test('거부: 신청한 사람, 그 부서장, 경영지원팀만 본다', async () => {
  const n = await make(); for (const w of [lee, seo, moon]) assert.equal((await w.get(`/stamps/${n}`)).status, 200); for (const w of [kim, park]) assert.equal((await w.get(`/stamps/${n}`)).status, 404); assert.notEqual(await line(seo, 'team', n), ''); assert.equal((await lee.get('/stamps?box=team')).status, 403); for (const b of ['all', 'diff']) assert.equal((await lee.get(`/stamps?box=${b}`)).status, 403); assert.equal((await act(seo, n, 'check')).status, 403);
  const m = await make({}, moon); assert.equal((await act(moon, m, 'check')).status, 403, '내 신청은 내가 확인하지 못한다'); assert.equal((await act(yoon, m, 'check')).status, 302);
});

test('경계: 돌려보내거나 그만두면 끝이다', async () => {
  const n = await make(); assert.equal((await act(moon, n, 'refuse', { reason: ' ' })).status, 400); assert.equal((await act(moon, n, 'refuse', { reason: '받는 곳이 다름' })).status, 302); assert.equal((await act(moon, n, 'check')).status, 409); const m = await make(); await act(moon, m, 'check'); assert.equal((await act(moon, m, 'cancel')).status, 403); assert.equal((await act(lee, m, 'cancel')).status, 302); assert.equal((await use(lee, m, 2)).status, 409); assert.equal(await home(lee, m), false);
});

test('경계: 틀린 칸은 400이고, 찍은 날은 확인받은 날부터 오늘까지다', async () => {
  for (const f of [{ doc_title: ' ' }, { version_label: '' }, { receiver: '' }, { copies: '0' }, { copies: '21' }, { copies: '1.5' }, { stamp_on: await day(lab, -1) }, { stamp_on: await day(lab, 31) }]) assert.equal(await make(f), 400, JSON.stringify(f)); const n = await make(); await act(moon, n, 'check'); for (const f of [{ used_copies: '0', used_on: await day(lab, 0) }, { used_copies: '2', used_on: await day(lab, 1) }, { used_copies: '2', used_on: await day(lab, -1) }]) assert.equal((await act(lee, n, 'use', f)).status, 400, JSON.stringify(f));
});

test('경계: 두 번 눌러도 한 건, 옛 화면이면 409, 이력은 고칠 수 없고 감사 기록에 글이 없다', async () => {
  const h = hiddenFields((await lee.get('/stamps/new')).text), f = { ...h, ...(await base({ doc_title: '서류글자', receiver: '받는글자' })) }; const r = await Promise.all([1, 2].map(() => lee.post('/stamps', f))); assert.ok(r.every((x) => x.status === 302)); assert.equal(r[0].location, r[1].location); const n = idOf(r[0].location); await Promise.all([moon.get('/stamps'), yoon.get('/stamps')]); const rev = String((await q(n)).rev); const s = await Promise.all([moon, yoon].map((w) => w.post(`/stamps/${n}/check`, { rev }))); assert.deepEqual(s.map((x) => x.status).sort(), [302, 409]); assert.equal((await act(lee, n, 'use', { used_copies: '2', used_on: await day(lab, 0), rev: '99' })).status, 409); await assert.rejects(lab.sql('DELETE FROM stamp_events')); await assert.rejects(lab.sql('UPDATE stamp_events SET copies = 1')); assert.equal(Number((await row(`SELECT count(*) AS n FROM audit_events WHERE detail::text ~ '서류글자|받는글자'`)).n), 0);
});
