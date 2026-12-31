// 고장 신고 (84편): machines, faults, fault_people, fault_events 를 읽고 바꾸는 일은 이 파일에만 둔다 (연습 자료를 넣는 sample-faults.js 만 빼고).
// 같은 기계의 같은 증상은 한 건이다. 앞의 건을 다시 여는지는 reopensPrevious 하나가 정한다.
// 이름과 남의 한 줄은 경영지원팀에게만 넘긴다. 나머지에게는 화면을 그리는 쪽에 가지도 않는다.
// 기록(audit_events)에 이름과 글은 넣지 않는다. 업무 오류는 TaskError 다. 시각은 DB 시계다.
// 잠그는 순서는 늘 기계 → 사용자다. 한 기계의 신고, 고쳤음, 떼어 냄, 확인했음이 기계 줄에서 차례를 선다.
import { record } from './audit.js';
import { readTx, withTransaction } from './db.js';
import { employed } from './employed.js';
import { countInto } from './menu-counts.js';
import { canManageFaults } from './policy.js';
import { TaskError, readText } from './tasks.js';

export const REOPEN_DAYS = 1;       // 고쳤다고 한 때부터 이만큼(24시간씩) 안에 또 신고하면 앞의 건을 다시 연다
export const FIXED_DAYS = 30;       // 목록에 보이는 고친 것
export const SAME_SECONDS = 60;     // '그 밖' 을 같은 글로 또 보내면 처음 것으로 치는 시간
export const CODE_MAX = 10;
export const NAME_MAX = 30;
export const PLACE_MAX = 30;
export const NOTE_MAX = 100;
export const FIX_MAX = 200;
export const SYMPTOMS = { power: '안 켜짐', jam: '종이가 걸림', print: '인쇄가 이상함', slow: '느리거나 멈춤', etc: '그 밖' };
const DAY = 24 * 3600000;

const fail = (status, message) => { throw new TaskError(status, message); };
const isId = (v) => /^\d{1,15}$/.test(String(v));
const isSymptom = (v) => typeof v === 'string' && Object.hasOwn(SYMPTOMS, v);
export const machineText = (f) => `${f.code} ${f.name}`;

// ── 규칙 ─────────────────────────────────────
// 앞의 건을 다시 여는가. 딱 REOPEN_DAYS 가 되면 새 건이다. DB 도 시계도 쓰지 않는다.
export function reopensPrevious(fixedAt, now) {
  return new Date(now) - new Date(fixedAt) < REOPEN_DAYS * DAY;
}

// '그 밖' 은 서로 다른 일일 수 있어 묶지도 다시 열지도 않는다.
export const groups = (symptom) => symptom !== 'etc';

// 지금 상태에서 왜 안 되는지. 되면 ''. 화면의 칸과 저장이 같이 쓴다.
const notOpen = (f) => (f.status === 'open' ? '' : '이미 고쳤다고 적은 신고입니다.');
const WHY_NOT = {
  fix: notOpen,
  split: (f) => notOpen(f) || (f.people < 2 ? '한 명뿐인 신고에서는 떼어 낼 수 없습니다.' : ''),
};
export const canDo = (kind, user, f) => canManageFaults(user) && WHY_NOT[kind](f) === '';

// ── 읽기 ─────────────────────────────────────
// $1 은 보는 사람. mine 은 내가 들어 있는지, told 와 my_note 는 내 것이다.
const VIEW = `
  SELECT f.id, f.machine_id, m.code, m.name, m.place, m.active, f.symptom, f.status, f.fixed_at, f.fix_note, f.reopened, f.rev, f.created_at,
         (SELECT count(*)::int FROM fault_people p WHERE p.fault_id = f.id) AS people,
         me.user_id IS NOT NULL AS mine, me.told, me.note AS my_note
    FROM faults f JOIN machines m ON m.id = f.machine_id LEFT JOIN fault_people me ON me.fault_id = f.id AND me.user_id = $1`;
