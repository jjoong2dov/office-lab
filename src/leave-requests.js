// 휴가 신청과 취소: leave_requests, leave_cancels 를 읽고 바꾸는 일은 이 파일에만 둔다.
// 결재가 바뀌는 그 트랜잭션에서 approval-effects.js 가 부른다. 여기서 오류를 던지면 결재도 되돌려진다.
//   올릴 때 submitted → 마지막 승인 때 approved, 반려·회수 때 released.
// 한 사람의 연차를 바꾸는 일은 모두 lockLeave 를 먼저 잡는다. 결재 쪽의 잠금(문서·양식·사람·번호)을 다 잡은 뒤 맨 마지막에 잡으므로
// 이 잠금을 쥔 채 다른 결재를 기다리는 일이 없다.
import { seoulToday } from './approval-delegation.js';
import { LeaveError, balancesOf, findLeaveUser, isLeaveDay } from './leave.js';
import { leavePeriod } from './leave-calc.js';
import { leaveDays } from './leave-days.js';

const bad = (message, status = 400) => { throw new LeaveError(status, message); };

const REQUEST = `
  SELECT r.id, r.doc_id, r.user_id, r.status, r.days::float8 AS days,
         to_char(r.start_on, 'YYYY-MM-DD') AS start_on, to_char(r.last_on, 'YYYY-MM-DD') AS last_on
    FROM leave_requests r`;

export const lockLeave = (client, userId) => client.query(
  `SELECT pg_advisory_xact_lock(hashtextextended('leave:' || $1::bigint, 0))`, [userId]);

// 지금의 쉬는 날로 센 날짜들
async function daysOff(db, startOn, lastOn) {
  const { rows } = await db.query(
    `SELECT to_char(on_day, 'YYYY-MM-DD') AS day FROM company_holidays WHERE on_day BETWEEN $1::date AND $2::date`, [startOn, lastOn]);
  return leaveDays(startOn, lastOn, rows.map((r) => r.day));
}

// 신청 하나가 실제로 쉬는 날짜들. 승인된 뒤에는 남은 기록이 답이고, 그 전에는 지금의 쉬는 날로 센다.
async function datesOf(db, request) {
  if (request.status !== 'approved' && request.status !== 'cancelled') return daysOff(db, request.start_on, request.last_on);
  const { rows } = await db.query(
    `SELECT to_char(on_day, 'YYYY-MM-DD') AS day FROM leave_entries WHERE request_id = $1 AND kind = 'use' ORDER BY on_day`, [request.id]);
  return rows.map((r) => r.day);
}

// 결재 문서 상세에 덧붙일 칸. 남은 연차는 넣지 않는다 (결재자에게 보여 주지 않는다).
async function detailCard(db, request, title) {
  const dates = await datesOf(db, request);
  const same = dates.length === request.days;
  return {
    title,
    rows: [
      ['휴가 번호', String(request.id)],
      ['기간', `${request.start_on} ~ ${request.last_on}`],
      ['일수', `${request.days}일`],
      ...(same ? [['쉬는 날짜', dates.join(', ')]] : []),
    ],
    notice: same || request.status !== 'pending' ? ''
      : `올린 뒤에 회사 쉬는 날이 바뀌어 지금 세면 ${dates.length}일입니다. 이대로는 승인할 수 없습니다. 회수하거나 반려한 뒤 다시 올려 주세요.`,
  };
}

