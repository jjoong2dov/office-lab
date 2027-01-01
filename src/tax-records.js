// 세금계산서를 끊었다는 기록 (90편): tax_records 를 읽고 쓰는 일은 이 파일에만 둔다.
// 앱은 세금계산서를 발행하지 않는다. 다른 곳에서 끊은 것을 사람이 적고, 여기서는 보낸 것으로 셈한 금액과 맞춰 본다.
// 상태는 recordState 하나가 정한다. 목록, 한 건, 홈, 메뉴의 숫자가 같이 쓴다. 기록이 없다는 것이 끊지 않았다는 뜻은 아니다.
// 누가 보고 적을 수 있는지는 policy.js 가 정한다. 감사 기록(audit_events)에 거래처 이름과 금액은 넣지 않는다. 업무 오류는 TaskError 다.
// 잠그는 순서는 주문 → 출하(orders.js 의 lockShipment) → 사용자다. 출하 취소와 반품도 주문부터 잠그므로 서로 섞이지 않는다.
import { isDay } from './approval-delegation.js';
import { addDays } from './attendance.js';
import { record } from './audit.js';
import { readTx, withTransaction } from './db.js';
import { taxOf } from './dues.js';
import { employed } from './employed.js';
import { countInto } from './menu-counts.js';
import { isKey, lockShipment } from './orders.js';
import { canManageTaxRecords } from './policy.js';
import { todayInSeoul } from './stock.js';
import { TaskError, readText } from './tasks.js';

export const CHECK_AFTER_DAYS = 10;   // 보낸 날부터 이만큼을 넘으면(11일째부터) 확인할 것. 회사 안의 기준이고 법으로 정한 기한이 아니다
export const LIST_DAYS = 90;          // 목록에 나오는 것: 오늘까지 이만큼 동안(90일 전 포함) 보낸 것
export const REASON_MAX = 200;
const AMOUNT_DIGITS = 15;             // 이 자릿수까지는 JS 의 숫자로 정확히 센다

// fresh 면 화면을 새 submit_key 로 다시 그린다.
const fail = (status, message, more = {}) => { throw Object.assign(new TaskError(status, message), more); };
const isId = (v) => /^\d{1,15}$/.test(String(v));

// ── 규칙 (DB 도 시계도 쓰지 않는다) ─────────────────────
export const daysSince = (day, today) => (Date.parse(today) - Date.parse(day)) / 86_400_000;

// 반품이 먼저다. 공급가와 세액은 따로 맞춘다. 합계만 같은 것은 맞는 것이 아니다.
export function recordState({ shipped_on: shippedOn, returned, supply, vat, record: written }, today) {
  if (returned) return 'apart';
  if (written) return written.supply === supply && written.vat === vat ? 'ok' : 'diff';
  return daysSince(shippedOn, today) > CHECK_AFTER_DAYS ? 'check' : 'wait';
}
const TO_DO = ['check', 'diff'];             // 홈과 메뉴의 숫자
const TO_LOOK = [...TO_DO, 'apart'];         // 목록의 위쪽

// ── 읽기 ─────────────────────────────────────
// 출하 하나에 한 줄. 공급가는 보낸 수량 × 주문 단가의 합이다 (주문 단가는 바뀌지 않는다). r 은 무르지 않은 기록.
const SHIPMENTS = `
  SELECT s.id, s.order_id, o.order_no, o.partner_name, to_char(s.shipped_on, 'YYYY-MM-DD') AS shipped_on,
         (SELECT sum(sl.qty * l.unit_price) FROM shipment_lines sl JOIN sales_order_lines l ON l.id = sl.order_line_id WHERE sl.shipment_id = s.id)::bigint AS supply,
         EXISTS (SELECT 1 FROM returns b WHERE b.shipment_id = s.id) AS returned, c.shipment_id IS NOT NULL AS cancelled,
         r.id AS record_id, r.supply AS record_supply, r.vat AS record_vat, to_char(r.issued_on, 'YYYY-MM-DD') AS issued_on, r.tail, r.rev,
         r.created_at, u.display_name AS creator, u.title AS creator_title
    FROM shipments s JOIN sales_orders o ON o.id = s.order_id LEFT JOIN shipment_cancels c ON c.shipment_id = s.id
    LEFT JOIN tax_records r ON r.shipment_id = s.id AND r.voided_at IS NULL LEFT JOIN users u ON u.id = r.created_by`;

// DB 의 한 줄에 세액, 기록(record), 상태를 붙인다. 취소한 출하는 맞춰 보지 않으므로 상태가 null 이다.
function judge(row, today) {
  const supply = Number(row.supply);
  const written = row.record_id === null ? null : {
    id: row.record_id, supply: Number(row.record_supply), vat: Number(row.record_vat), issued_on: row.issued_on, tail: row.tail, rev: row.rev,
    created_at: row.created_at, creator: row.creator, creator_title: row.creator_title,
  };
  const s = {
    id: row.id, order_id: row.order_id, order_no: row.order_no, partner_name: row.partner_name, shipped_on: row.shipped_on,
    returned: row.returned, cancelled: row.cancelled, supply, vat: Number(taxOf(supply)), record: written,
  };
  return { ...s, state: s.cancelled ? null : recordState(s, today) };
}

