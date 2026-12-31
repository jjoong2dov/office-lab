// 다시 주문할 것 (79편). 보기만 하는 화면이다. 볼 수 없는 사람에게는 없는 주소와 같은 404 다.
// 저절로 주문하지 않는다. 단추는 품목과 수량을 채운 발주 요청 쓰기 화면을 열 뿐이고, 결재는 사람이 올린다.
// 매입 단가는 원가 담당에게도 여기서는 보이지 않는다 (읽지도 않는다).
import express from 'express';
import { requireLogin } from '../auth.js';
import { readTx } from '../db.js';
import { canSeeReorder } from '../policy.js';
import { PO_QTY_MAX, purchaseFormId } from '../purchase.js';
import { listWithPending } from '../reorder.js';
import { todayInSeoul } from '../stock.js';
import { layout, esc, notFound } from '../views.js';

const num = (n) => n.toLocaleString('ko-KR');
const amount = (i, n) => `${num(n)}${esc(i.unit)}`;

// 며칠 전에 주문했는지. 날짜는 둘 다 한국 날짜의 글자다.
function agoText(day, today) {
  const days = (Date.parse(today) - Date.parse(day)) / 86_400_000;
  return days <= 0 ? '오늘' : `${num(days)}일 전`;
}

export function reorderRoutes(pool) {
  const r = express.Router();

  r.get('/reorder', requireLogin, async (req, res) => {
    if (!canSeeReorder(req.user)) return notFound(req, res);
    // 재고와 발주를 같은 순간의 것으로 읽는다. 따로 읽으면 그 사이에 받은 것이 두 번 세이거나 빠진다.
    const { items, today, formId } = await readTx(pool, async (db) => {
      const day = await todayInSeoul(db);
      return { today: day, items: await listWithPending(db, day), formId: await purchaseFormId(db) };
    });
    const orders = items.filter((i) => i.state === 'order');
    const waits = items.filter((i) => i.state === 'wait');

    const orderLine = (i, o) => `<li data-po="${esc(o.po_no)}"><a href="/purchases/${o.id}">${esc(o.po_no)}</a> · ${agoText(o.ordered_on, today)} · ${amount(i, o.remaining)}</li>`;
    const coming = (i) => (i.orders.length
      ? `<b>${amount(i, i.incoming)}</b><ul class="coming">${i.orders.map((o) => orderLine(i, o)).join('')}</ul>`
      : '<span class="meta">없음</span>');
    // 이 줄만 품목의 단위가 아니라 늘 '개' 다 (지시문에 정한 글자)
    const pending = (i) => (i.pending ? `<div class="meta">결재 중인 발주 요청 ${num(i.pending.count)}건, ${num(i.pending.qty)}개</div>` : '');
    // 발주 하나에 적을 수 있는 수량이 정해져 있다. 넘으면 한 번에 되는 만큼만 채우고 나머지를 알린다.
    const writeLink = (i) => {
      if (formId === undefined) return '';
      const qty = i.qty === null ? '' : `&amp;qty=${Math.min(i.qty, PO_QTY_MAX)}`;
      return `<a class="btn" href="/approvals/new?form=${formId}&amp;item=${i.id}${qty}">발주 요청 쓰기</a>`;
    };
    const howMany = (i) => {
      if (i.qty === null) return '수량은 직접 정하세요';
      return `<b>${amount(i, i.qty)}</b>${i.qty > PO_QTY_MAX ? `<div class="meta">한 번에 ${amount(i, PO_QTY_MAX)}까지라 나눠서 올려야 합니다</div>` : ''}`;
    };
    const row = (i) => `<tr data-reorder="${esc(i.code)}" data-state="${i.state}" data-stock="${i.stock}" data-incoming="${i.incoming}" data-qty="${i.qty ?? 'none'}">
<td data-label="품목"><a href="/items/${i.id}">${esc(i.name)}</a><div class="meta">${esc(i.code)}</div>${pending(i)}</td>
<td class="num" data-label="지금 재고">${amount(i, i.stock)}</td><td class="num" data-label="부족 기준">${amount(i, i.low_at)}</td><td data-label="오는 중">${coming(i)}</td>${i.state === 'order'
  ? `<td class="num" data-label="주문할 수량">${howMany(i)}</td><td class="act">${writeLink(i)}</td>` : ''}</tr>`;
    const table = (list, moreHeads = '') => `<table class="cards"><thead><tr><th>품목</th><th class="num">지금 재고</th><th class="num">부족 기준</th><th>오는 중</th>${moreHeads}</tr></thead><tbody>
${list.map(row).join('\n')}
</tbody></table>`;
    const card = (text) => `<div class="card"><p class="meta">${text}</p></div>`;

    const body = items.length === 0 ? card('다시 주문할 것이 없습니다') : `<p class="meta">지금 재고에 오는 중인 수량을 더해도 부족 기준 이하인 품목입니다. 결재 중인 발주 요청은 반려될 수 있어 더하지 않습니다.</p>
${orders.length ? table(orders, '<th class="num">주문할 수량</th><th></th>') : card('지금 주문할 것은 없습니다. 아래는 이미 주문해서 오는 중입니다.')}
${waits.length ? `<h2>기다리면 되는 것</h2>
<p class="meta">지금은 모자라지만, 이미 주문한 것이 오면 부족 기준을 넘습니다. 언제 오는지는 이 화면이 모릅니다.</p>
${table(waits)}` : ''}`;
    res.send(layout(req, { title: '다시 주문할 것', active: 'reorder', body: `<h1>다시 주문할 것</h1>\n${body}` }));
  });

  return r;
}
