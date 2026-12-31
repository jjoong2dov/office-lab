// 견적과 차수 (67편): quotes, quote_versions, quote_lines 를 읽고 바꾸는 일은 이 파일에만 둔다. 금액은 quote-calc.js 로만 센다.
// 보낸 차수는 바뀌지 않는다(DB 트리거). 고치려면 다음 차수를 만든다. 적는 중인 차수의 이름은 지금 이름이고, 확인을 요청하거나 보낼 때 굳는다.
// 유효 날짜가 지났는지(expired)는 저장하지 않고 읽을 때마다 정한다.
// 거래처가 고른 차수를 주문으로 옮기는 일(68편)도 여기 있다. 주문을 넣는 것은 orders.js 의 addOrder 다.
// 기록(audit_events)의 detail 은 { quote_id, ver } 만이다. 업무 오류는 OrderError 와 TaskError(글자 칸) 다.
// 잠그는 순서는 늘 견적(quotes) → 거래처 → 품목(번호순)이다. 차수를 바꾸는 일과 주문으로 옮기는 일은 모두 견적을 먼저 잠근다.
import crypto from 'node:crypto';
import { isDay } from './approval-delegation.js';
import { formatDocNo } from './approval-number.js';
import { record } from './audit.js';
import { readTx, withTransaction } from './db.js';
import { TODAY } from './employed.js';
import { OrderError, addOrder, checkRows, isKey, liveOrderOf } from './orders.js';
import { canApproveQuote, canManageOrders, canManageQuotes, canSendBackQuote } from './policy.js';
import { quoteTotals } from './quote-calc.js';
import { toQty, todayInSeoul } from './stock.js';
import { readText } from './tasks.js';

export const DISCOUNT_FREE = 10;   // 이 % 까지는 부서장 확인 없이 보낸다
export const DISCOUNT_MAX = 30;    // migrations/067 의 CHECK 와 같은 숫자
export const VALID_DAYS = 90;      // 유효 날짜는 오늘부터 이만큼 안
export const WORDS_MAX = 300;
export const BACK_REASON_MAX = 200;
export const AGREED_NOTE_MAX = 200;   // migrations/068 의 CHECK 와 같은 숫자
export const AGREED_HOW = { phone: '전화', mail: '메일', visit: '만나서', paper: '문서' };   // 거래처가 골랐다는 것을 어떻게 알았는가
export const QUOTE_STATUS = { draft: '적는 중', asking: '확인 기다림', approved: '확인됨', sent: '보냄', replaced: '새 차수로 바뀜' };

const fail = (status, message, options) => { throw new OrderError(status, message, options); };
const toId = (v) => (/^\d{1,15}$/.test(String(v)) ? String(v) : null);

export const isOpenVersion = (v) => ['draft', 'asking', 'approved'].includes(v.status);
// 이 할인을 보내려면 확인이 필요한가. 저장하지 않고 볼 때와 보낼 때마다 지금 규칙으로 정한다.
export const needsApproval = (v) => v.discount > DISCOUNT_FREE;

// 이 차수를 주문으로 옮길 수 있는가 (68편). DB 도 시계도 쓰지 않는다. 화면과 저장이 같이 쓴다.
// 유효 날짜는 주문을 적는 오늘(today)로 본다. 거래처가 고른 날(agreedOn)은 받기만 하고 지금은 쓰지 않는다.
export function canOrder(version, { today, agreedOn }) {
  const reason = version.status === 'replaced' ? 'replaced'
    : version.status !== 'sent' ? 'not_sent'
      : today > version.valid_until ? 'expired' : null;
  return { ok: reason === null, reason };
}

// 옮길 수 없는 까닭을 화면에 적는 말. versions 는 그 견적의 모든 차수다.
export function noOrderText(reason, versions) {
  if (reason === 'replaced') return `${versions.find((v) => v.status === 'sent').ver}차가 있습니다. 거래처가 어느 것을 골랐는지 확인해 주세요`;
  if (reason === 'expired') return '유효 날짜가 지났습니다. 고쳐서 다시 보내 주세요';
  return '아직 보내지 않은 차수입니다. 보낸 것으로 기록한 다음에 주문으로 옮길 수 있습니다';
}

