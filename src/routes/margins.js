// 판매차익 화면: 한 달의 합계와 줄, 판매 하나의 묶음과 견주기, 폐기 손실과 확인. 모두 원가 담당(canSeeCost)만.
// 볼 수 없으면 원가를 읽기 전에 403 으로 답한다. 응답 순서: 403 → 404 → 403(자기가 적은 폐기) → 400 → 409. 거부(403)는 기록한다.
import express from 'express';
import { requireLogin } from '../auth.js';
import { record } from '../audit.js';
import { lastDayOf } from '../closing.js';
import {
  GROUP_KEYS, LOSS_REVIEW_MIN, MarginError, findLoss, findMargin, groupRows, lossRows, lossesToReview, marginRows, reviewLoss, sumLosses, sumRows, waitingRows,
} from '../margins.js';
import { canReviewLoss, canSeeCost } from '../policy.js';
import { SALE_KINDS, isMonth, unrecordedShipments } from '../sales.js';
import { NOTE_MAX, StockError, todayInSeoul } from '../stock.js';
import { layout, esc, csrfField, fmtDate, notFound } from '../views.js';
import { correctionMark } from './closing.js';

const num = (n) => n.toLocaleString('ko-KR');
const won = (n) => `${num(n)}원`;
const errorLine = (error) => (error ? `<p class="error" role="alert">${esc(error)}</p>` : '');
const UNKNOWN = '<span class="tag amber">원가 모름</span>';
const LOSING = '<span class="tag red">밑지고 판 것</span>';
const NO_GOODS = '<span class="tag gray">물건 없는 정정</span>';
const NOTICE = '<p class="notice"><b>회사의 이익이 아닙니다.</b> 세금을 뺀 판매 금액에서 나간 물건의 원가만 뺀 것입니다. 임대료, 월급, 운임, 카드 수수료는 들어 있지 않습니다. 원가는 먼저 들어온 것부터(만료일을 챙기는 품목은 먼저 만료되는 것부터) 나간다고 보고 정한것이라 회계의 숫자와 다를 수 있습니다.</p>';
const VIEWS = { sale: '판매마다', partner: '거래처별', item: '품목별' };
const BAD_MONTH = '달은 2027-03 처럼 적어 주세요. 아래는 이번 달입니다.';

// 금액 속성. 원가를 모르면 원가와 차익은 붙이지 않는다. 빈 값을 0 으로 읽지 않게.
const attrs = ({ amount, cost, margin }) => ` data-amount="${amount}"${cost === null ? '' : ` data-cost="${cost}" data-margin="${margin}"`}`;
const cells = ({ amount, cost, margin }, mark = '') => `<td class="num" data-label="판매 금액">${won(amount)}</td><td class="num" data-label="원가">${cost === null ? UNKNOWN : won(cost)}</td><td class="num" data-label="차익">${margin === null ? '<span class="meta">계산하지 않음</span>' : `<b>${won(margin)}</b>`}${mark}</td>`;
const HEAD = '<th class="num">판매 금액</th><th class="num">원가</th><th class="num">차익</th>';
// 되돌린 줄은 이익이 난 판매를 되돌려도 음수이므로, 밑지고 판 것은 판매에만 붙인다.
const isLosing = (kind, margin) => kind === 'sale' && margin !== null && margin < 0n;

// 한 개로 나눈 값. 나누어떨어지지 않으면 '약' 을 붙인다. 보여 주기만 하고 다시 계산에 쓰지 않는다.
const each = (total, qty) => (total % BigInt(qty) === 0n ? won(total / BigInt(qty)) : `약 ${won(Math.round(Number(total) / qty))}`);
const abs = (n) => (n < 0n ? -n : n);

