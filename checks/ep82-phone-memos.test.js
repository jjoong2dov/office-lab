// 82편 확인: 본 것과 다시 건 것과 마친 것이 따로 남고, 안 보면 대신 챙길 사람에게 보인다.
import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { startLab } from './helper.js';
import { main, ids, hiddenFields } from './approvals-helper.js';
import { day, idOf } from './orders-helper.js';

let lab, id, kim, lee, moon, seo, park, P;
const row = async (sql, p) => (await lab.sql(sql, p))[0];
const q = (n) => row('SELECT * FROM phone_memos WHERE id = $1', [n]);
const body = (f = {}) => ({ to_id: String(id.kim), backup_id: String(id.lee), caller: '가람 손님', phone: '010-0000-4821', about: '견적 문의', call_by: '', ...f });
const make = async (f = {}, who = moon) => { const h = hiddenFields((await who.get('/memos/new')).text); const r = await who.post('/memos', { ...h, ...body(f) }); return r.status === 302 ? idOf(r.location) : r.status; };
const act = async (who, n, what, f = {}) => { await who.get('/memos'); return who.post(`/memos/${n}/${what}`, { rev: String((await q(n)).rev), ...f }); };
const line = async (who, box, n) => main((await who.get(`/memos?box=${box}`)).text).match(new RegExp(`<tr[^>]*data-memo="${n}"[^>]*>`))?.[0] ?? '';
const home = async (who, n) => new RegExp(`data-todo="memo-${n}"`).test(main((await who.get('/')).text));
const ago = (n, min) => lab.sql(`UPDATE phone_memos SET created_at = now() - make_interval(mins => $2) WHERE id = $1`, [n, min]);
const kinds = async (n) => (await lab.sql('SELECT kind FROM phone_memo_events WHERE memo_id = $1 ORDER BY id', [n])).map((r) => r.kind);

beforeEach(async () => { lab = await startLab(); id = await ids(lab); P = await import('../src/phone-memos.js'); [kim, lee, moon, seo, park] = await Promise.all(['kim', 'lee', 'moon', 'seo', 'park'].map((u) => lab.as(u))); });
afterEach(async () => { await lab?.stop(); });

test('핵심: 적으면 받을 사람 홈에 나오고, 봤다고 해도 마친 것은 아니다', async () => {
  const n = await make(); assert.equal(await home(kim, n), true); await kim.get(`/memos/${n}`); assert.equal((await q(n)).seen_at, null, '열기만 해서는 본 것이 아니다'); assert.match(await line(kim, 'mine', n), /data-seen="0"/);
  assert.equal((await act(kim, n, 'seen')).status, 302); const x = await q(n); assert.ok(x.seen_at); assert.equal(x.status, 'wait'); assert.equal(await home(kim, n), true); assert.match(await line(kim, 'mine', n), /data-seen="1"/); assert.equal((await act(kim, n, 'seen')).status, 409);
});

test('핵심: 안 받은 것은 몇 번째인지 세고, 마쳐야 홈에서 사라진다', async () => {
  const n = await make(); assert.equal((await act(kim, n, 'tried')).status, 302); assert.equal((await act(kim, n, 'tried')).status, 302); let x = await q(n); assert.equal(x.status, 'tried'); assert.equal(Number(x.tries), 2); assert.ok(x.seen_at, '걸었으면 본 것이다'); assert.equal(await home(kim, n), true);
  assert.equal((await act(kim, n, 'done')).status, 302); x = await q(n); assert.equal(x.status, 'done'); assert.equal(await home(kim, n), false); assert.equal((await act(kim, n, 'tried')).status, 409); const k = await kinds(n); assert.equal(k[0], 'write'); assert.equal(k.filter((v) => v === 'tried').length, 2); assert.equal(k.at(-1), 'done');
});

test('핵심: 대신 챙길 사람에게는 때가 되면 보인다', async () => {
  const at = (min) => ({ seen_at: null, created_at: new Date(Date.now() - min * 60000), to_left: false }), now = new Date(); assert.equal(P.backupTurn(at(10), now), false); assert.equal(P.backupTurn(at(180), now), true); assert.equal(P.backupTurn({ ...at(180), seen_at: now }, now), false); assert.equal(P.backupTurn({ ...at(1), to_left: true }, now), true);
  const n = await make(); assert.equal((await lee.get(`/memos/${n}`)).status, 404); assert.equal((await act(lee, n, 'done')).status, 404); await ago(n, 180); assert.equal((await lee.get(`/memos/${n}`)).status, 200); assert.notEqual(await line(lee, 'backup', n), ''); assert.equal(await home(lee, n), true);
  await act(kim, n, 'seen'); assert.equal((await lee.get(`/memos/${n}`)).status, 404, '받을 사람이 봤으면 다시 안 보인다');
});

