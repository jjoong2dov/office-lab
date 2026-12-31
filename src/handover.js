// 남은 업무 넘기기 (56편): 옮기거나 나가는 사람의 안 끝난 업무 요청을 새 담당자에게 넘긴다.
// tasks 의 맡은 사람·부탁한 사람을 바꾸는 일은 이 파일에만 둔다. DB 도 같은 트랜잭션의 handover 이력이 없으면 막는다.
// 누가 볼 수 있는지는 policy.js 의 canHandOverFor 가 정하고, 여기서는 그 판단에 쓸 사실을 읽는다.
// 부서장과 인사 담당도 보는 화면이므로, 여기서 읽는 요청에는 본문과 주고받은 말을 담지 않는다.
import { listHeldBy } from './assets.js';
import { withTransaction } from './db.js';
import { TODAY, employed } from './employed.js';
import { canHandOverFor } from './policy.js';
import { NOTE_MAX, TaskError, addEvent, readText } from './tasks.js';

export const MOVED_DAYS = 30;   // 반영된 발령을 며칠 동안 '옮긴 지 얼마 안 됨' 으로 보나

const OPEN = `t.status NOT IN ('done', 'cancelled')`;
const toId = (v) => (/^\d{1,15}$/.test(String(v)) ? Number(v) : null);
const same = (a, b) => Number(a) === Number(b);
const fail = (status, message, problems = []) => { throw Object.assign(new TaskError(status, message), { problems }); };

// ── 누구의 것을 볼 수 있나 ─────────────────────────
// 사람마다: 퇴사했는가(has_left), 다른 부서로 가는 발령이 예정됐는가(is_moving), 지난 30일 안에 반영된 발령으로 떠나온 부서(old_department_id, 없으면 null).
// 직급만 바뀌는 발령은 세지 않는다. 떠나온 부서는 발령에 적혀 있지 않아 소속 이력에서 바로 앞의 줄로 찾는다 (personnel.js 의 listOrders 와 같다).
async function factsOf(db, userIds) {
  return (await db.query(
    `SELECT u.id AS user_id, u.display_name, u.department_id, u.status = 'left' AS has_left,
            EXISTS (SELECT 1 FROM personnel_orders o WHERE o.user_id = u.id AND o.status = 'scheduled' AND o.to_department_id <> u.department_id) AS is_moving,
            (SELECT was.department_id
               FROM personnel_orders o
               JOIN LATERAL (
                      SELECT a.department_id FROM org_assignments a
                       WHERE a.user_id = o.user_id
                         AND a.id < (SELECT min(n.id) FROM org_assignments n WHERE n.user_id = o.user_id AND n.starts_on = o.effective_on
                                        AND n.department_id = o.to_department_id AND n.title = o.to_title)
                       ORDER BY a.id DESC LIMIT 1) was ON was.department_id <> o.to_department_id
              WHERE o.user_id = u.id AND o.status = 'applied' AND (o.applied_at AT TIME ZONE 'Asia/Seoul')::date >= ${TODAY} - ${MOVED_DAYS}
              ORDER BY o.effective_on DESC, o.id DESC LIMIT 1) AS old_department_id
       FROM users u WHERE u.id = ANY($1::bigint[])`, [userIds])).rows;
}

// 있는 사람인가. 이름을 돌려준다. 없으면 null.
export async function findPerson(db, rawId) {
  const id = toId(rawId);
  return id === null ? null : (await factsOf(db, [id]))[0] ?? null;
}

export async function canSeeHandover(db, viewer, userId) {
  return canHandOverFor(viewer, await findPerson(db, userId));
}

// 여러 사람 가운데 viewer 가 넘기기 화면을 열 수 있는 사람의 번호 (인사 발령 목록의 링크)
export async function visibleHandovers(db, viewer, userIds) {
  const facts = await factsOf(db, [...new Set(userIds)]);
  return new Set(facts.filter((p) => canHandOverFor(viewer, p)).map((p) => Number(p.user_id)));
}

// 부탁한 일을 받을 수 있는 부서: 지난 30일 안의 발령으로 옮겼으면 옛 부서, 아니면 지금 부서
const askedDepartment = (person) => Number(person.old_department_id ?? person.department_id);

// ── 읽기 ─────────────────────────────────────
// 안 끝난 요청과 아직 돌려주지 않은 비품. 부르기 전에 canSeeHandover 를 본다.
// assigned 는 맡은 일, asked 는 부탁한 일이고, department 는 부탁한 일을 받을 동료의 부서다.
export async function listHandover(db, userId) {
  const person = await findPerson(db, userId);
  const { rows } = await db.query(
    `SELECT t.id, t.title, t.status, to_char(t.due_on, 'YYYY-MM-DD') AS due, t.due_on - ${TODAY} AS days_left,
            CASE WHEN t.assignee_id = $1 THEN 'assignee' ELSE 'requester' END AS side,
            o.display_name AS other_name, o.status = 'left' AS other_left
       FROM tasks t JOIN users o ON o.id = CASE WHEN t.assignee_id = $1 THEN t.requester_id ELSE t.assignee_id END
      WHERE (t.assignee_id = $1 OR t.requester_id = $1) AND ${OPEN} ORDER BY t.due_on, t.id`, [person.user_id]);
  const { rows: [department] } = await db.query('SELECT id, name FROM departments WHERE id = $1', [askedDepartment(person)]);
  return {
    assigned: rows.filter((t) => t.side === 'assignee'), asked: rows.filter((t) => t.side === 'requester'),
    department, loans: await listHeldBy(db, person.user_id),
  };
}

