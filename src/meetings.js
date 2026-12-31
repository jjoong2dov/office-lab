// 회의록과 할 일 (72편): meeting_* 표를 읽고 바꾸는 일은 이 파일에만 둔다.
// 안 끝난 할 일은 다음 회의에 이어진다. 복사하지 않는다: 할 일은 한 줄이고 meeting_carried 가 가리킨다.
// 누가 볼 수 있고 바꿀 수 있는지는 policy.js 가 정한다. 기록(audit_events)에 이름과 글은 넣지 않는다. 업무 오류는 TaskError 다.
import { isDay } from './approval-delegation.js';
import { record } from './audit.js';
import { readTx, withTransaction } from './db.js';
import { employed } from './employed.js';
import { isKey } from './orders.js';
import { canChangeAction, canChangeActionOwner, canEditMeeting, canReadMeeting } from './policy.js';
import { todayInSeoul } from './stock.js';
import { TaskError, readText } from './tasks.js';

export const NAME_MAX = 60;
export const NOTES_MAX = 5000;
export const DECISIONS_MAX = 20;
export const DECISION_MAX = 200;   // 정한 것 한 줄의 글자 수
export const ACTIONS_MAX = 5;
export const BODY_MAX = 200;
export const NOTE_MAX = 200;
export const PEOPLE_MAX = 30;      // 적는 사람까지

// fresh 면 화면을 새 submit_key 로 다시 그린다.
const fail = (status, message, more = {}) => { throw Object.assign(new TaskError(status, message), more); };
const isId = (v) => /^\d{1,15}$/.test(String(v));

// ── 규칙 ─────────────────────────────────────
// 회의 화면에 보일 이어진 일. DB 도 시계도 쓰지 않는다. actions 는 [{ id, status, due_on }], 날짜는 'YYYY-MM-DD' 글자다.
// 지금은 모두 맨 위(top)에 나온다. heldOn 은 그 회의의 날짜이고, 나눌 규칙이 생기면 쓴다.
export function carriedToShow(actions, heldOn) {  const top = [...actions].sort((a, b) => (a.due_on < b.due_on ? -1 : a.due_on > b.due_on ? 1 : Number(a.id) - Number(b.id)));
  return { top, rest: [] };
}

// 그 회의 날에 이미 지난 약속인가. 오늘이 아니라 회의 날짜로 본다. 끝난 것은 늦은 것이 아니다.
export const isLateAt = (action, heldOn) => action.status === 'open' && action.due_on < heldOn;

// ── 읽기 ─────────────────────────────────────
// 할 일이 있는 회의 모두: 처음 적힌 회의와 이어진 회의
const SPOTS = '(SELECT id AS action_id, meeting_id FROM meeting_actions UNION ALL SELECT action_id, meeting_id FROM meeting_carried)';

// $1 은 보는 사람. seen_in 은 이 사람이 참석한, 이 할 일이 있는 가장 최근 회의이고, 없으면 볼 수 없는 할 일이다.
// writer_ids 는 이 할 일이 있는 회의들의 회의록을 적은 사람. origin_on 은 처음 적힌 회의의 날짜인데, 그 회의에 참석한 사람에게만 준다.
const ACTIONS = `
  SELECT a.id, a.meeting_id, a.body, a.owner_id, o.display_name AS owner_name, NOT ${employed('o')} AS owner_gone,
         to_char(a.due_on, 'YYYY-MM-DD') AS due_on, a.status, a.rev, m.created_at,
         CASE WHEN EXISTS (SELECT 1 FROM meeting_people p WHERE p.meeting_id = a.meeting_id AND p.user_id = $1) THEN to_char(m.held_on, 'YYYY-MM-DD') END AS origin_on,
         ARRAY(SELECT x.written_by FROM ${SPOTS} s JOIN meetings x ON x.id = s.meeting_id WHERE s.action_id = a.id) AS writer_ids,
         (SELECT x.id FROM ${SPOTS} s JOIN meetings x ON x.id = s.meeting_id JOIN meeting_people p ON p.meeting_id = x.id AND p.user_id = $1
           WHERE s.action_id = a.id ORDER BY x.held_on DESC, x.id DESC LIMIT 1) AS seen_in
    FROM meeting_actions a JOIN meetings m ON m.id = a.meeting_id JOIN users o ON o.id = a.owner_id`;

