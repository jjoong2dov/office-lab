// 86편 확인: 고른 항목만 적힌 증명서가 굳고, 번호와 글자가 모두 맞을 때만 낸 기록이 보인다.
import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { startLab } from './helper.js';
import { main, ids, hiddenFields } from './approvals-helper.js';
import { day, idOf } from './orders-helper.js';

let lab, id, kim, lee, moon, yoon, P;
const row = async (sql, p) => (await lab.sql(sql, p))[0];
const q = (n) => row(`SELECT *, to_char(issued_on, 'YYYY-MM-DD') AS issued_day FROM certificates WHERE id = $1`, [n]);
const ask = async (items = 'department,title', who = kim) => { const h = hiddenFields((await who.get('/certificates/new')).text); const r = await who.post('/certificates', { ...h, items }); return r.status === 302 ? idOf(r.location) : r.status; };
const act = async (who, n, what, f = {}) => { await who.get('/certificates'); return who.post(`/certificates/${n}/${what}`, { rev: String((await q(n)).rev), ...f }); };
const issue = async (items, who = kim) => { const n = await ask(items, who); const r = await act(moon, n, 'issue'); assert.equal(r.status, 302, main(r.text).slice(0, 300)); return n; };
let out;
const verify = async (cert_no, code) => { await out.get('/verify'); return out.post('/verify', { cert_no, code }); };
const result = (r) => r.text.match(/data-result="(\w+)"/)?.[1];
const issuedAgo = (n, d) => lab.sql(`ALTER TABLE certificates DISABLE TRIGGER USER`).then(() => lab.sql(`UPDATE certificates SET issued_on = (now() AT TIME ZONE 'Asia/Seoul')::date - $2::int WHERE id = $1`, [n, d])).then(() => lab.sql('ALTER TABLE certificates ENABLE TRIGGER USER'));

beforeEach(async () => { lab = await startLab(); id = await ids(lab); P = await import('../src/certificates.js'); [kim, lee, moon, yoon] = await Promise.all(['kim', 'lee', 'moon', 'yoon'].map((u) => lab.as(u))); out = lab.anon(); });
afterEach(async () => { await lab?.stop(); });

test('핵심: 고른 항목만 적히고, 부서를 옮겨도 이미 낸 것은 그대로다', async () => {
  const n = await issue('department'); const c = await q(n); assert.equal(c.status, 'issued'); assert.match(c.cert_no, /^C-\d{4}-\d{4,}$/); assert.match(c.code, /^[A-HJKMNP-Z2-9]{8}$/); let t = (await kim.get(`/certificates/${n}/print`)).text; assert.match(t, /data-field="department"/); assert.match(t, /영업팀/); assert.match(t, /연습용/); assert.doesNotMatch(t, /data-field="(title|hired)"/);
  await lab.sql('UPDATE users SET department_id = $2 WHERE id = $1', [id.kim, id.dev]); t = (await kim.get(`/certificates/${n}/print`)).text; assert.match(t, /영업팀/); await assert.rejects(lab.sql(`UPDATE certificates SET snapshot = '{}'::jsonb WHERE id = $1`, [n])); await assert.rejects(lab.sql(`UPDATE certificates SET code = 'AAAAAAAA' WHERE id = $1`, [n]));
});

test('핵심: 로그인 없이 번호와 글자가 모두 맞을 때만 낸 기록이 보인다', async () => {
  const c = await q(await issue('department,title')); const r = await verify(c.cert_no, c.code); assert.equal(r.status, 200); assert.equal(result(r), 'match'); assert.match(r.text, /김\*늘/); assert.doesNotMatch(r.text, /김하늘|영업팀|대리/); assert.match(r.text, /noindex/); assert.equal(result(await verify(` ${c.cert_no.toLowerCase()} `, c.code.toLowerCase())), 'match'); assert.equal(result(await verify(c.cert_no.replaceAll('-', ''), c.code)), 'match');
  const a = await verify(c.cert_no, 'AAAAAAAA'), b = await verify('C-2027-9999', c.code); for (const x of [a, b]) { assert.equal(x.status, 200); assert.equal(result(x), 'none'); assert.doesNotMatch(x.text, /김\*늘|위조/); } assert.equal((await verify('', '')).status, 400);
});