// ── 읽기 ─────────────────────────────────────
const VERSIONS = `SELECT v.id, v.quote_id, v.ver, v.status, CASE WHEN v.status = 'draft' THEN p.name ELSE v.partner_name END AS partner_name,
    to_char(v.valid_until, 'YYYY-MM-DD') AS valid_until, v.valid_until < ${TODAY} AS expired, v.discount, v.words,
    v.supply::float8 AS supply, v.tax::float8 AS tax, v.total::float8 AS total, v.rev, v.back_reason, v.written_by, v.approved_by, v.approved_at,
    to_char(v.created_at AT TIME ZONE 'Asia/Seoul', 'YYYY-MM-DD') AS made_on, to_char(v.sent_on, 'YYYY-MM-DD') AS sent_on,
    w.display_name AS writer, s.display_name AS sender, a.display_name AS approver,
    q.quote_no, q.partner_id, q.created_by, c.display_name AS creator
  FROM quote_versions v JOIN quotes q ON q.id = v.quote_id JOIN partners p ON p.id = q.partner_id
  JOIN users c ON c.id = q.created_by JOIN users w ON w.id = v.written_by
  LEFT JOIN users s ON s.id = v.sent_by LEFT JOIN users a ON a.id = v.approved_by`;

async function withLines(db, versions) {
  const { rows } = await db.query(
    `SELECT l.version_id, l.line_no, l.item_id, i.code, CASE WHEN v.status = 'draft' THEN i.name ELSE l.item_name END AS item_name, l.unit,
            l.qty, l.list_price::float8 AS list_price, l.unit_price::float8 AS unit_price, l.amount::float8 AS amount
       FROM quote_lines l JOIN quote_versions v ON v.id = l.version_id JOIN items i ON i.id = l.item_id
      WHERE l.version_id = ANY($1::bigint[]) ORDER BY l.line_no`, [versions.map((v) => v.id)]);
  return versions.map((v) => ({ ...v, lines: rows.filter((l) => l.version_id === v.id) }));
}

// 차수 하나와 그 줄. 없으면 null.
export async function quoteVersionById(db, versionId) {
  if (toId(versionId) === null) return null;
  const { rows } = await db.query(`${VERSIONS} WHERE v.id = $1`, [versionId]);
  return (await withLines(db, rows))[0] ?? null;
}

// 새것부터. 한 줄은 가장 큰 차수이고, sent_ver 는 거래처가 갖고 있는(sent) 차수다. 아직 보낸 것이 없으면 null.
export async function listQuotes(db) {
  return (await db.query(
    `SELECT x.*, (SELECT o.ver FROM quote_versions o WHERE o.quote_id = x.quote_id AND o.status = 'sent') AS sent_ver
       FROM (SELECT DISTINCT ON (y.quote_id) y.* FROM (${VERSIONS}) y ORDER BY y.quote_id, y.ver DESC) x ORDER BY x.quote_id DESC`)).rows;
}

// 견적 하나의 모든 차수(줄까지, 1차부터)와 살아 있는 주문(order, 없으면 null), 오늘. 모두 같은 순간의 값이다. 없으면 null.
export async function loadQuote(pool, id) {
  if (toId(id) === null) return null;
  return readTx(pool, async (db) => {
    const { rows } = await db.query(`${VERSIONS} WHERE v.quote_id = $1 ORDER BY v.ver`, [id]);
    if (rows.length === 0) return null;
    const { quote_id: quoteId, quote_no: no, partner_id: partnerId, created_by: createdBy, creator } = rows[0];
    return { id: quoteId, quote_no: no, partner_id: partnerId, created_by: createdBy, creator, versions: await withLines(db, rows), order: await liveOrderOf(db, rows.map((v) => v.id)), today: await todayInSeoul(db) };
  });
}

// 주문 화면에 적을 견적의 번호와 차수: { quote_id, quote_no, ver }
export async function quoteRefOf(db, versionId) {
  return (await db.query('SELECT q.id AS quote_id, q.quote_no, v.ver FROM quote_versions v JOIN quotes q ON q.id = v.quote_id WHERE v.id = $1', [versionId])).rows[0];
}