// 양식 LEAVE
export const leaveEffects = {
  async submitted(client, { docId, requesterId, values }) {
    const { start_on: startOn, last_on: lastOn } = values;
    if (!isLeaveDay(startOn) || !isLeaveDay(lastOn)) bad('시작하는 날과 마지막 날을 실제로 있는 날짜로 적어 주세요.');
    if (lastOn < startOn) bad('마지막 날은 시작하는 날보다 앞설 수 없습니다.');

    await lockLeave(client, requesterId);
    const user = await findLeaveUser(client, requesterId);
    if (!user.hired_on) bad('입사일이 등록되어 있지 않아 휴가를 신청할 수 없습니다. 연차 담당에게 알려 주세요.');
    if (startOn < user.hired_on) bad(`입사일(${user.hired_on})보다 앞선 날짜로는 신청할 수 없습니다.`);
    const period = leavePeriod(user.hired_on, startOn);
    if (lastOn > period.periodEnd) {
      bad(`입사 기념일(${period.nextStart})을 넘는 기간입니다. ${period.periodEnd} 까지와 ${period.nextStart} 부터, 둘로 나눠 올려 주세요.`);
    }
    const dates = await daysOff(client, startOn, lastOn);
    if (dates.length === 0) bad('고른 기간이 모두 쉬는 날입니다. 토·일과 회사 쉬는 날은 신청하지 않아도 됩니다.');

    const { rows: [overlap] } = await client.query(
      `${REQUEST} WHERE r.user_id = $1 AND r.status IN ('pending', 'approved') AND r.start_on <= $3::date AND r.last_on >= $2::date
        ORDER BY r.start_on LIMIT 1`, [requesterId, startOn, lastOn]);
    if (overlap) {
      bad(`이미 ${overlap.status === 'pending' ? '신청 중인' : '승인된'} 휴가(${overlap.start_on} ~ ${overlap.last_on})와 겹칩니다.`);
    }
    const [balance] = await balancesOf(client, [user], startOn);
    if (dates.length > balance.available) {
      bad(`${dates.length}일을 신청했지만 더 신청할 수 있는 연차는 ${balance.available}일입니다 (남은 연차 ${balance.remaining}일, 신청 중 ${balance.pending}일).`);
    }
    await client.query(
      'INSERT INTO leave_requests(doc_id, user_id, start_on, last_on, days) VALUES ($1, $2, $3::date, $4::date, $5)',
      [docId, requesterId, startOn, lastOn, dates.length]);
  },

  async approved(client, { docId, requesterId, actorId }) {
    await lockLeave(client, requesterId);
    const { rows: [request] } = await client.query(`${REQUEST} WHERE r.doc_id = $1 AND r.status = 'pending'`, [docId]);
    // 17편까지 올린 신청에는 이어진 줄이 없다. 연차가 빠지지 않는 승인이 되지 않게 막는다.
    if (!request) bad('연차와 이어지지 않은 옛 휴가 신청이라 승인할 수 없습니다. 회수하거나 반려한 뒤 다시 올려 주세요.', 409);
    const dates = await daysOff(client, request.start_on, request.last_on);
    if (dates.length !== request.days) {
      bad(`올린 뒤에 회사 쉬는 날이 바뀌어 ${request.days}일이 ${dates.length}일이 되었습니다. 회수하거나 반려한 뒤 다시 올려 주세요.`, 409);
    }
    await client.query(`UPDATE leave_requests SET status = 'approved' WHERE id = $1`, [request.id]);
    await client.query(
      `INSERT INTO leave_entries(user_id, kind, on_day, days, reason, created_by, request_id)
       SELECT $1, 'use', day, -1, $3, $4, $5 FROM unnest($2::date[]) AS day ORDER BY day`,
      [request.user_id, dates, `휴가 ${request.id}번`, actorId, request.id]);
  },

  async released(client, { docId, requesterId }) {
    await lockLeave(client, requesterId);
    await client.query(`UPDATE leave_requests SET status = 'released' WHERE doc_id = $1 AND status = 'pending'`, [docId]);
  },

  async detail(db, { docId }) {
    const { rows: [request] } = await db.query(`${REQUEST} WHERE r.doc_id = $1`, [docId]);
    return request ? detailCard(db, request, '신청한 휴가') : null;
  },
};

