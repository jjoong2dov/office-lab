// 날짜 모으기 (87편): date_poll* 표를 읽고 바꾸는 일은 이 파일에만 둔다 (연습 자료를 넣는 sample-polls.js 만 빼고).
// 어느 날짜가 남는지는 dayStates 하나가 정한다. 화면, 홈, 정하는 저장이 같이 쓴다.
// 답하는 날이 지났으면 status 가 아직 open 이어도 끝난 것으로 읽는다. 적어 두지는 않는다.
// 퇴사한 사람은 부르기 전에 뺀다(counted). 답도, 기다리는 것도 세지 않는다.
// 기록(audit_events)에 제목, 이름, 날짜는 넣지 않는다. 업무 오류는 TaskError 다. 오늘은 DB 시계의 한국 날짜다.
// 잠그는 순서는 늘 모음 → 사용자(번호 순서)다.
import { isDay, seoulToday } from './approval-delegation.js';
import { addDays } from './attendance.js';
import { record } from './audit.js';
import { readTx, withTransaction } from './db.js';
import { employed } from './employed.js';
import { countInto } from './menu-counts.js';
import { isKey } from './orders.js';
import { TaskError, readText } from './tasks.js';

export const TITLE_MAX = 60;
export const DAYS = [2, 10];
export const AHEAD_DAYS = 60;      // 날짜 후보는 오늘부터 이만큼 안
export const PEOPLE_MAX = 30;      // 여는 사람까지
export const REASON_MAX = 200;

// fresh 면 화면을 새 submit_key 로 다시 그린다. hidden 이면 있지만 볼 수 없는 것이다.
const fail = (status, message, more = {}) => { throw Object.assign(new TaskError(status, message), more); };
const isId = (v) => /^\d{1,15}$/.test(String(v));
const CHANGED = '저장하지 않았습니다. 이 화면을 연 뒤에 바뀐 것이 있습니다. 지금 상태를 확인하고 다시 눌러 주세요.';
export const MUST_GONE = '꼭 와야 하는 사람을 다시 정하세요';

// ── 규칙 ─────────────────────────────────────
// 날짜마다 지금 상태. DB 도 시계도 쓰지 않는다. people 은 셀 사람만 [{ id, must, answers }], answers 가 null 이면 아직 답 안 한 것이다.
// ok 모두 됨, wait 안 된다는 사람은 없고 기다리는 중, out 안 된다는 사람이 있어 빠짐.
export function dayStates(days, people) {
  return [...days].sort().map((day) => {
    const said = people.map((p) => p.answers?.[day]);
    const yes = said.filter((v) => v === true).length;
    const no = said.filter((v) => v === false).length;
    const waiting = people.length - yes - no;   // 답 안 한 사람을 되는 것으로 치지 않는다
    return { day, state: no > 0 ? 'out' : waiting > 0 ? 'wait' : 'ok', yes, no, waiting };
  });
}

export const isLeft = (d) => d.state !== 'out';
const counted = (people) => people.filter((p) => !p.has_left);
const allAnswered = (days, people) => dayStates(days, counted(people)).every((d) => d.waiting === 0);
// 꼭 와야 하는 사람이 모두 퇴사했나
export const mustGone = (people) => !counted(people).some((p) => p.must);

// 여는 사람이 하는 일마다, 지금 상태에서 왜 안 되는지. 되면 ''
const over = (p) => (p.status === 'decided' ? '이미 날짜를 정했습니다. 더는 바꿀 수 없습니다.' : p.status === 'cancelled' ? '그만둔 것입니다.' : '');
const WHY_NOT = {
  must: over,
  close: (p) => over(p) || (p.status === 'closed' ? '이미 끝났습니다.' : ''),
  decide: (p, people) => over(p) || (mustGone(people) ? `${MUST_GONE}. 그 전에는 날짜를 정할 수 없습니다.` : ''),
  cancel: over,
};
export const OWNER_ACTIONS = Object.keys(WHY_NOT);
// 화면에 단추를 보일까. 저장할 때와 같은 조건이다.
export const canDo = (kind, user, poll, people) => poll.created_by === Number(user.id) && WHY_NOT[kind](poll, people) === '';
export const canAnswer = (p) => p.status === 'open';

