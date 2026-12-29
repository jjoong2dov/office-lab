// 재고 조사 화면. 보는 것은 재고 담당과 재고 조사 승인자(canReadCounts), 세는 것은 재고 담당(canCountStock), 승인·반려는 canApproveCount.
// 응답 순서: 403(재고 조사를 볼 수 없는 사람) → 404(없는 번호) → 403(그 일을 할 사람이 아님) → 400 → 409. 거부(403)는 기록한다.
// 안 센 줄의 화면 수량은 어떤 화면에도, 오류 말에도 넣지 않는다.
import express from 'express';
import { requireLogin } from '../auth.js';
import { record } from '../audit.js';
import {
  COUNT_STATUS, CountError, addItem, addableItems, approveCount, cancelCount, findCount, listCounts, rejectCount, startCount, submitCount,
  writeLine, writeReason,
} from '../counts.js';
import { ClosedMonthError } from '../db.js';
import { listWarehouses } from '../items.js';
import { canApproveCount, canCountStock, canReadCounts } from '../policy.js';
import { NOTE_MAX, QTY_MAX, StockError } from '../stock.js';
import { layout, esc, csrfField, fmtDate, notFound } from '../views.js';

// 요청에서 쓰는 칸만, 글자 하나인 것만 읽는다.
const pick = (from, fields) => Object.fromEntries(fields.map((k) => [k, typeof from?.[k] === 'string' ? from[k] : '']));

const num = (n) => n.toLocaleString('ko-KR');
const signed = (n) => (n > 0 ? `+${num(n)}` : num(n));
const errorLine = (error) => (error ? `<p class="error" role="alert">${esc(error)}</p>` : '');
const TAG_STYLE = { counting: ' amber', submitted: ' amber', approved: '', cancelled: ' gray' };
const statusTag = (status) => `<span class="tag${TAG_STYLE[status]}">${COUNT_STATUS[status]}</span>`;
const stoppedTag = (item) => (item.stopped_at ? ' <span class="tag gray">사용 중지</span>' : '');

// 거부 기록에 쓸 이름. 줄을 적는 세 주소는 count.write 하나로 적는다.
function actionOf(req) {
  if (req.method !== 'POST') return 'count.read';
  const last = req.path.split('/').filter(Boolean).pop();
  if (last === 'counts') return 'count.start';
  return ['submit', 'cancel', 'approve', 'reject'].includes(last) ? `count.${last}` : 'count.write';
}