// 양식 LEAVE_CANCEL
export const cancelEffects = {
  async submitted(client, { docId, requesterId, values }) {
    await lockLeave(client, requesterId);
    const { rows: [request] } = await client.query(
      `${REQUEST} WHERE r.id = $1 AND r.user_id = $2`, [Number.isInteger(values.leave_no) ? values.leave_no : null, requesterId]);
    // 남의 휴가 번호인지 없는 번호인지는 알려 주지 않는다.
    if (!request) bad('내 휴가에 없는 번호입니다. 연차 화면의 휴가 목록에서 번호를 확인해 주세요.');
    if (request.status === 'pending') bad('아직 승인되지 않은 휴가입니다. 취소 요청 대신 그 신청 문서를 회수해 주세요.');
    if (request.status !== 'approved') bad('이미 취소됐거나 승인되지 않은 휴가입니다.');
    if (request.start_on <= await seoulToday(client)) bad(`취소 요청은 휴가가 시작하는 날(${request.start_on}) 전날까지만 올릴 수 있습니다.`);
    const { rowCount } = await client.query(`SELECT 1 FROM leave_cancels WHERE request_id = $1 AND status = 'pending'`, [request.id]);
    if (rowCount > 0) bad('이 휴가의 취소 요청이 이미 결재 중입니다.');
    await client.query('INSERT INTO leave_cancels(doc_id, request_id) VALUES ($1, $2)', [docId, request.id]);
  },

  // 시작한 날이 지났어도 승인된다. 기한은 올릴 때만 본다.
  async approved(client, { docId, requesterId, actorId }) {
    await lockLeave(client, requesterId);
    const { rows: [cancel] } = await client.query(
      `UPDATE leave_cancels SET status = 'approved' WHERE doc_id = $1 AND status = 'pending' RETURNING request_id`, [docId]);
    if (!cancel) bad('이어진 휴가가 없는 취소 요청이라 승인할 수 없습니다.', 409);
    await client.query(`UPDATE leave_requests SET status = 'cancelled' WHERE id = $1`, [cancel.request_id]);
    // 쉬는 날을 다시 세지 않고, 빠져 있는 그 날들을 그대로 돌려준다.
    await client.query(
      `INSERT INTO leave_entries(user_id, kind, on_day, days, reason, created_by, request_id)
       SELECT user_id, 'cancel', on_day, -days, $2, $3, request_id
         FROM leave_entries WHERE request_id = $1 AND kind = 'use' ORDER BY on_day`,
      [cancel.request_id, `휴가 ${cancel.request_id}번 취소`, actorId]);
  },

  async released(client, { docId, requesterId }) {
    await lockLeave(client, requesterId);
    await client.query(`UPDATE leave_cancels SET status = 'released' WHERE doc_id = $1 AND status = 'pending'`, [docId]);
  },

  async detail(db, { docId }) {
    const { rows: [request] } = await db.query(
      `${REQUEST} WHERE r.id = (SELECT request_id FROM leave_cancels WHERE doc_id = $1)`, [docId]);
    return request ? detailCard(db, request, '취소할 휴가') : null;
  },

  // 쓰기 화면의 ?leave=<휴가 번호>. 내 휴가가 아니면 아무것도 채우지 않는다. 취소할 수 있는지는 올릴 때 본다.
  async prefill(db, { userId, query }) {
    if (!/^\d{1,15}$/.test(String(query.leave))) return null;
    const { rows: [request] } = await db.query(`${REQUEST} WHERE r.id = $1 AND r.user_id = $2`, [query.leave, userId]);
    return request ? { title: `휴가 취소 (${request.start_on} ~ ${request.last_on})`, values: { leave_no: String(request.id) } } : null;
  },
};

// 내 휴가 목록. 반려·회수된 것은 뺀다. state 는 pending, approved, cancelling(취소 요청 중), cancelled 가운데 하나다.
export async function listLeaveRequests(db, userId) {
  const today = await seoulToday(db);
  const { rows } = await db.query(
    `SELECT q.*, c.doc_id AS cancel_doc_id FROM (${REQUEST}) q
       LEFT JOIN leave_cancels c ON c.request_id = q.id AND c.status = 'pending'
      WHERE q.user_id = $1 AND q.status <> 'released' ORDER BY q.start_on DESC, q.id DESC`, [userId]);
  return rows.map((r) => ({
    ...r,
    state: r.cancel_doc_id === null ? r.status : 'cancelling',
    canCancel: r.status === 'approved' && r.cancel_doc_id === null && r.start_on > today,
  }));
}

// 기간이 from ~ to 에 걸치는, 처리되지 않은 휴가 신청과 취소 요청 (46편). 모두의 것이다. type: request, cancel.
export async function pendingLeavesIn(db, from, to) {
  return (await db.query(
    `SELECT q.*, CASE q.status WHEN 'pending' THEN 'request' ELSE 'cancel' END AS type FROM (${REQUEST}) q
      WHERE q.start_on <= $2 AND q.last_on >= $1
        AND (q.status = 'pending' OR EXISTS (SELECT 1 FROM leave_cancels c WHERE c.request_id = q.id AND c.status = 'pending'))
      ORDER BY q.start_on, q.id`, [from, to])).rows;
}

// 연차 화면의 링크에 쓸 양식 번호. 양식이 아직 없으면 undefined.
export async function leaveFormIds(db) {
  const { rows } = await db.query(`SELECT code, id FROM approval_forms WHERE code IN ('LEAVE', 'LEAVE_CANCEL')`);
  const ids = Object.fromEntries(rows.map((f) => [f.code, f.id]));
  return { leave: ids.LEAVE, cancel: ids.LEAVE_CANCEL };
}