// 맞춰 볼 출하 모두. 보낸 날이 이른 것부터. 취소한 출하는 없다.
async function recentShipments(db, today) {
  const { rows } = await db.query(
    `${SHIPMENTS} WHERE c.shipment_id IS NULL AND s.shipped_on BETWEEN $1::date - $2::int AND $1::date ORDER BY s.shipped_on, s.id`, [today, LIST_DAYS]);
  return rows.map((r) => judge(r, today));
}

// 목록에 쓸 것. look 은 볼 것(종류마다 오래된 것부터), rest 는 나머지(최근 것부터).
// leftovers 는 취소된 출하에 남은 무르지 않은 기록의 출하 번호다. 보낸 날을 가리지 않는다.
export async function listTaxRecords(pool) {
  return readTx(pool, async (db) => {
    const today = await todayInSeoul(db);
    const all = await recentShipments(db, today);
    const isLook = (s) => TO_LOOK.includes(s.state);
    const look = all.filter(isLook).sort((a, b) => TO_LOOK.indexOf(a.state) - TO_LOOK.indexOf(b.state));
    const { rows } = await db.query(
      'SELECT r.shipment_id AS id FROM tax_records r JOIN shipment_cancels c ON c.shipment_id = r.shipment_id WHERE r.voided_at IS NULL ORDER BY r.shipment_id');
    return { today, look, rest: all.filter((s) => !isLook(s)).reverse(), leftovers: rows.map((r) => r.id) };
  });
}

// 출하 하나와 무른 기록(voided. 최근 것부터). 없으면 null. 취소한 출하도 준다.
export async function loadTaxRecord(pool, id) {
  if (!isId(id)) return null;
  return readTx(pool, async (db) => {
    const today = await todayInSeoul(db);
    const { rows: [row] } = await db.query(`${SHIPMENTS} WHERE s.id = $1`, [id]);
    if (!row) return null;
    const { rows: voided } = await db.query(
      `SELECT r.id, to_char(r.issued_on, 'YYYY-MM-DD') AS issued_on, r.supply, r.vat, r.tail, r.created_at, r.voided_at, r.void_reason,
              u.display_name AS creator, u.title AS creator_title, v.display_name AS voider, v.title AS voider_title
         FROM tax_records r JOIN users u ON u.id = r.created_by JOIN users v ON v.id = r.voided_by
        WHERE r.shipment_id = $1 AND r.voided_at IS NOT NULL ORDER BY r.id DESC`, [id]);
    return { today, shipment: judge(row, today), voided };
  });
}

// 홈에 나올 것. 경영지원팀이면 모두 같은 것을 본다. since 는 확인할 것이 된 날이나, 다른 금액을 적은 때.
export async function listTaxTodos(db, user) {
  if (!canManageTaxRecords(user)) return [];
  return (await recentShipments(db, await todayInSeoul(db))).filter((s) => TO_DO.includes(s.state))
    .map((s) => ({ ...s, since: s.record ? s.record.created_at : addDays(s.shipped_on, CHECK_AFTER_DAYS + 1) }));
}

// 메뉴의 세금계산서 기록 옆 숫자. 홈에 나오는 것과 같다.
export function withTaxRecords(pool) {
  return async (req, res, next) => {
    if (canManageTaxRecords(req.user)) await countInto(pool, req, 'tax', async (db) => (await listTaxTodos(db, req.user)).length);
    next();
  };
}

// ── 쓰기 ─────────────────────────────────────
function readAmount(raw, name) {
  const text = raw.trim();
  if (!/^\d+$/.test(text) || text.length > AMOUNT_DIGITS) fail(400, `‘${name}’ 칸은 0 이상의 정수를 쉼표 없이 적어 주세요 (${AMOUNT_DIGITS}자리까지).`);
  return Number(text);
}
function readFields(values, today) {
  if (!isDay(values.issued_on) || values.issued_on > today) fail(400, `끊은 날은 오늘(${today})까지의 실제로 있는 날로 적어 주세요.`);
  const supply = readAmount(values.supply, '공급가');
  const vat = readAmount(values.vat, '세액');
  const tail = values.tail.trim();
  if (tail !== '' && !/^[A-Z0-9]{4}$/.test(tail)) fail(400, '번호 뒤 네 글자는 영문 대문자와 숫자로 네 글자를 적거나 비워 주세요.');
  return { issuedOn: values.issued_on, supply, vat, tail: tail || null };
}

