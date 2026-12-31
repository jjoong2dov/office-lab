// 거래처 연락 기록과 다음 연락 (66편): partner_owners, partner_logs, partner_follows, partner_follow_moves 를 읽고 바꾸는 일은 이 파일에만 둔다.
// 누가 볼 수 있는지는 policy.js 의 canReadPartnerLog 와 그것을 SQL 로 적은 readablePartnerLog 가 정한다. 볼 수 없는 것은 읽지도, 세지도 않는다.
// 담당은 줄이 있어도 영업팀의 재직자가 아니면 없는 것으로 친다. 저장하지 않고 볼 때마다 정한다.
// 날짜가 지나도 저절로 바뀌는 것은 없다. 늦었는지는 볼 때마다 DB 시계의 한국 날짜로 센다.
// 기록(audit_events)에 메모, 할 일, 까닭은 넣지 않는다. 업무 오류는 TaskError 다 (tasks.js 의 readText 를 같이 쓴다).
// 잠그는 순서는 늘 담당 줄 → 담당인 사용자 → 다음 연락이다.
import { isDay } from './approval-delegation.js';
import { record } from './audit.js';
import { CONTACT_METHODS } from './contacts.js';
import { readTx, withTransaction } from './db.js';
import { TODAY } from './employed.js';
import { isKey } from './orders.js';
import { canChangePartnerOwner, canCloseFollow, canReadPartnerLog, canUsePartnerLogs, partnerOwnerOk, readablePartnerLog } from './policy.js';
import { todayInSeoul } from './stock.js';
import { TaskError, readText } from './tasks.js';

export const METHODS = CONTACT_METHODS;   // phone 전화, mail 메일, visit 방문
export const LOG_BODY_MAX = 1000;
export const WHAT_MAX = 100;
export const FOLLOW_REASON_MAX = 200;

// fresh 면 화면을 새 submit_key 로 다시 그린다.
const fail = (status, message, more = {}) => { throw Object.assign(new TaskError(status, message), more); };
const same = (a, b) => Number(a) === Number(b);
const isId = (v) => /^\d{1,15}$/.test(String(v));

// ── 담당 ─────────────────────────────────────
// { owner, rev }. owner 는 지금 담당 { user_id, display_name } 이나 null, rev 는 담당 줄의 번호(줄이 없으면 0)다.
// lock 을 주면 담당 줄을 그 세기로, 담당인 사용자를 FOR SHARE 로 잠근다. 저장이 끝날 때까지 담당이 바뀌거나 부서를 옮기지 못한다.
// 두 줄을 따로 읽는다. 이어서(JOIN) 잠그면, 기다리는 사이에 담당이 바뀌었을 때 담당이 없는 것으로 나온다.
async function loadOwner(db, partnerId, lock = '') {
  const { rows: [row] } = await db.query(`SELECT user_id, rev FROM partner_owners WHERE partner_id = $1 ${lock}`, [partnerId]);
  if (!row) return { owner: null, rev: 0 };
  const { rows: [owner] } = await db.query(
    `SELECT u.id AS user_id, u.display_name FROM users u WHERE u.id = $1 AND ${partnerOwnerOk('u')} ${lock ? 'FOR SHARE' : ''}`, [row.user_id]);
  return { owner: owner ?? null, rev: row.rev };
}

// 거래처 목록에 붙일 담당의 이름. { 거래처 번호: 이름 } 이고, 담당이 없으면 그 번호가 없다.
export async function ownerNames(db) {
  const { rows } = await db.query(
    `SELECT o.partner_id, u.display_name FROM partner_owners o JOIN users u ON u.id = o.user_id WHERE ${partnerOwnerOk('u')}`);
  return new Map(rows.map((r) => [r.partner_id, r.display_name]));
}

