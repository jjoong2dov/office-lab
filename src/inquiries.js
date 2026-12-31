// 고객 문의와 답하기로 한 날 (70편): inquiries, inquiry_events 를 읽고 바꾸는 일은 이 파일에만 둔다 (연습 자료를 넣는 sample-inquiries.js 만 빼고).
// 답하기로 한 날은 저절로 늘지 않는다. 고객이 더 말해도, 답해도, 맡은 사람이 바뀌어도 사람이 새로 적기 전에는 그대로다.
// '답한 기록' 은 앱이 보낸 것이 아니다. 직원이 답한 뒤에 답한 날과 함께 적은 것이다.
// 누가 무엇을 할 수 있는지는 policy.js 가 정한다. 기록(audit_events)에 제목과 글은 넣지 않는다. 업무 오류는 TaskError 다.
// 잠그는 순서는 늘 문의 → 맡을 사용자다.
import { isDay } from './approval-delegation.js';
import { formatDocNo } from './approval-number.js';
import { record } from './audit.js';
import { daysUntil } from './contracts.js';
import { readTx, withTransaction } from './db.js';
import { countInto } from './menu-counts.js';
import { isKey } from './orders.js';
import { canAnswerInquiry, canUseInquiries, inquiryOwnerOk } from './policy.js';
import { todayInSeoul } from './stock.js';
import { TaskError, readText } from './tasks.js';

export const TITLE_MAX = 100;
export const TEXT_MAX = 2000;    // 고객이 한 말, 답한 기록, 메모
export const SHORT_MAX = 200;    // 까닭과 끝낸 한 줄
export const CLOSED_SHOWN = 100; // 끝난 목록은 나중에 끝낸 것부터 이만큼만 보인다

export const TURNS = { ours: '우리가 답할 차례', theirs: '고객을 기다림', closed: '끝남' };

// fresh 면 화면을 새 submit_key 로 다시 그린다.
const fail = (status, message, more = {}) => { throw Object.assign(new TaskError(status, message), more); };
const isId = (v) => /^\d{1,15}$/.test(String(v));

// ── 규칙 ─────────────────────────────────────
// 넘겼는가. DB 도 시계도 쓰지 않는다. 목록, 홈, 메뉴의 숫자가 모두 이 함수로 정한다. 당일은 넘긴 것이 아니다.
export const isOver = ({ turn, answer_by: answerBy }, today) => turn === 'ours' && today > answerBy;

// 며칠 넘겼나. 넘기지 않았으면 0.
export const daysOver = (inquiry, today) => (isOver(inquiry, today) ? -daysUntil(inquiry.answer_by, today) : 0);

// ── 읽기 ─────────────────────────────────────
// owner_ok 는 맡은 사람이 지금도 영업팀의 재직자인가. ours_since 는 우리 차례가 된 때(마지막 답 뒤에 고객이 처음 말한 때).
const VIEW = `SELECT * FROM (
  SELECT i.id, i.inquiry_no, i.partner_id, p.name AS partner, i.title, to_char(i.received_on, 'YYYY-MM-DD') AS received_on,
         to_char(i.answer_by, 'YYYY-MM-DD') AS answer_by, i.owner_id, o.display_name AS owner_name, ${inquiryOwnerOk('o')} AS owner_ok,
         i.turn, i.closed_at, i.rev, i.created_at,
         (SELECT min(e.created_at) FROM inquiry_events e WHERE e.inquiry_id = i.id AND e.kind = 'said'
             AND e.id > coalesce((SELECT max(a.id) FROM inquiry_events a WHERE a.inquiry_id = i.id AND a.kind = 'answer'), 0)) AS ours_since,
         (SELECT to_char(max(a.answered_on), 'YYYY-MM-DD') FROM inquiry_events a WHERE a.inquiry_id = i.id AND a.kind = 'answer') AS answered_on
    FROM inquiries i JOIN partners p ON p.id = i.partner_id JOIN users o ON o.id = i.owner_id) v`;

