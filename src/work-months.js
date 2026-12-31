// 월 근무: 확인이 끝난 기록으로 하루를 세고(countDay), 한 달을 마감하고, 마감한 뒤의 정정을 옆에 붙인다.
// work_closings, work_closing_days, work_adjustments 에 쓰는 일은 이 파일에만 둔다. 셋 다 추가만 되고 마감을 푸는 길은 없다.
// regular(정한 시간 안), extra(정한 시간 밖), leave(유급휴가)는 서로 더하지 않는다. 이 숫자로 수당을 계산하지 않는다.
// 잠그는 순서: 마감은 그 달의 배타 잠금(work_month_key) 하나만 잡는다. 답과 결론은 DB 트리거가 같은 번호의 공유 잠금을 잡는다.
import { isDay, seoulToday } from './approval-delegation.js';
import { KINDS as PUNCHES, correctionsSince, pendingCorrectionsIn } from './attendance.js';
import { record } from './audit.js';
import { withTransaction } from './db.js';
import { leaveSince } from './leave.js';
import { pendingLeavesIn } from './leave-requests.js';
import { canReadWorkMonth } from './policy.js';
import { KINDS, conclusionsOf, daysOf, findChecks, isOffDay, monthEnd, peopleOf, readMonth, toId } from './work-checks.js';
import { WORK_RULES } from './work-rules.js';

export const FIELDS = { regular: '정한 시간 안', extra: '정한 시간 밖', leave: '유급휴가' };
export const REASON_MAX = 200;
export const LEAVE_DAY = 480;      // 휴가 하루의 분. 반차는 그 반이다
const DAY_MAX = 1440;
const ABSENT = '결근으로 확인';   // 근거에 이 줄이 있으면 결근한 날이다. 마감본에 저장되고, 월급(47편)이 이것으로 결근 일수를 센다
export const LOOK ='확인: ';      // 근거 문장이 이렇게 시작하면 화면이 '확인' 딱지를 붙인다

// 업무 오류. 경로가 status 로 답하고 message 를 화면에 보여 준다.
export class WorkMonthError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const fail = (status, message) => { throw new WorkMonthError(status, message); };

// ── 하루 세기 (DB 도 시계도 쓰지 않는다) ────────────────────────
//   punches: { workOn, holiday, in, out } 인정되는 시각 'HH:MM', 없으면 null. 쉬는 날인지 알아야 해서 날짜와 회사 쉬는 날도 여기에 둔다.
//   leave: { days: 0 | 0.5 | 1, half: 'am' | 'pm' | null }
//   verdicts: 그날 적힌 확인거리마다 쓰이는 결론 하나 { kind, verdict, start_at, end_at }, 정한 순서대로. 답만 있으면 verdict 가 null.
//   rules: work-rules.js 의 WORK_RULES
const minutesOf = (time) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
const foundKinds = ({ punches, leave, rules }) => findChecks({ days: [{ ...punches, leave: leave.days }], rules }).map((c) => c.kind);

// 아직 결론이 없는 확인거리의 종류. 답은 왔는데 지금 기록으로는 해당 없는 것도, 근무 확인에 남아 있으므로 넣는다.
export function openKinds({ punches, leave, verdicts, rules }) {
  const open = new Set(foundKinds({ punches, leave, rules }));
  for (const v of verdicts) {
    if (v.verdict === null) open.add(v.kind);
    else open.delete(v.kind);
  }
  return [...open];
}

