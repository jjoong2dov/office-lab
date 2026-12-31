// 비품 화면 (55편): 목록, 한 대의 예약과 지난 기록, 내주기·반납·받기·취소.
// 누가 쓰고 있는지는 재직자 모두가 본다. 어디에 두었는지와 상태 메모는 담당과 빌린 본인에게만 그린다 (policy.js 의 canSeeLoanNotes).
// 바꾼 일의 기록은 assets.js 가 남긴다. 할 수 없는 사람(403)의 시도는 여기서 denied 로 남긴다.
import express from 'express';
import {
  AHEAD_DAYS, AssetError, CODE_MAX, HISTORY_MAX, KINDS, MAX_DAYS, NAME_MAX, TEXT_MAX,
  assetClock, assetOfLoan, bookAsset, createAsset, handBlock, listAssets, loadAsset, moveLoan, setActive,
} from '../assets.js';
import { requireLogin } from '../auth.js';
import { record } from '../audit.js';
import { canCancelLoan, canManageAssets, canReceiveLoan, canReturnLoan, canSeeLoanNotes } from '../policy.js';
import { layout, esc, fmtDate, csrfField, notFound } from '../views.js';

const LEDGER_NOTE = '<p class="notice">대여 기록은 물건이 어디 있는지 알기 위한 것입니다. 분실·파손 책임을 정하는 자료가 아닙니다.</p>';
const NOTES = `<ul class="meta">
<li>한 대마다 번호가 있는 것만 다룹니다(노트북, 빔프로젝터, 카메라). 개수로 세는 소모품은 <a href="/stock">재고</a>에서 다룹니다. 차량은 운행 기록과 보험이 따로 있어 다루지 않습니다.</li>
<li>‘반납했어요’는 두었다는 말입니다. 비품 담당이 물건을 손에 받고 ‘받았음’을 눌러야 돌아온 것입니다.</li>
<li>기간 늘리기, 사진 붙이기, 바코드는 없습니다. 더 쓰려면 돌려주고 다시 빌립니다.</li>
<li>누가 쓰고 있는지는 모두에게 보입니다. 어디에 두었는지와 상태 메모는 비품 담당과 빌린 본인만 봅니다.</li>
<li>담당은 자기가 빌린 것을 받을 수 없고 다른 담당이 받습니다. 담당이 한 사람뿐인 회사는 이 규칙을 그대로 쓸 수 없습니다.</li>
</ul>`;
const NEW_FIELDS = ['code', 'name', 'note'];

// 요청에서 쓰는 칸만, 글자 하나인 것만 읽는다.
const pick = (from, names) => Object.fromEntries(names.map((k) => [k, typeof from?.[k] === 'string' ? from[k] : '']));
const who = (l) => `${esc(l.user_name)}${l.user_left ? ' <span class="tag gray">퇴사</span>' : ''}`;
const period = (l) => `${l.from_on} ~ ${l.due_on}`;

function stateTag(a) {
  if (a.state === 'off') return '<span class="tag gray">쓰지 않음</span>';
  if (a.state === 'free') return '<span class="tag">비어 있음</span>';
  if (a.state === 'booked') return '<span class="tag amber">예약</span> <span class="meta">아직 내주지 않음</span>';
  if (a.state === 'returning') return '<span class="tag amber">반납 확인 중</span> <span class="meta">담당이 확인할 것</span>';
  return `<span class="tag amber">쓰는 중</span>${a.late ? ' <span class="tag red">늦음</span>' : ''}`;
}