// 목록 한 칸(box)과 칸마다의 수. over 와 ours 는 답하기로 한 날이 이른 것부터, theirs 는 답한 지 오래된 것부터, closed 는 나중에 끝낸 것부터.
export async function listInquiries(pool, box) {
  return readTx(pool, async (db) => {
    const today = await todayInSeoul(db);
    const { rows: open } = await db.query(`${VIEW} WHERE v.turn <> 'closed' ORDER BY v.answer_by, v.id`);
    const { rows: [{ n: closedCount }] } = await db.query(`SELECT count(*)::int AS n FROM inquiries WHERE turn = 'closed'`);
    const boxes = {
      over: open.filter((i) => isOver(i, today)),
      ours: open.filter((i) => i.turn === 'ours'),
      theirs: open.filter((i) => i.turn === 'theirs').sort((a, b) => (a.answered_on < b.answered_on ? -1 : a.answered_on > b.answered_on ? 1 : a.id - b.id)),
    };
    const inquiries = boxes[box] ?? (await db.query(`${VIEW} WHERE v.turn = 'closed' ORDER BY v.closed_at DESC, v.id DESC LIMIT $1`, [CLOSED_SHOWN])).rows;
    return { today, inquiries, counts: { over: boxes.over.length, ours: boxes.ours.length, theirs: boxes.theirs.length, closed: closedCount } };
  });
}

// 내가 맡았고 우리가 답할 차례인 것 (홈). 아직 넘기지 않은 것도 들어간다.
export async function listMyInquiries(db, user) {
  if (!canUseInquiries(user)) return [];
  return (await db.query(`${VIEW} WHERE v.turn = 'ours' AND v.owner_id = $1 ORDER BY v.answer_by, v.id`, [user.id])).rows;
}

const EVENTS = `SELECT e.id, e.kind, e.body, to_char(e.answered_on, 'YYYY-MM-DD') AS answered_on, e.late_days,
       to_char(e.old_by, 'YYYY-MM-DD') AS old_by, to_char(e.new_by, 'YYYY-MM-DD') AS new_by, e.created_at,
       to_char(e.created_at AT TIME ZONE 'Asia/Seoul', 'YYYY-MM-DD') AS made_on, u.display_name AS actor
  FROM inquiry_events e JOIN users u ON u.id = e.actor_id WHERE e.inquiry_id = $1`;

// 한 건과 이력(먼저 적은 것부터). 모두 같은 순간의 값이다. 없으면 null. 볼 수 있는 사람인지는 부르기 전에 canUseInquiries 로 본다.
export async function loadInquiry(pool, id) {
  if (!isId(id)) return null;
  return readTx(pool, async (db) => {
    const { rows: [inquiry] } = await db.query(`${VIEW} WHERE v.id = $1`, [id]);
    if (!inquiry) return null;
    const { rows: events } = await db.query(`${EVENTS} ORDER BY e.id`, [id]);
    return { inquiry, events, today: await todayInSeoul(db) };
  });
}

// 고객에게 읽어 줄 내용: 고객이 한 말과 우리가 답한 것만. 나머지 종류는 읽지도 않는다.
// 날짜순이다. 처음 한 말은 받은 날, 더 한 말은 적은 날, 답은 답한 날이고, 같은 날이면 적은 순서다.
export async function loadPlain(pool, id) {
  if (!isId(id)) return null;
  return readTx(pool, async (db) => {
    const { rows: [inquiry] } = await db.query(
      `SELECT i.id, i.inquiry_no, p.name AS partner, to_char(i.received_on, 'YYYY-MM-DD') AS received_on
         FROM inquiries i JOIN partners p ON p.id = i.partner_id WHERE i.id = $1`, [id]);
    if (!inquiry) return null;
    const { rows } = await db.query(`${EVENTS} AND e.kind IN ('said', 'answer') ORDER BY e.id`, [id]);
    const lines = rows.map((e, n) => ({ kind: e.kind, body: e.body, on: n === 0 ? inquiry.received_on : e.answered_on ?? e.made_on }));
    lines.sort((a, b) => (a.on < b.on ? -1 : a.on > b.on ? 1 : 0));   // 같은 날은 앞의 순서 그대로다
    return { inquiry, lines, today: await todayInSeoul(db) };
  });
}

// 맡을 수 있는 사람: 영업팀 재직자
export async function ownerChoices(db) {
  return (await db.query(`SELECT u.id, u.display_name, u.title FROM users u WHERE ${inquiryOwnerOk('u')} ORDER BY u.display_name, u.id`)).rows;
}