// 하루를 { regular, extra, leave, open, basis } 로 센다. basis 는 한 줄에 한 문장이다. 사람이 적은 글은 넣지 않는다.
export function countDay({ punches, leave, verdicts, rules }) {
  const [start, end, breakStart, breakEnd] = [rules.start, rules.end, rules.breakStart, rules.breakEnd].map(minutesOf);
  const off = isOffDay(punches), fullLeave = leave.days >= 1, halfLeave = leave.days > 0 && !fullLeave;
  const decided = verdicts.filter((v) => v.verdict !== null);
  const fixed = decided.findLast((v) => v.verdict === 'fixed');
  const absent = decided.some((v) => v.kind === 'missing_day' && v.verdict === 'not_worked');
  const { in: from, out: to } = punches;

  // 출근과 퇴근 사이로 셀 구간. 쉬는 날과 하루 휴가의 기록은 결론이 있어야만 센다.
  let span = null;
  if (fixed) span = [fixed.start_at, fixed.end_at];
  else if (!absent && !off && !fullLeave && from !== null && to !== null) span = [from, to];

  // 분마다 한 번만 센다. 기록과 결론, 결론과 결론이 겹쳐도 두 번 더해지지 않는다.
  const regular = new Set(), extra = new Set(), lunch = new Set();
  const mark = ([a, b], { atLunch, outside }) => {
    for (let m = minutesOf(a); m < minutesOf(b); m += 1) {
      if (off || m < start || m >= end) {
        if (outside) extra.add(m);
      } else if (m < breakStart || m >= breakEnd || atLunch) regular.add(m);
      else lunch.add(m);
    }
  };
  if (span) mark(span, { atLunch: false, outside: false });
  for (const v of decided) {
    if (v.verdict === 'worked') mark([v.start_at, v.end_at], { atLunch: v.kind === 'self', outside: true });
  }
  const skipped = [...lunch].filter((m) => !regular.has(m)).length;

  const basis = [];
  if (off) basis.push(punches.holiday ? '회사 쉬는 날' : '주말');
  if (fullLeave) basis.push('유급휴가 하루');
  if (halfLeave) basis.push({ am: '오전 반차', pm: '오후 반차' }[leave.half] ?? '반차(오전·오후 모름)');
  if (from !== null || to !== null) basis.push(`기록 ${from ?? '없음'}~${to ?? '없음'}`);
  if (absent) basis.push(ABSENT);
  for (const v of decided) {
    if (v.verdict === 'fixed') basis.push(`${KINDS[v.kind]}: 실제 출근·퇴근을 ${v.start_at}~${v.end_at} 로 확인${v === fixed ? '' : ' (뒤의 결론이 있어 쓰지 않음)'}`);
    else if (v.verdict === 'worked') basis.push(`${KINDS[v.kind]}: ${v.start_at}~${v.end_at} 에 일한 것으로 확인`);
    else if (v.kind !== 'missing_day') basis.push(`${KINDS[v.kind]}: 일한 시간이 아닌 것으로 확인`);
  }
  if (skipped > 0) basis.push(`예정된 점심 ${skipped}분을 뺌`);

  const open = openKinds({ punches, leave, verdicts, rules });
  if (open.length > 0) basis.push(`아직 결론 없음: ${open.map((k) => KINDS[k]).join(', ')}`);

  // 앱이 정하지 않고 사람이 다시 볼 것
  const found = foundKinds({ punches, leave, rules });
  const stale = decided.filter((v) => v.kind !== 'self' && !found.includes(v.kind)).map((v) => KINDS[v.kind]);
  if (halfLeave && regular.size > (end - start - (breakEnd - breakStart)) / 2) basis.push(`${LOOK}반차인데 정한 시간의 반을 넘습니다. 잘라 내지 않았습니다`);
  if (halfLeave && !off && from === null && to === null && decided.length === 0) basis.push(`${LOOK}반차가 아닌 시간의 기록이 없습니다`);
  if (off && fixed) basis.push(`${LOOK}쉬는 날은 일한 시간이 있었다는 결론만 셉니다. 고친 시각은 세지 않았습니다`);
  if (stale.length > 0) basis.push(`${LOOK}결론 뒤에 기록이 달라졌습니다 (${stale.join(', ')}). 결론대로 셌습니다`);

  return { regular: regular.size, extra: extra.size, leave: leave.days * LEAVE_DAY, open: open.length, basis: basis.join('\n') };
}

// ── 읽기 ─────────────────────────────────────
// 지금 기록으로 센 하루하루. 사람 번호 → [{ workOn, regular, extra, leave, open, basis, kinds }]. 센 날이 없는 사람은 나오지 않는다.
async function countMonth(db, people, month, today) {
  const from = `${month}-01`, to = monthEnd(month);
  const days = await daysOf(db, people, from, to, today);
  const written = Map.groupBy(await conclusionsOf(db, people.map((p) => p.user_id), from, to), (v) => `${v.userId}:${v.workOn}`);
  return Map.groupBy(days.map(({ userId, workOn, holiday, leave, half, in: start, out }) => {
    const input = {
      punches: { workOn, holiday, in: start, out }, leave: { days: leave, half }, verdicts: written.get(`${userId}:${workOn}`) ?? [], rules: WORK_RULES,
    };
    return { userId, workOn, ...countDay(input), kinds: openKinds(input) };
  }), (d) => d.userId);
}

