// 계약 화면 (69편). 보는 것은 경영지원팀, 맡은 사람, 그 사람의 지금 부서장이다. 나머지에게는 없는 주소와 같은 404 다.
// 무엇을 할 수 있는지는 policy.js 와 contracts.js 의 ACTIONS 가 정한다. 여기서는 그것을 그리기만 한다.
// 기록: 바꾼 일은 contracts.js 가 남긴다. 거부된 저장(404, 403)은 여기서 denied 로 남긴다. 없는 번호와 화면을 연 것은 남기지 않는다.
import express from 'express';
import { requireLogin } from '../auth.js';
import { record } from '../audit.js';
import {
  ACTIONS, BASIS_MAX, DECISIONS, KINDS, LOOK_AGAIN_DAYS, NAME_MAX, NEAR_DAYS, REASON_MAX, STATES, TOLD_HOW,
  changeContract, createContract, daysUntil, isToldLate, listContracts, loadContract, ownerChoices,
} from '../contracts.js';
import { canManageContracts, canSeeContracts } from '../policy.js';
import { TaskError } from '../tasks.js';
import { layout, esc, fmtDate, csrfField, notFound } from '../views.js';
import { dayText } from './tasks.js';

const CONTRACT_FIELDS = ['name', 'other_side', 'kind', 'ends_on', 'notice_on', 'basis', 'owner_id'];
const INPUTS = {
  edit: CONTRACT_FIELDS, seen: [], decide: ['decision', 'reason'], told: ['told_on', 'told_how'], renew: ['ends_on', 'notice_on', 'basis'], close: [],
};
const pick = (from, names) => Object.fromEntries(names.map((k) => [k, typeof from?.[k] === 'string' ? from[k] : '']));

const LAW_NOTE = '계약서와 그 계약에 맞는 법을 확인하세요. 통지는 보통 보낸 날이 아니라 상대에게 닿은 날이 중요합니다';
const WEEKEND_NOTE = '쉬는 날이어도 날짜를 옮기지 않습니다. 통지기한이나 그 앞에 주말이 끼면 더 일찍 알리세요.';
const APP_NOTE = '앱은 통지기한을 계산하지 않고, 상대에게 알리지도 않고, 저절로 연장으로 바꾸지도 않습니다.';

const STATE_COLOR = { unknown: ' amber', over: ' red', decide: ' amber', tell: ' amber', ended: ' gray' };
const stateTag = (state) => (state ? `<span class="tag${STATE_COLOR[state]}">${STATES[state]}</span>` : '');
const lateTold = (c) => (isToldLate(c) ? ' <span class="tag red">기한 뒤에 통지함</span>' : '');
const UNKNOWN_DAY = '<span class="tag amber">확인 필요</span>';
const dayOfWeek = (day) => new Date(`${day}T00:00:00Z`).getUTCDay();
const isWeekend = (day) => [0, 6].includes(dayOfWeek(day));
// '2월 28일 (일)'. 비어 있으면 '확인 필요'. year 가 아닌 해에만 연도를 붙인다.
const dayCell = (day, year) => (day === null ? UNKNOWN_DAY : `${dayText(day, year)} (${'일월화수목금토'[dayOfWeek(day)]})`);
const options = (pairs, chosen) => pairs.map(([k, label]) => `<option value="${esc(k)}"${String(k) === String(chosen) ? ' selected' : ''}>${esc(label)}</option>`).join('');
const choose = '<option value="">골라 주세요</option>';

// 이력에 적는 칸의 이름과, 값을 읽기 쉽게 바꾸는 법. 여기 없는 칸은 화면에 나오지 않는다.
const person = (v, names) => names.get(v);
const CELLS = {
  name: ['이름'], other_side: ['상대'], kind: ['종류', (v) => KINDS[v]], ends_on: ['끝나는 날'], notice_on: ['통지기한'], basis: ['근거'],
  owner_id: ['맡은 사람', person], seen_on: ['봤음'],
  decision: ['정함', (v) => DECISIONS[v]], decided_by: ['정한 사람', person], decide_reason: ['까닭'],
  told_on: ['통지한 날'], told_how: ['통지한 방법', (v) => TOLD_HOW[v]], told_by: ['통지를 적은 사람', person], closed_on: ['끝낸 날'],
};
const EVENTS = { create: '넣음', edit: '고침', seen: '봤음', decide: '정함', told: '통지함', renew: '연장됨', close: '끝냄' };