const MEETING = `
  SELECT m.id, m.series_id, s.name AS series_name, to_char(m.held_on, 'YYYY-MM-DD') AS held_on, m.notes, m.decisions,
         m.written_by, w.display_name AS writer_name, m.edited_at, m.rev, m.created_at,
         ARRAY(SELECT p.user_id FROM meeting_people p WHERE p.meeting_id = m.id) AS people_ids
    FROM meetings m JOIN meeting_series s ON s.id = m.series_id JOIN users w ON w.id = m.written_by`;

// 내가 참석한 회의. 새것부터. open_left 는 그 회의에서 나왔거나 이어진 일 가운데 지금 안 끝난 것의 수.
export async function listMeetings(db, user) {
  return (await db.query(
    `SELECT m.id, m.series_id, s.name AS series_name, to_char(m.held_on, 'YYYY-MM-DD') AS held_on, w.display_name AS writer_name,
            (SELECT count(*)::int FROM ${SPOTS} x JOIN meeting_actions a ON a.id = x.action_id WHERE x.meeting_id = m.id AND a.status = 'open') AS open_left
       FROM meetings m JOIN meeting_people p ON p.meeting_id = m.id AND p.user_id = $1
       JOIN meeting_series s ON s.id = m.series_id JOIN users w ON w.id = m.written_by
      ORDER BY m.held_on DESC, m.id DESC`, [user.id])).rows;
}

// 내가 한 번이라도 참석한 묶음. last_on 은 내가 참석한 회의 가운데 마지막 날이다(못 본 회의가 있다는 것은 알리지 않는다).
export async function listSeries(db, user) {
  return (await db.query(
    `SELECT s.id, s.name, c.display_name AS creator_name, to_char(max(m.held_on), 'YYYY-MM-DD') AS last_on
       FROM meeting_series s JOIN meetings m ON m.series_id = s.id JOIN meeting_people p ON p.meeting_id = m.id AND p.user_id = $1
       JOIN users c ON c.id = s.created_by GROUP BY s.id, c.display_name ORDER BY max(m.held_on) DESC, s.id DESC`, [user.id])).rows;
}

// 새 회의에 이어질 할 일. 내가 못 본 회의에서 나온 것도 있다. times 는 새 회의에서 몇 번째 이어지는 것이 되나.
export async function listOpenActions(db, user, seriesId) {
  return (await db.query(
    `SELECT v.*, 1 + (SELECT count(*)::int FROM meeting_carried c WHERE c.action_id = v.id) AS times
       FROM (${ACTIONS} WHERE m.series_id = $2 AND a.status = 'open') v ORDER BY v.id`, [user.id, seriesId])).rows;
}

// 할 일마다 새로 맡을 수 있는 사람: writerId 가 적은, 그 할 일이 있는 회의의 참석자 가운데 재직자.
const NEW_OWNERS = `
  SELECT a.id AS action_id, u.id, u.display_name, u.title FROM meeting_actions a JOIN users u ON ${employed('u')}
     AND EXISTS (SELECT 1 FROM ${SPOTS} s JOIN meetings x ON x.id = s.meeting_id AND x.written_by = $1
                   JOIN meeting_people p ON p.meeting_id = x.id AND p.user_id = u.id WHERE s.action_id = a.id)
   WHERE a.id = ANY($2::bigint[])`;