async function findClosing(db, month) {
  return (await db.query(
    `SELECT c.id, c.closed_at, u.display_name AS closer FROM work_closings c JOIN users u ON u.id = c.closed_by WHERE c.month = $1::date`, [`${month}-01`])).rows[0] ?? null;
}

// 저장한 하루하루. countMonth 와 같은 모양이다.
async function savedMonth(db, closing, people) {
  const { rows } = await db.query(
    `SELECT user_id AS "userId", to_char(work_on, 'YYYY-MM-DD') AS "workOn", regular, extra, leave_minutes AS leave, 0 AS open, basis
       FROM work_closing_days WHERE closing_id = $1 AND user_id = ANY($2::bigint[]) ORDER BY work_on`, [closing.id, people.map((p) => p.user_id)]);
  return Map.groupBy(rows.map((r) => ({ ...r, kinds: [] })), (d) => d.userId);
}

async function adjustmentsOf(db, closing, people) {
  const { rows } = await db.query(
    `SELECT a.id, a.user_id AS "userId", to_char(a.work_on, 'YYYY-MM-DD') AS "workOn", a.field, a.minutes, a.reason, a.created_at, u.display_name AS by
       FROM work_adjustments a JOIN users u ON u.id = a.created_by
      WHERE a.closing_id = $1 AND a.user_id = ANY($2::bigint[]) ORDER BY a.work_on, a.id`, [closing.id, people.map((p) => p.user_id)]);
  return Map.groupBy(rows, (a) => a.userId);
}

const sumOf = (rows, key) => rows.reduce((n, r) => n + r[key], 0);

// 마감 뒤에 승인된 출퇴근 정정과 휴가. 마감본은 바꾸지 않고, 그날을 지금 기록으로 다시 센 값(now)을 옆에 준다.
// 승인의 때는 그 트랜잭션이 시작한 때라 마감과 겹치면 마감보다 조금 앞설 수 있다. 그래서 한 시간 앞부터 찾고, 앞선 것은 숫자가 다를 때만 넣는다.
async function changedAfter(db, { closing, month, today, people, saved }) {
  const range = [people.map((p) => p.user_id), `${month}-01`, monthEnd(month), new Date(closing.closed_at.getTime() - 3_600_000)];
  const events = [
    ...(await correctionsSince(db, ...range)).map((e) => ({ ...e, what: `출퇴근 정정 승인 (${PUNCHES[e.kind]} ${e.time})` })),
    ...(await leaveSince(db, ...range)).map((e) => ({ ...e, what: `${e.kind === 'use' ? '휴가' : '휴가 취소'} (${e.days >= 1 ? '하루' : '반차'})` })),
  ];
  if (events.length === 0) return [];
  const touched = new Set(events.map((e) => e.user_id));
  const counted = await countMonth(db, people.filter((p) => touched.has(p.user_id)), month, today);
  const on = (days, e) => days.get(e.user_id)?.find((d) => d.workOn === e.work_on) ?? null;
  return events.map((e) => {
    const before = on(saved, e), now = on(counted, e);
    return { ...e, person: people.find((p) => p.user_id === e.user_id), before, now, differs: Object.keys(FIELDS).some((k) => (before?.[k] ?? 0) !== (now?.[k] ?? 0)) };
  }).filter((e) => e.differs || e.at > closing.closed_at).sort((a, b) => a.at - b.at);
}

// 마감을 막는 처리되지 않은 신청. 모두의 것이다.
async function pendingIn(db, month) {
  const [from, to] = [`${month}-01`, monthEnd(month)];
  return [
    ...(await pendingCorrectionsIn(db, from, to)).map((c) => ({ userId: c.user_id, workOn: c.work_on, what: `출퇴근 정정 결재 중 (${PUNCHES[c.kind]})` })),
    ...(await pendingLeavesIn(db, from, to)).map((l) => ({
      userId: l.user_id, workOn: l.start_on, what: `${l.type === 'request' ? '휴가 신청' : '휴가 취소'} 결재 중 (${l.start_on} ~ ${l.last_on})`,
    })),
  ];
}

