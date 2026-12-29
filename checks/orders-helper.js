// 시즌 4(주문·출하) 확인 공통. 27편부터 쓴다 (이름이 *.test.js 가 아니라 따로 돌지 않는다).
import { hiddenFields } from './approvals-helper.js';

export const HQ = '본사 창고', AY = '안양 창고';
export async function refs(lab) {
  const map = async (sql) => Object.fromEntries((await lab.sql(sql)).map((r) => [r.k, r.id]));
  return {
    item: await map('SELECT id::int AS id, code AS k FROM items'),
    wh: await map('SELECT id::int AS id, name AS k FROM warehouses'),
    partner: await map('SELECT id::int AS id, name AS k FROM partners'),
  };
}
export const day = async (lab, n) => (await lab.sql(`SELECT to_char((now() AT TIME ZONE 'Asia/Seoul')::date + $1::int, 'YYYY-MM-DD') AS d`, [n]))[0].d;
export const stock = async (lab, code, warehouse = HQ) => (await lab.sql(
  `SELECT coalesce(sum(e.qty), 0)::int AS n FROM stock_entries e JOIN items i ON i.id = e.item_id JOIN warehouses w ON w.id = e.warehouse_id
    WHERE i.code = $1 AND w.name = $2`, [code, warehouse]))[0].n;
export const idOf = (location) => Number(String(location).split('?')[0].split('/').pop());

// lines: [[품목 코드, 수량, 단가]]. 쓰기 화면의 숨은 칸을 그대로 보낸다.
export async function order(lab, who, partner, lines, extra = {}) {
  const r = await refs(lab);
  const hidden = hiddenFields((await who.get('/orders/new')).text);
  const f = { ...hidden, partner: String(r.partner[partner] ?? partner), on: await day(lab, 0) };
  lines.forEach(([code, qty, price], i) => Object.assign(f, { [`item_${i + 1}`]: String(r.item[code] ?? code), [`qty_${i + 1}`]: String(qty), [`price_${i + 1}`]: String(price) }));
  return who.post('/orders', { ...f, ...extra });
}
// qtys: { 품목 코드: 수량 }. 주문의 줄 번호를 찾아 qty_<줄 번호> 로 보낸다. 재고 담당이 아니면 숨은 칸이 없어도 그대로 보낸다.
export async function shipFields(lab, who, orderId, qtys, extra = {}) {
  const r = await refs(lab);
  const hidden = hiddenFields((await who.get(`/orders/${orderId}`)).text);
  const lines = await lab.sql('SELECT l.line_no, i.code FROM sales_order_lines l JOIN items i ON i.id = l.item_id WHERE l.order_id = $1', [orderId]);
  const f = { ...hidden, warehouse: String(r.wh[HQ]), on: await day(lab, 0) };
  for (const l of lines) if (qtys[l.code] !== undefined) f[`qty_${l.line_no}`] = String(qtys[l.code]);
  return { ...f, ...extra };
}
export async function ship(lab, who, orderId, qtys, extra = {}) {
  return who.post(`/orders/${orderId}/shipments`, await shipFields(lab, who, orderId, qtys, extra));
}
export const orderRow = async (lab, id) => (await lab.sql('SELECT * FROM sales_orders WHERE id = $1', [id]))[0];
// 주문 화면의 줄: { ordered, shipped, remaining, stock }
export function lineOf(html, code) {
  const tr = html.match(new RegExp(`<tr[^>]*data-line="${code}"[\\s\\S]*?</tr>`))?.[0] ?? '';
  return Object.fromEntries(['ordered', 'shipped', 'remaining', 'stock'].map((k) => [k, Number(tr.match(new RegExp(`data-${k}="(-?\\d+)"`))?.[1])]));
}
