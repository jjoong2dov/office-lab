// 87편 확인: 모두 되는 날만 남고, 답 안 한 사람을 되는 것으로 치지 않는다.
import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { startLab } from './helper.js';
import { main, ids, hiddenFields } from './approvals-helper.js';
import { day, idOf } from './orders-helper.js';

let lab, id, C, P, D;
const N = ['lee', 'kim', 'seo', 'park'];
const row = async (sql, p) => (await lab.sql(sql, p))[0];
const q = (n) => row(`SELECT *, to_char(decided_day, 'YYYY-MM-DD') AS decided FROM date_polls WHERE id = $1`, [n]);
const make = async (f = {}, who = C.lee) => { const h = hiddenFields((await who.get('/polls/new')).text); const r = await who.post('/polls', { ...h, title: '준비 회의', days: D.join(','), people: N.map((u) => id[u]).join(','), must: [id.lee, id.seo].join(','), closes_on: await day(lab, 3), ...f }); return r.status === 302 ? idOf(r.location) : r.status; };
const say = async (u, n, no = []) => { await C[u].get('/polls'); return C[u].post(`/polls/${n}/answer`, Object.fromEntries(D.map((d, i) => [`day_${d}`, no.includes(i) ? 'no' : 'yes']))); };
const act = async (u, n, what, f = {}) => { await C[u].get('/polls'); return C[u].post(`/polls/${n}/${what}`, { rev: String((await q(n)).rev), ...f }); };
const page = async (n, u = 'lee') => main((await C[u].get(`/polls/${n}`)).text);
const states = (t) => D.map((d) => t.match(new RegExp(`<tr[^>]*data-day="${d}"[^>]*>`))[0].match(/data-state="(\w+)"/)[1]);
const leftN = (t) => Number(t.match(/data-left="(\d+)"/)[1]);
const home = async (u, n) => new RegExp(`data-todo="poll-${n}"`).test(main((await C[u].get('/')).text));

beforeEach(async () => { lab = await startLab(); id = await ids(lab); P = await import('../src/date-polls.js'); C = {}; for (const u of [...N, 'moon']) C[u] = await lab.as(u); D = await Promise.all([7, 8, 9].map((n) => day(lab, n))); });
afterEach(async () => { await lab?.stop(); });

test('핵심: 모두 되는 날은 남고, 한 명이라도 안 되면 빠지고, 답을 기다리는 날은 따로다', async () => {
  const a = '2027-03-02', b = '2027-03-03', p = [{ id: 1, must: true, answers: { [a]: true, [b]: false } }, { id: 2, must: true, answers: { [a]: true, [b]: true } }]; assert.deepEqual(P.dayStates([a, b], p).map((x) => [x.day, x.state, x.yes, x.no, x.waiting]), [[a, 'ok', 2, 0, 0], [b, 'out', 1, 1, 0]]); assert.deepEqual(P.dayStates([a, b], [...p, { id: 3, must: true, answers: null }]).map((x) => [x.state, x.waiting]), [['wait', 1], ['out', 1]]);
  const n = await make(); assert.deepEqual(states(await page(n)), ['wait', 'wait', 'wait']); await say('lee', n); await say('kim', n, [0]); let t = await page(n); assert.deepEqual(states(t), ['out', 'wait', 'wait']); assert.equal(leftN(t), 2); assert.match(t, /박서준/); await say('seo', n, [1]); await say('park', n); t = await page(n); assert.deepEqual(states(t), ['out', 'out', 'ok']); assert.equal(leftN(t), 1);
});

test('핵심: 하나도 안 남으면 없다고 적고, 누가 안 되는지는 보이지만 까닭 칸은 없다', async () => {
  const n = await make(); await say('lee', n, [0]); await say('kim', n); await say('seo', n, [1]); await say('park', n, [2]); const t = await page(n, 'kim'); assert.equal(leftN(t), 0); assert.match(t, /모두 되는 날이 없습니다/); assert.match(t, /서민재/); const open = await make({ title: '다른 회의' }); assert.doesNotMatch(await page(open, 'kim'), /<textarea|name="(reason|note|why)"/, '답하는 사람의 화면');
});

test('핵심: 답 안 한 사람 홈에 나오고, 모두 답하면 연 사람이 정할 차례다', async () => {
  const n = await make(); assert.equal(await home('kim', n), true); await say('kim', n); assert.equal(await home('kim', n), false); for (const u of ['lee', 'seo', 'park']) await say(u, n); assert.equal(await home('lee', n), true); assert.equal((await say('kim', n, [0, 1])).status, 302, '끝나기 전에는 바꾼다'); assert.deepEqual(states(await page(n)), ['out', 'out', 'ok']);
});

