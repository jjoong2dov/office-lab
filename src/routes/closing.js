// 마감과 정정 화면. 보는 것은 경영지원팀과 마감 담당(canReadClosing), 마감은 마감 담당(canCloseMonth), 정정은 경영지원팀(canCorrect).
// 응답 순서: 403 → 400 → 404 → 409. 하려다 거부된 것은 기록한다.
import express from 'express';
import { requireLogin } from '../auth.js';
import { record } from '../audit.js';
import {
  AMOUNT_MAX, CORRECTION_KINDS, ClosingError, EVIDENCE_MAX, closeMonth, closingBoard, createCorrection, findClose, isStockKind, lastClosedDay, listCorrections,
} from '../closing.js';
import { COUNT_STATUS } from '../counts.js';
import { ClosedMonthError } from '../db.js';
import { DUE_DAYS } from '../dues.js';
import { listItems, listPartners, listWarehouses } from '../items.js';
import { canCloseMonth, canCorrect, canReadClosing, canReadCounts } from '../policy.js';
import { isMonth } from '../sales.js';
import { NOTE_MAX, QTY_MAX, StockError } from '../stock.js';
import { layout, esc, csrfField, fmtDate, notFound } from '../views.js';

const FIELDS = ['kind', 'original_on', 'item', 'warehouse', 'qty', 'partner', 'amount', 'reason', 'evidence_no'];
// 요청에서 쓰는 칸만, 글자 하나인 것만 읽는다.
const pick = (from, fields) => Object.fromEntries(fields.map((k) => [k, typeof from?.[k] === 'string' ? from[k] : '']));

const num = (n) => BigInt(n).toLocaleString('ko-KR');
const won = (n) => `${num(n)}원`;
const errorLine = (error) => (error ? `<p class="error" role="alert">${esc(error)}</p>` : '');
const options = (list, value) => list.map(([v, label]) => `<option value="${esc(v)}"${String(v) === value ? ' selected' : ''}>${esc(label)}</option>`).join('');
const choose = '<option value="">골라 주세요</option>';
const NOTICE = '<p class="notice">여기의 마감은 이 예제 안의 약속입니다. 회계 결산과 세금 신고의 마감은 회계 담당자에게 확인하세요.</p>';

// 정정으로 생긴 줄의 딱지. 재고 기록과 판매 목록이 같이 쓴다. 정정 목록을 볼 수 없는 사람에게는 링크가 없다.
export function correctionMark(user, id, originalOn) {
  const label = `${Number(originalOn.slice(5, 7))}월 정정`;
  return canReadClosing(user) ? `<a class="tag amber" href="/corrections#correction-${id}" title="원래 날짜 ${originalOn}">${label}</a>`
    : `<span class="tag amber" title="원래 날짜 ${originalOn}">${label}</span>`;
}

const driftMark = (n) => (n === 0 ? '다시 센 값과 같음' : `<span class="tag red">다름</span> ${n}칸`);

function correctionTable(list) {
  const what = (c) => (isStockKind(c.kind)
    ? `<a href="/stock/${c.item_id}?warehouse=${c.warehouse_id}">${esc(c.item)}</a> <span class="meta">${esc(c.warehouse)}</span>`
    : `<a href="/sales/${c.sale_id}">${esc(c.partner)}</a>`);
  const size = (c) => (isStockKind(c.kind) ? `${c.kind === 'stock_in' ? '+' : '-'}${num(c.qty)}${esc(c.unit)}` : won(c.amount));
  const row = (c) => `<tr id="correction-${c.id}" data-correction="${c.id}"><td class="day" data-label="원래 날짜"><b>${c.original_on}</b></td><td class="day" data-label="적은 날짜">${c.created_on}</td><td data-label="종류">${CORRECTION_KINDS[c.kind]}</td><td data-label="무엇을">${what(c)}</td><td class="num" data-label="수량·금액">${size(c)}</td><td class="reason" data-label="이유">${esc(c.reason)}</td><td class="reason" data-label="근거 번호">${esc(c.evidence_no)}</td><td data-label="적은 사람">${esc(c.actor)}</td></tr>`;
  return list.length === 0 ? '<div class="card"><p class="meta">정정이 없습니다.</p></div>'
    : `<table class="cards"><thead><tr><th>원래 날짜</th><th>적은 날짜</th><th>종류</th><th>무엇을</th><th class="num">수량·금액</th><th>이유</th><th>근거 번호</th><th>적은 사람</th></tr></thead><tbody>
${list.map(row).join('\n')}
</tbody></table>`;
}

