// 99편 확인: 묶고 끝내는 것은 사람이 하고, 고쳤든 미뤘든 적은 사람에게 답이 간다.
import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { startLab } from './helper.js';
import { main, ids, hiddenFields } from './approvals-helper.js';
import { idOf } from './orders-helper.js';

const row = async (sql, p) => (await lab.sql(sql, p))[0];
const tagOf = (html, ...want) => (html.match(/<\w+[^>]*>/g) ?? []).find((t) => want.every((w) => t.includes(w))) ?? '';
const attr = (tag, name) => tag.match(new RegExp(`${name}="([^"]*)"`))?.[1];
let lab, id, kim, lee, choi, F;
const T = (n) => row('SELECT * FROM feedback_topics WHERE id = $1', [n]);
const say = async (who, f = {}) => { const h = hiddenFields((await who.get('/feedback/new?screen=stock')).text); const r = await who.post('/feedback', { ...h, screen: 'stock', doing: '하던일글자', stuck: '막힌곳글자', ...f }); if (r.status !== 302) return r.status; return Number((await row('SELECT max(id) AS n FROM feedbacks WHERE actor_id = $1', [id[who.name]])).n); };
const topic = async (f = {}) => { const h = hiddenFields((await choi.get('/feedback/inbox')).text); const key = h.submit_key ?? crypto.randomUUID(); const r = await choi.post('/feedback/topics', { ...h, submit_key: key, screen: 'stock', title: '창고를 다시 고른다', ...f }); return r.status === 302 ? idOf(r.location) : r.status; };
const act = async (n, what, f = {}, who = choi) => { await who.get(`/feedback/topics/${n}`); return who.post(`/feedback/topics/${n}/${what}`, { rev: String((await T(n)).rev), ...f }); };
const add = (n, one) => act(n, 'add', { feedback_id: String(one) });
const list = async (who = lee) => main((await who.get('/feedback')).text);
const alerts = async (who) => Number((await row('SELECT count(*) AS n FROM notifications WHERE user_id = $1', [id[who]])).n);
const home = async (who, n) => main((await who.get('/')).text).includes(`data-todo="feedback-${n}"`);

beforeEach(async () => { lab = await startLab(); id = await ids(lab); F = await import('../src/feedback.js'); [kim, lee, choi] = await Promise.all(['kim', 'lee', 'choi'].map(async (u) => Object.assign(await lab.as(u), { name: u }))); });

test('핵심: 쓰던 화면에서 바로 적고, 적은 글은 본인과 시스템 관리자만 본다', async () => {
  assert.match((await lee.get('/stock')).text, /href="\/feedback\/new\?screen=stock"/); const n = await say(lee); assert.match(main((await lee.get('/feedback/mine')).text), /막힌곳글자/); assert.doesNotMatch(main((await kim.get('/feedback/mine')).text), /막힌곳글자/); assert.equal((await kim.get('/feedback/inbox')).status, 404); assert.match(main((await choi.get('/feedback/inbox')).text), /막힌곳글자/); assert.equal(await home(choi, n), true); assert.equal(await home(lee, n), false);
  const t = await topic(); assert.equal((await add(t, n)).status, 302); assert.equal(await home(choi, n), false); const other = main((await kim.get(`/feedback/topics/${t}`)).text); assert.match(other, /창고를 다시 고른다/); assert.doesNotMatch(other, /막힌곳글자/); assert.doesNotMatch(other, /이도윤/); assert.match(main((await lee.get(`/feedback/topics/${t}`)).text), /막힌곳글자/);
});

test('핵심: 글 수와 사람 수를 따로 세고, 글이 많은 묶음이 먼저 나온다', async () => {
  const a = await topic(), b = await topic({ screen: 'approvals', title: '의견 칸이 작다' }); assert.equal((await add(a, await say(kim, { screen: 'approvals' }))).status, 400);
  assert.equal((await add(a, await say(kim))).status, 302); assert.equal((await add(a, await say(lee))).status, 302); for (let i = 0; i < 3; i++) assert.equal((await add(b, await say(kim, { screen: 'approvals' }))).status, 302);
  const h = await list(); const one = tagOf(h, `data-topic="${b}"`); assert.equal(attr(one, 'data-count'), '3'); assert.equal(attr(one, 'data-people'), '1'); assert.equal(attr(tagOf(h, `data-topic="${a}"`), 'data-people'), '2'); assert.ok(h.indexOf(`data-topic="${b}"`) < h.indexOf(`data-topic="${a}"`));
  const given = [{ id: 3, count: 1, people: 1 }, { id: 2, count: 4, people: 2 }, { id: 1, count: 1, people: 1 }]; assert.deepEqual(F.rankTopics(given).map((x) => x.id), [2, 1, 3]); assert.deepEqual(given.map((x) => x.id), [3, 2, 1], '받은 배열은 그대로');
});

