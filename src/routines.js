// 매달 하는 일 (71편): routines, routine_runs, routine_run_log 를 읽고 바꾸는 일은 이 파일에만 둔다 (연습 자료를 넣는 sample-routines.js 만 빼고).
// 달마다 생기는 할 일을 회차라고 부른다. 예약된 프로그램이 없다. 앱을 켤 때, 홈과 목록을 열 때 makeRuns 가 없는 회차를 만든다.
// 날짜 계산은 routine-days.js, 누가 무엇을 할 수 있는지는 policy.js 가 정한다. 기록(audit_events)에 이름과 글은 넣지 않는다. 업무 오류는 TaskError 다.
import { isDay } from './approval-delegation.js';
import { addDays } from './attendance.js';
import { record } from './audit.js';
import { readTx, withTransaction, writeWithin } from './db.js';
import { TODAY, employed } from './employed.js';
import { openInTx } from './pause.js';
import { canChangeRunOwner, canDoRun, canManageRoutine, canReadRoutine, canSkipRun, canUndoRun, routineOwnerOk } from './policy.js';
import { dueOf, plannedDays } from './routine-days.js';
import { todayInSeoul } from './stock.js';
import { TaskError, readText } from './tasks.js';

export const AHEAD_DAYS = 14;    // 며칠 뒤까지의 회차를 미리 만드나. 원래 날짜로 센다
export const OLDEST_MONTHS = 12; // 이보다 오래된 회차는 만들지 않는다
export const HOME_DAYS = 3;      // 할 날짜가 며칠 안이면 홈에 나오나
export const UNDO_DAYS = 7;
export const PAST_MONTHS = 6;    // 목록에 보이는 지난 달
export const NAME_MAX = 100;
export const HOW_MAX = 2000;
export const NOTE_MAX = 200;
const MAKE_MS = 2000;

const fail = (status, message) => { throw new TaskError(status, message); };
const isId = (v) => /^\d{1,15}$/.test(String(v));
const later = (...days) => days.reduce((a, b) => (a > b ? a : b));

export const isLate = (run, today) => run.status === 'open' && run.due_on < today;

// 그달부터 n 달 뒤의 'YYYY-MM'
export function monthAfter(month, n) {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 7);
}

// 다음에 만들 수 있는 첫날. 이미 생긴 마지막 회차의 다음 달부터다. 그래서 규칙을 고쳐도 지난 달에 새로 생기는 것이 없고, 같은 달에 둘이 되지 않는다.
const makeFrom = (r) => (r.last_planned === null ? r.starts_on : later(r.starts_on, `${monthAfter(r.last_planned.slice(0, 7), 1)}-01`));

// 아직 안 생긴 다음 회차의 원래 날짜. 그만둔 일이면 null.
export function nextPlanned(r) {
  if (r.stopped) return null;
  const from = makeFrom(r);
  return plannedDays(r.day_no, from, addDays(from, 62))[0];
}

// ── 회차 만들기 ───────────────────────────────
// 아직 없는 회차 [{ id, planned }]. 일의 번호와 날짜의 순서다. ids 를 주면 그 일만 본다.
async function missingRuns(db, { today = null, ahead = AHEAD_DAYS, ids = null }) {
  const { rows: [range] } = await db.query(
    `SELECT to_char(d - make_interval(months => ${OLDEST_MONTHS}), 'YYYY-MM-DD') AS oldest, to_char(d + $2::int, 'YYYY-MM-DD') AS last
       FROM (SELECT COALESCE($1::date, ${TODAY}) AS d) t`, [today, ahead]);
  const { rows } = await db.query(
    `SELECT r.id, r.day_no, to_char(r.starts_on, 'YYYY-MM-DD') AS starts_on,
            (SELECT to_char(max(x.planned_on), 'YYYY-MM-DD') FROM routine_runs x WHERE x.routine_id = r.id) AS last_planned
       FROM routines r WHERE r.stopped_at IS NULL AND ($1::bigint[] IS NULL OR r.id = ANY($1)) ORDER BY r.id`, [ids]);
  return rows.flatMap((r) => plannedDays(r.day_no, later(makeFrom(r), range.oldest), range.last).map((planned) => ({ id: r.id, planned })));
}

