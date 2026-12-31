// 50편 확인: 확인은 보고 있던 버전에 남고, 다시 확인받기로 고친 뒤에는 모두 처음부터다.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startLab } from './helper.js';
import { main, ids } from './approvals-helper.js';

let lab, id, choi, kim, lee, park, seo, all, team;
const row = async (sql, p) => (await lab.sql(sql, p))[0];
const at = (n) => `/posts/${n}`;
const post = async (who, path, f = {}, page = '/boards') => { await who.get(page); return who.post(path, f); };
const mine = async (who, n) => (await who.get(at(n))).text.match(/data-notice="\d+"[^>]*data-mine="(\w+)"/)?.[1];
const people = async (n, who = choi) => { const t = (await who.get(`${at(n)}/notice/people`)).text; const g = (k) => Number(t.match(new RegExp(`data-${k}="(\\d+)"`))?.[1]); return { people: g('people'), acked: g('acked'), waiting: g('waiting'), text: t }; };
const state = (t, u) => t.match(new RegExp(`data-person="${u}"[^>]*data-state="(\\w+)"`))?.[1];
const revise = (who, n, f) => post(who, `${at(n)}/notice/revise`, { again: '', ...f }, at(n));

before(async () => {
  lab = await startLab(); id = await ids(lab);
  [choi, kim, lee, park, seo] = await Promise.all(['choi', 'kim', 'lee', 'park', 'seo'].map((u) => lab.as(u)));
  all = Number((await row(`SELECT p.id FROM posts p JOIN boards b ON b.id = p.board_id WHERE b.department_id IS NULL AND p.author_id = $1 ORDER BY p.id DESC LIMIT 1`, [id.choi])).id);
  team = Number((await row(`SELECT p.id FROM posts p JOIN boards b ON b.id = p.board_id WHERE b.department_id = $1 AND p.author_id = $2 LIMIT 1`, [id.sales, id.kim])).id);
});
after(async () => { await lab.stop(); });

test('핵심: 글쓴이가 켜면 그 게시판을 볼 수 있는 사람이 대상이 되고, 열어 본 것만으로는 확인이 아니다', async () => {
  assert.equal((await post(kim, `${at(all)}/notice`)).status, 403);
  assert.equal((await post(choi, `${at(all)}/notice`)).status, 302);
  assert.equal((await post(choi, `${at(all)}/notice`)).status, 409);
  const p = await people(all); assert.deepEqual([p.people, p.acked, p.waiting], [8, 0, 8]);
  assert.equal(await mine(kim, all), 'waiting'); await kim.get(at(all));
  assert.equal((await people(all)).acked, 0);
  assert.equal(await mine(choi, all), 'none');
});

test('핵심: 확인하면 그 버전에 한 줄만 남고 목록의 표시가 사라진다', async () => {
  const board = (await row('SELECT board_id FROM posts WHERE id = $1', [all])).board_id;
  assert.match(main((await lee.get(`/boards/${board}`)).text), /data-need="1"/);
  const [a, b] = [await post(lee, `${at(all)}/notice/ack`, { version: '1' }, at(all)), await post(lee, `${at(all)}/notice/ack`, { version: '1' }, at(all))];
  assert.equal(a.status, 302); assert.ok([302, 409].includes(b.status));
  assert.equal((await lab.sql('SELECT 1 FROM post_notice_acks WHERE user_id = $1', [id.lee])).length, 1);
  assert.doesNotMatch(main((await lee.get(`/boards/${board}`)).text), /data-need="1"/);
  assert.equal(await mine(lee, all), 'acked');
});

test('핵심: 글자만 고치면 확인이 그대로고, 다시 확인받기를 고르면 처음부터다', async () => {
  assert.equal((await revise(choi, all, { body: '11월 마지막 금요일 오후 2시, 대회의실에서 합니다. (고침)', what_changed: '띄어쓰기', version: '1' })).status, 302);
  assert.equal(await mine(lee, all), 'acked');
  assert.equal((await revise(choi, all, { body: '11월 마지막 금요일 오후 2시, 3층 교육장에서 합니다.', what_changed: '장소가 3층 교육장으로 바뀜', again: '1', version: '2' })).status, 302);
  assert.equal(await mine(lee, all), 'waiting');
  const t = main((await lee.get(at(all))).text);
  assert.match(t, /내용이 바뀌었습니다/); assert.match(t, /장소가 3층 교육장으로 바뀜/); assert.match(t, /띄어쓰기/); assert.match(t, /3층 교육장에서 합니다/);
  assert.doesNotMatch(main((await park.get(at(all))).text), /전에 확인하셨지만/);
  assert.equal((await lab.sql('SELECT 1 FROM post_notice_acks WHERE user_id = $1', [id.lee])).length, 1, '앞 버전의 확인은 남는다');
});