test('핵심: 고쳤든 미뤘든 답을 적어야 끝나고, 적은 사람마다 알림이 하나 간다', async () => {
  const t = await topic(); for (let i = 0; i < 2; i++) await add(t, await say(lee)); await add(t, await say(kim)); const [l, k] = [await alerts('lee'), await alerts('kim')];
  assert.equal((await act(t, 'close', { status: 'held', result: '' })).status, 400); assert.equal((await act(t, 'close', { status: 'held', result: '미룬까닭글자' })).status, 302); assert.equal(await alerts('lee'), l + 1); assert.equal(await alerts('kim'), k + 1); assert.match(main((await lee.get('/feedback/mine')).text), /미룬까닭글자/); assert.match(await list(), /미룬까닭글자/);
  assert.equal((await act(t, 'close', { status: 'done', result: '고침' })).status, 409); assert.equal((await add(t, await say(lee))).status, 409); const inside = (await row('SELECT id FROM feedbacks WHERE topic_id = $1 LIMIT 1', [t])).id; assert.equal((await act(t, 'remove', { feedback_id: String(inside) })).status, 409);
});

test('경계: 글 하나는 묶음 하나에만, 빼면 다시 넣을 수 있고 글은 고칠 수 없다', async () => {
  const n = await say(lee), a = await topic(), b = await topic({ title: '둘째 묶음' }); assert.equal((await add(a, n)).status, 302); assert.equal((await add(b, n)).status, 409); assert.equal((await act(a, 'add', { feedback_id: '999999' })).status, 400); assert.equal((await act(a, 'remove', { feedback_id: String(n) })).status, 302); assert.equal((await add(b, n)).status, 302);
  const [p, q] = [await say(lee), await topic({ title: '셋째' })]; const rev = String((await T(q)).rev); const two = await Promise.all([1, 2].map(() => choi.post(`/feedback/topics/${q}/add`, { rev, feedback_id: String(p) }))); assert.deepEqual(two.map((r) => r.status).sort(), [302, 409]);
  const s = await say(lee), both = await Promise.all([a, b].map(async (x) => ({ x, rev: String((await T(x)).rev) }))); const race = await Promise.all(both.map(({ x, rev: v }) => choi.post(`/feedback/topics/${x}/add`, { rev: v, feedback_id: String(s) }))); assert.deepEqual(race.map((r) => r.status).sort(), [302, 409]);
  await assert.rejects(lab.sql(`UPDATE feedbacks SET stuck = '다른말' WHERE id = $1`, [n])); await assert.rejects(lab.sql('DELETE FROM feedbacks WHERE id = $1', [n]));
});

test('경계: 시스템 관리자만 묶고, 틀린 값과 꺼 둔 화면은 400', async () => {
  const t = await topic(); assert.equal((await act(t, 'close', { status: 'done', result: '고침' }, lee)).status, 404); assert.equal((await lee.post('/feedback/topics', { screen: 'stock', title: '남의 묶음', submit_key: crypto.randomUUID() })).status, 404); for (const f of [{ doing: '' }, { stuck: '' }, { doing: '가'.repeat(101) }, { stuck: '가'.repeat(201) }, { screen: 'nowhere' }, { screen: 'ops' }]) assert.equal(await say(lee, f), 400, JSON.stringify(Object.keys(f)));
  await lab.sql(`UPDATE features SET state = 'off', reason = '안 씀' WHERE key = 'vehicles'`); assert.equal(await say(lee, { screen: 'vehicles' }), 400); const n = await say(lee); await choi.get('/feedback/inbox'); assert.equal((await choi.post(`/feedback/${n}/blank`, { reason: '' })).status, 400); assert.equal((await choi.post(`/feedback/${n}/blank`, { reason: '고객 이름이 적힘' })).status, 302); assert.equal((await row('SELECT stuck FROM feedbacks WHERE id = $1', [n])).stuck, '(지움)'); assert.equal((await choi.post(`/feedback/${n}/blank`, { reason: '또' })).status, 409);
  const ev = JSON.stringify(await lab.sql(`SELECT * FROM audit_events WHERE action LIKE 'feedback.%'`)); assert.match(ev, /feedback\.create/); assert.match(ev, /feedback\.topic/); assert.doesNotMatch(ev, /막힌곳글자|하던일글자/);
});
afterEach(async () => { await lab?.stop(); });
