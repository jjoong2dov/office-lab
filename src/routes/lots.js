// 묶음의 원가 화면: 출하 하나의 원가, 한 품목의 남은 묶음, 비어 있는 원가 채우기. 모두 원가 담당(canSeeCost)만.
// 볼 수 없으면 원가를 읽기 전에 403 으로 답한다. 응답 순서: 404(없는 번호) → 403 → 400 → 409. 거부(403)는 기록한다.
import express from 'express';
import { requireLogin } from '../auth.js';
import { record } from '../audit.js';
import { CostError } from '../costs.js';
import { findItem, listWarehouses } from '../items.js';
import { LOT_SOURCES, costOfShipment, fillLotCost, findLot, lotsOf } from '../lots.js';
import { PRICE_MAX } from '../orders.js';
import { canSeeCost } from '../policy.js';
import { findShipment } from '../returns.js';
import { layout, esc, csrfField, notFound } from '../views.js';

const text = (v) => (typeof v === 'string' ? v : '');
const num = (n) => n.toLocaleString('ko-KR');
const won = (n) => `${num(n)}원`;
const errorLine = (error) => (error ? `<p class="error" role="alert">${esc(error)}</p>` : '');
const UNKNOWN = '<span class="tag amber">원가 모름</span>';
const RULE = '<p class="notice">먼저 들어온 것부터(만료일을 챙기는 품목은 먼저 만료되는 것부터) 나간다고 보고 정한원가입니다. 실제로 집은 물건과 다를 수 있습니다. 평균을 내는 회사도 있으니, 회계에서 쓰는 방법은 회계 담당자에게 확인해 주세요. 운임과 그 밖의 비용, 세금은 들어 있지 않습니다.</p>';
const FILL_NOTE = '<p class="meta">원가는 한 번만 채울 수 있고 고칠 수 없습니다. 이 묶음에서 이미 나간 출하의 원가도 채운 값으로 정해집니다.</p>';
// 원가의 속성. 모르면 붙이지 않는다. 빈 값을 0 으로 읽지 않게.
const costAttr = (cost) => (cost === null ? '' : ` data-unit-cost="${cost}"`);

