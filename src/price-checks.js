// 값 비교 (92편): price_checks, price_quotes, price_check_events 를 읽고 바꾸는 일은 이 파일에만 둔다 (연습 자료를 넣는 sample-prices.js 만 빼고).
// 총액은 quoteTotal, 순서는 rankQuotes 하나가 정한다. 화면과 고르는 저장이 같이 쓴다.
// 모르는 배송비를 0원으로 치지 않고, 부가세를 짐작해서 더하지 않는다. 고르는 것은 사람이고, 앱은 주문하지 않는다.
// 누가 보고 누를 수 있는지는 policy.js 가 정한다. 기록(audit_events)에 파는 곳과 금액은 넣지 않는다. 업무 오류는 TaskError 다.
// 잠그는 순서는 늘 비교 → 사용자다. 날은 한국 날짜, 'YYYY-MM-DD' 글자다. 시각은 DB 시계다.
import { isDay } from './approval-delegation.js';
import { addDays } from './attendance.js';
import { record } from './audit.js';
import { readTx, withTransaction } from './db.js';
import { employed } from './employed.js';
import { isKey } from './orders.js';
import { canReadPriceCheck, canSeeAllPriceChecks, isPriceCheckOwner } from './policy.js';
import { TaskError, readText } from './tasks.js';

export const TITLE_MAX = 60;
export const SPEC_MAX = 60;
export const QTY_MAX = 10_000;
export const NEED_DAYS = 180;      // 필요한 날은 오늘부터 이만큼 뒤까지
export const VENDOR_MAX = 40;
export const PRICE_MAX = 100_000_000;            // 단가와 배송비
export const VAT_MAX = 1_000_000_000_000;
export const QUOTES_MAX = 10;
export const REASON_MAX = 200;
export const VAT_MODES = { included: '단가에 들어 있음', extra: '따로 붙음' };

// fresh 면 화면을 새 submit_key 로 다시 그린다. hidden 이면 있지만 볼 수 없는 것이다.
const fail = (status, message, more = {}) => { throw Object.assign(new TaskError(status, message), more); };
const isId = (v) => /^\d{1,15}$/.test(String(v));
export const won = (n) => `${Number(n).toLocaleString('ko-KR')}원`;

// ── 규칙 (DB 도 시계도 쓰지 않는다) ─────────────────────
// 총액(원). 배송비를 모르면 null 이다. 금액은 모두 정수이고, 가장 커도 정수로 정확히 셀 수 있는 크기다.
export function quoteTotal(quote, qty) {
  if (quote.shipping === null) return null;
  if (quote.vat_mode === 'extra' && quote.vat === null) return null;
  return quote.unit_price * qty + quote.shipping + (quote.vat_mode === 'extra' ? quote.vat : 0);
}

// 모르는 것(null)은 아는 것 뒤. 둘 다 모르면 같다.
const nullLast = (a, b) => (a === b ? 0 : a === null ? 1 : b === null ? -1 : a < b ? -1 : 1);

// 늘어놓는 순서: 총액이 작은 것 → 도착이 빠른 것 → 먼저 넣은 것. 늦는 것도 빼지 않는다.
// on_time 은 필요한 날까지 오면 true, 늦으면 false, 도착하는 날을 모르면 null.
export function rankQuotes(quotes, { qty, need_on: needOn }) {
  return quotes
    .map((q) => ({ id: q.id, arrives: q.arrives_on, total: quoteTotal(q, qty) }))
    .sort((a, b) => nullLast(a.total, b.total) || nullLast(a.arrives, b.arrives) || Number(a.id) - Number(b.id))
    .map(({ id, arrives, total }) => ({ id, total, on_time: arrives === null ? null : arrives <= needOn }));
}

// 화면의 줄. 순서는 rankQuotes 그대로이고, 제일 싼 표시는 총액을 아는 것 가운데서만 붙인다. 같은 값이면 모두 붙는다.
export function quoteRows(quotes, check) {
  const byId = new Map(quotes.map((q) => [q.id, q]));
  const rows = rankQuotes(quotes, check).map((r, i) => ({ ...byId.get(r.id), ...r, rank: i + 1 }));
  const known = rows.filter((r) => r.total !== null);
  const lowUnit = Math.min(...known.map((r) => r.unit_price));
  const lowTotal = Math.min(...known.map((r) => r.total));
  return rows.map((r) => ({
    ...r,
    lowUnit: r.total !== null && r.unit_price === lowUnit,
    lowTotal: r.total !== null && r.total === lowTotal,
    lateDays: r.on_time === false ? (Date.parse(r.arrives_on) - Date.parse(check.need_on)) / 86_400_000 : 0,
  }));
}

