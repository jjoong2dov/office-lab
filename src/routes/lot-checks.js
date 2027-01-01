// 묶음 찾기 화면 (94편): 살펴볼 묶음의 목록과 하나. 재고 담당과 경영지원팀만 (policy.js 의 canSeeLotChecks).
// 볼 수 없으면 목록은 403, 하나는 없는 주소와 같은 404 다. 거부된 것은 여기서 denied 로 남긴다.
// 받은 곳에 문제가 있다고 적지 않는다. 앱이 아는 것은 같은 묶음에서 나갔다는 기록뿐이다. 원가는 그리지 않는다.
import crypto from 'node:crypto';
import express from 'express';
import { requireLogin } from '../auth.js';
import { record } from '../audit.js';
import {
  CLOSE_MAX, CONTACT_MAX, REASON_MAX,
  addContact, closeLotCheck, countPlaces, createLotCheck, itemOfLot, loadLotCheck, loadLotChecks,
} from '../lot-checks.js';
import { isKey } from '../orders.js';
import { canSeeLotChecks } from '../policy.js';
import { TaskError } from '../tasks.js';
import { layout, esc, csrfField, notFound } from '../views.js';
import { whenText } from './parcels.js';

const pick = (from, names) => Object.fromEntries(names.map((k) => [k, typeof from?.[k] === 'string' ? from[k] : '']));
const errorLine = (text) => (text ? `<p class="error" role="alert">${esc(text)}</p>` : '');
const lostBox = (text) => (text ? `<div class="card"><p class="meta">저장되지 않은, 적던 것입니다.</p><p class="post-body">${esc(text)}</p></div>` : '');
const person = (name, title) => `${esc(name)} ${esc(title)}`;
const num = (n) => n.toLocaleString('ko-KR');
const supplier = (lot) => (lot.partner_name === null ? '모름' : esc(lot.partner_name));
const statusTag = (c) => (c.status === 'open' ? '<span class="tag amber">살펴보는 중</span>' : '<span class="tag gray">끝냄</span>');

const WHY = { same: '살펴볼 묶음' };
const OTHERS = {
  manual: '손으로 적은 나감', bundle: '세트를 만드는 데 씀', count: '재고 조사로 맞춤', correction: '정정', undo: '들어옴이나 입고를 취소함', discard: '반품을 받아 버림', etc: '그 밖',
};
const KNOWS = '앱이 아는 것은 같은 묶음에서 나갔다는 기록뿐입니다. 받은 물건에 문제가 있는지는 모릅니다.';