// 회의 하나와 이어진 일, 이 회의의 할 일. 없거나 볼 수 없으면 meeting 이 null 이고, exists 로 둘을 가른다 (거부를 기록할 때만 쓴다).
export async function loadMeeting(pool, user, id) {
  if (!isId(id)) return { meeting: null, exists: false };
  return readTx(pool, async (db) => {
    const { rows: [meeting] } = await db.query(`${MEETING} WHERE m.id = $1`, [id]);
    if (!canReadMeeting(user, meeting)) return { meeting: null, exists: Boolean(meeting) };
    const { rows: people } = await db.query(
      `SELECT u.id, u.display_name, u.title, u.status = 'left' AS has_left FROM meeting_people p JOIN users u ON u.id = p.user_id
        WHERE p.meeting_id = $1 ORDER BY u.display_name, u.id`, [id]);
    // 묶음을 잠근 뒤에 회의 번호를 받으므로, 번호의 순서가 이어진 순서다.
    const { rows: carried } = await db.query(
      `SELECT v.*, (SELECT count(*)::int FROM meeting_carried c WHERE c.action_id = v.id AND c.meeting_id <= $2) AS times
         FROM (${ACTIONS} WHERE a.id IN (SELECT action_id FROM meeting_carried WHERE meeting_id = $2)) v`, [user.id, id]);
    const { rows: actions } = await db.query(`${ACTIONS} WHERE a.meeting_id = $2 ORDER BY a.id`, [user.id, id]);
    const all = [...carried, ...actions].map((a) => a.id);
    // 까닭에는 앞 회의의 이야기가 들어 있을 수 있다. 이 할 일이 있는 회의에 참석한 때부터의 이력만 준다.
    const { rows: log } = await db.query(
      `SELECT l.id, l.action_id, l.kind, l.note, to_char(l.old_on, 'YYYY-MM-DD') AS old_on, to_char(l.new_on, 'YYYY-MM-DD') AS new_on, l.created_at, u.display_name AS actor
         FROM meeting_action_log l JOIN users u ON u.id = l.actor_id
        WHERE l.action_id = ANY($2::bigint[])
          AND EXISTS (SELECT 1 FROM ${SPOTS} s JOIN meetings x ON x.id = s.meeting_id JOIN meeting_people p ON p.meeting_id = x.id AND p.user_id = $1
                       WHERE s.action_id = l.action_id AND x.created_at <= l.created_at) ORDER BY l.id`, [user.id, all]);
    const { rows: owners } = await db.query(`${NEW_OWNERS} ORDER BY u.display_name, u.id`, [user.id, all]);
    const more = (a) => ({ ...a, log: log.filter((l) => l.action_id === a.id), new_owners: owners.filter((u) => u.action_id === a.id) });
    return { meeting, exists: true, today: await todayInSeoul(db), people, carried: carried.map(more), actions: actions.map(more) };
  });
}

// 이 할 일을 어느 회의 화면에서 보나. { seenIn: 회의 번호나 null, exists }
export async function whereToSee(db, user, actionId) {
  if (!isId(actionId)) return { seenIn: null, exists: false };
  const { rows: [a] } = await db.query(`${ACTIONS} WHERE a.id = $2`, [user.id, actionId]);
  return { seenIn: a?.seen_in ?? null, exists: Boolean(a) };
}

// 홈에 나올 것: 내가 맡은 안 끝난 할 일
export async function listMyActions(db, user) {
  return (await db.query(`${ACTIONS} WHERE a.owner_id = $1 AND a.status = 'open' ORDER BY a.due_on, a.id`, [user.id])).rows;
}

// 참석할 수 있는 사람: 나를 뺀 재직자
export async function peopleChoices(db, user) {
  return (await db.query(
    `SELECT u.id, u.display_name, u.title, d.name AS department_name FROM users u JOIN departments d ON d.id = u.department_id
      WHERE ${employed('u')} AND u.id <> $1 ORDER BY d.id, u.display_name, u.id`, [user.id])).rows;
}

// ── 쓰기: 회의 ─────────────────────────────────
function readNotes(values) {
  const notes = values.notes.trim() === '' ? '' : readText(values.notes, { name: '나눈 이야기', max: NOTES_MAX, lines: true });
  const lines = values.decisions.split(/\r\n?|\n/).filter((l) => l.trim() !== '');
  if (lines.length > DECISIONS_MAX) fail(400, `정한 것은 ${DECISIONS_MAX}줄까지 적을 수 있습니다.`);
  return { notes, decisions: lines.map((l) => readText(l, { name: '정한 것의 한 줄', max: DECISION_MAX })) };
}