// ── 적은 칸의 규칙 ───────────────────────────────
// 화면에서 온 글자를 저장할 값으로 바꾼다. 틀리면 400.
async function readForm(client, values, rows) {
  const lines = checkRows(rows).map((l) => ({ itemId: l.itemId, qty: l.qty, listPrice: l.unitPrice }));
  const discount = toQty(values.discount);
  if (!(discount >= 0 && discount <= DISCOUNT_MAX)) fail(400, `할인은 0부터 ${DISCOUNT_MAX} 사이의 정수(%)로 적어 주세요.`);
  if (toId(values.partner) === null) fail(400, '거래처를 골라 주세요.');
  if (!isDay(values.valid_until)) fail(400, '유효 날짜는 실제로 있는 날로 적어 주세요.');
  const { rows: [{ today, last }] } = await client.query(
    `SELECT to_char(${TODAY}, 'YYYY-MM-DD') AS today, to_char(${TODAY} + $1::int, 'YYYY-MM-DD') AS last`, [VALID_DAYS]);
  if (values.valid_until < today || values.valid_until > last) fail(400, `유효 날짜는 오늘(${today})부터 ${VALID_DAYS}일 안(${last})으로 적어 주세요.`);
  const words = values.words.trim() === '' ? null : readText(values.words, { name: '거래처에 보일 말', max: WORDS_MAX, lines: true });
  const totals = quoteTotals({ discount, lines });
  if (totals.lines.some((l) => l.unitPrice < 1)) fail(400, '할인한 단가가 0원이 되는 줄이 있습니다. 단가나 할인을 고쳐 주세요.');
  return { partnerId: String(BigInt(values.partner)), validUntil: values.valid_until, discount, words, lines, totals };
}

// 거래처와 품목을 잠그고(사용 중지·이름 바꾸기·지우기가 기다린다) 쓸 수 있는지 본다. 사용 중지한 것은 새로 넣을 수 없다.
// kept 는 이 차수에 이미 있던 거래처와 품목의 번호다. 그것은 그사이 중지됐어도 그대로 둘 수 있다.
async function lockParties(client, { partnerId, lines }, kept = { partnerId: null, itemIds: [] }) {
  const { rows: [partner] } = await client.query('SELECT id, name, kind, stopped_at FROM partners WHERE id = $1 FOR SHARE', [partnerId]);
  if (!partner) fail(400, '거래처를 골라 주세요.');
  const samePartner = partner.id === kept.partnerId;
  if (partner.kind === 'supplier' && !samePartner) fail(400, '공급처에는 견적을 낼 수 없습니다. 고객인 거래처를 골라 주세요.');
  const ids = lines.map((l) => l.itemId);
  const { rows: items } = await client.query('SELECT id, name, unit, stopped_at FROM items WHERE id = ANY($1::bigint[]) ORDER BY id FOR SHARE', [ids]);
  if (items.length !== ids.length) fail(400, '없는 품목이 있습니다. 다시 골라 주세요.');
  if (partner.stopped_at !== null && !samePartner) fail(409, `사용 중지한 거래처입니다: ${partner.name}`);
  const stopped = items.filter((i) => i.stopped_at !== null && !kept.itemIds.includes(i.id));
  if (stopped.length > 0) fail(409, `사용 중지한 품목이 있습니다: ${stopped.map((i) => i.name).join(', ')}`);
  return { partner, items: new Map(items.map((i) => [i.id, i])) };
}

