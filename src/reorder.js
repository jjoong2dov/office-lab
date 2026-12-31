// 다시 주문할 것 (79편). 지금 재고에 오는 중인 수량을 더하고도 모자란 것만 다시 주문할 것이다.
// 오는 중인 수량을 세는 countIncoming 과 나누는 reorderState 는 DB 도 시계도 쓰지 않는다. 화면과 메뉴의 숫자, 재고 화면이 같은 함수를 쓴다.
// 아무것도 저장하지 않는다. 볼 때마다 재고 기록과 발주에서 다시 센다.
import { listItems } from './items.js';
import { countInto } from './menu-counts.js';
import { canSeeReorder } from './policy.js';
import { openPurchasesByItem, pendingRequestsByItem } from './purchase.js';
import { todayInSeoul, totalOf } from './stock.js';

// 오는 중인 수량. orders 는 한 품목의 [{ remaining, ordered_on }], 날짜는 'YYYY-MM-DD' 글자다.
// 지금은 언제 주문했든 모두 더한다. today 는 아직 쓰지 않는다.
export function countIncoming(orders, today) {
  return orders.reduce((sum, o) => sum + o.remaining, 0);
}

// { state, qty }. enough 는 부족하지 않음(기준이 없는 것도), wait 는 오는 중을 더하면 기준을 넘음, order 는 더해도 기준 이하.
// qty 는 주문할 수량이고, order 이면서 채울 수량이 있을 때만 수다.
export function reorderState({ stock, low_at: lowAt, fill_to: fillTo, incoming }) {
  if (lowAt === null || stock > lowAt) return { state: 'enough', qty: null };
  const coming = stock + incoming;
  if (coming > lowAt) return { state: 'wait', qty: null };
  return { state: 'order', qty: fillTo === null ? null : fillTo - coming };
}

// 부족한 품목마다 { id, code, name, unit, low_at, fill_to, stock, incoming, state, qty, orders }. 코드 순서이고, 사용 중지한 품목은 없다.
// orders 는 안 온 것이 남은 발주이고 오래된 것부터다.
export async function listReorder(db, today) {
  const items = await listItems(db);
  const open = await openPurchasesByItem(db);
  return items.filter((i) => i.stopped_at === null).map((i) => {
    const orders = open.get(i.id) ?? [];
    const stock = totalOf(i);
    const incoming = countIncoming(orders, today);
    return { ...i, stock, incoming, orders, ...reorderState({ ...i, stock, incoming }) };
  }).filter((i) => i.state !== 'enough');
}

// 화면에 보일 것: 위의 목록에 결재 중인 발주 요청 { count, qty } 을 붙인다. 없으면 null. 오는 중에는 더하지 않는다.
export async function listWithPending(db, today) {
  const items = await listReorder(db, today);
  const pending = await pendingRequestsByItem(db);
  return items.map((i) => ({ ...i, pending: pending.get(i.id) ?? null }));
}

// 메뉴의 숫자: 다시 주문할 품목의 수. 볼 수 있는 사람만 센다.
export function withReorder(pool) {
  return async (req, res, next) => {
    if (canSeeReorder(req.user)) {
      await countInto(pool, req, 'reorder', async (db) => (await listReorder(db, await todayInSeoul(db))).filter((i) => i.state === 'order').length);
    }
    next();
  };
}