function readPeople(raw, me) {
  const ids = raw.split(',').map((v) => v.trim()).filter(Boolean);
  if (!ids.every(isId)) fail(400, '참석자를 다시 골라 주세요.');
  const people = [...new Set([Number(me), ...ids.map(Number)])];
  if (people.length > PEOPLE_MAX) fail(400, `참석자는 적는 사람까지 모두 ${PEOPLE_MAX}명까지입니다.`);
  return people;
}

// 셋이 다 빈 줄은 넘어간다. 하나라도 적었으면 셋이 다 있어야 한다.
function readActions(values, people) {
  const out = [];
  for (let n = 1; n <= ACTIONS_MAX; n += 1) {
    const [body, owner, due] = ['action', 'owner', 'due'].map((k) => values[`${k}_${n}`]);
    if ([body, owner, due].every((v) => v.trim() === '')) continue;
    const text = readText(body, { name: `할 일 ${n}의 무엇`, max: BODY_MAX });
    if (!isId(owner) || !people.includes(Number(owner))) fail(400, `할 일 ${n}을 누가 하는지 참석자 가운데 한 명을 골라 주세요.`);
    if (!isDay(due)) fail(400, `할 일 ${n}을 언제까지 하는지 실제로 있는 날로 적어 주세요.`);
    if (due < values.held_on) fail(400, `할 일 ${n}의 날짜는 회의 날짜(${values.held_on})와 같거나 그 뒤여야 합니다.`);
    out.push({ body: text, owner: Number(owner), due });
  }
  return out;
}

// 회의를 적고 번호를 돌려준다. 같은 사람이 같은 submit_key 를 또 보내면 내용이 달라도 처음 저장한 것의 번호다.
export async function createMeeting(pool, { values, req }) {
  const me = req.user.id;
  if (!isKey(values.submit_key)) fail(400, '화면의 확인 값이 없습니다. 내용을 확인하고 다시 눌러 주세요.', { fresh: true });
  const saved = async () => {
    const { rows: [found] } = await pool.query('SELECT id, written_by FROM meetings WHERE submit_key = $1', [values.submit_key]);
    if (!found) return null;
    return Number(found.written_by) === Number(me) ? found.id : fail(409, '이 화면의 확인 값은 이미 쓰였습니다. 내용을 확인하고 다시 눌러 주세요.', { fresh: true });
  };
  const before = await saved();
  if (before !== null) return before;

  const old = values.series !== '';
  if (old === (values.series_name.trim() !== '')) fail(400, '이어지는 회의를 고르거나 새 이름을 적거나, 둘 가운데 하나만 해 주세요.');
  try {
    return await withTransaction(pool, async (client) => {
      // 묶음을 먼저 잠근다. 같은 묶음에 함께 적으면 뒤의 것은 앞의 회의에서 나온 할 일까지 보고 잇는다.
      if (old && !await lockSeries(client, values.series, me)) fail(404, '없는 회의 묶음입니다.');
      const name = old ? null : readText(values.series_name, { name: '새 회의 이름', max: NAME_MAX });
      const today = await todayInSeoul(client);
      if (!isDay(values.held_on)) fail(400, '회의 날짜는 실제로 있는 날로 적어 주세요.');
      if (values.held_on > today) fail(400, `회의 날짜는 오늘(${today})까지만 적을 수 있습니다.`);
      const people = readPeople(values.people, me);
      const { notes, decisions } = readNotes(values);
      const actions = readActions(values, people);
      // 저장이 끝날 때까지 퇴사 처리와 섞이지 않게 줄을 잠근다.
      const { rowCount } = await client.query(`SELECT 1 FROM users u WHERE u.id = ANY($1::bigint[]) AND ${employed('u')} ORDER BY u.id FOR SHARE`, [people]);
      if (rowCount !== people.length) fail(400, '참석자를 다시 골라 주세요. 재직 중인 사람만 고를 수 있습니다.');

      const seriesId = old ? values.series
        : (await client.query('INSERT INTO meeting_series(name, created_by) VALUES ($1, $2) RETURNING id', [name, me])).rows[0].id;
      // 막 끝내는 중인 할 일은 그것이 끝나기를 기다렸다가 다시 본다.
      const { rows: open } = await client.query(
        `SELECT a.id FROM meeting_actions a JOIN meetings m ON m.id = a.meeting_id WHERE m.series_id = $1 AND a.status = 'open' ORDER BY a.id FOR SHARE OF a`, [seriesId]);

      const { rows: [{ id }] } = await client.query(
        `INSERT INTO meetings(series_id, held_on, notes, decisions, written_by, submit_key, created_at)
         VALUES ($1, $2::date, $3, $4::text[], $5, $6, clock_timestamp()) RETURNING id`, [seriesId, values.held_on, notes, decisions, me, values.submit_key]);
      await client.query('INSERT INTO meeting_people(meeting_id, user_id) SELECT $1, unnest($2::bigint[])', [id, people]);
      await client.query('INSERT INTO meeting_carried(meeting_id, action_id) SELECT $1, unnest($2::bigint[])', [id, open.map((a) => a.id)]);
      for (const a of actions) {
        await client.query('INSERT INTO meeting_actions(meeting_id, body, owner_id, due_on) VALUES ($1, $2, $3, $4::date)', [id, a.body, a.owner, a.due]);
      }
      await record(client, req, {
        action: 'meeting.create', resourceType: 'meeting', resourceId: id, detail: { people: people.length, actions: actions.length, carried: open.length },
      });
      return id;
    });
  } catch (e) {
    // 같은 키가 동시에 왔다. UNIQUE 가 하나만 받았고, 이쪽은 새 묶음까지 되돌려졌다.
    if (e.code === '23505' && e.constraint === 'meetings_submit_key_key') return saved();
    throw e;
  }
}