// 새 문의에서 고를 수 있는 거래처: 고객이고 사용 중인 곳
export async function customerChoices(db) {
  return (await db.query(`SELECT id, name FROM partners WHERE kind <> 'supplier' AND stopped_at IS NULL ORDER BY name, id`)).rows;
}

// 메뉴의 숫자: 내 것만이 아니라 영업팀 전체의 넘긴 것. 다른 부서는 세지 않는다.
export function withInquiries(pool) {
  return async (req, res, next) => {
    if (canUseInquiries(req.user)) {
      await countInto(pool, req, 'inquiries', async (db) => {
        const today = await todayInSeoul(db);
        const { rows } = await db.query(`SELECT turn, to_char(answer_by, 'YYYY-MM-DD') AS answer_by FROM inquiries WHERE turn = 'ours'`);
        return rows.filter((i) => isOver(i, today)).length;
      });
    }
    next();
  };
}

// ── 접수 ─────────────────────────────────────
// 맡을 사람이 영업팀 재직자인지 본다. 저장이 끝날 때까지 퇴사나 부서 이동과 섞이지 않게 줄을 잠근다. 이름을 돌려준다.
async function lockOwner(client, userId) {
  const { rows: [owner] } = !isId(userId) ? { rows: [] } : await client.query(
    `SELECT u.id, u.display_name FROM users u WHERE u.id = $1 AND ${inquiryOwnerOk('u')} FOR SHARE`, [userId]);
  return owner ?? fail(400, '맡은 사람을 다시 골라 주세요. 영업팀의 재직자만 맡을 수 있습니다.');
}

// 다음 문의 번호. 되돌려지면 번호도 되돌려진다 (quotes.js 의 nextQuoteNo 와 같은 방법). 연도는 받은 날이 아니라 적은 날의 것이다.
export async function nextInquiryNo(client) {
  const year = (await todayInSeoul(client)).slice(0, 4);
  const { rows: [{ last_no: seq }] } = await client.query(
    `INSERT INTO inquiry_counters(year, last_no) VALUES ($1, 1)
     ON CONFLICT (year) DO UPDATE SET last_no = inquiry_counters.last_no + 1 RETURNING last_no`, [Number(year)]);
  return formatDocNo({ code: 'Q', year, seq });
}

const addEvent = (client, { id, kind, body, answeredOn = null, lateDays = null, oldBy = null, newBy = null, actorId }) => client.query(
  `INSERT INTO inquiry_events(inquiry_id, kind, body, answered_on, late_days, old_by, new_by, actor_id)
   VALUES ($1, $2, $3, $4::date, $5, $6::date, $7::date, $8)`, [id, kind, body, answeredOn, lateDays, oldBy, newBy, actorId]);

// 문의를 만들고 번호(id)를 돌려준다. 같은 사람이 같은 submit_key 를 또 보내면 내용이 달라도 처음 저장한 것의 번호다.
export async function createInquiry(pool, { values, req }) {
  const me = req.user.id;
  if (!isKey(values.submit_key)) fail(400, '화면의 확인 값이 없습니다. 내용을 확인하고 다시 눌러 주세요.', { fresh: true });
  const saved = async () => {
    const { rows: [found] } = await pool.query('SELECT id, created_by FROM inquiries WHERE submit_key = $1', [values.submit_key]);
    if (!found) return null;
    return Number(found.created_by) === Number(me) ? found.id : fail(409, '이 화면의 확인 값은 이미 쓰였습니다. 내용을 확인하고 다시 눌러 주세요.', { fresh: true });
  };
  const before = await saved();
  if (before !== null) return before;

  if (!isId(values.partner)) fail(400, '거래처를 골라 주세요.');
  const title = readText(values.title, { name: '제목', max: TITLE_MAX });
  const said = readText(values.said, { name: '고객이 한 말', max: TEXT_MAX, lines: true });
  if (!isDay(values.received_on)) fail(400, '받은 날은 실제로 있는 날로 적어 주세요.');
  if (!isDay(values.answer_by)) fail(400, '답하기로 한 날은 실제로 있는 날로 적어 주세요.');
  if (values.answer_by < values.received_on) fail(400, '답하기로 한 날은 받은 날과 같거나 그 뒤여야 합니다.');

  try {
    return await withTransaction(pool, async (client) => {
      const today = await todayInSeoul(client);
      if (values.received_on > today) fail(400, `받은 날은 오늘(${today})까지만 적을 수 있습니다.`);
      const { rows: [partner] } = await client.query('SELECT id, kind, stopped_at FROM partners WHERE id = $1 FOR SHARE', [values.partner]);
      if (!partner || partner.kind === 'supplier') fail(400, '거래처를 다시 골라 주세요. 고객인 거래처여야 합니다.');
      if (partner.stopped_at !== null) fail(409, '사용 중지한 거래처입니다. 다시 쓰게 한 뒤에 적을 수 있습니다.');
      const owner = await lockOwner(client, values.owner_id);
      const { rows: [{ id }] } = await client.query(
        `INSERT INTO inquiries(inquiry_no, partner_id, title, received_on, answer_by, owner_id, created_by, submit_key)
         VALUES ($1, $2, $3, $4::date, $5::date, $6, $7, $8) RETURNING id`,
        [await nextInquiryNo(client), partner.id, title, values.received_on, values.answer_by, owner.id, me, values.submit_key]);
      await addEvent(client, { id, kind: 'said', body: said, actorId: me });
      await record(client, req, { action: 'inquiry.create', resourceType: 'inquiry', resourceId: id });
      return id;
    });
  } catch (e) {
    // 같은 키가 동시에 왔다. UNIQUE 가 하나만 받았고, 이쪽은 번호까지 되돌려졌다.
    if (e.code === '23505' && e.constraint === 'inquiries_submit_key_key') return saved();
    throw e;
  }
}

