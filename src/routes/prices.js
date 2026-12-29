// 가격표와 한 품목의 판매가·원가 화면. 보는 것은 영업팀과 경영지원팀(canSeePrice), 원가와 거기서 나오는 값은 원가 담당(canSeeCost)만.
// 볼 수 없는 값은 costs.js 가 읽지 않으므로 여기에 오지 않는다. 응답 순서: 404(없는 번호) → 403 → 400 → 409. 거부(403)는 기록한다.
import express from 'express';
import { requireLogin } from '../auth.js';
import { record } from '../audit.js';
import { COST_SOURCES, CostError, priceHistory, priceList, setCost, setPrice } from '../costs.js';
import { toCsv } from '../csv-write.js';
import { contentDisposition } from '../file-store.js';
import { findItem } from '../items.js';
import { PRICE_MAX } from '../orders.js';
import { canSeeCost, canSeePrice, canSetPrice } from '../policy.js';
import { todayInSeoul } from '../stock.js';
import { layout, esc, csrfField, notFound } from '../views.js';

// 요청에서 쓰는 칸만, 글자 하나인 것만 읽는다.
const pick = (from, fields) => Object.fromEntries(fields.map((k) => [k, typeof from?.[k] === 'string' ? from[k] : '']));
// 주소의 sort 와 q. 여러 번 적은 sort 는 없는 이름이 되어 400 이다.
const readQuery = (req) => ({
  sort: req.query.sort === undefined ? 'code' : String(req.query.sort),
  q: typeof req.query.q === 'string' ? req.query.q.replace(/\p{Cc}/gu, '').trim().slice(0, 100) : '',
});

const won = (n) => `${n.toLocaleString('ko-KR')}원`;
const errorLine = (error) => (error ? `<p class="error" role="alert">${esc(error)}</p>` : '');
const orNone = (v, show) => (v === null ? '<span class="meta">없음</span>' : show(v));
const READERS = '가격표는 영업팀과 경영지원팀만 볼 수 있습니다.';

// 가격표의 열마다 칸을 그리는 법. 여기 없는 열은 글자 그대로다.
const CELLS = {
  code: (x) => `<a href="/items/${x.id}/prices">${esc(x.code)}</a>`,
  state: (x) => `<span class="tag${x.state === '사용' ? '' : ' gray'}">${x.state}</span>`,
  price: (x) => orNone(x.price, won),
  cost: (x) => orNone(x.cost, won) + (x.profit !== null && x.profit < 0 ? ' <span class="tag red">판매가보다 높음</span>' : ''),
  profit: (x) => orNone(x.profit, won),
  rate: (x) => orNone(x.rate, (n) => `${n.toFixed(1)}%`),
  stockValue: (x) => orNone(x.stockValue, won),
  source: (x) => orNone(x.source, esc),
};
const NUMERIC = ['price', 'cost', 'profit', 'rate', 'stockValue'];