const shippingText = (n) => (n === null ? '모름' : n === 0 ? '무료' : won(n));
const quoteText = (q) => `${q.vendor} · 단가 ${won(q.unit_price)} · 배송비 ${shippingText(q.shipping)} · 부가세 ${q.vat_mode === 'extra' ? `따로 ${won(q.vat)}` : '들어 있음'} · 도착 ${q.arrives_on ?? '모름'} · ${q.seen_on}에 받음`;

// ── 읽기 ─────────────────────────────────────
// 오늘과 1년 전 (언제 받은 값인지의 처음)
const clock = async (db) => (await db.query(
  `SELECT to_char(d, 'YYYY-MM-DD') AS today, to_char(d - interval '1 year', 'YYYY-MM-DD') AS "yearAgo" FROM (SELECT (clock_timestamp() AT TIME ZONE 'Asia/Seoul')::date AS d) x`)).rows[0];

const CHECKS = `
  SELECT c.id, c.title, c.spec, c.qty, to_char(c.need_on, 'YYYY-MM-DD') AS need_on, c.status, c.picked_id::int AS picked_id, c.pick_reason, c.rev,
         c.created_by::int AS created_by, c.created_at, u.display_name AS owner_name, u.title AS owner_title, u.status = 'left' AS owner_left
    FROM price_checks c JOIN users u ON u.id = c.created_by`;
// 돈은 float8 로 읽어 숫자로 받는다. 이 표의 금액은 모두 2^53 보다 작은 정수라 그대로다.
const QUOTES = `
  SELECT q.id::int AS id, q.vendor, q.unit_price::float8 AS unit_price, q.shipping::float8 AS shipping, q.vat_mode, q.vat::float8 AS vat,
         to_char(q.arrives_on, 'YYYY-MM-DD') AS arrives_on, to_char(q.seen_on, 'YYYY-MM-DD') AS seen_on
    FROM price_quotes q`;
const quotesOf = async (db, id) => (await db.query(`${QUOTES} WHERE q.check_id = $1 ORDER BY q.id`, [id])).rows;

// 내가 만든 것. 경영지원팀에게는 모두. 최근 것부터.
export async function listPriceChecks(pool, user) {
  return readTx(pool, async (db) => {
    const { rows } = await db.query(
      `SELECT x.*, (SELECT count(*)::int FROM price_quotes q WHERE q.check_id = x.id) AS quotes, (SELECT q.vendor FROM price_quotes q WHERE q.id = x.picked_id) AS picked_vendor
         FROM (${CHECKS}) x WHERE $1::boolean OR x.created_by = $2 ORDER BY x.id DESC`, [canSeeAllPriceChecks(user), user.id]);
    return { ...await clock(db), checks: rows };
  });
}

export const newDays = async (db) => {
  const { today } = await clock(db);
  return { first: today, last: addDays(today, NEED_DAYS) };
};

// 하나와 견적, 이력. 없거나 볼 수 없으면 found 가 null 이고, 있는데 볼 수 없으면 hidden 이 true 다.
export async function loadPriceCheck(pool, user, id) {
  if (!isId(id)) return { found: null, hidden: false };
  return readTx(pool, async (db) => {
    const { rows: [check] } = await db.query(`${CHECKS} WHERE c.id = $1`, [id]);
    if (!check || !canReadPriceCheck(user, check)) return { found: null, hidden: Boolean(check) };
    const { rows: events } = await db.query(
      `SELECT e.kind, e.note, e.created_at, a.display_name AS actor, a.title AS actor_title
         FROM price_check_events e JOIN users a ON a.id = e.actor_id WHERE e.check_id = $1 ORDER BY e.id`, [id]);
    return { found: { ...await clock(db), check, quotes: await quotesOf(db, id), events }, hidden: false };
  });
}