// 담당을 바꾼다. 할 수 없는 사람이면 403, 그사이에 바뀌었으면 409, 담당이 될 수 없는 사람이면 400.
export async function changeOwner(pool, { partnerId, values, req }) {
  const who = '담당을 다시 골라 주세요. 영업팀의 재직자만 될 수 있습니다.';
  await withTransaction(pool, async (client) => {
    const { owner, rev } = await loadOwner(client, partnerId, 'FOR UPDATE');
    if (!canChangePartnerOwner(req.user, owner)) {
      fail(403, owner ? '담당은 지금 담당이나 영업팀 부서장만 바꿀 수 있습니다.' : '담당이 없는 거래처의 담당은 영업팀 부서장만 정할 수 있습니다.');
    }
    if (!isId(values.user_id)) fail(400, who);
    if (values.rev !== String(rev)) fail(409, '보고 있는 사이에 담당이 바뀌었습니다. 지금 담당을 확인해 주세요.');
    const { rowCount: found } = await client.query(`SELECT 1 FROM users u WHERE u.id = $1 AND ${partnerOwnerOk('u')} FOR SHARE`, [values.user_id]);
    if (found === 0) fail(400, who);
    if (owner && same(owner.user_id, values.user_id)) fail(400, '이미 이 거래처의 담당입니다. 바뀐 것이 없어 저장하지 않았습니다.');
    // 담당 줄이 없던 곳은 잠글 것이 없다. 동시에 정하면 먼저 넣은 쪽만 되고 뒤의 것은 409 다.
    const { rowCount } = rev === 0
      ? await client.query('INSERT INTO partner_owners(partner_id, user_id) VALUES ($1, $2) ON CONFLICT (partner_id) DO NOTHING', [partnerId, values.user_id])
      : await client.query('UPDATE partner_owners SET user_id = $2, rev = rev + 1 WHERE partner_id = $1', [partnerId, values.user_id]);
    if (rowCount === 0) fail(409, '보고 있는 사이에 담당이 정해졌습니다. 지금 담당을 확인해 주세요.');
    await record(client, req, { action: 'partner.owner', resourceType: 'partner', resourceId: partnerId, detail: { user_id: Number(values.user_id) } });
  });
}

// ── 읽기 ─────────────────────────────────────
// 거래처 하나의 화면에 필요한 것. 모두 같은 순간의 값이다. logs 는 이 사람이 볼 수 있는 기록만, 나중에 적은 것부터.
// 기록마다 follow(딸린 다음 연락, 없으면 null)가 있고, follow 에는 미룬 이력 moves 가 있다.
export async function loadPartnerLogs(pool, user, partnerId) {
  return readTx(pool, async (db) => {
    const { owner, rev } = await loadOwner(db, partnerId);
    const { rows: logs } = await db.query(
      `SELECT l.id, to_char(l.talked_on, 'YYYY-MM-DD') AS talked_on, l.method, l.body, l.created_at, u.display_name AS creator
         FROM partner_logs l JOIN users u ON u.id = l.created_by
        WHERE l.partner_id = $1 AND ${readablePartnerLog('l', '$2::bigint', '$3::bigint')} ORDER BY l.id DESC`, [partnerId, user.id, owner?.user_id ?? null]);
    const { rows: follows } = await db.query(
      `SELECT f.id, f.log_id, f.what, to_char(f.due_on, 'YYYY-MM-DD') AS due, ${TODAY} - f.due_on AS days_late, f.status, f.done_log_id, f.reason, f.closed_at, f.rev,
              u.display_name AS closer
         FROM partner_follows f LEFT JOIN users u ON u.id = f.closed_by WHERE f.log_id = ANY($1::bigint[])`, [logs.map((l) => l.id)]);
    const { rows: moves } = await db.query(
      `SELECT m.follow_id, to_char(m.old_on, 'YYYY-MM-DD') AS old_on, to_char(m.new_on, 'YYYY-MM-DD') AS new_on, m.reason, m.created_at, u.display_name AS mover
         FROM partner_follow_moves m JOIN users u ON u.id = m.by_id WHERE m.follow_id = ANY($1::bigint[]) ORDER BY m.id`, [follows.map((f) => f.id)]);
    const followOf = new Map(follows.map((f) => [f.log_id, { ...f, moves: moves.filter((m) => m.follow_id === f.id) }]));
    const { rows: choices } = !canChangePartnerOwner(user, owner) ? { rows: [] } : await db.query(
      `SELECT u.id, u.display_name, u.title FROM users u WHERE ${partnerOwnerOk('u')} ORDER BY u.display_name, u.id`);
    return { owner, ownerRev: rev, ownerChoices: choices, today: await todayInSeoul(db), logs: logs.map((l) => ({ ...l, follow: followOf.get(l.id) ?? null })) };
  });
}

// 내가 담당인 거래처의 열린 다음 연락. 날짜순. is_due 는 오늘이거나 지난 것이면 true, 내일부터면 false 다.
export async function listMyFollows(db, user) {
  if (!canUsePartnerLogs(user)) return [];
  return (await db.query(
    `SELECT f.id, f.log_id, f.partner_id, p.name AS partner, f.what, to_char(f.due_on, 'YYYY-MM-DD') AS due, ${TODAY} - f.due_on AS days_late, f.due_on <= ${TODAY} AS is_due,
            l.created_at, l.method, to_char(l.talked_on, 'YYYY-MM-DD') AS talked_on
       FROM partner_follows f JOIN partner_logs l ON l.id = f.log_id JOIN partners p ON p.id = f.partner_id
       JOIN partner_owners o ON o.partner_id = f.partner_id JOIN users u ON u.id = o.user_id
      WHERE f.status = 'open' AND o.user_id = $1 AND ${partnerOwnerOk('u')} ORDER BY f.due_on, f.id`, [user.id])).rows;
}