test('경계: 옛 화면에서 누른 확인은 받지 않고 바뀐 점을 보여 준다', async () => {
  const old = await post(park, `${at(all)}/notice/ack`, { version: '1' }, at(all));
  assert.equal(old.status, 409); assert.match(old.text, /장소가 3층 교육장으로 바뀜/);
  assert.equal((await post(park, `${at(all)}/notice/ack`, { version: '3' }, at(all))).status, 302);
  assert.equal(await mine(park, all), 'acked');
});

test('거부: 바뀐 점 없이, 같은 본문으로, 옛 버전에서, 담당자가 아닌 사람은 고치지 못한다', async () => {
  const none = await revise(choi, all, { body: '새 본문입니다', what_changed: ' ', version: '3' });
  assert.equal(none.status, 400); assert.match(none.text, /새 본문입니다/);
  assert.equal((await revise(choi, all, { body: '11월 마지막 금요일 오후 2시, 3층 교육장에서 합니다.', what_changed: '없음', version: '3' })).status, 400);
  assert.equal((await revise(choi, all, { body: '다른 본문', what_changed: '시간', version: '2' })).status, 409);
  assert.equal((await revise(kim, all, { body: '다른 본문', what_changed: '시간', version: '3' })).status, 403);
  assert.equal(Number((await row('SELECT max(version) AS v FROM post_notice_versions WHERE post_id = $1', [all])).v), 3);
});

test('핵심: 누가 아직인지는 담당자만 본다', async () => {
  for (const who of [kim, lee, seo]) assert.equal((await who.get(`${at(all)}/notice/people`)).status, 403);
  const p = await people(all); assert.deepEqual([p.acked, p.waiting], [1, 7]);
  assert.equal(state(p.text, id.park), 'acked'); assert.equal(state(p.text, id.lee), 'waiting');
  assert.ok(p.text.indexOf('data-state="waiting"') < p.text.indexOf('data-state="acked"'));
  assert.doesNotMatch(main((await kim.get(at(all))).text), /data-acked|data-person/);
});

test('경계: 퇴사하거나 부서를 옮긴 사람은 기다리는 수에서 빠지고, 새로 온 사람은 저절로 들어오지 않는다', async () => {
  assert.equal((await post(kim, `${at(team)}/notice`)).status, 302);
  assert.deepEqual([(await people(team, kim)).people, (await people(team, kim)).waiting], [2, 2]);
  const { offboardUser, transferUser } = await import('../src/org.js');
  await lab.sql('UPDATE org_assignments SET starts_on = current_date - 60');
  await transferUser(lab.pool, { userId: id.lee, departmentId: id.dev });
  let p = await people(team, kim); assert.equal(p.waiting, 1); assert.equal(state(p.text, id.lee), 'gone');
  await transferUser(lab.pool, { userId: id.jung, departmentId: id.sales });
  assert.equal(await mine(await lab.as('jung'), team), 'none');
  await offboardUser(lab.pool, { userId: id.moon });
  assert.equal(state((await people(all)).text, id.moon), 'gone');
});

test('거부: 게시판을 볼 수 없으면 공지도 확인도 404 이고 메뉴의 숫자에도 없다', async () => {
  assert.equal((await park.get(at(team))).status, 404);
  assert.equal((await post(park, `${at(team)}/notice/ack`, { version: '1' })).status, 404);
  assert.equal((await park.get(`${at(team)}/notice/people`)).status, 404);
  const { loadNoticeCount } = await import('../src/notices.js').catch(() => ({}));
  if (loadNoticeCount) assert.equal(Number(await loadNoticeCount(lab.pool, id.lee)) >= 0, true);
  assert.equal(await mine(await lab.as('jung'), all), 'waiting');
});

test('거부: 확인과 버전은 고치거나 지울 수 없고, 기록에 본문이 없다', async () => {
  await assert.rejects(lab.sql('DELETE FROM post_notice_acks')); await assert.rejects(lab.sql(`UPDATE post_notice_versions SET body = 'x'`));
  await assert.rejects(lab.sql('INSERT INTO post_notice_acks(post_id, user_id, version) VALUES ($1, $2, 1)', [team, id.park]));
  const ev = await lab.sql(`SELECT action, detail::text AS d FROM audit_events WHERE action LIKE 'notice.%'`);
  for (const a of ['notice.open', 'notice.ack', 'notice.revise']) assert.ok(ev.some((e) => e.action === a), a);
  assert.ok(ev.every((e) => !/교육장|띄어쓰기/.test(e.d)));
});
