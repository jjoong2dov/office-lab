// 품목과 거래처 화면. 보는 것은 로그인한 직원 모두, 바꾸는 것은 재고 담당(canManageItems)만.
// 응답 순서: 404(없는 번호) → 403 → 400 → 409. 거부(403)는 기록한다.
import express from 'express';
import { requireLogin } from '../auth.js';
import { record } from '../audit.js';
import { ClosedMonthError } from '../db.js';
import {
  CODE_PATTERN, ItemError, NAME_MAX, PARTNER_KINDS, UNIT_MAX, create, findItem, findPartner,
  levelsOf, listItems, listPartners, listWarehouses, remove, selectableItems, setStopped, update,
} from '../items.js';
import { ownerNames } from '../partner-logs.js';
import { canManageItems, canSeeCost, canSeePrice, canUsePartnerLogs } from '../policy.js';
import { ENTRY_KINDS, QTY_MAX, StockError, itemEntries, itemHasHistory, todayInSeoul, writeOpening } from '../stock.js';
import { layout, esc, csrfField, notFound } from '../views.js';

const ITEM_FIELDS = ['code', 'name', 'unit'];
const OPTIONAL_FIELDS = ['low_at', 'fill_to', 'levels', 'tracks_expiry', 'tracks_expiry_shown', 'tracks_expiry_was'];   // 칸이 왔을 때만 읽는 것
const PARTNER_FIELDS = ['name', 'kind'];
const OPENING_FIELDS = ['item', 'warehouse', 'qty', 'on'];
// 요청에서 쓰는 칸만, 글자 하나인 것만 읽는다.
const pick = (from, fields) => Object.fromEntries(fields.map((k) => [k, typeof from?.[k] === 'string' ? from[k] : '']));
const readQuery = (req) => (typeof req.query.q === 'string' ? req.query.q.replace(/\p{Cc}/gu, '').trim().slice(0, 100) : '');

const num = (n) => Number(n).toLocaleString('ko-KR');
const state = (x) => (x.stopped_at ? '<span class="tag gray">사용 중지</span>' : '<span class="tag">사용</span>');
const errorLine = (error) => (error ? `<p class="error" role="alert">${esc(error)}</p>` : '');
const options = (list, value) => list.map(([v, label]) => `<option value="${esc(v)}"${String(v) === value ? ' selected' : ''}>${esc(label)}</option>`).join('');
const choose = '<option value="">골라 주세요</option>';
const button = (req, action, label, style = 'ghost') => `<form class="inline" method="post" action="${action}">${csrfField(req)}<button class="btn ${style}">${label}</button></form>`;
const stopButton = (req, base, x) => (x.stopped_at ? button(req, `${base}/resume`, '다시 사용') : button(req, `${base}/stop`, '사용 중지'));
const search = (path, q, label) => `<form class="row search" method="get" action="${path}"><input name="q" value="${esc(q)}" maxlength="100" aria-label="${label}" placeholder="${label}"><button class="btn ghost">찾기</button>${q ? `<a href="${path}">모두 보기</a>` : ''}</form>`;

