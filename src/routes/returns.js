// 반품 화면. 보는 것은 로그인한 직원 모두, 받고 살펴보는 것은 재고 담당(canShip). 출하 취소는 주문 화면(routes/orders.js)에 있다.
// 금액은 이 화면에 없다. 응답 순서: 404(없는 번호) → 403 → 400 → 409. 거부(403)는 기록한다.
import crypto from 'node:crypto';
import express from 'express';
import { requireLogin } from '../auth.js';
import { record } from '../audit.js';
import { ClosedMonthError } from '../db.js';
import { lossesToReview } from '../margins.js';
import { isKey } from '../orders.js';
import { canShip } from '../policy.js';
import { RETURN_DAYS, canReturn, lastReturnDay } from '../return-rules.js';
import { ReturnError, checkReturnLine, findReturnLine, findShipment, listReturnLines, receiveReturn } from '../returns.js';
import { NOTE_MAX, StockError, todayInSeoul } from '../stock.js';
import { layout, esc, csrfField, notFound } from '../views.js';

// 요청에서 쓰는 칸만, 글자 하나인 것만 읽는다.
const pick = (from, fields) => Object.fromEntries(fields.map((k) => [k, typeof from?.[k] === 'string' ? from[k] : '']));
const num = (n) => n.toLocaleString('ko-KR');
const errorLine = (error) => (error ? `<p class="error" role="alert">${esc(error)}</p>` : '');
const NOTICE = `<p class="notice">돈을 돌려주는 일은 여기서 다루지 않습니다. 환불은 회계 담당자와 따로 처리하세요. ${RETURN_DAYS}일은 이 예제가 정한 기간입니다. 소비자에게 판 것은 반품 기간을 법으로 정한 것이 있을 수 있으니 담당자에게 확인하세요.</p>`;

