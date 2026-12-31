// 거래처에 약속한 값 (77편): partner_prices 를 읽고 쓰는 일은 이 파일에만 둔다 (연습 자료를 넣는 sample-deals.js 만 빼고).
// 견적과 주문의 단가 칸에 무엇이 들어갈지는 choosePrice 하나가 정한다: 약속한 값 → 가격표. 사람이 적은 값은 fillRows 가 건드리지 않는다.
// 넣은 약속은 고치지 않는다. 한 번 그만 쓸 수만 있다(DB 트리거). 값, 메모, 까닭은 기록(audit_events)에 넣지 않는다. 업무 오류는 TaskError 다.
// 잠그는 순서는 거래처 → 품목이다(견적, 주문과 같다). 날짜는 한국 날짜, 'YYYY-MM-DD' 글자다.
import { isDay } from './approval-delegation.js';
import { record } from './audit.js';
import { daysUntil } from './contracts.js';
import { currentPrices } from './costs.js';
import { readTx, withTransaction } from './db.js';
import { PRICE_MAX } from './orders.js';
import { canSeePrice, canSetPrice } from './policy.js';
import { toQty, todayInSeoul } from './stock.js';
import { TaskError, readText } from './tasks.js';

export const DEAL_DAYS = 366;   // 끝나는 날은 시작하는 날에서 이만큼 뒤까지. migrations/077 의 CHECK 와 같은 숫자
export const NOTE_MAX = 200;
export const REASON_MAX = 200;
export const SOON_DAYS = 30;    // 끝나는 날이 이만큼 안이면 며칠 남았는지 보인다

const fail = (status, message) => { throw new TaskError(status, message); };
const toId = (v) => (/^\d{1,15}$/.test(String(v)) ? String(BigInt(v)) : null);
const won = (n) => `${n.toLocaleString('ko-KR')}원`;

// ── 규칙 ─────────────────────────────────────
// 아래 셋은 DB 도 시계도 쓰지 않는다.
export function dealState({ starts_on: startsOn, ends_on: endsOn, stopped }, today) {
  if (stopped) return 'stopped';
  if (today < startsOn) return 'later';
  return today > endsOn ? 'ended' : 'now';
}

// 그날 쓸 값 하나. deals 는 한 거래처·한 품목의 약속, listPrice 는 가격표의 값(없으면 null)이다.
export function choosePrice({ listPrice, deals }, day) {
  const deal = deals.find((d) => dealState(d, day) === 'now') ?? null;   // 기간이 겹치지 않으므로 많아야 하나다
  if (deal) return { price: deal.price, from: 'deal', deal };
  return { price: listPrice ?? null, from: (listPrice ?? null) === null ? 'none' : 'list', deal: null };
}

// 화면의 단가 칸들 [{ item, price, ... }] 에 어디서 온 값인지(from)와 지금 약속한 값(deal)을 붙인다. fill 이면 빈 칸을 채운다.
// 거래처를 고르지 않았으면 채우지 않는다. 가격표 값을 먼저 채우면 거래처를 고른 뒤에도 그 값이 '적은 값' 으로 남는다.
export function fillRows(rows, book, { fill }) {
  return rows.map((row) => {
    const chosen = book.choose(row.item);
    const typed = row.price.trim() !== '';
    if (typed || !fill || !book.partnerId || chosen.price === null) return { ...row, from: typed ? 'typed' : 'none', deal: chosen.deal };
    return { ...row, price: String(chosen.price), from: chosen.from, deal: chosen.deal };
  });
}