// 참석한 적이 있는 묶음이면 잠그고 true
async function lockSeries(client, seriesId, userId) {
  if (!isId(seriesId)) return false;
  return (await client.query(
    `SELECT 1 FROM meeting_series s WHERE s.id = $1
        AND EXISTS (SELECT 1 FROM meetings m JOIN meeting_people p ON p.meeting_id = m.id WHERE m.series_id = s.id AND p.user_id = $2) FOR UPDATE`,
    [seriesId, userId])).rowCount === 1;
}

// 나눈 이야기와 정한 것만 고친다. 볼 수 없으면 404, 적은 사람이 아니면 403, 그사이에 바뀌었으면 409. 바뀐 것이 없으면 아무것도 하지 않는다.
export async function editMeeting(pool, { id, values, req }) {
  await withTransaction(pool, async (client) => {
    await client.query('SELECT 1 FROM meetings WHERE id = $1 FOR UPDATE', [id]);
    const { rows: [m] } = await client.query(`${MEETING} WHERE m.id = $1`, [id]);
    if (!canReadMeeting(req.user, m)) fail(404, '없는 회의입니다.');
    if (!canEditMeeting(req.user, m)) fail(403, '회의록을 고치는 것은 적은 사람만 할 수 있습니다.');
    if (values.rev !== String(m.rev)) fail(409, '보고 있는 사이에 회의록이 바뀌었습니다. 아래의 지금 내용을 확인해 주세요.');
    const { notes, decisions } = readNotes(values);
    if (notes === m.notes && JSON.stringify(decisions) === JSON.stringify(m.decisions)) return;
    await client.query('UPDATE meetings SET notes = $2, decisions = $3::text[], edited_at = clock_timestamp(), rev = rev + 1 WHERE id = $1', [id, notes, decisions]);
    await record(client, req, { action: 'meeting.edit', resourceType: 'meeting', resourceId: id });
  });
}

// ── 쓰기: 할 일 ─────────────────────────────────
const reason = (values) => readText(values.note, { name: '까닭', max: NOTE_MAX });
const ONLY = '맡은 사람과 회의록을 적은 사람만 할 수 있습니다.';