// ── 읽기 ─────────────────────────────────────
// stored 는 적혀 있는 상태, status 는 답하는 날까지 본 지금의 것이다.
const VIEW = `SELECT p.id, p.title, p.rev, p.created_at, p.decided_reason, to_char(p.closes_on, 'YYYY-MM-DD') AS closes_on, to_char(p.decided_day, 'YYYY-MM-DD') AS decided_day,
         to_char(c.today, 'YYYY-MM-DD') AS today, p.status AS stored, CASE WHEN p.status = 'open' AND p.closes_on < c.today THEN 'closed' ELSE p.status END AS status,
         p.created_by::int AS created_by, o.display_name AS owner_name, o.title AS owner_title, o.status = 'left' AS owner_left
    FROM date_polls p JOIN users o ON o.id = p.created_by CROSS JOIN (SELECT (clock_timestamp() AT TIME ZONE 'Asia/Seoul')::date AS today) c`;
const MINE = `SELECT v.*, m.answered_at IS NOT NULL AS answered FROM (${VIEW}) v JOIN date_poll_people m ON m.poll_id = v.id AND m.user_id = $1`;

const findPoll = async (db, id) => (await db.query(`SELECT * FROM (${VIEW}) v WHERE v.id = $1`, [id])).rows[0];

// 날짜 후보와 답할 사람. 퇴사한 사람(has_left)도 들어 있다.
async function loadInside(db, id) {
  const { rows: days } = await db.query(`SELECT to_char(day, 'YYYY-MM-DD') AS day FROM date_poll_days WHERE poll_id = $1 ORDER BY day`, [id]);
  const { rows: people } = await db.query(
    `SELECT p.user_id::int AS id, p.must, p.answered_at, u.display_name, u.title, u.status = 'left' AS has_left,
            (SELECT jsonb_object_agg(to_char(a.day, 'YYYY-MM-DD'), a.ok) FROM date_poll_answers a WHERE a.poll_id = p.poll_id AND a.user_id = p.user_id) AS answers
       FROM date_poll_people p JOIN users u ON u.id = p.user_id WHERE p.poll_id = $1 ORDER BY u.display_name, u.id`, [id]);
  return { days: days.map((d) => d.day), people };
}

// 내가 답할 사람인 것. 최근 것부터. answered 는 내가 답했는지.
export const listPolls = async (db, user) => (await db.query(`${MINE} ORDER BY v.id DESC`, [user.id])).rows;

// 홈에 나올 것. turn 은 answer(답하기)나 decide(정하기). 한 모음에 하나뿐이다: 여는 사람이 아직 답 안 했으면 모두 답한 것이 아니다.
export async function listMyPolls(db, user) {
  const { rows } = await db.query(`${MINE} WHERE v.stored IN ('open', 'closed') ORDER BY v.closes_on, v.id`, [user.id]);
  const out = [];
  for (const p of rows) {
    if (p.status === 'open' && !p.answered) out.push({ ...p, turn: 'answer', since: p.created_at });
    else if (p.created_by === Number(user.id)) {
      const { days, people } = await loadInside(db, p.id);
      if (p.status === 'closed' || allAnswered(days, people)) out.push({ ...p, turn: 'decide', since: await readySince(db, p, people) });
    }
  }
  return out;
}

// 정할 차례가 된 때: 먼저 끝낸 때, 답하는 날의 다음 날이 된 때, 마지막 사람이 답한 때
async function readySince(db, poll, people) {
  if (poll.status === 'open') return new Date(Math.max(...counted(people).map((p) => p.answered_at.getTime())));
  const { rows: [closed] } = await db.query(`SELECT created_at FROM date_poll_events WHERE poll_id = $1 AND kind = 'close'`, [poll.id]);
  return closed?.created_at ?? new Date(`${addDays(poll.closes_on, 1)}T00:00:00+09:00`);
}

export function withPolls(pool) {
  return async (req, res, next) => {
    if (req.user) await countInto(pool, req, 'polls', async (db) => (await db.query(`SELECT count(*)::int AS n FROM (${MINE}) x WHERE x.status = 'open' AND NOT x.answered`, [req.user.id])).rows[0].n);
    next();
  };
}

