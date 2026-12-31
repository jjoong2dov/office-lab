// 공지 확인 (50편): 글에 확인받기를 켜고, 본문을 새 버전으로 고치고, 확인을 남긴다. post_notice 로 시작하는 표에 쓰는 일은 이 파일에만 둔다.
// 누가 글을 볼 수 있고 누가 담당자인지는 policy.js 가 정한다. 기록(audit_events)에 본문과 바뀐 점의 글은 넣지 않는다.
import { record } from './audit.js';
import { withTransaction } from './db.js';
import { employed } from './employed.js';
import { countInto } from './menu-counts.js';
import { canReadBoard } from './policy.js';

export const BODY_MAX = 20000;   // 글의 본문(1편)과 같다
export const CHANGE_MAX = 200;

export class NoticeError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const fail = (status, message) => { throw new NoticeError(status, message); };
const len = (s) => [...s].length;   // DB 의 char_length 와 같게 센다

// ── 유효한 확인 ─────────────────────────────────
// 뜻은 여기 하나뿐이다: 가장 최근에 again 이 참인 버전 이상에 남긴 확인이 하나라도 있으면 확인한 것이다.
// 글 상세, 게시판 목록, 메뉴의 숫자, 담당자 화면이 모두 이 조건을 쓴다. 글 번호와 사용자 번호의 SQL 식을 받는다.
const validAck = (post, user) => `EXISTS (SELECT 1 FROM post_notice_acks a WHERE a.post_id = ${post} AND a.user_id = ${user}
  AND a.version >= (SELECT max(v.version) FROM post_notice_versions v WHERE v.post_id = ${post} AND v.again))`;

// 이 사람이 마지막으로 확인한 버전과 때. 지금도 유효한지는 말하지 않는다.
const lastAck = (post, user) => `LEFT JOIN LATERAL (SELECT k.version, k.acked_at FROM post_notice_acks k
  WHERE k.post_id = ${post} AND k.user_id = ${user} ORDER BY k.version DESC LIMIT 1) last ON true`;

// ── 읽기 ─────────────────────────────────────
// 글의 공지와 이 사람의 상태. 공지가 아니면 null.
//   versions 오래된 것부터, latest 지금 버전, mine acked|waiting|none(대상이 아님), acked_version·acked_at 마지막 확인
export async function loadNotice(db, postId, userId) {
  const { rows: [n] } = await db.query(
    `SELECT n.post_id, n.owner_id, n.opened_at, last.version AS acked_version, last.acked_at, ${validAck('n.post_id', '$2')} AS acked,
            EXISTS (SELECT 1 FROM post_notice_targets t WHERE t.post_id = n.post_id AND t.user_id = $2) AS target
       FROM post_notices n ${lastAck('n.post_id', '$2')} WHERE n.post_id = $1`, [postId, userId]);
  if (!n) return null;
  const { rows: versions } = await db.query(
    'SELECT version, body, what_changed, again, created_at FROM post_notice_versions WHERE post_id = $1 ORDER BY version', [postId]);
  return { ...n, versions, latest: versions.at(-1), mine: !n.target ? 'none' : n.acked ? 'acked' : 'waiting' };
}

// 내가 확인할 공지. 지금 볼 수 있는 게시판의 것만. since 는 확인을 기다리기 시작한 때: 다시 확인받는 버전이 올라왔으면 그때다.
export async function waitingNotices(db, userId) {
  const { rows } = await db.query(
    `SELECT t.post_id, p.title, b.department_id, u.department_id AS my_department_id,
            (SELECT greatest(t.added_at, max(v.created_at)) FROM post_notice_versions v WHERE v.post_id = t.post_id AND v.again) AS since
       FROM post_notice_targets t JOIN posts p ON p.id = t.post_id JOIN boards b ON b.id = p.board_id JOIN users u ON u.id = t.user_id
      WHERE t.user_id = $1 AND NOT ${validAck('t.post_id', 't.user_id')}`, [userId]);
  return rows.filter((r) => canReadBoard({ departmentId: r.my_department_id }, r));
}

// 그 글 번호만
export const waitingPosts = async (db, userId) => (await waitingNotices(db, userId)).map((r) => Number(r.post_id));
export const loadNoticeCount = async (db, userId) => (await waitingNotices(db, userId)).length;

// 메뉴의 게시판 옆 숫자: 내가 확인할 공지
export function withNotices(pool) {
  return async (req, res, next) => {
    if (req.user) await countInto(pool, req, 'notices', (db) => loadNoticeCount(db, req.user.id));
    next();
  };
}

// 담당자 화면의 사람들. state: acked, waiting, gone(퇴사했거나 이제 그 게시판을 볼 수 없다. 전에 확인했어도 gone 이다)
export async function loadPeople(db, postId, board) {
  const { rows } = await db.query(
    `SELECT t.user_id, u.display_name, u.title, u.status, u.department_id, d.name AS department_name, ${employed('u')} AS employed,
            ${validAck('t.post_id', 't.user_id')} AS acked, last.version AS acked_version, last.acked_at
       FROM post_notice_targets t JOIN users u ON u.id = t.user_id JOIN departments d ON d.id = u.department_id
            ${lastAck('t.post_id', 't.user_id')}
      WHERE t.post_id = $1 ORDER BY d.id, u.display_name, u.id`, [postId]);
  return rows.map((r) => ({
    ...r, state: !r.employed || !canReadBoard({ departmentId: r.department_id }, board) ? 'gone' : r.acked ? 'acked' : 'waiting',
  }));
}

