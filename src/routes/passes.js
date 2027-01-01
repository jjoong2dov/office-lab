// 횟수권 화면 (96편): 목록과 다시 볼 취소, 만들기, 하나, 손님에게 보여 줄 화면.
// 남은 횟수와 다시 볼 취소는 passes.js 가, 누가 볼 수 있는지는 policy.js 가 정한다. 여기서는 그것을 그리기만 한다.
// 볼 수 없는 것은 없는 주소와 같은 404 이고, 여기서 denied 로 남긴다.
import crypto from 'node:crypto';
import express from 'express';
import { requireLogin } from '../auth.js';
import { record } from '../audit.js';
import { isKey } from '../orders.js';
import { FIX_MAX, HOLDER_MAX, KINDS, REASON_MAX, TOTAL_MAX, WHAT_MAX, createPass, listCancels, listPasses, loadPass, writeEntry } from '../passes.js';
import { todayInSeoul } from '../stock.js';
import { TaskError } from '../tasks.js';
import { layout, esc, csrfField, notFound } from '../views.js';
import { whenText } from './parcels.js';
import { dayText } from './tasks.js';

const NEW_FIELDS = ['holder', 'tail', 'what', 'total', 'bought_on', 'submit_key'];
const ENTRY_FIELDS = ['submit_key', 'on_day', 'again', 'ref_id', 'reason', 'delta'];
const pick = (from, names) => Object.fromEntries(names.map((k) => [k, typeof from?.[k] === 'string' ? from[k] : '']));
const errorLine = (text) => (text ? `<p class="error" role="alert">${esc(text)}</p>` : '');
const person = (name, title) => `${esc(name)} ${esc(title)}`;
const signed = (n) => (n > 0 ? `+${n}` : n < 0 ? `−${-n}` : '0');
const keyField = (key) => `<input type="hidden" name="submit_key" value="${key}" autocomplete="off">`;

const LIMITS = '값, 환불, 언제까지 쓸 수 있는지, 다른 사람에게 넘기는 것은 다루지 않습니다. 그런 것은 계약한 내용과 법을 따릅니다.';
const NOT_AUTO = '취소했다고 저절로 돌려주지 않습니다. 돌려줄지는 손님과 한 약속에 따라 사람이 정합니다.';
const DONE = { '': ['amber', '아직 안 정함'], giveback: ['', '돌려줌'], keep: ['gray', '안 돌려주기로 함'] };
const doneTag = (done) => `<span class="tag ${DONE[done][0]}">${DONE[done][1]}</span>`;

const BOXES = { all: ['횟수권', '/passes'], cancels: ['다시 볼 취소', '/passes?box=cancels'] };

// 줄의 뜻. 손님에게 보여 줄 화면도 같이 쓰므로 직원 이름과 까닭은 여기에 넣지 않는다.
const SAYS = {
  use: (e) => `씀${e.answer ? ' (취소함)' : ''}`,
  cancel: (e, day) => `${day(e.ref.on_day)}에 쓴 것을 취소함`,
  giveback: (e, day) => `${day(e.ref.on_day)}에 취소한 것을 한 번 돌려줌`,
  keep: (e, day) => `${day(e.ref.on_day)}에 취소한 것은 돌려주지 않기로 함`,
  fix: () => '횟수를 바로잡음',
};
const entryAttrs = (e) => `data-entry="${e.id}" data-kind="${e.kind}" data-delta="${e.delta}" data-left="${e.left}"`;

