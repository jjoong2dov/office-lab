// 23편 확인: 알림은 그 사람에게만 가고, 할 일의 기준은 여전히 결재 문서다.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startLab } from './helper.js';
import { ids, submitDoc, openForm, submitWith, act, docId, line, main } from './approvals-helper.js';

let lab, id;
before(async () => { lab = await startLab(); id = await ids(lab); });
after(async () => { await lab.stop(); });

const send = (who, names, extra = {}) => submitDoc(who, null, { title: '거래처 선물 구매', approver_ids: line(id, ...names), ...extra });
const approve = (who, loc) => act(who, loc, 'approve', { note: '' });
const reject = (who, loc) => act(who, loc, 'reject', { note: '금액을 확인해 주세요.' });
const notes = (loc) => lab.sql(`SELECT u.username || ':' || n.kind || ':' || n.step_no AS k, n.read_at IS NOT NULL AS seen
  FROM notifications n JOIN users u ON u.id = n.user_id WHERE n.doc_id = $1 ORDER BY n.id`, [docId(loc)]);
const keys = async (loc) => (await notes(loc)).map((n) => n.k);
const counts = async (who) => {
  const html = (await who.get('/boards')).text;
  return Object.fromEntries(['unread', 'todo'].map((k) => [k, Number(html.match(new RegExp(`data-count="${k}"[^>]*>\\s*(\\d+)`))?.[1])]));
};
const inbox = async (who) => main((await who.get('/notifications')).text);

test('정상: 차례가 된 사람에게만 알리고, 끝나면 올린 사람에게 알린다', async () => {
  const [lee, seo, yoon, kim] = [await lab.as('lee'), await lab.as('seo'), await lab.as('yoon'), await lab.as('kim')];
  const r = await send(lee, ['seo', 'yoon']);
  assert.deepEqual(await keys(r.location), ['seo:turn:1']);
  await approve(seo, r.location);
  assert.deepEqual(await keys(r.location), ['seo:turn:1', 'yoon:turn:2'], '중간 승인은 올린 사람에게 알리지 않는다');
  await approve(yoon, r.location);
  assert.deepEqual(await keys(r.location), ['seo:turn:1', 'yoon:turn:2', 'lee:approved:0']);
  assert.match(await inbox(lee), /거래처 선물 구매/);
  assert.doesNotMatch(await inbox(kim), /거래처 선물 구매/);
});

test('정상: 반려되면 올린 사람에게 알리고, 내가 회수한 것은 나에게 알리지 않는다', async () => {
  const [lee, seo] = [await lab.as('lee'), await lab.as('seo')];
  const a = await send(lee, ['seo']);
  await reject(seo, a.location);
  assert.deepEqual(await keys(a.location), ['seo:turn:1', 'lee:rejected:0']);
  const b = await send(lee, ['seo'], { title: '곧 회수할 문서' });
  await act(lee, b.location, 'withdraw');
  assert.deepEqual(await keys(b.location), ['seo:turn:1']);
  const li = (await inbox(seo)).match(new RegExp(`<li[^>]*data-note[\\s\\S]*?</li>`, 'g')).find((x) => x.includes('곧 회수할 문서'));
  assert.match(li, /지금은 할 일이 아닙니다/);
});

test('핵심: 알림을 읽어도 할 일은 줄지 않고, 처리해야 줄어든다', async () => {
  const [jung, park] = [await lab.as('jung'), await lab.as('park')];
  await park.get('/notifications');
  const before0 = await counts(park);
  const r = await send(jung, ['park']);
  assert.deepEqual(await counts(park), { unread: before0.unread + 1, todo: before0.todo + 1 });
  await park.get(r.location);
  assert.deepEqual(await counts(park), { unread: before0.unread, todo: before0.todo + 1 }, '열면 알림만 읽음');
  await approve(park, r.location);
  assert.deepEqual(await counts(park), before0);
});

test('핵심: 같은 화면에서 두 번 올리거나 동시에 승인해도 알림은 하나다', async () => {
  const [choi, han, yoon] = [await lab.as('choi'), await lab.as('han'), await lab.as('yoon')];
  const { hidden } = await openForm(choi);
  const f = { title: '두 번 누른 문서', approver_ids: line(id, 'han', 'yoon') };
  const [a, b] = await Promise.all([submitWith(choi, hidden, null, f), submitWith(choi, hidden, null, f)]);
  assert.equal(a.location, b.location);
  assert.deepEqual(await keys(a.location), ['han:turn:1']);
  await han.get(a.location);
  const two = await Promise.all([approve(han, a.location), approve(han, a.location)]);
  assert.deepEqual(two.map((x) => x.status).sort(), [302, 409]);
  assert.deepEqual(await keys(a.location), ['han:turn:1', 'yoon:turn:2']);
  await assert.rejects(lab.sql(`INSERT INTO notifications(user_id, doc_id, kind, step_no) VALUES ($1, $2, 'turn', 1)`, [id.han, docId(a.location)]));
  void yoon;
});