export function countRoutes(pool) {
  const r = express.Router();

  async function deny(req, res, message, id = null) {
    await record(pool, req, { action: actionOf(req), resourceType: 'stock_count', resourceId: id, result: 'denied' });
    const back = canReadCounts(req.user) ? '<a href="/counts">재고 조사로</a>' : '<a href="/">홈으로</a>';
    res.status(403).send(layout(req, {
      title: '할 수 없음', active: 'counts', body: `<div class="empty"><h1>할 수 없습니다</h1><p>${esc(message)}</p><p>${back}</p></div>`,
    }));
  }

  r.get(['/counts', '/counts/:id'], requireLogin, readersOnly);
  r.post(['/counts', '/counts/:id/:what'], requireLogin, readersOnly);
  async function readersOnly(req, res, next) {
    if (canReadCounts(req.user)) return next();
    return deny(req, res, '재고 조사는 재고 담당과 재고 조사 승인자만 볼 수 있습니다.');
  }

  // work 를 하고 to(결과) 로 보낸다. 업무 오류면 page(오류 말) 를 그 응답 코드로 보여 준다. 403 은 기록한다.
  async function run(req, res, work, to, page) {
    let result;
    try {
      result = await work();
    } catch (e) {
      if (!(e instanceof CountError || e instanceof StockError || e instanceof ClosedMonthError)) throw e;
      if (e.status === 403) return deny(req, res, e.message, req.params.id);
      return res.status(e.status).send(await page(e.message));
    }
    return res.redirect(to(result));
  }

  // ── 목록과 시작 ───────────────────────────────
  async function listPage(req, { error = '', warehouse = '' } = {}) {
    const [counts, warehouses] = await Promise.all([listCounts(pool), listWarehouses(pool)]);
    const options = warehouses.map((w) => `<option value="${w.id}"${w.id === warehouse ? ' selected' : ''}>${esc(w.name)}</option>`).join('');
    const row = (c) => `<tr><td data-label="조사"><a href="/counts/${c.id}">${c.id}번</a></td><td data-label="창고">${esc(c.warehouse)}</td><td data-label="상태">${statusTag(c.status)}</td><td data-label="시작">${fmtDate(c.started_at)}<br><span class="meta">${esc(c.starter)}</span></td><td class="num" data-label="센 품목">${c.counted} / ${c.total}</td><td class="num" data-label="차이">${c.differs}</td></tr>`;
    return layout(req, {
      title: '재고 조사', active: 'counts',
      body: `<h1>재고 조사</h1>
<p class="meta">창고에서 직접 센 수량을 화면의 수량과 견줍니다. 차이는 다른 사람이 승인한 다음에 재고에 반영됩니다.</p>
${errorLine(error)}
${canCountStock(req.user) ? `<form class="card" method="post" action="/counts">${csrfField(req)}
<label>창고 <select name="warehouse" required><option value="">골라 주세요</option>${options}</select></label>
<button class="primary">조사 시작</button></form>` : ''}
${counts.length ? `<table class="cards"><thead><tr><th>조사</th><th>창고</th><th>상태</th><th>시작</th><th class="num">센 품목</th><th class="num">차이 있는 품목</th></tr></thead><tbody>
${counts.map(row).join('\n')}
</tbody></table>` : '<div class="card"><p class="meta">아직 조사가 없습니다.</p></div>'}`,
    });
  }

  r.get('/counts', async (req, res) => { res.send(await listPage(req)); });

  r.post('/counts', async (req, res) => {
    if (!canCountStock(req.user)) return deny(req, res, '조사는 재고 담당만 시작할 수 있습니다.');
    const { warehouse } = pick(req.body, ['warehouse']);
    return run(req, res, () => startCount(pool, { warehouseId: warehouse, req }), (id) => `/counts/${id}`, (error) => listPage(req, { error, warehouse }));
  });

  // ── 한 조사 ─────────────────────────────────
  // failed 는 막힌 일의 { form: 'lines'|'reasons'|'reject', values }. 적던 것을 그대로 보여 준다.
  async function countPage(req, id, { error = '', failed = {} } = {}) {
    const count = await findCount(pool, id);
    const base = `/counts/${count.id}`;
    const diffOnly = req.query.diff === '1';
    const keep = diffOnly ? '?diff=1' : '';   // 줄을 적은 뒤에도 보던 대로 돌아온다
    const writing = count.status === 'counting' && canCountStock(req.user);
    const deciding = count.status === 'submitted' && canApproveCount(req.user, count);
    const addable = writing ? await addableItems(pool, count.id) : [];

    const counted = count.lines.filter((l) => l.diff !== null);
    const uncounted = count.lines.filter((l) => l.diff === null);
    const differing = counted.filter((l) => l.diff !== 0);
    const matching = counted.filter((l) => l.diff === 0);

    const typed = (form, line) => (failed.form === form && failed.values.item === line.item_id ? failed.values : null);
    const form = (path, line, inside) => `<form method="post" action="${base}/${path}${keep}">${csrfField(req)}<input type="hidden" name="item" value="${line.item_id}">${inside}</form>`;
    const qtyInput = (line, value) => `<label>센 수량 (${esc(line.unit)}) <input type="number" name="counted" value="${esc(value)}" min="0" max="${QTY_MAX}" step="1" required autocomplete="off"></label>`;
    const reasonInput = (value, required) => `<label>이유${required ? '' : ' (차이가 있으면)'} <input name="reason" value="${esc(value)}" maxlength="${NOTE_MAX}"${required ? ' required' : ''}></label>`;

    const work = (line) => {
      const again = typed('lines', line);
      if (line.diff === null) return form('lines', line, `${qtyInput(line, again?.counted ?? '')}<button class="btn">적기</button>`);
      const reason = typed('reasons', line);
      const reasonForm = form('reasons', line, `${reasonInput(reason?.reason ?? line.reason, true)}<button class="btn">이유 적기</button>`);
      const reasonPart = line.diff === 0 ? ''
        : line.reason === '' ? reasonForm : `<details${reason ? ' open' : ''}><summary>이유 고치기</summary>${reasonForm}</details>`;
      return `${reasonPart}<details${again ? ' open' : ''}><summary>다시 적기</summary>
<p class="meta">다시 센 수량을 적으면 지금의 화면 수량과 새로 견줍니다.</p>
${form('lines', line, `${qtyInput(line, again?.counted ?? '')}${reasonInput(again?.reason ?? line.reason, false)}<button class="btn">다시 적기</button>`)}</details>`;
    };
    const reasonText = (line) => (line.reason !== '' ? esc(line.reason) : line.diff ? '<span class="tag red">이유 필요</span>' : '');
    const row = (line) => {
      const name = `<td data-label="품목">${esc(line.item_name)}${stoppedTag(line)}<br><span class="meta">${esc(line.code)}</span></td>`;
      const last = writing ? `<td data-label="적기">${work(line)}</td>` : '';
      if (line.diff === null) {
        return `<tr id="item-${line.item_id}" data-count-item="${esc(line.code)}">${name}<td data-label="센 수량"><span class="tag gray">안 셈</span></td><td></td><td></td><td></td>${last}</tr>`;
      }
      return `<tr id="item-${line.item_id}" data-count-item="${esc(line.code)}" data-book="${line.book_qty}" data-counted="${line.counted_qty}" data-diff="${line.diff}">${name}
<td class="num" data-label="센 수량">${num(line.counted_qty)}${esc(line.unit)}<br><span class="meta">${esc(line.counter)} · ${fmtDate(line.counted_at)}</span></td><td class="num" data-label="화면 수량">${num(line.book_qty)}</td><td class="num" data-label="차이"><b>${signed(line.diff)}</b></td><td class="reason" data-label="이유">${reasonText(line)}</td>${last}</tr>`;
    };
    const table = (lines, empty) => (lines.length ? `<table class="cards"><thead><tr><th>품목</th><th class="num">센 수량</th><th class="num">화면 수량</th><th class="num">차이</th><th>이유</th>${writing ? '<th>적기</th>' : ''}</tr></thead><tbody>
${lines.map(row).join('\n')}
</tbody></table>` : `<div class="card"><p class="meta">${empty}</p></div>`);

    // 세는 중에는 한 표에 모두, 그 뒤에는 차이 있는 것 → 안 센 것 → 맞는 것 순서로 나눠 보여 준다.
    const differTable = table(differing, '차이 있는 품목이 없습니다.');
    const lists = diffOnly ? differTable
      : count.status === 'counting' ? table(count.lines, '이 창고에는 재고 기록이 있는 품목이 없습니다. 품목을 더해 주세요.')
        : `<h2>차이 있는 품목 ${differing.length}</h2>${differTable}
${uncounted.length ? `<h2>안 센 품목 ${uncounted.length}</h2><p class="meta">안 센 품목은 0 으로 치지 않습니다. 승인해도 그대로입니다.</p>${table(uncounted)}` : ''}
${matching.length ? `<details><summary>차이가 없는 품목 ${matching.length}</summary>${table(matching)}</details>` : ''}`;

    const addForm = () => `<details class="card"><summary>품목 더하기</summary>
<p class="meta">조사를 시작한 뒤에 생겼거나, 이 창고에 기록이 없는데 있는 품목을 넣습니다.</p>
<form method="post" action="${base}/items">${csrfField(req)}
<label>품목 <select name="item" required><option value="">골라 주세요</option>${addable.map((i) => `<option value="${i.id}">${esc(i.code)} ${esc(i.name)}${i.stopped_at ? ' - 사용 중지' : ''}</option>`).join('')}</select></label>
<button class="btn">더하기</button></form></details>`;
    const finishForms = () => `<section class="card"><h2>다 셌으면</h2>
<p class="meta">안 센 품목은 그대로 둡니다. 승인을 요청하면 승인자가 돌려보내기 전에는 고치거나 그만둘 수 없습니다.</p>
<form method="post" action="${base}/submit">${csrfField(req)}<button class="primary">승인 요청</button></form></section>
<details class="card"><summary>그만하기</summary><p class="meta">적은 것은 남지만 재고에는 아무것도 반영되지 않고, 다시 이어서 셀 수 없습니다.</p>
<form method="post" action="${base}/cancel">${csrfField(req)}<button class="btn danger">그만하기</button></form></details>`;
    const decideForms = () => `<section class="card"><h2>승인</h2>
<p class="notice">승인하면 차이 있는 품목 ${differing.length}개가 오늘 날짜로 한꺼번에 재고에 반영되고, 되돌릴 수 없습니다. 센 뒤에 들어오고 나간 것은 그대로 남습니다.</p>
<form method="post" action="${base}/approve">${csrfField(req)}<button class="primary">승인</button></form>
<details class="reject"${failed.form === 'reject' ? ' open' : ''}><summary>반려</summary>
<form method="post" action="${base}/reject">${csrfField(req)}
<label>이유 <input name="note" value="${esc(failed.form === 'reject' ? failed.values.note : '')}" maxlength="${NOTE_MAX}" required></label>
<button class="btn danger">반려하고 다시 세게 하기</button></form></details></section>`;

    return layout(req, {
      title: `재고 조사 ${count.id}번`, active: 'counts',
      body: `<p class="meta"><a href="/counts">재고 조사</a></p>
<h1>${esc(count.warehouse)} 조사 ${statusTag(count.status)}</h1>
${errorLine(error)}
${count.reject_note ? `<p class="notice">${count.status === 'counting' ? '반려' : '지난 반려'} 이유: ${esc(count.reject_note)}</p>` : ''}
<section class="card"><dl class="fields"><dt>시작</dt><dd>${fmtDate(count.started_at)} · ${esc(count.starter)}</dd>${count.submitted_at ? `<dt>승인 요청</dt><dd>${fmtDate(count.submitted_at)}</dd>` : ''}${count.approved_at ? `<dt>승인</dt><dd>${fmtDate(count.approved_at)} · ${esc(count.approver)}</dd>` : ''}</dl></section>
<div class="bar"><p class="total">센 품목 <strong>${counted.length} / ${count.lines.length}</strong></p><a href="${base}${diffOnly ? '' : '?diff=1'}">${diffOnly ? '모두 보기' : '차이 있는 것만 보기'}</a></div>
${writing ? '<p class="meta">세자마자 적어 주세요. 화면 수량과 차이는 센 수량을 적은 다음에 나옵니다.</p>' : ''}
${lists}
${writing ? addForm() + finishForms() : ''}
${deciding ? decideForms() : ''}
${count.status === 'submitted' && !deciding ? '<p class="meta">재고 조사 승인자의 승인을 기다립니다. 자기가 시작했거나 센 조사는 승인할 수 없습니다.</p>' : ''}`,
    });
  }

  r.get('/counts/:id', async (req, res) => {
    if (!await findCount(pool, req.params.id)) return notFound(req, res);
    return res.send(await countPage(req, req.params.id));
  });

  // 주소 뒤쪽마다: 읽는 칸, 하는 일. counting 이면 재고 담당만 하고, 나머지(승인·반려)는 counts.js 가 잠근 다음에 권한을 본다.
  const DOES = {
    lines: { counting: true, fields: ['item', 'counted', 'reason'], work: (o, v) => writeLine(pool, { ...o, itemId: v.item, counted: v.counted, reason: v.reason }) },
    reasons: { counting: true, fields: ['item', 'reason'], work: (o, v) => writeReason(pool, { ...o, itemId: v.item, reason: v.reason }) },
    items: { counting: true, fields: ['item'], work: (o, v) => addItem(pool, { ...o, itemId: v.item }) },
    submit: { counting: true, fields: [], work: (o) => submitCount(pool, o) },
    cancel: { counting: true, fields: [], work: (o) => cancelCount(pool, o) },
    approve: { fields: [], work: (o) => approveCount(pool, o) },
    reject: { fields: ['note'], work: (o, v) => rejectCount(pool, { ...o, note: v.note }) },
  };

  r.post('/counts/:id/:what', async (req, res) => {
    const { id, what } = req.params;
    const count = Object.hasOwn(DOES, what) ? await findCount(pool, id) : null;
    if (!count) return notFound(req, res);
    const { counting, fields, work } = DOES[what];
    if (counting && !canCountStock(req.user)) return deny(req, res, '세는 일은 재고 담당만 할 수 있습니다.', count.id);
    const values = pick(req.body, fields);
    const to = `/counts/${count.id}${req.query.diff === '1' ? '?diff=1' : ''}${values.item ? `#item-${values.item}` : ''}`;
    return run(req, res, () => work({ countId: count.id, req }, values), () => to,
      (error) => countPage(req, count.id, { error, failed: { form: what, values } }));
  });

  return r;
}
