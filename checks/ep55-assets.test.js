// 55편 확인: 반납했다고 해도 담당이 받아야 돌아온 것이고, 기간이 겹치는 예약은 DB 가 막는다.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startLab } from './helper.js';
import { main, ids } from './approvals-helper.js';

let lab, id, moon, lee, jung, kim, A;
const row = async (sql, p) => (await lab.sql(sql, p))[0];
const day = async (n) => (await row(`SELECT to_char((now() AT TIME ZONE 'Asia/Seoul')::date + $1::int, 'YYYY-MM-DD') AS d`, [n])).d;
const book = async (who, code, a, b) => { await who.get(`/assets/${A[code]}`); return who.post(`/assets/${A[code]}/loans`, { from_on: await day(a), due_on: await day(b) }); };
const last = async (code) => row('SELECT id::int AS id, status FROM asset_loans WHERE asset_id = $1 ORDER BY id DESC LIMIT 1', [A[code]]);
const act = async (who, no, what, f = {}) => { await who.get('/assets'); return who.post(`/assets/loans/${no}/${what}`, f); };
const line = async (who, code) => main((await who.get('/assets')).text).match(new RegExp(`<tr[^>]*data-asset="${code}"[^>]*>`))?.[0] || '';
const back = (no, n) => lab.sql('UPDATE asset_loans SET from_on = from_on - $2::int, due_on = due_on - $2::int WHERE id = $1', [no, n]);

before(async () => {
  lab = await startLab(); id = await ids(lab);
  A = Object.fromEntries((await lab.sql('SELECT id::int AS id, code FROM assets')).map((a) => [a.code, a.id]));
  [moon, lee, jung, kim] = await Promise.all(['moon', 'lee', 'jung', 'kim'].map((u) => lab.as(u)));
});
after(async () => { await lab.stop(); });

test('핵심: 예약 → 내줌 → 반납했어요 → 받았음, 담당이 받아야 돌아온 것이다', async () => {
  assert.match(await line(lee, 'NB-01'), /data-state="free"/); assert.equal((await book(lee, 'NB-01', 0, 3)).status, 302); const { id: no } = await last('NB-01');
  assert.match(await line(kim, 'NB-01'), /data-state="booked"/); assert.equal((await act(lee, no, 'hand')).status, 403); assert.equal((await act(moon, no, 'hand')).status, 302);
  assert.match(await line(kim, 'NB-01'), /data-state="out"/); assert.match(main((await kim.get('/assets')).text), /이도윤/);
  assert.equal((await act(lee, no, 'return', { place: '' })).status, 400); assert.equal((await act(lee, no, 'return', { place: '경영지원팀 선반' })).status, 302);
  assert.match(await line(kim, 'NB-01'), /data-state="returning"/); assert.equal((await act(lee, no, 'receive', { condition_note: '이상 없음' })).status, 403);
  assert.equal((await act(moon, no, 'receive', { condition_note: ' ' })).status, 400); assert.equal((await act(moon, no, 'receive', { condition_note: '이상 없음' })).status, 302);
  assert.equal((await last('NB-01')).status, 'returned'); assert.match(await line(kim, 'NB-01'), /data-state="free"/);
});

test('핵심: 겹치는 기간은 동시에 눌러도 하나만, 하루라도 겹치면 안 된다', async () => {
  await lee.get(`/assets/${A['NB-03']}`); await jung.get(`/assets/${A['NB-03']}`); const f = { from_on: await day(5), due_on: await day(8) };
  const r = await Promise.all([lee, jung, lee, jung].map((w) => w.post(`/assets/${A['NB-03']}/loans`, f))); assert.deepEqual(r.map((x) => x.status).sort(), [302, 409, 409, 409]);
  assert.equal((await book(kim, 'NB-03', 8, 9)).status, 409); assert.equal((await book(kim, 'NB-03', 9, 10)).status, 302);
  assert.match(await line(kim, 'NB-03'), /data-state="free"/, '앞으로의 예약은 오늘 비어 있는 것을 막지 않는다');
});

test('거부: 지난 날, 30일 넘게, 거꾸로 된 기간', async () => {
  for (const [a, b] of [[-1, 2], [0, 31], [5, 3], [61, 62]]) assert.equal((await book(kim, 'PJ-01', a, b)).status, 400, `${a}~${b}`);
});