// ── 쓰기 ─────────────────────────────────────
// 저장이 끝날 때까지 퇴사나 부서 이동과 섞이지 않게 내 줄을 잠그고 다시 읽는다. 재직 중이 아니면 undefined.
async function lockMe(client, req) {
  await client.query('SELECT 1 FROM users WHERE id = $1 FOR SHARE', [req.user.id]);
  return (await client.query(
    `SELECT u.id::int AS id, d.name AS "departmentName" FROM users u JOIN departments d ON d.id = u.department_id WHERE u.id = $1 AND ${employed('u')}`, [req.user.id])).rows[0];
}

const addEvent = (client, { checkId, kind, note = null, actorId }) => client.query(
  'INSERT INTO price_check_events(check_id, kind, note, actor_id, created_at) VALUES ($1, $2, $3, $4, clock_timestamp())', [checkId, kind, note, actorId]);

function readNumber(raw, { name, min, max, unit }) {
  const text = raw.trim();
  const n = /^\d{1,13}$/.test(text) ? Number(text) : -1;
  if (n < min || n > max) fail(400, `‘${name}’ 칸은 ${min.toLocaleString('ko-KR')}${unit}부터 ${max.toLocaleString('ko-KR')}${unit}까지의 숫자로 적어 주세요. 쉼표 없이 적습니다.`);
  return n;
}

// 비교를 만들고 id 를 돌려준다. 같은 사람이 같은 submit_key 를 또 보내면 다른 것은 보지 않고 처음 저장한 것의 id 다.
export async function createPriceCheck(pool, { values, req }) {
  const saved = async () => {
    const { rows: [found] } = await pool.query('SELECT id, created_by::int AS created_by FROM price_checks WHERE submit_key = $1', [values.submit_key]);
    if (!found) return null;
    return found.created_by === Number(req.user.id) ? found.id : fail(409, '이 화면의 확인 값은 이미 쓰였습니다. 내용을 확인하고 다시 눌러 주세요.', { fresh: true });
  };
  if (!isKey(values.submit_key)) fail(400, '화면의 확인 값이 없습니다. 내용을 확인하고 다시 눌러 주세요.', { fresh: true });
  const before = await saved();
  if (before !== null) return before;
  const title = readText(values.title, { name: '무엇', max: TITLE_MAX });
  const spec = readText(values.spec, { name: '규격', max: SPEC_MAX });
  const qty = readNumber(values.qty, { name: '몇 개', min: 1, max: QTY_MAX, unit: '개' });
  if (!isDay(values.need_on)) fail(400, '필요한 날은 실제로 있는 날로 적어 주세요.');

  try {
    return await withTransaction(pool, async (client) => {
      const me = await lockMe(client, req);
      if (!me) fail(403, '재직 중인 사람만 만들 수 있습니다.');   // 로그인을 확인한 뒤에 퇴사 처리됐다
      const { first, last } = await newDays(client);
      if (values.need_on < first || values.need_on > last) fail(400, `필요한 날은 오늘(${first})부터 ${last}까지로 적어 주세요.`);
      const { rows: [{ id }] } = await client.query(
        `INSERT INTO price_checks(title, spec, qty, need_on, created_by, created_at, submit_key)
         VALUES ($1, $2, $3, $4::date, $5, clock_timestamp(), $6) RETURNING id`, [title, spec, qty, values.need_on, me.id, values.submit_key]);
      await addEvent(client, { checkId: id, kind: 'create', actorId: me.id });
      await record(client, req, { action: 'price_check.create', resourceType: 'price_check', resourceId: id });
      return id;
    });
  } catch (e) {
    // 같은 키가 동시에 왔다. UNIQUE 가 하나만 받았다.
    if (e.code === '23505' && e.constraint === 'price_checks_submit_key_key') return saved();
    throw e;
  }
}