test('핵심: 대신 챙긴 사람이 적으면 누가 했는지 남고 계속 보인다', async () => {
  const n = await make(); await ago(n, 180); assert.equal((await act(lee, n, 'done')).status, 302); assert.equal((await q(n)).status, 'done'); assert.equal((await lee.get(`/memos/${n}`)).status, 200); assert.match(main((await kim.get(`/memos/${n}`)).text), /이도윤/); assert.equal(await home(kim, n), false);
  const m = await make({}, lee); assert.equal((await lee.get(`/memos/${m}`)).status, 200, '적은 사람이라 보인다'); assert.equal((await act(lee, m, 'done')).status, 403, '아직 대신 챙길 때가 아니다');
});

test('거부: 부서장도 다른 부서도 볼 수 없다. 거두는 것은 적은 사람만', async () => {
  const n = await make(); for (const w of [seo, park]) assert.equal((await w.get(`/memos/${n}`)).status, 404); assert.equal((await act(moon, n, 'done')).status, 403); assert.equal((await act(kim, n, 'drop')).status, 403); assert.equal((await act(moon, n, 'drop')).status, 302); assert.equal((await q(n)).status, 'drop'); assert.equal(await home(kim, n), false); assert.equal((await act(kim, n, 'done')).status, 409);
});

test('경계: 받을 사람과 대신 챙길 사람은 같은 부서의 다른 사람이고, 번호는 숫자와 - 만', async () => {
  assert.equal(await make({ backup_id: String(id.park) }), 400); assert.equal(await make({ backup_id: String(id.kim) }), 400); assert.equal(await make({ to_id: String(id.moon), backup_id: String(id.han) }), 400, '나에게는 못 적는다');
  for (const phone of ['', '전화', '123', '1234567890123456']) assert.equal(await make({ phone }), 400, phone); assert.equal(await make({ caller: ' ' }), 400); assert.equal(await make({ about: 'ㄱ'.repeat(201) }), 400); assert.equal(await make({ call_by: `${await day(lab, -1)}T10:00` }), 400); assert.equal(await make({ call_by: `${await day(lab, 16)}T10:00` }), 400); assert.ok((await make({ call_by: `${await day(lab, 2)}T10:00` })) > 0);
});

test('경계: 다시 걸 때가 지나면 늦음이고, 끝난 지 30일이 지나면 글을 지운다', async () => {
  const n = await make({ call_by: `${await day(lab, 1)}T10:00` }); assert.match(await line(kim, 'mine', n), /data-late="0"/); await lab.sql(`UPDATE phone_memos SET call_by = now() - interval '1 hour' WHERE id = $1`, [n]); assert.match(await line(kim, 'mine', n), /data-late="1"/);
  const m = await make({ caller: '남을이름' }); for (const x of [n, m]) await act(kim, x, 'done'); await lab.sql(`UPDATE phone_memos SET closed_at = now() - interval '31 days' WHERE id = $1`, [n]); await lab.sql(`UPDATE phone_memos SET closed_at = now() - interval '29 days' WHERE id = $1`, [m]); await kim.get('/memos'); const a = await q(n), b = await q(m); assert.deepEqual([a.caller, a.phone, a.about], [null, null, null]); assert.equal(a.status, 'done'); assert.equal(b.caller, '남을이름'); assert.equal((await kim.get(`/memos/${n}`)).status, 200);
});

test('경계: 두 번 눌러도 한 건, 옛 화면이면 409, 이력은 고칠 수 없고 감사 기록에 글이 없다', async () => {
  const h = hiddenFields((await moon.get('/memos/new')).text), f = { ...h, ...body({ caller: '이름글자', phone: '1357-2468', about: '용건글자' }) }; const r = await Promise.all([1, 2].map(() => moon.post('/memos', f))); assert.ok(r.every((x) => x.status === 302)); assert.equal(r[0].location, r[1].location); const n = idOf(r[0].location);
  assert.equal((await act(kim, n, 'done', { rev: '99' })).status, 409); await assert.rejects(lab.sql('DELETE FROM phone_memo_events')); await assert.rejects(lab.sql(`UPDATE phone_memo_events SET kind = 'done'`)); assert.equal(Number((await row(`SELECT count(*) AS n FROM audit_events WHERE detail::text ~ '이름글자|용건글자|1357'`)).n), 0); assert.doesNotMatch(main((await kim.get('/')).text), /이름글자|1357-2468/);
});