test('경계: 앞 사람 것이 돌아오지 않았으면 다음 사람에게 내주지 못한다', async () => {
  await book(lee, 'NB-02', 0, 1); const a = await last('NB-02'); await act(moon, a.id, 'hand'); await back(a.id, 4);
  assert.match(await line(kim, 'NB-02'), /data-state="out"[^>]*data-late="1"/);
  assert.equal((await book(kim, 'NB-02', 0, 2)).status, 302); const b = await last('NB-02');
  const no = await act(moon, b.id, 'hand'); assert.equal(no.status, 409); assert.match(no.text, /이도윤/);
  assert.equal((await act(moon, a.id, 'receive', { condition_note: '충전기 없음' })).status, 302, '반납했어요 를 안 눌러도 담당은 받을 수 있다');
  assert.equal((await act(moon, b.id, 'hand')).status, 302);
});

test('경계: 시작하는 날 전에는 내주지 못하고, 예약은 본인이나 담당만 취소한다', async () => {
  await book(jung, 'PJ-01', 3, 4); const a = await last('PJ-01'); assert.equal((await act(moon, a.id, 'hand')).status, 409); assert.equal((await act(kim, a.id, 'cancel')).status, 403);
  assert.equal((await act(jung, a.id, 'cancel')).status, 302); assert.equal((await act(jung, a.id, 'cancel')).status, 409); assert.equal((await book(kim, 'PJ-01', 3, 4)).status, 302);
});

test('핵심: 둔 곳과 상태 메모는 담당과 본인만 본다', async () => {
  const at = `/assets/${A['NB-01']}`; for (const who of [moon, lee]) assert.match(main((await who.get(at)).text), /경영지원팀 선반/);
  const t = main((await kim.get(at)).text); assert.doesNotMatch(t, /경영지원팀 선반|이상 없음/); assert.match(t, /책임을 정하는 자료가 아닙니다/);
});

test('경계: 반납 확인 중이면 날짜가 지나도 늦음이라고 하지 않는다', async () => {
  const c = await last('NB-02'); await act(kim, c.id, 'return', { place: '제 책상' }); await back(c.id, 5);
  assert.match(await line(lee, 'NB-02'), /data-state="returning"[^>]*data-late="0"/); assert.match(main((await moon.get('/assets')).text), /담당이 확인할 것/);
  assert.match((await moon.get('/boards')).text.match(/href="\/assets"[^]*?<\/a>/)[0], /1/); assert.doesNotMatch((await kim.get('/boards')).text.match(/href="\/assets"[^]*?<\/a>/)[0], /\d/);
});

test('거부: 담당은 자기가 빌린 것을 받을 수 없고, 쓰는 중인 비품은 쓰지 않음으로 못 바꾼다', async () => {
  await book(moon, 'NB-01', 0, 1); const m = await last('NB-01'); await act(moon, m.id, 'hand'); await act(moon, m.id, 'return', { place: '선반' });
  assert.equal((await act(moon, m.id, 'receive', { condition_note: '이상 없음' })).status, 403);
  await moon.get('/assets'); assert.equal((await moon.post(`/assets/${A['NB-01']}/active`, { active: '0' })).status, 409); assert.equal((await lee.post(`/assets/${A['NB-01']}/active`, { active: '0' })).status, 403);
  assert.equal((await moon.post('/assets', { code: 'CAM-01', name: '카메라', note: '' })).status, 302); assert.equal((await moon.post('/assets', { code: 'CAM-01', name: '또', note: '' })).status, 409);
  const cam = (await row(`SELECT id FROM assets WHERE code = 'CAM-01'`)).id; assert.equal((await moon.post(`/assets/${cam}/active`, { active: '0' })).status, 302); await kim.get('/assets'); assert.equal((await kim.post(`/assets/${cam}/loans`, { from_on: await day(1), due_on: await day(2) })).status, 409);
});

test('거부: 기록은 지우거나 되돌릴 수 없고, 기록에 메모가 없다', async () => {
  await assert.rejects(lab.sql('DELETE FROM asset_loans')); await assert.rejects(lab.sql(`UPDATE asset_loans SET status = 'out' WHERE status = 'returned'`));
  const ev = await lab.sql(`SELECT action, detail::text AS d FROM audit_events WHERE action LIKE 'asset.%'`); for (const k of ['create', 'book', 'hand', 'return', 'receive', 'cancel', 'active']) assert.ok(ev.some((e) => e.action === `asset.${k}`), k);
  assert.ok(ev.every((e) => !/선반|이상|충전기|책상/.test(e.d)));
});
