// 출퇴근: attendance_punches(찍힌 기록)와 attendance_corrections(정정)를 읽고 바꾸는 일은 이 파일에만 둔다.
// 찍힌 기록은 고치지 않는다. 인정되는 값은 가장 나중에 승인된 정정이고, 없으면 찍힌 기록이다. 어디에도 저장하지 않고 볼 때마다 정한다.
// 오늘과 지금은 DB 시계, 한국 시간이다. 찍는 시각은 요청에서 받지 않는다.
// 정정은 결재가 바뀌는 그 트랜잭션에서 approval-effects.js 가 부른다. 여기서 오류를 던지면 결재도 되돌려진다.
import { isDay, seoulToday } from './approval-delegation.js';
import { record } from './audit.js';
import { withTransaction } from './db.js';

export const CORRECTION_DAYS = 7;   // 그날부터 며칠 뒤까지 정정을 요청할 수 있나 (그 마지막 날도 된다)
export const LIST_DAYS = 14;        // 출퇴근 화면에 보이는 날수 (오늘을 넣어서)
export const KINDS = { in: '출근', out: '퇴근' };
export const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

// 업무 오류. message 를 화면에 보여 준다.
export class AttendanceError extends Error {}
const bad = (message) => { throw new AttendanceError(message); };

export const isKind = (v) => typeof v === 'string' && Object.hasOwn(KINDS, v);