// 주소로 온 다음 연락의 번호. 볼 수 있는지는 묻지 않는다 (아래 onFollow 가 본다). 없으면 null.
export async function findFollow(db, id) {
  if (!isId(id)) return null;
  return (await db.query('SELECT id, partner_id, log_id FROM partner_follows WHERE id = $1', [id])).rows[0] ?? null;
}

// ── 쓰기 ─────────────────────────────────────
// 다음 연락 하나를 잠그고 읽는다. 담당을 잠근 뒤에 부른다.
async function lockFollow(client, id, partnerId) {
  return (await client.query(
    `SELECT f.id, f.status, f.rev, to_char(f.due_on, 'YYYY-MM-DD') AS due, l.created_by
       FROM partner_follows f JOIN partner_logs l ON l.id = f.log_id WHERE f.id = $1 AND f.partner_id = $2 FOR UPDATE OF f`, [id, partnerId])).rows[0] ?? null;
}

const ONLY_OWNER = '다음 연락을 끝내고 미루는 것은 지금 담당만 할 수 있습니다.';

async function closeFollow(client, req, { id, how, doneLogId = null, reason = null }) {
  await client.query(
    `UPDATE partner_follows SET status = $2, done_log_id = $3, reason = $4, closed_by = $5, closed_at = clock_timestamp(), rev = rev + 1 WHERE id = $1`,
    [id, how, doneLogId, reason, req.user.id]);
  await record(client, req, { action: 'partner_follow.close', resourceType: 'partner_follow', resourceId: id, detail: { how } });
}

// 화면에서 온 연락 기록 하나. 저장한 거래처의 번호를 돌려준다. 다음 연락을 끝내고 새로 만드는 것까지 한 트랜잭션이다.
// 같은 사람이 같은 submit_key 를 또 보내면 내용이 달라도 아무것도 하지 않고, 처음 저장한 것의 거래처를 돌려준다.
export async function submitLog(pool, { partnerId, values, req }) {
  const me = req.user.id;
  if (!isKey(values.submit_key)) fail(400, '화면의 확인 값이 없습니다. 내용을 확인하고 다시 눌러 주세요.', { fresh: true });
  const saved = async (db) => (await db.query(
    'SELECT partner_id FROM partner_logs WHERE submit_key = $1 AND created_by = $2', [values.submit_key, me])).rows[0]?.partner_id ?? null;
  const before = await saved(pool);
  if (before !== null) return before;

  if (!isDay(values.talked_on)) fail(400, '연락한 날은 실제로 있는 날로 적어 주세요.');
  if (!Object.hasOwn(METHODS, values.method)) fail(400, '연락한 방법을 골라 주세요.');
  const body = readText(values.body, { name: '메모', max: LOG_BODY_MAX, lines: true });
  const [nextOn, nextWhat] = [values.next_on.trim(), values.next_what.trim()];
  if ((nextOn === '') !== (nextWhat === '')) fail(400, '다음 연락의 날짜와 할 일은 둘 다 적거나 둘 다 비워 주세요.');
  if (nextOn !== '' && !isDay(nextOn)) fail(400, '다음에 연락할 날은 실제로 있는 날로 적어 주세요.');
  const what = nextOn === '' ? null : readText(nextWhat, { name: '무엇을 할지', max: WHAT_MAX });
  const closes = values.closes.trim();
  const again = '끝낼 다음 연락을 다시 골라 주세요. 이 거래처의 열린 것이어야 합니다.';
  if (closes !== '' && !isId(closes)) fail(400, again);

  return withTransaction(pool, async (client) => {
    const today = await todayInSeoul(client);
    if (values.talked_on > today) fail(400, '연락한 날은 오늘까지만 적을 수 있습니다.');
    if (what !== null && nextOn < today) fail(400, `다음에 연락할 날은 오늘(${today})부터 적을 수 있습니다.`);

    // 기록을 먼저 넣는다. 같은 submit_key 가 동시에 오면 뒤의 것은 여기서 기다렸다가 앞의 것을 돌려준다. 아래에서 안 되면 기록도 되돌려진다.
    const { rows: [log] } = await client.query(
      `INSERT INTO partner_logs(partner_id, talked_on, method, body, created_by, submit_key)
       VALUES ($1, $2::date, $3, $4, $5, $6) ON CONFLICT (submit_key) DO NOTHING RETURNING id`,
      [partnerId, values.talked_on, values.method, body, me, values.submit_key]);
    if (!log) return await saved(client) ?? fail(409, '이 화면의 확인 값은 이미 쓰였습니다. 내용을 확인하고 다시 눌러 주세요.', { fresh: true });

    const { owner } = await loadOwner(client, partnerId, 'FOR SHARE');
    if (closes !== '') {
      const follow = await lockFollow(client, closes, partnerId);
      // 볼 수 없는 것은 없는 번호와 같은 말로 답한다.
      if (!follow || !canReadPartnerLog(req.user, follow, owner)) fail(400, again);
      if (!canCloseFollow(req.user, owner)) fail(403, ONLY_OWNER, { followId: follow.id });
      if (follow.status !== 'open') fail(409, '끝내려던 다음 연락은 이미 끝났습니다. 이 기록도 저장하지 않았습니다. 확인하고 다시 저장해 주세요.');
      await closeFollow(client, req, { id: follow.id, how: 'done', doneLogId: log.id });
    }
    if (what !== null) {
      if (!owner) fail(400, '담당부터 정해 주세요. 다음 연락은 담당의 할 일이라, 담당이 없으면 적을 수 없습니다. 아무것도 저장하지 않았습니다.');
      await client.query('INSERT INTO partner_follows(log_id, partner_id, what, due_on) VALUES ($1, $2, $3, $4::date)', [log.id, partnerId, what, nextOn]);
    }
    await record(client, req, {
      action: 'partner_log.create', resourceType: 'partner_log', resourceId: log.id, detail: { partner_id: Number(partnerId), follow: what !== null },
    });
    return partnerId;
  });
}