// 모음 하나: 날짜마다의 상태, 답할 사람, 이력. 없거나 볼 수 없으면 null.
export async function loadPoll(pool, user, id) {
  if (!isId(id)) return null;
  return readTx(pool, async (db) => {
    const poll = await findPoll(db, id);
    if (!poll) return null;
    const { days, people } = await loadInside(db, id);
    const mine = people.find((p) => p.id === Number(user.id));
    if (!mine) return null;
    const { rows: events } = await db.query(
      `SELECT e.kind, e.created_at, u.display_name AS actor, u.title AS actor_title FROM date_poll_events e JOIN users u ON u.id = e.actor_id WHERE e.poll_id = $1 ORDER BY e.id`, [id]);
    return { poll, states: dayStates(days, counted(people)), people, mine, events };
  });
}

// 쓰기 화면: 고를 수 있는 사람(재직자, 나까지)과 오늘
export async function newChoices(db) {
  const { rows: people } = await db.query(
    `SELECT u.id::int AS id, u.display_name, u.title, d.name AS department_name FROM users u JOIN departments d ON d.id = u.department_id
      WHERE ${employed('u')} ORDER BY d.id, u.display_name, u.id`);
  const today = await seoulToday(db);
  return { people, today, last: addDays(today, AHEAD_DAYS) };
}

// ── 쓰기: 열기 ─────────────────────────────────
const addEvent = (client, id, kind, me) => client.query('INSERT INTO date_poll_events(poll_id, kind, actor_id, created_at) VALUES ($1, $2, $3, clock_timestamp())', [id, kind, me]);
const note = (client, req, id, kind) => record(client, req, { action: 'poll.event', resourceType: 'poll', resourceId: id, detail: { kind } });

// 저장이 끝날 때까지 퇴사와 섞이지 않게 잠그고, 그 가운데 재직자의 번호를 돌려준다.
async function lockEmployed(client, ids) {
  await client.query('SELECT 1 FROM users WHERE id = ANY($1::bigint[]) ORDER BY id FOR SHARE', [ids]);
  const { rows } = await client.query(`SELECT u.id FROM users u WHERE u.id = ANY($1::bigint[]) AND ${employed('u')}`, [ids]);
  return new Set(rows.map((u) => Number(u.id)));
}

const split = (raw) => raw.split(',').map((v) => v.trim()).filter(Boolean);
// 쉼표로 이은 번호. 같은 사람을 두 번 적으면 한 번이다.
function readIds(raw, message) {
  const ids = split(raw);
  if (!ids.every(isId)) fail(400, message);
  return [...new Set(ids.map(Number))];
}
function readMust(raw) {
  const must = readIds(raw, '꼭 와야 하는 사람을 다시 골라 주세요.');
  if (must.length === 0) fail(400, '꼭 와야 하는 사람을 한 명은 골라 주세요.');
  return must;
}

function readDays(raw) {
  const [min, max] = DAYS;
  const days = split(raw);
  if (days.length < min || days.length > max) fail(400, `날짜 후보는 ${min}~${max}개로 적어 주세요.`);
  if (!days.every(isDay)) fail(400, '날짜 후보는 실제로 있는 날짜로 적어 주세요.');
  if (new Set(days).size !== days.length) fail(400, '날짜 후보에 같은 날이 두 번 있습니다.');
  return days.sort();
}