// 회차를 넣고 넣은 수를 돌려준다. 이름, 하는 법, 맡은 사람은 지금 규칙의 것이다. 그달 것이 이미 있으면 넣지 않는다.
export async function insertRuns(db, runs) {
  if (runs.length === 0) return 0;
  const days = runs.map((x) => x.planned).sort();
  const { rows } = await db.query(
    `SELECT to_char(on_day, 'YYYY-MM-DD') AS day FROM company_holidays WHERE on_day BETWEEN $1::date - 31 AND $2::date + 31 ORDER BY on_day`, [days[0], days.at(-1)]);
  const holidays = rows.map((h) => h.day);
  return (await db.query(
    `INSERT INTO routine_runs(routine_id, name, how, planned_on, due_on, owner_id)
     SELECT r.id, r.name, r.how, x.planned, x.due, r.owner_id
       FROM unnest($1::bigint[], $2::date[], $3::date[]) WITH ORDINALITY AS x(id, planned, due, n) JOIN routines r ON r.id = x.id
      ORDER BY x.n ON CONFLICT DO NOTHING`,
    [runs.map((x) => x.id), runs.map((x) => x.planned), runs.map((x) => dueOf(x.planned, holidays))])).rowCount;
}

// 모든 부서의 없는 회차를 만들고 만든 수를 돌려준다. today 를 주지 않으면 DB 의 한국 날짜다.
// 자기 연결의 짧은 트랜잭션이고, timeoutMs 를 넘으면 되돌리고 오류를 던진다. 만들 것이 없으면 아무것도 잠그지 않는다.
// 입력을 멈춘 동안에는(63편) 만들지 않는다. 다시 열린 뒤에 놓친 것까지 만든다.
export async function makeRuns(pool, { today = null, timeoutMs = MAKE_MS } = {}) {
  if (today !== null && !isDay(today)) throw new Error('today 는 YYYY-MM-DD 로 적어 주세요.');
  return writeWithin(pool, timeoutMs, async (db) => {
    const found = await missingRuns(db, { today });
    if (found.length === 0 || !await openInTx(db)) return 0;
    // 고치기, 그만두기와 섞이지 않게 잠근 뒤에 다시 읽는다. 여러 사람이 함께 열면 뒤의 것은 앞의 것이 만든 것을 보고 넘어간다.
    const ids = [...new Set(found.map((x) => x.id))];
    await db.query('SELECT 1 FROM routines WHERE id = ANY($1::bigint[]) ORDER BY id FOR SHARE', [ids]);
    return insertRuns(db, await missingRuns(db, { today, ids }));
  });
}

// 앱을 켤 때. 기다리지 않는다. 실패해도 앱은 켜지고, 홈이나 목록을 열 때 다시 한다.
export function makeAtStart(pool) {
  makeRuns(pool).catch((e) => console.error(`매달 하는 일의 회차를 만들지 못했습니다: ${e.message}`));
}

// ── 읽기 ─────────────────────────────────────
const ROUTINES = `
  SELECT r.id, r.name, r.how, r.day_no, r.department_id, r.owner_id, o.display_name AS owner_name, ${routineOwnerOk('o', 'r')} AS owner_ok,
         to_char(r.starts_on, 'YYYY-MM-DD') AS starts_on, r.stopped_at, r.stopped_at IS NOT NULL AS stopped, r.rev,
         r.created_by, c.display_name AS creator_name, r.created_at,
         (SELECT to_char(max(x.planned_on), 'YYYY-MM-DD') FROM routine_runs x WHERE x.routine_id = r.id) AS last_planned
    FROM routines r JOIN users o ON o.id = r.owner_id JOIN users c ON c.id = r.created_by`;
// owner_ok 는 맡은 사람이 지금도 이 부서의 재직자인가. can_undo 는 되돌릴 수 있는 때인가.
const RUNS = `
  SELECT x.id, x.routine_id, x.name, x.how, to_char(x.planned_on, 'YYYY-MM-DD') AS planned_on, to_char(x.due_on, 'YYYY-MM-DD') AS due_on,
         x.owner_id, o.display_name AS owner_name, ${routineOwnerOk('o', 'r')} AS owner_ok, r.department_id,
         x.status, x.done_by, d.display_name AS done_name, x.done_at, x.note, x.rev,
         x.status = 'done' AND x.done_at > clock_timestamp() - interval '${UNDO_DAYS} days' AS can_undo
    FROM routine_runs x JOIN routines r ON r.id = x.routine_id JOIN users o ON o.id = x.owner_id LEFT JOIN users d ON d.id = x.done_by`;

