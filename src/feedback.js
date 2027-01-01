// 불편 모음 (99편): feedback_topics, feedbacks 를 읽고 바꾸는 일은 이 파일에만 둔다.
// 먼저 볼 순서는 rankTopics 하나가 정한다. 화면의 안내 글(RANK_TEXT)도 바로 옆에 둔다. 묶는 것은 사람이 한다. 앱이 저절로 묶지 않는다.
// 적은 글과 적은 사람을 누가 보는지는 policy.js 의 canReadFeedback 이 정한다. 기록(audit_events)에 글, 제목, 답, 까닭은 넣지 않는다.
// 잠그는 순서는 업무(features) → 묶음 → 글(번호 순서) → 사용자다. 업무 오류는 TaskError 다.
import { record } from './audit.js';
import { readTx, withTransaction } from './db.js';
import { employed } from './employed.js';
import { FEATURES, FeatureOffError, mustBeOn } from './features.js';
import { countInto } from './menu-counts.js';
import { MENU, menuOf } from './menu.js';
import { notifyTopicClosed } from './notifications.js';
import { isKey } from './orders.js';
import { canManageFeedback, canReadFeedback } from './policy.js';
import { TaskError, readText } from './tasks.js';

export const DOING_MAX = 100;
export const STUCK_MAX = 200;
export const TITLE_MAX = 60;
export const RESULT_MAX = 300;
export const REASON_MAX = 200;
export const BLANK = '(지움)';
export const STATUSES = { open: '보는 중', done: '고쳤음', held: '미룸' };

// fresh 면 화면을 새 submit_key 로 다시 그린다.
const fail = (status, message, more = {}) => { throw Object.assign(new TaskError(status, message), more); };
const isId = (v) => /^\d{1,15}$/.test(String(v));

// ── 규칙 (DB 도 시계도 쓰지 않는다) ─────────────────────
// 먼저 볼 것부터: 글이 많은 것, 같으면 번호가 작은 것. 받은 배열은 그대로 둔다.
export const rankTopics = (topics) => [...topics].sort((a, b) => b.count - a.count || a.id - b.id);
export const RANK_TEXT = '지금 순서: 글이 많은 묶음부터, 같으면 번호가 작은 것부터.';

// 메뉴에서 없어진 화면의 글도 남아 있으므로, 이름을 모르면 key 를 그대로 쓴다.
export const screenLabel = (key) => MENU.find((m) => m.key === key)?.label ?? key;

// ── 읽기 ─────────────────────────────────────
const TOPICS = `
  SELECT t.id::int AS id, t.screen, t.title, t.status, t.result, t.rev, t.created_at, t.closed_at, c.count, c.people
    FROM feedback_topics t
    CROSS JOIN LATERAL (SELECT count(*)::int AS count, count(DISTINCT f.actor_id)::int AS people FROM feedbacks f WHERE f.topic_id = t.id) c`;
const POSTS = `
  SELECT f.id::int AS id, f.screen, f.doing, f.stuck, f.actor_id::int AS actor_id, f.topic_id::int AS topic_id, f.created_at, f.blanked_at, f.blank_reason,
         u.display_name AS actor, u.title AS actor_title
    FROM feedbacks f JOIN users u ON u.id = f.actor_id`;

// 열린 것은 먼저 볼 것부터, 끝난 것은 최근에 끝난 것부터.
export async function listTopics(db) {
  const { rows } = await db.query(`${TOPICS} ORDER BY t.closed_at DESC NULLS LAST, t.id DESC`);
  return { open: rankTopics(rows.filter((t) => t.status === 'open')), closed: rows.filter((t) => t.status !== 'open') };
}

// 묶음 하나와, 이 사람이 볼 수 있는 글만. 볼 수 없는 것은 화면에 넘기지 않는다. 없으면 null.
export async function loadTopic(pool, user, id) {
  if (!isId(id)) return null;
  return readTx(pool, async (db) => {
    const { rows: [topic] } = await db.query(`${TOPICS} WHERE t.id = $1`, [id]);
    if (!topic) return null;
    const { rows } = await db.query(`${POSTS} WHERE f.topic_id = $1 ORDER BY f.id`, [id]);
    return { topic, posts: rows.filter((f) => canReadFeedback(user, f)) };
  });
}