const UNTOLD = `f.status = 'fixed' AND NOT me.told`;

// 안 끝난 것. 많은 사람이 겪는 것부터, 같으면 오래된 것부터
export const listOpen = async (db, user) => (await db.query(`${VIEW} WHERE f.status = 'open' ORDER BY people DESC, f.created_at, f.id`, [user.id])).rows;

// 고쳤다는 것을 내가 아직 확인하지 않은 것
export const listUntold = async (db, user) => (await db.query(`${VIEW} WHERE ${UNTOLD} ORDER BY f.fixed_at, f.id`, [user.id])).rows;

export async function listFaults(pool, user) {
  return readTx(pool, async (db) => ({
    open: await listOpen(db, user),
    fixed: (await db.query(`${VIEW} WHERE f.status = 'fixed' AND f.fixed_at >= now() - make_interval(days => ${FIXED_DAYS}) ORDER BY f.fixed_at DESC, f.id DESC`, [user.id])).rows,
    untold: await listUntold(db, user),
  }));
}

// 홈에 나올 것: 내가 확인할 것과, 경영지원팀이면 안 끝난 것. 상태가 달라 한 건이 두 번 나오지 않는다.
export async function listMyFaults(db, user) {
  return [...await listUntold(db, user), ...(canManageFaults(user) ? await listOpen(db, user) : [])];
}

// 메뉴의 숫자: 경영지원팀은 안 끝난 것의 수, 나머지는 내가 확인할 것의 수
export function withFaults(pool) {
  return async (req, res, next) => {
    if (req.user) await countInto(pool, req, 'faults', async (db) => (await (canManageFaults(req.user) ? listOpen : listUntold)(db, req.user)).length);
    next();
  };
}

// 신고 하나. people 은 경영지원팀에게만 있고 나머지에게는 null 이다. 이력의 actor 도 그렇다. 없으면 null.
export async function loadFault(pool, user, id) {
  if (!isId(id)) return null;
  return readTx(pool, async (db) => {
    const { rows: [fault] } = await db.query(`${VIEW} WHERE f.id = $2`, [user.id, id]);
    if (!fault) return null;
    const manages = canManageFaults(user);
    const { rows: people } = manages ? await db.query(
      `SELECT p.user_id::int AS user_id, u.display_name, u.title, u.status = 'left' AS has_left, p.note, p.joined_at, p.told
         FROM fault_people p JOIN users u ON u.id = p.user_id WHERE p.fault_id = $1 ORDER BY p.joined_at, u.id`, [id]) : { rows: null };
    const { rows: events } = await db.query(
      `SELECT e.kind, e.note, e.created_at, e.actor_id = $2 AS mine, CASE WHEN $3 THEN u.display_name || ' ' || u.title END AS actor
         FROM fault_events e JOIN users u ON u.id = e.actor_id WHERE e.fault_id = $1 ORDER BY e.id`, [id, user.id, manages]);
    return { fault, people, events };
  });
}

export const listMachines = async (db) => (await db.query('SELECT id, code, name, place, active FROM machines ORDER BY active DESC, code, id')).rows;

// ── 쓰기 ─────────────────────────────────────
// 기계의 줄을 잠그고 다시 읽는다. 없으면 undefined.
const lockMachine = async (client, id) => (isId(id) ? (await client.query('SELECT id, active FROM machines WHERE id = $1 FOR UPDATE', [id])).rows[0] : undefined);

// 저장이 끝날 때까지 퇴사나 부서 이동과 섞이지 않게 잠그고 다시 읽은 나
async function lockMe(client, req) {
  await client.query('SELECT 1 FROM users WHERE id = $1 FOR SHARE', [req.user.id]);
  const { rows: [me] } = await client.query(
    `SELECT u.id::int AS id, d.name AS "departmentName" FROM users u JOIN departments d ON d.id = u.department_id WHERE u.id = $1 AND ${employed('u')}`, [req.user.id]);
  return me ?? fail(403, '재직 중인 사람만 할 수 있습니다.');
}