// ── 읽기 ─────────────────────────────────────
const DEALS = `SELECT d.id, d.partner_id, d.item_id, d.price::float8 AS price, to_char(d.starts_on, 'YYYY-MM-DD') AS starts_on, to_char(d.ends_on, 'YYYY-MM-DD') AS ends_on,
    d.stopped_at IS NOT NULL AS stopped, d.note, d.created_at, d.stopped_at, d.stop_reason,
    p.name AS partner_name, i.code, i.name AS item_name, i.unit, u.display_name AS creator, s.display_name AS stopper
  FROM partner_prices d JOIN partners p ON p.id = d.partner_id JOIN items i ON i.id = d.item_id
  JOIN users u ON u.id = d.created_by LEFT JOIN users s ON s.id = d.stopped_by`;

// 한 거래처의 오늘 값들. choose(품목 번호) 는 choosePrice 의 답이다. 견적과 주문의 화면이 이것을 쓴다.
// 거래처를 고르지 않았으면 partnerId 가 null 이다. 판매가를 볼 수 없는 사람에게는 약속한 값도 읽지 않는다.
export async function priceBook(pool, user, partnerId) {
  const id = toId(partnerId);
  const [prices, today, { rows }] = await Promise.all([
    currentPrices(pool, user), todayInSeoul(pool),
    id === null || !canSeePrice(user) ? { rows: [] } : pool.query(`${DEALS} WHERE d.partner_id = $1 AND d.stopped_at IS NULL`, [id])]);
  return {
    partnerId: id, today, prices,
    choose: (itemId) => choosePrice({ listPrice: prices.get(itemId) ?? null, deals: rows.filter((d) => d.item_id === itemId) }, today),
  };
}

// 목록: { today, deals }. 지금 쓰는 것과 앞으로 시작할 것을 끝나는 날이 이른 것부터. all 이면 그 뒤에 끝난 것과 그만 쓴 것을 늦은 것부터.
// 줄마다 state 와 days_left, 가격표의 지금 값(list_price, 없으면 null)이 있다. 볼 수 있는 사람인지는 부르기 전에 canSeePrice 로 본다.
export async function listDeals(pool, user, { all = false } = {}) {
  return readTx(pool, async (db) => {
    const today = await todayInSeoul(db);
    const prices = await currentPrices(db, user);
    const { rows } = await db.query(`${DEALS} ORDER BY d.ends_on, d.id`);
    const deals = rows.map((d) => ({ ...d, state: dealState(d, today), days_left: daysUntil(d.ends_on, today), list_price: prices.get(d.item_id) ?? null }));
    const isLive = (d) => ['now', 'later'].includes(d.state);
    return { today, deals: [...deals.filter(isLive), ...(all ? deals.filter((d) => !isLive(d)).reverse() : [])] };
  });
}