// 할 수 있는 일마다: 누가(can), 왜 안 되는지(only), 이력의 종류(log), 무엇이 바뀌는지(work).
// work 는 { sets, note, days } 를 돌려준다. sets 는 바꿀 칸, note 는 이력에 남길 글, days 는 [옛 날짜, 새 날짜].
export const ACTION_KINDS = {
  done: {
    can: canChangeAction, only: ONLY, log: 'done',
    work: (client, a, values) => ({
      sets: { status: 'done' }, note: values.note.trim() === '' ? null : readText(values.note, { name: '한 줄', max: NOTE_MAX }),
    }),
  },
  drop: {
    can: canChangeAction, only: ONLY, log: 'dropped',
    work: (client, a, values) => ({ sets: { status: 'dropped' }, note: reason(values) }),
  },
  due: {
    can: canChangeAction, only: ONLY, log: 'due',
    async work(client, a, values) {
      const note = reason(values);
      if (!isDay(values.due_on)) fail(400, '새 날짜는 실제로 있는 날로 적어 주세요.');
      const today = await todayInSeoul(client);
      if (values.due_on < today) fail(400, `새 날짜는 오늘(${today})부터 적을 수 있습니다.`);
      if (values.due_on === a.due_on) fail(400, '지금과 같은 날짜입니다. 바뀐 것이 없어 저장하지 않았습니다.');
      return { sets: { due_on: values.due_on }, note, days: [a.due_on, values.due_on] };
    },
  },
  owner: {
    can: canChangeActionOwner, only: '맡은 사람을 바꾸는 것은 회의록을 적은 사람만 할 수 있습니다.', log: 'owner',
    async work(client, a, values, me) {
      if (!a.owner_gone) fail(409, '맡은 사람이 재직 중입니다. 퇴사했을 때만 바꿀 수 있습니다.');
      const { rows: [next] } = isId(values.owner_id)
        ? await client.query(`${NEW_OWNERS} AND u.id = $3 FOR SHARE OF u`, [me, [a.id], values.owner_id]) : { rows: [] };
      if (!next) fail(400, '새로 맡을 사람을 회의의 참석자 가운데에서 골라 주세요. 재직 중인 사람만 됩니다.');
      return { sets: { owner_id: next.id }, note: [...`${a.owner_name} → ${next.display_name}`].slice(0, NOTE_MAX).join('') };
    },
  },
};

// 할 일 하나를 바꾼다. 볼 수 없으면 404, 할 수 없는 사람이면 403, 이미 끝났거나 그사이에 바뀌었으면 409.
// 줄을 먼저 잠그고 나서 다시 읽는다. 동시에 와도 뒤에 온 것은 앞의 결과를 보고 거절된다.
export async function changeAction(pool, { id, kind, values, req }) {
  const { can, only, log, work } = ACTION_KINDS[kind];
  const me = req.user.id;
  await withTransaction(pool, async (client) => {
    await client.query('SELECT 1 FROM meeting_actions WHERE id = $1 FOR UPDATE', [id]);
    const { rows: [a] } = await client.query(`${ACTIONS} WHERE a.id = $2`, [me, id]);
    if (!a?.seen_in) fail(404, '없는 할 일입니다.');
    if (!can(req.user, a)) fail(403, only);
    if (a.status !== 'open') fail(409, '이미 끝났거나 안 하기로 한 일입니다. 아래의 지금 상태를 봐 주세요.');
    if (values.rev !== String(a.rev)) fail(409, '보고 있는 사이에 할 일이 바뀌었습니다. 아래의 지금 내용을 확인해 주세요.');
    const { sets, note, days = [null, null] } = await work(client, a, values, me);
    // 칸의 이름은 위의 ACTION_KINDS 에서만 온다. 화면에서 온 글자는 모두 값 자리로 간다.
    const all = 'status' in sets ? { ...sets, closed_by: me } : sets;
    const cells = Object.keys(all).map((k, i) => `${k} = $${i + 2}`);
    if ('status' in sets) cells.push('closed_at = clock_timestamp()');
    await client.query(`UPDATE meeting_actions SET ${cells.join(', ')}, rev = rev + 1 WHERE id = $1`, [id, ...Object.values(all)]);
    await client.query(
      `INSERT INTO meeting_action_log(action_id, kind, note, old_on, new_on, actor_id, created_at) VALUES ($1, $2, $3, $4::date, $5::date, $6, clock_timestamp())`,
      [id, log, note, ...days, me]);
    await record(client, req, { action: 'meeting.action', resourceType: 'meeting_action', resourceId: id, detail: { kind: log } });
  });
}