// 퇴사 처리 화면에 보일 수. 시스템 관리자가 보므로 제목은 읽지 않는다.
export async function countHandover(db, userId) {
  const { rows: [{ n }] } = await db.query(
    `SELECT count(*)::int AS n FROM tasks t WHERE (t.assignee_id = $1 OR t.requester_id = $1) AND ${OPEN}`, [userId]);
  return { tasks: n, assets: (await listHeldBy(db, userId)).length };
}

// 전에 맡았다가 넘긴 요청. 지금 두 사람 가운데 한 명이면 업무 요청 화면에 있으므로 뺀다. 본인에게만 보여 준다.
export async function listPassedOn(db, userId) {
  return (await db.query(
    `SELECT t.id, t.title, max(e.created_at) AS passed_at FROM task_events e JOIN tasks t ON t.id = e.task_id
      WHERE e.kind = 'handover' AND e.side = 'assignee' AND e.from_user_id = $1 AND $1 NOT IN (t.assignee_id, t.requester_id)
      GROUP BY t.id ORDER BY passed_at DESC, t.id DESC`, [userId])).rows;
}

// ── 넘기기 ────────────────────────────────────
// 고른 요청을 모두 한 사람에게 넘긴다. 하나라도 안 되면 아무것도 바꾸지 않고 TaskError 를 던진다. problems 에 어느 것이 왜 안 되는지 있다.
// 볼 수 없으면 404, 받을 수 없는 사람이거나 빈 칸이면 400, 이미 끝났거나 담당이 바뀐 요청이 섞였으면 409.
export async function handOver(pool, { viewer, userId, taskIds, toUserId, note, req }) {
  if (!await canSeeHandover(pool, viewer, userId)) fail(404, '없는 화면입니다.');
  const ids = [...new Set(taskIds.map(toId))];
  if (ids.length === 0) fail(400, '넘길 요청을 하나 이상 골라 주세요.');
  if (ids.includes(null)) fail(400, '넘길 요청을 다시 골라 주세요.');
  const toWhom = '새 담당자를 골라 주세요. 재직 중인 다른 사람이어야 합니다.';
  const to = toId(toUserId);
  if (to === null || same(to, userId)) fail(400, toWhom);
  const text = readText(note, { name: '전할 말', max: NOTE_MAX, lines: true });

  await withTransaction(pool, async (client) => {
    // 번호순으로 잠그고 다시 본다. 동시에 와도 뒤에 온 것은 바뀐 담당을 보고 거절된다. 받을 사람은 저장이 끝날 때까지 퇴사하거나 옮기지 못한다.
    const { rows } = await client.query(
      `SELECT t.id, t.title, t.requester_id, t.assignee_id, ${OPEN} AS is_open FROM tasks t WHERE t.id = ANY($1::bigint[]) ORDER BY t.id FOR UPDATE`, [ids]);
    const { rows: [taker] } = await client.query(
      `SELECT u.id, u.display_name, u.department_id FROM users u WHERE u.id = $1 AND ${employed('u')} FOR SHARE`, [to]);
    if (!taker) fail(400, toWhom);
    const department = askedDepartment(await findPerson(client, userId));

    const problems = [];
    const moves = [];
    for (const id of ids) {
      const task = rows.find((t) => same(t.id, id));
      const side = !task?.is_open ? null : same(task.assignee_id, userId) ? 'assignee' : same(task.requester_id, userId) ? 'requester' : null;
      const other = side === 'assignee' ? task.requester_id : task?.assignee_id;
      if (side === null) {
        // 없는 번호, 남의 요청, 끝난 요청을 같은 말로 답한다. 번호를 바꿔 넣어 남의 요청을 알아낼 수 없게 한다.
        problems.push({ status: 409, text: `${id}번: 이미 끝났거나 담당이 바뀐 요청입니다.` });
      } else if (same(other, to)) {
        problems.push({ status: 400, text: `${id}번 ${task.title}: ${taker.display_name} 님이 이 요청의 상대라서 받을 수 없습니다.` });
      } else if (side === 'requester' && !same(taker.department_id, department)) {
        problems.push({ status: 400, text: `${id}번 ${task.title}: 부탁한 일은 같은 부서 동료에게만 넘길 수 있습니다.` });
      } else {
        moves.push({ id, side });
      }
    }
    if (problems.length > 0) {
      fail(problems.some((p) => p.status === 409) ? 409 : 400, '아무것도 넘기지 않았습니다. 아래의 요청 때문입니다.', problems.map((p) => p.text));
    }

    for (const { id, side } of moves) {
      await addEvent(client, req, { taskId: id, kind: 'handover', note: text, handover: { from: Number(userId), to, side } });
      await client.query(`UPDATE tasks SET ${side === 'assignee' ? 'assignee_id' : 'requester_id'} = $2 WHERE id = $1`, [id, to]);
    }
  });
}
