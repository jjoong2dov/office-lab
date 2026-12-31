// 재고 화면. 보는 것은 로그인한 직원 모두, 적고 되돌리는 것은 재고 담당(canManageItems)만.
// 응답 순서: 404(없는 번호) → 403 → 400 → 409. 거부(403)는 기록한다.
import express from 'express';
import { requireLogin } from '../auth.js';
import { record } from '../audit.js';
import { ClosedMonthError, readTx } from '../db.js';
import { findItem, listItems, listWarehouses } from '../items.js';
import { canManageItems, canReadCounts } from '../policy.js';
import { openPurchasesByItem } from '../purchase.js';
import { countIncoming } from '../reorder.js';
import { waitingByItem } from '../returns.js';
import {
  ENTRY_KINDS, MOVE_KINDS, NOTE_MAX, QTY_MAX, StockError, findEntry, isLow, movableItems, reverseEntry, stockHistory,
  todayInSeoul, totalOf, writeEntry,
} from '../stock.js';
import { layout, esc, csrfField, notFound } from '../views.js';
import { correctionMark } from './closing.js';

const FIELDS = ['item', 'warehouse', 'kind', 'qty', 'on', 'note'];
// 요청에서 쓰는 칸만, 글자 하나인 것만 읽는다.
const pick = (from, fields) => Object.fromEntries(fields.map((k) => [k, typeof from?.[k] === 'string' ? from[k] : '']));

const num = (n) => n.toLocaleString('ko-KR');
const signed = (n) => (n > 0 ? `+${num(n)}` : num(n));
const errorLine = (error) => (error ? `<p class="error" role="alert">${esc(error)}</p>` : '');
const options = (list, value) => list.map(([v, label]) => `<option value="${esc(v)}"${String(v) === value ? ' selected' : ''}>${esc(label)}</option>`).join('');
const choose = '<option value="">골라 주세요</option>';
const stoppedTag = (item) => (item.stopped_at ? ' <span class="tag gray">사용 중지</span>' : '');

// 살펴보지 않은 반품. 재고 수량과 합계에는 들어 있지 않다.
const waitingMark = (qty) => (qty ? ` <a class="tag amber" href="/returns" data-waiting="${qty}">검수 대기 ${num(qty)}</a>` : '');

