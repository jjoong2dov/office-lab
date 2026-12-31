// 70편 확인: 답하기로 한 날을 넘긴 우리 차례만 모이고, 그날은 저절로 늘지 않고, 메모는 고객용 화면에 섞이지 않는다.
import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { startLab } from './helper.js';
import { main, ids, hiddenFields } from './approvals-helper.js';
import { refs, day, idOf } from './orders-helper.js';

let lab, id, R, lee, kim, seo, moon, I;
const row = async (sql, p) => (await lab.sql(sql, p))[0];
const q = (n) => row(`SELECT turn, rev, owner_id::int, to_char(answer_by, 'YYYY-MM-DD') AS by FROM inquiries WHERE id = $1`, [n]);
const make = async (f = {}, who = kim) => { const h = hiddenFields((await who.get('/inquiries/new')).text); const r = await who.post('/inquiries', { ...h, partner: String(R.partner['가람문구']), title: '토너가 안 맞음', said: '받은 토너가 기계에 안 들어갑니다', received_on: await day(lab, 0), answer_by: await day(lab, 0), owner_id: String(id.lee), ...f }); return r.status === 302 ? idOf(r.location) : r.status; };
const act = async (who, n, kind, f = {}) => { await who.get('/inquiries'); return who.post(`/inquiries/${n}/${kind}`, { body: '확인했습니다', rev: String((await q(n)).rev), ...(kind === 'answer' ? { answered_on: await day(lab, 0) } : {}), ...f }); };
const line = async (who, box, n) => main((await who.get(`/inquiries?box=${box}`)).text).match(new RegExp(`<tr[^>]*data-inquiry="${n}"[^>]*>`))?.[0] ?? '';
const past = async (n, by, received = by) => lab.sql('UPDATE inquiries SET answer_by = $2, received_on = $3 WHERE id = $1', [n, await day(lab, by), await day(lab, received)]);

beforeEach(async () => { lab = await startLab(); id = await ids(lab); R = await refs(lab); I = await import('../src/inquiries.js'); [lee, kim, seo, moon] = await Promise.all(['lee', 'kim', 'seo', 'moon'].map((u) => lab.as(u))); });
afterEach(async () => { await lab?.stop(); });

test('핵심: 우리 차례이고 답하기로 한 날을 넘긴 것만 모인다. 당일은 아니다', async () => {
  assert.equal(I.isOver({ turn: 'ours', answer_by: '2027-01-08' }, '2027-01-08'), false); assert.equal(I.isOver({ turn: 'ours', answer_by: '2027-01-08' }, '2027-01-09'), true); assert.equal(I.isOver({ turn: 'theirs', answer_by: '2027-01-08' }, '2027-01-09'), false);
  const n = await make(); assert.equal(await line(lee, 'over', n), ''); assert.match(await line(lee, 'ours', n), /data-over="0"/); await past(n, -2, -3); assert.match(await line(lee, 'over', n), /data-over="1"/); assert.notEqual(await line(kim, 'over', n), '', '팀이 함께 본다');
  assert.match(main((await lee.get('/')).text), new RegExp(`data-todo="inquiry-${n}"[^>]*data-late="1"`)); assert.doesNotMatch(main((await kim.get('/')).text), new RegExp(`data-todo="inquiry-${n}"`));
});

test('핵심: 답하면 고객을 기다리고, 고객이 더 말하면 다시 우리 차례다. 답할 날은 저절로 늘지 않는다', async () => {
  const n = await make(); await past(n, -2, -3); const by = (await q(n)).by; assert.equal((await act(lee, n, 'answer', { body: '다른 토너를 보냈습니다' })).status, 302); assert.equal((await q(n)).turn, 'theirs'); assert.equal(await line(lee, 'over', n), '');
  assert.equal((await act(kim, n, 'said', { body: '아직 못 받았습니다', answer_by: '' })).status, 302); const k = await q(n); assert.equal(k.turn, 'ours'); assert.equal(k.by, by); assert.notEqual(await line(lee, 'over', n), '');
});

test('핵심: 답할 날을 바꾸려면 까닭이 있어야 하고, 언제에서 언제로인지 남는다', async () => {
  const n = await make(), old = (await q(n)).by, to = await day(lab, 2); assert.equal((await act(lee, n, 'promise', { body: ' ', answer_by: to })).status, 400); assert.equal((await act(lee, n, 'promise', { body: '제조사 확인', answer_by: await day(lab, -1) })).status, 400);
  assert.equal((await act(lee, n, 'promise', { body: '제조사 확인', answer_by: to })).status, 302); assert.equal((await q(n)).by, to); const e = await row(`SELECT to_char(old_by, 'YYYY-MM-DD') AS a, to_char(new_by, 'YYYY-MM-DD') AS b FROM inquiry_events WHERE inquiry_id = $1 AND kind = 'promise'`, [n]); assert.deepEqual(e, { a: old, b: to });
});