export function marginRoutes(pool) {
  const r = express.Router();
  r.use('/margins', requireLogin);

  // 거부를 기록하고 403 으로 답한다.
  async function refuse(req, res, denied, message) {
    await record(pool, req, { ...denied, result: 'denied' });
    res.status(403).send(layout(req, {
      title: '할 수 없음', active: 'margins', body: `<div class="empty"><h1>할 수 없습니다</h1><p>${message}</p><p><a href="/">홈으로</a></p></div>`,
    }));
  }
  // 이 아래의 모든 주소. 볼 수 없는 사람에게는 번호가 있는지도 알려 주지 않는다.
  r.use('/margins', async (req, res, next) => {
    if (canSeeCost(req.user)) return next();
    return refuse(req, res, { action: 'margin.read' }, '판매차익은 원가 담당만 볼 수 있습니다.');
  });

  const thisMonth = async () => (await todayInSeoul(pool)).slice(0, 7);
  const period = (month) => ({ from: `${month}-01`, to: lastDayOf(month) });
  const monthForm = (action, month, by = 'sale') => `<form class="row search" method="get" action="${action}"><input type="month" name="month" value="${month}" aria-label="달" placeholder="2027-03" required>${by === 'sale' ? '' : `<input type="hidden" name="by" value="${by}">`}<button class="btn ghost">보기</button></form>`;

  // ── 한 달 ────────────────────────────────────
  function saleTable(req, rows) {
    const kind = (s) => {
      if (s.kind === 'correction') return `${NO_GOODS}<br>${correctionMark(req.user, s.correction_id, s.original_on)}`;
      return s.kind === 'sale' ? SALE_KINDS.sale : `<span class="tag gray">${SALE_KINDS[s.kind]}</span><br><a href="/margins/${s.reverses_sale_id}">원래 판매 (${s.reverses_sale_id}번)</a>`;
    };
    const line = ({ key, rows: list, unknown, ...sum }) => {
      const s = list[0];
      const money = unknown > 0 ? { amount: list.reduce((n, l) => n + l.amount, 0n), cost: null, margin: null } : sum;
      const goods = s.item_id === null ? '' : `${esc(s.item_name)}${list.length > 1 ? ` 외 ${list.length - 1}` : ` ${num(s.qty)}${esc(s.unit)}`}`;
      return `<tr data-row="${key}"${attrs(money)}><td class="day" data-label="날짜"><a href="/margins/${key}">${s.on}</a></td><td data-label="종류">${kind(s)}</td><td data-label="거래처">${esc(s.partner_name)}</td><td data-label="품목">${goods}</td>${cells(money, isLosing(s.kind, money.margin) ? `<br>${LOSING}` : '')}</tr>`;
    };
    return `<table class="cards"><thead><tr><th>날짜</th><th>종류</th><th>거래처</th><th>품목</th>${HEAD}</tr></thead><tbody>
${groupRows(rows, (x) => x.sale_id).map(line).join('\n')}
</tbody></table>
<p class="meta">날짜를 누르면 어느 묶음에서 나갔는지 나옵니다. 출하 취소와 반품은 판매 금액과 원가를 둘 다 되돌리고, 되돌린 날짜의 달에 들어갑니다.</p>`;
  }

  function groupTable(rows, by) {
    const label = by === 'partner' ? '거래처' : '품목';
    const name = (x) => (by === 'partner' ? esc(x.partner_now) : x.item_id === null ? NO_GOODS : `${esc(x.item_now)} <span class="meta">${esc(x.item_code)}</span>`);
    const line = (g) => {
      const left = `<td data-label="빠진 판매">${g.unknown > 0 ? `${UNKNOWN} ${num(g.unknown)}건` : ''}</td>`;
      // 원가를 모르는 판매밖에 없으면 0원이라고 하지 않는다.
      if (g.rows.every((x) => x.cost === null)) {
        return `<tr data-unknown-group="${g.key}"><td data-label="${label}">${name(g.rows[0])}</td><td class="num" data-label="판매 금액">-</td><td class="num" data-label="원가">-</td><td class="num" data-label="차익">-</td>${left}</tr>`;
      }
      const mark = by === 'partner' && g.rows.some((x) => x.kind === 'correction') ? `<br>${NO_GOODS}` : '';
      return `<tr data-group="${g.key}"${attrs(g)}><td data-label="${label}">${name(g.rows[0])}${mark}</td>${cells(g)}${left}</tr>`;
    };
    const groups = groupRows(rows, GROUP_KEYS[by]).sort((a, b) => (a.margin < b.margin ? 1 : a.margin > b.margin ? -1 : 0));
    return `<table class="cards"><thead><tr><th>${label}</th>${HEAD}<th>빠진 판매</th></tr></thead><tbody>
${groups.map(line).join('\n')}
</tbody></table>
<p class="meta">차익이 큰 것부터. 빠진 판매는 원가를 몰라 금액도 넣지 않은 것입니다.${by === 'item' ? ' 여러 품목을 같이 판 것은 품목마다 셉니다.' : ''}</p>`;
  }

  const reviewLinks = (list) => [...new Set(list.map((l) => l.month))]
    .map((m) => `<a href="/margins/losses?month=${m}">${m} ${num(list.filter((l) => l.month === m).length)}건</a>`).join(' · ');

  async function monthPage(req, { month, by = 'sale', error = '' }) {
    const [rows, losses, shipments, waiting, toReview] = await Promise.all([
      marginRows(pool, period(month)), lossRows(pool, period(month)), unrecordedShipments(pool), waitingRows(pool), lossesToReview(pool)]);
    const [total, loss, wait] = [sumRows(rows), sumLosses(losses), sumLosses(waiting)];
    const unrecorded = shipments.filter((s) => s.shipped_on.startsWith(month)).length;
    const tabs = Object.entries(VIEWS).map(([key, label]) => (key === by ? `<b>${label}</b>` : `<a href="/margins?month=${month}${key === 'sale' ? '' : `&amp;by=${key}`}">${label}</a>`)).join(' · ');
    const lossLink = `/margins/losses?month=${month}`;
    return layout(req, {
      title: '판매차익', active: 'margins',
      body: `<h1>판매차익</h1>
${NOTICE}
${errorLine(error)}
${monthForm('/margins', month, by)}
<section class="card"><h2>${month}</h2><dl class="fields"><dt>판매 금액</dt><dd data-sales="${total.amount}">${won(total.amount)} <span class="meta">세금을 뺀 금액</span></dd>
<dt>나간 물건의 원가</dt><dd data-cost="${total.cost}">${won(total.cost)}</dd>
<dt>판매차익</dt><dd data-margin="${total.margin}"><b>${won(total.margin)}</b></dd>
<dt><a href="${lossLink}">폐기 손실</a></dt><dd data-loss="${loss.cost}">${won(loss.cost)}${loss.unknown > 0 ? ` <span data-loss-unknown="${loss.unknown}">${UNKNOWN} ${num(loss.unknown)}건은 넣지 않았습니다.</span>` : ''}</dd>
<dt>차익 - 손실</dt><dd data-after-loss="${total.margin - loss.cost}"><b>${won(total.margin - loss.cost)}</b></dd></dl>
<p data-unknown="${total.unknown}">${total.unknown > 0 ? `${UNKNOWN} <b>${num(total.unknown)}건</b>은 위 합계에서 판매 금액까지 뺐습니다.` : '원가를 몰라 빠진 판매는 없습니다.'}</p>
<p data-unrecorded="${unrecorded}">${unrecorded > 0 ? `이 달에 보냈는데 아직 판매로 적지 않은 출하 <b>${num(unrecorded)}건</b>이 들어 있지 않습니다.` : '이 달의 출하는 모두 판매로 적었습니다.'}</p>
<p data-waiting="${waiting.length}">지금 검수 대기 ${num(waiting.length)}건${waiting.length > 0 ? ` · 원가 ${won(wait.cost)}${wait.unknown > 0 ? ` (${UNKNOWN} ${num(wait.unknown)}건 빼고)` : ''}. 버리기로 하면 그날의 폐기 손실이 됩니다. <a href="${lossLink}#waiting">보기</a>` : ''}</p>
${toReview.length > 0 ? `<p><span class="tag amber">확인이 필요한 폐기</span> ${reviewLinks(toReview)}</p>` : ''}</section>
<p>${tabs}</p>
${rows.length === 0 ? '<div class="card"><p class="meta">이 달의 판매 기록이 없습니다.</p></div>' : by === 'sale' ? saleTable(req, rows) : groupTable(rows, by)}
<p class="meta">부가세와 차액 정리는 들어 있지 않습니다. 폐기 손실은 반품을 살펴보고 버린 것만입니다. 창고에서 상해 나감으로 적은 것과 재고 조사에서 모자란 것은 여기에 없습니다.</p>`,
    });
  }

  r.get('/margins', async (req, res) => {
    const { month, by } = req.query;
    const badBy = by !== undefined && !(typeof by === 'string' && Object.hasOwn(GROUP_KEYS, by));
    if (badBy || (month !== undefined && !isMonth(month))) {
      const shown = isMonth(month) ? month : await thisMonth();
      return res.status(400).send(await monthPage(req, { month: shown, error: badBy ? '묶어 보는 것은 거래처별(partner)과 품목별(item)만 됩니다.' : BAD_MONTH }));
    }
    return res.send(await monthPage(req, { month: month ?? await thisMonth(), by }));
  });

  // ── 폐기 손실 ─────────────────────────────────
  // failed 는 막힌 확인의 { id, note }. 적던 것을 그 줄에 그대로 보여 준다.
  async function lossPage(req, { month, error = '', failed = {} }) {
    const [losses, waiting] = await Promise.all([lossRows(pool, period(month)), waitingRows(pool)]);
    const loss = sumLosses(losses);
    const review = (l) => {
      if (l.review === 'done') return `<span class="tag">확인함</span> ${esc(l.review_note)}<br><span class="meta">${esc(l.reviewer)} · ${fmtDate(l.reviewed_at)}</span>`;
      if (l.review === 'none') return `<span class="meta">${l.cost === null ? '원가를 채우면 다시 정합니다' : '확인 필요 없음'}</span>`;
      if (!canReviewLoss(req.user, l)) return '<span class="tag amber">확인 필요</span><br><span class="meta">자기가 적은 폐기는 다른 원가 담당이 확인합니다.</span>';
      return `<span class="tag amber">확인 필요</span><form method="post" action="/margins/losses/${l.id}/review">${csrfField(req)}<label>메모 <input name="note" value="${esc(failed.id === l.id ? failed.note : '')}" maxlength="${NOTE_MAX}" required></label><button class="btn">확인</button></form>`;
    };
    const costCell = (l) => `<td class="num" data-label="원가">${l.cost === null ? UNKNOWN : `<b>${won(l.cost)}</b>`}</td>`;
    const from = (l) => (l.sale_id === null ? `<a class="doc-no" href="/orders/${l.order_id}">${esc(l.order_no)}</a>` : `<a href="/margins/${l.sale_id}">판매 ${l.sale_id}</a>`);
    const row = (l) => `<tr id="loss-${l.id}" data-loss-line="${l.id}"${l.cost === null ? '' : ` data-cost="${l.cost}"`} data-review="${l.review}"><td class="day" data-label="검수한 날">${l.on}</td><td data-label="거래처">${esc(l.partner_name)}<br>${from(l)}</td><td data-label="품목">${esc(l.item_name)}</td><td class="num" data-label="버린 수량">${num(l.discard_qty)}${esc(l.unit)}</td>${costCell(l)}<td class="reason" data-label="까닭">${esc(l.note)}<br><span class="meta">${esc(l.checker)}</span></td><td class="reason" data-label="확인">${review(l)}</td></tr>`;
    const waitingRow = (l) => `<tr data-waiting-line="${l.id}"><td class="day" data-label="돌아온 날">${l.on}</td><td data-label="거래처">${esc(l.partner_name)}</td><td data-label="품목">${esc(l.item_name)}</td><td class="num" data-label="수량">${num(l.qty)}${esc(l.unit)}</td>${costCell(l)}</tr>`;
    return layout(req, {
      title: '폐기 손실', active: 'margins',
      body: `<p class="meta"><a href="/margins?month=${month}">판매차익</a></p>
<h1>폐기 손실</h1>
<p class="notice">반품을 살펴보고 버린 물건의 원가입니다. 검수한 날짜의 달에 한 번만 들어갑니다. 한 번에 버린 것이 ${won(LOSS_REVIEW_MIN)} 이상이면 확인이 필요합니다. 확인을 기다려도 손실은 이미 들어가 있고, 확인해도 숫자는 바뀌지 않습니다.</p>
${errorLine(error)}
${monthForm('/margins/losses', month)}
<p>${month} 합계 <strong data-loss="${loss.cost}">${won(loss.cost)}</strong> <span class="meta">${num(losses.length)}건${loss.unknown > 0 ? ` · 원가를 모르는 ${num(loss.unknown)}건은 넣지 않았습니다` : ''}</span></p>
${losses.length ? `<table class="cards"><thead><tr><th>검수한 날</th><th>거래처</th><th>품목</th><th class="num">버린 수량</th><th class="num">원가</th><th>까닭</th><th>확인</th></tr></thead><tbody>
${losses.map(row).join('\n')}
</tbody></table>` : '<div class="card"><p class="meta">이 달에 버린 것이 없습니다.</p></div>'}
<h2 id="waiting">검수 대기</h2>
<p class="meta">달과 상관없이 지금 기다리는 것 모두입니다. 아직 손실이 아닙니다.</p>
${waiting.length ? `<table class="cards"><thead><tr><th>돌아온 날</th><th>거래처</th><th>품목</th><th class="num">수량</th><th class="num">원가</th></tr></thead><tbody>
${waiting.map(waitingRow).join('\n')}
</tbody></table>` : '<div class="card"><p class="meta">기다리는 것이 없습니다.</p></div>'}`,
    });
  }

  // /margins/:id 보다 먼저 와야 losses 를 판매 번호로 읽지 않는다.
  r.get('/margins/losses', async (req, res) => {
    const { month } = req.query;
    if (month !== undefined && !isMonth(month)) return res.status(400).send(await lossPage(req, { month: await thisMonth(), error: BAD_MONTH }));
    return res.send(await lossPage(req, { month: month ?? await thisMonth() }));
  });

  r.post('/margins/losses/:id/review', async (req, res) => {
    const loss = await findLoss(pool, req.params.id);
    if (!loss) return notFound(req, res);
    if (!canReviewLoss(req.user, loss)) {
      return refuse(req, res, { action: 'loss.review', resourceType: 'return_line', resourceId: loss.id }, '자기가 적은 폐기는 확인할 수 없습니다. 다른 원가 담당이 확인합니다.');
    }
    const month = loss.on.slice(0, 7);
    const note = typeof req.body?.note === 'string' ? req.body.note : '';
    try {
      await reviewLoss(pool, { loss, note, req });
    } catch (e) {
      if (!(e instanceof MarginError || e instanceof StockError)) throw e;
      return res.status(e.status).send(await lossPage(req, { month, error: e.message, failed: { id: loss.id, note } }));
    }
    return res.redirect(`/margins/losses?month=${month}`);
  });

  // ── 판매 하나 ─────────────────────────────────
  // 이 줄(l)과 견줄 줄(o)을 두 칸으로. 견준 판매의 한 개 원가보다 비싼 묶음에 표시한다.
  // 한 개의 값은 나누지 않고, 상대의 수량을 곱해서 견준다. 나눈 값은 보여 주기만 한다.
  function compareTable(l) {
    const o = l.other;
    if (!o) return '<p class="meta">이 품목을 판 다른 판매가 없어 견줄 것이 없습니다.</p>';
    const comparable = l.cost !== null && o.cost !== null;
    const dearer = (x) => comparable && x.unit_cost * BigInt(o.qty) > o.cost;
    const lots = (s) => s.lots.map((x) => `${x.in_on} · ${num(x.qty)}${esc(s.unit)} · ${x.unit_cost === null ? UNKNOWN : won(x.unit_cost)}${s === l && dearer(x) ? ' <span class="tag amber">더 비싼 묶음</span>' : ''}`).join('<br>');
    const line = (label, value) => `<tr><th>${label}</th><td class="num">${value(l)}</td><td class="num">${value(o)}</td></tr>`;
    const perOne = (key) => (s) => (s[key] === null ? UNKNOWN : each(s[key], s.qty));
    let says = '원가를 모르는 묶음이 있어 견주지 못합니다.';
    if (comparable) {
      const count = l.qty * o.qty;
      const gapOf = (key) => l[key] * BigInt(o.qty) - o[key] * BigInt(l.qty);
      const [margin, cost, price] = [gapOf('margin'), gapOf('cost'), BigInt(l.unit_price) - BigInt(o.unit_price)];
      const left = margin === 0n ? '한 개에 남은 것이 같습니다.' : `한 개에 ${each(abs(margin), count)} ${margin < 0n ? '덜' : '더'} 남았습니다.`;
      const priceSays = price === 0n ? '같고' : `${won(abs(price))} ${price > 0n ? '높고' : '낮고'}`;
      const costSays = cost === 0n ? '같습니다' : `${each(abs(cost), count)} ${cost > 0n ? '높습니다' : '낮습니다'}`;
      says = `${left} 판매 단가는 ${priceSays}, 한 개의 원가는 ${costSays}.`;
    }
    return `<h3>가장 최근의 다른 판매와 견주기</h3>
<table data-compare="${o.sale_id}"><thead><tr><th></th><th class="num">이 판매<br>${l.on} · ${esc(l.partner_name)}</th><th class="num"><a href="/margins/${o.sale_id}">판매 ${o.sale_id}</a><br>${o.on} · ${esc(o.partner_name)}</th></tr></thead><tbody>
${line('수량', (s) => `${num(s.qty)}${esc(s.unit)}`)}
${line('판매 단가', (s) => won(BigInt(s.unit_price)))}
${line('한 개의 원가', perOne('cost'))}
${line('한 개의 차익', perOne('margin'))}
${line('덜어 낸 묶음', lots)}
</tbody></table>
<p>${says}</p>`;
  }

  function linePart(l) {
    if (l.item_id === null) return `<p>${NO_GOODS} 물건이 없어 원가도 묶음도 없습니다. 금액만 더합니다.</p>`;
    const lot = (x) => `<tr data-lot="${x.lot_id}" data-qty="${x.qty}"><td class="day" data-label="들어온 날">${x.in_on}</td><td class="num" data-label="수량">${num(x.qty)}${esc(l.unit)}</td><td class="num" data-label="한 개의 원가">${x.unit_cost === null ? UNKNOWN : won(x.unit_cost)}</td><td class="num" data-label="원가">${x.unit_cost === null ? '-' : won(BigInt(x.qty) * x.unit_cost)}</td></tr>`;
    return `<section data-item="${l.item_id}"${attrs(l)}><h2>${esc(l.item_name)} <span class="meta">${num(l.qty)}${esc(l.unit)} × ${won(BigInt(l.unit_price))}</span></h2>
<p>판매 금액 ${won(l.amount)} · 원가 ${l.cost === null ? UNKNOWN : won(l.cost)} · 차익 ${l.margin === null ? '<span class="meta">계산하지 않음</span>' : `<b>${won(l.margin)}</b>`}${isLosing(l.kind, l.margin) ? ` ${LOSING}` : ''}</p>
<h3>${l.qty < 0 ? '되돌아온 묶음' : '덜어 낸 묶음'}</h3>
<table class="cards"><thead><tr><th>들어온 날</th><th class="num">수량</th><th class="num">한 개의 원가</th><th class="num">원가</th></tr></thead><tbody>
${l.lots.map(lot).join('\n')}
</tbody></table>
${l.kind === 'sale' ? compareTable(l) : ''}</section>`;
  }

  r.get('/margins/:id', async (req, res) => {
    const found = await findMargin(pool, req.params.id);
    if (!found) return notFound(req, res);
    const { head, lines, total, reversals, net } = found;
    const title = `판매 ${head.id}의 차익${head.kind === 'sale' ? '' : ` (${SALE_KINDS[head.kind]})`}`;
    const sumLine = (s) => (s.unknown > 0 ? `${UNKNOWN} 원가를 모르는 묶음이 섞여 있어 차익을 계산하지 않습니다.` : `판매 금액 ${won(s.amount)} - 원가 ${won(s.cost)} = 차익 <b>${won(s.margin)}</b>`);
    const reversed = reversals.length === 0 ? '' : `
<h3>되돌린 것</h3><ul>${reversals.map((b) => `<li><a href="/margins/${b.key}">판매 ${b.key}</a> · ${SALE_KINDS[b.rows[0].kind]} · ${b.rows[0].on}${b.unknown > 0 ? '' : ` · 차익 ${won(b.margin)}`}</li>`).join('')}</ul>
<p>되돌린 것까지 더하면: ${sumLine(net)}</p>`;
    return res.send(layout(req, {
      title, active: 'margins',
      body: `<p class="meta"><a href="/margins?month=${head.on.slice(0, 7)}">판매차익</a></p>
<h1>${title}</h1>
<p class="meta">${head.on} · ${esc(head.partner_name)}${head.order_id === null ? '' : ` · <a href="/orders/${head.order_id}">${esc(head.order_no)}</a> · <a href="/shipments/${head.shipment_id}/cost">출하의 원가</a>`}${head.reverses_sale_id === null ? '' : ` · <a href="/margins/${head.reverses_sale_id}">원래 판매 (${head.reverses_sale_id}번)</a>`}</p>
${NOTICE}
<section class="card"><p>${sumLine(total)}</p>${reversed}</section>
${lines.map(linePart).join('\n')}`,
    }));
  });

  return r;
}