const dateFields = (v) => `<label>끝나는 날 <small>(모르면 비워 둡니다. ‘확인 필요’ 로 나옵니다)</small> <input type="date" name="ends_on" value="${esc(v.ends_on)}"></label>
<label>통지기한 <small>(이날까지 알려야 하는 날. 계약서를 보고 적습니다. 모르면 비워 둡니다)</small> <input type="date" name="notice_on" value="${esc(v.notice_on)}"></label>
<label>근거 <small>(통지기한을 적으면 꼭. 계약서의 어느 조항인지)</small> <input name="basis" value="${esc(v.basis)}" maxlength="${BASIS_MAX}" placeholder="제7조 2항"></label>
<p class="notice">${LAW_NOTE}. ${WEEKEND_NOTE}</p>`;

// 넣을 때와 고칠 때가 같은 칸을 쓴다. gone 은 퇴사했지만 아직 맡은 사람으로 적혀 있는 사람 { id, name }.
const contractFields = (v, owners, gone = null) => `<label>이름 <input name="name" value="${esc(v.name)}" maxlength="${NAME_MAX}" required></label>
<label>상대 <input name="other_side" value="${esc(v.other_side)}" maxlength="${NAME_MAX}" required></label>
<label>종류 <select name="kind" required>${choose}${options(Object.entries(KINDS), v.kind)}</select></label>
${dateFields(v)}
<label>맡은 사람 <select name="owner_id" required>${choose}${gone ? options([[gone.id, `${gone.name} (퇴사)`]], v.owner_id) : ''}${options(owners.map((u) => [u.id, `${u.display_name} ${u.title} · ${u.department_name}`]), v.owner_id)}</select></label>
<p class="meta">계약서 파일과 금액은 여기에 넣지 않습니다.</p>`;