// 내가 적은 것과 그것이 든 묶음(topic, 안 묶였으면 null). 새것부터.
export async function listMine(pool, userId) {
  return readTx(pool, async (db) => {
    const { rows } = await db.query(`${POSTS} WHERE f.actor_id = $1 ORDER BY f.id DESC`, [userId]);
    const { rows: topics } = await db.query(`${TOPICS} WHERE t.id = ANY($1::bigint[])`, [rows.map((f) => f.topic_id).filter((v) => v !== null)]);
    return rows.map((f) => ({ ...f, topic: topics.find((t) => t.id === f.topic_id) ?? null }));
  });
}

// 안 묶은 글을 화면마다: [{ screen, posts, topics }]. 오래 기다린 화면부터이고 topics 는 그 화면의 열린 묶음이다. 부르는 쪽이 권한을 본다.
export async function loadInbox(pool) {
  return readTx(pool, async (db) => {
    const { rows } = await db.query(`${POSTS} WHERE f.topic_id IS NULL ORDER BY f.id`);
    const { open } = await listTopics(db);
    return [...new Set(rows.map((f) => f.screen))].map((screen) => ({
      screen, posts: rows.filter((f) => f.screen === screen), topics: open.filter((t) => t.screen === screen),
    }));
  });
}

// 그 글이 지금 들어 있는 묶음의 번호. 안 묶였거나 없는 글이면 null.
export async function topicOf(db, id) {
  return isId(id) ? (await db.query('SELECT topic_id::int AS topic_id FROM feedbacks WHERE id = $1', [id])).rows[0]?.topic_id ?? null : null;
}

// 홈에 나올 것: 안 묶은 글이 있는 화면마다 한 줄. id 는 그 화면에서 가장 오래된 글의 번호다.
export async function listToSort(db, user) {
  if (!canManageFeedback(user)) return [];
  return (await db.query(
    'SELECT screen, min(id)::int AS id, count(*)::int AS count, min(created_at) AS since FROM feedbacks WHERE topic_id IS NULL GROUP BY screen ORDER BY min(id)')).rows;
}

// 메뉴의 불편 모음 옆 숫자: 안 묶은 글. 시스템 관리자에게만 센다.
export function withFeedback(pool) {
  return async (req, res, next) => {
    if (canManageFeedback(req.user)) {
      await countInto(pool, req, 'feedback', async (db) => (await db.query('SELECT count(*)::int AS n FROM feedbacks WHERE topic_id IS NULL')).rows[0].n);
    }
    next();
  };
}

// ── 쓰기 ─────────────────────────────────────
// 내 줄을 잠그고 역할과 부서를 다시 읽는다. 재직 중이 아니면 null. 계약과 내 자리가 보이는지는 이 요청이 시작할 때 읽은 것을 쓴다.
async function lockMe(client, req) {
  await client.query('SELECT 1 FROM users WHERE id = $1 FOR SHARE', [req.user.id]);
  const { rows: [me] } = await client.query(
    `SELECT u.department_id::int AS "departmentId", d.name AS "departmentName", ARRAY(SELECT role FROM user_roles WHERE user_id = u.id) AS roles
       FROM users u JOIN departments d ON d.id = u.department_id WHERE u.id = $1 AND ${employed('u')}`, [req.user.id]);
  return me ? { ...req.user, ...me } : null;
}

// 한 줄을 넣는다. 볼 것은 부르는 쪽이 이미 봤다. 연습 자료도 이 셋을 쓴다. daysAgo 는 연습 자료만 준다.
export async function addFeedback(client, { screen, doing, stuck, actorId, submitKey, daysAgo = 0 }) {
  return (await client.query(
    `INSERT INTO feedbacks(screen, doing, stuck, actor_id, submit_key, created_at)
     VALUES ($1, $2, $3, $4, $5, clock_timestamp() - make_interval(days => $6)) RETURNING id::int AS id`, [screen, doing, stuck, actorId, submitKey, daysAgo])).rows[0].id;
}
export async function addTopic(client, { screen, title, actorId, submitKey }) {
  return (await client.query(
    'INSERT INTO feedback_topics(screen, title, created_by, submit_key, created_at) VALUES ($1, $2, $3, $4, clock_timestamp()) RETURNING id::int AS id',
    [screen, title, actorId, submitKey])).rows[0].id;
}
// topicId 가 null 이면 뺀다.
export async function putInto(client, feedbackId, topicId) {
  await client.query('UPDATE feedbacks SET topic_id = $2 WHERE id = $1', [feedbackId, topicId]);
}

