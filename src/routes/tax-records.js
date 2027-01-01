// 세금계산서 기록 화면 (90편): 목록과 출하 하나.
// 상태와 셈은 tax-records.js 가, 누가 볼 수 있는지는 policy.js 가 정한다. 여기서는 그것을 그리기만 한다.
// 기록: 적고 무른 일은 tax-records.js 가 남긴다. 거부된 저장(403)은 여기서 denied 로 남긴다. 화면을 연 것은 남기지 않는다.
import crypto from 'node:crypto';
import express from 'express';
import { requireLogin } from '../auth.js';
import { record } from '../audit.js';
import { TAX_PERCENT } from '../dues.js';
import { isKey } from '../orders.js';
import { canManageTaxRecords } from '../policy.js';
import { TaskError } from '../tasks.js';
import { CHECK_AFTER_DAYS, LIST_DAYS, REASON_MAX, createTaxRecord, daysSince, listTaxRecords, loadTaxRecord, voidTaxRecord } from '../tax-records.js';
import { layout, esc, csrfField, notFound } from '../views.js';
import { whenText } from './parcels.js';
import { dayText } from './tasks.js';

const CREATE_FIELDS = ['issued_on', 'supply', 'vat', 'tail', 'submit_key'];
const VOID_FIELDS = ['record_id', 'rev', 'reason'];
const pick = (from, names) => Object.fromEntries(names.map((k) => [k, typeof from?.[k] === 'string' ? from[k] : '']));
const errorLine = (text) => (text ? `<p class="error" role="alert">${esc(text)}</p>` : '');
const won = (n) => `${Number(n).toLocaleString('ko-KR')}원`;
const signed = (n) => `${n > 0 ? '+' : ''}${won(n)}`;
const person = (name, title) => `${esc(name)} ${esc(title)}`;

const STATES = {
  check: ['red', '끊었는지 확인 필요'], diff: ['red', '금액이 다름'], apart: ['amber', '세무 담당에게 물어볼 것'], wait: ['gray', '기다림'], ok: ['', '맞음'],
};
const stateTag = (state) => `<span class="tag ${STATES[state][0]}">${STATES[state][1]}</span>`;

const OUTSIDE = '<b>이 앱은 세금계산서를 발행하지 않습니다.</b> 다른 곳에서 끊은 것을 사람이 적고, 보낸 것으로 셈한 금액과 맞춰 봅니다.';
const LIMITS = `<p class="meta">출하 한 건에 기록 하나입니다. 한 달 치를 모아 끊는 것, 한 출하를 나눠 끊는 것, 수정해서 다시 끊는 것, 세금이 붙지 않는 물건은 다루지 않습니다.</p>
<p class="meta">${CHECK_AFTER_DAYS}일은 회사 안에서 확인하는 때이고, 법으로 정한 기한이 아닙니다. 언제 끊어야 하는지는 국세청 안내와 세무 담당에게 확인하세요.</p>`;

// 적은 것에서 셈한 것을 뺀 값
const diffOf = (s) => ({ supply: s.record.supply - s.supply, vat: s.record.vat - s.vat });
const diffText = (s) => {
  const d = diffOf(s);
  return `공급가 ${signed(d.supply)}, 세액 ${signed(d.vat)}`;
};

