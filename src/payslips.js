// 월급 명세서 (49편): 제공, 전달, 처음 연 때와 담당자가 연 기록. pay_slip_deliveries, pay_slip_views 에 쓰는 일은 이 파일에만 둔다.
// 내용은 48편의 확정본(pay-runs.js)에서 그대로 읽는다. 다시 계산하지 않는다.
// 누가 볼 수 있는지는 policy.js 가 정하고 경로가 먼저 본다. 기록(audit_events)에는 까닭도 금액도 넣지 않는다.
import { seoulToday } from './approval-delegation.js';
import { record } from './audit.js';
import { withTransaction } from './db.js';
import { employed } from './employed.js';
import { countInto } from './menu-counts.js';
import { correctionsOf, readPastDay, slipsOf } from './pay-runs.js';
import { PayrollError, TEXT_MAX, readText } from './payroll.js';
import { toId } from './work-checks.js';

export const METHODS = { paper: '종이', post: '우편', mail: '메일' };   // 담당자가 전달하는 방법. 화면(screen)은 제공에만 있다
export const TODO = ['needed', 'failed'];   // 챙길 것

const fail = (status, message) => { throw new PayrollError(status, message); };

// ── 읽기 ─────────────────────────────────────
// 본인에게 준 것인가: 화면으로 제공했거나 다른 방법으로 전달했다. s 는 pay_slips 의 별칭이다.
const GIVEN = `EXISTS (SELECT 1 FROM pay_slip_deliveries g WHERE g.slip_id = s.id AND g.status IN ('provided', 'delivered'))`;
const FIRST_OPENED = '(SELECT f.viewed_at FROM pay_slip_views f WHERE f.slip_id = s.id AND f.reason IS NULL)';

// 확정한 달의 명세서 하나. 금액은 없다. 돌려보낸 버전의 명세이거나 없는 번호면 null.
//   given 본인에게 준 것인가, started 제공을 누른 달인가(전달해야 하는 사람도 true)
export async function findSlip(db, rawId) {
  if (toId(rawId) === null) return null;
  return (await db.query(
    `SELECT s.id, s.run_id, s.user_id, s.display_name, to_char(r.month, 'YYYY-MM') AS month, to_char(r.pay_on, 'YYYY-MM-DD') AS pay_on,
            to_char(r.paid_on, 'YYYY-MM-DD') AS paid_on, ${GIVEN} AS given,
            EXISTS (SELECT 1 FROM pay_slip_deliveries d WHERE d.slip_id = s.id) AS started
       FROM pay_slips s JOIN pay_runs r ON r.id = s.run_id WHERE s.id = $1 AND r.status = 'confirmed'`, [rawId])).rows[0] ?? null;
}

// 화면에 그릴 내용: 확정본의 값과 줄, 정정, 담당자가 연 기록(새것부터)
async function contentOf(db, found) {
  const [slip] = await slipsOf(db, found.run_id, found.user_id);
  const { rows: views } = await db.query(
    `SELECT v.id, u.display_name AS by, v.reason, v.viewed_at FROM pay_slip_views v JOIN users u ON u.id = v.viewer_id
      WHERE v.slip_id = $1 AND v.reason IS NOT NULL ORDER BY v.id DESC`, [found.id]);
  return { ...found, slip, corrections: await correctionsOf(db, found.id), views };
}

// 내 명세서의 목록. 새 달부터. 금액은 읽지 않는다.
export async function listMine(db, userId) {
  return (await db.query(
    `SELECT s.id, to_char(r.month, 'YYYY-MM') AS month, to_char(r.pay_on, 'YYYY-MM-DD') AS pay_on, ${FIRST_OPENED} AS opened_at,
            (SELECT min(d.created_at) FROM pay_slip_deliveries d WHERE d.slip_id = s.id AND d.status IN ('provided', 'delivered')) AS given_at
       FROM pay_slips s JOIN pay_runs r ON r.id = s.run_id
      WHERE s.user_id = $1 AND r.status = 'confirmed' AND ${GIVEN} ORDER BY r.month DESC`, [userId])).rows;
}