// 열고 번호를 돌려준다. 같은 사람이 같은 submit_key 를 또 보내면 다른 것은 보지 않고 처음 저장한 것의 번호다.
export async function createPoll(pool, { values, req }) {
  const me = Number(req.user.id);
  if (!isKey(values.submit_key)) fail(400, '화면의 확인 값이 없습니다. 내용을 확인하고 다시 눌러 주세요.', { fresh: true });
  const saved = async () => {
    const { rows: [found] } = await pool.query('SELECT id, created_by::int AS created_by FROM date_polls WHERE submit_key = $1', [values.submit_key]);
    if (!found) return null;
    return found.created_by === me ? found.id : fail(409, '이 화면의 확인 값은 이미 쓰였습니다. 내용을 확인하고 다시 눌러 주세요.', { fresh: true });
  };
  const before = await saved();
  if (before !== null) return before;

  const title = readText(values.title, { name: '제목', max: TITLE_MAX });
  const days = readDays(values.days);
  const people = [...new Set([me, ...readIds(values.people, '답할 사람을 다시 골라 주세요.')])];
  if (people.length > PEOPLE_MAX) fail(400, `답할 사람은 나까지 모두 ${PEOPLE_MAX}명까지입니다.`);
  const must = readMust(values.must);
  if (!must.every((id) => people.includes(id))) fail(400, '꼭 와야 하는 사람은 답할 사람 가운데서 골라 주세요. ‘답할 사람’ 에도 표시해야 합니다.');
  if (!isDay(values.closes_on)) fail(400, '언제까지 답할지 실제로 있는 날짜로 적어 주세요.');

  try {
    return await withTransaction(pool, async (client) => {
      const working = await lockEmployed(client, people);
      if (!working.has(me)) fail(403, '재직 중인 사람만 열 수 있습니다.');   // 로그인을 확인한 뒤에 퇴사 처리됐다
      if (working.size !== people.length) fail(400, '답할 사람을 다시 골라 주세요. 재직 중인 사람만 고를 수 있습니다.');
      const today = await seoulToday(client);
      if (days[0] < today || days.at(-1) > addDays(today, AHEAD_DAYS)) fail(400, `날짜 후보는 오늘부터 ${AHEAD_DAYS}일 안으로 적어 주세요.`);
      if (values.closes_on < today || values.closes_on > days[0]) fail(400, '답하는 날은 오늘부터 첫 날짜 후보까지로 적어 주세요.');
      const { rows: [{ id }] } = await client.query(
        'INSERT INTO date_polls(title, closes_on, created_by, submit_key) VALUES ($1, $2, $3, $4) RETURNING id', [title, values.closes_on, me, values.submit_key]);
      await client.query('INSERT INTO date_poll_days(poll_id, day) SELECT $1, unnest($2::date[])', [id, days]);
      await client.query('INSERT INTO date_poll_people(poll_id, user_id, must) SELECT $1, u, u = ANY($3::bigint[]) FROM unnest($2::bigint[]) u', [id, people, must]);
      await addEvent(client, id, 'open', me);   // 이 뒤에는 날짜와 사람을 더 넣을 수 없다 (DB 트리거)
      await record(client, req, { action: 'poll.create', resourceType: 'poll', resourceId: id });
      return id;
    });
  } catch (e) {
    // 같은 키가 동시에 왔다. UNIQUE 가 하나만 받았다.
    if (e.code === '23505' && e.constraint === 'date_polls_submit_key_key') return saved();
    throw e;
  }
}

// ── 쓰기: 답하기와 여는 사람의 일 ───────────────────────
// 모음을 잠그고 다시 읽은 다음 fn 을 한다. 없거나 볼 수 없으면 404. 답하는 것과 정하는 것이 같은 줄을 잠가 한 줄로 선다.
// everyone 이면 답할 사람 모두의 퇴사도 저장이 끝날 때까지 막는다 (누구를 세는지가 그 사이에 바뀌지 않게).
async function inPoll(pool, { id, req, everyone }, fn) {
  const me = Number(req.user.id);
  if (!isId(id)) fail(404, '없는 주소입니다.');
  return withTransaction(pool, async (client) => {
    if ((await client.query('SELECT 1 FROM date_polls WHERE id = $1 FOR UPDATE', [id])).rowCount === 0) fail(404, '없는 주소입니다.');
    const ids = (await client.query('SELECT user_id::int AS id FROM date_poll_people WHERE poll_id = $1', [id])).rows.map((p) => p.id);
    if (!ids.includes(me) || !(await lockEmployed(client, everyone ? ids : [me])).has(me)) fail(404, '없는 주소입니다.', { hidden: true });
    return fn(client, { poll: await findPoll(client, id), ...await loadInside(client, id), me });
  });
}

