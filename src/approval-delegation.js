// 맡기기(대신 결재). approval_delegations 를 읽고 바꾸는 일은 이 파일에만 둔다.
// 기간은 starts_on 과 last_on 을 모두 포함하고, "오늘"은 서울 날짜다.
import { record } from './audit.js';
import { withTransaction } from './db.js';
import { employed } from './employed.js';

export const TODAY =`(now() AT TIME ZONE 'Asia/Seoul')::date`;

// 오늘 살아 있는 맡기기: 기간 안이고, 거두지 않았고, 맡은 사람이 재직 중이다. "살아 있다"의 뜻은 여기 하나뿐이다.
// 한 사람이 맡긴 기간끼리는 겹치지 않으므로(DB 제약) 맡긴 사람마다 많아야 한 줄이다.
export const LIVE_DELEGATIONS = `
  SELECT g.delegator_id, g.delegate_id, u.display_name AS delegate_name
    FROM approval_delegations g JOIN users u ON u.id = g.delegate_id
   WHERE g.revoked_at IS NULL AND ${TODAY} BETWEEN g.starts_on AND g.last_on AND ${employed('u')}`;

// 업무 오류. 경로가 status 로 답하고 message 를 화면에 보여 준다.
export class DelegationError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

// userId 가 오늘 결재를 맡겨 둔 사람의 번호. 없으면 null.
// lock: 트랜잭션이 끝날 때까지 거두거나 맡은 사람이 퇴사하지 못하게 잠근다 (처리하는 트랜잭션에서 쓴다).
export async function activeDelegateOf(db, userId, { lock = false } = {}) {
  const { rows } = await db.query(
    `${LIVE_DELEGATIONS} AND g.delegator_id = $1${lock ? ' FOR SHARE OF g, u' : ''}`, [userId]);
  return rows[0] ? Number(rows[0].delegate_id) : null;
}

// 실제로 있는 날짜의 YYYY-MM-DD 인가 (2월 30일은 아니다)
export function isDay(v) {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v) || v < '0001') return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

// 맡긴다. 맡기는 사람은 늘 delegatorId 자신이다 (경로가 로그인한 사람을 준다).
export async function createDelegation(pool, { delegatorId, delegateId, startsOn, lastOn, req } = {}) {
  const bad = (message) => { throw new DelegationError(400, message); };
  if (!isDay(startsOn) || !isDay(lastOn)) bad('날짜는 실제로 있는 날을 YYYY-MM-DD 로 적어 주세요.');
  if (lastOn < startsOn) bad('마지막 날은 시작하는 날보다 앞설 수 없습니다.');
  if (delegateId === null || delegateId === undefined) bad('맡을 사람을 골라 주세요.');
  if (Number(delegateId) === Number(delegatorId)) bad('자기 자신에게는 맡길 수 없습니다.');

  try {
    return await withTransaction(pool, async (client) => {
      // 두 사람을 번호순으로 잠근다. 동시에 서로에게 맡기거나 꼬리를 물고 맡기면 한쪽이 기다렸다가 앞의 결과를 보고 거절된다.
      // 번호는 바꾸지 않으므로 NO KEY 다. FOR UPDATE 면 휴가 승인이 두 사람을 가리키는 줄을 넣을 때(외래 키) 서로 기다리다 멈출 수 있다.
      const { rows: users } = await client.query(
        `SELECT u.id, ${employed('u')} AS employed FROM users u WHERE u.id = ANY($1::bigint[]) ORDER BY u.id FOR NO KEY UPDATE`, [[delegatorId, delegateId]]);
      if (users.length !== 2 || users.some((u) => !u.employed)) bad('없는 사람이나 퇴사한 사람, 첫날 전인 사람에게는 맡길 수 없습니다.');

      const { past } = (await client.query(`SELECT $1::date < ${TODAY} AS past`, [lastOn])).rows[0];
      if (past) bad('이미 지난 기간은 맡길 수 없습니다.');

      // 맡은 것을 또 맡기지 못하게, 거두지 않은 줄 가운데 기간이 하루라도 겹치는 것을 본다.
      const { rows: [chain] } = await client.query(
        `SELECT coalesce(bool_or(delegate_id = $1), false) AS holding, coalesce(bool_or(delegator_id = $2), false) AS handed
           FROM approval_delegations
          WHERE revoked_at IS NULL AND (delegate_id = $1 OR delegator_id = $2)
            AND daterange(starts_on, last_on, '[]') && daterange($3::date, $4::date, '[]')`,
        [delegatorId, delegateId, startsOn, lastOn]);
      if (chain.holding) bad('그 기간에 다른 사람의 결재를 맡고 있어 맡길 수 없습니다. 맡은 것을 또 맡길 수는 없습니다.');
      if (chain.handed) bad('그 기간에 결재를 다른 사람에게 맡겨 둔 사람입니다. 다른 사람을 골라 주세요.');

      const { rows: [made] } = await client.query(
        `INSERT INTO approval_delegations(delegator_id, delegate_id, starts_on, last_on)
         VALUES ($1, $2, $3::date, $4::date) RETURNING id`, [delegatorId, delegateId, startsOn, lastOn]);
      await record(client, req, {
        action: 'delegation.create', resourceType: 'delegation', resourceId: made.id, result: 'ok',
        detail: { delegate_id: Number(delegateId) },
      });
      return Number(made.id);
    });
  } catch (e) {
    if (e.code === '23P01') throw new DelegationError(409, '이미 맡겨 둔 기간과 겹칩니다. 앞의 것을 거두거나 다른 기간을 골라 주세요.');
    throw e;
  }
}