const addEvent = (client, faultId, kind, actorId, note = null) => client.query(
  'INSERT INTO fault_events(fault_id, kind, note, actor_id, created_at) VALUES ($1, $2, $3, $4, clock_timestamp())', [faultId, kind, note, actorId]);
const recordEvent = (client, req, id, kind) => record(client, req, { action: 'fault.event', resourceType: 'fault', resourceId: id, detail: { kind } });

// 이 기계의 이 증상으로 안 끝난 건의 번호. 묶지 않는 증상이면 늘 undefined 다. 기계를 잠근 뒤에 부른다.
const openFaultId = async (client, machineId, symptom) => (groups(symptom)
  ? (await client.query(`SELECT id FROM faults WHERE machine_id = $1 AND symptom = $2 AND status = 'open'`, [machineId, symptom])).rows[0]?.id : undefined);

// 사람을 더한다. 새로 들어왔으면 true. 이미 있으면 그대로 두고 false.
const addPerson = async (client, faultId, userId, note) => (await client.query(
  'INSERT INTO fault_people(fault_id, user_id, note, joined_at) VALUES ($1, $2, $3, clock_timestamp()) ON CONFLICT DO NOTHING', [faultId, userId, note])).rowCount === 1;
const bumpRev = (client, id) => client.query('UPDATE faults SET rev = rev + 1 WHERE id = $1', [id]);

async function createFault(client, { machineId, symptom, userId, note }) {
  const { rows: [{ id }] } = await client.query(
    'INSERT INTO faults(machine_id, symptom, created_by, created_at) VALUES ($1, $2, $3, clock_timestamp()) RETURNING id', [machineId, symptom, userId]);
  await addPerson(client, id, userId, note);
  await addEvent(client, id, 'report', userId);
  return id;
}

// 내 한 줄을 적으며 들어간다. 이미 들어 있으면 한 줄만 새것으로 바뀐다. 새로 들어왔으면 true.
async function enter(client, faultId, userId, note) {
  const added = await addPerson(client, faultId, userId, note);
  if (!added) await client.query('UPDATE fault_people SET note = $3 WHERE fault_id = $1 AND user_id = $2', [faultId, userId, note]);
  return added;
}

// 신고한다. { id, how } 를 돌려준다. how 는 new(새로), joined(이미 있는 건에), reopened(앞의 건을 다시).
export async function report(pool, { values, req }) {
  const { symptom } = values;
  if (!isSymptom(symptom)) fail(400, '증상을 골라 주세요.');
  const note = values.note.trim() === '' ? '' : readText(values.note, { name: '한 줄', max: NOTE_MAX });
  if (symptom === 'etc' && note === '') fail(400, `‘${SYMPTOMS.etc}’ 이면 어떤 일인지 한 줄을 적어 주세요.`);

  return withTransaction(pool, async (client) => {
    const machine = await lockMachine(client, values.machine_id);
    const me = await lockMe(client, req);
    if (!machine) fail(400, '기계를 골라 주세요.');
    if (!machine.active) fail(400, '쓰지 않는 기계에는 신고할 수 없습니다.');
    const done = async (id, how) => {
      await record(client, req, { action: 'fault.report', resourceType: 'fault', resourceId: id, detail: { joined: how !== 'new' } });
      return { id, how };
    };

    const open = await openFaultId(client, machine.id, symptom);
    if (open) {
      if (await enter(client, open, me.id, note)) {
        await bumpRev(client, open);
        await addEvent(client, open, 'join', me.id);
      }
      return done(open, 'joined');
    }

    if (groups(symptom)) {
      const { rows: [last] } = await client.query(
        `SELECT id, fixed_at, clock_timestamp() AS now FROM faults WHERE machine_id = $1 AND symptom = $2 AND status = 'fixed' ORDER BY fixed_at DESC, id DESC LIMIT 1`, [machine.id, symptom]);
      if (last && reopensPrevious(last.fixed_at, last.now)) {
        await client.query(`UPDATE faults SET status = 'open', fixed_at = NULL, fix_note = NULL, reopened = reopened + 1, rev = rev + 1 WHERE id = $1`, [last.id]);
        await client.query('UPDATE fault_people SET told = false WHERE fault_id = $1', [last.id]);   // 다음에 고치면 모두에게 다시 나온다
        await enter(client, last.id, me.id, note);
        await addEvent(client, last.id, 'reopen', me.id);
        return done(last.id, 'reopened');
      }
    } else {
      // 두 번 눌렀다. 아무것도 더 적지 않는다.
      const { rows: [same] } = await client.query(
        `SELECT f.id FROM faults f JOIN fault_people p ON p.fault_id = f.id AND p.user_id = f.created_by
          WHERE f.machine_id = $1 AND f.symptom = $2 AND f.created_by = $3 AND p.note = $4 AND f.created_at > clock_timestamp() - make_interval(secs => ${SAME_SECONDS})
          ORDER BY f.id LIMIT 1`, [machine.id, symptom, me.id, note]);
      if (same) return { id: same.id, how: 'new' };
    }
    return done(await createFault(client, { machineId: machine.id, symptom, userId: me.id, note }), 'new');
  });
}