test('핵심: 확인되는 기간이 지나도 가짜라고 하지 않고, 취소가 먼저다', async () => {
  assert.equal(P.lookupOpen('2027-01-01', '2027-01-20'), true); assert.equal(P.lookupOpen('2027-01-01', '2027-04-02'), false); assert.deepEqual(['김하늘', '남궁가람', '이설', '봄'].map(P.maskName), ['김*늘', '남**람', '이*', '*']);
  const n = await issue('title'), c = await q(n); await issuedAgo(n, 91); const r = await verify(c.cert_no, c.code); assert.equal(result(r), 'closed'); assert.doesNotMatch(r.text, /김\*늘/); assert.equal((await act(moon, n, 'revoke', { reason: ' ' })).status, 400); assert.equal((await act(moon, n, 'revoke', { reason: '취소까닭글자' })).status, 302); const v = await verify(c.cert_no, c.code); assert.equal(result(v), 'revoked'); assert.doesNotMatch(v.text, /취소까닭글자/); assert.equal((await kim.get(`/certificates/${n}/print`)).status, 409);
});

test('핵심: 열 번 틀리면 맞는 것을 넣어도 잠시 막는다', async () => {
  const c = await q(await issue('title')); for (let i = 0; i < 10; i += 1) assert.equal((await verify(c.cert_no, 'BBBBBBBB')).status, 200, String(i)); assert.equal((await verify(c.cert_no, c.code)).status, 429); await lab.sql(`UPDATE certificate_tries SET tried_at = tried_at - interval '30 minutes'`); assert.equal(result(await verify(c.cert_no, c.code)), 'match');
});

test('경계: 내 것은 내가 못 내주고, 신청은 한 번에 하나다', async () => {
  const n = await ask('title', moon); assert.equal((await act(moon, n, 'issue')).status, 403); assert.equal(await ask('title', moon), 409); assert.equal((await act(yoon, n, 'issue')).status, 302); assert.equal((await act(yoon, n, 'issue')).status, 409); assert.ok((await ask('title', moon)) > 0, '낸 다음에는 또 신청한다');
  const k = await ask('title'); assert.equal((await act(kim, k, 'issue')).status, 403); assert.equal((await act(kim, k, 'withdraw')).status, 302); assert.equal((await q(k)).status, 'withdrawn'); assert.equal((await act(moon, k, 'issue')).status, 409);
});

test('경계: 입사일이 없으면 고를 수 없고, 모르는 항목은 400', async () => {
  assert.equal(await ask('salary'), 400); await lab.sql('UPDATE users SET hired_on = NULL WHERE id = $1', [id.kim]); assert.equal(await ask('hired'), 400); const n = await ask(''); assert.ok(n > 0); await act(moon, n, 'issue'); const t = (await kim.get(`/certificates/${n}/print`)).text; assert.match(t, /김하늘/); assert.match(t, /data-field="issued"/); assert.doesNotMatch(t, /data-field="(department|title|hired)"/);
});

test('거부: 남의 증명서는 없는 주소이고, 확인 화면에 회사 안의 것이 안 보인다', async () => {
  const n = await issue('title'); assert.equal((await lee.get(`/certificates/${n}`)).status, 404); assert.equal((await lee.get(`/certificates/${n}/print`)).status, 404); assert.equal((await kim.get('/certificates?box=all')).status, 403); assert.equal((await moon.get(`/certificates/${n}`)).status, 200); const t = (await out.get('/verify')).text; assert.doesNotMatch(t, /게시판|전화 메모|로그아웃/); assert.notEqual((await out.get('/certificates')).status, 200); const v = await verify((await q(n)).cert_no, (await q(n)).code); assert.doesNotMatch(v.text, /게시판|로그아웃/);
});

test('경계: 두 번 눌러도 한 건, 옛 화면이면 409, 기록에 이름과 글자가 없다', async () => {
  const h = hiddenFields((await kim.get('/certificates/new')).text); const r = await Promise.all([1, 2].map(() => kim.post('/certificates', { ...h, items: 'title' }))); assert.ok(r.every((x) => x.status === 302), r.map((x) => x.status).join()); assert.equal(r[0].location, r[1].location); const n = idOf(r[0].location); assert.equal((await act(moon, n, 'issue', { rev: '99' })).status, 409); const two = await Promise.all([moon, yoon].map(async (w) => { await w.get('/certificates'); return w; })); const rev = String((await q(n)).rev); const s = await Promise.all(two.map((w) => w.post(`/certificates/${n}/issue`, { rev }))); assert.deepEqual(s.map((x) => x.status).sort(), [302, 409]); const c = await q(n); await verify(c.cert_no, c.code); assert.equal(Number((await row(`SELECT count(*) AS n FROM audit_events WHERE detail::text LIKE '%' || $1 || '%' OR detail::text LIKE '%' || $2 || '%' OR detail::text LIKE '%김하늘%'`, [c.code, c.cert_no])).n), 0);
});
