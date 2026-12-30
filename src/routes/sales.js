// 판매 화면. 보는 것은 영업팀과 경영지원팀(canReadSales), 적는 것은 경영지원팀(canRecordSales).
// 응답 순서: 403 → 400 → 404 → 409. 볼 수 없는 사람에게는 번호가 있는지도 알려 주지 않는다. 적으려다 거부된 것은 기록한다.
import express from 'express';
import { requireLogin } from '../auth.js';
import { record } from '../audit.js';
import { ClosedMonthError } from '../db.js';
import { dueOfSale } from '../dues.js';
import { canReadDues, canReadSales, canRecordSales } from '../policy.js';
import { SALE_KINDS, SaleError, findSale, isMonth, listSales, submitSales, unrecordedShipments } from '../sales.js';
import { todayInSeoul } from '../stock.js';
import { layout, esc, csrfField, fmtDate, notFound } from '../views.js';
import { correctionMark } from './closing.js';

const won = (v) => `${BigInt(v).toLocaleString('ko-KR')}원`;
const errorLine = (error) => (error ? `<p class="error" role="alert">${esc(error)}</p>` : '');
const NOTICE = '<p class="notice">회계의 매출과 다를 수 있습니다. 언제 잡을지는 회계 담당자에게 확인하세요. 세금계산서를 언제 끊는지도 마찬가지입니다.</p>';