// ── 이력에 적기 ───────────────────────────────
const longText = (values, name) => readText(values.body, { name, max: TEXT_MAX, lines: true });
const shortText = (values, name) => readText(values.body, { name, max: SHORT_MAX });
function newAnswerBy(raw, today) {
  if (!isDay(raw)) fail(400, '새로 답할 날은 실제로 있는 날로 적어 주세요.');
  if (raw < today) fail(400, `새로 답할 날은 오늘(${today})부터 적을 수 있습니다.`);
  return raw;
}
const ONLY_OWNER = '맡은 사람과 영업팀 부서장만 할 수 있습니다.';

// 종류마다: 누가(can), 지금 상태에서 되는가(possible. 안 되면 why 로 409), 무엇이 남고 바뀌는가(work).
// work 는 잠근 문의와 적은 값을 받아 { event, set } 을 돌려준다. 문의를 여기서 바꾸지 않는다. 틀린 값은 400.
export const ACTIONS = {
  said: {
    can: canUseInquiries, only: '영업팀만 적을 수 있습니다.', possible: () => true,
    work(client, i, values, { today }) {
      const body = longText(values, '고객이 한 말');
      const raw = values.answer_by.trim();
      if (raw === '') {
        if (i.turn === 'closed') fail(400, '끝난 문의를 다시 열 때는 새로 답할 날을 꼭 적어 주세요.');
        return { event: { body }, set: { turn: 'ours' } };
      }
      // 이미 우리 차례면 약속한 날이 살아 있다. 여기서 바꾸게 두면 까닭 없이, 맡지 않은 사람이 미룰 수 있다.
      if (i.turn === 'ours') fail(409, '이미 우리가 답할 차례라 여기서는 답할 날을 바꿀 수 없습니다. ‘답할 날 바꾸기’ 에 까닭과 함께 적어 주세요.');
      const by = newAnswerBy(raw, today);
      return { event: { body, ...(by === i.answer_by ? {} : { oldBy: i.answer_by, newBy: by }) }, set: { turn: 'ours', answer_by: by } };
    },
  },
  answer: {
    can: canAnswerInquiry, only: `답한 기록은 ${ONLY_OWNER}`,
    possible: (i) => i.turn !== 'closed', why: '끝난 문의입니다. 고객이 다시 말했으면 그 말부터 적어 주세요.',
    work(client, i, values, { today }) {
      const body = longText(values, '답한 내용');
      const on = values.answered_on;
      if (!isDay(on)) fail(400, '답한 날은 실제로 있는 날로 적어 주세요.');
      if (on < i.received_on || on > today) fail(400, `답한 날은 받은 날(${i.received_on})부터 오늘(${today})까지로 적어 주세요. 아직 답하지 않았으면 답한 뒤에 적습니다.`);
      // 고객을 기다리는 동안 덧붙인 답은 이미 약속을 지킨 뒤라 늦었는지 세지 않는다.
      const late = i.turn === 'ours' && on > i.answer_by ? daysUntil(on, i.answer_by) : null;
      return { event: { body, answeredOn: on, lateDays: late }, set: { turn: 'theirs' } };
    },
  },
  note: {
    can: canUseInquiries, only: '영업팀만 적을 수 있습니다.', possible: () => true,
    work: (client, i, values) => ({ event: { body: longText(values, '메모') }, set: {} }),
  },
  promise: {
    can: canAnswerInquiry, only: `답할 날을 바꾸는 것은 ${ONLY_OWNER}`,
    possible: (i) => i.turn === 'ours', why: '답할 날은 우리가 답할 차례일 때만 바꿀 수 있습니다.',
    work(client, i, values, { today }) {
      const body = shortText(values, '까닭');
      const by = newAnswerBy(values.answer_by, today);
      if (by === i.answer_by) fail(400, '지금과 같은 날입니다. 바뀐 것이 없어 저장하지 않았습니다.');
      return { event: { body, oldBy: i.answer_by, newBy: by }, set: { answer_by: by } };
    },
  },
  owner: {
    can: canAnswerInquiry, only: `맡은 사람을 바꾸는 것은 ${ONLY_OWNER}`, possible: () => true,
    async work(client, i, values) {
      const reason = values.body.trim() === '' ? '' : `\n${shortText(values, '까닭')}`;
      const owner = await lockOwner(client, values.owner_id);
      if (owner.id === i.owner_id) fail(400, '이미 맡은 사람입니다. 바뀐 것이 없어 저장하지 않았습니다.');
      return { event: { body: `${i.owner_name} → ${owner.display_name}${reason}` }, set: { owner_id: owner.id } };
    },
  },
  close: {
    can: canAnswerInquiry, only: `끝내는 것은 ${ONLY_OWNER}`,
    possible: (i) => i.turn === 'theirs', why: '우리가 답하고 고객을 기다리는 문의만 끝낼 수 있습니다.',
    work: (client, i, values) => ({ event: { body: shortText(values, '끝낸 한 줄') }, set: { turn: 'closed' } }),
  },
};