export function returnRoutes(pool) {
  const r = express.Router();
  r.use(['/returns', '/shipments'], requireLogin);

  // 재고 담당이 아니면 거부를 기록하고 403 으로 답한다. 해도 되면 true.
  async function allowed(req, res, denied) {
    if (canShip(req.user)) return true;
    await record(pool, req, { ...denied, result: 'denied' });
    res.status(403).send(layout(req, {
      title: '할 수 없음', active: 'returns',
      body: '<div class="empty"><h1>할 수 없습니다</h1><p>반품은 재고 담당만 받고 살펴볼 수 있습니다.</p><p><a href="/returns">반품으로</a></p></div>',
    }));
    return false;
  }

  // work 를 하고 to 로 보낸다. 업무 오류면 page(오류) 를 그 응답 코드로 보여 준다.
  async function run(res, work, to, page) {
    try {
      await work();
    } catch (e) {
      if (!(e instanceof ReturnError || e instanceof StockError || e instanceof ClosedMonthError)) throw e;
      return res.status(e.status).send(await page(e));
    }
    return res.redirect(to);
  }

  // ── 한 출하의 반품 받기 ─────────────────────────
  // 기한이 지났어도 칸을 보여 준다. 기한은 돌아온 날로 세므로, 그날까지 돌아온 것은 늦게 적을 수 있다.
  async function receivePage(req, id, { error = '', values = null, qtys = {} } = {}) {
    const [shipment, today] = await Promise.all([findShipment(pool, id), todayInSeoul(pool)]);
    const last = lastReturnDay(shipment.shipped_on);
    const max = last < today ? last : today;
    const late = !canReturn({ shippedOn: shipment.shipped_on, today });
    const open = shipment.cancel_reason === null && shipment.lines.some((l) => l.left > 0);
    const form = open && canShip(req.user);
    const { on, reason, submit_key: key } = values ?? { on: max, reason: '', submit_key: '' };
    const row = (l) => `<tr data-line="${l.line_no}" data-sent="${l.qty}" data-returned="${l.returned}" data-left="${l.left}"><td data-label="품목">${esc(l.item_name)}</td><td class="num" data-label="보낸 수량">${num(l.qty)}${esc(l.unit)}</td><td class="num" data-label="이미 반품한 수량">${num(l.returned)}${esc(l.unit)}</td><td class="num" data-label="받을 수 있는 수량"><b>${num(l.left)}</b>${esc(l.unit)}</td>${form
      ? `<td data-label="반품 수량">${l.left > 0 ? `<input type="number" name="qty_${l.line_no}" value="${esc(qtys[l.line_no] ?? '')}" min="0" max="${l.left}" step="1" aria-label="${esc(l.item_name)} 반품 수량">` : ''}</td>` : ''}</tr>`;
    const table = `<table class="cards lines"><thead><tr><th>품목</th><th class="num">보낸 수량</th><th class="num">이미 반품한 수량</th><th class="num">받을 수 있는 수량</th>${form ? '<th>반품 수량</th>' : ''}</tr></thead><tbody>
${shipment.lines.map(row).join('\n')}
</tbody></table>`;
    const closed = shipment.cancel_reason !== null ? '취소된 출하입니다. 나간 적이 없으므로 반품도 없습니다.'
      : open ? '반품은 재고 담당이 받습니다.' : '보낸 것을 모두 반품받았습니다.';
    return layout(req, {
      title: '반품 받기', active: 'returns',
      body: `<p class="meta"><a href="/orders/${shipment.order_id}#shipment-${shipment.id}">${esc(shipment.order_no)}</a></p>
<h1>반품 받기</h1>
${NOTICE}
${errorLine(error)}
<section class="card"><dl class="fields"><dt>거래처</dt><dd>${esc(shipment.partner_name)}</dd><dt>보낸 날</dt><dd>${shipment.shipped_on}</dd><dt>보낸 창고</dt><dd>${esc(shipment.warehouse)}</dd><dt>받는 기한</dt><dd>${last} 까지 돌아온 것</dd></dl></section>
${form ? `${late ? `<p class="notice">기한이 지났습니다. ${last} 까지 돌아온 것을 늦게 적을 때만 씁니다.</p>` : ''}
<form class="card" method="post" action="/shipments/${shipment.id}/returns">${csrfField(req)}<input type="hidden" name="submit_key" value="${esc(isKey(key) ? key : crypto.randomUUID())}" autocomplete="off">
<label>돌아온 날 <input type="date" name="on" value="${esc(on)}" min="${shipment.shipped_on}" max="${max}" required></label>
${table}
<label>이유 <input name="reason" value="${esc(reason)}" maxlength="${NOTE_MAX}" required></label>
<p class="meta">받은 것은 검수 대기가 됩니다. 살펴보고 재고로 정하기 전에는 재고가 늘지 않습니다. 주문의 남은 수량도 늘지 않으므로, 다시 보내려면 새 주문을 넣습니다. 받은 다음에는 고치거나 지울 수 없습니다.</p>
<button class="primary">반품 받기</button></form>` : `${table}\n<p class="meta">${closed}</p>`}`,
    });
  }

  r.get('/shipments/:id/return', async (req, res) => {
    if (!await findShipment(pool, req.params.id)) return notFound(req, res);
    res.send(await receivePage(req, req.params.id));
  });

  r.post('/shipments/:id/returns', async (req, res) => {
    const shipment = await findShipment(pool, req.params.id);
    if (!shipment) return notFound(req, res);
    if (!await allowed(req, res, { action: 'return.receive', resourceType: 'return', detail: { shipment_id: Number(shipment.id) } })) return;
    const values = pick(req.body, ['on', 'reason', 'submit_key']);
    const qtys = Object.fromEntries(shipment.lines.map((l) => [l.line_no, pick(req.body, [`qty_${l.line_no}`])[`qty_${l.line_no}`]]));
    await run(res, () => receiveReturn(pool, { shipmentId: shipment.id, values, qtys, req }), '/returns',
      (e) => receivePage(req, shipment.id, { error: e.message, qtys, values: { ...values, submit_key: e.newKey ? '' : values.submit_key } }));
  });

  // ── 목록과 검수 ────────────────────────────────
  // failed 는 막힌 검수의 { id, restock, discard, note }. 적던 것을 그 줄에 그대로 보여 준다.
  async function listPage(req, { error = '', failed = {} } = {}) {
    const { waiting, done } = await listReturnLines(pool);
    const can = canShip(req.user);
    // 재고 담당에게는 확인이 필요하다는 것만 알린다. 원가는 여기로 오지 않는다.
    const toReview = new Set(can ? (await lossesToReview(pool)).map((l) => l.id) : []);
    const about = (l) => `<td class="day" data-label="돌아온 날">${l.returned_on}</td><td data-label="거래처">${esc(l.partner_name)}<br><a class="doc-no" href="/orders/${l.order_id}#shipment-${l.shipment_id}">${esc(l.order_no)}</a></td><td data-label="품목">${esc(l.item_name)}</td><td class="num" data-label="반품 수량"><b>${num(l.qty)}</b>${esc(l.unit)}</td><td class="reason" data-label="이유">${esc(l.reason)}<br><span class="meta">${esc(l.receiver)}</span></td>`;
    const checkCell = (l) => {
      const v = failed.id === l.id ? failed : { restock: '', discard: '', note: '' };
      const qty = (name, label) => `<label>${label} <input type="number" name="${name}" value="${esc(v[name])}" min="0" max="${l.qty}" step="1" placeholder="0"></label>`;
      return `<td data-label="살펴본 결과"><form method="post" action="/returns/lines/${l.id}/check">${csrfField(req)}
${qty('restock', '재고로')}
${qty('discard', '폐기')}
<label>메모 <input name="note" value="${esc(v.note)}" maxlength="${NOTE_MAX}" placeholder="폐기가 있으면 꼭"></label>
<button class="btn">정하기</button></form></td>`;
    };
    const waitingRow = (l) => `<tr data-return-line="${l.id}" data-qty="${l.qty}">${about(l)}<td data-label="창고">${esc(l.warehouse)}</td>${can ? checkCell(l) : ''}</tr>`;
    const doneRow = (l) => `<tr data-checked-line="${l.id}">${about(l)}<td class="num" data-label="재고로">${num(l.restock_qty)}</td><td class="num" data-label="폐기">${num(l.discard_qty)}${toReview.has(l.id) ? '<br><span class="tag amber">확인이 필요한 폐기</span>' : ''}</td><td class="reason" data-label="메모">${esc(l.note)}</td><td data-label="살펴본 사람">${esc(l.checker)}<br><span class="meta">${l.checked_on}</span></td></tr>`;
    const HEAD = '<th>돌아온 날</th><th>거래처</th><th>품목</th><th class="num">반품 수량</th><th>이유</th>';
    return layout(req, {
      title: '반품', active: 'returns',
      body: `<h1>반품</h1>
${NOTICE}
${errorLine(error)}
<h2>검수 대기</h2>
<p class="meta">아직 재고가 아닙니다. 살펴보고 재고로 정한 수량만 보낸 창고의 재고에 오늘 날짜로 더합니다. ${can ? '재고로와 폐기를 더하면 반품 수량과 같아야 하고, 한 번만 정합니다.' : '살펴보는 것은 재고 담당이 합니다.'} 반품을 받는 것은 주문 화면의 출하 기록에서 합니다.</p>
${waiting.length ? `<table class="cards lines"><thead><tr>${HEAD}<th>창고</th>${can ? '<th>살펴본 결과</th>' : ''}</tr></thead><tbody>
${waiting.map(waitingRow).join('\n')}
</tbody></table>` : '<div class="card"><p class="meta">살펴볼 것이 없습니다.</p></div>'}
<h2>끝난 것</h2>
${done.length ? `<table class="cards"><thead><tr>${HEAD}<th class="num">재고로</th><th class="num">폐기</th><th>메모</th><th>살펴본 사람</th></tr></thead><tbody>
${done.map(doneRow).join('\n')}
</tbody></table>` : '<div class="card"><p class="meta">끝난 반품이 없습니다.</p></div>'}`,
    });
  }

  r.get('/returns', async (req, res) => { res.send(await listPage(req)); });

  r.post('/returns/lines/:id/check', async (req, res) => {
    const line = await findReturnLine(pool, req.params.id);
    if (!line) return notFound(req, res);
    if (!await allowed(req, res, { action: 'return.check', resourceType: 'return_line', resourceId: line.id })) return;
    const values = pick(req.body, ['restock', 'discard', 'note']);
    await run(res, () => checkReturnLine(pool, { lineId: line.id, values, req }), '/returns',
      (e) => listPage(req, { error: `${line.item_name} ${num(line.qty)}${line.unit}: ${e.message}`, failed: { id: line.id, ...values } }));
  });

  return r;
}
