// 연락 기록과 약속: partner_contacts 를 읽고 쓰는 일은 이 파일에만 둔다. 고치지 않고 새로 적는다.
// 약속은 가장 나중에 적은 것 하나만 살아 있다. 지켰는지는 저장하지 않고 들어온 돈으로 볼 때마다 센다. 받을 날은 바꾸지 않는다.
import { isDay } from './approval-delegation.js';
import { record } from './audit.js';
import { withTransaction } from './db.js';
import { DUE_TOTAL_MAX } from './dues.js';
import { RECEIVED } from './payments.js';
import { todayInSeoul } from './stock.js';

export const PROMISE_ALERT_DAYS = 3;   // 약속한 날에서 이보다 많이 지나면 팀장에게 보인다 (4일째부터)
export const CONTACT_METHODS = { phone: '전화', mail: '메일', visit: '방문' };
export const CONTACT_NOTE_MAX = 200;

// 업무 오류. status 는 응답 코드, message 는 화면에 보여 줄 말이다.
export class ContactError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const fail = (status, message) => { throw new ContactError(status, message); };

// 최근에 적은 것부터.
export async function listContacts(db, partnerId) {
  return (await db.query(
    `SELECT c.id, to_char(c.contacted_on, 'YYYY-MM-DD') AS contacted_on, c.method, c.note, to_char(c.promise_on, 'YYYY-MM-DD') AS promise_on,
            c.promise_amount, c.created_at, u.display_name AS creator
       FROM partner_contacts c JOIN users u ON u.id = c.created_by WHERE c.partner_id = $1 ORDER BY c.id DESC`, [partnerId])).rows;
}

// 살아 있는 약속. 거래처마다 많아야 하나다. received 는 연락한 날부터 들어온 돈, days_over 는 약속한 날에서 지난 날수(당일은 0)다.
// status: kept(들어온 돈이 약속한 금액 이상) → late(약속한 날이 지남) → waiting 의 순서로 본다.
export async function livePromises(db, { partnerId = null } = {}) {
  const { rows } = await db.query(
    `SELECT c.id, c.partner_id, a.name AS partner, to_char(c.contacted_on, 'YYYY-MM-DD') AS contacted_on, to_char(c.promise_on, 'YYYY-MM-DD') AS promise_on,
            c.promise_amount, (now() AT TIME ZONE 'Asia/Seoul')::date - c.promise_on AS days_over,
            coalesce((SELECT sum(r.amount) FROM (${RECEIVED}) r WHERE r.partner_id = c.partner_id AND r.on_day >= c.contacted_on), 0)::bigint AS received
       FROM (SELECT DISTINCT ON (partner_id) * FROM partner_contacts
              WHERE promise_on IS NOT NULL AND ($1::bigint IS NULL OR partner_id = $1) ORDER BY partner_id, id DESC) c
       JOIN partners a ON a.id = c.partner_id ORDER BY c.promise_on, c.id`, [partnerId]);
  const statusOf = (p) => {
    if (BigInt(p.received) >= BigInt(p.promise_amount)) return 'kept';
    return p.days_over > 0 ? 'late' : 'waiting';
  };
  return rows.map((p) => ({ ...p, status: statusOf(p) }));
}

// 팀장에게 보일 약속. 오래 지난 것부터.
export async function overduePromises(db) {
  return (await livePromises(db)).filter((p) => p.status === 'late' && p.days_over > PROMISE_ALERT_DAYS);
}

// 화면에서 온 연락 기록 하나. 번호를 돌려준다.
export async function submitContact(pool, { partnerId, values, req }) {
  if (!Object.hasOwn(CONTACT_METHODS, values.method)) fail(400, '연락한 방법을 골라 주세요.');
  if (!isDay(values.contacted_on)) fail(400, '연락한 날은 실제로 있는 날로 적어 주세요.');
  const note = values.note.trim();
  if (note === '' || [...note].length > CONTACT_NOTE_MAX || /\p{Cc}/u.test(note)) fail(400, `메모는 1자에서 ${CONTACT_NOTE_MAX}자 사이로 한 줄에 적어 주세요.`);
  const [promiseOn, amount] = [values.promise_on.trim() || null, values.promise_amount.trim() || null];
  if ((promiseOn === null) !== (amount === null)) fail(400, '약속한 날과 금액은 둘 다 적거나 둘 다 비워 주세요.');
  if (promiseOn !== null) {
    if (!isDay(promiseOn)) fail(400, '약속한 날은 실제로 있는 날로 적어 주세요.');
    if (promiseOn < values.contacted_on) fail(400, '약속한 날은 연락한 날보다 앞일 수 없습니다.');
    const value = /^\d{1,13}$/.test(amount) ? BigInt(amount) : 0n;
    if (value < 1n || value > BigInt(DUE_TOTAL_MAX)) fail(400, `약속한 금액은 1원부터 ${DUE_TOTAL_MAX.toLocaleString('ko-KR')}원까지의 정수를 쉼표 없이 적어 주세요.`);
  }
  return withTransaction(pool, async (client) => {
    if (values.contacted_on > await todayInSeoul(client)) fail(400, '연락한 날은 오늘까지만 적을 수 있습니다.');
    const { rows: [{ id }] } = await client.query(
      `INSERT INTO partner_contacts(partner_id, contacted_on, method, note, promise_on, promise_amount, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
      [partnerId, values.contacted_on, values.method, note, promiseOn, amount, req.user.id]);
    await record(client, req, { action: 'contact.create', resourceType: 'contact', resourceId: id, detail: { partner_id: Number(partnerId) } });
    return id;
  });
}