// 기계를 잠그고 다시 읽은 신고로 fn(client, fault, me) 를 한다. 없으면 404.
async function inFault(pool, { id, req }, fn) {
  return withTransaction(pool, async (client) => {
    const { rows: [found] } = isId(id) ? await client.query('SELECT machine_id FROM faults WHERE id = $1', [id]) : { rows: [] };   // 기계는 바뀌지 않는다
    if (!found) fail(404, '없는 신고입니다.');
    await lockMachine(client, found.machine_id);
    const me = await lockMe(client, req);
    const { rows: [fault] } = await client.query(`${VIEW} WHERE f.id = $2`, [me.id, id]);
    return fn(client, fault, me);
  });
}

// 하는 일마다 바꾸는 것. 끝나고 갈 신고의 번호를 돌려준다.
const WORK = {
  async fix(client, f, values, me) {
    const note = readText(values.note, { name: '무엇을 했는지', max: FIX_MAX });
    await client.query(`UPDATE faults SET status = 'fixed', fixed_at = clock_timestamp(), fix_note = $2, rev = rev + 1 WHERE id = $1`, [f.id, note]);
    await addEvent(client, f.id, 'fix', me.id, note);
    return f.id;
  },
  // 한 사람을 다른 증상의 건으로 옮긴다. 안 끝난 건이 없으면 새 건이다. 여기서는 고친 건을 다시 열지 않는다.
  async split(client, f, values, me) {
    const { rows: [person] } = isId(values.user_id)
      ? await client.query('SELECT user_id::int AS user_id, note FROM fault_people WHERE fault_id = $1 AND user_id = $2', [f.id, values.user_id]) : { rows: [] };
    if (!person) fail(400, '떼어 낼 사람을 골라 주세요.');
    if (!isSymptom(values.symptom)) fail(400, '옮길 증상을 골라 주세요.');
    if (values.symptom === f.symptom) fail(400, '지금과 같은 증상입니다. 다른 증상을 골라 주세요.');
    if (values.symptom === 'etc' && person.note === '') fail(400, `적은 한 줄이 없는 사람은 ‘${SYMPTOMS.etc}’ 으로 옮길 수 없습니다.`);

    await client.query('DELETE FROM fault_people WHERE fault_id = $1 AND user_id = $2', [f.id, person.user_id]);
    await bumpRev(client, f.id);
    await addEvent(client, f.id, 'split', me.id);
    const open = await openFaultId(client, f.machine_id, values.symptom);
    if (!open) return createFault(client, { machineId: f.machine_id, symptom: values.symptom, userId: person.user_id, note: person.note });
    if (await addPerson(client, open, person.user_id, person.note)) await bumpRev(client, open);   // 이미 들어 있으면 거기 있던 한 줄 그대로
    await addEvent(client, open, 'join', person.user_id);
    return open;
  },
};
export const MANAGER_ACTIONS = Object.keys(WORK);