// 다음 연락 하나를 바꾸는 틀. 볼 수 없으면 404, 담당이 아니면 403, 이미 끝났거나 그사이에 바뀌었으면 409.
// check 는 적은 값의 규칙을 보고(400), work 는 잠근 줄을 바꾼다.
async function onFollow(pool, { follow: { id, partner_id: partnerId }, values, req }, check, work) {
  await withTransaction(pool, async (client) => {
    const { owner } = await loadOwner(client, partnerId, 'FOR SHARE');
    const follow = await lockFollow(client, id, partnerId);
    if (!canReadPartnerLog(req.user, follow, owner)) fail(404, '없는 다음 연락입니다.');
    if (!canCloseFollow(req.user, owner)) fail(403, ONLY_OWNER);
    const clean = check();
    if (follow.status !== 'open') fail(409, '이미 끝난 다음 연락입니다.');
    if (values.rev !== String(follow.rev)) fail(409, '보고 있는 사이에 다른 사람이 바꿨습니다. 지금 날짜를 확인해 주세요.');
    await work(client, follow, clean);
  });
}

const reasonOf = (values) => readText(values.reason, { name: '까닭', max: FOLLOW_REASON_MAX });

export async function moveFollow(pool, args) {
  const { values, req } = args;
  await onFollow(pool, args, () => {
    if (!isDay(values.due_on)) fail(400, '새 날짜는 실제로 있는 날로 적어 주세요.');
    return reasonOf(values);
  }, async (client, follow, reason) => {
    const today = await todayInSeoul(client);
    if (values.due_on < today) fail(400, `새 날짜는 오늘(${today})부터 적을 수 있습니다.`);
    if (values.due_on === follow.due) fail(400, '지금과 같은 날짜입니다. 바뀐 것이 없어 저장하지 않았습니다.');
    await client.query('UPDATE partner_follows SET due_on = $2::date, rev = rev + 1 WHERE id = $1', [follow.id, values.due_on]);
    await client.query(
      'INSERT INTO partner_follow_moves(follow_id, old_on, new_on, reason, by_id) VALUES ($1, $2::date, $3::date, $4, $5)',
      [follow.id, follow.due, values.due_on, reason, req.user.id]);
    await record(client, req, { action: 'partner_follow.move', resourceType: 'partner_follow', resourceId: follow.id });
  });
}

export async function dropFollow(pool, args) {
  await onFollow(pool, args, () => reasonOf(args.values),
    (client, follow, reason) => closeFollow(client, args.req, { id: follow.id, how: 'dropped', reason }));
}