// 견적의 칸을 읽는다. 비운 배송비와 도착하는 날은 모름(null)이다. 비운 부가세는 짐작하지 않고 거절한다.
function readQuote(values, { quotes, quote, today, yearAgo }) {
  const vendor = readText(values.vendor, { name: '파는 곳', max: VENDOR_MAX });
  if (quotes.some((q) => q.vendor === vendor && q.id !== quote?.id)) fail(400, `‘${vendor}’ 에서 받은 값이 이미 있습니다. 그 줄을 고쳐 주세요.`);
  const unitPrice = readNumber(values.unit_price, { name: '단가', min: 1, max: PRICE_MAX, unit: '원' });
  const shipping = values.shipping.trim() === '' ? null : readNumber(values.shipping, { name: '배송비', min: 0, max: PRICE_MAX, unit: '원' });
  if (!Object.hasOwn(VAT_MODES, values.vat_mode)) fail(400, '부가세가 단가에 들어 있는지 따로 붙는지 골라 주세요.');
  const vatText = values.vat.trim();
  if (values.vat_mode === 'extra' && vatText === '') fail(400, '부가세가 따로 붙으면 견적에 적힌 세액을 적어 주세요. 앱이 짐작해서 더하지 않습니다.');
  if (values.vat_mode === 'included' && vatText !== '') fail(400, '부가세가 단가에 들어 있으면 ‘따로 붙는 세액’ 칸을 비워 주세요. 따로 붙으면 ‘따로 붙음’ 을 골라 주세요.');
  const vat = values.vat_mode === 'extra' ? readNumber(vatText, { name: '따로 붙는 세액', min: 0, max: VAT_MAX, unit: '원' }) : null;
  const seenOn = values.seen_on;
  if (!isDay(seenOn) || seenOn < yearAgo || seenOn > today) fail(400, `언제 받은 값인지는 ${yearAgo}부터 오늘(${today})까지로 적어 주세요.`);
  const arrivesOn = values.arrives_on.trim() === '' ? null : values.arrives_on;
  if (arrivesOn !== null && !isDay(arrivesOn)) fail(400, '도착하는 날은 실제로 있는 날로 적어 주세요. 모르면 비워 주세요.');
  if (arrivesOn !== null && arrivesOn < seenOn) fail(400, '도착하는 날은 값을 받은 날보다 앞설 수 없습니다.');
  return [vendor, unitPrice, shipping, values.vat_mode, vat, arrivesOn, seenOn];
}

const STATUS_WHY = {
  picked: '이미 고른 비교입니다. 아무것도 바꿀 수 없습니다.',
  cancelled: '그만둔 비교입니다. 아무것도 바꿀 수 없습니다.',
};
const over = ({ check }) => STATUS_WHY[check.status] ?? '';

// 하는 일마다: 지금 상태에서 왜 안 되는지(whyNot. 되면 ''. 아니면 409)와 하는 일(work). 모두 만든 사람만 한다(아니면 403).
// c 는 { check, quotes, quote, today, yearAgo }. 모두 비교의 줄을 잠근 다음에 읽은 것이다. work 는 이력에 남길 글이나 null 을 돌려준다.
export const ACTIONS = {
  quotes: {
    event: 'quote', adds: true,
    whyNot: (c) => over(c) || (c.quotes.length >= QUOTES_MAX ? `받은 값은 비교 하나에 ${QUOTES_MAX}개까지입니다.` : ''),
    async work(client, c, values) {
      const fields = readQuote(values, c);
      await client.query(
        `INSERT INTO price_quotes(check_id, vendor, unit_price, shipping, vat_mode, vat, arrives_on, seen_on, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7::date, $8::date, clock_timestamp())`, [c.check.id, ...fields]);
      return fields[0];
    },
  },
  edit: {
    event: 'edit', ofQuote: true, whyNot: over,
    async work(client, c, values) {
      await client.query(
        `UPDATE price_quotes SET vendor = $2, unit_price = $3, shipping = $4, vat_mode = $5, vat = $6, arrives_on = $7::date, seen_on = $8::date WHERE id = $1`,
        [c.quote.id, ...readQuote(values, c)]);
      return quoteText(c.quote);
    },
  },
  remove: {
    event: 'remove', ofQuote: true, whyNot: over,
    async work(client, { quote }) {
      await client.query('DELETE FROM price_quotes WHERE id = $1', [quote.id]);
      return quoteText(quote);
    },
  },
  pick: {
    event: 'pick',
    whyNot: (c) => over(c) || (c.quote && quoteTotal(c.quote, c.check.qty) === null ? '총액을 모르는 것은 고를 수 없습니다. 배송비를 물어보고 그 줄을 고친 다음에 골라 주세요.' : ''),
    async work(client, { check, quote }, values) {
      if (!quote) fail(400, '이 비교에 있는 견적 가운데 하나를 골라 주세요.');
      const reason = readText(values.reason, { name: '까닭', max: REASON_MAX });
      await client.query(`UPDATE price_checks SET status = 'picked', picked_id = $2, pick_reason = $3 WHERE id = $1`, [check.id, quote.id, reason]);
      return null;
    },
  },
  cancel: {
    event: 'cancel', whyNot: over,
    async work(client, { check }) {
      await client.query(`UPDATE price_checks SET status = 'cancelled' WHERE id = $1`, [check.id]);
      return null;
    },
  },
};
// 화면에 칸을 보일까. 저장할 때와 같은 조건이다.
export const canDo = (kind, user, c) => ACTIONS[kind].whyNot(c) === '' && isPriceCheckOwner(user, c.check);