// day 에서 n 일 뒤(음수면 앞). 'YYYY-MM-DD' 글자라서 글자 순서가 곧 날짜 순서다.
export function addDays(day, n) {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
// 그날의 정정을 요청할 수 있는 마지막 날. 화면의 링크와 올릴 때의 검사가 같이 쓴다.
export const lastCorrectionDay = (workOn) => addDays(workOn, CORRECTION_DAYS);

// 한 사람의 날짜마다 두 칸(출근·퇴근). from 과 to 를 모두 넣고, 최근 날이 위다. 시각은 모두 한국 시간의 HH:MM 이다.
//   original 찍힌 시각, corrected 가장 나중에 승인된 정정(와 그 문서·승인한 사람), pending_doc_id 처리 중인 정정 문서. 없으면 null.
//   recognized 인정되는 시각.
async function cellsOf(db, userId, from, to) {
  const { rows } = await db.query(
    `SELECT to_char(d.day, 'YYYY-MM-DD') AS work_on, k.kind,
            to_char(p.punched_at AT TIME ZONE 'Asia/Seoul', 'HH24:MI') AS original,
            to_char(a.corrected_at AT TIME ZONE 'Asia/Seoul', 'HH24:MI') AS corrected,
            a.doc_id AS corrected_doc_id, b.display_name AS approved_by, w.doc_id AS pending_doc_id
       FROM (SELECT $2::date + n AS day FROM generate_series(0, $3::date - $2::date) AS n) d
      CROSS JOIN (VALUES ('in'), ('out')) AS k(kind)
       LEFT JOIN attendance_punches p ON p.user_id = $1 AND p.work_on = d.day AND p.kind = k.kind
       LEFT JOIN LATERAL (
         SELECT c.doc_id, c.corrected_at FROM attendance_corrections c
          WHERE c.user_id = $1 AND c.work_on = d.day AND c.kind = k.kind AND c.status = 'approved'
          ORDER BY c.decided_at DESC, c.id DESC LIMIT 1) a ON true
       LEFT JOIN LATERAL (
         SELECT u.display_name FROM approval_steps s JOIN users u ON u.id = s.acted_by
          WHERE s.doc_id = a.doc_id AND s.status = 'approved' ORDER BY s.step_no DESC LIMIT 1) b ON true
       LEFT JOIN attendance_corrections w ON w.user_id = $1 AND w.work_on = d.day AND w.kind = k.kind AND w.status = 'pending'
      ORDER BY d.day DESC, k.kind`, [userId, from, to]);
  return rows.map((r) => ({ ...r, recognized: r.corrected ?? r.original }));
}

// 여러 사람의 인정되는 시각 (45편). 찍힌 기록도 승인된 정정도 없는 칸은 나오지 않는다. 고르는 기준은 cellsOf 와 같다.
export async function recognizedOf(db, userIds, from, to) {
  return (await db.query(
    `SELECT DISTINCT ON (c.user_id, c.work_on, c.kind) c.user_id, to_char(c.work_on, 'YYYY-MM-DD') AS work_on, c.kind,
            to_char(c.at AT TIME ZONE 'Asia/Seoul', 'HH24:MI') AS time
       FROM (SELECT user_id, work_on, kind, punched_at AS at, NULL::timestamptz AS decided_at, 0::bigint AS id FROM attendance_punches
             UNION ALL
             SELECT user_id, work_on, kind, corrected_at, decided_at, id FROM attendance_corrections WHERE status = 'approved') c
      WHERE c.user_id = ANY($1::bigint[]) AND c.work_on BETWEEN $2::date AND $3::date
      ORDER BY c.user_id, c.work_on, c.kind, c.decided_at DESC NULLS LAST, c.id DESC`, [userIds, from, to])).rows;
}

// 한 사람의 하루에 찍힌 기록과, 승인됐거나 결재 중인 정정 (45편). 정정의 때(at)는 승인된 때이고, 결재 중이면 올린 때다.
export async function dayHistory(db, userId, workOn) {
  return (await db.query(
    `SELECT 'punch' AS type, punched_at AS at, kind, to_char(punched_at AT TIME ZONE 'Asia/Seoul', 'HH24:MI') AS time, NULL AS status
       FROM attendance_punches WHERE user_id = $1 AND work_on = $2::date
     UNION ALL
     SELECT 'correction', coalesce(decided_at, created_at), kind, to_char(corrected_at AT TIME ZONE 'Asia/Seoul', 'HH24:MI'), status
       FROM attendance_corrections WHERE user_id = $1 AND work_on = $2::date AND status <> 'released'
      ORDER BY at`, [userId, workOn])).rows;
}

// 아직 처리되지 않은 정정 (46편). 모두의 것이다.
export async function pendingCorrectionsIn(db, from, to) {
  return (await db.query(
    `SELECT user_id, to_char(work_on, 'YYYY-MM-DD') AS work_on, kind FROM attendance_corrections
      WHERE status = 'pending' AND work_on BETWEEN $1::date AND $2::date ORDER BY work_on, id`, [from, to])).rows;
}

// since 뒤에 승인된 정정 (46편)
export async function correctionsSince(db, userIds, from, to, since) {
  return (await db.query(
    `SELECT user_id, to_char(work_on, 'YYYY-MM-DD') AS work_on, kind, decided_at AS at, to_char(corrected_at AT TIME ZONE 'Asia/Seoul', 'HH24:MI') AS time
       FROM attendance_corrections
      WHERE status = 'approved' AND decided_at > $4 AND user_id = ANY($1::bigint[]) AND work_on BETWEEN $2::date AND $3::date
      ORDER BY decided_at, id`, [userIds, from, to, since])).rows;
}

// 하루의 두 칸: { in, out }
async function dayOf(db, userId, workOn) {
  return Object.fromEntries((await cellsOf(db, userId, workOn, workOn)).map((c) => [c.kind, c]));
}

// kind 를 time 으로 정정하면 퇴근이 출근보다 빠르거나 같아지는가. 반대쪽이 비어 있으면 볼 것이 없다.
// 화면에 보이는 대로 분까지만 견준다 (09:00:30 에 출근하고 09:00 에 퇴근한 것은 같은 시각이다).
function isReversed(day, kind, time) {
  const start = kind === 'in' ? time : day.in.recognized;
  const end = kind === 'out' ? time : day.out.recognized;
  return start !== null && end !== null && end <= start;
}

// 출퇴근 화면에 보일 것. 주말이고 아무것도 없는 날은 뺀다.
export async function attendanceOf(db, userId) {
  const today = await seoulToday(db);
  const cells = await cellsOf(db, userId, addDays(today, 1 - LIST_DAYS), today);
  const days = [...Map.groupBy(cells, (c) => c.work_on)].map(([workOn, pair]) => ({
    workOn, weekday: new Date(`${workOn}T00:00:00Z`).getUTCDay(),
    canCorrect: today <= lastCorrectionDay(workOn),
    in: pair.find((c) => c.kind === 'in'), out: pair.find((c) => c.kind === 'out'),
  }));
  const isEmpty = (c) => c.recognized === null && c.pending_doc_id === null;
  return {
    today, now: days[0],
    days: days.filter((d) => (d.weekday !== 0 && d.weekday !== 6) || !isEmpty(d.in) || !isEmpty(d.out)),
  };
}

// 찍는다. 날짜와 시각은 DB 의 now() 다. 이미 찍었으면 아무것도 바꾸지 않고 기록도 남기지 않는다.
export async function punch(pool, { userId, kind, req }) {
  if (!isKind(kind)) bad('출근과 퇴근만 찍을 수 있습니다.');
  await withTransaction(pool, async (client) => {
    const { rows: [made] } = await client.query(
      `INSERT INTO attendance_punches(user_id, work_on, kind) VALUES ($1, (now() AT TIME ZONE 'Asia/Seoul')::date, $2)
       ON CONFLICT (user_id, work_on, kind) DO NOTHING RETURNING id`, [userId, kind]);
    if (made) await record(client, req, { action: 'attendance.punch', resourceType: 'attendance_punch', resourceId: made.id, detail: { kind } });
  });
}

// 정정 양식의 번호. 양식이 아직 없으면 undefined.
export async function correctionFormId(db) {
  return (await db.query(`SELECT id FROM approval_forms WHERE code = 'ATT_FIX'`)).rows[0]?.id;
}

// 한 사람의 정정을 올리고 승인하는 일은 이 잠금으로 차례를 세운다. 출근과 퇴근의 정정이 동시에 승인돼 순서가 거꾸로 되는 일을 막는다.
// 결재 쪽의 잠금을 다 잡은 뒤 맨 마지막에 잡으므로, 이 잠금을 쥔 채 다른 결재를 기다리는 일이 없다.
const lockAttendance = (client, userId) => client.query(
  `SELECT pg_advisory_xact_lock(hashtextextended('attendance:' || $1::bigint, 0))`, [userId]);

const CORRECTION = `
  SELECT c.id, c.user_id, c.kind, c.status, to_char(c.work_on, 'YYYY-MM-DD') AS work_on,
         to_char(c.corrected_at AT TIME ZONE 'Asia/Seoul', 'HH24:MI') AS time
    FROM attendance_corrections c WHERE c.doc_id = $1`;

// 양식 ATT_FIX
export const correctionEffects = {
  async submitted(client, { docId, requesterId, values }) {
    const { work_on: workOn, time } = values;
    const kind = Object.keys(KINDS).find((k) => KINDS[k] === values.kind);
    if (!isDay(workOn)) bad('날짜는 실제로 있는 날로 적어 주세요.');
    if (!kind) bad('출근/퇴근 칸에는 출근이나 퇴근 가운데 하나만 적어 주세요.');
    if (typeof time !== 'string' || !TIME_RE.test(time)) bad('정정할 시각은 00:00 ~ 23:59 사이에서 09:05 모양으로 적어 주세요.');

    await lockAttendance(client, requesterId);
    const { rows: [{ future }] } = await client.query(
      `SELECT ($1::date + $2::time) AT TIME ZONE 'Asia/Seoul' > now() AS future`, [workOn, time]);
    if (future) bad('아직 오지 않은 시각으로는 정정할 수 없습니다.');
    const last = lastCorrectionDay(workOn);
    if (await seoulToday(client) > last) bad(`${workOn} 의 정정은 ${last} 까지만 요청할 수 있었습니다 (그날부터 ${CORRECTION_DAYS}일 안).`);

    const day = await dayOf(client, requesterId, workOn);
    if (day[kind].pending_doc_id !== null) bad(`${workOn} ${KINDS[kind]}의 정정 요청이 이미 결재 중입니다. 고치려면 그 문서를 회수한 뒤 다시 올려 주세요.`);
    if (isReversed(day, kind, time)) {
      const other = kind === 'in' ? 'out' : 'in';
      bad(`퇴근은 출근보다 늦어야 합니다. 그날 인정되는 ${KINDS[other]} 시각은 ${day[other].recognized} 입니다.`);
    }
    await client.query(
      `INSERT INTO attendance_corrections(doc_id, user_id, work_on, kind, corrected_at)
       VALUES ($1, $2, $3::date, $4, ($3::date + $5::time) AT TIME ZONE 'Asia/Seoul')`, [docId, requesterId, workOn, kind, time]);
  },

  // 기한은 올릴 때만 본다. 순서는 그사이 다른 정정이 승인됐을 수 있으므로 다시 본다.
  async approved(client, { docId, requesterId }) {
    await lockAttendance(client, requesterId);
    const { rows: [fix] } = await client.query(`${CORRECTION} AND c.status = 'pending'`, [docId]);
    if (!fix) bad('출퇴근 기록과 이어지지 않은 정정 요청이라 승인할 수 없습니다.');
    if (isReversed(await dayOf(client, fix.user_id, fix.work_on), fix.kind, fix.time)) {
      bad('올린 뒤에 그날의 기록이 바뀌어, 이대로 승인하면 퇴근이 출근보다 빠르거나 같아집니다. 반려하거나 회수한 뒤 다시 올려 주세요.');
    }
    await client.query(`UPDATE attendance_corrections SET status = 'approved', decided_at = now() WHERE id = $1`, [fix.id]);
  },

  async released(client, { docId, requesterId }) {
    await lockAttendance(client, requesterId);
    await client.query(
      `UPDATE attendance_corrections SET status = 'released', decided_at = now() WHERE doc_id = $1 AND status = 'pending'`, [docId]);
  },

  // 문서를 볼 수 있는 사람은 정정하는 그 칸만 본다. 반대쪽 시각은 보여 주지 않는다.
  async detail(db, { docId }) {
    const { rows: [fix] } = await db.query(CORRECTION, [docId]);
    if (!fix) return null;
    const day = await dayOf(db, fix.user_id, fix.work_on);
    const cell = day[fix.kind];
    const pending = fix.status === 'pending';
    return {
      title: `${fix.work_on} ${KINDS[fix.kind]}`,
      rows: [
        ['원래', cell.original ?? '기록 없음'],
        ...(pending && cell.corrected !== null ? [['앞서 승인된 정정', cell.corrected]] : []),
        ['정정할 시각', fix.time],
      ],
      notice: pending && isReversed(day, fix.kind, fix.time)
        ? '올린 뒤에 그날의 기록이 바뀌어 퇴근이 출근보다 빠르거나 같아집니다. 이대로는 승인할 수 없습니다.' : '',
    };
  },

  // 쓰기 화면의 ?work_on=2027-02-10&kind=out. 모양이 맞는 것만 채운다. 올릴 수 있는지는 올릴 때 본다.
  async prefill(db, { query }) {
    if (!isDay(query.work_on) || !isKind(query.kind)) return null;
    const kind = KINDS[query.kind];
    return { title: `출퇴근 정정 (${query.work_on} ${kind})`, values: { work_on: query.work_on, kind } };
  },
};