// 같은 submit_key 면 한 번만 저장하고 처음 저장한 것의 번호를 돌려준다. 다른 사람이 쓴 키면 409.
const KEYED = {
  feedbacks: { by: 'actor_id', unique: 'feedbacks_submit_key_key' },
  feedback_topics: { by: 'created_by', unique: 'feedback_topics_submit_key_key' },
};
async function once(pool, table, { values, req }, work) {
  const { by, unique } = KEYED[table];
  const saved = async () => {
    const { rows: [found] } = await pool.query(`SELECT id::int AS id, ${by}::int AS owner FROM ${table} WHERE submit_key = $1`, [values.submit_key]);
    if (found && found.owner !== Number(req.user.id)) fail(409, '이 화면의 확인 값은 이미 쓰였습니다. 내용을 확인하고 다시 눌러 주세요.', { fresh: true });
    return found?.id;
  };
  if (!isKey(values.submit_key)) fail(400, '화면의 확인 값이 없습니다. 내용을 확인하고 다시 눌러 주세요.', { fresh: true });
  const before = await saved();
  if (before !== undefined) return before;
  try {
    return await withTransaction(pool, work);
  } catch (e) {
    if (e.code === '23505' && e.constraint === unique) return saved();   // 같은 키가 동시에 왔다
    throw e;
  }
}

// 꺼 둔 업무의 화면이면 400. 켜져 있으면 저장이 끝날 때까지 끄는 쪽이 기다린다.
async function screenIsOn(client, screen) {
  const feature = FEATURES.find((f) => f.menu === screen);
  if (!feature) return;
  try {
    await mustBeOn(client, feature.key);
  } catch (e) {
    if (e instanceof FeatureOffError) fail(400, '지금 쓰지 않는 업무의 화면입니다. 다른 화면을 골라 주세요.');
    throw e;
  }
}

// 불편을 적는다. 규칙에 안 맞으면 400.
export async function createFeedback(pool, { values, req }) {
  return once(pool, 'feedbacks', { values, req }, async (client) => {
    await screenIsOn(client, values.screen);
    const me = await lockMe(client, req);
    if (!me) fail(403, '재직 중인 사람만 적을 수 있습니다.');   // 로그인을 확인한 뒤에 퇴사 처리됐다
    if (!menuOf(me).some((m) => m.key === values.screen)) fail(400, '어느 화면인지 내 메뉴에 있는 것 가운데에서 골라 주세요.');
    const doing = readText(values.doing, { name: '무엇을 하려고 했는지', max: DOING_MAX });
    const stuck = readText(values.stuck, { name: '어디서 막혔는지', max: STUCK_MAX });
    const id = await addFeedback(client, { screen: values.screen, doing, stuck, actorId: me.id, submitKey: values.submit_key });
    await record(client, req, { action: 'feedback.create', resourceType: 'feedback', resourceId: id });
    return id;
  });
}

const missing = () => fail(404, '없는 것입니다.');
// 그사이에 역할을 거두었으면 없는 주소와 같다.
async function lockAdmin(client, req) {
  const me = await lockMe(client, req);
  return canManageFeedback(me) ? me : missing();
}

// 묶음을 만든다. 화면은 메뉴의 어느 것이든 된다. 관리자의 메뉴에 없는 화면이나 꺼진 업무에도 전에 적은 글이 있을 수 있다.
export async function createTopic(pool, { values, req }) {
  if (!canManageFeedback(req.user)) missing();
  return once(pool, 'feedback_topics', { values, req }, async (client) => {
    const me = await lockAdmin(client, req);
    if (!MENU.some((m) => m.key === values.screen)) fail(400, '어느 화면의 묶음인지 골라 주세요.');
    const title = readText(values.title, { name: '묶음의 제목', max: TITLE_MAX });
    const id = await addTopic(client, { screen: values.screen, title, actorId: me.id, submitKey: values.submit_key });
    await record(client, req, { action: 'feedback.topic', resourceType: 'feedback_topic', resourceId: id });
    return id;
  });
}

const bump = (client, topic) => client.query('UPDATE feedback_topics SET rev = rev + 1 WHERE id = $1', [topic.id]);
const onlyOne = ([post]) => post ?? fail(400, '없는 글입니다. 글을 다시 골라 주세요.');
const ONE_POST = { where: 'id = $1', key: (topic, values) => values.feedback_id };