test('핵심: 정하면 끝이고, 안 되는 사람이 있는 날은 까닭을 적는다', async () => {
  const n = await make(); await say('lee', n); await say('kim', n, [0]); assert.equal((await act('kim', n, 'decide', { day: D[1] })).status, 403); assert.equal((await act('lee', n, 'decide', { day: D[0] })).status, 400); assert.equal((await act('lee', n, 'decide', { day: await day(lab, 20), reason: 'x' })).status, 400); assert.equal((await act('lee', n, 'decide', { day: D[0], reason: '내용은 따로 알림' })).status, 302); const x = await q(n); assert.equal(x.status, 'decided'); assert.equal(x.decided, D[0]); assert.equal((await say('seo', n)).status, 409); assert.equal((await act('lee', n, 'must', { must: String(id.kim) })).status, 409); assert.match(await page(n, 'kim'), /회의실/); assert.equal(await home('seo', n), false);
});

test('경계: 답하는 날이 지나면 못 답하고, 하나라도 빠지면 400', async () => {
  const n = await make(); assert.equal((await C.kim.post(`/polls/${n}/answer`, { [`day_${D[0]}`]: 'yes' })).status, 400); assert.equal((await C.kim.post(`/polls/${n}/answer`, Object.fromEntries(D.map((d) => [`day_${d}`, 'maybe'])))).status, 400); await lab.sql(`UPDATE date_polls SET closes_on = (now() AT TIME ZONE 'Asia/Seoul')::date WHERE id = $1`, [n]); assert.equal((await say('kim', n)).status, 302, '그날까지는 된다'); await lab.sql(`UPDATE date_polls SET closes_on = closes_on - 1 WHERE id = $1`, [n]); assert.equal((await say('seo', n)).status, 409); assert.match(main((await C.kim.get('/polls')).text), new RegExp(`<tr[^>]*data-poll="${n}"[^>]*data-status="closed"`)); assert.equal((await act('lee', n, 'decide', { day: D[0] })).status, 302, '지난 뒤에도 정한다');
});

test('경계: 퇴사한 사람은 세지 않고, 꼭 와야 하는 사람을 바꾸면 이력에 남는다', async () => {
  const n = await make(); for (const u of ['lee', 'kim', 'seo']) await say(u, n, u === 'kim' ? [0] : []); await lab.sql(`UPDATE users SET status = 'left', left_on = (now() AT TIME ZONE 'Asia/Seoul')::date WHERE id = ANY($1::bigint[])`, [[id.kim, id.park]]); assert.deepEqual(states(await page(n)), ['ok', 'ok', 'ok']); assert.equal((await act('seo', n, 'must', { must: String(id.seo) })).status, 403); assert.equal((await act('lee', n, 'must', { must: '' })).status, 400); assert.equal((await act('lee', n, 'must', { must: String(id.moon) })).status, 400); assert.equal((await act('lee', n, 'must', { must: String(id.seo) })).status, 302); assert.deepEqual((await lab.sql('SELECT kind FROM date_poll_events WHERE poll_id = $1 ORDER BY id', [n])).map((r) => r.kind), ['open', 'must']);
});

test('거부: 답할 사람이 아니면 없는 주소이고, 틀린 칸은 400', async () => {
  const n = await make(); assert.equal((await C.moon.get(`/polls/${n}`)).status, 404); assert.equal((await say('moon', n)).status, 404); for (const f of [{ title: ' ' }, { days: D[0] }, { days: `${D[0]},${D[0]}` }, { days: [D[0], await day(lab, 61)].join(',') }, { days: [await day(lab, -1), D[0]].join(',') }, { must: '' }, { must: String(id.moon) }, { people: '99999' }, { closes_on: await day(lab, 8) }, { closes_on: await day(lab, -1) }]) assert.equal(await make(f), 400, JSON.stringify(f));
});

test('경계: 두 번 눌러도 한 건, 옛 화면이면 409, 이력은 고칠 수 없고 감사 기록에 글이 없다', async () => {
  const h = hiddenFields((await C.lee.get('/polls/new')).text), f = { ...h, title: '제목글자', days: D.join(','), people: String(id.kim), must: String(id.lee), closes_on: await day(lab, 1) }; const r = await Promise.all([1, 2].map(() => C.lee.post('/polls', f))); assert.ok(r.every((x) => x.status === 302)); assert.equal(r[0].location, r[1].location); const n = idOf(r[0].location); assert.equal((await act('lee', n, 'close', { rev: '99' })).status, 409); assert.equal((await act('lee', n, 'close')).status, 302); assert.equal((await say('kim', n)).status, 409); await assert.rejects(lab.sql('DELETE FROM date_poll_events')); await assert.rejects(lab.sql('DELETE FROM date_poll_days')); assert.equal(Number((await row(`SELECT count(*) AS n FROM audit_events WHERE detail::text LIKE '%제목글자%'`)).n), 0);
});