// 내 답. 한 번에 모든 날짜를 답하고, 나중에 저장된 것이 남는다. values 는 { 'YYYY-MM-DD': 'yes' | 'no' }.
export async function answer(pool, { id, values, req }) {
  await inPoll(pool, { id, req, everyone: false }, async (client, { poll, days, me }) => {
    if (!canAnswer(poll)) fail(409, over(poll) || '답하기가 끝났습니다. 바꿀 것이 있으면 여는 사람에게 말하세요.');
    if (Object.keys(values).some((d) => !days.includes(d))) fail(400, '날짜 후보에 없는 날짜가 있습니다.');
    if (!days.every((d) => values[d] === 'yes' || values[d] === 'no')) fail(400, '모든 날짜에 됨이나 안 됨을 골라 주세요.');
    await client.query(
      `INSERT INTO date_poll_answers(poll_id, user_id, day, ok) SELECT $1, $2, t.day, t.ok FROM unnest($3::date[], $4::boolean[]) AS t(day, ok)
       ON CONFLICT (poll_id, user_id, day) DO UPDATE SET ok = excluded.ok`, [poll.id, me, days, days.map((d) => values[d] === 'yes')]);
    await client.query('UPDATE date_poll_people SET answered_at = clock_timestamp() WHERE poll_id = $1 AND user_id = $2', [poll.id, me]);
    await note(client, req, poll.id, 'answer');
  });
}

// 하는 일마다 바꾸는 것. 이력과 rev 는 ownerAction 이 한다.
const setStatus = (client, poll, status) => client.query('UPDATE date_polls SET status = $2 WHERE id = $1', [poll.id, status]);
const WORK = {
  close: (client, { poll }) => setStatus(client, poll, 'closed'),
  cancel: (client, { poll }) => setStatus(client, poll, 'cancelled'),
  async must(client, { poll, people }, values) {
    const must = readMust(values.must);
    const here = counted(people);
    if (!must.every((id) => here.some((p) => p.id === id))) fail(400, '꼭 와야 하는 사람은 답할 사람 가운데 재직 중인 사람으로 골라 주세요.');
    if (people.every((p) => p.must === must.includes(p.id))) fail(400, '지금과 같습니다. 바뀐 것이 없어 저장하지 않았습니다.');
    await client.query('UPDATE date_poll_people SET must = (user_id = ANY($2::bigint[])) WHERE poll_id = $1', [poll.id, must]);
  },
  // 남는 날인지는 화면이 아니라 지금의 답으로 본다. 남는 날이면 까닭은 저장하지 않는다.
  async decide(client, { poll, days, people }, values) {
    const picked = dayStates(days, counted(people)).find((d) => d.day === values.day);
    if (!picked) fail(400, '날짜 후보 가운데 하나를 골라 주세요.');
    if (!isLeft(picked) && values.reason.trim() === '') fail(400, `안 되는 사람이 ${picked.no}명 있는 날입니다. 이 날로 정하는 까닭을 적어 주세요.`);
    const reason = isLeft(picked) ? null : readText(values.reason, { name: '까닭', max: REASON_MAX });
    await client.query(`UPDATE date_polls SET status = 'decided', decided_day = $2, decided_reason = $3 WHERE id = $1`, [poll.id, picked.day, reason]);
  },
};

// 차례대로: 볼 수 없으면 404, 지금 상태에서 안 되면 409, 여는 사람이 아니면 403, 옛 화면이면 409, 적은 것이 틀리면 400.
export async function ownerAction(pool, { id, kind, values, req }) {
  await inPoll(pool, { id, req, everyone: true }, async (client, found) => {
    const { poll, people, me } = found;
    const why = WHY_NOT[kind](poll, people);
    if (why) fail(409, why);
    if (poll.created_by !== me) fail(403, '여는 사람만 할 수 있습니다.');
    if (values.rev !== String(poll.rev)) fail(409, CHANGED);
    await WORK[kind](client, found, values);
    await client.query('UPDATE date_polls SET rev = rev + 1 WHERE id = $1', [poll.id]);
    await addEvent(client, poll.id, kind, me);
    await note(client, req, poll.id, kind);
  });
}