async function insertLines(client, versionId, { lines, totals }, items) {
  for (const [i, line] of lines.entries()) {
    const item = items.get(line.itemId);
    await client.query(
      `INSERT INTO quote_lines(version_id, line_no, item_id, item_name, unit, qty, list_price, unit_price, amount) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [versionId, i + 1, item.id, item.name, item.unit, line.qty, line.listPrice, totals.lines[i].unitPrice, totals.lines[i].amount]);
  }
}

const log = (client, req, what, quoteId, ver) => record(client, req, {
  action: `quote.${what}`, resourceType: 'quote', resourceId: quoteId, detail: { quote_id: Number(quoteId), ver },
});

// ── 만들기 ───────────────────────────────────
// 다음 견적 번호. 되돌려지면 번호도 되돌려진다 (orders.js 의 nextOrderNo 와 같은 방법).
async function nextQuoteNo(client) {
  const year = (await todayInSeoul(client)).slice(0, 4);
  const { rows: [{ last_no: seq }] } = await client.query(
    `INSERT INTO quote_counters(year, last_no) VALUES ($1, 1)
     ON CONFLICT (year) DO UPDATE SET last_no = quote_counters.last_no + 1 RETURNING last_no`, [Number(year)]);
  return formatDocNo({ code: 'QT', year, seq });
}

// 견적과 1차를 만들고 견적의 번호를 돌려준다. 같은 사람이 같은 submit_key 를 또 보내면 내용이 달라도 처음 저장한 것의 번호다.
export async function createQuote(pool, { values, rows, req }) {
  if (!isKey(values.submit_key)) fail(400, '화면의 확인 값이 없습니다. 내용을 확인하고 다시 눌러 주세요.', { newKey: true });
  const saved = async () => {
    const { rows: [found] } = await pool.query('SELECT id, created_by FROM quotes WHERE submit_key = $1', [values.submit_key]);
    if (!found) return null;
    return Number(found.created_by) === req.user.id ? found.id : fail(409, '이 화면의 확인 값은 이미 쓰였습니다. 내용을 확인하고 다시 눌러 주세요.', { newKey: true });
  };
  const before = await saved();
  if (before !== null) return before;
  try {
    return await withTransaction(pool, async (client) => {
      const form = await readForm(client, values, rows);
      const { partner, items } = await lockParties(client, form);
      const { rows: [{ id }] } = await client.query(
        'INSERT INTO quotes(quote_no, partner_id, created_by, submit_key) VALUES ($1, $2, $3, $4) RETURNING id',
        [await nextQuoteNo(client), partner.id, req.user.id, values.submit_key]);
      const { rows: [{ id: versionId }] } = await client.query(
        `INSERT INTO quote_versions(quote_id, ver, partner_name, valid_until, discount, words, supply, tax, total, written_by)
         VALUES ($1, 1, $2, $3::date, $4, $5, $6, $7, $8, $9) RETURNING id`,
        [id, partner.name, form.validUntil, form.discount, form.words, form.totals.supply, form.totals.tax, form.totals.total, req.user.id]);
      await insertLines(client, versionId, form, items);
      await log(client, req, 'create', id, 1);
      return id;
    });
  } catch (e) {
    // 같은 키가 동시에 왔다. UNIQUE 가 하나만 받았고, 이쪽은 번호까지 되돌려졌다.
    if (e.code === '23505' && e.constraint === 'quotes_submit_key_key') return saved();
    throw e;
  }
}

// ── 차수를 바꾸는 일 ──────────────────────────────
// 견적을 잠그고, 할 수 있는 사람인지(403)와 있는 차수인지(400)를 본다. 잠근 다음에 읽으므로 뒤의 판단은 모두 지금 값이다.
async function lockVersion(client, { quoteId, values, req }, { can, denied }) {
  const { rows: [quote] } = await client.query('SELECT id, partner_id, created_by FROM quotes WHERE id = $1 FOR UPDATE', [quoteId]);
  const { rows: versions } = await client.query(
    `SELECT id, ver, status, discount, rev, written_by, supply::float8 AS supply, to_char(valid_until, 'YYYY-MM-DD') AS valid_until, to_char(sent_on, 'YYYY-MM-DD') AS sent_on,
            to_char(created_at AT TIME ZONE 'Asia/Seoul', 'YYYY-MM-DD') AS made_on FROM quote_versions WHERE quote_id = $1 ORDER BY ver`, [quoteId]);
  const version = versions.find((v) => String(v.ver) === values.ver) ?? null;
  if (!can(req.user, quote, version)) fail(403, denied);
  if (!version) fail(400, '없는 차수입니다. 견적을 다시 열어 주세요.');
  return { quote, versions, version };
}

// 살아 있는 주문이 있으면 409. 견적을 잠근 다음에 부른다.
async function refuseOrdered(client, versions, what) {
  const order = await liveOrderOf(client, versions.map((v) => v.id));
  if (order) fail(409, `${versions.find((v) => v.id === order.quote_version_id).ver}차로 만든 주문 ${order.order_no} 이 있어 ${what} 수 없습니다. 먼저 그 주문을 취소해 주세요.`);
}

// 차수를 바꾸는 일은 모두 이 틀을 지난다. 견적을 잠그고 → 할 수 있는 사람인가(403) → 적은 값(400) → 상태와 rev(409) → 바꾸고 기록한다.
// can(user, quote, version), check(client, version), from 은 할 수 있는 상태, work(client, version, check 의 결과, 모든 차수).
async function onVersion(pool, what, { quoteId, values, req }, { can = canManageQuotes, denied, check = () => null, from, wrong, work }) {
  await withTransaction(pool, async (client) => {
    const { quote, versions, version } = await lockVersion(client, { quoteId, values, req }, { can, denied });
    const clean = await check(client, version);
    if (!from.includes(version.status)) fail(409, `${wrong} 지금 상태: ${version.ver}차 ${QUOTE_STATUS[version.status]}.`);
    if (values.rev !== String(version.rev)) fail(409, '보고 있는 사이에 다른 사람이 바꿨습니다. 지금 내용을 확인하고 다시 해 주세요.');
    const madeVer = await work(client, version, clean, { quote, versions });
    await log(client, req, what, quote.id, madeVer ?? version.ver);
  });
}

const ONLY_SALES = '견적은 영업팀만 만들고 고치고 보낼 수 있습니다.';
const OPEN = ['draft', 'asking', 'approved'];

// 적는 중이던 이름을 지금 이름으로 굳힌다. draft 를 벗어나기 바로 전에 부른다. 확인을 요청할 때 굳은 것은 보낼 때 다시 바꾸지 않는다.
async function freezeNames(client, version) {
  if (version.status !== 'draft') return;
  await client.query('UPDATE quote_lines l SET item_name = i.name, unit = i.unit FROM items i WHERE i.id = l.item_id AND l.version_id = $1', [version.id]);
  await client.query(
    'UPDATE quote_versions v SET partner_name = p.name FROM quotes q JOIN partners p ON p.id = q.partner_id WHERE q.id = v.quote_id AND v.id = $1', [version.id]);
}

// 고친다. 확인을 기다리거나 확인된 것은 먼저 적는 중으로 돌아가고 확인이 없어진다.
export const editQuote = (pool, { rows, ...args }) => onVersion(pool, 'edit', args, {
  denied: ONLY_SALES,
  check: (client) => readForm(client, args.values, rows),
  from: OPEN,
  wrong: '보낸 차수는 고칠 수 없습니다. ‘고쳐서 다시’ 로 다음 차수를 만들어 주세요.',
  async work(client, version, form, { quote, versions }) {
    if (form.partnerId !== quote.partner_id && versions.some((v) => !isOpenVersion(v))) {
      fail(409, '이미 보낸 견적의 거래처는 바꿀 수 없습니다. 다른 거래처에는 새 견적을 만들어 주세요.');
    }
    const { rows: had } = await client.query('SELECT item_id FROM quote_lines WHERE version_id = $1', [version.id]);
    const { partner, items } = await lockParties(client, form, { partnerId: quote.partner_id, itemIds: had.map((l) => l.item_id) });
    if (version.status !== 'draft') {
      await client.query(`UPDATE quote_versions SET status = 'draft', approved_by = NULL, approved_at = NULL WHERE id = $1`, [version.id]);
    }
    if (partner.id !== quote.partner_id) await client.query('UPDATE quotes SET partner_id = $2 WHERE id = $1', [quote.id, partner.id]);
    await client.query(
      `UPDATE quote_versions SET partner_name = $2, valid_until = $3::date, discount = $4, words = $5, supply = $6, tax = $7, total = $8, written_by = $9, rev = rev + 1 WHERE id = $1`,
      [version.id, partner.name, form.validUntil, form.discount, form.words, form.totals.supply, form.totals.tax, form.totals.total, args.req.user.id]);
    await client.query('DELETE FROM quote_lines WHERE version_id = $1', [version.id]);
    await insertLines(client, version.id, form, items);
  },
});

const askQuote = (pool, args) => onVersion(pool, 'ask', args, {
  denied: ONLY_SALES,
  from: ['draft'],
  wrong: '확인은 적는 중인 차수만 요청할 수 있습니다.',
  async work(client, version) {
    if (!needsApproval(version)) fail(409, `할인이 ${DISCOUNT_FREE}% 를 넘지 않아 확인이 필요 없습니다. 바로 보낸 것으로 기록할 수 있습니다.`);
    await freezeNames(client, version);
    await client.query(`UPDATE quote_versions SET status = 'asking', rev = rev + 1 WHERE id = $1`, [version.id]);
  },
});

const approveQuote = (pool, args) => onVersion(pool, 'approve', args, {
  can: canApproveQuote,
  denied: '확인은 영업팀 부서장만 할 수 있고, 자기가 만들었거나 마지막으로 고친 견적은 스스로 확인할 수 없습니다.',
  from: ['asking'],
  wrong: '확인을 기다리는 차수가 아닙니다.',
  work: (client, version) => client.query(
    `UPDATE quote_versions SET status = 'approved', approved_by = $2, approved_at = clock_timestamp(), rev = rev + 1 WHERE id = $1`,
    [version.id, args.req.user.id]).then(() => null),
});

const backQuote = (pool, args) => onVersion(pool, 'back', args, {
  can: canSendBackQuote,
  denied: '돌려보내는 것은 영업팀 부서장만 할 수 있습니다.',
  check: () => readText(args.values.reason, { name: '까닭', max: BACK_REASON_MAX }),
  from: ['asking'],
  wrong: '확인을 기다리는 차수가 아닙니다.',
  work: (client, version, reason) => client.query(
    `UPDATE quote_versions SET status = 'draft', back_reason = $2, rev = rev + 1 WHERE id = $1`, [version.id, reason]).then(() => null),
});

// 보낸 것으로 기록한다. 앱이 보내는 것이 아니다. 앞에 보낸 차수는 이때 새 차수로 바뀐다.
const sendQuote = (pool, args) => onVersion(pool, 'send', args, {
  denied: ONLY_SALES,
  async check(client, version) {
    const day = args.values.sent_on;
    if (!isDay(day)) fail(400, '보낸 날은 실제로 있는 날로 적어 주세요.');
    const today = await todayInSeoul(client);
    if (day < version.made_on || day > today) fail(400, `보낸 날은 이 차수를 만든 날(${version.made_on})부터 오늘(${today})까지 적을 수 있습니다.`);
    if (day > version.valid_until) fail(400, `보낸 날이 유효 날짜(${version.valid_until})보다 뒤입니다. 유효 날짜부터 고쳐 주세요.`);
    return day;
  },
  from: OPEN,
  wrong: '이미 보낸 차수입니다.',
  async work(client, version, day, { quote, versions }) {
    await refuseOrdered(client, versions, '다음 차수를 보낼');
    if (needsApproval(version) && version.status !== 'approved') {
      fail(409, `할인이 ${DISCOUNT_FREE}% 를 넘어 부서장의 확인이 있어야 보낼 수 있습니다. 지금 상태: ${QUOTE_STATUS[version.status]}.`);
    }
    await freezeNames(client, version);
    await client.query(`UPDATE quote_versions SET status = 'replaced' WHERE quote_id = $1 AND status = 'sent'`, [quote.id]);
    await client.query(`UPDATE quote_versions SET status = 'sent', sent_on = $2::date, sent_by = $3, rev = rev + 1 WHERE id = $1`, [version.id, day, args.req.user.id]);
  },
});

// 고쳐서 다시. 마지막에 보낸 차수를 그대로 옮겨 다음 차수를 적는 중으로 만든다. 앞의 것은 새 차수를 보낼 때까지 그대로 지금 견적이다.
const reviseQuote = (pool, args) => onVersion(pool, 'revise', args, {
  denied: ONLY_SALES,
  from: ['sent'],
  wrong: '마지막에 보낸 차수만 고쳐서 다시 만들 수 있습니다.',
  async work(client, version, _, { versions }) {
    await refuseOrdered(client, versions, '고쳐서 다시 만들');
    const open = versions.find(isOpenVersion);
    if (open) fail(409, `이미 ${open.ver}차를 적고 있습니다. 한 번에 한 차수만 적을 수 있습니다.`);
    const next = versions.at(-1).ver + 1;
    const { rows: [made] } = await client.query(
      `INSERT INTO quote_versions(quote_id, ver, partner_name, valid_until, discount, words, supply, tax, total, written_by)
       SELECT quote_id, $2, partner_name, valid_until, discount, words, supply, tax, total, $3 FROM quote_versions WHERE id = $1 RETURNING id`,
      [version.id, next, args.req.user.id]);
    await client.query(
      `INSERT INTO quote_lines(version_id, line_no, item_id, item_name, unit, qty, list_price, unit_price, amount)
       SELECT $2, line_no, item_id, item_name, unit, qty, list_price, unit_price, amount FROM quote_lines WHERE version_id = $1 ORDER BY line_no`, [version.id, made.id]);
    return next;
  },
});

// ── 주문으로 옮기기 (68편) ──────────────────────────
// 직원이 적은 칸. 틀리면 400. 아직 보내지 않은 차수는 보낸 날이 없어 오늘까지인지만 보고, 상태는 뒤에서 409 로 막는다.
function readAgreed(values, version, today) {
  const { agreed_on: on, agreed_how: how, agreed_note: note } = values;
  if (!isDay(on)) fail(400, '거래처가 고른 날은 실제로 있는 날로 적어 주세요.');
  if (on > today || (version.sent_on !== null && on < version.sent_on)) {
    fail(400, `거래처가 고른 날은 ${version.sent_on === null ? '' : `보낸 날(${version.sent_on})부터 `}오늘(${today})까지 적을 수 있습니다.`);
  }
  if (!Object.hasOwn(AGREED_HOW, how)) fail(400, '거래처가 골랐다는 것을 어떻게 알았는지 골라 주세요.');
  return { versionId: version.id, on, how, note: note.trim() === '' ? null : readText(note, { name: '메모', max: AGREED_NOTE_MAX }) };
}

// 보낸 차수 하나를 그대로 주문으로 만들고 주문의 번호를 돌려준다. 이미 살아 있는 주문이 있으면 새로 만들지 않고 그 번호다.
// 값은 모두 견적에 저장된 것이고 화면에서 받지 않는다. 보낸 차수의 내용은 바뀌지 않으므로 rev 를 묻지 않는다.
export async function orderQuote(pool, { quoteId, values, req }) {
  return withTransaction(pool, async (client) => {
    const { quote, versions, version } = await lockVersion(client, { quoteId, values, req }, { can: canManageOrders, denied: '주문은 영업팀만 만들 수 있습니다.' });
    const today = await todayInSeoul(client);
    const agreed = readAgreed(values, version, today);
    // 두 번 눌렀거나 다른 사람이 먼저 만들었다. 그사이 유효 날짜가 지났어도 오류가 아니라서 canOrder 보다 먼저 본다.
    const live = await liveOrderOf(client, [version.id]);
    if (live) return live.id;
    const { ok, reason } = canOrder(version, { today, agreedOn: agreed.on });
    if (!ok) fail(409, `${noOrderText(reason, versions)}.`);

    const { rows } = await client.query('SELECT item_id, qty, unit_price::float8 AS unit_price FROM quote_lines WHERE version_id = $1 ORDER BY line_no', [version.id]);
    const lines = rows.map((l) => ({ itemId: l.item_id, qty: l.qty, unitPrice: l.unit_price }));
    if (lines.reduce((sum, l) => sum + l.qty * l.unitPrice, 0) !== version.supply) fail(409, '주문 금액의 합이 견적의 공급가와 달라 주문을 만들지 않았습니다.');
    let id;
    try {
      id = await addOrder(client, { partnerId: quote.partner_id, onDay: today, lines, actorId: req.user.id, submitKey: crypto.randomUUID(), agreed });
    } catch (e) {
      // 적은 칸이 틀린 것이 아니라 거래처의 지금 상태(그사이 공급처로 바뀜) 때문이다.
      if (e instanceof OrderError && e.status === 400) fail(409, e.message);
      throw e;
    }
    await record(client, req, {
      action: 'order.create', resourceType: 'sales_order', resourceId: id, detail: { partner_id: Number(quote.partner_id), lines: lines.length, quote_version_id: Number(version.id) },
    });
    return id;
  });
}

// 주소의 이름 → 하는 일
export const QUOTE_ACTS = { ask: askQuote, approve: approveQuote, back: backQuote, send: sendQuote, revise: reviseQuote };