test('핵심: 지금 읽을 수 없는 문서의 제목은 알림함에도 나오지 않는다', async () => {
  const [lee, seo, kim] = [await lab.as('lee'), await lab.as('seo'), await lab.as('kim')];
  const r = await send(lee, ['seo'], { title: '비밀스러운 제목' });
  // 읽을 권한이 없는 사람에게 알림 줄만 있는 경우를 직접 만든다
  await lab.sql(`INSERT INTO notifications(user_id, doc_id, kind, step_no) VALUES ($1, $2, 'turn', 1)`, [id.kim, docId(r.location)]);
  const html = await inbox(kim);
  assert.match(html, /지금은 볼 수 없는 문서/);
  assert.doesNotMatch(html, /비밀스러운 제목|이도윤/);
  assert.match(await inbox(seo), /비밀스러운 제목/);
});

test('정상: 결재를 맡은 사람에게도 차례를 알리고, 멈춘 단계를 넘겨받으면 새 담당에게 알린다', async () => {
  const [lee, moon] = [await lab.as('lee'), await lab.as('moon')];
  const [{ d }] = await lab.sql(`SELECT to_char(now() AT TIME ZONE 'Asia/Seoul', 'YYYY-MM-DD') AS d`);
  await lab.sql('INSERT INTO approval_delegations(delegator_id, delegate_id, starts_on, last_on) VALUES ($1, $2, $3::date, $3::date)', [id.seo, id.han, d]);
  const r = await send(lee, ['seo']);
  assert.deepEqual((await keys(r.location)).sort(), ['han:turn:1', 'seo:turn:1']);
  const s = await send(lee, ['choi'], { title: '퇴사로 멈춘 문서' });
  await lab.sql(`UPDATE users SET status = 'left' WHERE id = $1`, [id.choi]);
  const admin = (await lab.sql(`SELECT u.username FROM users u JOIN user_roles r ON r.user_id = u.id WHERE r.role = 'system_admin' AND u.status = 'active' LIMIT 1`))[0].username;
  const boss = admin === 'moon' ? moon : await lab.as(admin);
  const { reassignStep } = await import('../src/approval-reassign.js');
  await reassignStep(lab.pool, { docId: docId(s.location), toUserId: id.park, req: { user: { id: id[admin] } } });
  assert.ok((await keys(s.location)).includes('park:handed:1'));
  void boss;
});

test('경계: 모두 읽음은 화면에 보인 것까지만이고, 나의 것만 바뀐다', async () => {
  const [kim, seo, lee] = [await lab.as('kim'), await lab.as('seo'), await lab.as('lee')];
  const a = await send(kim, ['seo'], { title: '먼저 온 알림' });
  const upto = Math.max(...[...(await inbox(seo)).matchAll(/data-note="(\d+)"/g)].map((m) => Number(m[1])));
  const b = await send(kim, ['seo'], { title: '그 뒤에 온 알림' });
  await lee.get('/notifications');
  assert.equal((await lee.post('/notifications/read-all', { upto: String(upto + 100) })).status, 302);
  assert.ok((await notes(a.location)).filter((n) => n.k.startsWith('seo')).every((n) => !n.seen), '남의 알림은 그대로');
  assert.equal((await seo.post('/notifications/read-all', { upto: String(upto) })).status, 302);
  assert.equal((await notes(a.location)).find((n) => n.k === 'seo:turn:1').seen, true);
  assert.equal((await notes(b.location)).find((n) => n.k === 'seo:turn:1').seen, false);
});

test('거부: 올리기가 되돌려지면 알림도 남지 않고, 로그인하지 않으면 알림함을 볼 수 없다', async () => {
  const lee = await lab.as('lee');
  const n = Number((await lab.sql('SELECT count(*) AS n FROM notifications'))[0].n);
  assert.equal((await send(lee, ['lee'])).status, 400);
  assert.equal(Number((await lab.sql('SELECT count(*) AS n FROM notifications'))[0].n), n);
  assert.equal((await fetch(`${lab.base}/notifications`, { redirect: 'manual' })).status, 302);
});