// 메뉴의 '내 명세서' 옆 숫자: 받았는데 아직 안 연 것
export function withPayslips(pool) {
  return async (req, res, next) => {
    if (req.user) {
      await countInto(pool, req, 'payslips', async (db) => (await db.query(
        `SELECT count(*)::int AS n FROM pay_slips s JOIN pay_runs r ON r.id = s.run_id
          WHERE s.user_id = $1 AND r.status = 'confirmed' AND ${GIVEN} AND ${FIRST_OPENED} IS NULL`, [req.user.id])).rows[0].n);
    }
    next();
  };
}

// 한 달의 전달 상태. 금액은 읽지 않는다. 챙길 것이 맨 위다.
//   rows: { id, 이름…, can_login(지금 로그인할 수 있는가), opened_at, history(오래된 것부터), last(지금 상태. 제공 전이면 null) }
export async function readDelivery(db, run) {
  const { rows: slips } = await db.query(
    `SELECT s.id, s.user_id, s.display_name, s.staff_no, s.department_name, s.title, ${employed('u')} AS can_login, ${FIRST_OPENED} AS opened_at
       FROM pay_slips s JOIN users u ON u.id = s.user_id WHERE s.run_id = $1 ORDER BY s.id`, [run.id]);
  const history = Map.groupBy((await db.query(
    `SELECT d.id, d.slip_id, d.status, d.method, to_char(d.on_day, 'YYYY-MM-DD') AS on_day, d.note, d.created_at, u.display_name AS by
       FROM pay_slip_deliveries d JOIN pay_slips s ON s.id = d.slip_id JOIN users u ON u.id = d.created_by
      WHERE s.run_id = $1 ORDER BY d.id`, [run.id])).rows, (d) => d.slip_id);
  const rows = slips.map((s) => ({ ...s, history: history.get(s.id) ?? [], last: history.get(s.id)?.at(-1) ?? null }));
  const isTodo = (s) => TODO.includes(s.last?.status);
  return { run, today: await seoulToday(db), started: history.size > 0, rows: [...rows.filter(isTodo), ...rows.filter((s) => !isTodo(s))], todo: rows.filter(isTodo).length };
}

// ── 열기 ─────────────────────────────────────
// 본인이 연다. 처음 연 때만 남는다. first 는 이번이 처음인가.
export async function openOwn(pool, { found, req }) {
  return withTransaction(pool, async (client) => {
    const { rowCount } = await client.query(
      'INSERT INTO pay_slip_views(slip_id, viewer_id) VALUES ($1, $2) ON CONFLICT (slip_id) WHERE reason IS NULL DO NOTHING', [found.id, req.user.id]);
    return { ...await contentOf(client, found), first: rowCount === 1 };
  });
}

// 같은 명세서에 적는 일은 차례로 한다. 화면을 연 뒤에 생긴 것이 있는지 볼 수 있다.
const holdSlip = (client, id) => client.query('SELECT 1 FROM pay_slips WHERE id = $1 FOR NO KEY UPDATE', [id]);
const lastId = async (db, table, where, params) => (await db.query(`SELECT coalesce(max(id), 0) AS id FROM ${table} WHERE ${where}`, params)).rows[0].id;

// 이 담당자가 이 명세서를 마지막으로 연 기록의 번호. 까닭 적는 화면에 숨은 칸으로 넣는다.
export const lastViewOf = (db, slipId, viewerId) => lastId(db, 'pay_slip_views', 'slip_id = $1 AND viewer_id = $2 AND reason IS NOT NULL', [slipId, viewerId]);