export function closingRoutes(pool) {
  const r = express.Router();
  r.use(['/closing', '/corrections'], requireLogin);

  const refuse = (req, res, message) => res.status(403).send(layout(req, {
    title: '할 수 없음', active: 'closing', body: `<div class="empty"><h1>할 수 없습니다</h1><p>${message}</p><p><a href="/">홈으로</a></p></div>`,
  }));
  const canRead = (req, res) => {
    if (canReadClosing(req.user)) return true;
    refuse(req, res, '마감과 정정은 경영지원팀만 볼 수 있습니다.');
    return false;
  };
  const canWrite = async (req, res) => {
    if (canCorrect(req.user)) return true;
    await record(pool, req, { action: 'correction.create', resourceType: 'correction', result: 'denied' });
    refuse(req, res, '정정은 경영지원팀만 적을 수 있습니다.');
    return false;
  };

  // work 를 하고 to 로 보낸다. 업무 오류면 page(오류 말) 를 그 응답 코드로 보여 준다.
  async function run(res, work, to, page) {
    try {
      await work();
    } catch (e) {
      if (!(e instanceof ClosingError || e instanceof StockError || e instanceof ClosedMonthError)) throw e;
      return res.status(e.status).send(await page(e.message));
    }
    return res.redirect(to);
  }

  // ── 마감 ───────────────────────────────────
  function checklist(req, { next, checks: { shipments, returns, counts } }) {
    const part = (title, list, empty) => `<h3>${title} ${list.length}건</h3>\n${list.length ? `<ul class="ships">${list.join('\n')}</ul>` : `<p class="meta">${empty}</p>`}`;
    const blocked = shipments.length > 0;
    const countName = (c) => `${c.id}번 ${esc(c.warehouse)}`;
    const button = !canCloseMonth(req.user) ? '<p class="meta">마감은 마감 담당이 합니다.</p>'
      : blocked ? '<p class="notice">판매로 적지 않은 출하가 있어 마감할 수 없습니다. <a href="/sales">판매 화면</a>에서 먼저 적어 주세요.</p>'
        : `<form method="post" action="/closing">${csrfField(req)}<input type="hidden" name="month" value="${next}">
<p class="notice">마감은 풀 수 없습니다. 마감하면 ${next} 과 그 앞의 날짜로는 재고도 판매도 적을 수 없고, 빠진 것은 정정으로만 넣습니다.</p>
<button class="primary">${next} 마감하기</button></form>`;
    return `<section class="card" data-next="${next}"><h2>${next} 마감 전 확인</h2>
${part('판매로 적지 않은 출하', shipments.map((s) => `<li><a href="/orders/${s.order_id}#shipment-${s.id}">${esc(s.order_no)}</a> · ${s.shipped_on} · ${esc(s.partner_name)} · ${won(s.amount)}</li>`), '모두 적었습니다.')}
${part('검수 대기인 반품', returns.map((l) => `<li><a href="/returns">${esc(l.item_name)} ${num(l.qty)}${esc(l.unit)}</a> · ${l.returned_on} · ${esc(l.partner_name)}</li>`), '없습니다.')}
${part('끝나지 않은 재고 조사', counts.map((c) => `<li>${canReadCounts(req.user) ? `<a href="/counts/${c.id}">${countName(c)}</a>` : countName(c)} · ${c.started_on} 시작 · ${COUNT_STATUS[c.status]}</li>`), '없습니다.')}
<p class="meta">반품과 재고 조사는 남아 있어도 마감할 수 있습니다. 나중에 정하면 그날 날짜로 재고에 들어갑니다.</p>
${button}</section>`;
  }

  async function closingPage(req, error = '') {
    const board = await closingBoard(pool);
    const row = (m) => `<tr data-month="${m.month}" data-closed="${m.closed}"><td class="day" data-label="달">${m.closed ? `<a href="/closing/${m.month}">${m.month}</a>` : m.month}</td><td data-label="상태">${m.closed ? '마감함' : '<span class="tag gray">마감 전</span>'}</td><td class="num" data-label="판매 합계">${won(m.sales_total)}<br><span class="meta">${m.sales_count}줄</span></td>${m.closed
      ? `<td data-label="마감한 사람">${esc(m.closer)}<br><span class="meta">${fmtDate(m.closed_at)}</span></td><td data-label="다시 세기" data-drift="${m.drift}">${driftMark(m.drift)}</td>`
      : '<td data-label="마감한 사람"></td><td data-label="다시 세기"></td>'}</tr>`;
    return layout(req, {
      title: '마감', active: 'closing',
      body: `<div class="bar"><h1>마감</h1><a class="btn ghost" href="/corrections">정정 목록</a></div>
${NOTICE}
${errorLine(error)}
${board.next ? checklist(req, board) : '<div class="card"><p class="meta">지금 마감할 달이 없습니다. 이번 달은 다음 달이 되어야 마감할 수 있습니다.</p></div>'}
${board.months.length ? `<table class="cards"><thead><tr><th>달</th><th>상태</th><th class="num">판매 합계</th><th>마감한 사람</th><th>다시 세기</th></tr></thead><tbody>
${board.months.map(row).join('\n')}
</tbody></table>
<p class="meta">마감한 달의 숫자는 마감하는 순간에 저장한 것입니다. 화면을 열 때마다 지금 기록으로 다시 세어 견줍니다. 다르면 마감한 달에 기록이 들어갔다는 뜻입니다.</p>` : ''}`,
    });
  }

  r.get('/closing', async (req, res) => {
    if (!canRead(req, res)) return;
    res.send(await closingPage(req));
  });

  r.post('/closing', async (req, res) => {
    const { month } = pick(req.body, ['month']);
    if (!canCloseMonth(req.user)) {
      await record(pool, req, { action: 'month.close', resourceType: 'month_close', result: 'denied', detail: isMonth(month) ? { month } : {} });
      refuse(req, res, '마감은 마감 담당만 할 수 있습니다.');
      return;
    }
    await run(res, () => closeMonth(pool, { month, req }), `/closing/${month}`, (error) => closingPage(req, error));
  });

  r.get('/closing/:month', async (req, res) => {
    if (!canRead(req, res)) return;
    const close = await findClose(pool, req.params.month);
    if (!close) {
      notFound(req, res);
      return;
    }
    const differs = (saved, now, show) => (String(saved) === String(now) ? '' : `<br><span class="tag red">다시 세면 ${show(now)}</span>`);
    const row = (s) => `<tr data-item="${esc(s.code)}"><td data-label="품목">${esc(s.name)} <span class="meta">${esc(s.code)}</span></td><td data-label="창고">${esc(s.warehouse)}</td><td class="num" data-label="수량">${num(s.qty)}${esc(s.unit)}${differs(s.qty, s.now, num)}</td></tr>`;
    res.send(layout(req, {
      title: `${close.month} 마감`, active: 'closing',
      body: `<p class="meta"><a href="/closing">마감</a></p>
<div class="bar"><h1>${close.month} 마감</h1>${canCorrect(req.user) ? '<a class="btn" href="/corrections/new">정정 적기</a>' : ''}</div>
${NOTICE}
<section class="card"><dl class="fields"><dt>마감한 사람</dt><dd>${esc(close.closer)} <span class="meta">${fmtDate(close.closed_at)}</span></dd>
<dt>저장한 판매 합계</dt><dd><b data-saved-total="${close.sales_total}">${won(close.sales_total)}</b> <span class="meta">${close.sales_count}줄</span>${differs(close.sales_total, close.sales.total, won)}${differs(close.sales_count, close.sales.count, (n) => `${n}줄`)}</dd>
<dt>정정까지 넣으면</dt><dd><b data-corrected-total="${close.corrected}">${won(close.corrected)}</b> <span class="meta">저장한 숫자는 바뀌지 않습니다. 정정은 적은 달의 판매에 들어 있습니다.</span></dd>
<dt>다시 세기</dt><dd data-drift="${close.drift}">${driftMark(close.drift)}${close.missing ? ` <span class="meta">저장하지 않은 품목·창고 ${close.missing}칸이 새로 생겼습니다.</span>` : ''}</dd></dl></section>
<h2>이 달을 바로잡은 정정</h2>
${correctionTable(close.corrections)}
<h2>마지막 날의 재고</h2>
${close.stocks.length ? `<table class="cards"><thead><tr><th>품목</th><th>창고</th><th class="num">수량</th></tr></thead><tbody>
${close.stocks.map(row).join('\n')}
</tbody></table>` : '<div class="card"><p class="meta">재고 기록이 없었습니다.</p></div>'}`,
    }));
  });

  // ── 정정 ───────────────────────────────────
  r.get('/corrections', async (req, res) => {
    if (!canRead(req, res)) return;
    res.send(layout(req, {
      title: '정정', active: 'closing',
      body: `<p class="meta"><a href="/closing">마감</a></p>
<div class="bar"><h1>정정</h1>${canCorrect(req.user) ? '<a class="btn" href="/corrections/new">정정 적기</a>' : ''}</div>
<p class="meta">마감한 달에서 나중에 찾은 것입니다. 재고와 판매에는 적은 날짜로 들어가 있습니다.</p>
${correctionTable(await listCorrections(pool))}`,
    }));
  });

  // 종류에 따라 칸이 다르다. 종류가 없거나 틀렸으면 종류부터 고르게 한다.
  async function newPage(req, values, error = '') {
    const kindTab = ([kind, label]) => `<a class="btn${kind === values.kind ? '' : ' ghost'}" href="/corrections/new?kind=${kind}"${kind === values.kind ? ' aria-current="page"' : ''}>${label}</a>`;
    const known = Object.hasOwn(CORRECTION_KINDS, values.kind);
    const last = await lastClosedDay(pool);
    const stopped = (x) => (x.stopped_at ? ' - 사용 중지' : '');
    const stockFields = async () => {
      const [items, warehouses] = await Promise.all([listItems(pool), listWarehouses(pool)]);
      return `<label>품목 <select name="item" required>${choose}${options(items.map((i) => [i.id, `${i.code} ${i.name} (${i.unit})${stopped(i)}`]), values.item)}</select></label>
<label>창고 <select name="warehouse" required>${choose}${options(warehouses.map((w) => [w.id, w.name]), values.warehouse)}</select></label>
<label>수량 <input type="number" name="qty" value="${esc(values.qty)}" min="1" max="${QTY_MAX}" step="1" required></label>`;
    };
    const saleFields = async () => {
      const partners = (await listPartners(pool)).filter((p) => p.kind !== 'supplier');
      return `<label>거래처 <select name="partner" required>${choose}${options(partners.map((p) => [p.id, `${p.name}${stopped(p)}`]), values.partner)}</select></label>
<label>금액 <small>(원, 세금은 넣지 않은 금액${values.kind === 'sale_wrong' ? '. 많이 적었으면 줄일 만큼 음수로' : ''})</small> <input type="number" name="amount" value="${esc(values.amount)}" min="${values.kind === 'sale_wrong' ? -AMOUNT_MAX : 1}" max="${AMOUNT_MAX}" step="1" required></label>`;
    };
    const form = async () => `<form class="card" method="post" action="/corrections">${csrfField(req)}<input type="hidden" name="kind" value="${values.kind}">
<label>원래 날짜 <input type="date" name="original_on" value="${esc(values.original_on)}" max="${last}" required></label>
${isStockKind(values.kind) ? await stockFields() : await saleFields()}
<label>이유 <input name="reason" value="${esc(values.reason)}" maxlength="${NOTE_MAX}" required></label>
<label>근거 번호 <small>(거래명세서 번호 같은 것)</small> <input name="evidence_no" value="${esc(values.evidence_no)}" maxlength="${EVIDENCE_MAX}" required></label>
<p class="notice">${isStockKind(values.kind) ? '재고' : '판매'}에는 오늘 날짜로 들어갑니다.${isStockKind(values.kind) ? '' : ` 부가세를 더한 받을 돈도 같이 생기고, 받을 날은 원래 날짜부터 ${DUE_DAYS}일째입니다. 줄이는 정정은 돌려줄 돈이 됩니다.`} 고치거나 지울 수 없습니다. 같은 종류에 같은 근거 번호는 한 번만 됩니다.</p>
<button class="primary">정정 적기</button></form>`;
    return layout(req, {
      title: '정정 적기', active: 'closing',
      body: `<p class="meta"><a href="/corrections">정정</a></p>
<h1>정정 적기</h1>
${errorLine(error)}
<div class="row tabs">${Object.entries(CORRECTION_KINDS).map(kindTab).join('')}</div>
${last === null ? '<div class="card"><p class="meta">아직 마감한 달이 없습니다. 빠진 거래는 그 날짜로 적으세요.</p></div>'
    : known ? await form() : '<div class="card"><p class="meta">무엇을 바로잡는지 골라 주세요.</p></div>'}`,
    });
  }

  r.get('/corrections/new', async (req, res) => {
    if (!await canWrite(req, res)) return;
    res.send(await newPage(req, pick(req.query, FIELDS)));
  });

  r.post('/corrections', async (req, res) => {
    if (!await canWrite(req, res)) return;
    const values = pick(req.body, FIELDS);
    await run(res, () => createCorrection(pool, { values, req }), '/corrections', (error) => newPage(req, values, error));
  });

  return r;
}