// ── 쓰기 ─────────────────────────────────────
// 켠다. 지금 그 게시판을 볼 수 있는 재직자가 대상이 되고(담당자 빼고), 지금 본문이 1버전이 된다.
export async function openNotice(pool, { post, req }) {
  return withTransaction(pool, async (client) => {
    const { rowCount } = await client.query(
      'INSERT INTO post_notices(post_id, owner_id) SELECT id, author_id FROM posts WHERE id = $1 ON CONFLICT (post_id) DO NOTHING', [post.id]);
    if (rowCount === 0) fail(409, '이미 확인받기를 켠 글입니다.');
    await client.query(
      'INSERT INTO post_notice_versions(post_id, version, body, again, created_by) SELECT id, 1, body, true, author_id FROM posts WHERE id = $1', [post.id]);
    const { rows: users } = await client.query(`SELECT u.id, u.department_id FROM users u WHERE ${employed('u')} AND u.id <> $1`, [post.author_id]);
    const targets = users.filter((u) => canReadBoard({ departmentId: u.department_id }, post)).map((u) => u.id);
    await client.query('INSERT INTO post_notice_targets(post_id, user_id) SELECT $1, unnest($2::bigint[])', [post.id, targets]);
    await record(client, req, { action: 'notice.open', resourceType: 'post', resourceId: post.id, detail: { targets: targets.length } });
  });
}

// 지금 버전. 고치기와 확인이 동시에 와도 차례로 하게 공지 줄을 먼저 잠근다. 확인끼리는 서로 기다리지 않는다.
// 잠근 다음의 문장으로 읽어야, 기다리는 동안 올라온 버전이 보인다.
async function holdLatest(client, postId, lock) {
  await client.query(`SELECT 1 FROM post_notices WHERE post_id = $1 FOR ${lock}`, [postId]);
  return (await client.query('SELECT version, body FROM post_notice_versions WHERE post_id = $1 ORDER BY version DESC LIMIT 1', [postId])).rows[0];
}

const readVersion = (v) => (/^[1-9]\d{0,8}$/.test(String(v ?? '')) ? Number(v) : fail(400, '어느 버전을 보고 있었는지 알 수 없습니다. 화면을 새로 고친 뒤 다시 눌러 주세요.'));

// 확인했음. 보고 있던 버전이 지금 버전일 때만 남는다. 두 번 눌러도 한 줄이다.
export async function ackNotice(pool, { notice, version: raw, req }) {
  const version = readVersion(raw);
  await withTransaction(pool, async (client) => {
    const latest = await holdLatest(client, notice.post_id, 'SHARE');
    if (version !== latest.version) fail(409, '화면을 연 뒤에 내용이 바뀌어 확인되지 않았습니다. 바뀐 점과 지금 내용을 보고 다시 눌러 주세요.');
    const { rowCount } = await client.query(
      'INSERT INTO post_notice_acks(post_id, user_id, version) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING', [notice.post_id, req.user.id, version]);
    if (rowCount === 1) await record(client, req, { action: 'notice.ack', resourceType: 'post', resourceId: notice.post_id, detail: { version } });
  });
}

// 본문을 고쳐 새 버전을 올린다. 앞 버전은 남는다.
export async function reviseNotice(pool, { notice, values, req }) {
  const body = values.body.replace(/\r\n/g, '\n').trim();
  const change = values.what_changed.replace(/\s+/g, ' ').trim();   // 한 줄이다
  const from = readVersion(values.version);
  if (len(body) < 1 || len(body) > BODY_MAX) fail(400, `본문은 1~${BODY_MAX}자로 적어 주세요.`);
  if (len(change) < 1 || len(change) > CHANGE_MAX) fail(400, `무엇이 바뀌었는지 1~${CHANGE_MAX}자로 적어 주세요.`);
  await withTransaction(pool, async (client) => {
    const latest = await holdLatest(client, notice.post_id, 'NO KEY UPDATE');
    if (from !== latest.version) fail(409, '고치는 사이에 다른 창에서 새 버전이 올라왔습니다. 위의 지금 내용을 보고, 아래에 남아 있는 쓰던 내용을 맞춘 뒤 다시 저장해 주세요.');
    if (body === latest.body) fail(400, '본문이 그대로입니다. 바뀐 것이 없으면 새 버전을 만들지 않습니다.');
    const version = latest.version + 1;
    await client.query(
      'INSERT INTO post_notice_versions(post_id, version, body, what_changed, again, created_by) VALUES ($1, $2, $3, $4, $5, $6)',
      [notice.post_id, version, body, change, values.again, req.user.id]);
    await record(client, req, { action: 'notice.revise', resourceType: 'post', resourceId: notice.post_id, detail: { version, again: values.again } });
  });
}