export function assetRoutes(pool) {
  const r = express.Router();
  r.use('/assets', requireLogin);

  async function listPage(req, { error = '', values = pick({}, NEW_FIELDS) } = {}) {
    const assets = await listAssets(pool);
    const row = (a) => `<tr data-asset="${esc(a.code)}" data-state="${a.state}" data-late="${a.late ? 1 : 0}">
<td data-label="비품"><a href="/assets/${a.id}"><b>${esc(a.code)}</b></a> ${esc(a.name)}${a.note ? ` <span class="meta">${esc(a.note)}</span>` : ''}</td>
<td data-label="지금">${stateTag(a)}</td>
<td data-label="누가">${a.now ? who(a.now) : ''}</td>
<td data-label="돌려줄 날" class="day">${a.now ? a.now.due_on : ''}</td>
<td data-label="다음 예약">${a.next ? `<span class="doc-no">${period(a.next)}</span> <span class="meta">${who(a.next)}</span>` : '<span class="meta">없음</span>'}</td></tr>`;
    const errorLine = error ? `<p class="error" role="alert">${esc(error)}</p>` : '';
    const createCard = !canManageAssets(req.user) ? errorLine : `<details class="card"${error ? ' open' : ''}><summary>비품 넣기</summary>
<form method="post" action="/assets">${csrfField(req)}
${errorLine}
<label>코드 <input name="code" value="${esc(values.code)}" maxlength="${CODE_MAX}" placeholder="NB-04" required></label>
<label>이름 <input name="name" value="${esc(values.name)}" maxlength="${NAME_MAX}" required></label>
<label>비고 (없어도 됨) <input name="note" value="${esc(values.note)}" maxlength="${TEXT_MAX}"></label>
<p class="meta">한 대마다 다른 코드를 붙입니다. 영문자·숫자·- 만 쓰고 큰 글자로 저장합니다. 넣은 뒤에는 고치는 화면이 없습니다. 비고는 모두에게 보입니다.</p>
<button class="primary">넣기</button></form></details>`;
    return layout(req, {
      title: '비품', active: 'assets',
      body: `<h1>비품</h1>
<p class="lead">빌리거나 돌려주려면 비품을 누릅니다.</p>
${assets.length ? `<table class="cards"><thead><tr><th>비품</th><th>지금</th><th>누가</th><th>돌려줄 날</th><th>다음 예약</th></tr></thead><tbody>
${assets.map(row).join('\n')}
</tbody></table>` : '<div class="card"><p class="meta">아직 넣은 비품이 없습니다.</p></div>'}
${LEDGER_NOTE}
${createCard}
${NOTES}`,
    });
  }

  // 한 대의 화면. failed 는 방금 하지 못한 일 { kind, values, error }.
  async function show(req, res, assetId, status = 200, failed = null) {
    const [asset, clock] = await Promise.all([loadAsset(pool, assetId), assetClock(pool)]);
    if (!asset) return notFound(req, res);
    const me = req.user;
    const isAdmin = canManageAssets(me);
    const kept = (kind, name) => esc(failed?.kind === kind ? failed.values[name] : '');
    const action = (loan, kind, inside, button, style = 'primary') => `<form method="post" action="/assets/loans/${loan.id}/${kind}">${csrfField(req)}${inside}<button class="${style}">${button}</button></form>`;

    // 지금 들고 있는 사람과, 반납했어요·받았음
    const h = asset.holder;
    const waitText = isAdmin ? '자기가 빌린 것은 받을 수 없습니다. 다른 비품 담당이 받아야 합니다.' : '비품 담당이 물건을 받으면 돌아온 것이 됩니다.';
    const holderCard = !h ? '' : `<section class="card" data-loan="${h.id}"><h2>지금 쓰는 사람: ${who(h)}</h2>
<dl class="fields"><dt>기간</dt><dd>${period(h)}</dd>
<dt>내준 때</dt><dd>${esc(fmtDate(h.handed_at))} <span class="meta">${esc(h.handed_name)}</span></dd>
${h.status === 'returning' ? `<dt>반납했다고 한 때</dt><dd>${esc(fmtDate(h.returned_at))}</dd>` : ''}
${h.status === 'returning' && canSeeLoanNotes(me, h) ? `<dt>둔 곳</dt><dd>${esc(h.returned_place)}</dd>` : ''}</dl>
${h.status === 'returning' && !canReceiveLoan(me, h) ? `<p class="meta">${waitText}</p>` : ''}
${h.status === 'out' && canReturnLoan(me, h) ? `<hr><h2>돌려주기</h2>
${action(h, 'return', `<label>어디에 두었는지 <input name="place" value="${kept('return', 'place')}" maxlength="${TEXT_MAX}" required></label>`, '반납했어요')}
<p class="meta">비품 담당이 받을 때까지는 ‘반납 확인 중’입니다.</p>` : ''}
${canReceiveLoan(me, h) ? `<hr><h2>받기</h2>
${action(h, 'receive', `<label>받은 상태 한 줄 <input name="condition_note" value="${kept('receive', 'condition_note')}" maxlength="${TEXT_MAX}" placeholder="이상 없음" required></label>`, '받았음')}
<p class="meta">물건을 손에 받은 뒤에 누릅니다. 이상이 없어도 ‘이상 없음’이라고 적습니다.</p>` : ''}</section>`;

    const waitingRow = (l) => {
      const block = isAdmin ? handBlock(l, h, clock.today) : null;
      const buttons = [
        isAdmin && !block ? action(l, 'hand', '', '내줌') : '',
        canCancelLoan(me, l) ? action(l, 'cancel', '', '예약 취소', 'btn ghost') : '',
      ].join('');
      return `<tr data-loan="${l.id}"><td data-label="기간" class="day">${period(l)}</td><td data-label="누가">${who(l)}</td>
<td data-label="할 일">${buttons ? `<div class="row">${buttons}</div>` : ''}${block ? `<span class="meta">${esc(block)}</span>` : ''}</td></tr>`;
    };

    const outcome = (l) => {
      if (l.status === 'cancelled') return `취소 <span class="meta">${esc(fmtDate(l.cancelled_at))}</span>`;
      if (l.status === 'booked') return '내주지 않고 기간이 지남';
      return `돌아옴 <span class="meta">${esc(fmtDate(l.received_at))} ${esc(l.received_name)} 받음</span>`;
    };
    const notesOf = (l) => {
      if (l.status !== 'returned') return '';
      if (!canSeeLoanNotes(me, l)) return '<span class="meta">담당과 본인만 봅니다</span>';
      return `${l.returned_place === null ? '<span class="meta">‘반납했어요’ 없이 담당이 바로 받음</span>' : `둔 곳: ${esc(l.returned_place)}`}<br>상태: ${esc(l.condition_note)}`;
    };
    const pastRow = (l) => `<tr data-loan="${l.id}"><td data-label="기간" class="day">${period(l)}</td><td data-label="누가">${who(l)}</td>
<td data-label="어떻게 됐나">${outcome(l)}</td><td data-label="둔 곳과 상태">${notesOf(l)}</td></tr>`;

    const dateInput = (label, name, preset) => `<label>${label} <input type="date" name="${name}" value="${failed?.kind === 'book' ? kept('book', name) : preset}" min="${clock.today}" max="${clock.last}" required></label>`;
    const bookCard = !asset.active ? '<p class="notice">지금은 쓰지 않는 비품이라 빌릴 수 없습니다.</p>' : `<section class="card"><h2>빌리기</h2>
${h ? '<p class="meta">지금 쓰는 사람이 돌려주고 담당이 받아야 다음 사람에게 내줄 수 있습니다.</p>' : ''}
<form method="post" action="/assets/${asset.id}/loans">${csrfField(req)}
<div class="row">${dateInput('시작하는 날', 'from_on', clock.today)}${dateInput('돌려줄 날', 'due_on', '')}</div>
<p class="meta">두 날 모두 ${clock.last}(오늘부터 ${AHEAD_DAYS}일 뒤)까지, 한 번에 ${MAX_DAYS}일까지입니다. 시작하는 날과 돌려줄 날을 모두 셉니다. 시작하는 날에 비품 담당에게 받습니다.</p>
<button class="primary">예약</button></form></section>`;
    const activeCard = !isAdmin ? '' : `<section class="card"><h2>${asset.active ? '쓰지 않음으로 바꾸기' : '다시 쓰기'}</h2>
<form method="post" action="/assets/${asset.id}/active">${csrfField(req)}<input type="hidden" name="active" value="${asset.active ? 0 : 1}">
<p class="meta">${asset.active ? '수리하거나 버릴 때 씁니다. 쓰는 중이거나 앞으로의 예약이 있으면 바꿀 수 없습니다.' : '다시 쓰면 예약할 수 있습니다.'}</p>
<button class="${asset.active ? 'danger' : 'primary'}">${asset.active ? '쓰지 않음' : '다시 쓰기'}</button></form></section>`;

    res.status(status).send(layout(req, {
      title: `${asset.code} ${asset.name}`, active: 'assets',
      body: `<p class="meta"><a href="/assets">비품</a></p>
<h1>${esc(asset.code)} ${esc(asset.name)}</h1>
<p>${stateTag(asset)}${asset.note ? ` <span class="meta">${esc(asset.note)}</span>` : ''}</p>
${failed ? `<p class="error" role="alert">${esc(failed.error)}</p>` : ''}
${holderCard}
<h2>앞으로의 예약</h2>
${asset.waiting.length ? `<table class="cards"><thead><tr><th>기간</th><th>누가</th><th>할 일</th></tr></thead><tbody>
${asset.waiting.map(waitingRow).join('\n')}
</tbody></table>` : '<p class="meta">예약이 없습니다.</p>'}
${bookCard}
<h2>지난 기록</h2>
${LEDGER_NOTE}
${asset.past.length ? `<table class="cards"><thead><tr><th>기간</th><th>누가</th><th>어떻게 됐나</th><th>둔 곳과 상태</th></tr></thead><tbody>
${asset.past.map(pastRow).join('\n')}
</tbody></table>` : '<p class="meta">지난 기록이 없습니다.</p>'}
${asset.hasMore ? `<p class="meta">최근 ${HISTORY_MAX}건만 보여 줍니다.</p>` : ''}
${activeCard}
${NOTES}`,
    }));
  }

  r.get('/assets', async (req, res) => { res.send(await listPage(req)); });
  r.get('/assets/:id', async (req, res) => { await show(req, res, req.params.id); });

  r.post('/assets', async (req, res) => {
    const values = pick(req.body, NEW_FIELDS);
    try {
      res.redirect(`/assets/${await createAsset(pool, { values, req })}`);
    } catch (e) {
      if (!(e instanceof AssetError)) throw e;
      if (e.status === 403) await record(pool, req, { action: 'asset.create', resourceType: 'asset', result: 'denied' });
      res.status(e.status).send(await listPage(req, { error: e.message, values }));
    }
  });

  // 한 가지 일을 하고 그 비품의 화면으로 간다. 업무 오류면 까닭과 함께 지금 상태를 보여 주고, 할 수 없는 사람의 시도는 거부로 기록한다.
  async function run(req, res, { kind, assetId, resourceType, resourceId, values, work }) {
    try {
      await work();
    } catch (e) {
      if (!(e instanceof AssetError)) throw e;
      if (e.status === 403) await record(pool, req, { action: `asset.${kind}`, resourceType, resourceId, result: 'denied' });
      return show(req, res, assetId, e.status, { kind, values, error: e.message });
    }
    res.redirect(`/assets/${assetId}`);
  }

  const ON_ASSET = [
    ['book', 'loans', ['from_on', 'due_on'], (assetId, values, req) => bookAsset(pool, { assetId, values, req })],
    ['active', 'active', ['active'], (assetId, values, req) => setActive(pool, { assetId, active: values.active, req })],
  ];
  for (const [kind, path, names, work] of ON_ASSET) {
    r.post(`/assets/:id/${path}`, async (req, res) => {
      const asset = await loadAsset(pool, req.params.id);
      if (!asset) return notFound(req, res);
      const values = pick(req.body, names);
      await run(req, res, { kind, assetId: asset.id, resourceType: 'asset', resourceId: asset.id, values, work: () => work(asset.id, values, req) });
    });
  }

  for (const kind of KINDS) {
    r.post(`/assets/loans/:id/${kind}`, async (req, res) => {
      const loanId = req.params.id;
      const assetId = await assetOfLoan(pool, loanId);
      if (assetId === null) return notFound(req, res);
      const values = pick(req.body, ['place', 'condition_note']);
      await run(req, res, { kind, assetId, resourceType: 'asset_loan', resourceId: loanId, values, work: () => moveLoan(pool, { loanId, kind, values, req }) });
    });
  }

  return r;
}
