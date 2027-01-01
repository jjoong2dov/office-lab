// 100편 확인: 지금 상태와 적어 둔 글이 한 장에 나오고, 해 본 기록이 그때의 글과 버전에 이어진다.
import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { startLab } from './helper.js';
import { main, ids, hiddenFields } from './approvals-helper.js';

const row = async (sql, p) => (await lab.sql(sql, p))[0];
const tagOf = (html, ...want) => (html.match(/<\w+[^>]*>/g) ?? []).find((t) => want.every((w) => t.includes(w))) ?? '';
const attr = (tag, name) => tag.match(new RegExp(`${name}="([^"]*)"`))?.[1];
let lab, id, jung, choi, lee, H;
const ITEMS = ['start', 'pause', 'backup', 'error', 'rollback'];
const page = async (who = jung) => main((await who.get('/handbook')).text);
const part = (h, item) => h.split(/(?=<section[^>]*data-item=)/).find((x) => x.startsWith('<section') && x.slice(0, x.indexOf('>')).includes(`data-item="${item}"`)) ?? '';
const last = (item) => row('SELECT * FROM handbook_notes WHERE item = $1 ORDER BY version DESC LIMIT 1', [item]);
const note = async (item, body = '글하나글자', who = jung, f = {}) => { await who.get('/handbook'); return who.post(`/handbook/${item}/notes`, { based_on: String((await last(item))?.version ?? 0), body, submit_key: crypto.randomUUID(), ...f }); };
const attempt = async (item, result, memo = '', who = choi, f = {}) => { await who.get('/handbook'); return who.post(`/handbook/${item}/tries`, { note_id: String((await last(item))?.id ?? 0), result, memo, submit_key: crypto.randomUUID(), ...f }); };

beforeEach(async () => { lab = await startLab(); id = await ids(lab); H = await import('../src/handbook.js'); [jung, choi, lee] = await Promise.all(['jung', 'choi', 'lee'].map((u) => lab.as(u))); });

test('핵심: 다섯 가지의 지금 상태가 한 장에 나오고, 운영 담당과 시스템 관리자만 본다', async () => {
  const h = await page(); for (const x of ITEMS) { assert.notEqual(part(h, x), '', x); assert.match(part(h, x), /data-state/, x); } assert.match(part(h, 'backup'), /백업이 성공했다는 것과 되살릴 수 있다는 것은 다릅니다/); const { version } = JSON.parse((await jung.get('/healthz')).text); assert.ok(part(h, 'start').includes(version));
  assert.equal((await choi.get('/handbook')).status, 200); assert.equal((await choi.get('/ops/errors')).status, 404); assert.equal((await lee.get('/handbook')).status, 404); assert.equal((await note('start', '남의글글자', lee)).status, 404);
});

test('경계: 한 가지를 못 읽어도 나머지는 나온다', async () => {
  await lab.sql('ALTER TABLE releases RENAME TO releases_moved'); const h = await page(); assert.match(part(h, 'rollback'), /읽지 못함/); assert.doesNotMatch(part(h, 'pause'), /읽지 못함/); assert.doesNotMatch(part(h, 'error'), /읽지 못함/); await lab.sql('ALTER TABLE releases_moved RENAME TO releases');
  await note('pause'); await note('error'); const other = await last('error'); assert.equal((await attempt('pause', 'ok', '', choi, { note_id: String(other.id) })).status, 409);
});

test('핵심: 글을 고치면 차수가 오르고 앞 글이 남으며, 해 본 것은 새 글로 다시 센다', async () => {
  assert.equal((await note('error')).status, 302); assert.equal((await attempt('error', 'ok')).status, 302); let p = part(await page(), 'error'); assert.equal(attr(p, 'data-tries'), '1'); assert.match(p, /data-try="ok"/); assert.match(p, /최지우/);
  const old = await last('error'); assert.equal((await note('error', '둘째글글자')).status, 302); p = part(await page(), 'error'); assert.match(p, /둘째글글자/); assert.match(p, /data-old-note="1"/); assert.match(p, /글하나글자/); assert.equal(attr(p, 'data-tries'), '0'); assert.equal((await attempt('error', 'ok', '', choi, { note_id: String(old.id) })).status, 409); assert.equal((await note('error', '셋째', jung, { based_on: '1' })).status, 409);
  await assert.rejects(lab.sql(`UPDATE handbook_notes SET body = '바꿈' WHERE id = $1`, [old.id])); await assert.rejects(lab.sql('DELETE FROM handbook_tries'));
});

test('핵심: 막혔으면 어디서 막혔는지 적고, 그때 버전이 남는다', async () => {
  assert.equal((await attempt('pause', 'ok')).status, 409, '글이 없다'); await note('pause'); assert.equal((await attempt('pause', 'stuck', '')).status, 400); assert.equal((await attempt('pause', 'maybe')).status, 400); assert.equal((await attempt('pause', 'stuck', '막힌곳글자')).status, 302); const p = part(await page(), 'pause'); assert.match(p, /data-try="stuck"/); assert.match(p, /막힌곳글자/);
  const t = await row('SELECT * FROM handbook_tries'); const { version } = JSON.parse((await jung.get('/healthz')).text); assert.equal(t.app_version, version); assert.equal(Number(t.actor_id), id.choi);
});

test('핵심: 글이 있는 일이 준비된 것으로 세어진다', async () => {
  assert.equal(attr(tagOf(await page(), 'data-total="5"'), 'data-ready'), '0'); await note('start'); await note('backup'); const h = await page(); assert.equal(attr(tagOf(h, 'data-total="5"'), 'data-ready'), '2'); assert.equal(attr(part(h, 'start'), 'data-ready'), '1'); assert.equal(attr(part(h, 'error'), 'data-ready'), '0');
  assert.equal(H.isReady({ note: null, tries: [] }), false); assert.equal(H.isReady({ note: { id: 1, author_id: 4 }, tries: [{ result: 'ok', actor_id: 5 }] }), true);
});

test('경계: 같은 때 고치면 하나만 되고, 틀린 값은 400, 기록에 글이 안 남는다', async () => {
  const two = await Promise.all([[jung, '가나다'], [choi, '라마바']].map(([who, body]) => who.post('/handbook/start/notes', { based_on: '0', body, submit_key: crypto.randomUUID() }))); assert.deepEqual(two.map((r) => r.status).sort(), [302, 409]); assert.equal((await note('start', '')).status, 400); assert.equal((await note('start', '가'.repeat(1001))).status, 400); assert.equal((await note('nowhere', '글')).status, 404);
  const key = crypto.randomUUID(); assert.equal((await note('error', '한번만', jung, { submit_key: key })).status, 302); assert.equal((await note('error', '한번만', jung, { submit_key: key, based_on: '0' })).status, 302); assert.equal(Number((await row(`SELECT count(*) AS n FROM handbook_notes WHERE item = 'error'`)).n), 1); await note('backup', '비밀글글자'); await attempt('backup', 'stuck', '비밀까닭글자');
  const ev = JSON.stringify(await lab.sql(`SELECT * FROM audit_events WHERE action LIKE 'handbook.%'`)); assert.match(ev, /handbook\.note/); assert.match(ev, /handbook\.try/); assert.doesNotMatch(ev, /비밀글글자|비밀까닭글자/);
});
afterEach(async () => { await lab?.stop(); });