export function priceRoutes(pool) {
  const r = express.Router();
  r.use(['/prices', '/prices.csv', '/items/:id/prices', '/items/:id/costs'], requireLogin);

  // 할 수 없으면 거부를 기록하고 403 으로 답한다. 해도 되면 true. 안내에 금액을 적지 않는다.
  async function allowed(req, res, can, why, denied) {
    if (can(req.user)) return true;
    await record(pool, req, { resourceType: 'item', ...denied, result: 'denied' });
    res.status(403).send(layout(req, {
      title: '할 수 없음', active: 'prices', body: `<div class="empty"><h1>할 수 없습니다</h1><p>${why}</p><p><a href="/">홈으로</a></p></div>`,
    }));
    return false;
  }

  // 보는 사람에 맞는 가격표. 정렬할 수 없는 이름이면 400 으로 답하고 null.
  async function load(req, res, query) {
    try {
      return await priceList(pool, req.user, query);
    } catch (e) {
      if (!(e instanceof CostError)) throw e;
      res.status(e.status).send(layout(req, {
        title: '볼 수 없음', active: 'prices', body: `<div class="empty"><h1>볼 수 없습니다</h1><p>${esc(e.message)}</p><p><a href="/prices">가격표로</a></p></div>`,
      }));
      return null;
    }
  }

  // ── 가격표 ──────────────────────────────────
  r.get('/prices', async (req, res) => {
    if (!await allowed(req, res, canSeePrice, READERS, { action: 'price.read' })) return;
    const query = readQuery(req);
    const list = await load(req, res, query);
    if (!list) return;
    const { columns, rows, stockTotal } = list;
    const seesCost = canSeeCost(req.user);
    const href = (path, sort) => esc(`${path}?${new URLSearchParams({ sort, ...(query.q ? { q: query.q } : {}) })}`);
    const cls = (c) => (NUMERIC.includes(c.key) ? ' class="num"' : '');
    const row = (x) => `<tr data-price-item="${esc(x.code)}">${columns.map((c) => `<td${cls(c)} data-label="${c.label}">${CELLS[c.key]?.(x) ?? esc(x[c.key])}</td>`).join('')}</tr>`;
    const tab = (c) => `<a class="btn${c.sort === query.sort ? '' : ' ghost'}" href="${href('/prices', c.sort)}"${c.sort === query.sort ? ' aria-current="page"' : ''}>${c.label} ${c.sort === 'code' ? '순서' : '큰 순서'}</a>`;
    const about = seesCost
      ? '원가는 원가 담당이 출처와 함께 넣은 값입니다. 이동평균 같은 회계의 원가 계산은 하지 않습니다. 이익은 판매가에서 원가를 뺀 것이고, 이익률은 이익을 판매가로 나눈 것입니다. 재고 금액은 모든 창고의 지금 수량에 지금 원가를 곱한 값입니다.'
      : '원가와 이익, 재고 금액은 볼 권한이 없습니다.';
    res.send(layout(req, {
      title: '가격표', active: 'prices',
      body: `<div class="bar"><h1>가격표</h1><a class="btn ghost" href="${href('/prices.csv', query.sort)}">CSV 내려받기</a></div>
<p class="meta">${about} 세금은 넣지 않은 금액입니다.</p>
<form class="row search" method="get" action="/prices"><input type="hidden" name="sort" value="${esc(query.sort)}"><input name="q" value="${esc(query.q)}" maxlength="100" aria-label="이름이나 코드" placeholder="이름이나 코드"><button class="btn ghost">찾기</button>${query.q ? '<a href="/prices">모두 보기</a>' : ''}</form>
<div class="row tabs">${columns.filter((c) => c.sort).map(tab).join('')}</div>
${rows.length ? `<table class="cards"><thead><tr>${columns.map((c) => `<th${cls(c)}>${c.label}</th>`).join('')}</tr></thead><tbody>
${rows.map(row).join('\n')}
</tbody></table>` : `<div class="card"><p class="meta">${query.q ? '찾는 품목이 없습니다.' : '품목이 없습니다.'}</p></div>`}
${seesCost ? `<p>재고 금액 합계 <b>${won(stockTotal)}</b> <span class="meta">${query.q ? '찾은 품목만 더했습니다. ' : ''}원가가 없는 품목은 들어 있지 않습니다.</span></p>` : ''}`,
    }));
  });

  // 화면과 같은 열을 같은 순서로. 금액은 쉼표와 "원" 없이 숫자만 넣는다.
  r.get('/prices.csv', async (req, res) => {
    if (!await allowed(req, res, canSeePrice, READERS, { action: 'price.export' })) return;
    const list = await load(req, res, readQuery(req));
    if (!list) return;
    await record(pool, req, { action: 'price.export', resourceType: 'item', detail: { with_cost: canSeeCost(req.user) } });
    res.set({
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': contentDisposition('가격표.csv'),
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'private, no-store',
    });
    res.send(toCsv([list.columns.map((c) => c.label), ...list.rows.map((x) => list.columns.map((c) => x[c.key]))]));
  });

  // ── 한 품목의 판매가와 원가 ─────────────────────────
  // failed 는 막힌 폼의 { kind: 'price'|'cost', values }. 적던 것을 그대로 보여 준다.
  async function itemPricesPage(req, item, { error = '', failed = {} } = {}) {
    const [{ prices, costs }, today] = await Promise.all([priceHistory(pool, req.user, item.id), todayInSeoul(pool)]);
    const history = (lines, label, withSource = false) => {
      if (lines.length === 0) return `<div class="card"><p class="meta">아직 넣은 ${label}가 없습니다.</p></div>`;
      const now = lines.find((l) => l.starts_on <= today);
      const state = (l) => (l === now ? '<span class="tag">지금</span>' : l.starts_on > today ? '<span class="tag amber">시작 전</span>' : '<span class="tag gray">지난 값</span>');
      const row = (l) => `<tr><td class="day" data-label="적용 시작일">${l.starts_on}</td><td data-label="상태">${state(l)}</td><td class="num" data-label="${label}">${won(l.amount)}</td>${withSource ? `<td data-label="출처">${COST_SOURCES[l.source]}</td>` : ''}<td data-label="넣은 사람">${l.actor === null ? '<span class="meta">처음 자료</span>' : esc(l.actor)}</td></tr>`;
      return `<table class="cards"><thead><tr><th>적용 시작일</th><th>상태</th><th class="num">${label}</th>${withSource ? '<th>출처</th>' : ''}<th>넣은 사람</th></tr></thead><tbody>
${lines.map(row).join('\n')}
</tbody></table>`;
    };
    const form = (kind, label, min, more = () => '') => {
      const mine = failed.kind === kind;
      const v = mine ? failed.values : { [kind]: '', on: today, source: '' };
      return `<form class="card" method="post" action="/items/${item.id}/${kind}s">${csrfField(req)}
${mine ? errorLine(error) : ''}
<label>${label} <small>(원, 1${esc(item.unit)}마다)</small> <input type="number" name="${kind}" value="${esc(v[kind])}" min="${min}" max="${PRICE_MAX}" step="1" required></label>
<label>적용 시작일 <input type="date" name="on" value="${esc(v.on)}" min="${today}" required></label>
${more(v)}
<p class="notice">넣은 줄은 고치거나 지울 수 없습니다. 값이 바뀌면 새 시작일로 한 줄 더 넣습니다.</p>
<button class="primary">${label} 넣기</button></form>`;
    };
    const sourceField = (v) => `<label>출처 <select name="source" required><option value="">골라 주세요</option>${Object.entries(COST_SOURCES).map(([k, label]) => `<option value="${k}"${k === v.source ? ' selected' : ''}>${label}</option>`).join('')}</select></label>`;
    return layout(req, {
      title: `${item.name} 가격`, active: 'prices',
      body: `<p class="meta"><a href="/prices">가격표</a> · <a href="/items/${item.id}">품목 화면</a></p>
<h1>${esc(item.name)} <span class="meta">${esc(item.code)}</span></h1>
${prices === null ? '' : `<h2>판매가</h2>
${history(prices, '판매가')}
${canSetPrice(req.user) ? form('price', '판매가', 1) : ''}`}
<h2>원가</h2>
${costs === null ? '<p class="meta">볼 권한이 없습니다</p>' : `<p class="meta">이동평균 같은 회계의 원가 계산은 하지 않습니다. 넣은 값을 그대로 씁니다.</p>
${history(costs, '원가', true)}
${form('cost', '원가', 0, sourceField)}`}`,
    });
  }

  r.get('/items/:id/prices', async (req, res) => {
    const item = await findItem(pool, req.params.id);
    if (!item) return notFound(req, res);
    if (!await allowed(req, res, canSeePrice, READERS, { action: 'price.read', resourceId: item.id })) return;
    res.send(await itemPricesPage(req, item));
  });

  const KINDS = [
    { kind: 'price', fields: ['price', 'on'], can: canSetPrice, why: '판매가는 영업팀만 넣을 수 있습니다.', save: setPrice },
    { kind: 'cost', fields: ['cost', 'on', 'source'], can: canSeeCost, why: '원가는 원가 담당만 넣을 수 있습니다.', save: setCost },
  ];
  for (const { kind, fields, can, why, save } of KINDS) {
    r.post(`/items/:id/${kind}s`, async (req, res) => {
      const item = await findItem(pool, req.params.id);
      if (!item) return notFound(req, res);
      if (!await allowed(req, res, can, why, { action: `${kind}.set`, resourceId: item.id })) return;
      const values = pick(req.body, fields);
      try {
        await save(pool, { itemId: item.id, values, req });
      } catch (e) {
        if (!(e instanceof CostError)) throw e;
        if (e.status === 404) return notFound(req, res);
        return res.status(e.status).send(await itemPricesPage(req, item, { error: e.message, failed: { kind, values } }));
      }
      res.redirect(`/items/${item.id}/prices`);
    });
  }

  return r;
}