// 문의 하나에 적는다. 볼 수 없으면 404, 할 수 없는 사람이면 403, 옛 화면이거나 지금 상태에서 안 되면 409, 틀린 값이면 400.
// 문의 줄을 먼저 잠그고 나서 다시 읽는다. 동시에 와도 뒤에 온 것은 앞의 결과를 보고 거절된다.
export async function writeEvent(pool, { id, kind, values, req }) {
  const action = ACTIONS[kind];
  await withTransaction(pool, async (client) => {
    await client.query('SELECT 1 FROM inquiries WHERE id = $1 FOR UPDATE', [id]);
    const { rows: [i] } = await client.query(`${VIEW} WHERE v.id = $1`, [id]);
    if (!i || !canUseInquiries(req.user)) fail(404, '없는 문의입니다.');
    if (!action.can(req.user, i)) fail(403, action.only);
    if (values.rev !== String(i.rev)) fail(409, '저장하지 않았습니다. 이 화면을 연 뒤에 새로 적힌 것이 있습니다(방금 두 번 눌렀다면 앞의 것이 저장됐을 수 있습니다). 이력을 먼저 확인해 주세요.');
    if (!action.possible(i)) fail(409, action.why);
    const { event, set } = await action.work(client, i, values, { today: await todayInSeoul(client) });
    const next = { turn: i.turn, answer_by: i.answer_by, owner_id: i.owner_id, ...set };
    await client.query(
      `UPDATE inquiries SET turn = $2::text, answer_by = $3::date, owner_id = $4, rev = rev + 1,
              closed_at = CASE WHEN $2::text = 'closed' THEN coalesce(closed_at, clock_timestamp()) END WHERE id = $1`,
      [id, next.turn, next.answer_by, next.owner_id]);
    await addEvent(client, { id, kind, ...event, actorId: req.user.id });
    await record(client, req, { action: 'inquiry.event', resourceType: 'inquiry', resourceId: id, detail: { kind } });
  });
}