export function passRoutes(pool) {
  const r = express.Router();
  r.use('/passes', requireLogin, (req, res, next) => { res.set('Cache-Control', 'private, no-store'); next(); });

  const denied = (req, action, id = null, detail = {}) => record(pool, req, { action, resourceType: 'pass', resourceId: id, result: 'denied', detail });

  // ── 목록 ───────────────────────────────────
  const passName = (p) => `<a href="/passes/${p.id}">${esc(p.holder)}</a>${p.tail ? ` <span class="meta">${p.tail}</span>` : ''}<br><span class="meta">${esc(p.pass_no)}</span>`;

  async function passTable(user) {
    const { today, passes } = await listPasses(pool, user);
    const year = today.slice(0, 4);
    const row = (p) => `<tr data-pass="${p.id}" data-left="${p.left}"><td class="reason" data-label="손님">${passName(p)}</td><td class="reason" data-label="무엇">${esc(p.what)}</td>
<td class="num" data-label="남은 횟수"><b>${p.left}번</b> <span class="meta">/ ${p.total}번</span>${p.left === 0 ? ' <span class="tag gray">다 씀</span>' : ''}</td><td data-label="산 날">${dayText(p.bought_on, year)}</td><td data-label="부서">${esc(p.department_name)}</td></tr>`;
    return passes.length ? `<table class="cards"><thead><tr><th>손님</th><th>무엇</th><th>남은 횟수</th><th>산 날</th><th>부서</th></tr></thead><tbody>
${passes.map(row).join('\n')}
</tbody></table>` : '<div class="card"><p class="meta">볼 수 있는 횟수권이 없습니다.</p></div>';
  }

  async function cancelTable(user) {
    const { today, cancels } = await listCancels(pool, user);
    const year = today.slice(0, 4);
    const row = (c) => `<tr data-cancel="${c.id}" data-done="${c.done}"><td class="reason" data-label="손님">${passName(c.pass)}</td><td class="reason" data-label="무엇">${esc(c.pass.what)}</td>
<td data-label="쓴 날">${dayText(c.used_on, year)}</td><td data-label="취소한 날">${dayText(c.cancelled_on, year)}</td><td data-label="돌려줬는지">${doneTag(c.done)}</td></tr>`;
    return `<p class="notice">${NOT_AUTO}</p>
${cancels.length ? `<table class="cards"><thead><tr><th>손님</th><th>무엇</th><th>쓴 날</th><th>취소한 날</th><th>돌려줬는지</th></tr></thead><tbody>
${cancels.map(row).join('\n')}
</tbody></table>` : '<div class="card"><p class="meta">취소한 줄이 없습니다.</p></div>'}`;
  }

  r.get('/passes', async (req, res) => {
    const box = req.query.box ?? 'all';
    if (typeof box !== 'string' || !Object.hasOwn(BOXES, box)) {
      return res.status(400).send(layout(req, {
        title: '없는 목록', active: 'passes', body: '<div class="empty"><h1>없는 목록입니다</h1><p><a href="/passes">횟수권</a></p></div>',
      }));
    }
    const tabs = Object.entries(BOXES)
      .map(([k, [label, href]]) => `<a class="btn${k === box ? '' : ' ghost'}" href="${href}"${k === box ? ' aria-current="page"' : ''}>${label}</a>`).join('');
    res.send(layout(req, {
      title: BOXES[box][0], active: 'passes',
      body: `<div class="bar"><h1>${BOXES[box][0]}</h1><a class="btn" href="/passes/new">횟수권 적기</a></div>
<div class="row tabs">${tabs}</div>
${box === 'cancels' ? await cancelTable(req.user) : await passTable(req.user)}
<p class="meta">만든 때의 부서에 지금 있는 사람과 경영지원팀만 봅니다. ${LIMITS}</p>`,
    }));
  });

  // ── 만들기 ──────────────────────────────────
  async function newPage(req, values, { error = '', fresh = false } = {}) {
    const today = await todayInSeoul(pool);
    return layout(req, {
      title: '횟수권 적기', active: 'passes',
      body: `<p class="meta"><a href="/passes">횟수권</a></p><h1>횟수권 적기</h1>
${errorLine(error)}
<form class="card" method="post" action="/passes">${csrfField(req)}${keyField(!fresh && isKey(values.submit_key) ? values.submit_key : crypto.randomUUID())}
<label>손님 <small>(${HOLDER_MAX}자까지)</small> <input name="holder" value="${esc(values.holder)}" maxlength="${HOLDER_MAX}" autocomplete="off" required></label>
<label>전화번호 뒤 네 자리 <small>(없어도 됩니다)</small> <input name="tail" value="${esc(values.tail)}" inputmode="numeric" pattern="[0-9]{4}" maxlength="4" autocomplete="off"></label>
<label>무엇 <small>(${WHAT_MAX}자까지)</small> <input name="what" value="${esc(values.what)}" maxlength="${WHAT_MAX}" autocomplete="off" required></label>
<label>산 횟수 <small>(1~${TOTAL_MAX})</small> <input type="number" name="total" value="${esc(values.total)}" min="1" max="${TOTAL_MAX}" step="1" required></label>
<label>산 날 <input type="date" name="bought_on" value="${esc(values.bought_on)}" max="${today}" required></label>
<p class="meta">만든 뒤에는 고치거나 지울 수 없습니다. 내 부서 사람과 경영지원팀이 봅니다.</p>
<button class="primary">만들기</button></form>
<p class="notice">${LIMITS}</p>`,
    });
  }

  // new 는 /passes/:id 보다 먼저 와야 번호로 읽지 않는다
  r.get('/passes/new', async (req, res) => { res.send(await newPage(req, pick({}, NEW_FIELDS))); });

  r.post('/passes', async (req, res) => {
    const values = pick(req.body, NEW_FIELDS);
    let id;
    try {
      id = await createPass(pool, { values, req });
    } catch (e) {
      if (!(e instanceof TaskError)) throw e;
      if (e.status === 403) await denied(req, 'pass.create');
      return res.status(e.status).send(await newPage(req, values, { error: e.message, fresh: e.fresh }));
    }
    res.redirect(`/passes/${id}`);
  });

  // ── 하나 ──────────────────────────────────────
  // failed 는 방금 하지 못한 일 { kind, values, error, fresh, again }. 적던 것을 돌려준다.
  function passPage(req, { today, pass: p, entries }, failed = null) {
    const year = today.slice(0, 4);
    const day = (d) => dayText(d, year);
    const typed = (kind, refId = null) => (failed?.kind === kind && (refId === null || failed.values.ref_id === String(refId)) ? failed.values : null);
    // 칸마다 자기 확인 값을 갖는다. 저장하지 못한 것(back)은 같은 값을 다시 쓴다.
    const form = (kind, back, inner) => `<form method="post" action="/passes/${p.id}/${kind}">${csrfField(req)}${keyField(back && !failed.fresh && isKey(back.submit_key) ? back.submit_key : crypto.randomUUID())}${inner}</form>`;
    const reason = (back) => `<label>까닭 <small>(${REASON_MAX}자까지)</small> <input name="reason" value="${esc(back?.reason)}" maxlength="${REASON_MAX}" autocomplete="off" required></label>`;
    const fold = (label, kind, e, inner) => {
      const back = typed(kind, e.id);
      return `<details${back ? ' open' : ''}><summary>${label}</summary>${form(kind, back, `<input type="hidden" name="ref_id" value="${e.id}">${inner(back)}`)}</details>`;
    };

    const actions = (e) => {
      if (e.answer) return '';
      if (e.kind === 'use') return fold('취소', 'cancel', e, () => '<p class="meta">취소만으로는 남은 횟수가 바뀌지 않습니다. 돌려줄지는 다음에 정합니다.</p><button class="danger">이 쓴 것을 취소함</button>');
      if (e.kind !== 'cancel') return '';
      return fold('돌려줌', 'giveback', e, () => '<p class="meta">남은 횟수가 하나 늡니다.</p><button class="primary">한 번 돌려줌</button>')
        + fold('안 돌려줌', 'keep', e, (back) => `${reason(back)}<button>돌려주지 않기로 함</button>`);
    };
    const row = (e) => `<tr ${entryAttrs(e)}><td data-label="날">${day(e.on_day)}</td><td class="reason" data-label="무엇">${SAYS[e.kind](e, day)}${e.kind === 'cancel' ? ` ${doneTag(e.answer?.kind ?? '')}` : ''}${e.note ? `<br><span class="meta">까닭: ${esc(e.note)}</span>` : ''}</td>
<td class="num" data-label="바뀐 횟수">${signed(e.delta)}</td><td class="num" data-label="그때 남은 횟수"><b>${e.left}번</b></td><td data-label="적은 사람">${person(e.actor, e.actor_title)}<br><span class="meta">${whenText(e.created_at, year)}</span></td><td data-label="하는 일">${actions(e)}</td></tr>`;

    // 같은 날이라 멈춘 것. 맞다고 한 날이 바뀌지 않게 그 날만 숨은 칸으로 보낸다.
    const again = failed?.again ? `<section class="card"><p><b>${day(failed.values.on_day)}</b>에 쓴 것을 하나 더 적을까요? 그날 두 번 썼을 때만 누르세요.</p>
${form('use', failed.values, `<input type="hidden" name="on_day" value="${esc(failed.values.on_day)}"><input type="hidden" name="again" value="1"><button class="primary">맞습니다. 한 번 더 적기</button>`)}</section>` : '';
    const usePart = p.left > 0
      ? `<section class="card"><h2>쓴 것 적기</h2>${form('use', failed?.again ? null : typed('use'), `<label>쓴 날 <small>(산 날부터 오늘까지)</small> <input type="date" name="on_day" value="${esc(typed('use')?.on_day ?? today)}" min="${p.bought_on}" max="${today}" required></label><button class="primary">한 번 씀</button>`)}</section>`
      : '<p class="notice">다 썼습니다. 더 쓸 수 없습니다.</p>';
    const fixBack = typed('fix');
    const fixPart = `<details class="card"${fixBack ? ' open' : ''}><summary>횟수 바로잡기</summary>
${form('fix', fixBack, `<label>더하거나 뺄 횟수 <small>(-${FIX_MAX}~${FIX_MAX}. 0은 안 됩니다)</small> <input type="number" name="delta" value="${esc(fixBack?.delta)}" min="-${FIX_MAX}" max="${FIX_MAX}" step="1" required></label>${reason(fixBack)}
<p class="meta">안 온 날을 적었으면 그 줄을 취소하고 돌려주세요. 그 밖에 횟수가 틀렸을 때만 쓰고, 까닭에 무엇이 틀렸는지 적습니다.</p><button>바로잡기</button>`)}</details>`;

    // 그사이에 상태가 바뀌어 칸이 없어졌으면 적던 것만이라도 돌려준다
    const target = entries.find((e) => String(e.id) === failed?.values.ref_id);
    const keepGone = failed?.kind === 'keep' && !(target?.kind === 'cancel' && !target.answer);
    const lost = keepGone ? failed.values.reason : failed?.kind === 'use' && p.left < 1 ? failed.values.on_day : '';

    return layout(req, {
      title: `${p.holder} ${p.what}`, active: 'passes',
      body: `<p class="what" data-left="${p.left}">남은 횟수 ${p.left}번 <span class="meta">산 횟수 ${p.total}번</span></p>
<p class="meta"><a href="/passes">횟수권</a></p>
<div class="bar"><h1>${esc(p.holder)} · ${esc(p.what)}</h1><a class="btn ghost" href="/passes/${p.id}/print">손님에게 보여 줄 화면</a></div>
${errorLine(failed?.error)}
${again}
${lost ? `<div class="card"><p class="meta">저장되지 않은, 적던 것입니다.</p><p class="post-body">${esc(lost)}</p></div>` : ''}
<section class="card"><dl class="fields"><dt>번호</dt><dd>${esc(p.pass_no)}</dd><dt>전화번호 뒤 네 자리</dt><dd>${p.tail ?? '적지 않음'}</dd><dt>산 날</dt><dd>${day(p.bought_on)}</dd>
<dt>만든 사람</dt><dd>${person(p.creator, p.creator_title)} <span class="meta">${esc(p.department_name)} · ${whenText(p.created_at, year)}</span></dd></dl></section>
${usePart}
<h2>적은 줄</h2>
${entries.length ? `<table class="cards"><thead><tr><th>날</th><th>무엇</th><th>바뀐 횟수</th><th>그때 남은 횟수</th><th>적은 사람</th><th>하는 일</th></tr></thead><tbody>
${entries.map(row).join('\n')}
</tbody></table>
<p class="meta">적은 순서입니다. 지난 일을 나중에 적을 수 있어 날짜 순서와 다를 수 있습니다. 줄은 고치거나 지울 수 없습니다. ${NOT_AUTO}</p>` : '<div class="card"><p class="meta">아직 적은 줄이 없습니다.</p></div>'}
${fixPart}
<p class="notice">${LIMITS}</p>`,
    });
  }

  async function findOr404(req, res, kind) {
    const { found, hidden } = await loadPass(pool, req.user, req.params.id);
    if (hidden) await denied(req, 'pass.entry', req.params.id, { kind });
    if (!found) notFound(req, res);
    return found;
  }

  r.get('/passes/:id', async (req, res) => {
    const found = await findOr404(req, res, 'open');
    if (found) res.send(passPage(req, found));
  });

  // ── 손님에게 보여 줄 화면 ───────────────────────────
  // 직원 이름, 까닭(직원끼리 적은 글일 수 있다), 전화번호 뒤 네 자리는 적지 않는다.
  r.get('/passes/:id/print', async (req, res) => {
    const found = await findOr404(req, res, 'print');
    if (!found) return;
    const { today, pass: p, entries } = found;
    const full = (d) => dayText(d, '');   // 종이로 나가므로 해를 늘 적는다
    const row = (e) => `<tr ${entryAttrs(e)}><td>${full(e.on_day)}</td><td>${SAYS[e.kind](e, full)}</td><td class="num">${signed(e.delta)}</td><td class="num">${e.left}번</td></tr>`;
    res.send(`<!doctype html>
<html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>횟수권 ${esc(p.pass_no)} · 예제상사</title><link rel="stylesheet" href="/style.css"></head>
<body class="paper"><main>
<p class="meta no-print"><a href="/passes/${p.id}">횟수권으로</a> · 종이로 뽑으려면 브라우저의 인쇄(Ctrl+P)를 누르세요.</p>
<h1>횟수권 쓴 기록</h1>
<p class="what" data-left="${p.left}">남은 횟수 ${p.left}번</p>
<dl class="fields"><dt>번호</dt><dd>${esc(p.pass_no)}</dd><dt>손님</dt><dd>${esc(p.holder)}</dd><dt>무엇</dt><dd>${esc(p.what)}</dd><dt>산 횟수</dt><dd>${p.total}번</dd><dt>산 날</dt><dd>${full(p.bought_on)}</dd><dt>오늘</dt><dd>${full(today)}</dd></dl>
${entries.length ? `<table><thead><tr><th>날</th><th>무엇</th><th class="num">바뀐 횟수</th><th class="num">그때 남은 횟수</th></tr></thead><tbody>
${entries.map(row).join('\n')}
</tbody></table>
<p class="meta">적은 순서입니다. 지난 일을 나중에 적을 수 있어 날짜 순서와 다를 수 있습니다.</p>` : '<p>아직 쓴 기록이 없습니다.</p>'}
<p class="meta">${LIMITS}</p>
</main></body></html>`);
  });

  for (const kind of KINDS) {
    r.post(`/passes/:id/${kind}`, async (req, res) => {
      const { id } = req.params;
      const values = pick(req.body, ENTRY_FIELDS);
      let saved;
      try {
        saved = await writeEntry(pool, { id, kind, values, req });
      } catch (e) {
        if (!(e instanceof TaskError)) throw e;
        if (e.hidden) await denied(req, 'pass.entry', id, { kind });
        const { found } = e.status === 404 ? { found: null } : await loadPass(pool, req.user, id);
        if (!found) return notFound(req, res);
        return res.status(e.status).send(passPage(req, found, { kind, values, error: e.message, fresh: e.fresh, again: e.again }));
      }
      res.redirect(`/passes/${saved}`);
    });
  }

  return r;
}