// 내 부서의 일 모두와, 목록에 보일 회차(지난 PAST_MONTHS 달부터). old_late 는 그보다 앞의 안 한 회차의 수. 그만둔 일이 뒤에 온다.
export async function listRoutines(pool, user) {
  return readTx(pool, async (db) => {
    const today = await todayInSeoul(db);
    const first = `${monthAfter(today.slice(0, 7), -PAST_MONTHS)}-01`;
    const { rows: routines } = await db.query(`${ROUTINES} WHERE r.department_id = $1 ORDER BY r.stopped_at IS NOT NULL, r.day_no, r.name, r.id`, [user.departmentId]);
    const { rows: runs } = await db.query(`${RUNS} WHERE r.department_id = $1 AND x.planned_on >= $2::date ORDER BY x.planned_on, x.id`, [user.departmentId, first]);
    const { rows: old } = await db.query(
      `SELECT x.routine_id, count(*)::int AS n FROM routine_runs x JOIN routines r ON r.id = x.routine_id
        WHERE r.department_id = $1 AND x.status = 'open' AND x.planned_on < $2::date AND x.due_on < $3::date GROUP BY x.routine_id`, [user.departmentId, first, today]);
    const late = new Map(old.map((o) => [o.routine_id, o.n]));
    return { today, routines: routines.map((r) => ({ ...r, runs: runs.filter((x) => x.routine_id === r.id), old_late: late.get(r.id) ?? 0 })) };
  });
}

// 한 가지 일과 회차 모두(나중 것부터), 회차마다의 이력. 없거나 볼 수 없으면 routine 이 null 이고, exists 로 둘을 가른다 (거부를 기록할 때만 쓴다).
export async function loadRoutine(pool, user, id) {
  if (!isId(id)) return { routine: null, exists: false };
  return readTx(pool, async (db) => {
    const { rows: [routine] } = await db.query(`${ROUTINES} WHERE r.id = $1`, [id]);
    if (!canReadRoutine(user, routine)) return { routine: null, exists: Boolean(routine) };
    const { rows: runs } = await db.query(`${RUNS} WHERE x.routine_id = $1 ORDER BY x.planned_on DESC`, [id]);
    const { rows: log } = await db.query(
      `SELECT l.id, l.run_id, l.kind, l.note, l.created_at, u.display_name AS actor
         FROM routine_run_log l JOIN routine_runs x ON x.id = l.run_id JOIN users u ON u.id = l.actor_id WHERE x.routine_id = $1 ORDER BY l.id`, [id]);
    return { routine, exists: true, today: await todayInSeoul(db), runs: runs.map((x) => ({ ...x, log: log.filter((l) => l.run_id === x.id) })) };
  });
}

// 이 회차가 어느 일의 것인가. 없으면 null.
export async function routineOfRun(db, runId) {
  if (!isId(runId)) return null;
  return (await db.query('SELECT routine_id FROM routine_runs WHERE id = $1', [runId])).rows[0]?.routine_id ?? null;
}

// 홈에 나올 회차: 내가 맡은 열린 회차 가운데 할 날짜가 HOME_DAYS 안이거나 지난 것. 맡은 사람이 없어진 것은 부서장에게 나온다.
export async function listMyRuns(db, user) {
  return (await db.query(
    `${RUNS} WHERE r.department_id = $1 AND x.status = 'open' AND x.due_on <= ${TODAY} + ${HOME_DAYS}
        AND CASE WHEN ${routineOwnerOk('o', 'r')} THEN x.owner_id = $2 ELSE $3::boolean END ORDER BY x.due_on, x.id`,
    [user.departmentId, user.id, user.isHead === true])).rows;
}

// 맡을 수 있는 사람: 그 부서의 재직자
export async function ownerChoices(db, departmentId) {
  return (await db.query(
    `SELECT u.id, u.display_name, u.title FROM users u WHERE ${employed('u')} AND u.department_id = $1 ORDER BY u.display_name, u.id`, [departmentId])).rows;
}

// ── 쓰기: 규칙 ─────────────────────────────────
function readFields(values) {
  const name = readText(values.name, { name: '이름', max: NAME_MAX });
  if (!/^\d{1,2}$/.test(values.day_no) || Number(values.day_no) < 1 || Number(values.day_no) > 31) fail(400, '며칠에 하는지 1에서 31 사이로 적어 주세요. 31은 늘 말일입니다.');
  const how = values.how.trim() === '' ? '' : readText(values.how, { name: '하는 법', max: HOW_MAX, lines: true });
  if (!isId(values.owner_id)) fail(400, '맡은 사람을 골라 주세요.');
  return { name, day_no: Number(values.day_no), how, owner_id: String(Number(values.owner_id)) };
}