export function taxRecordRoutes(pool) {
  const r = express.Router();
  // 경영지원팀이 아니면 아래의 모든 주소가 403 이다. 출하가 있는지도 알려 주지 않는다.
  const refuse = (req, res) => res.status(403).send(layout(req, {
    title: '할 수 없습니다', active: 'tax-records', body: '<div class="empty"><h1>할 수 없습니다</h1><p>세금계산서 기록은 경영지원팀만 보고 적습니다.</p><p><a href="/">홈으로</a></p></div>',
  }));
  const denied = async (req, res, action, id) => {
    await record(pool, req, { action, resourceType: 'tax_record', result: 'denied', detail: /^\d{1,15}$/.test(id) ? { shipment_id: Number(id) } : {} });
    return refuse(req, res);
  };
  r.use('/tax-records', requireLogin, (req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    if (canManageTaxRecords(req.user)) return next();
    if (req.method !== 'POST') return refuse(req, res);
    const [, id = '', act] = req.path.split('/');
    return denied(req, res, act === 'void' ? 'tax.void' : 'tax.create', id);
  });

  // ── 목록 ───────────────────────────────────
  r.get('/tax-records', async (req, res) => {
    const { today, look, rest, leftovers } = await listTaxRecords(pool);
    const year = today.slice(0, 4);
    const none = '<span class="meta">기록 없음</span>';
    const row = (s) => `<tr data-shipment="${s.id}" data-state="${s.state}"><td class="day" data-label="보낸 날"><a href="/tax-records/${s.id}">${dayText(s.shipped_on, year)}</a></td>
<td data-label="거래처">${esc(s.partner_name)}</td><td class="num" data-label="셈한 공급가">${won(s.supply)}</td><td class="num" data-label="셈한 세액">${won(s.vat)}</td>
<td class="num" data-label="적은 공급가">${s.record ? won(s.record.supply) : none}</td><td class="num" data-label="적은 세액">${s.record ? won(s.record.vat) : none}</td>
<td data-label="지금">${stateTag(s.state)}${s.state === 'diff' ? `<br><span class="meta">${diffText(s)}</span>` : ''}</td></tr>`;
    const table = (list, empty) => (list.length === 0 ? `<div class="card"><p class="meta">${empty}</p></div>`
      : `<table class="cards"><thead><tr><th>보낸 날</th><th>거래처</th><th class="num">셈한 공급가</th><th class="num">셈한 세액</th><th class="num">적은 공급가</th><th class="num">적은 세액</th><th>지금</th></tr></thead><tbody>
${list.map(row).join('\n')}
</tbody></table>`);
    res.send(layout(req, {
      title: '세금계산서 기록', active: 'tax-records',
      body: `<h1>세금계산서 기록</h1>
<p class="notice">${OUTSIDE}</p>
<h2>볼 것</h2>
${table(look, '볼 것이 없습니다.')}
<p class="meta">‘끊었는지 확인 필요’ 는 보낸 날부터 ${CHECK_AFTER_DAYS}일이 지났는데 여기에 기록이 없는 것입니다. 끊어 놓고 적지 않았을 수 있으니 먼저 확인하세요.</p>
<h2>기다리는 것과 맞는 것</h2>
${table(rest, '없습니다.')}
<p class="meta">오늘까지 ${LIST_DAYS}일 동안 보낸 것만 나옵니다. 그보다 앞에 보낸 것은 확인이 안 끝났어도 여기와 홈에 나오지 않습니다. 취소한 출하는 넣지 않았습니다.</p>
${LIMITS}
<p data-leftovers="${leftovers.length}">취소된 출하에 남은 기록 ${leftovers.length}건${leftovers.length ? `: ${leftovers.map((id) => `<a href="/tax-records/${id}">/tax-records/${id}</a>`).join(', ')}` : ''}</p>`,
    }));
  });

  // ── 출하 하나 ─────────────────────────────────
  // failed 는 방금 하지 못한 일 { kind: 'create'|'void', values, error, fresh }. 적던 것을 돌려준다.
  function page(req, { today, shipment: s, voided }, failed = null) {
    const year = today.slice(0, 4);
    const day = (d) => dayText(d, year);
    const typed = (kind) => (failed?.kind === kind ? failed.values : {});
    const w = s.record;
    const canWrite = !w && !s.cancelled;

    const explain = {
      ok: () => '공급가와 세액이 모두 같습니다.',
      diff: () => `적은 것에서 셈한 것을 빼면 <b>${diffText(s)}</b>입니다.`,
      check: () => `보낸 날부터 ${daysSince(s.shipped_on, today)}일이 지났고 여기에 기록이 없습니다. 끊어 놓고 적지 않았을 수 있습니다.`,
      wait: () => `기록이 없습니다. 보낸 날부터 ${CHECK_AFTER_DAYS}일이 지나면 확인할 것에 올라갑니다.`,
      apart: () => '이 출하에 반품이 있어 금액을 맞추지 않습니다.',
    };
    const d = w ? diffOf(s) : { supply: '', vat: '' };
    const verdict = s.cancelled
      ? `<p class="notice" data-cancelled="1"><b>출하가 취소됨</b> · 금액을 맞추지 않습니다.${w ? ' 적어 둔 기록은 그대로 남아 있습니다. 필요 없으면 까닭을 적어 무릅니다.' : ' 새로 적을 수 없습니다.'}</p>`
      : `<p data-state="${s.state}" data-supply-diff="${d.supply}" data-vat-diff="${d.vat}">${stateTag(s.state)} ${explain[s.state]()}</p>`;

    const createForm = () => {
      const v = typed('create');
      const key = !failed?.fresh && isKey(v.submit_key ?? '') ? v.submit_key : crypto.randomUUID();
      return `<h2>끊은 것 적기</h2>
<form class="card" method="post" action="/tax-records/${s.id}">${csrfField(req)}<input type="hidden" name="submit_key" value="${key}" autocomplete="off">
<p class="meta">다른 곳에서 끊은 세금계산서를 보고 적습니다. 위의 셈한 금액을 옮겨 적으면 맞춰 보는 뜻이 없습니다.</p>
<label>끊은 날 <small>(오늘까지. 보낸 날보다 앞이어도 됩니다)</small> <input type="date" name="issued_on" value="${esc(v.issued_on)}" max="${today}" required></label>
<label>공급가 <small>(원, 쉼표 없이)</small> <input type="number" name="supply" value="${esc(v.supply)}" min="0" step="1" autocomplete="off" required></label>
<label>세액 <small>(원, 쉼표 없이)</small> <input type="number" name="vat" value="${esc(v.vat)}" min="0" step="1" autocomplete="off" required></label>
<label>번호 뒤 네 글자 <small>(영문 대문자와 숫자. 없으면 비웁니다)</small> <input name="tail" value="${esc(v.tail)}" maxlength="4" pattern="[A-Z0-9]{4}" autocomplete="off"></label>
<button class="primary">적기</button></form>`;
    };
    const voidForm = () => `<details class="card"${failed?.kind === 'void' ? ' open' : ''}><summary>잘못 적었으면 무르기</summary>
<form method="post" action="/tax-records/${s.id}/void">${csrfField(req)}<input type="hidden" name="record_id" value="${w.id}" autocomplete="off"><input type="hidden" name="rev" value="${w.rev}" autocomplete="off">
<p class="meta">이 앱의 기록만 무릅니다. 이미 끊은 세금계산서가 취소되지는 않습니다. 무른 기록은 지워지지 않고 아래에 남습니다.</p>
<label>까닭 <small>(${REASON_MAX}자까지)</small> <input name="reason" value="${esc(typed('void').reason)}" maxlength="${REASON_MAX}" autocomplete="off" required></label><button class="danger">무르기</button></form></details>`;

    // 그사이 상태가 바뀌어 쓰던 칸이 없어졌으면 적던 것만이라도 돌려준다
    let lost = '';
    if (failed?.kind === 'create' && !canWrite) {
      const v = failed.values;
      lost = `끊은 날 ${v.issued_on}, 공급가 ${v.supply}, 세액 ${v.vat}, 번호 뒤 네 글자 ${v.tail || '없음'}`;
    } else if (failed?.kind === 'void' && !w) lost = failed.values.reason.trim();

    const old = (v) => `<li data-voided="${v.id}">공급가 ${won(v.supply)}, 세액 ${won(v.vat)} <span class="meta">끊은 날 ${day(v.issued_on)}${v.tail ? ` · 번호 뒤 네 글자 ${esc(v.tail)}` : ''} · ${person(v.creator, v.creator_title)} ${whenText(v.created_at, year)}에 적음</span>
<p class="meta"><b>무름</b> ${person(v.voider, v.voider_title)} ${whenText(v.voided_at, year)} · 까닭: ${esc(v.void_reason)}</p></li>`;
    const none = '<span class="meta">기록 없음</span>';
    const written = w
      ? `<td class="num" data-label="공급가">${won(w.supply)}</td><td class="num" data-label="세액">${won(w.vat)}</td><td data-label="언제">${day(w.issued_on)}에 끊음${w.tail ? ` · 번호 뒤 네 글자 ${esc(w.tail)}` : ''}<br><span class="meta">${person(w.creator, w.creator_title)} ${whenText(w.created_at, year)}에 적음</span></td>`
      : `<td class="num" data-label="공급가">${none}</td><td class="num" data-label="세액">${none}</td><td data-label="언제">-</td>`;

    return layout(req, {
      title: '세금계산서 기록', active: 'tax-records',
      body: `<p class="meta"><a href="/tax-records">세금계산서 기록</a></p>
<h1>${day(s.shipped_on)}에 보낸 것</h1>
${errorLine(failed?.error)}
${lost ? `<div class="card"><p class="meta">저장되지 않은, 적던 것입니다.</p><p class="post-body">${esc(lost)}</p></div>` : ''}
<section class="card"><dl class="fields"><dt>거래처</dt><dd>${esc(s.partner_name)}</dd><dt>주문</dt><dd><a href="/orders/${s.order_id}">${esc(s.order_no)}</a></dd><dt>출하</dt><dd>${s.id}번</dd></dl></section>
${verdict}
<table class="cards"><thead><tr><th>무엇</th><th class="num">공급가</th><th class="num">세액</th><th>언제</th></tr></thead><tbody>
<tr data-row="shipped"><td data-label="무엇"><b>보낸 것으로 셈한 금액</b></td><td class="num" data-label="공급가">${won(s.supply)}</td><td class="num" data-label="세액">${won(s.vat)}</td><td data-label="언제">${day(s.shipped_on)}에 보냄</td></tr>
<tr data-row="written"><td data-label="무엇"><b>적은 금액</b></td>${written}</tr>
</tbody></table>
<p class="meta">공급가는 이 출하에서 보낸 수량에 주문 단가를 곱해 더한 것이고, 세액은 그 ${TAX_PERCENT}%에서 원 아래를 버린 것입니다. 공급가와 세액을 따로 맞춥니다.</p>
${w ? voidForm() : ''}${canWrite ? createForm() : ''}
${voided.length ? `<h2>무른 기록</h2>
<ul class="card own logs">${voided.map(old).join('\n')}</ul>` : ''}
<p class="notice">${OUTSIDE}</p>
${LIMITS}`,
    });
  }

  r.get('/tax-records/:id', async (req, res) => {
    const found = await loadTaxRecord(pool, req.params.id);
    if (!found) return notFound(req, res);
    res.send(page(req, found));
  });

  // 적기와 무르기. 못 했으면 그 출하 화면을 그 응답 코드로 다시 보여 준다.
  const act = (kind, fields, work) => async (req, res) => {
    const { id } = req.params;
    const values = pick(req.body, fields);
    let shipmentId;
    try {
      shipmentId = await work(pool, { id, values, req });
    } catch (e) {
      if (!(e instanceof TaskError)) throw e;
      if (e.status === 403) return denied(req, res, `tax.${kind}`, id);
      const found = e.status === 404 ? null : await loadTaxRecord(pool, id);
      if (!found) return notFound(req, res);
      return res.status(e.status).send(page(req, found, { kind, values, error: e.message, fresh: e.fresh }));
    }
    res.redirect(`/tax-records/${shipmentId}`);
  };
  r.post('/tax-records/:id', act('create', CREATE_FIELDS, createTaxRecord));
  r.post('/tax-records/:id/void', act('void', VOID_FIELDS, voidTaxRecord));

  return r;
}