// 차례대로: 없으면 404, 지금 상태에서 안 되면 409, 경영지원팀이 아니면 403, 옛 화면이면 409, 적은 것이 틀리면 400.
export async function managerAction(pool, { id, kind, values, req }) {
  return inFault(pool, { id, req }, async (client, f, me) => {
    const why = WHY_NOT[kind](f);
    if (why) fail(409, why);
    if (!canManageFaults(me)) fail(403, '경영지원팀만 할 수 있습니다.');
    if (values.rev !== String(f.rev)) fail(409, '저장하지 않았습니다. 이 화면을 연 뒤에 바뀐 것이 있습니다. 지금 상태를 확인하고 다시 눌러 주세요.');
    const to = await WORK[kind](client, f, values, me);
    await recordEvent(client, req, f.id, kind);
    return to;
  });
}

// 고쳤다는 것을 본인이 확인했다. 두 번 눌러도 한 번이다.
export async function markTold(pool, { id, req }) {
  return inFault(pool, { id, req }, async (client, f, me) => {
    if (f.status !== 'fixed') fail(409, '아직 고쳤다고 적지 않은 신고입니다.');
    if (!f.mine) fail(403, '‘확인했음’ 은 이 신고에 들어 있는 본인만 누를 수 있습니다.');
    if (!f.told) {
      await client.query('UPDATE fault_people SET told = true WHERE fault_id = $1 AND user_id = $2', [f.id, me.id]);
      await recordEvent(client, req, f.id, 'told');
    }
    return f.id;
  });
}

// ── 쓰기: 기계 ─────────────────────────────────
const ONLY_MACHINES = '기계는 경영지원팀만 넣고 바꿀 수 있습니다.';

export async function createMachine(pool, { values, req }) {
  try {
    await withTransaction(pool, async (client) => {
      const me = await lockMe(client, req);
      if (!canManageFaults(me)) fail(403, ONLY_MACHINES);
      const code = readText(values.code, { name: '번호', max: CODE_MAX });
      const name = readText(values.name, { name: '이름', max: NAME_MAX });
      const place = readText(values.place, { name: '있는 곳', max: PLACE_MAX });
      const { rows: [{ id }] } = await client.query('INSERT INTO machines(code, name, place, created_by) VALUES ($1, $2, $3, $4) RETURNING id', [code, name, place, me.id]);
      await record(client, req, { action: 'machine.create', resourceType: 'machine', resourceId: id });
    });
  } catch (e) {
    if (e.code === '23505' && e.constraint === 'machines_code_key') fail(400, '같은 번호의 기계가 이미 있습니다.');
    throw e;
  }
}

export async function setMachineActive(pool, { id, values, req }) {
  await withTransaction(pool, async (client) => {
    const machine = await lockMachine(client, id);
    if (!canManageFaults(await lockMe(client, req))) fail(403, ONLY_MACHINES);
    if (!machine) fail(404, '없는 기계입니다.');
    if (!['0', '1'].includes(values.active)) fail(400, '쓰는 중인지 골라 주세요.');
    const active = values.active === '1';
    if (machine.active === active) fail(409, active ? '이미 쓰는 중인 기계입니다.' : '이미 쓰지 않는 기계입니다.');
    await client.query('UPDATE machines SET active = $2 WHERE id = $1', [machine.id, active]);
    await record(client, req, { action: 'machine.active', resourceType: 'machine', resourceId: machine.id });
  });
}