export function lotRoutes(pool) {
  const r = express.Router();
  r.use(['/shipments/:id/cost', '/items/:id/lots', '/lots'], requireLogin);

  // 할 수 없으면 거부를 기록하고 403 으로 답한다. 해도 되면 true.
  async function allowed(req, res, denied) {
    if (canSeeCost(req.user)) return true;
    await record(pool, req, { ...denied, result: 'denied' });
    res.status(403).send(layout(req, {
      title: '할 수 없음', body: '<div class="empty"><h1>할 수 없습니다</h1><p>이 화면은 원가 담당만 볼 수 있습니다.</p><p><a href="/">홈으로</a></p></div>',
    }));
    return false;
  }

  // 원가를 모르는 묶음의 채우는 칸. shipment 가 있으면 채운 다음 그 출하의 원가 화면으로 돌아간다. failed 는 막힌 { lotId, value }.
  const fillForm = (req, lotId, { shipment = '', failed = {} } = {}) => `<form class="row" method="post" action="/lots/${lotId}/cost">${csrfField(req)}${shipment ? `<input type="hidden" name="shipment" value="${esc(shipment)}">` : ''}
<input type="number" name="unit_cost" value="${esc(failed.lotId === lotId ? failed.value : '')}" min="0" max="${PRICE_MAX}" step="1" required aria-label="묶음 ${lotId}의 한 개 원가(원)" placeholder="한 개의 원가(원)"><button class="btn ghost">채우기</button></form>`;

  // ── 출하 하나의 원가 ───────────────────────────────
  async function shipmentPage(req, shipment, { error = '', failed } = {}) {
    const { items, out, net } = await costOfShipment(pool, shipment.id);
    const unitCost = (cost) => (cost === null ? UNKNOWN : won(cost));
    const amount = (qty, cost) => (cost === null ? '<span class="meta">-</span>' : won(BigInt(qty) * BigInt(cost)));
    const use = (u, unit) => `<tr data-use data-lot="${u.lot_id}" data-qty="${u.qty}"${costAttr(u.unit_cost)} data-on="${u.in_on}"><td data-label="묶음">${u.lot_id}</td><td class="day" data-label="들어온 날">${u.in_on}</td><td class="num" data-label="나간 수량">${num(u.qty)}${esc(unit)}</td><td class="num" data-label="한 개의 원가">${unitCost(u.unit_cost)}${u.unit_cost === null ? fillForm(req, u.lot_id, { shipment: shipment.id, failed }) : ''}</td><td class="num" data-label="금액">${amount(u.qty, u.unit_cost)}</td></tr>`;
    const backState = (b, unit) => {
      if (b.why === 'cancel') return '출하 취소';
      if (b.restock_qty === null) return '반품 · 검수 대기';
      return `반품 · 재고로 ${num(b.restock_qty)}${esc(unit)}, 폐기 ${num(b.discard_qty)}${esc(unit)}`;
    };
    const back = (b, unit) => `<tr data-back="${b.id}"><td data-label="묶음">${b.lot_id}</td><td data-label="까닭">${backState(b, unit)}</td><td class="num" data-label="되돌아온 수량">${num(b.qty)}${esc(unit)}</td><td class="num" data-label="한 개의 원가">${unitCost(b.unit_cost)}</td><td class="num" data-label="금액">${amount(b.qty, b.unit_cost)}</td></tr>`;
    const section = (i) => `<h2>${esc(i.name)} <span class="meta">나간 수량 ${num(i.qty)}${esc(i.unit)}</span></h2>
<table class="cards"><thead><tr><th>묶음</th><th>들어온 날</th><th class="num">나간 수량</th><th class="num">한 개의 원가</th><th class="num">금액</th></tr></thead><tbody>
${i.uses.map((u) => use(u, i.unit)).join('\n')}
</tbody></table>${i.backs.length ? `
<h3>되돌아온 것</h3>
<table class="cards"><thead><tr><th>묶음</th><th>까닭</th><th class="num">되돌아온 수량</th><th class="num">한 개의 원가</th><th class="num">금액</th></tr></thead><tbody>
${i.backs.map((b) => back(b, i.unit)).join('\n')}
</tbody></table>` : ''}`;
    const totalLine = (label, sum, attr, unknownAttr) => (sum.unknown > 0
      ? `<p ${unknownAttr}="${sum.unknown}">${label}: 원가를 모르는 것이 ${num(sum.unknown)}개 섞여 있어 합계를 내지 않습니다.</p>`
      : `<p ${attr}="${sum.total}">${label}: <b>${won(sum.total)}</b></p>`);
    return layout(req, {
      title: '출하의 원가', active: 'orders',
      body: `<p class="meta"><a href="/orders/${shipment.order_id}#shipment-${shipment.id}">${esc(shipment.order_no)}</a></p>
<h1>출하의 원가${shipment.cancel_reason === null ? '' : ' <span class="tag gray">취소됨</span>'}</h1>
<p class="meta">${shipment.shipped_on} · ${esc(shipment.warehouse)} · ${esc(shipment.partner_name)}</p>
${RULE}
${errorLine(error)}
${items.map(section).join('\n')}
<section class="card">${totalLine('나간 물건의 원가', out, 'data-cost-total', 'data-unknown-qty')}
${net === null ? '' : `${totalLine('되돌아온 것을 뺀 원가', net, 'data-net-cost', 'data-net-unknown-qty')}
<p class="meta">반품은 폐기한 것과 검수 대기인 것도 되돌아온 것으로 셉니다.</p>`}</section>
${out.unknown > 0 ? FILL_NOTE : '<p class="meta">한 번 정한 원가는 나중에 품목 원가나 발주 단가가 바뀌어도 다시 계산하지 않습니다.</p>'}`,
    });
  }

  r.get('/shipments/:id/cost', async (req, res) => {
    const shipment = await findShipment(pool, req.params.id);
    if (!shipment) return notFound(req, res);
    if (!await allowed(req, res, { action: 'lot.read', resourceType: 'shipment', resourceId: shipment.id })) return;
    res.send(await shipmentPage(req, shipment));
  });

  // ── 한 품목의 남은 묶음 ─────────────────────────────
  async function itemLotsPage(req, item, { error = '', failed } = {}) {
    const warehouses = await listWarehouses(pool);
    const places = await Promise.all(warehouses.map(async (w) => ({ ...w, lots: await lotsOf(pool, item.id, w.id) })));
    const row = (l) => `<tr data-lot="${l.id}" data-left="${l.left_qty}"${costAttr(l.unit_cost)}><td data-label="묶음">${l.id}</td><td class="day" data-label="들어온 날">${l.in_on}</td><td class="num" data-label="남은 수량">${num(l.left_qty)}${esc(item.unit)}</td><td class="num" data-label="한 개의 원가">${l.unit_cost === null ? UNKNOWN + fillForm(req, l.id, { failed }) : won(l.unit_cost)}</td><td data-label="원가의 출처">${LOT_SOURCES[l.source]}</td></tr>`;
    const place = (w) => `<h2>${esc(w.name)} <span class="meta">남은 수량 ${num(w.lots.reduce((sum, l) => sum + l.left_qty, 0))}${esc(item.unit)}</span></h2>
${w.lots.length ? `<table class="cards"><thead><tr><th>묶음</th><th>들어온 날</th><th class="num">남은 수량</th><th class="num">한 개의 원가</th><th>원가의 출처</th></tr></thead><tbody>
${w.lots.map(row).join('\n')}
</tbody></table>` : '<div class="card"><p class="meta">남은 묶음이 없습니다.</p></div>'}`;
    return layout(req, {
      title: `${item.name} 묶음`, active: 'items',
      body: `<p class="meta"><a href="/items/${item.id}">품목 화면</a></p>
<h1>${esc(item.name)}의 남은 묶음 <span class="meta">${esc(item.code)}</span></h1>
${RULE}
<p class="meta">위에 있는 묶음부터 나갑니다. 되돌아온 묶음은 처음 들어온 날을 그대로 갖습니다.${item.tracks_expiry ? ' 만료일을 챙기는 품목이라 만료일이 이른 것이 위이고, 지난 것과 모르는 것은 출하에서 빠집니다. 만료일은 <a href="/expiry">곧 만료</a>에서 봅니다.' : ''}</p>
${errorLine(error)}
${places.map(place).join('\n')}
${places.some((w) => w.lots.some((l) => l.unit_cost === null)) ? FILL_NOTE : ''}`,
    });
  }

  r.get('/items/:id/lots', async (req, res) => {
    const item = await findItem(pool, req.params.id);
    if (!item) return notFound(req, res);
    if (!await allowed(req, res, { action: 'lot.read', resourceType: 'item', resourceId: item.id })) return;
    res.send(await itemLotsPage(req, item));
  });

  // ── 비어 있는 원가 채우기 ─────────────────────────────
  // 출하의 원가 화면에서 왔으면 그리로, 아니면 품목의 묶음 화면으로 돌아간다. 막히면 같은 화면에 까닭을 보여 준다.
  r.post('/lots/:id/cost', async (req, res) => {
    const lot = await findLot(pool, req.params.id);
    if (!lot) return notFound(req, res);
    if (!await allowed(req, res, { action: 'lot.fill_cost', resourceType: 'stock_lot', resourceId: lot.id })) return;
    const value = text(req.body?.unit_cost);
    const shipment = await findShipment(pool, text(req.body?.shipment));
    try {
      await fillLotCost(pool, { lot, value, req });
    } catch (e) {
      if (!(e instanceof CostError)) throw e;
      const shown = { error: e.message, failed: { lotId: lot.id, value } };
      return res.status(e.status).send(shipment ? await shipmentPage(req, shipment, shown)
        : await itemLotsPage(req, await findItem(pool, lot.item_id), shown));
    }
    res.redirect(shipment ? `/shipments/${shipment.id}/cost` : `/items/${lot.item_id}/lots`);
  });

  return r;
}