export function itemRoutes(pool) {
  const r = express.Router();
  r.use(['/items', '/partners'], requireLogin);

  // 재고 담당이 아니면 거부를 기록하고 403 으로 답한다. 해도 되면 true.
  async function allowed(req, res, { action, type, id = null }) {
    if (canManageItems(req.user)) return true;
    await record(pool, req, { action, resourceType: type, resourceId: id, result: 'denied' });
    const [active, back] = type === 'partner' ? ['partners', '/partners'] : ['items', '/items'];
    res.status(403).send(layout(req, {
      title: '할 수 없음', active,
      body: `<div class="empty"><h1>할 수 없습니다</h1><p>품목·거래처·처음 재고는 재고 담당만 넣고 바꿀 수 있습니다.</p><p><a href="${back}">목록으로</a></p></div>`,
    }));
    return false;
  }

  // work 를 하고 to 로 보낸다. 업무 오류면 page(오류 말) 를 그 응답 코드로 보여 준다.
  async function run(req, res, work, to, page) {
    let out;
    try {
      out = await work();
    } catch (e) {
      if (!(e instanceof ItemError || e instanceof StockError || e instanceof ClosedMonthError)) throw e;
      if (e.status === 404) return notFound(req, res);
      return res.status(e.status).send(await page(e.message));
    }
    return res.redirect(typeof to === 'function' ? to(out) : to);
  }

  // ── 품목 ───────────────────────────────────
  // locked 면 코드와 단위는 읽기만 된다.
  const itemInputs = (v, locked = false) => `<label>코드 <input name="code" value="${esc(v.code)}" maxlength="20" pattern="${CODE_PATTERN}" title="영문 대문자, 숫자, - 로 2~20자" required${locked ? ' readonly' : ''}></label>
<label>이름 <input name="name" value="${esc(v.name)}" maxlength="${NAME_MAX}" required></label>
<label>단위 <input name="unit" value="${esc(v.unit)}" maxlength="${UNIT_MAX}" required${locked ? ' readonly' : ''}></label>`;

  async function itemsPage(req, { values = pick({}, ITEM_FIELDS), error = '' } = {}) {
    const q = readQuery(req);
    const [items, warehouses] = await Promise.all([listItems(pool, q), listWarehouses(pool)]);
    const row = (i) => `<tr data-item="${esc(i.code)}"><td data-label="코드"><a href="/items/${i.id}">${esc(i.code)}</a></td><td data-label="이름">${esc(i.name)}</td><td data-label="단위">${esc(i.unit)}</td>
${warehouses.map((w) => `<td class="num" data-qty="${esc(w.name)}" data-label="${esc(w.name)}">${num(i.stock[w.id] ?? 0)}</td>`).join('')}<td data-label="상태">${state(i)}</td></tr>`;
    const manage = canManageItems(req.user);
    return layout(req, {
      title: '품목', active: 'items',
      body: `<div class="bar"><h1>품목</h1>${manage ? '<a class="btn" href="/items/opening">처음 재고 넣기</a>' : ''}</div>
${manage ? `<details class="card"${error ? ' open' : ''}><summary>새 품목 만들기</summary>
${errorLine(error)}<form method="post" action="/items">${csrfField(req)}
${itemInputs(values)}
<button class="primary">만들기</button></form></details>` : ''}
${search('/items', q, '이름이나 코드')}
${items.length ? `<table class="cards"><thead><tr><th>코드</th><th>이름</th><th>단위</th>${warehouses.map((w) => `<th class="num">${esc(w.name)}</th>`).join('')}<th>상태</th></tr></thead><tbody>
${items.map(row).join('\n')}
</tbody></table>` : `<div class="card"><p class="meta">${q ? '찾는 품목이 없습니다.' : '품목이 없습니다.'}</p></div>`}`,
    });
  }

  async function itemPage(req, item, { values = item, error = '' } = {}) {
    const [entries, warehouses, hasHistory] = await Promise.all([itemEntries(pool, item.id), listWarehouses(pool), itemHasHistory(pool, item.id)]);
    const base = `/items/${item.id}`;
    const stock = (w) => {
      const mine = entries.filter((e) => e.warehouse_id === w.id);
      return `<dt>${esc(w.name)}</dt><dd><a href="/stock/${item.id}?warehouse=${w.id}">${num(mine.reduce((sum, e) => sum + e.qty, 0))} ${esc(item.unit)}</a>${mine.length ? '' : ' <span class="meta">(재고 기록 없음)</span>'}</dd>`;
    };
    // 막힌 뒤에는 적던 대로, 처음에는 지금 값
    const tracks = values.tracks_expiry_shown === undefined ? item.tracks_expiry : values.tracks_expiry === '1';
    const manage = () => `<section class="card"><h2>고치기</h2>
<form method="post" action="${base}">${csrfField(req)}
${itemInputs(values, hasHistory)}
<label>부족 기준 <input type="number" name="low_at" value="${esc(values.low_at === undefined ? item.low_at : values.low_at)}" min="0" max="${QTY_MAX}" step="1" placeholder="비우면 알리지 않습니다"></label>
<p class="meta">모든 창고를 합한 수량이 이 기준 이하이면 재고 목록에 부족으로 표시합니다.</p>
<label>채울 수량 <input type="number" name="fill_to" value="${esc(values.fill_to === undefined ? item.fill_to : values.fill_to)}" min="1" max="${QTY_MAX}" step="1" placeholder="비우면 주문할 때 직접 정합니다"></label>
<input type="hidden" name="levels" value="${esc(values.levels ?? levelsOf(item))}">
<p class="meta">다시 주문할 때 이 수량까지 채웁니다. 부족 기준보다 커야 하고, 부족 기준이 없으면 적을 수 없습니다.</p>
<input type="hidden" name="tracks_expiry_shown" value="1"><input type="hidden" name="tracks_expiry_was" value="${esc(values.tracks_expiry_was ?? (item.tracks_expiry ? '1' : '0'))}">
<label class="check"><input type="checkbox" name="tracks_expiry" value="1"${tracks ? ' checked' : ''}> 만료일을 챙김</label>
<p class="meta">켜면 늦게 들어왔어도 먼저 만료되는 것부터 나갑니다. 지금 있는 재고는 만료일을 모르는 것이 되어, 만료일을 적을 때까지 출하에서 빠집니다. 남은 재고가 있으면 끌 수 없습니다. 세트와 세트의 구성품은 켤 수 없습니다.</p>
${hasHistory ? '<p class="meta">거래가 있어 코드와 단위는 바꿀 수 없습니다. 이름을 바꿔도 지난 거래에는 그때 이름이 남습니다.</p>' : ''}
<button class="primary">저장</button></form></section>
<section class="card"><h2>사용 중지와 지우기</h2>
<p class="meta">사용 중지하면 새 거래에서만 빠집니다. 지난 거래는 그대로 보이고, 언제든 다시 쓸 수 있습니다.</p>
<div class="row">${stopButton(req, base, item)}${hasHistory ? '' : button(req, `${base}/delete`, '지우기', 'danger')}</div>
${hasHistory ? '<p class="meta">거래가 있어 지울 수 없습니다. 지우면 지난 거래가 무엇이었는지 알 수 없게 됩니다.</p>' : ''}</section>`;
    return layout(req, {
      title: item.name, active: 'items',
      body: `<p class="meta"><a href="/items">품목</a></p>
<h1>${esc(item.name)} ${state(item)}</h1>
${errorLine(error)}
<section class="card"><dl class="fields"><dt>코드</dt><dd>${esc(item.code)}</dd><dt>단위</dt><dd>${esc(item.unit)}</dd><dt>부족 기준</dt><dd>${item.low_at === null ? '<span class="meta">없음</span>' : `${num(item.low_at)} ${esc(item.unit)}`}</dd><dt>채울 수량</dt><dd>${item.fill_to === null ? '<span class="meta">없음</span>' : `${num(item.fill_to)} ${esc(item.unit)}`}</dd>${item.tracks_expiry ? '<dt>만료일</dt><dd>챙김 (<a href="/expiry">곧 만료 보기</a>)</dd>' : ''}${warehouses.map(stock).join('')}</dl>${canSeePrice(req.user) ? `<p><a href="${base}/prices">가격 보기</a></p>` : ''}${canSeeCost(req.user) ? `<p><a href="${base}/lots">남은 묶음과 원가 보기</a></p>` : ''}</section>
<h2>재고 기록</h2>
${entries.length ? `<table class="cards"><thead><tr><th>날짜</th><th>창고</th><th>종류</th><th class="num">수량</th><th>그때 이름</th></tr></thead><tbody>
${entries.map((e) => `<tr><td class="day" data-label="날짜">${e.on_day}</td><td data-label="창고">${esc(e.warehouse)}</td><td data-label="종류">${ENTRY_KINDS[e.kind]}${e.reverses_id ? ' 되돌림' : ''}</td><td class="num" data-label="수량">${num(e.qty)}</td><td data-label="그때 이름">${esc(e.item_name)}</td></tr>`).join('\n')}
</tbody></table>` : '<div class="card"><p class="meta">재고 기록이 없습니다.</p></div>'}
${canManageItems(req.user) ? manage() : ''}`,
    });
  }

  r.get('/items', async (req, res) => { res.send(await itemsPage(req)); });

  r.post('/items', async (req, res) => {
    if (!await allowed(req, res, { action: 'item.create', type: 'item' })) return;
    const values = pick(req.body, ITEM_FIELDS);
    await run(req, res, () => create(pool, 'item', { values, req }), (id) => `/items/${id}`, (error) => itemsPage(req, { values, error }));
  });

  // ── 처음 재고. /items/:id 보다 먼저 와야 opening 을 번호로 읽지 않는다 ──
  async function openingPage(req, values, error = '') {
    const [items, warehouses, today] = await Promise.all([selectableItems(pool), listWarehouses(pool), todayInSeoul(pool)]);
    return layout(req, {
      title: '처음 재고 넣기', active: 'items',
      body: `<p class="meta"><a href="/items">품목</a></p>
<h1>처음 재고 넣기</h1>
${errorLine(error)}
<form class="card" method="post" action="/items/opening">${csrfField(req)}
<label>품목 <select name="item" required>${choose}${options(items.map((i) => [i.id, `${i.code} ${i.name} (${i.unit})`]), values.item)}</select></label>
<label>창고 <select name="warehouse" required>${choose}${options(warehouses.map((w) => [w.id, w.name]), values.warehouse)}</select></label>
<label>수량 <input type="number" name="qty" value="${esc(values.qty)}" min="0" max="${QTY_MAX}" step="1" required></label>
<label>날짜 <input type="date" name="on" value="${esc(values.on)}" max="${today}" required></label>
<p class="notice">처음 재고는 품목·창고마다 한 번만 넣고, 넣은 다음에는 고칠 수 없습니다. 틀렸으면 재고에서 들어옴·나감으로 바로잡습니다.</p>
<button class="primary">넣기</button></form>
<p class="meta">사용 중지한 품목은 나오지 않습니다.</p>`,
    });
  }

  r.get('/items/opening', async (req, res) => {
    if (!await allowed(req, res, { action: 'stock.opening', type: 'item' })) return;
    res.send(await openingPage(req, { ...pick({}, OPENING_FIELDS), on: await todayInSeoul(pool) }));
  });

  r.post('/items/opening', async (req, res) => {
    if (!await allowed(req, res, { action: 'stock.opening', type: 'item' })) return;
    const values = pick(req.body, OPENING_FIELDS);
    await run(req, res, () => writeOpening(pool, { values, req }), () => `/items/${values.item}`, (error) => openingPage(req, values, error));
  });

  r.get('/items/:id', async (req, res) => {
    const item = await findItem(pool, req.params.id);
    if (!item) return notFound(req, res);
    res.send(await itemPage(req, item));
  });

  // ── 거래처. 상세 화면은 없고 목록의 줄에서 고친다 ──
  const partnerInputs = (v) => `<label>이름 <input name="name" value="${esc(v.name)}" maxlength="${NAME_MAX}" required></label>
<label>종류 <select name="kind" required>${choose}${options(Object.entries(PARTNER_KINDS), v.kind)}</select></label>`;

  // editing 은 고치다 틀린 거래처의 번호. 없으면 values 와 error 는 새로 만들기의 것이다.
  async function partnersPage(req, { values = pick({}, PARTNER_FIELDS), error = '', editing = null } = {}) {
    const q = readQuery(req);
    const sales = canUsePartnerLogs(req.user);   // 담당과 연락 기록(66편)은 영업팀에게만 보인다
    const [partners, owners] = await Promise.all([listPartners(pool, q), sales ? ownerNames(pool) : new Map()]);
    const ownerCells = (p) => `<td data-label="담당">${owners.has(p.id) ? esc(owners.get(p.id)) : '<span class="tag amber">담당을 정해 주세요</span>'}</td><td data-label="연락"><a href="/partners/${p.id}/logs">연락 기록</a></td>`;
    const manage = canManageItems(req.user);
    const creating = editing === null;
    const editCell = (p) => {
      const base = `/partners/${p.id}`;
      const mine = editing === p.id;
      return `<td data-label="고치기"><details${mine ? ' open' : ''}><summary>고치기</summary>
<form method="post" action="${base}">${csrfField(req)}
${partnerInputs(mine ? values : p)}
<button class="primary">저장</button></form>
<div class="row">${stopButton(req, base, p)}${p.hasHistory ? '<span class="meta">거래가 있어 지울 수 없습니다.</span>' : button(req, `${base}/delete`, '지우기', 'danger')}</div></details></td>`;
    };
    return layout(req, {
      title: '거래처', active: 'partners',
      body: `<h1>거래처</h1>
${creating ? '' : errorLine(error)}
${manage ? `<details class="card"${creating && error ? ' open' : ''}><summary>새 거래처 만들기</summary>
${creating ? errorLine(error) : ''}<form method="post" action="/partners">${csrfField(req)}
${partnerInputs(creating ? values : pick({}, PARTNER_FIELDS))}
<button class="primary">만들기</button></form></details>` : ''}
${search('/partners', q, '이름')}
${partners.length ? `<table class="cards"><thead><tr><th>이름</th><th>종류</th><th>상태</th>${sales ? '<th>담당</th><th>연락</th>' : ''}${manage ? '<th>고치기</th>' : ''}</tr></thead><tbody>
${partners.map((p) => `<tr data-partner="${p.id}"><td data-label="이름">${esc(p.name)}</td><td data-label="종류">${PARTNER_KINDS[p.kind]}</td><td data-label="상태">${state(p)}</td>${sales ? ownerCells(p) : ''}${manage ? editCell(p) : ''}</tr>`).join('\n')}
</tbody></table>` : `<div class="card"><p class="meta">${q ? '찾는 거래처가 없습니다.' : '거래처가 없습니다.'}</p></div>`}`,
    });
  }

  r.get('/partners', async (req, res) => { res.send(await partnersPage(req)); });

  r.post('/partners', async (req, res) => {
    if (!await allowed(req, res, { action: 'partner.create', type: 'partner' })) return;
    const values = pick(req.body, PARTNER_FIELDS);
    await run(req, res, () => create(pool, 'partner', { values, req }), '/partners', (error) => partnersPage(req, { values, error }));
  });

  // ── 한 건을 바꾸는 일: 고치기, 사용 중지, 다시 사용, 지우기. 품목과 거래처가 같은 모양이다 ──
  const kinds = [
    { type: 'item', path: '/items', find: findItem, fields: ITEM_FIELDS, after: (x) => `/items/${x.id}`, page: itemPage },
    {
      type: 'partner', path: '/partners', find: findPartner, fields: PARTNER_FIELDS, after: () => '/partners',
      page: (req, x, { values = x, error }) => partnersPage(req, { values, error, editing: x.id }),
    },
  ];
  for (const { type, path, find, fields, after, page } of kinds) {
    // work(번호, req, 적은 값) 를 하고 to(대상) 로 보낸다.
    const change = (suffix, action, work, to = after) => r.post(`${path}/:id${suffix}`, async (req, res) => {
      const x = await find(pool, req.params.id);
      if (!x) return notFound(req, res);
      if (!await allowed(req, res, { action: `${type}.${action}`, type, id: x.id })) return;
      const values = action === 'update' ? pick(req.body, fields) : undefined;
      // 부족 기준과 채울 수량은 칸이 왔을 때만 바꾼다. 비운 것(없음)과 오지 않은 것(그대로)은 다르다. 만료일을 챙김은 items.js 의 checkTracks 가 정한다.
      if (values && type === 'item') {
        for (const k of OPTIONAL_FIELDS) if (typeof req.body?.[k] === 'string') values[k] = req.body[k];
      }
      await run(req, res, () => work(x.id, req, values), to(x), (error) => page(req, x, { values, error }));
    });
    change('', 'update', (id, req, values) => update(pool, type, { id, values, req }));
    change('/stop', 'stop', (id, req) => setStopped(pool, type, { id, stopped: true, req }));
    change('/resume', 'resume', (id, req) => setStopped(pool, type, { id, stopped: false, req }));
    change('/delete', 'delete', (id, req) => remove(pool, type, { id, req }), () => path);
  }

  return r;
}