// 이 화면을 연 뒤에 견적을 더하기만 했는가. 더하기끼리는 서로 막지 않는다.
// rev 는 이력이 한 줄 늘 때마다 1 씩 늘므로, 그 차이만큼의 마지막 이력이 모두 'quote' 인지 본다.
async function onlyAdded(client, check, rev) {
  const seen = /^\d{1,9}$/.test(rev) ? Number(rev) : 0;
  if (seen < 1 || seen >= check.rev) return false;
  return (await client.query(
    `SELECT bool_and(x.kind = 'quote') AS ok FROM (SELECT kind FROM price_check_events WHERE check_id = $1 ORDER BY id DESC LIMIT $2) x`, [check.id, check.rev - seen])).rows[0].ok;
}

// 비교 하나에 ACTIONS 의 일을 한다. 줄을 잠그고 나서 읽으므로, 동시에 와도 뒤에 온 것은 앞의 결과를 보고 거절된다.
// 차례대로: 볼 수 없으면 404, 지금 상태에서 안 되면 409, 만든 사람이 아니면 403, 옛 화면이면 409, 적은 것이 틀리면 400.
export async function changePriceCheck(pool, { id, kind, quoteId = null, values, req }) {
  const action = ACTIONS[kind];
  const stale = () => fail(409, '저장하지 않았습니다. 이 화면을 연 뒤에 바뀐 것이 있습니다. 지금 상태와 이력을 확인하고 다시 눌러 주세요.');
  await withTransaction(pool, async (client) => {
    const { rowCount } = isId(id) ? await client.query('SELECT 1 FROM price_checks WHERE id = $1 FOR UPDATE', [id]) : { rowCount: 0 };
    if (rowCount === 0) fail(404, '없는 비교입니다.');
    const me = await lockMe(client, req);
    const { rows: [check] } = await client.query(`${CHECKS} WHERE c.id = $1`, [id]);
    if (!me || !canReadPriceCheck(me, check)) fail(404, '없는 비교입니다.', { hidden: true });
    const quotes = await quotesOf(client, id);
    const isFresh = values.rev === String(check.rev);
    const wanted = kind === 'pick' ? values.quote_id : quoteId;
    const quote = isId(wanted) ? quotes.find((q) => q.id === Number(wanted)) ?? null : null;
    const c = { check, quotes, quote, ...await clock(client) };
    const why = action.whyNot(c);
    if (why) fail(409, why);
    if (action.ofQuote && !quote) {
      if (isPriceCheckOwner(me, check) && !isFresh) stale();   // 옛 화면이면 그사이에 뺀 줄일 수 있다
      fail(404, '없는 견적입니다.');
    }
    if (!isPriceCheckOwner(me, check)) fail(403, '만든 사람만 할 수 있습니다.');
    if (!isFresh && !(action.adds && await onlyAdded(client, check, values.rev))) stale();
    await client.query('UPDATE price_checks SET rev = rev + 1 WHERE id = $1', [id]);   // 고르거나 그만두면 더 바꿀 수 없으므로 하는 일보다 먼저 올린다
    const note = await action.work(client, c, values);
    await addEvent(client, { checkId: check.id, kind: action.event, note, actorId: me.id });
    await record(client, req, { action: 'price_check.event', resourceType: 'price_check', resourceId: check.id, detail: { kind: action.event } });
  });
}