test('핵심: 우리끼리 메모와 까닭은 고객에게 읽어 줄 내용에 나오지 않는다', async () => {
  const n = await make(); await act(kim, n, 'note', { body: '내부메모글' }); await act(lee, n, 'promise', { body: '미룬까닭글', answer_by: await day(lab, 1) }); await act(lee, n, 'answer', { body: '고객답변글' }); await act(lee, n, 'close', { body: '끝낸한줄글' });
  const p = (await lee.get(`/inquiries/${n}/plain`)).text; assert.match(p, /고객답변글/); assert.match(p, /기계에 안 들어갑니다/); assert.doesNotMatch(p, /내부메모글|미룬까닭글|끝낸한줄글/); assert.match(main((await lee.get(`/inquiries/${n}`)).text), /내부메모글/);
});

test('핵심: 답하기 전에는 끝낼 수 없고, 끝난 뒤 다시 말하면 앞의 답이 남은 채 열린다', async () => {
  const n = await make(); assert.equal((await act(lee, n, 'close')).status, 409); await act(lee, n, 'answer'); assert.equal((await act(lee, n, 'close', { body: '' })).status, 400); assert.equal((await act(lee, n, 'close')).status, 302); assert.equal((await q(n)).turn, 'closed');
  assert.equal((await act(kim, n, 'said', { body: '또 안 됩니다', answer_by: '' })).status, 400); assert.equal((await act(kim, n, 'said', { body: '또 안 됩니다', answer_by: await day(lab, 1) })).status, 302); assert.equal((await q(n)).turn, 'ours');
  assert.equal(Number((await row(`SELECT count(*) AS n FROM inquiry_events WHERE inquiry_id = $1 AND kind = 'answer'`, [n])).n), 1);
});

test('경계: 늦게 적은 것과 늦게 답한 것은 다르다', async () => {
  const late = async (n) => (await row(`SELECT late_days FROM inquiry_events WHERE inquiry_id = $1 AND kind = 'answer'`, [n])).late_days; const a = await make(), b = await make(); await past(a, -2, -3); await past(b, -2, -3);
  await act(lee, a, 'answer', { answered_on: await day(lab, -2) }); assert.ok(!Number(await late(a))); await act(lee, b, 'answer'); assert.equal(Number(await late(b)), 2); const c = await make(); assert.equal((await act(lee, c, 'answer', { answered_on: await day(lab, -1) })).status, 400, '받기 전'); assert.equal((await act(lee, c, 'answer', { answered_on: await day(lab, 1) })).status, 400);
});

test('거부: 맡지 않은 사람은 답한 것으로 적을 수 없고, 다른 부서는 없는 주소다', async () => {
  const n = await make(); assert.equal((await act(kim, n, 'answer')).status, 403); assert.equal((await act(kim, n, 'close')).status, 403); assert.equal((await moon.get(`/inquiries/${n}`)).status, 404); assert.equal((await moon.get(`/inquiries/${n}/plain`)).status, 404); assert.equal((await act(moon, n, 'note')).status, 404);
  assert.equal((await act(seo, n, 'owner', { owner_id: String(id.moon) })).status, 400); assert.equal((await act(seo, n, 'owner', { owner_id: String(id.kim) })).status, 302); assert.equal((await q(n)).owner_id, id.kim); assert.equal((await act(kim, n, 'answer')).status, 302);
});

test('경계: 두 번 눌러도 한 건, 옛 화면이면 409, 남긴 것은 고칠 수 없고 감사 기록에 글이 없다', async () => {
  const h = hiddenFields((await kim.get('/inquiries/new')).text), f = { ...h, partner: String(R.partner['가람문구']), title: '제목글자', said: '말글자', received_on: await day(lab, 0), answer_by: await day(lab, 1), owner_id: String(id.lee) }; const count = async () => Number((await row('SELECT count(*) AS n FROM inquiries')).n), before = await count();
  const r = await Promise.all([1, 2].map(() => kim.post('/inquiries', f))); assert.ok(r.every((x) => x.status === 302)); assert.equal(await count(), before + 1); const n = idOf(r[0].location); const x = await act(lee, n, 'answer', { rev: '99', body: '적던글' }); assert.equal(x.status, 409); assert.match(x.text, /적던글/);
  assert.equal(await make({ answer_by: await day(lab, -1) }), 400); assert.equal(await make({ owner_id: String(id.moon) }), 400); await assert.rejects(lab.sql(`UPDATE inquiry_events SET body = 'x'`)); await assert.rejects(lab.sql('DELETE FROM inquiry_events')); assert.equal(Number((await row(`SELECT count(*) AS n FROM audit_events WHERE detail::text ~ '제목글자|말글자'`)).n), 0);
});