export function contractRoutes(pool) {
  const r = express.Router();
  r.use('/contracts', requireLogin);

  const denied = (req, kind, id = null) => record(pool, req, { action: `contract.${kind}`, resourceType: 'contract', resourceId: id, result: 'denied' });

  // 넣는 화면은 경영지원팀만. 볼 계약이 있는 사람에게는 403, 아닌 사람에게는 화면이 있다는 것도 알리지 않는다.
  function refuseNew(req, res) {
    if (!canSeeContracts(req.user)) return notFound(req, res);
    res.status(403).send(layout(req, {
      title: '할 수 없음', active: 'contracts',
      body: '<div class="empty"><h1>할 수 없습니다</h1><p>계약은 경영지원팀만 넣을 수 있습니다.</p><p><a href="/contracts">계약으로</a></p></div>',
    }));
  }

  // ── 목록 ───────────────────────────────────
  r.get('/contracts', async (req, res) => {
    const box = ['look', 'closed'].includes(req.query.box) ? req.query.box : 'open';
    const { today, contracts } = await listContracts(pool, req.user);
    const boxes = { look: contracts.filter((c) => c.look), open: contracts.filter((c) => !c.closed), closed: contracts.filter((c) => c.closed) };
    const year = today.slice(0, 4);
    const left = (c) => {
      if (c.closed || c.notice_on === null) return '';
      const n = daysUntil(c.notice_on, today);
      return `<div class="meta">${n > 0 ? `${n}일 남음` : n === 0 ? '오늘까지' : `${-n}일 지남`}</div>`;
    };
    const now = (c) => {
      if (c.closed) return '<span class="tag gray">끝냄</span>';
      const decided = c.decision ? `<div class="meta">${DECISIONS[c.decision]}${c.told_on ? ' · 통지함' : ''}</div>` : '';
      return `${stateTag(c.state)}${lateTold(c)}${decided}`;
    };
    const owner = (c) => {
      if (!c.owner_left) return esc(c.owner_name);
      return `${esc(c.owner_name)} <span class="tag gray">퇴사</span>${c.closed ? '' : '<div><span class="tag red">맡은 사람을 정해 주세요</span></div>'}`;
    };
    const row = (c) => `<tr data-contract="${c.id}" data-state="${c.state ?? 'none'}"><td data-label="이름"><a href="/contracts/${c.id}">${esc(c.name)}</a><div class="meta">${KINDS[c.kind]} · ${esc(c.other_side)}</div></td>
<td class="day" data-label="통지기한"><b>${dayCell(c.notice_on, year)}</b>${left(c)}</td><td class="day" data-label="끝나는 날">${dayCell(c.ends_on, year)}</td>
<td data-label="챙길 것">${now(c)}</td><td data-label="맡은 사람">${owner(c)}</td></tr>`;
    const tab = (key, href, label) => `<a class="btn${key === box ? '' : ' ghost'}" href="${href}"${key === box ? ' aria-current="page"' : ''}>${label} ${boxes[key].length}</a>`;
    const empty = { look: '지금 챙길 계약이 없습니다.', open: '볼 수 있는 계약이 없습니다.', closed: '끝낸 계약이 없습니다.' };
    res.send(layout(req, {
      title: '계약', active: 'contracts',
      body: `<div class="bar"><h1>계약</h1>${canManageContracts(req.user) ? '<a class="btn" href="/contracts/new">계약 넣기</a>' : ''}</div>
<p class="lead">끝나는 날이 아니라, 그 전에 알려야 하는 통지기한이 이른 것부터입니다.</p>
<div class="row tabs">${tab('look', '/contracts?box=look', '챙길 것')}${tab('open', '/contracts', '전체')}${tab('closed', '/contracts?box=closed', '끝낸 것')}</div>
${boxes[box].length ? `<table class="cards"><thead><tr><th>이름</th><th>통지기한</th><th>끝나는 날</th><th>챙길 것</th><th>맡은 사람</th></tr></thead><tbody>
${boxes[box].map(row).join('\n')}
</tbody></table>` : `<div class="card"><p class="meta">${empty[box]}</p></div>`}
<p class="notice">${LAW_NOTE}. ${WEEKEND_NOTE}</p>
<p class="meta">${APP_NOTE} 메일이나 문자로 알려 주지도 않으므로 앱을 열어야 보입니다.</p>`,
    }));
  });

  // ── 넣기 ───────────────────────────────────
  async function newPage(req, values, error = '') {
    return layout(req, {
      title: '계약 넣기', active: 'contracts',
      body: `<p class="meta"><a href="/contracts">계약</a></p><h1>계약 넣기</h1>
${error ? `<p class="error" role="alert">${esc(error)}</p>` : ''}
<form class="card" method="post" action="/contracts">${csrfField(req)}${contractFields(values, await ownerChoices(pool))}
<button class="primary">넣기</button></form>`,
    });
  }

  // /contracts/:id 보다 먼저 와야 new 를 번호로 읽지 않는다
  r.get('/contracts/new', async (req, res) => {
    if (!canManageContracts(req.user)) return refuseNew(req, res);
    res.send(await newPage(req, pick({}, CONTRACT_FIELDS)));
  });

  r.post('/contracts', async (req, res) => {
    if (!canManageContracts(req.user)) {
      await denied(req, 'create');
      return refuseNew(req, res);
    }
    const values = pick(req.body, CONTRACT_FIELDS);
    let id;
    try {
      id = await createContract(pool, { values, req });
    } catch (e) {
      if (!(e instanceof TaskError)) throw e;
      return res.status(e.status).send(await newPage(req, values, e.message));
    }
    res.redirect(`/contracts/${id}`);
  });

  // ── 한 건 ──────────────────────────────────
  // failed 는 방금 하지 못한 일 { kind, values, error }. 적던 글을 그 칸에 돌려준다.
  async function page(req, { contract: c, events, names, today }, failed = null) {
    const year = today.slice(0, 4);
    const day = (d) => dayCell(d, year);
    // 지금 이 화면에 그 일을 하는 칸이 있는가. 통지는 그만 쓰기로 정했을 때만 적는다.
    const can = (kind) => !c.closed && ACTIONS[kind].can(req.user, c) && (kind !== 'told' || c.decision === 'stop');
    const valuesOf = (kind, now) => (failed?.kind === kind ? failed.values : now);
    const open = (kind) => (failed?.kind === kind ? ' open' : '');
    const form = (kind, inside) => `<form method="post" action="/contracts/${c.id}/${kind}">${csrfField(req)}<input type="hidden" name="rev" value="${c.rev}" autocomplete="off">
${inside}</form>`;

    // 그 칸이 화면에 없으면 적던 글을 따로 보여 준다.
    const lost = !failed || can(failed.kind) ? '' : Object.entries(failed.values)
      .filter(([k, v]) => ['name', 'other_side', 'basis', 'reason'].includes(k) && v.trim() !== '').map(([, v]) => `<p class="post-body">${esc(v)}</p>`).join('');

    // ── 1. 봤음 ──
    const seen = `<section class="card" data-part="seen"><h2>1. 봤음</h2>
<p>${c.seen_on ? `${day(c.seen_on)}에 봤습니다.` : '아직 누르지 않았습니다.'}</p>
<p class="meta">봤다는 것뿐입니다. 계속 쓸지 정한 것도, 상대에게 알린 것도 아닙니다. 누르면 ‘${STATES.decide}’ 만 ${LOOK_AGAIN_DAYS}일 동안 챙길 것에서 빠집니다. 통지기한이 ${NEAR_DAYS}일 안으로 남으면 빠지지 않습니다.</p>
${can('seen') ? form('seen', '<button class="btn ghost">봤음</button>') : ''}</section>`;

    // ── 2. 정함 ──
    const d = valuesOf('decide', { decision: c.decision ?? '', reason: c.decide_reason ?? '' });
    const decideForm = !can('decide') ? '' : form('decide', `<label>어떻게 할까요 <select name="decision" required>${choose}${options(Object.entries(DECISIONS), d.decision)}</select></label>
<label>까닭 <input name="reason" value="${esc(d.reason)}" maxlength="${REASON_MAX}" required></label>
${c.told_on ? '<p class="notice">‘계속 씀’ 으로 바꾸면 적어 둔 통지는 비워지고 이력에만 남습니다. 상대에게는 이미 알렸으니 다시 연락해야 합니다.</p>' : ''}
<button class="primary">${c.decision ? '바꾸기' : '정하기'}</button>`);
    const decided = `<section class="card" data-part="decision"><h2>2. 정함</h2>
${c.decision ? `<p><b>${DECISIONS[c.decision]}</b> · ${esc(c.decide_reason)}</p><p class="meta">${esc(c.decider)} · ${esc(fmtDate(c.decided_at))}</p>` : '<p>아직 정하지 않았습니다.</p>'}
<p class="meta">회사 안에서 정한 것입니다. 상대에게 알린 것은 아닙니다. 맡은 사람과 그 부서장이 정합니다.</p>
${decideForm && c.decision ? `<details${open('decide')}><summary>바꾸기</summary>${decideForm}</details>` : decideForm}</section>`;

    // ── 3. 통지함 ──
    const t = valuesOf('told', { told_on: c.told_on ?? today, told_how: c.told_how ?? '' });
    const toldForm = !can('told') ? '' : form('told', `<label>상대에게 알린 날 <input type="date" name="told_on" value="${esc(t.told_on)}" max="${today}" required></label>
<label>어떻게 <select name="told_how" required>${choose}${options(Object.entries(TOLD_HOW), t.told_how)}</select></label>
<button class="primary">통지한 것으로 적기</button>`);
    const notTold = c.decision === 'stop' ? '아직 상대에게 알린 기록이 없습니다.' : '적은 통지가 없습니다. 그만 쓰기로 정했을 때만 적습니다.';
    const told = `<section class="card" data-part="told"><h2>3. 통지함</h2>
${c.told_on ? `<p><b>${day(c.told_on)}</b> ${TOLD_HOW[c.told_how]}로 알림${lateTold(c)}</p><p class="meta">${esc(c.teller)} 적음</p>` : `<p>${notTold}</p>`}
<p class="meta">앱이 보내는 것이 아닙니다. 직접 알린 다음에 언제 어떻게 알렸는지 적습니다.</p>
${toldForm && c.told_on ? `<details${open('told')}><summary>잘못 적었으면 고치기</summary>${toldForm}</details>` : toldForm}</section>`;

    // ── 경영지원팀이 하는 일 ──
    let manage = '';
    if (can('edit')) {
      const now = Object.fromEntries(CONTRACT_FIELDS.map((k) => [k, c[k] ?? '']));
      const gone = c.owner_left ? { id: c.owner_id, name: c.owner_name } : null;
      manage = `<section class="card"><h2>경영지원팀</h2>
<details${open('renew')}><summary>연장됨으로 적기</summary>${form('renew', `<p class="meta">지금 날짜는 이력에 남고, 봤음과 정함, 통지함은 비워집니다.</p>${dateFields(valuesOf('renew', { ends_on: '', notice_on: '', basis: c.basis ?? '' }))}<button class="primary">연장됨</button>`)}</details>
<details${open('edit')}><summary>고치기</summary>${form('edit', `${contractFields(valuesOf('edit', now), await ownerChoices(pool), gone)}<button class="primary">저장</button>`)}</details>
<details${open('close')}><summary>끝냄으로 적기</summary>${form('close', '<p class="notice">끝낸 계약은 더 바꿀 수 없고, 되돌릴 수도 없습니다.</p><button class="danger">끝냄</button>')}</details></section>`;
    }

    // ── 이력 ──
    const shown = (k, v) => (v === null || v === undefined ? '빈칸' : esc(CELLS[k][1]?.(v, names) ?? v));
    const cell = (e, k) => `<div>${CELLS[k][0]}: ${k in e.old ? `${shown(k, e.old[k])} → ` : ''}${shown(k, e.new[k])}</div>`;
    const history = events.map((e) => `<li data-event="${e.kind}"><b>${EVENTS[e.kind]}</b> <span class="meta">${esc(e.actor)} · ${esc(fmtDate(e.created_at))}</span>
${Object.keys(CELLS).filter((k) => k in e.new).map((k) => cell(e, k)).join('')}</li>`).join('\n');

    return layout(req, {
      title: c.name, active: 'contracts',
      body: `<p class="meta"><a href="/contracts">계약</a></p>
<h1>${esc(c.name)} ${c.closed ? '<span class="tag gray">끝냄</span>' : stateTag(c.state)}</h1>
${failed ? `<p class="error" role="alert">${esc(failed.error)}</p>` : ''}
${lost ? `<div class="card"><p class="meta">저장되지 않은, 적던 글입니다.</p>${lost}</div>` : ''}
${c.owner_left && !c.closed ? '<p class="notice"><b>맡은 사람을 정해 주세요.</b> 맡은 사람이 퇴사했습니다. 저절로 바꾸지 않습니다. 경영지원팀이 ‘고치기’ 에서 정합니다.</p>' : ''}
<section class="card"><dl class="fields"><dt>통지기한</dt><dd><b>${day(c.notice_on)}</b></dd><dt>근거</dt><dd>${c.basis ? esc(c.basis) : '적지 않음'}</dd><dt>끝나는 날</dt><dd>${day(c.ends_on)}</dd>
<dt>상대</dt><dd>${esc(c.other_side)}</dd><dt>종류</dt><dd>${KINDS[c.kind]}</dd><dt>맡은 사람</dt><dd>${esc(c.owner_name)}${c.owner_left ? ' <span class="tag gray">퇴사</span>' : ''}</dd></dl>
${c.notice_on && !c.closed && isWeekend(c.notice_on) ? '<p class="notice"><b>통지기한이 주말입니다.</b> 그 전 평일에 상대에게 닿도록 더 일찍 알리세요.</p>' : ''}
<p class="notice">${LAW_NOTE}. ${WEEKEND_NOTE}</p></section>
${seen}
${decided}
${told}
${manage}
<h2>이력</h2>
<ul class="card own logs">${history}</ul>
<p class="meta">${APP_NOTE}</p>`,
    });
  }

  r.get('/contracts/:id', async (req, res) => {
    const found = await loadContract(pool, req.user, req.params.id);
    if (!found.contract) return notFound(req, res);
    res.send(await page(req, found));
  });

  for (const kind of Object.keys(ACTIONS)) {
    r.post(`/contracts/:id/${kind}`, async (req, res) => {
      const { id } = req.params;
      const { contract, exists } = await loadContract(pool, req.user, id);
      if (!contract) {
        if (exists) await denied(req, kind, id);
        return notFound(req, res);
      }
      const values = pick(req.body, [...INPUTS[kind], 'rev']);
      try {
        await changeContract(pool, { id, kind, values, req });
      } catch (e) {
        if (!(e instanceof TaskError)) throw e;
        if (e.status === 404 || e.status === 403) await denied(req, kind, id);
        const now = await loadContract(pool, req.user, id);   // 그사이에 볼 수 없게 됐을 수도 있어 다시 읽는다
        if (e.status === 404 || !now.contract) return notFound(req, res);
        return res.status(e.status).send(await page(req, now, { kind, values, error: e.message }));
      }
      res.redirect(`/contracts/${id}`);
    });
  }

  return r;
}