// 거둔다. 지우지 않고 거둔 시각을 남긴다. 맡긴 사람만 할 수 있고, 남의 것은 없는 것과 같은 404 다 (시도는 denied 로 남긴다).
export async function revokeDelegation(pool, { id, delegatorId, req } = {}) {
  const row = id === null ? undefined : (await pool.query(
    'SELECT id, delegator_id, delegate_id FROM approval_delegations WHERE id = $1', [id])).rows[0];
  if (!row) throw new DelegationError(404, '없는 맡기기입니다.');
  const event = {
    action: 'delegation.revoke', resourceType: 'delegation', resourceId: row.id, detail: { delegate_id: Number(row.delegate_id) },
  };
  if (Number(row.delegator_id) !== Number(delegatorId)) {
    await record(pool, req, { ...event, result: 'denied' });
    throw new DelegationError(404, '없는 맡기기입니다.');
  }
  await withTransaction(pool, async (client) => {
    const { rowCount } = await client.query(
      `UPDATE approval_delegations SET revoked_at = now()
        WHERE id = $1 AND delegator_id = $2 AND revoked_at IS NULL AND last_on >= ${TODAY}`, [row.id, delegatorId]);
    if (rowCount === 0) throw new DelegationError(409, '이미 거뒀거나 기간이 끝난 맡기기입니다.');
    await record(client, req, { ...event, result: 'ok' });
  });
}

// 내가 맡긴 것과 내가 맡은 것. mine 이 true 면 내가 맡긴 것이고, state 는 upcoming·live·ended·revoked 가운데 하나다.
export async function listDelegations(db, userId) {
  const { rows } = await db.query(
    `SELECT g.id, g.delegator_id = $1 AS mine, u.display_name AS other_name, u.title AS other_title, u.status AS other_status,
            to_char(g.starts_on, 'YYYY-MM-DD') AS starts_on, to_char(g.last_on, 'YYYY-MM-DD') AS last_on,
            CASE WHEN g.revoked_at IS NOT NULL THEN 'revoked'
                 WHEN g.last_on < ${TODAY} THEN 'ended'
                 WHEN g.starts_on > ${TODAY} THEN 'upcoming'
                 ELSE 'live' END AS state
       FROM approval_delegations g
       JOIN users u ON u.id = CASE WHEN g.delegator_id = $1 THEN g.delegate_id ELSE g.delegator_id END
      WHERE g.delegator_id = $1 OR g.delegate_id = $1
      ORDER BY g.starts_on DESC, g.id DESC`, [userId]);
  return rows;
}

// 새로 맡기는 폼에 채워 둘 오늘
export async function seoulToday(db) {
  return (await db.query(`SELECT to_char(${TODAY}, 'YYYY-MM-DD') AS day`)).rows[0].day;
}