// 담당자가 까닭을 적고 연다. 여는 것마다 남는다.
// after 는 화면을 열 때의 lastViewOf 다. 새로 고침으로 같은 요청이 다시 오면 그사이 기록이 생겼으므로 열지 않는다.
export async function openWithReason(pool, { found, values, req }) {
  const reason = readText(values.reason, '여는 까닭을', TEXT_MAX);
  return withTransaction(pool, async (client) => {
    await holdSlip(client, found.id);
    if (values.after !== '' && values.after !== await lastViewOf(client, found.id, req.user.id)) fail(409, '한 번 적은 까닭으로는 한 번만 엽니다. 다시 보려면 까닭을 또 적어 주세요.');
    await client.query('INSERT INTO pay_slip_views(slip_id, viewer_id, reason) VALUES ($1, $2, $3)', [found.id, req.user.id, reason]);
    await record(client, req, { action: 'payslip.open', resourceType: 'user', resourceId: found.user_id, detail: { month: found.month, slip_id: Number(found.id) } });
    return contentOf(client, found);
  });
}

// ── 제공과 전달 ─────────────────────────────────
// 지금 로그인할 수 있으면 화면으로 제공한 것이고, 아니면 다른 방법으로 전달해야 한다. 이미 제공했으면 아무것도 하지 않는다.
export async function provide(pool, { run, req }) {
  if (run?.status !== 'confirmed') fail(409, '아직 확정하지 않은 달입니다. 확정한 다음에 제공합니다.');
  await withTransaction(pool, async (client) => {
    const today = await seoulToday(client);
    const { rows } = await client.query(
      `INSERT INTO pay_slip_deliveries(slip_id, status, method, on_day, created_by)
       SELECT s.id, CASE WHEN ${employed('u')} THEN 'provided' ELSE 'needed' END, CASE WHEN ${employed('u')} THEN 'screen' END, $2::date, $3
         FROM pay_slips s JOIN users u ON u.id = s.user_id WHERE s.run_id = $1 ORDER BY s.id
       ON CONFLICT (slip_id) WHERE status IN ('provided', 'needed') DO NOTHING RETURNING status`, [run.id, today, req.user.id]);
    if (rows.length === 0) return;
    const provided = rows.filter((r) => r.status === 'provided').length;
    await record(client, req, { action: 'payslip.provide', resourceType: 'pay_run', resourceId: run.id, detail: { month: run.month, provided, needed: rows.length - provided } });
  });
}

// 다른 방법으로 전달했거나 전달에 실패한 것을 적는다. 고치지 않고 덧붙인다.
// last 는 화면을 열 때의 마지막 줄이다. 두 번 눌렀거나 그사이 다른 담당자가 적었으면 적지 않는다.
export async function addDelivery(pool, { found, values, req }) {
  const { status, method, last } = values;
  if (!['delivered', 'failed'].includes(status)) fail(400, '전달했는지 실패했는지 골라 주세요.');
  // '화면' 은 제공했지만 본인이 화면으로 못 봤다고 할 때의 실패에만 쓴다.
  if (!Object.hasOwn(METHODS, method) && !(status === 'failed' && method === 'screen')) fail(400, `방법을 ${Object.values(METHODS).join(', ')} 가운데 골라 주세요.`);
  const note = values.note.trim() === '' ? null : readText(values.note, '메모는', TEXT_MAX);
  await withTransaction(pool, async (client) => {
    const day = await readPastDay(client, values.on_day, '날은', found.month);
    await holdSlip(client, found.id);
    const { rows: before } = await client.query('SELECT id, status FROM pay_slip_deliveries WHERE slip_id = $1 ORDER BY id', [found.id]);
    if (before.length === 0) fail(409, '아직 명세서를 제공하지 않은 달입니다. 먼저 명세서 제공을 눌러 주세요.');
    if (last !== '' && last !== before.at(-1).id) fail(409, '그사이 이 사람의 전달이 새로 적혔습니다. 아래의 이력을 보고 다시 적어 주세요.');
    if (method === 'screen' && before[0].status !== 'provided') fail(400, '화면으로 제공한 적이 없는 사람입니다. 다른 방법을 골라 주세요.');
    await client.query('INSERT INTO pay_slip_deliveries(slip_id, status, method, on_day, note, created_by) VALUES ($1, $2, $3, $4::date, $5, $6)',
      [found.id, status, method, day, note, req.user.id]);
    await record(client, req, {
      action: 'payslip.delivery', resourceType: 'user', resourceId: found.user_id, detail: { month: found.month, slip_id: Number(found.id), status, method },
    });
  });
}