// 맡을 사람이 그 부서의 재직자인지 본다. 저장이 끝날 때까지 퇴사나 부서 이동과 섞이지 않게 줄을 잠근다. 이름을 돌려준다.
async function checkOwner(client, userId, departmentId) {
  const { rows: [owner] } = await client.query(
    `SELECT u.display_name FROM users u WHERE u.id = $1 AND u.department_id = $2 AND ${employed('u')} FOR SHARE`, [userId, departmentId]);
  if (!owner) fail(400, '맡은 사람을 다시 골라 주세요. 이 부서에 재직 중인 사람만 맡을 수 있습니다.');
  return owner.display_name;
}

const audit = (client, req, kind, id, detail = {}) => record(client, req, { action: `routine.${kind}`, resourceType: kind === 'run' ? 'routine_run' : 'routine', resourceId: id, detail });

export async function createRoutine(pool, { values, req }) {
  const f = readFields(values);
  if (!isDay(values.starts_on)) fail(400, '시작하는 날은 실제로 있는 날로 적어 주세요.');
  return withTransaction(pool, async (client) => {
    const today = await todayInSeoul(client);
    if (values.starts_on < today) fail(400, `시작하는 날은 오늘(${today})부터 적을 수 있습니다.`);
    await checkOwner(client, f.owner_id, req.user.departmentId);
    const { rows: [made] } = await client.query(
      `INSERT INTO routines(name, how, day_no, department_id, owner_id, starts_on, created_by) VALUES ($1, $2, $3, $4, $5, $6::date, $7) RETURNING id`,
      [f.name, f.how, f.day_no, req.user.departmentId, f.owner_id, values.starts_on, req.user.id]);
    await audit(client, req, 'create', made.id);
    return made.id;
  });
}

// 규칙을 고치거나(edit) 그만둔다(stop). 볼 수 없으면 404, 할 수 없는 사람이면 403, 그만뒀거나 그사이에 바뀌었으면 409.
export async function changeRoutine(pool, { id, kind, values, req }) {
  await withTransaction(pool, async (client) => {
    await client.query('SELECT 1 FROM routines WHERE id = $1 FOR UPDATE', [id]);
    const { rows: [r] } = await client.query(`${ROUTINES} WHERE r.id = $1`, [id]);
    if (!canReadRoutine(req.user, r)) fail(404, '없는 일입니다.');
    if (!canManageRoutine(req.user, r)) fail(403, '고치거나 그만두는 것은 만든 사람, 맡은 사람, 부서장만 할 수 있습니다.');
    if (r.stopped) fail(409, '이미 그만둔 일입니다.');
    if (values.rev !== String(r.rev)) fail(409, '보고 있는 사이에 내용이 바뀌었습니다. 아래의 지금 내용을 확인해 주세요.');
    const f = kind === 'edit' ? readFields(values) : null;
    // 맡은 사람이 없어진 채로도 다른 칸은 고칠 수 있다. 새로 고른 사람만 본다.
    if (f && f.owner_id !== r.owner_id) await checkOwner(client, f.owner_id, r.department_id);

    // 오늘까지 생겼어야 하는데 아무도 열지 않아 아직 없는 회차는 옛 규칙으로 먼저 만든다. 그러지 않으면 놓친 달이 새 규칙으로 바뀌거나 사라진다.
    await insertRuns(client, await missingRuns(client, { ahead: 0, ids: [r.id] }));
    if (f) {
      await client.query('UPDATE routines SET name = $2, how = $3, day_no = $4, owner_id = $5, rev = rev + 1 WHERE id = $1', [r.id, f.name, f.how, f.day_no, f.owner_id]);
    } else {
      await client.query('UPDATE routines SET stopped_at = clock_timestamp(), rev = rev + 1 WHERE id = $1', [r.id]);
      await client.query(`UPDATE routine_runs SET status = 'off', rev = rev + 1 WHERE routine_id = $1 AND status = 'open' AND planned_on > ${TODAY}`, [r.id]);
    }
    await audit(client, req, kind, r.id);
  });
}

// ── 쓰기: 회차 ─────────────────────────────────
const optionalNote = (values) => (values.note.trim() === '' ? null : readText(values.note, { name: '한 줄', max: NOTE_MAX }));