export function lotCheckRoutes(pool) {
  const r = express.Router();
  r.use('/lot-checks', requireLogin, (req, res, next) => { res.set('Cache-Control', 'private, no-store'); next(); });

  const denied = (req, action, id = null) => record(pool, req, { action, resourceType: 'lot_check', resourceId: id, result: 'denied' });
  const refuse = (req, res) => res.status(403).send(layout(req, {
    title: '할 수 없음', body: '<div class="empty"><h1>할 수 없습니다</h1><p>묶음 찾기는 재고 담당과 경영지원팀만 볼 수 있습니다.</p><p><a href="/">홈으로</a></p></div>',
  }));

  // ── 목록과 올리기 ───────────────────────────────
  // failed 는 올리지 못한 { values, error, fresh }. 적던 것을 돌려준다.
  function listPage(req, { today, checks, items, item, lots }, failed = null) {
    const year = today.slice(0, 4);
    const v = failed?.values ?? {};
    const canPick = lots.some((l) => !l.open_check);
    const key = !failed?.fresh && isKey(v.submit_key ?? '') ? v.submit_key : crypto.randomUUID();
    const checkRow = (c) => `<tr data-check="${c.id}" data-status="${c.status}"><td data-label="품목"><a href="/lot-checks/${c.id}">${esc(c.item_name)}</a><br><span class="meta">${c.in_on}에 들어온 묶음 ${c.lot_id}</span></td>
<td class="reason" data-label="무엇이 이상한지">${esc(c.reason)}</td><td data-label="상태">${statusTag(c)}<br><span class="meta">연락 ${num(c.contacts)}번</span></td><td data-label="올린 사람">${person(c.creator, c.creator_title)}<br><span class="meta">${whenText(c.created_at, year)}</span></td></tr>`;
    const choice = (l) => (l.open_check ? `<a href="/lot-checks/${l.open_check}">살펴보는 중</a>`
      : `<input type="radio" name="lot_id" value="${l.id}"${v.lot_id === String(l.id) ? ' checked' : ''} required aria-label="묶음 ${l.id}">`);
    const lotRow = (l) => `<tr data-lot="${l.id}" data-left="${l.left}"><td data-label="고르기">${choice(l)}</td><td data-label="묶음">${l.id}</td><td class="day" data-label="들어온 날">${l.in_on}</td><td data-label="산 곳">${supplier(l)}</td>
<td class="num" data-label="들어온 수량">${num(l.qty)}${esc(item.unit)}</td><td class="num" data-label="남은 수량">${num(l.left)}${esc(item.unit)}</td></tr>`;
    const lotForm = () => `<h3>${esc(item.name)}의 묶음</h3>
<form method="post" action="/lot-checks">${csrfField(req)}<input type="hidden" name="submit_key" value="${key}" autocomplete="off"><input type="hidden" name="item" value="${item.id}">
<table class="cards"><thead><tr><th>고르기</th><th>묶음</th><th>들어온 날</th><th>산 곳</th><th class="num">들어온 수량</th><th class="num">남은 수량</th></tr></thead><tbody>
${lots.map(lotRow).join('\n')}
</tbody></table>
<p class="meta">같은 날 들어왔어도 묶음이 다르면 따로입니다. 나갔다가 돌아온 것은 처음 묶음의 것으로 셉니다. 입고로 들어온 것이 아니면 산 곳을 모릅니다.</p>
${canPick ? `<section class="card"><label>무엇이 이상한지 <small>(${REASON_MAX}자까지)</small> <input name="reason" value="${esc(v.reason)}" maxlength="${REASON_MAX}" autocomplete="off" required></label><button class="primary">살펴볼 묶음으로 올리기</button></section>` : '<p class="meta">모두 이미 살펴보는 중입니다.</p>'}</form>`;
    return layout(req, {
      title: '묶음 찾기', active: 'lot-checks',
      body: `<h1>묶음 찾기</h1>
${errorLine(failed?.error)}
${canPick ? '' : lostBox(v.reason)}
<p class="notice">들어온 묶음을 고르면 그 묶음에서 나간 출하와 거래처를 찾습니다. ${KNOWS}</p>
<h2>살펴볼 묶음</h2>
${checks.length ? `<table class="cards"><thead><tr><th>품목</th><th>무엇이 이상한지</th><th>상태</th><th>올린 사람</th></tr></thead><tbody>
${checks.map(checkRow).join('\n')}
</tbody></table>` : '<div class="card"><p class="meta">올린 것이 없습니다.</p></div>'}
<h2>묶음 올리기</h2>
<form class="row" method="get" action="/lot-checks"><select name="item" required aria-label="품목"><option value="">품목을 골라 주세요</option>${items.map((i) => `<option value="${i.id}"${i.id === item?.id ? ' selected' : ''}>${esc(i.name)} (${esc(i.code)})</option>`).join('')}</select><button class="btn ghost">묶음 보기</button></form>
${!item ? '' : lots.length ? lotForm() : '<div class="card"><p class="meta">들어온 묶음이 없는 품목입니다.</p></div>'}`,
    });
  }

  r.get('/lot-checks', async (req, res) => {
    if (!canSeeLotChecks(req.user)) {
      await denied(req, 'lot_check.read');
      return refuse(req, res);
    }
    const { item } = pick(req.query, ['item']);
    const found = await loadLotChecks(pool, item);
    if (item !== '' && !found.item) return res.status(400).send(listPage(req, found, { values: {}, error: '없는 품목입니다. 다시 골라 주세요.' }));
    res.send(listPage(req, found));
  });

  r.post('/lot-checks', async (req, res) => {
    const values = pick(req.body, ['lot_id', 'reason', 'submit_key', 'item']);
    let id;
    try {
      id = await createLotCheck(pool, { values, req });
    } catch (e) {
      if (!(e instanceof TaskError)) throw e;
      if (e.status === 403) {
        await denied(req, 'lot_check.create');
        return refuse(req, res);
      }
      const found = await loadLotChecks(pool, await itemOfLot(pool, values.lot_id) || values.item);
      return res.status(e.status).send(listPage(req, found, { values, error: e.message, fresh: e.fresh }));
    }
    res.redirect(`/lot-checks/${id}`);
  });

  // ── 하나 ──────────────────────────────────────
  // failed 는 방금 하지 못한 일 { kind: 'contact'|'close', values, error }.
  function checkPage(req, { today, check: c, lots, contacts }, failed = null) {
    const year = today.slice(0, 4);
    const open = c.status === 'open';
    const amount = (n) => `${num(n)}${esc(c.unit)}`;
    const typed = (kind) => (failed?.kind === kind ? failed.values : {});
    const same = lots.filter((l) => l.why === 'same');
    const places = countPlaces(same.flatMap((l) => l.shipments));
    const inStock = same.reduce((n, l) => n + l.left, 0);

    const contactForm = (s, said) => {
      const back = typed('contact').shipment_id === String(s.shipment_id) ? typed('contact') : null;
      return `<details${back ? ' open' : ''}><summary>${said.length ? '연락한 것 더 적기' : '연락함'}</summary><form method="post" action="/lot-checks/${c.id}/contacts">${csrfField(req)}<input type="hidden" name="shipment_id" value="${s.shipment_id}">
<label>무엇이라고 했는지 <small>(${CONTACT_MAX}자까지)</small> <input name="note" value="${esc(back?.note)}" maxlength="${CONTACT_MAX}" autocomplete="off" required></label><button class="primary">연락함</button></form></details>`;
    };
    const shipmentRow = (s) => {
      const said = contacts.get(s.shipment_id) ?? [];
      const lines = said.map((x) => `<li>${esc(x.note)} <span class="meta">${person(x.actor, x.actor_title)} · ${whenText(x.created_at, year)}</span></li>`).join('');
      const state = said.length ? '<span class="tag">연락함</span>' : s.kept > 0 ? '<span class="tag amber">아직 연락 안 함</span>' : '';
      return `<tr data-shipment="${s.shipment_id}" data-out="${s.qty}" data-back="${s.back}" data-contacted="${said.length ? 1 : 0}"><td data-label="거래처">${esc(s.partner_name)}</td><td data-label="주문"><a href="/orders/${s.order_id}#shipment-${s.shipment_id}">${esc(s.order_no)}</a></td><td class="day" data-label="보낸 날">${s.shipped_on}</td>
<td class="num" data-label="이 묶음에서 나간 수량">${amount(s.qty)}</td><td class="num" data-label="돌아온 수량">${amount(s.back)}</td><td class="num" data-label="남아 있을 수량"><b>${amount(s.kept)}</b>${s.kept === 0 ? '<br><span class="tag gray">모두 돌아옴</span>' : ''}</td>
<td data-label="연락">${state}${lines ? `<ul>${lines}</ul>` : ''}${open ? contactForm(s, said) : ''}</td></tr>`;
    };

    const lotSection = (l) => {
      const others = Object.entries(l.others).map(([kind, n]) => `${OTHERS[kind]} ${amount(n)}`).join(', ');
      const left = [...l.warehouses.map((w) => `${esc(w.warehouse)} ${amount(w.qty)}`), ...(l.pending ? [`반품을 받아 검수를 기다리는 것 ${amount(l.pending)}`] : [])].join(', ');
      return `<section data-lot="${l.id}" data-why="${l.why}"><h2>${WHY[l.why]} ${l.id} <span class="meta">${l.in_on}에 ${amount(l.qty)} 들어옴 · 산 곳 ${supplier(l)}</span></h2>
${l.shipments.length ? `<table class="cards"><thead><tr><th>거래처</th><th>주문</th><th>보낸 날</th><th class="num">이 묶음에서 나간 수량</th><th class="num">돌아온 수량</th><th class="num">남아 있을 수량</th><th>연락</th></tr></thead><tbody>
${l.shipments.map(shipmentRow).join('\n')}
</tbody></table>` : '<div class="card"><p class="meta">이 묶음에서 나간 출하가 없습니다.</p></div>'}
<p>출하가 아닌 나감 ${amount(l.otherOut)}${others ? ` <span class="meta">(${others})</span>` : ''}</p>
${l.others.manual ? '<p class="notice">손으로 적은 나감이 다른 창고로 옮긴 것이면, 옮긴 창고에서는 새 묶음이 되어 그 뒤에 나간 곳은 여기에 나오지 않습니다. 재고 기록의 이유를 확인해 주세요.</p>' : ''}
${l.others.bundle ? '<p class="notice">세트에 들어간 것이 있습니다. 그 세트를 받은 곳은 여기에 나오지 않습니다. 세트 품목의 출하를 따로 확인해 주세요.</p>' : ''}
<p>창고에 ${amount(l.left)}${left ? ` <span class="meta">(${left})</span>` : ''}</p>
<p class="meta" data-in="${l.qty}" data-net-out="${l.netOut}" data-other-out="${l.otherOut}" data-left="${l.left}" data-even="${l.even ? 1 : 0}">나가서 안 돌아온 것 ${num(l.netOut)} + 출하가 아닌 나감 ${num(l.otherOut)} + 창고에 ${num(l.left)} = ${num(l.netOut + l.otherOut + l.left)} · 들어온 수량 ${num(l.qty)} ${l.even ? '<span class="tag">맞음</span>' : '<span class="tag red">맞지 않음</span>'}</p></section>`;
    };

    // 그사이에 끝났거나 결과에 없는 출하라 칸이 없으면 적던 것만이라도 돌려준다
    const hasForm = open && (failed?.kind === 'close' || lots.some((l) => l.shipments.some((s) => String(s.shipment_id) === failed?.values.shipment_id)));
    return layout(req, {
      title: `${c.item_name} 묶음 찾기`, active: 'lot-checks',
      body: `<p class="meta"><a href="/lot-checks">묶음 찾기</a></p>
<h1>${esc(c.item_name)} ${statusTag(c)}</h1>
${errorLine(failed?.error)}
${failed && !hasForm ? lostBox(failed.values.note) : ''}
<p data-places="${places}" data-in-stock="${inStock}">확인해 볼 곳 <b>${num(places)}곳</b> · 창고에 <b>${amount(inStock)}</b></p>
${inStock > 0 ? `<p class="notice">남은 ${amount(inStock)}는 따로 치워 두세요. 앱은 남은 것이 나가는 것을 막지 않습니다.</p>` : ''}
<section class="card"><dl class="fields"><dt>무엇이 이상한지</dt><dd>${esc(c.reason)}</dd><dt>올린 사람</dt><dd>${person(c.creator, c.creator_title)} <span class="meta">${whenText(c.created_at, year)}</span></dd>
${open ? '' : `<dt>끝낸 까닭</dt><dd>${esc(c.close_note)} <span class="meta">${person(c.closer, c.closer_title)} · ${whenText(c.closed_at, year)}</span></dd>`}</dl></section>
<p class="notice">${KNOWS} ${c.tracks_expiry ? '먼저 만료되는 것부터' : '먼저 들어온 것부터'} 나간 것으로 센 기록이라, 창고에서 실제로 그 상자를 꺼냈는지도 모릅니다. 연락은 사람이 합니다.</p>
${lots.map(lotSection).join('\n')}
${open ? `<section class="card"><h2>끝내기</h2><form method="post" action="/lot-checks/${c.id}/close">${csrfField(req)}<input type="hidden" name="rev" value="${c.rev}" autocomplete="off">
<label>까닭 <small>(${CLOSE_MAX}자까지)</small> <input name="note" value="${esc(typed('close').note)}" maxlength="${CLOSE_MAX}" autocomplete="off" required></label><p class="meta">끝내면 연락을 더 적을 수 없고 다시 열 수 없습니다. 같은 묶음을 새로 올릴 수는 있습니다.</p><button>끝냄</button></form></section>`
    : '<p class="meta">끝낸 뒤에도 수량은 지금 기록으로 다시 센 것입니다.</p>'}`,
    });
  }

  r.get('/lot-checks/:id', async (req, res) => {
    const { found, hidden } = await loadLotCheck(pool, req.user, req.params.id);
    if (hidden) await denied(req, 'lot_check.read', req.params.id);
    if (!found) return notFound(req, res);
    res.send(checkPage(req, found));
  });

  const onCheck = (path, { kind, fields, work }) => r.post(`/lot-checks/:id/${path}`, async (req, res) => {
    const { id } = req.params;
    const values = pick(req.body, fields);
    try {
      await work(pool, { id, values, req });
    } catch (e) {
      if (!(e instanceof TaskError)) throw e;
      if (e.hidden) await denied(req, `lot_check.${kind}`, id);
      const { found } = e.status === 404 ? { found: null } : await loadLotCheck(pool, req.user, id);
      if (!found) return notFound(req, res);
      return res.status(e.status).send(checkPage(req, found, { kind, values, error: e.message }));
    }
    res.redirect(`/lot-checks/${Number(id)}`);
  });
  onCheck('contacts', { kind: 'contact', fields: ['shipment_id', 'note'], work: addContact });
  onCheck('close', { kind: 'close', fields: ['rev', 'note'], work: closeLotCheck });

  return r;
}