export function stockRoutes(pool) {
  const r = express.Router();
  r.use('/stock', requireLogin);

  // 재고 담당이 아니면 거부를 기록하고 403 으로 답한다. 해도 되면 true.
  async function allowed(req, res, action, id = null) {
    if (canManageItems(req.user)) return true;
    await record(pool, req, { action, resourceType: 'stock_entry', resourceId: id, result: 'denied' });
    res.status(403).send(layout(req, {
      title: '할 수 없음', active: 'stock',
      body: '<div class="empty"><h1>할 수 없습니다</h1><p>재고는 재고 담당만 적고 되돌릴 수 있습니다.</p><p><a href="/stock">재고로</a></p></div>',
    }));
    return false;
  }

  // work 를 하고 to 로 보낸다. 업무 오류면 page(오류 말) 를 그 응답 코드로 보여 준다.
  async function run(res, work, to, page) {
    try {
      await work();
    } catch (e) {
      if (!(e instanceof StockError || e instanceof ClosedMonthError)) throw e;
      return res.status(e.status).send(await page(e.message));
    }
    return res.redirect(to);
  }

  // ── 목록 ───────────────────────────────────
  r.get('/stock', async (req, res) => {
    const q = pick(req.query, ['q']).q.replace(/\p{Cc}/gu, '').trim().slice(0, 100);
    const lowOnly = req.query.low === '1';
    // 재고와 오는 중은 같은 순간의 것으로 읽는다 (79편)
    const { found, open, today } = await readTx(pool, async (db) => ({ found: await listItems(db, q), open: await openPurchasesByItem(db), today: await todayInSeoul(db) }));
    const [warehouses, waiting] = await Promise.all([listWarehouses(pool), waitingByItem(pool)]);
    const incomingMark = (i) => {
      const n = countIncoming(open.get(i.id) ?? [], today);
      return n > 0 ? `<span class="tag amber" data-incoming="${n}">오는 중 ${num(n)}${esc(i.unit)}</span> ` : '';
    };
    const items = lowOnly ? found.filter(isLow) : found;
    const query = new URLSearchParams();
    if (q) query.set('q', q);
    if (!lowOnly) query.set('low', '1');
    const row = (i) => `<tr data-item="${esc(i.code)}"><td data-label="코드"><a href="/items/${i.id}">${esc(i.code)}</a></td><td data-label="이름">${esc(i.name)}${stoppedTag(i)}${waitingMark(waiting.get(i.id))}</td>
${warehouses.map((w) => `<td data-qty="${esc(w.name)}" class="num" data-label="${esc(w.name)}"><a href="/stock/${i.id}?warehouse=${w.id}">${num(i.stock[w.id] ?? 0)}</a></td>`).join('')}
<td data-total="${totalOf(i)}" class="num" data-label="합계">${isLow(i) ? `<span class="tag red">부족</span> ${incomingMark(i)}` : ''}<b>${num(totalOf(i))}</b> ${esc(i.unit)}</td><td class="num" data-label="기준">${i.low_at === null ? '' : num(i.low_at)}</td></tr>`;
    const empty = lowOnly ? '부족한 품목이 없습니다.' : q ? '찾는 품목이 없습니다.' : '품목이 없습니다.';
    res.send(layout(req, {
      title: '재고', active: 'stock',
      body: `<div class="bar"><h1>재고</h1>${canManageItems(req.user) ? '<a class="btn" href="/stock/new">들어옴·나감 적기</a>' : ''}</div>
<p class="meta">숫자를 누르면 왜 그 숫자인지 나옵니다. 검수 대기는 돌아왔지만 아직 살펴보지 않은 반품이고, 재고와 합계에 들어 있지 않습니다.</p>
<form class="row search" method="get" action="/stock">${lowOnly ? '<input type="hidden" name="low" value="1">' : ''}<input name="q" value="${esc(q)}" maxlength="100" aria-label="이름이나 코드" placeholder="이름이나 코드"><button class="btn ghost">찾기</button>
<a href="/stock?${esc(query)}">${lowOnly ? '부족하지 않은 것도 보기' : '부족한 것만 보기'}</a></form>
${items.length ? `<table class="cards"><thead><tr><th>코드</th><th>이름</th>${warehouses.map((w) => `<th class="num">${esc(w.name)}</th>`).join('')}<th class="num">합계</th><th class="num">부족 기준</th></tr></thead><tbody>
${items.map(row).join('\n')}
</tbody></table>` : `<div class="card"><p class="meta">${empty}</p></div>`}`,
    }));
  });

  // ── 적기. /stock/:id 보다 먼저 와야 new 를 번호로 읽지 않는다 ──
  async function newPage(req, values, error = '') {
    const [items, warehouses, today] = await Promise.all([movableItems(pool), listWarehouses(pool), todayInSeoul(pool)]);
    const label = (i) => `${i.code} ${i.name} (${i.unit})${i.stopped_at ? ' - 사용 중지, 나감만' : ''}`;
    return layout(req, {
      title: '들어옴·나감 적기', active: 'stock',
      body: `<p class="meta"><a href="/stock">재고</a></p>
<h1>들어옴·나감 적기</h1>
${errorLine(error)}
<form class="card" method="post" action="/stock">${csrfField(req)}
<label>종류 <select name="kind" required>${choose}${options(Object.entries(MOVE_KINDS), values.kind)}</select></label>
<label>품목 <select name="item" required>${choose}${options(items.map((i) => [i.id, label(i)]), values.item)}</select></label>
<label>창고 <select name="warehouse" required>${choose}${options(warehouses.map((w) => [w.id, w.name]), values.warehouse)}</select></label>
<label>수량 <input type="number" name="qty" value="${esc(values.qty)}" min="1" max="${QTY_MAX}" step="1" required></label>
<label>날짜 <input type="date" name="on" value="${esc(values.on)}" max="${today}" required></label>
<label>이유 <input name="note" value="${esc(values.note)}" maxlength="${NOTE_MAX}" required></label>
<p class="notice">적은 줄은 고치거나 지울 수 없습니다. 잘못 적었으면 되돌리고 새로 적습니다.</p>
<button class="primary">적기</button></form>`,
    });
  }

  // 거부 기록에 쓸 이름. 종류가 없거나 틀렸으면 나감으로 적는다.
  const actionOf = (kind) => (kind === 'in' ? 'stock.in' : 'stock.out');

  r.get('/stock/new', async (req, res) => {
    const values = pick(req.query, FIELDS);
    if (!await allowed(req, res, actionOf(values.kind))) return;
    values.on ||= await todayInSeoul(pool);
    res.send(await newPage(req, values));
  });

  r.post('/stock', async (req, res) => {
    const values = pick(req.body, FIELDS);
    if (!await allowed(req, res, actionOf(values.kind))) return;
    await run(res, () => writeEntry(pool, { values, req }), `/stock/${values.item}?warehouse=${values.warehouse}`, (error) => newPage(req, values, error));
  });

  // ── 한 품목·창고의 기록 ───────────────────────
  // undo 는 되돌리다 막힌 줄의 { id, note }. 그 줄의 폼을 펼쳐 쓰던 이유를 보여 준다.
  async function historyPage(req, item, warehouse, warehouses, { error = '', undo = null } = {}) {
    const entries = await stockHistory(pool, item.id, warehouse.id);
    const now = entries.reduce((sum, e) => sum + e.qty, 0);
    const manage = canManageItems(req.user);
    const jump = (id, label) => `<br><a href="#entry-${id}">${label} (${id}번)</a>`;
    const undoCell = (e) => {
      if (!Object.hasOwn(MOVE_KINDS, e.kind) || e.reverses_id || e.reversed_by || e.bundle_id) return '<td data-label="되돌리기"></td>';
      const mine = undo?.id === e.id;
      return `<td data-label="되돌리기"><details${mine ? ' open' : ''}><summary>되돌리기</summary>
<form method="post" action="/stock/entries/${e.id}/reverse">${csrfField(req)}
<label>이유 (비워도 됩니다) <input name="note" value="${esc(mine ? undo.note : '')}" maxlength="${NOTE_MAX}"></label>
<button class="btn danger">반대 줄 더하기</button></form></details></td>`;
    };
    // 주문이나 발주에서 생긴 줄은 이유 대신 그 번호로 가는 링크를, 재고 조사와 정정의 줄은 이유와 링크를 같이 보여 준다.
    // 재고 조사를 볼 수 없는 사람에게는 링크 없이 번호만 보인다.
    const countMark = (id) => (canReadCounts(req.user) ? `<a href="/counts/${id}">재고 조사 ${id}번</a>` : `<span class="meta">재고 조사 ${id}번</span>`);
    // 세트를 만들고 푼 줄(80편)은 이유가 그 세트로 가는 링크다. 여기서는 되돌리지 못한다.
    const why = (e) => (e.bundle_id ? `<a href="/bundles/${e.bundle_id}?warehouse=${e.warehouse_id}">${esc(e.note)}</a>` : e.order_id ? `<a href="/orders/${e.order_id}">${esc(e.order_no)}</a>`
      : e.purchase_id ? `<a href="/purchases/${e.purchase_id}">${esc(e.po_no)}</a>`
        : e.count_id ? `${esc(e.note)}<br>${countMark(e.count_id)}`
          : e.correction_id ? `${esc(e.note)}<br>${correctionMark(req.user, e.correction_id, e.original_on)}` : esc(e.note));
    const row = (e) => `<tr data-entry="${e.id}" data-balance="${e.balance}" id="entry-${e.id}"><td class="day" data-label="날짜">${e.on_day}${e.written_on === e.on_day ? '' : `<br><span class="meta">${e.written_on} 적음</span>`}</td>
<td data-label="종류">${ENTRY_KINDS[e.kind]}${e.reverses_id ? ` 되돌림${jump(e.reverses_id, '원래 줄')}` : ''}${e.reversed_by ? jump(e.reversed_by, '되돌린 줄') : ''}</td>
<td class="num" data-label="수량">${signed(e.qty)}</td><td class="reason" data-label="이유">${why(e)}</td><td data-label="적은 사람">${esc(e.actor)}</td><td class="num" data-label="남은 수량"><b>${num(e.balance)}</b></td>${manage ? undoCell(e) : ''}</tr>`;
    const writeLink = (kind) => `<a class="btn${kind === 'in' ? ' ghost' : ''}" href="/stock/new?item=${item.id}&amp;warehouse=${warehouse.id}&amp;kind=${kind}">${MOVE_KINDS[kind]} 적기</a>`;
    const tab = (w) => {
      const here = w.id === warehouse.id;
      return `<a class="btn${here ? '' : ' ghost'}" href="/stock/${item.id}?warehouse=${w.id}"${here ? ' aria-current="page"' : ''}>${esc(w.name)}</a>`;
    };
    return layout(req, {
      title: `${item.name} 재고`, active: 'stock',
      body: `<p class="meta"><a href="/stock">재고</a></p>
<div class="bar"><h1>${esc(item.name)}${stoppedTag(item)}</h1>${manage ? `<div class="row">${item.stopped_at ? '' : writeLink('in')}${writeLink('out')}</div>` : ''}</div>
<div class="row tabs">${warehouses.map(tab).join('')}</div>
${errorLine(error)}
<p class="total">지금 <strong data-stock="${now}">${num(now)}</strong> ${esc(item.unit)}</p>
${item.tracks_expiry ? '<p class="meta">만료일을 챙기는 품목입니다. 들어옴으로 넣은 것은 <a href="/expiry">곧 만료</a>에서 만료일을 적어야 출하할 수 있습니다. 나감은 만료일이 이른 것부터 빠지고, 모르는 것은 맨 뒤입니다.</p>' : ''}
${entries.length ? `<table class="cards"><thead><tr><th>날짜</th><th>종류</th><th class="num">수량</th><th>이유</th><th>적은 사람</th><th class="num">남은 수량</th>${manage ? '<th>되돌리기</th>' : ''}</tr></thead><tbody>
${entries.map(row).join('\n')}
</tbody></table>` : '<div class="card"><p class="meta">이 창고에는 재고 기록이 없습니다.</p></div>'}`,
    });
  }

  // 창고를 주지 않으면 첫 창고를 보여 준다. 없는 창고면 404.
  r.get('/stock/:id', async (req, res) => {
    const [item, warehouses] = await Promise.all([findItem(pool, req.params.id), listWarehouses(pool)]);
    const wanted = req.query.warehouse;
    const warehouse = wanted === undefined ? warehouses[0] : warehouses.find((w) => w.id === wanted);
    if (!item || !warehouse) return notFound(req, res);
    res.send(await historyPage(req, item, warehouse, warehouses));
  });

  r.post('/stock/entries/:id/reverse', async (req, res) => {
    const entry = await findEntry(pool, req.params.id);
    if (!entry) return notFound(req, res);
    if (!await allowed(req, res, 'stock.reverse', entry.id)) return;
    const { note } = pick(req.body, ['note']);
    await run(res, () => reverseEntry(pool, { entry, note, req }), `/stock/${entry.item_id}?warehouse=${entry.warehouse_id}`, async (error) => {
      const [item, warehouses] = await Promise.all([findItem(pool, entry.item_id), listWarehouses(pool)]);
      const warehouse = warehouses.find((w) => w.id === entry.warehouse_id);
      return historyPage(req, item, warehouse, warehouses, { error, undo: { id: entry.id, note } });
    });
  });

  return r;
}