// 마감하려면 끝나야 하는 것: { userId, workOn, what, kind? }. kind 가 있으면 확인거리다.
const remainingOf = (counted, pending) => [
  ...[...counted.values()].flat().flatMap((d) => d.kinds.map((kind) => ({ userId: d.userId, workOn: d.workOn, kind, what: KINDS[kind] }))),
  ...pending,
];

// 한 달. viewer 가 볼 수 있는 사람의 것만 읽는다. userId 를 주면 그 사람만이고, 없거나 볼 수 없으면 null 이다.
//   people: { person, days, adjustments, totals, adjusted }. totals 는 정정까지 더한 값, adjusted 는 그 가운데 정정이다.
//   remaining 은 모두의 것이라 withRemaining(인사 담당의 목록)일 때만 읽는다.
export async function readWorkMonth(db, viewer, { month: rawMonth, userId = null, withRemaining = false }) {
  const today = await seoulToday(db);
  const month = readMonth(rawMonth, today);
  if (userId !== null && toId(userId) === null) return null;
  const visible = (await peopleOf(db, userId === null ? null : [toId(userId)])).filter((p) => canReadWorkMonth(viewer, p));
  if (userId !== null && visible.length === 0) return null;

  const closing = await findClosing(db, month);
  const days = closing ? await savedMonth(db, closing, visible) : await countMonth(db, visible, month, today);
  const adjustments = closing ? await adjustmentsOf(db, closing, visible) : new Map();
  const people = visible.filter((p) => userId !== null || days.has(p.user_id)).map((person) => {
    const own = days.get(person.user_id) ?? [], fixes = adjustments.get(person.user_id) ?? [];
    const adjusted = Object.fromEntries(Object.keys(FIELDS).map((k) => [k, sumOf(fixes.filter((a) => a.field === k), 'minutes')]));
    const totals = Object.fromEntries(Object.keys(FIELDS).map((k) => [k, sumOf(own, k) + adjusted[k]]));
    return { person, days: own, adjustments: fixes, adjusted, totals: { ...totals, open: sumOf(own, 'open') } };
  });
  const names = new Map(visible.map((p) => [p.user_id, p]));
  return {
    month, thisMonth: today.slice(0, 7), closing, people,
    changed: closing ? await changedAfter(db, { closing, month, today, people: visible, saved: days }) : [],
    remaining: withRemaining && !closing ? remainingOf(days, await pendingIn(db, month)).map((r) => ({ ...r, person: names.get(r.userId) })) : [],
  };
}

// 마감한 달의 사람마다 합계(정정을 더한 값, 분)와 결근 일수 (47편). 마감하지 않았으면 null, 마감본에 없는 사람은 나오지 않는다.
// 모두의 것을 읽는다. 볼 수 있는 사람인지는 부르는 쪽이 먼저 본다.
export async function closedWorkOf(db, month) {
  const closing = await findClosing(db, month);
  if (!closing) return null;
  const people = await peopleOf(db);
  const adjustments = await adjustmentsOf(db, closing, people);
  return new Map([...await savedMonth(db, closing, people)].map(([userId, days]) => {
    const fixes = adjustments.get(userId) ?? [];
    const totals = Object.keys(FIELDS).map((k) => [k, sumOf(days, k) + sumOf(fixes.filter((a) => a.field === k), 'minutes')]);
    return [userId, { ...Object.fromEntries(totals), absent: days.filter((d) => d.basis.split('\n').includes(ABSENT)).length }];
  }));
}

