// 거래처에 약속한 값의 화면 (77편). 보는 것은 판매가를 볼 수 있는 사람(canSeePrice), 넣고 그만 쓰는 것은 판매가를 넣을 수 있는 사람(canSetPrice)이다.
// 볼 수 없는 사람에게는 모두 없는 주소와 같은 404 다. 거부된 저장은 여기서 denied 로 남긴다.
import express from 'express';
import { requireLogin } from '../auth.js';
import { record } from '../audit.js';
import { currentPrices } from '../costs.js';
import { listPartners, selectableItems } from '../items.js';
import { PRICE_MAX } from '../orders.js';
import { DEAL_DAYS, NOTE_MAX, REASON_MAX, SOON_DAYS, createDeal, listDeals, stopDeal } from '../partner-prices.js';
import { canSeePrice, canSetPrice } from '../policy.js';
import { todayInSeoul } from '../stock.js';
import { TaskError } from '../tasks.js';
import { layout, esc, csrfField, fmtDate, notFound } from '../views.js';
import { dayText } from './tasks.js';

const FIELDS = ['partner', 'item', 'price', 'starts_on', 'ends_on', 'note'];
// 요청에서 쓰는 칸만, 글자 하나인 것만 읽는다.
const pick = (from, fields) => Object.fromEntries(fields.map((k) => [k, typeof from?.[k] === 'string' ? from[k] : '']));

const won = (n) => `${n.toLocaleString('ko-KR')}원`;
const errorLine = (error) => (error ? `<p class="error" role="alert">${esc(error)}</p>` : '');
const options = (list, value) => list.map(([v, label]) => `<option value="${esc(v)}"${String(v) === value ? ' selected' : ''}>${esc(label)}</option>`).join('');
const choose = '<option value="">골라 주세요</option>';
const STATE = { now: ['지금', ''], later: ['시작 전', ' amber'], ended: ['끝남', ' gray'], stopped: ['그만 씀', ' gray'] };

// ── 견적과 주문의 단가 칸 ───────────────────────────
// 채운 값이 어디서 왔는지. row 는 fillRows 가 돌려준 한 줄이다. asked 면 채워 달라고 했는데 값이 없는 줄도 알린다.
export function priceFromText(row, today, { asked = false } = {}) {
  if (row.from === 'deal') return `<div class="meta">약속한 값 · ${dayText(row.deal.ends_on, today.slice(0, 4))}까지</div>`;
  if (row.from === 'list') return '<div class="meta">가격표</div>';
  return asked && row.from === 'none' && row.item !== '' ? '<div class="meta">약속한 값도 가격표 값도 없습니다</div>' : '';
}
export const NO_PARTNER_TEXT = '거래처를 먼저 골라 주세요. 거래처마다 약속한 값이 달라 단가를 채우지 않았습니다.';
export const FILL_NOTE = '빈 단가 칸에만 들어갑니다. 거래처에 약속한 값이 있으면 그 값, 없으면 가격표 값입니다. 거래처나 품목을 바꿨으면 단가를 지우고 다시 누르세요.';

// 약속한 값이 있는데 다른 값인 줄에. price 는 할인하기 전의 적힌 단가다.
export const differsText = (deal, price) => (deal !== null && deal.price !== price
  ? ` <span class="tag amber" data-deal-differs="${deal.price}">약속한 값과 다름 (${won(deal.price)})</span>` : '');
export const TWICE_TEXT = '<p class="notice" data-deal-twice>약속한 값에서 또 할인됩니다. 약속한 값과 같은 단가에 할인(%)이 한 번 더 들어갑니다.</p>';

