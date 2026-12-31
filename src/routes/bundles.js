// 세트 화면 (80편): 목록, 구성 정하기, 세트 하나(만들기, 만든 기록, 풀기). 보는 것은 재직자 모두, 바꾸는 것은 재고 담당(canManageItems)만.
// 만들 수 있는 수와 저장할 때의 규칙은 bundles.js 가 정한다. 거부된 저장(403)은 여기서 denied 로 남긴다.
import crypto from 'node:crypto';
import express from 'express';
import { requireLogin } from '../auth.js';
import { record } from '../audit.js';
import {
  NEED_MAX, PARTS_MAX, PARTS_MIN, REASON_MAX, SETS_MAX,
  buildSets, bundleChoices, createBundle, isExpected, listBundles, loadBundle, placeOfBuild, undoBuild,
} from '../bundles.js';
import { isKey } from '../orders.js';
import { canManageItems } from '../policy.js';
import { layout, esc, csrfField, notFound } from '../views.js';

const LINE_NOS = Array.from({ length: PARTS_MAX }, (_, i) => i + 1);
const NEW_FIELDS = ['item', ...LINE_NOS.flatMap((n) => [`part_${n}`, `need_${n}`])];
const BUILD_FIELDS = ['warehouse', 'on', 'sets', 'submit_key'];
const pick = (from, names) => Object.fromEntries(names.map((k) => [k, typeof from?.[k] === 'string' ? from[k] : '']));

const num = (n) => n.toLocaleString('ko-KR');
const errorLine = (text) => (text ? `<p class="error" role="alert">${esc(text)}</p>` : '');
const options = (list, value) => list.map(([v, label]) => `<option value="${esc(v)}"${String(v) === value ? ' selected' : ''}>${esc(label)}</option>`).join('');
const choose = '<option value="">골라 주세요</option>';
const stoppedTag = (item) => (item.stopped_at ? ' <span class="tag gray">사용 중지</span>' : '');

// 무엇 때문에 거기까지인지. 사용 중지한 것이 있으면 재고와 상관없이 만들 수 없다.
function whyText({ can, parts }) {
  if (can.stopped.length > 0) return `사용 중지한 품목이 있어 새로 만들 수 없습니다: ${esc(can.stopped.join(', '))}`;
  return `${can.sets === 0 ? '모자란 것' : '먼저 떨어지는 것'}: ${esc(parts.filter((p) => can.limits.includes(p.code)).map((p) => p.name).join(', '))}`;
}