export function saleRoutes(pool) {
  const r = express.Router();
  r.use('/sales', requireLogin);

  const refuse = (req, res, message) => res.status(403).send(layout(req, {
    title: '할 수 없음', active: 'sales', body: `<div class="empty"><h1>할 수 없습니다</h1><p>${message}</p><p><a href="/">홈으로</a></p></div>`,
  }));
  const canRead = (req, res) => {
    if (canReadSales(req.user)) return true;
    refuse(req, res, '판매 기록은 영업팀과 경영지원팀만 볼 수 있습니다.');
    return false;
  };
  const thisMonth = async () => (await todayInSeoul(pool)).slice(0, 7);

  // picked 는 막힌 요청에서 골랐던 출하 번호. 아직 안 적은 것은 고른 채로 다시 보여 준다.
  async function listPage(req, { month, error = '', picked = [] }) {
    const [waiting, sales] = await Promise.all([unrecordedShipments(pool), listSales(pool, month)]);
    const total = sales.reduce((sum, a) => sum + BigInt(a.amount), 0n);
    const can = canRecordSales(req.user);
    const pickCell = (s) => (can
      ? `<td data-label="고르기"><input type="checkbox" name="shipment" value="${s.id}"${picked.includes(s.id) ? ' checked' : ''} aria-label="${esc(s.order_no)} ${s.shipped_on} 출하"></td>` : '');
    const waitingRow = (s) => `<tr data-unrecorded="${s.id}">${pickCell(s)}<td class="day" data-label="보낸 날">${s.shipped_on}</td><td data-label="거래처">${esc(s.partner_name)}</td><td class="doc-no" data-label="주문 번호"><a href="/orders/${s.order_id}#shipment-${s.id}">${esc(s.order_no)}</a>${s.returned ? '<br><span class="meta">반품 있음</span>' : ''}</td><td class="num" data-label="금액">${won(s.amount)}</td><td data-label="지난 날">${s.days > 0 ? `${s.days}일 지남` : '오늘'}</td></tr>`;
    const kindCell = (a) => (a.kind === 'sale' ? SALE_KINDS.sale : a.kind === 'correction' ? correctionMark(req.user, a.correction_id, a.original_on)
      : `<span class="tag gray">${SALE_KINDS[a.kind]}</span><br><a href="/sales/${a.reverses_sale_id}">원래 판매 (${a.reverses_sale_id}번)</a>`);
    const saleRow = (a) => `<tr data-sale="${a.id}"><td class="day" data-label="판매 날짜"><a href="/sales/${a.id}">${a.sold_on}</a></td><td data-label="종류">${kindCell(a)}</td><td data-label="거래처">${esc(a.partner_name)}</td><td class="doc-no" data-label="주문 번호">${a.order_id ? `<a href="/orders/${a.order_id}">${esc(a.order_no)}</a>` : ''}</td><td class="num" data-label="금액">${won(a.amount)}</td><td class="day" data-label="적은 날">${a.written_on}</td></tr>`;
    const waitingTable = `<table class="cards"><thead><tr>${can ? '<th>고르기</th>' : ''}<th>보낸 날</th><th>거래처</th><th>주문 번호</th><th class="num">금액</th><th>지난 날</th></tr></thead><tbody>
${waiting.map(waitingRow).join('\n')}
</tbody></table>`;
    const waitingForm = `<form method="post" action="/sales">${csrfField(req)}
${waitingTable}
<p class="meta">출하마다 판매가 하나씩 생깁니다. 판매 날짜는 보낸 날이고, 재고는 다시 줄지 않습니다. 적은 다음에는 고치거나 지울 수 없습니다. 반품이 있는 출하는 전체 수량으로 적히고, 반품만큼 오늘 날짜의 반대 기록이 같이 생깁니다.</p>
<button class="primary">판매로 적기</button></form>`;
    const waitingPart = waiting.length === 0 ? '<div class="card"><p class="meta">모두 적었습니다.</p></div>'
      : can ? waitingForm : `${waitingTable}\n<p class="meta">판매로 적는 것은 경영지원팀이 합니다.</p>`;
    return layout(req, {
      title: '판매', active: 'sales',
      body: `<h1>판매</h1>
${NOTICE}
${errorLine(error)}
<h2>아직 판매로 적지 않은 출하</h2>
${waitingPart}
<h2>판매 기록</h2>
<form class="row search" method="get" action="/sales"><input type="month" name="month" value="${month}" aria-label="달" placeholder="2027-03" required><button class="btn ghost">보기</button></form>
<p>${month} 합계 <strong data-month-total="${total}">${won(total)}</strong> <span class="meta">${sales.length}줄 · 출하 취소와 반품은 음수로 들어갑니다 · 세금은 넣지 않은 금액</span></p>
${sales.length ? `<table class="cards"><thead><tr><th>판매 날짜</th><th>종류</th><th>거래처</th><th>주문 번호</th><th class="num">금액</th><th>적은 날</th></tr></thead><tbody>
${sales.map(saleRow).join('\n')}
</tbody></table>` : '<div class="card"><p class="meta">이 달의 판매 기록이 없습니다.</p></div>'}`,
    });
  }

  // 달을 고르지 않으면 이번 달(한국 날짜).
  r.get('/sales', async (req, res) => {
    if (!canRead(req, res)) return;
    const { month } = req.query;
    if (month !== undefined && !isMonth(month)) {
      res.status(400).send(await listPage(req, { month: await thisMonth(), error: '달은 2027-03 처럼 적어 주세요. 아래는 이번 달입니다.' }));
      return;
    }
    res.send(await listPage(req, { month: month ?? await thisMonth() }));
  });

  r.post('/sales', async (req, res) => {
    if (!canRecordSales(req.user)) {
      await record(pool, req, { action: 'sale.record', resourceType: 'sale', result: 'denied' });
      return refuse(req, res, '판매로 적는 것은 경영지원팀만 할 수 있습니다.');
    }
    const shipmentIds = [req.body?.shipment ?? []].flat();   // 하나면 글자, 여럿이면 배열로 온다
    let made;
    try {
      made = await submitSales(pool, { shipmentIds, req });
    } catch (e) {
      if (!(e instanceof SaleError || e instanceof ClosedMonthError)) throw e;
      return res.status(e.status).send(await listPage(req, { month: await thisMonth(), error: e.message, picked: shipmentIds }));
    }
    // 방금 적은 것이 보이는 달로 간다. 여러 달이면 가장 최근 달.
    return res.redirect(`/sales?month=${made.map((a) => a.sold_on).sort().at(-1).slice(0, 7)}`);
  });

  r.get('/sales/:id', async (req, res) => {
    if (!canRead(req, res)) return;
    const sale = await findSale(pool, req.params.id);
    if (!sale) {
      notFound(req, res);
      return;
    }
    const due = canReadDues(req.user) ? await dueOfSale(pool, sale.id) : null;
    const row = (l) => `<tr><td data-label="품목">${esc(l.item_name)}</td><td class="num" data-label="수량">${l.qty.toLocaleString('ko-KR')}${esc(l.unit)}</td><td class="num" data-label="단가">${won(l.unit_price)}</td><td class="num" data-label="금액">${won(l.amount)}</td></tr>`;
    const correction = sale.kind === 'correction';
    const reversal = sale.kind !== 'sale' && !correction;
    const title = `판매 ${sale.id}${sale.kind === 'sale' ? '' : ` (${SALE_KINDS[sale.kind]})`}`;
    const source = correction
      ? `<dt>정정</dt><dd>${correctionMark(req.user, sale.correction_id, sale.original_on)} <span class="meta">원래 날짜 ${sale.original_on}</span></dd>`
      : `<dt>주문</dt><dd><a href="/orders/${sale.order_id}">${esc(sale.order_no)}</a></dd><dt>출하</dt><dd><a href="/orders/${sale.order_id}#shipment-${sale.shipment_id}">${sale.shipment_id}번 출하</a></dd>`;
    const lines = correction ? '<p class="meta">정정에는 품목 줄이 없고 금액만 있습니다.</p>'
      : `<table class="cards"><thead><tr><th>품목</th><th class="num">수량</th><th class="num">단가</th><th class="num">금액</th></tr></thead><tbody>
${sale.lines.map(row).join('\n')}
</tbody></table>`;
    const original = reversal ? `<dt>원래 판매</dt><dd><a href="/sales/${sale.reverses_sale_id}">판매 ${sale.reverses_sale_id}</a></dd>` : '';
    const reversed = sale.reversals.length === 0 ? '' : `<section class="card"><h2>반대 기록</h2>
<ul class="ships">${sale.reversals.map((b) => `<li><a href="/sales/${b.id}">판매 ${b.id}</a> · ${SALE_KINDS[b.kind]} · ${b.sold_on} · ${won(b.amount)}</li>`).join('')}</ul>
<p>반대 기록까지 더한 금액 <b>${won(sale.reversals.reduce((sum, b) => sum + BigInt(b.amount), BigInt(sale.amount)))}</b></p></section>`;
    res.send(layout(req, {
      title, active: 'sales',
      body: `<p class="meta"><a href="/sales?month=${sale.sold_on.slice(0, 7)}">판매</a></p>
<h1>${title}</h1>
${NOTICE}
<section class="card"><dl class="fields"><dt>판매 날짜</dt><dd>${sale.sold_on} <span class="meta">${correction ? '정정을 적은 날' : reversal ? '반대 기록이 생긴 날' : '보낸 날'}</span></dd>${original}<dt>거래처</dt><dd>${esc(sale.partner_name)}</dd>
${source}
<dt>적은 사람</dt><dd>${esc(sale.creator)}</dd><dt>적은 때</dt><dd>${fmtDate(sale.created_at)}</dd></dl></section>
${lines}
<p>판매 금액 <b>${won(sale.amount)}</b> <span class="meta">세금은 넣지 않은 금액</span></p>
${due ? `<p><a href="/dues/${due.id}">받을 돈</a> ${won(due.total)} <span class="meta">부가세를 더한 금액${BigInt(due.total) < 0n ? '' : ` · 받을 날 ${due.due_on}`}</span></p>` : ''}
${reversed}`,
    }));
  });

  return r;
}