// ── 쓰기 ─────────────────────────────────────
// 약속을 넣고 번호를 돌려준다. 거래처 줄을 잠그므로 한 거래처의 약속은 차례로 들어간다.
// 배제 제약만 두면 동시에 넣은 둘이 서로를 기다리다 DB 가 하나를 오류(40P01)로 끊을 수 있다.
export async function createDeal(pool, { values, req }) {
  if (!canSetPrice(req.user)) fail(403, '약속한 값은 영업팀만 넣을 수 있습니다.');
  const [partnerId, itemId] = [toId(values.partner), toId(values.item)];
  if (partnerId === null) fail(400, '거래처를 골라 주세요.');
  if (itemId === null) fail(400, '품목을 골라 주세요.');
  const price = toQty(values.price);
  if (!(price >= 1 && price <= PRICE_MAX)) fail(400, `단가는 1원부터 ${won(PRICE_MAX)} 사이의 정수를 쉼표 없이 적어 주세요.`);
  const { starts_on: startsOn, ends_on: endsOn } = values;
  if (!isDay(startsOn)) fail(400, '시작하는 날은 실제로 있는 날로 적어 주세요.');
  if (!isDay(endsOn)) fail(400, '끝나는 날은 꼭, 실제로 있는 날로 적어 주세요.');
  const days = daysUntil(endsOn, startsOn);
  if (days < 0 || days > DEAL_DAYS) fail(400, `끝나는 날은 시작하는 날(${startsOn})부터 ${DEAL_DAYS}일 뒤까지로 적어 주세요.`);
  const note = readText(values.note, { name: '메모', max: NOTE_MAX });

  try {
    return await withTransaction(pool, async (client) => {
      const { rows: [partner] } = await client.query('SELECT name, kind, stopped_at FROM partners WHERE id = $1 FOR NO KEY UPDATE', [partnerId]);
      if (!partner) fail(400, '거래처를 골라 주세요.');
      if (partner.kind === 'supplier') fail(400, '공급처에는 파는 값을 약속할 수 없습니다. 고객인 거래처를 골라 주세요.');
      const { rows: [item] } = await client.query('SELECT name, stopped_at FROM items WHERE id = $1 FOR SHARE', [itemId]);
      if (!item) fail(400, '품목을 골라 주세요.');
      if (partner.stopped_at !== null) fail(409, `사용 중지한 거래처입니다: ${partner.name}`);
      if (item.stopped_at !== null) fail(409, `사용 중지한 품목입니다: ${item.name}`);
      const { rows: [other] } = await client.query(
        `${DEALS} WHERE d.partner_id = $1 AND d.item_id = $2 AND d.stopped_at IS NULL AND d.starts_on <= $4::date AND d.ends_on >= $3::date ORDER BY d.starts_on LIMIT 1`,
        [partnerId, itemId, startsOn, endsOn]);
      if (other) fail(409, `기간이 겹치는 약속이 이미 있습니다: ${other.starts_on}부터 ${other.ends_on}까지 ${won(other.price)}. 그것이 틀렸으면 ‘그만 씀’ 을 한 다음 넣어 주세요.`);
      const { rows: [{ id }] } = await client.query(
        `INSERT INTO partner_prices(partner_id, item_id, price, starts_on, ends_on, note, created_by) VALUES ($1, $2, $3, $4::date, $5::date, $6, $7) RETURNING id`,
        [partnerId, itemId, price, startsOn, endsOn, note, req.user.id]);
      await record(client, req, { action: 'deal.create', resourceType: 'partner_price', resourceId: id, detail: { partner_id: Number(partnerId), item_id: Number(itemId) } });
      return id;
    });
  } catch (e) {
    if (e.code === '23P01') fail(409, '기간이 겹치는 약속이 이미 있습니다. 목록에서 확인해 주세요.');   // 이 함수를 거치지 않고 들어온 것과 부딪혔다
    throw e;
  }
}

// 그만 쓴다. 차례대로: 없으면 404, 이미 그만 썼으면 409, 할 수 없는 사람이면 403, 까닭이 틀리면 400.
// 끝난 약속도 된다. 지난 기간을 잘못 적었으면 그만 써야 같은 기간으로 다시 넣을 수 있다.
export async function stopDeal(pool, { id, values, req }) {
  await withTransaction(pool, async (client) => {
    const { rows: [deal] } = toId(id) === null ? { rows: [] }
      : await client.query('SELECT id, partner_id, item_id, stopped_at FROM partner_prices WHERE id = $1 FOR UPDATE', [id]);
    if (!deal) fail(404, '없는 약속입니다.');
    if (deal.stopped_at !== null) fail(409, '이미 그만 쓰기로 한 약속입니다.');
    if (!canSetPrice(req.user)) fail(403, '약속한 값은 영업팀만 그만 쓸 수 있습니다.');
    const reason = readText(values.reason, { name: '까닭', max: REASON_MAX });
    await client.query('UPDATE partner_prices SET stopped_at = clock_timestamp(), stopped_by = $2, stop_reason = $3 WHERE id = $1', [deal.id, req.user.id, reason]);
    await record(client, req, { action: 'deal.stop', resourceType: 'partner_price', resourceId: deal.id, detail: { partner_id: Number(deal.partner_id), item_id: Number(deal.item_id) } });
  });
}