// 할 수 있는 일마다: 누가(can), 왜 안 되는지(only), 지금 되는지(possible), 무엇이 바뀌는지(work).
// work 는 { sets, note } 를 돌려준다. sets 는 바꿀 칸, note 는 이력에 남길 글이다.
export const RUN_ACTIONS = {
  done: {
    can: canDoRun, only: '이 부서 사람만 할 수 있습니다.', possible: (x) => x.status === 'open',
    work(client, x, values, me) {
      const note = optionalNote(values);
      return { sets: { status: 'done', done_by: me, note }, note };
    },
  },
  undo: {
    can: canUndoRun, only: '되돌리는 것은 한 사람, 맡은 사람, 부서장만 할 수 있습니다.', possible: (x) => x.can_undo,
    work: (client, x, values) => ({ sets: { status: 'open', done_by: null, note: null }, note: optionalNote(values) }),
  },
  skip: {
    can: canSkipRun, only: '건너뛰는 것은 맡은 사람과 부서장만 할 수 있습니다.', possible: (x) => x.status === 'open',
    work(client, x, values) {
      const note = readText(values.note, { name: '까닭', max: NOTE_MAX });
      return { sets: { status: 'skipped', note }, note };
    },
  },
  owner: {
    can: canChangeRunOwner, only: '이미 생긴 회차의 맡은 사람은 부서장만 바꿀 수 있습니다.', possible: (x) => x.status === 'open',
    async work(client, x, values) {
      if (!isId(values.owner_id)) fail(400, '맡은 사람을 골라 주세요.');
      const next = String(Number(values.owner_id));
      if (next === x.owner_id) fail(400, '이미 그 사람이 맡고 있습니다. 바뀐 것이 없어 저장하지 않았습니다.');
      const name = await checkOwner(client, next, x.department_id);
      return { sets: { owner_id: next }, note: [...`${x.owner_name} → ${name}`].slice(0, NOTE_MAX).join('') };
    },
  },
};

// 회차 하나를 바꾼다. 볼 수 없으면 404, 할 수 없는 사람이면 403, 지금 상태에서 안 되거나 그사이에 바뀌었으면 409.
// 줄을 먼저 잠그고 나서 다시 읽는다. 동시에 와도 뒤에 온 것은 앞의 결과를 보고 거절된다.
export async function changeRun(pool, { id, kind, values, req }) {
  const action = RUN_ACTIONS[kind];
  await withTransaction(pool, async (client) => {
    await client.query('SELECT 1 FROM routine_runs WHERE id = $1 FOR UPDATE', [id]);
    const { rows: [x] } = await client.query(`${RUNS} WHERE x.id = $1`, [id]);
    if (!canReadRoutine(req.user, x)) fail(404, '없는 회차입니다.');
    // 되돌린 뒤에는 한 사람이 비어 있다. 두 번 누른 사람에게 '할 수 없는 사람' 이라고 하지 않게 상태를 먼저 본다.
    if (kind === 'undo' && x.status !== 'done') fail(409, '한 것으로 적힌 회차만 되돌릴 수 있습니다. 아래의 지금 상태를 봐 주세요.');
    if (!action.can(req.user, x)) fail(403, action.only);
    if (!action.possible(x)) {
      fail(409, kind === 'undo' ? `한 때부터 ${UNDO_DAYS}일이 지나 되돌릴 수 없습니다.` : '이미 끝난 회차입니다. 그사이에 누가 적었을 수 있으니 아래의 지금 상태를 봐 주세요.');
    }
    if (values.rev !== String(x.rev)) fail(409, '보고 있는 사이에 회차가 바뀌었습니다. 아래의 지금 내용을 확인해 주세요.');
    const { sets, note } = await action.work(client, x, values, req.user.id);
    // 칸의 이름은 위의 RUN_ACTIONS 에서만 온다. 화면에서 온 글자는 모두 값 자리로 간다.
    const names = Object.keys(sets);
    const cells = names.map((k, i) => `${k} = $${i + 2}`);
    if ('done_by' in sets) cells.push(`done_at = ${sets.done_by === null ? 'NULL' : 'clock_timestamp()'}`);
    await client.query(`UPDATE routine_runs SET ${cells.join(', ')}, rev = rev + 1 WHERE id = $1`, [id, ...names.map((k) => sets[k])]);
    await client.query('INSERT INTO routine_run_log(run_id, kind, note, actor_id) VALUES ($1, $2, $3, $4)', [id, kind, note, req.user.id]);
    await audit(client, req, 'run', id, { kind });
  });
}