// 하는 일마다: lock 은 잠글 글, run 은 적은 것을 보고 저장한 다음 기록에 남길 것을 돌려준다.
// run 이 받는 것은 { client, topic, posts } 이고 모두 잠근 다음에 읽은 것이다.
const WORK = {
  add: {
    lock: ONE_POST,
    async run({ client, topic, posts }) {
      const post = onlyOne(posts);
      if (post.topic_id !== null) fail(409, post.topic_id === topic.id ? '이미 이 묶음에 들어 있는 글입니다.' : '이미 다른 묶음에 들어 있는 글입니다. 먼저 그 묶음에서 빼 주세요.');
      if (post.screen !== topic.screen) fail(400, '다른 화면의 글은 같은 묶음에 넣을 수 없습니다.');
      await putInto(client, post.id, topic.id);
      await bump(client, topic);
      return { action: 'feedback.sort', detail: { kind: 'add' } };
    },
  },
  remove: {
    lock: ONE_POST,
    async run({ client, topic, posts }) {
      const post = onlyOne(posts);
      if (post.topic_id !== topic.id) fail(409, '지금 이 묶음에 없는 글입니다.');
      await putInto(client, post.id, null);
      await bump(client, topic);
      return { action: 'feedback.sort', detail: { kind: 'remove' } };
    },
  },
  close: {
    lock: { where: 'topic_id = $1', key: (topic) => topic.id },
    async run({ client, topic }, { status, result }) {
      if (status !== 'done' && status !== 'held') fail(400, '고쳤는지 미뤘는지를 골라 주세요.');
      const answer = readText(result, { name: '답', max: RESULT_MAX, lines: true });
      await client.query(
        'UPDATE feedback_topics SET status = $2, result = $3, rev = rev + 1, closed_at = clock_timestamp() WHERE id = $1', [topic.id, status, answer]);
      await notifyTopicClosed(client, { topicId: topic.id });
      return { action: 'feedback.close', detail: { status } };
    },
  },
};
export const KINDS = Object.keys(WORK);

// 차례대로: 시스템 관리자가 아니거나 없는 묶음이면 404, 끝난 묶음이면 409, 옛 화면이면 409, 나머지는 하는 일마다.
export async function changeTopic(pool, { id, kind, values, req }) {
  if (!canManageFeedback(req.user) || !isId(id)) missing();
  const { lock, run } = WORK[kind];
  await withTransaction(pool, async (client) => {
    const { rows: [topic] } = await client.query('SELECT id::int AS id, screen, status, rev FROM feedback_topics WHERE id = $1 FOR UPDATE', [id]);
    if (!topic) missing();
    const key = lock.key(topic, values);
    const { rows: posts } = isId(key) ? await client.query(
      `SELECT id::int AS id, screen, topic_id::int AS topic_id FROM feedbacks WHERE ${lock.where} ORDER BY id FOR UPDATE`, [key]) : { rows: [] };
    await lockAdmin(client, req);
    if (topic.status !== 'open') fail(409, '이미 끝낸 묶음입니다. 넣거나 빼거나 다시 끝낼 수 없습니다.');
    if (values.rev !== String(topic.rev)) fail(409, '저장하지 않았습니다. 이 화면을 연 뒤에 바뀐 것이 있습니다. 지금 것을 확인하고 다시 눌러 주세요.');
    const { action, detail } = await run({ client, topic, posts }, values);
    await record(client, req, { action, resourceType: 'feedback_topic', resourceId: topic.id, detail });
  });
}

// 잘못 적힌 고객 이름이나 비밀번호를 지운다. 두 칸이 BLANK 가 되고 되돌릴 수 없다. 끝낸 묶음의 글도 된다. 묶음과 글 수는 그대로다.
export async function blankFeedback(pool, { id, values, req }) {
  if (!canManageFeedback(req.user) || !isId(id)) missing();
  await withTransaction(pool, async (client) => {
    const { rows: [post] } = await client.query('SELECT blanked_at FROM feedbacks WHERE id = $1 FOR UPDATE', [id]);
    if (!post) missing();
    const me = await lockAdmin(client, req);
    if (post.blanked_at) fail(409, '이미 지운 글입니다.');
    const reason = readText(values.reason, { name: '지우는 까닭', max: REASON_MAX });
    await client.query(
      'UPDATE feedbacks SET doing = $2, stuck = $2, blanked_at = clock_timestamp(), blanked_by = $3, blank_reason = $4 WHERE id = $1', [id, BLANK, me.id, reason]);
    await record(client, req, { action: 'feedback.blank', resourceType: 'feedback', resourceId: id });
  });
}