// ── 마감 ─────────────────────────────────────
// 할 수 있는 사람인지는 경로가 먼저 본다. month 는 'YYYY-MM' 모양이다.
export async function closeWorkMonth(pool, { month, req }) {
  await withTransaction(pool, async (client) => {
    const today = await seoulToday(client);
    if (!isDay(`${month}-01`) || month >= today.slice(0, 7)) fail(400, '아직 끝나지 않은 달은 마감할 수 없습니다. 지난달까지만 마감합니다.');
    // 이 잠금을 얻으면 먼저 온 답과 결론은 모두 저장됐고, 새것은 마감이 끝날 때까지 기다린다. 아래의 문장들은 그 뒤의 값을 읽는다.
    await client.query('SELECT pg_advisory_xact_lock(work_month_key($1::date))', [`${month}-01`]);
    if (await findClosing(client, month)) fail(409, '이미 마감한 달입니다.');

    // 처리되지 않은 신청을 먼저 읽는다. 나중에 읽으면 세고 난 뒤에 승인된 신청이 아무 데도 걸리지 않는다.
    const pending = await pendingIn(client, month);
    const counted = await countMonth(client, await peopleOf(client), month, today);
    const left = remainingOf(counted, pending);
    if (left.length > 0) fail(409, `끝나지 않은 것이 ${left.length}건 있어 마감하지 않았습니다. 아래의 남은 것을 먼저 끝내 주세요.`);
    const days = [...counted.values()].flat();
    if (days.length === 0) fail(400, '그달에 근무를 센 사람이 없습니다.');

    const { rows: [closing] } = await client.query(
      'INSERT INTO work_closings(month, closed_by) VALUES ($1::date, $2) RETURNING id', [`${month}-01`, req.user.id]);
    const column = (key) => days.map((d) => d[key]);
    await client.query(
      `INSERT INTO work_closing_days(closing_id, user_id, work_on, regular, extra, leave_minutes, basis)
       SELECT $1, * FROM unnest($2::bigint[], $3::date[], $4::int[], $5::int[], $6::int[], $7::text[])`,
      [closing.id, ...['userId', 'workOn', 'regular', 'extra', 'leave', 'basis'].map(column)]);
    await record(client, req, { action: 'work_month.close', resourceType: 'work_closing', resourceId: closing.id });
  });
}

// ── 정정 ─────────────────────────────────────
// 마감본의 줄은 그대로 두고 옆에 붙인다. 할 수 있는 사람인지는 경로가 먼저 본다. values 는 화면에서 온 글자 그대로다.
export async function addWorkAdjustment(pool, { month, person, values, req }) {
  await withTransaction(pool, async (client) => {
    const closing = await findClosing(client, month);
    if (!closing) fail(409, '아직 마감하지 않은 달입니다. 근무 확인에서 결론을 고쳐 적어 주세요.');
    const { on, field } = values;
    if (!isDay(on) || !on.startsWith(`${month}-`)) fail(400, `날짜는 ${month} 안의 날로 적어 주세요.`);
    if (!Object.hasOwn(FIELDS, field)) fail(400, '칸을 셋 가운데 하나로 골라 주세요.');
    const minutes = /^[+-]?\d{1,4}$/.test(values.minutes.trim()) ? Number(values.minutes) : 0;
    if (minutes === 0) fail(400, '더하거나 뺄 분을 0 이 아닌 정수로 적어 주세요. 빼려면 -30 처럼 적습니다.');
    const reason = values.reason.trim();
    if (reason === '') fail(400, '이유를 적어 주세요.');
    if ([...reason].length > REASON_MAX) fail(400, `이유는 ${REASON_MAX}자까지 적을 수 있습니다.`);
    if (reason.includes('\0')) fail(400, '저장할 수 없는 글자가 들어 있습니다.');

    // 그 하루를 잠가, 동시에 온 정정 둘이 저마다 한도 안이라고 보는 일을 막는다.
    const key = [closing.id, person.user_id, on];
    const { rows: [day] } = await client.query(
      `SELECT regular, extra, leave_minutes AS leave FROM work_closing_days WHERE closing_id = $1 AND user_id = $2 AND work_on = $3::date FOR UPDATE`, key);
    if (!day) fail(400, '마감본에 없는 날입니다 (입사 전이거나 퇴사한 뒤).');
    const { rows: [{ sum }] } = await client.query(
      `SELECT coalesce(sum(minutes), 0)::int AS sum FROM work_adjustments WHERE closing_id = $1 AND user_id = $2 AND work_on = $3::date AND field = $4`, [...key, field]);
    const before = day[field] + sum, after = before + minutes;
    if (after < 0 || after > DAY_MAX) fail(400, `정정한 뒤의 값은 0분에서 ${DAY_MAX}분 사이여야 합니다. 그날의 ${FIELDS[field]}은 지금 ${before}분입니다.`);

    await client.query(
      `INSERT INTO work_adjustments(closing_id, user_id, work_on, field, minutes, reason, created_by) VALUES ($1, $2, $3::date, $4, $5, $6, $7)`,
      [...key, field, minutes, reason, req.user.id]);
    await record(client, req, { action: 'work_month.adjust', resourceType: 'user', resourceId: person.user_id, detail: { field, minutes } });
  });
}