// 기록 한 줄을 넣고 번호를 돌려준다. 트랜잭션 안에서만 부른다. 감사 기록은 부르는 쪽이 남긴다.
export async function addTaxRecord(client, { shipmentId, issuedOn, supply, vat, tail, actorId, submitKey }) {
  return (await client.query(
    `INSERT INTO tax_records(shipment_id, issued_on, supply, vat, tail, created_by, created_at, submit_key)
     VALUES ($1, $2::date, $3, $4, $5, $6, clock_timestamp(), $7) RETURNING id`, [shipmentId, issuedOn, supply, vat, tail, actorId, submitKey])).rows[0].id;
}

// 출하를 잠그고, 나를 다시 읽고, 잠근 다음의 출하를 돌려준다. 그사이 취소되거나 반품되거나 다른 사람이 적은 것이 보인다.
async function lockAll(client, req, id) {
  if (!isId(id) || (await client.query('SELECT 1 FROM shipments WHERE id = $1', [id])).rowCount === 0) fail(404, '없는 출하입니다.');
  await lockShipment(client, id);
  await client.query('SELECT 1 FROM users WHERE id = $1 FOR SHARE', [req.user.id]);
  const { rows: [me] } = await client.query(
    `SELECT u.id::int AS id, d.name AS "departmentName" FROM users u JOIN departments d ON d.id = u.department_id WHERE u.id = $1 AND ${employed('u')}`, [req.user.id]);
  if (!canManageTaxRecords(me)) fail(403, '세금계산서 기록은 경영지원팀만 적을 수 있습니다.');   // 로그인을 확인한 뒤에 부서를 옮겼거나 퇴사 처리됐다
  const today = await todayInSeoul(client);
  const { rows: [row] } = await client.query(`${SHIPMENTS} WHERE s.id = $1`, [id]);
  return { me, today, shipment: judge(row, today) };
}

// 이 submit_key 로 이미 저장한 기록의 출하 번호. 없으면 null, 다른 사람의 것이면 409.
async function savedWith(db, key, userId) {
  if (!isKey(key)) return null;
  const { rows: [found] } = await db.query('SELECT shipment_id, created_by::int AS created_by FROM tax_records WHERE submit_key = $1', [key]);
  if (!found) return null;
  return found.created_by === Number(userId) ? found.shipment_id : fail(409, '이 화면의 확인 값은 이미 쓰였습니다. 내용을 확인하고 다시 눌러 주세요.', { fresh: true });
}

// 적고, 보여 줄 출하 번호를 돌려준다. 차례대로: 없으면 404, 이미 저장한 키면 처음 저장한 것, 지금 상태에서 안 되면 409, 적은 것이 틀리면 400.
export async function createTaxRecord(pool, { id, values, req }) {
  try {
    return await withTransaction(pool, async (client) => {
      const { me, today, shipment } = await lockAll(client, req, id);
      const before = await savedWith(client, values.submit_key, me.id);
      if (before !== null) return before;
      if (shipment.cancelled) fail(409, '취소된 출하에는 새로 적을 수 없습니다.');
      if (shipment.record) fail(409, '저장하지 않았습니다. 이 출하에는 이미 기록이 있습니다. 잘못 적은 것이면 무르고 새로 적어 주세요.');
      if (!isKey(values.submit_key)) fail(400, '화면의 확인 값이 없습니다. 내용을 확인하고 다시 눌러 주세요.', { fresh: true });
      const recordId = await addTaxRecord(client, { shipmentId: shipment.id, ...readFields(values, today), actorId: me.id, submitKey: values.submit_key });
      await record(client, req, { action: 'tax.create', resourceType: 'tax_record', resourceId: recordId, detail: { shipment_id: Number(shipment.id) } });
      return shipment.id;
    });
  } catch (e) {
    if (e.code !== '23505') throw e;
    // 같은 키가 다른 출하로 동시에 왔다. 같은 출하끼리는 위의 잠금에서 차례로 걸러진다.
    return await savedWith(pool, values.submit_key, req.user.id) ?? fail(409, '저장하지 않았습니다. 이 출하에는 이미 기록이 있습니다.');
  }
}

// 지금 기록을 무른다. 지우지 않는다. 취소된 출하에 남은 기록도 무를 수 있다.
export async function voidTaxRecord(pool, { id, values, req }) {
  return withTransaction(pool, async (client) => {
    const { me, shipment } = await lockAll(client, req, id);
    const current = shipment.record;
    if (!current || values.record_id !== String(current.id)) fail(409, '무르지 않았습니다. 화면에서 본 기록이 지금 기록이 아닙니다. 지금 것을 확인해 주세요.');
    if (values.rev !== String(current.rev)) fail(409, '무르지 않았습니다. 이 화면을 연 뒤에 바뀐 것이 있습니다. 지금 것을 확인해 주세요.');
    const reason = readText(values.reason, { name: '까닭', max: REASON_MAX });
    await client.query(
      'UPDATE tax_records SET voided_at = clock_timestamp(), void_reason = $2, voided_by = $3, rev = rev + 1 WHERE id = $1', [current.id, reason, me.id]);
    await record(client, req, { action: 'tax.void', resourceType: 'tax_record', resourceId: current.id, detail: { shipment_id: Number(shipment.id) } });
    return shipment.id;
  });
}