export function dealRoutes(pool) {
  const r = express.Router();
  r.use('/deals', requireLogin, async (req, res, next) => {
    if (canSeePrice(req.user)) return next();
    if (req.method === 'POST') await record(pool, req, { action: 'deal.write', resourceType: 'partner_price', result: 'denied' });
    notFound(req, res);
  });

  async function forbidden(req, res, action = null, id = null) {
    if (action) await record(pool, req, { action, resourceType: 'partner_price', resourceId: id, result: 'denied' });
    res.status(403).send(layout(req, {
      title: '할 수 없음', active: 'deals',
      body: '<div class="empty"><h1>할 수 없습니다</h1><p>약속한 값은 영업팀만 넣고 그만 쓸 수 있습니다.</p><p><a href="/deals">약속한 값으로</a></p></div>',
    }));
  }

  // ── 목록 ───────────────────────────────────
  // failed 는 그만 쓰지 못한 약속의 { id, reason }. 적던 까닭을 돌려준다.
  async function listPage(req, { all = false, error = '', failed = null } = {}) {
    const { today, deals } = await listDeals(pool, req.user, { all });
    const year = today.slice(0, 4);
    const canSet = canSetPrice(req.user);
    const stopForm = (d) => {
      const mine = failed?.id === d.id;
      return `<details${mine ? ' open' : ''}><summary>그만 씀</summary><form method="post" action="/deals/${d.id}/stop">${csrfField(req)}
<label>까닭 <input name="reason" value="${esc(mine ? failed.reason : '')}" maxlength="${REASON_MAX}" required></label>
<p class="meta">되돌릴 수 없습니다. 값이 틀렸으면 그만 쓴 다음 새로 넣습니다.</p><button class="danger">그만 씀</button></form></details>`;
    };
    const left = (d) => {
      if (!['now', 'later'].includes(d.state) || d.days_left > SOON_DAYS) return '';
      return ` <span class="tag amber">${d.days_left}일 남음</span>${d.days_left === 0 ? ' <span class="meta">오늘까지</span>' : ''}`;
    };
    const row = (d) => `<tr data-deal="${d.id}" data-state="${d.state}"><td data-label="거래처">${esc(d.partner_name)}</td><td data-label="품목">${esc(d.item_name)} <span class="meta">${esc(d.code)}</span></td>
<td class="num" data-label="약속한 값"><b>${won(d.price)}</b></td><td class="num" data-label="가격표의 지금 값">${d.list_price === null ? '<span class="meta">없음</span>' : won(d.list_price)}</td>
<td data-label="기간">${dayText(d.starts_on, year)} ~ ${dayText(d.ends_on, year)}${left(d)}</td><td data-label="상태"><span class="tag${STATE[d.state][1]}">${STATE[d.state][0]}</span></td>
<td class="reason" data-label="메모">${esc(d.note)}<div class="meta">${esc(d.creator)} 넣음 · ${esc(fmtDate(d.created_at))}</div>${d.stopped ? `<div class="meta">그만 쓴 까닭: ${esc(d.stop_reason)} · ${esc(d.stopper)} · ${esc(fmtDate(d.stopped_at))}</div>` : ''}${canSet && !d.stopped ? stopForm(d) : ''}</td></tr>`;
    const lost = failed && failed.reason.trim() !== '' && !(canSet && deals.some((d) => d.id === failed.id && !d.stopped));
    const tab = (on, href, label) => `<a class="btn${on ? '' : ' ghost'}" href="${href}"${on ? ' aria-current="page"' : ''}>${label}</a>`;
    return layout(req, {
      title: '약속한 값', active: 'deals',
      body: `<div class="bar"><h1>약속한 값</h1>${canSet ? '<a class="btn" href="/deals/new">약속한 값 넣기</a>' : ''}</div>
<p class="meta">거래처 하나와 품목 하나에 약속한 단가입니다. 견적과 주문에서 단가를 넣을 때 가격표보다 먼저 들어갑니다. 끝나는 날까지 쓰고, 그다음 날부터는 가격표 값이 들어갑니다.</p>
${errorLine(error)}
${lost ? `<div class="card"><p class="meta">저장되지 않은, 적던 까닭입니다.</p><p class="post-body">${esc(failed.reason)}</p></div>` : ''}
<div class="row tabs">${tab(!all, '/deals', '지금과 앞으로')}${tab(all, '/deals?box=all', '끝난 것까지 모두')}</div>
${deals.length ? `<table class="cards"><thead><tr><th>거래처</th><th>품목</th><th class="num">약속한 값</th><th class="num">가격표의 지금 값</th><th>기간</th><th>상태</th><th>메모</th></tr></thead><tbody>
${deals.map(row).join('\n')}
</tbody></table>` : `<div class="card"><p class="meta">${all ? '넣은 약속이 없습니다.' : '지금 쓰거나 앞으로 시작할 약속이 없습니다.'}</p></div>`}
<p class="meta">값은 단위 하나의 단가이고 세금은 넣지 않은 금액입니다.</p>`,
    });
  }

  r.get('/deals', async (req, res) => {
    res.send(await listPage(req, { all: req.query.box === 'all' }));
  });

  // ── 넣기 ───────────────────────────────────
  async function newPage(req, values, error = '') {
    const [partners, items, prices] = await Promise.all([listPartners(pool), selectableItems(pool), currentPrices(pool, req.user)]);
    const customers = partners.filter((p) => p.stopped_at === null && p.kind !== 'supplier');
    const itemOptions = items.map((i) => [i.id, `${i.code} ${i.name} (${i.unit})${prices.has(i.id) ? ` · 가격표 ${won(prices.get(i.id))}` : ''}`]);
    return layout(req, {
      title: '약속한 값 넣기', active: 'deals',
      body: `<p class="meta"><a href="/deals">약속한 값</a></p>
<h1>약속한 값 넣기</h1>
${errorLine(error)}
<form class="card" method="post" action="/deals">${csrfField(req)}
<label>거래처 <select name="partner" required>${choose}${options(customers.map((p) => [p.id, p.name]), values.partner)}</select></label>
<label>품목 <select name="item" required>${choose}${options(itemOptions, values.item)}</select></label>
<label>단가 <small>(원, 단위 하나마다, 세금 빼고)</small> <input type="number" name="price" value="${esc(values.price)}" min="1" max="${PRICE_MAX}" step="1" required></label>
<label>시작하는 날 <small>(이미 한 약속이면 지난날도 됩니다)</small> <input type="date" name="starts_on" value="${esc(values.starts_on)}" required></label>
<label>끝나는 날 <small>(이날까지 씁니다. 시작하는 날부터 ${DEAL_DAYS}일 뒤까지)</small> <input type="date" name="ends_on" value="${esc(values.ends_on)}" required></label>
<label>메모 <small>(언제 누구와 약속했는지, ${NOTE_MAX}자까지)</small> <input name="note" value="${esc(values.note)}" maxlength="${NOTE_MAX}" placeholder="1월 5일 통화, 박 과장" required></label>
<p class="notice">넣은 약속은 고칠 수 없습니다. 틀렸으면 ‘그만 씀’ 을 하고 새로 넣습니다.</p>
<button class="primary">넣기</button></form>`,
    });
  }

  r.get('/deals/new', async (req, res) => {
    if (!canSetPrice(req.user)) return forbidden(req, res);
    res.send(await newPage(req, { ...pick({}, FIELDS), starts_on: await todayInSeoul(pool) }));
  });

  r.post('/deals', async (req, res) => {
    const values = pick(req.body, FIELDS);
    try {
      await createDeal(pool, { values, req });
    } catch (e) {
      if (!(e instanceof TaskError)) throw e;
      if (e.status === 403) return forbidden(req, res, 'deal.create');
      return res.status(e.status).send(await newPage(req, values, e.message));
    }
    res.redirect('/deals');
  });

  // ── 그만 쓰기 ─────────────────────────────────
  r.post('/deals/:id/stop', async (req, res) => {
    const { id } = req.params;
    const values = pick(req.body, ['reason']);
    try {
      await stopDeal(pool, { id, values, req });
    } catch (e) {
      if (!(e instanceof TaskError)) throw e;
      if (e.status === 404) return notFound(req, res);
      if (e.status === 403) return forbidden(req, res, 'deal.stop', id);
      // 끝난 약속이거나 이미 그만 쓴 것이면 짧은 목록에 없다. 모두 보여 준다.
      return res.status(e.status).send(await listPage(req, { all: true, error: e.message, failed: { id: String(BigInt(id)), reason: values.reason } }));
    }
    res.redirect('/deals');
  });

  return r;
}