export function bundleRoutes(pool) {
  const r = express.Router();
  r.use('/bundles', requireLogin);

  const denied = (req, action, resourceType, resourceId = null) => record(pool, req, { action, resourceType, resourceId, result: 'denied' });
  const refusePage = (req) => layout(req, {
    title: '할 수 없음', active: 'bundles',
    body: '<div class="empty"><h1>할 수 없습니다</h1><p>세트의 구성을 정하고, 만들고, 푸는 것은 재고 담당만 할 수 있습니다.</p><p><a href="/bundles">세트로</a></p></div>',
  });
  const tabs = (warehouses, here, path) => `<div class="row tabs">${warehouses.map((w) => `<a class="btn${w.id === here.id ? '' : ' ghost'}" href="${path}?warehouse=${w.id}"${w.id === here.id ? ' aria-current="page"' : ''}>${esc(w.name)}</a>`).join('')}</div>`;

  // ── 목록 ───────────────────────────────────
  r.get('/bundles', async (req, res) => {
    const found = await listBundles(pool, req.query.warehouse);
    if (!found) return notFound(req, res);
    const { warehouses, warehouse, bundles } = found;
    const row = (b) => `<tr data-bundle="${esc(b.code)}" data-stock="${b.stock}" data-makeable="${b.can.sets}"><td data-label="세트"><a href="/bundles/${b.id}?warehouse=${warehouse.id}">${esc(b.name)}</a>${stoppedTag(b)}<div class="meta">${esc(b.code)}</div></td>
<td class="num" data-label="만들어 둔 것">${num(b.stock)}${esc(b.unit)}</td><td class="num" data-label="더 만들 수 있는 수"><b>${num(b.can.sets)}세트</b></td><td data-label="까닭">${whyText(b)}</td></tr>`;
    res.send(layout(req, {
      title: '세트', active: 'bundles',
      body: `<div class="bar"><h1>세트</h1>${canManageItems(req.user) ? '<a class="btn" href="/bundles/new">세트 구성 정하기</a>' : ''}</div>
${tabs(warehouses, warehouse, '/bundles')}
${bundles.length ? `<table class="cards"><thead><tr><th>세트</th><th class="num">만들어 둔 것</th><th class="num">더 만들 수 있는 수</th><th>까닭</th></tr></thead><tbody>
${bundles.map(row).join('\n')}
</tbody></table>
<p class="meta">${esc(warehouse.name)}의 지금 재고로 센 수입니다. 같은 낱개를 쓰는 세트가 여럿이면 한 세트를 만들 때 다른 세트의 수도 줄어듭니다.</p>` : '<div class="card"><p class="meta">구성을 정한 세트가 없습니다.</p></div>'}`,
    }));
  });

  // ── 구성 정하기. /bundles/:id 보다 먼저 와야 new 를 번호로 읽지 않는다 ──
  async function newPage(req, values, error = '') {
    const { bundles, parts } = await bundleChoices(pool);
    const label = (i) => [i.id, `${i.code} ${i.name} (${i.unit})`];
    const line = (n) => `<tr><td data-label="구성품 ${n}"><select name="part_${n}" aria-label="구성품 ${n}">${choose}${options(parts.map(label), values[`part_${n}`])}</select></td>
<td data-label="한 세트에"><input type="number" name="need_${n}" value="${esc(values[`need_${n}`])}" min="1" max="${NEED_MAX}" step="1" aria-label="구성품 ${n} 이 한 세트에 드는 수량"></td></tr>`;
    return layout(req, {
      title: '세트 구성 정하기', active: 'bundles',
      body: `<p class="meta"><a href="/bundles">세트</a></p>
<h1>세트 구성 정하기</h1>
${errorLine(error)}
<form class="card" method="post" action="/bundles">${csrfField(req)}
<label>세트가 될 품목 <select name="item" required>${choose}${options(bundles.map(label), values.item)}</select></label>
<p class="meta">목록에 없으면 <a href="/items">품목</a>에서 먼저 만듭니다. 사용 중지한 품목, 이미 세트인 품목, 다른 세트의 구성품, 만료일을 챙기는 품목은 나오지 않습니다.</p>
<table class="cards lines"><thead><tr><th>구성품</th><th>한 세트에 드는 수량</th></tr></thead><tbody>
${LINE_NOS.map(line).join('\n')}
</tbody></table>
<p class="meta">${PARTS_MIN}가지에서 ${PARTS_MAX}가지까지 적습니다. 남는 줄은 비워 둡니다. 다른 세트와 만료일을 챙기는 품목은 넣을 수 없습니다.</p>
<p class="notice">한 번 정한 구성은 바꿀 수 없습니다. 속이 달라지면 새 품목으로 새 세트를 만듭니다.</p>
<button class="primary">구성 정하기</button></form>`,
    });
  }

  r.get('/bundles/new', async (req, res) => {
    if (!canManageItems(req.user)) return res.status(403).send(refusePage(req));
    res.send(await newPage(req, pick({}, NEW_FIELDS)));
  });

  r.post('/bundles', async (req, res) => {
    const values = pick(req.body, NEW_FIELDS);
    let id;
    try {
      id = await createBundle(pool, { item: values.item, rows: LINE_NOS.map((n) => ({ item: values[`part_${n}`], need: values[`need_${n}`] })), req });
    } catch (e) {
      if (!isExpected(e)) throw e;
      if (e.status === 403) await denied(req, 'bundle.create', 'bundle');
      return res.status(e.status).send(canManageItems(req.user) && e.status !== 403 ? await newPage(req, values, e.message) : refusePage(req));
    }
    res.redirect(`/bundles/${id}`);
  });

  // ── 세트 하나 ─────────────────────────────────
  // failed 는 방금 하지 못한 일 { kind: 'build' | 'undo', id, values, error, fresh }. 적던 것을 그 칸에 돌려준다.
  function page(req, found, failed = null) {
    const { item, stock, parts, can, builds, warehouses, warehouse, today } = found;
    const manage = canManageItems(req.user);

    const buildForm = () => {
      const v = failed?.kind === 'build' ? failed.values : { warehouse: warehouse.id, on: today, sets: '', submit_key: '' };
      const key = !failed?.fresh && isKey(v.submit_key) ? v.submit_key : crypto.randomUUID();
      return `<h2>세트 만들기</h2>
<form class="card" method="post" action="/bundles/${item.id}/builds">${csrfField(req)}<input type="hidden" name="submit_key" value="${key}" autocomplete="off">
<label>창고 <select name="warehouse" required>${choose}${options(warehouses.map((w) => [w.id, w.name]), v.warehouse)}</select></label>
<label>날짜 <input type="date" name="on" value="${esc(v.on)}" max="${today}" required></label>
<label>몇 세트 <input type="number" name="sets" value="${esc(v.sets)}" min="1" max="${SETS_MAX}" step="1" required></label>
<p class="meta">구성품은 재고에서 빠지고 세트가 들어옵니다. 하나라도 모자라면 아무것도 적지 않습니다.</p>
<button class="primary">만들기</button></form>`;
    };

    const partRow = (p) => {
      const limit = can.limits.includes(p.code);
      return `<tr data-part="${esc(p.code)}" data-need="${p.need}" data-stock="${p.stock}" data-limit="${limit ? 1 : 0}"><td data-label="구성품"><a href="/stock/${p.id}?warehouse=${warehouse.id}">${esc(p.name)}</a>${stoppedTag(p)}<div class="meta">${esc(p.code)}</div></td>
<td class="num" data-label="한 세트에">${num(p.need)}${esc(p.unit)}</td><td class="num" data-label="지금 재고">${num(p.stock)}${esc(p.unit)}</td><td data-label="여기까지">${limit && !p.stopped_at ? '<span class="tag amber">이것 때문에 여기까지</span>' : ''}</td></tr>`;
    };

    const undoCell = (b) => {
      if (b.undone_on) return `<span class="tag gray">풀었음</span> ${b.undone_on} · ${esc(b.undoer)}<br><span class="meta">${esc(b.undo_reason)}</span>`;
      if (!manage) return '';
      const mine = failed?.kind === 'undo' && failed.id === b.id;
      return `<details${mine ? ' open' : ''}><summary>풀기</summary><form method="post" action="/bundles/builds/${b.id}/undo">${csrfField(req)}
<label>까닭 <input name="reason" value="${esc(mine ? failed.values.reason : '')}" maxlength="${REASON_MAX}" required></label>
<p class="meta">${num(b.sets)}세트를 모두 풉니다. 일부만은 안 됩니다. 오늘 날짜로 낱개가 돌아옵니다.</p>
<button class="btn danger">풀기</button></form></details>`;
    };
    const buildRow = (b) => `<tr data-build="${b.id}" data-undone="${b.undone_on ? 1 : 0}"><td class="doc-no" data-label="번호">${esc(b.build_no)}</td><td class="day" data-label="날짜">${b.on_day}${b.written_on === b.on_day ? '' : `<br><span class="meta">${b.written_on} 적음</span>`}</td>
<td data-label="창고">${esc(b.warehouse)}</td><td class="num" data-label="만든 수">${num(b.sets)}세트</td><td data-label="만든 사람">${esc(b.builder)}</td><td class="reason" data-label="풀기">${undoCell(b)}</td></tr>`;

    // 만들기 칸이 없어졌으면(그사이 사용 중지) 적던 수를 따로 보여 준다.
    const showForm = manage && can.stopped.length === 0;
    const lost = failed?.kind === 'build' && !showForm && failed.values.sets.trim() !== '' ? `<p class="meta">저장되지 않은, 적던 것: ${esc(failed.values.on)} · ${esc(failed.values.sets)}세트</p>` : '';
    return layout(req, {
      title: item.name, active: 'bundles',
      body: `<p class="what" data-makeable="${can.sets}">${esc(warehouse.name)}에서 지금 ${can.sets === 0 ? '더 만들 수 없습니다' : `${num(can.sets)}세트까지 만들 수 있습니다`}<br><small class="meta">${whyText(found)}</small></p>
<p class="meta"><a href="/bundles?warehouse=${warehouse.id}">세트</a></p>
<h1>${esc(item.name)}${stoppedTag(item)}</h1>
${tabs(warehouses, warehouse, `/bundles/${item.id}`)}
${errorLine(failed?.error)}${lost}
<p>만들어 둔 것 <b><a href="/stock/${item.id}?warehouse=${warehouse.id}">${num(stock)}${esc(item.unit)}</a></b> <span class="meta">(${esc(item.code)}, ${esc(warehouse.name)})</span></p>
<h2>한 세트에 드는 것</h2>
<table class="cards"><thead><tr><th>구성품</th><th class="num">한 세트에</th><th class="num">지금 재고</th><th></th></tr></thead><tbody>
${parts.map(partRow).join('\n')}
</tbody></table>
<p class="meta">구성은 바꿀 수 없습니다. 속이 달라지면 새 품목으로 새 세트를 만듭니다.</p>
<p class="notice">세트의 원가는 낱개의 원가를 더해 셈하지 않습니다. 원가 담당이 이 품목의 원가에 적은 값을 쓰고, 안 적었으면 ‘모름’ 입니다.</p>
${showForm ? buildForm() : ''}
<h2>만든 기록</h2>
${builds.length ? `<table class="cards"><thead><tr><th>번호</th><th>날짜</th><th>창고</th><th class="num">만든 수</th><th>만든 사람</th><th>풀기</th></tr></thead><tbody>
${builds.map(buildRow).join('\n')}
</tbody></table>
<p class="meta">모든 창고의 기록입니다. 푼 것도 지우지 않고 남깁니다.</p>` : '<div class="card"><p class="meta">아직 만든 것이 없습니다.</p></div>'}`,
    });
  }

  // 하지 못한 일의 응답: 지금 상태로 다시 그린 세트 화면. 고른 창고가 없는 창고면 본사 창고로 보여 준다. 세트가 없으면 404.
  async function failedPage(req, res, { itemId, warehouseId }, e, failed) {
    const found = e.status === 404 ? null : await loadBundle(pool, itemId, warehouseId) ?? await loadBundle(pool, itemId);
    if (!found) return notFound(req, res);
    res.status(e.status).send(page(req, found, { ...failed, error: e.message, fresh: e.fresh }));
  }
  const placeUrl = (p) => `/bundles/${p.item_id}?warehouse=${p.warehouse_id}`;

  r.get('/bundles/:id', async (req, res) => {
    const found = await loadBundle(pool, req.params.id, req.query.warehouse);
    if (!found) return notFound(req, res);
    res.send(page(req, found));
  });

  r.post('/bundles/:id/builds', async (req, res) => {
    const { id } = req.params;
    const values = pick(req.body, BUILD_FIELDS);
    let place;
    try {
      place = await buildSets(pool, { bundleId: id, values, req });
    } catch (e) {
      if (!isExpected(e)) throw e;
      if (e.status === 403) await denied(req, 'bundle.build', 'bundle', id);
      return failedPage(req, res, { itemId: id, warehouseId: values.warehouse }, e, { kind: 'build', values });
    }
    res.redirect(placeUrl(place));
  });

  r.post('/bundles/builds/:id/undo', async (req, res) => {
    const { id } = req.params;
    const values = pick(req.body, ['reason']);
    let place;
    try {
      place = await undoBuild(pool, { id, reason: values.reason, req });
    } catch (e) {
      if (!isExpected(e)) throw e;
      if (e.status === 404) return notFound(req, res);
      if (e.status === 403) await denied(req, 'bundle.undo', 'bundle_build', id);
      const at = await placeOfBuild(pool, id);
      return failedPage(req, res, { itemId: at.item_id, warehouseId: at.warehouse_id }, e, { kind: 'undo', id: String(BigInt(id)), values });
    }
    res.redirect(placeUrl(place));
  });

  return r;
}
