// 고장 신고 화면 (84편): 목록, 신고하기, 신고 하나, 기계.
// 무엇을 할 수 있고 누구에게 이름을 넘길지는 faults.js 가 정한다. 여기서는 받은 것을 그리기만 한다.
// 기록: 바꾼 일은 faults.js 가 남긴다. 거부된 저장(403)은 여기서 denied 로 남긴다. 화면을 연 것은 남기지 않는다.
import express from 'express';
import { requireLogin } from '../auth.js';
import { record } from '../audit.js';
import {
  CODE_MAX, FIXED_DAYS, FIX_MAX, MANAGER_ACTIONS, NAME_MAX, NOTE_MAX, PLACE_MAX, REOPEN_DAYS, SYMPTOMS,
  canDo, createMachine, groups, listFaults, listMachines, listOpen, loadFault, machineText, managerAction, markTold, report, setMachineActive,
} from '../faults.js';
import { canManageFaults } from '../policy.js';
import { TaskError } from '../tasks.js';
import { layout, esc, csrfField, notFound } from '../views.js';
import { whenText } from './parcels.js';
import { leftTag } from './tasks.js';

const REPORT_FIELDS = ['machine_id', 'symptom', 'note'];
const ACTION_FIELDS = ['rev', 'note', 'user_id', 'symptom'];
const MACHINE_FIELDS = ['code', 'name', 'place'];
const pick = (from, names) => Object.fromEntries(names.map((k) => [k, typeof from?.[k] === 'string' ? from[k] : '']));

const when = (at) => whenText(at, new Date().toLocaleString('sv-SE', { timeZone: 'Asia/Seoul' }).slice(0, 4));
const errorLine = (text) => (text ? `<p class="error" role="alert">${esc(text)}</p>` : '');
const options = (pairs, chosen) => `<option value="">골라 주세요</option>${pairs.map(([k, label]) => `<option value="${esc(k)}"${String(k) === String(chosen) ? ' selected' : ''}>${esc(label)}</option>`).join('')}`;
const statusTag = (f) => (f.status === 'open' ? '<span class="tag amber">아직</span>' : '<span class="tag gray">고쳤음</span>');
const reopenedTag = (f) => (f.reopened ? ` <span class="tag red">${f.reopened}번 다시 열림</span>` : '');
const mineTag = (f) => (f.mine ? ' <span class="tag">나도 들어 있음</span>' : '');
const machineLink = (f) => `<a href="/faults/${f.id}">${esc(machineText(f))}</a> <small>${esc(f.place)}</small>`;
const rowStart = (f) => `<tr data-fault="${f.id}" data-status="${f.status}" data-people="${f.people}" data-mine="${f.mine ? 1 : 0}">`;

const DANGER = '<p class="error"><b>연기, 타는 냄새, 물이 새는 것, 감전은 여기에 적기 전에 먼저 떨어지고 전화하세요.</b> 어디에 전화할지는 회사가 정한 곳을 따릅니다.</p>';
const HOW = { new: '새로 적었습니다', joined: '이미 있는 신고에 더했습니다', reopened: '앞의 신고를 다시 열었습니다' };

export function faultRoutes(pool) {
  const r = express.Router();
  r.use(['/faults', '/machines'], requireLogin, (req, res, next) => { res.set('Cache-Control', 'private, no-store'); next(); });

  const denied = (req, action, resourceType, resourceId = null, detail = {}) => record(pool, req, { action, resourceType, resourceId, result: 'denied', detail });

  // ── 목록 ───────────────────────────────────
  r.get('/faults', async (req, res) => {
    const { open, fixed, untold } = await listFaults(pool, req.user);
    const table = (rows, last, cell) => `<table class="cards"><thead><tr><th>기계</th><th>증상</th><th class="num">몇 명</th><th>언제부터</th><th>${last}</th></tr></thead><tbody>
${rows.map((f) => `${rowStart(f)}<td class="reason" data-label="기계">${machineLink(f)}</td><td data-label="증상">${SYMPTOMS[f.symptom]}</td>
<td class="num" data-label="몇 명"><b>${f.people}명</b></td><td data-label="언제부터">${when(f.created_at)}</td><td data-label="${last}">${cell(f)}</td></tr>`).join('\n')}
</tbody></table>`;
    const manages = canManageFaults(req.user);
    res.send(layout(req, {
      title: '고장 신고', active: 'faults',
      body: `<div class="bar"><h1>고장 신고</h1><span class="row">${manages ? '<a class="btn ghost" href="/machines">기계</a>' : ''}<a class="btn" href="/faults/new">신고하기</a></span></div>
${untold.length ? `<div class="ok"><b>고쳤습니다.</b> 확인할 것 ${untold.length}건: ${untold.map((f) => `<a href="/faults/${f.id}">${esc(f.name)} ${SYMPTOMS[f.symptom]}</a>`).join(', ')}</div>` : ''}
<h2>아직 안 끝난 것 ${open.length}건</h2>
${open.length ? table(open, '지금', (f) => statusTag(f) + reopenedTag(f) + mineTag(f)) : '<div class="card"><p class="meta">안 끝난 신고가 없습니다.</p></div>'}
<h2>고친 것 <small class="meta">(최근 ${FIXED_DAYS}일)</small></h2>
${fixed.length ? table(fixed, '고쳤다고 한 때', (f) => `${when(f.fixed_at)} ${statusTag(f)}${reopenedTag(f)}${mineTag(f)}`) : '<div class="card"><p class="meta">최근에 고친 것이 없습니다.</p></div>'}
<p class="meta">신고하기 전에 이미 있는지 먼저 보세요. 누가 신고했는지는 경영지원팀에게만 보입니다.</p>`,
    }));
  });

  // ── 신고하기 ─────────────────────────────────
  async function newPage(req, values, error = '') {
    const [open, machines] = [await listOpen(pool, req.user), (await listMachines(pool)).filter((m) => m.active)];
    const joinCell = (f) => {
      if (f.mine) return '이미 들어 있음';
      if (!groups(f.symptom)) return '<span class="meta">묶지 않습니다. 아래에 따로 적어 주세요</span>';
      if (!f.active) return '<span class="meta">쓰지 않는 기계</span>';
      return `<form class="act" method="post" action="/faults">${csrfField(req)}<input type="hidden" name="machine_id" value="${f.machine_id}"><input type="hidden" name="symptom" value="${f.symptom}"><button class="primary">나도 겪음</button></form>`;
    };
    return layout(req, {
      title: '고장 신고하기', active: 'faults',
      body: `${DANGER}
<p class="meta"><a href="/faults">고장 신고</a></p><h1>고장 신고하기</h1>
${errorLine(error)}
<h2>지금 안 끝난 것</h2>
${open.length ? `<table class="cards"><thead><tr><th>기계</th><th>증상</th><th class="num">몇 명</th><th>언제부터</th><th>같은 일이면</th></tr></thead><tbody>
${open.map((f) => `${rowStart(f)}<td class="reason" data-label="기계">${machineLink(f)}</td><td data-label="증상">${SYMPTOMS[f.symptom]}</td><td class="num" data-label="몇 명">${f.people}명</td>
<td data-label="언제부터">${when(f.created_at)}</td><td class="act" data-label="같은 일이면">${joinCell(f)}</td></tr>`).join('\n')}
</tbody></table>` : '<div class="card"><p class="meta">안 끝난 신고가 없습니다.</p></div>'}
<h2>여기에 없으면</h2>
${machines.length ? `<form class="card" method="post" action="/faults">${csrfField(req)}
<label>기계 <small>(기계에 붙은 번호를 보고 고르세요)</small> <select name="machine_id" required>${options(machines.map((m) => [m.id, `${machineText(m)} · ${m.place}`]), values.machine_id)}</select></label>
<label>증상 <select name="symptom" required>${options(Object.entries(SYMPTOMS), values.symptom)}</select></label>
<label>한 줄 <small>(${NOTE_MAX}자까지. ‘${SYMPTOMS.etc}’ 이면 꼭 적어 주세요)</small> <input name="note" value="${esc(values.note)}" maxlength="${NOTE_MAX}"></label>
<p class="meta">같은 기계의 같은 증상이 이미 있으면 그 신고에 더해집니다. ‘${SYMPTOMS.etc}’ 은 묶지 않습니다. 고쳤다고 한 지 ${REOPEN_DAYS}일이 안 됐으면 앞의 신고를 다시 엽니다.
이미 들어 있는 신고면 한 줄만 새로 적은 것으로 바뀝니다. 비워 두면 앞에 적은 한 줄도 지워집니다. 내 이름과 한 줄은 나와 경영지원팀에게만 보입니다.</p>
<button class="primary">신고하기</button></form>` : '<div class="card"><p class="meta">고를 수 있는 기계가 없습니다. 경영지원팀이 기계를 넣어야 합니다.</p></div>'}`,
    });
  }

  // /faults/:id 보다 먼저 와야 new 를 번호로 읽지 않는다
  r.get('/faults/new', async (req, res) => res.send(await newPage(req, pick({}, REPORT_FIELDS))));

  r.post('/faults', async (req, res) => {
    const values = pick(req.body, REPORT_FIELDS);
    let made;
    try {
      made = await report(pool, { values, req });
    } catch (e) {
      if (!(e instanceof TaskError)) throw e;
      if (e.status === 403) await denied(req, 'fault.report', 'fault');
      return res.status(e.status).send(await newPage(req, values, e.message));
    }
    res.redirect(`/faults/${made.id}?how=${made.how}`);
  });

  // ── 신고 하나 ─────────────────────────────────
  // 이력의 글. 누구인지는 경영지원팀이 볼 때만 받는다(actor).
  const EVENTS = { report: '신고함', join: '나도 겪음', fix: '고쳤음', reopen: '다시 고장 나 다시 엶', split: '한 명을 다른 증상으로 떼어 냄' };
  const eventRow = (e) => {
    const who = e.actor ? esc(e.actor) : e.mine ? '나' : ['fix', 'split'].includes(e.kind) ? '경영지원팀' : '한 사람';
    return `<li data-event="${e.kind}"><b>${who}</b> ${EVENTS[e.kind]} <span class="meta">${when(e.created_at)}</span>${e.note ? `<p class="post-body">${esc(e.note)}</p>` : ''}</li>`;
  };

  // failed 는 방금 하지 못한 일 { kind, values, error }. 적던 것을 돌려준다.
  function page(req, { fault: f, people, events }, { how = '', failed = null } = {}) {
    const start = (kind) => `<form method="post" action="/faults/${f.id}/${kind}">${csrfField(req)}`;
    const rev = `<input type="hidden" name="rev" value="${f.rev}" autocomplete="off">`;
    const typed = (kind, name) => (failed?.kind === kind ? failed.values[name] : '');
    const fixed = f.status === 'fixed';
    const can = (kind) => canDo(kind, req.user, f);

    const mine = !f.mine ? '' : `<section class="card"><h2>내 신고</h2>
<p>적은 한 줄: ${f.my_note ? esc(f.my_note) : '<span class="meta">없음</span>'}</p>
${!fixed ? '<p class="meta">고쳤다고 적으면 홈에 나옵니다.</p>' : f.told ? '<p class="meta">고쳤다는 것을 확인했습니다.</p>'
    : `${start('told')}<button class="primary">확인했음</button></form><p class="meta">누르면 홈에서 사라집니다. 아직 고장이면 누르지 말고 다시 신고해 주세요.</p>`}</section>`;

    const peopleTable = people === null ? '' : `<section class="card"><h2>겪은 사람</h2>
<table class="cards"><thead><tr><th>이름</th><th>한 줄</th><th>들어온 때</th>${fixed ? '<th>고쳤다는 것</th>' : ''}</tr></thead><tbody>
${people.map((p) => `<tr data-person="${p.user_id}"><td data-label="이름">${esc(p.display_name)} ${esc(p.title)}${leftTag(p.has_left)}</td><td class="reason" data-label="한 줄">${esc(p.note)}</td><td data-label="들어온 때">${when(p.joined_at)}</td>${fixed ? `<td data-label="고쳤다는 것">${p.told ? '확인함' : '아직 확인 안 함'}</td>` : ''}</tr>`).join('\n')}
</tbody></table><p class="meta">이름과 한 줄은 본인과 경영지원팀에게만 보입니다.</p></section>`;

    const fixForm = !can('fix') ? '' : `<section class="card"><h2>고쳤으면</h2>${start('fix')}${rev}
<label>무엇을 했는지 <small>(${FIX_MAX}자까지)</small> <input name="note" value="${esc(typed('fix', 'note'))}" maxlength="${FIX_MAX}" required></label>
<p class="notice">모두가 보는 글입니다. 사람 이름은 적지 마세요.</p>
<button class="primary">고쳤음</button></form>
<p class="meta">들어 있는 ${f.people}명 모두의 홈에 나옵니다. 앱은 정말 고쳐졌는지 모릅니다.</p></section>`;

    const splitForm = !can('split') ? '' : `<details class="card"${failed?.kind === 'split' ? ' open' : ''}><summary>잘못 묶인 사람 떼어 내기</summary>${start('split')}${rev}
<label>누구를 <select name="user_id" required>${options(people.map((p) => [p.user_id, `${p.display_name} ${p.title}${p.note ? ` · ${p.note}` : ''}`]), typed('split', 'user_id'))}</select></label>
<label>어느 증상으로 <select name="symptom" required>${options(Object.entries(SYMPTOMS).filter(([k]) => k !== f.symptom), typed('split', 'symptom'))}</select></label>
<p class="meta">그 증상의 안 끝난 신고가 있으면 거기로, 없으면 새 신고로 옮깁니다. 한 줄도 같이 옮깁니다. 한 줄이 없는 사람은 ‘${SYMPTOMS.etc}’ 으로 옮길 수 없습니다.</p>
<button>떼어 냄</button></form></details>`;

    // 그 사이에 고쳤음 칸이 없어졌으면 적던 글만이라도 돌려준다.
    const lost = typed('fix', 'note').trim() && !can('fix') ? failed.values.note : '';
    return layout(req, {
      title: `${machineText(f)} ${SYMPTOMS[f.symptom]}`, active: 'faults',
      body: `${how ? `<p class="ok" role="status">${HOW[how]}</p>` : ''}
<p class="meta"><a href="/faults">고장 신고</a></p>
<h1>${esc(machineText(f))} · ${SYMPTOMS[f.symptom]}</h1>
<p class="lead">${esc(f.place)}${f.active ? '' : ' · 쓰지 않는 기계'}</p>
${errorLine(failed?.error)}
${lost ? `<div class="card"><p class="meta">저장되지 않은, 적던 글입니다.</p><p class="post-body">${esc(lost)}</p></div>` : ''}
<section class="card"><p class="what" data-now="${f.status}" data-people="${f.people}">${statusTag(f)} ${f.people}명이 겪음${reopenedTag(f)}</p>
<p>${when(f.created_at)}부터${fixed ? ` · ${when(f.fixed_at)}에 고쳤다고 적음` : ''}</p>
${fixed ? `<p class="post-body">한 일: ${esc(f.fix_note)}</p>` : ''}
${f.mine ? '' : '<p class="meta">나는 들어 있지 않습니다. 같은 일을 겪었으면 <a href="/faults/new">신고하기</a>에서 적어 주세요.</p>'}</section>
${mine}${fixForm}${peopleTable}${splitForm}
<h2>이력</h2>
<ul class="card own logs">${events.map(eventRow).join('\n')}</ul>`,
    });
  }

  r.get('/faults/:id', async (req, res) => {
    const found = await loadFault(pool, req.user, req.params.id);
    if (!found) return notFound(req, res);
    // 신고하고 온 본인에게만. 주소를 받은 다른 사람에게는 맞지 않는 말이다.
    const how = found.fault.mine && Object.hasOwn(HOW, String(req.query.how)) ? String(req.query.how) : '';
    res.send(page(req, found, { how }));
  });

  const DO = { told: markTold, ...Object.fromEntries(MANAGER_ACTIONS.map((kind) => [kind, (p, given) => managerAction(p, { ...given, kind })])) };
  for (const [kind, run] of Object.entries(DO)) {
    r.post(`/faults/:id/${kind}`, async (req, res) => {
      const { id } = req.params;
      const values = pick(req.body, ACTION_FIELDS);
      let to;
      try {
        to = await run(pool, { id, values, req });
      } catch (e) {
        if (!(e instanceof TaskError)) throw e;
        if (e.status === 403) await denied(req, 'fault.event', 'fault', id, { kind });
        const found = e.status === 404 ? null : await loadFault(pool, req.user, id);
        if (!found) return notFound(req, res);
        return res.status(e.status).send(page(req, found, { failed: { kind, values, error: e.message } }));
      }
      res.redirect(`/faults/${to}`);
    });
  }

  // ── 기계 ───────────────────────────────────
  const refusePage = (req) => layout(req, {
    title: '할 수 없습니다', active: 'faults', body: '<div class="empty"><h1>할 수 없습니다</h1><p>기계는 경영지원팀만 보고 넣을 수 있습니다.</p><p><a href="/faults">고장 신고로</a></p></div>',
  });
  async function machinesPage(req, values, error = '') {
    const machines = await listMachines(pool);
    const row = (m) => `<tr data-machine="${m.id}" data-active="${m.active ? 1 : 0}"><td data-label="번호"><b>${esc(m.code)}</b></td><td class="reason" data-label="이름">${esc(m.name)}</td><td class="reason" data-label="있는 곳">${esc(m.place)}</td>
<td data-label="지금">${m.active ? '쓰는 중' : '<span class="tag gray">쓰지 않음</span>'}</td>
<td class="act" data-label="바꾸기"><form class="act" method="post" action="/machines/${m.id}/active">${csrfField(req)}<input type="hidden" name="active" value="${m.active ? 0 : 1}" autocomplete="off"><button>${m.active ? '쓰지 않음으로' : '다시 쓰기'}</button></form></td></tr>`;
    return layout(req, {
      title: '기계', active: 'faults',
      body: `<p class="meta"><a href="/faults">고장 신고</a></p><h1>기계</h1>
${errorLine(error)}
${machines.length ? `<table class="cards"><thead><tr><th>번호</th><th>이름</th><th>있는 곳</th><th>지금</th><th>바꾸기</th></tr></thead><tbody>
${machines.map(row).join('\n')}
</tbody></table>` : '<div class="card"><p class="meta">넣은 기계가 없습니다.</p></div>'}
<p class="meta">쓰지 않는 기계에는 신고할 수 없습니다. 이미 있던 신고는 그대로 남습니다.</p>
<form class="card" method="post" action="/machines"><h2>기계 넣기</h2>${csrfField(req)}
<label>번호 <small>(예: M-01. ${CODE_MAX}자까지)</small> <input name="code" value="${esc(values.code)}" maxlength="${CODE_MAX}" required></label>
<label>이름 <small>(예: 2층 프린터)</small> <input name="name" value="${esc(values.name)}" maxlength="${NAME_MAX}" required></label>
<label>있는 곳 <input name="place" value="${esc(values.place)}" maxlength="${PLACE_MAX}" required></label>
<p class="notice">기계에 이 번호를 붙여 두면 신고할 때 고르기 쉽습니다.</p>
<p class="meta">넣은 뒤에는 번호, 이름, 있는 곳을 고칠 수 없습니다.</p>
<button class="primary">넣기</button></form>`,
    });
  }

  r.get('/machines', async (req, res) => {
    if (!canManageFaults(req.user)) return res.status(403).send(refusePage(req));
    res.send(await machinesPage(req, pick({}, MACHINE_FIELDS)));
  });

  // 기계의 저장 둘이 같이 쓰는 틀
  const machinePost = (action, run) => async (req, res) => {
    const values = pick(req.body, [...MACHINE_FIELDS, 'active']);
    const id = req.params.id ?? null;
    try {
      await run(pool, { id, values, req });
    } catch (e) {
      if (!(e instanceof TaskError)) throw e;
      if (e.status === 404) return notFound(req, res);
      if (e.status === 403) {
        await denied(req, action, 'machine', id);
        return res.status(403).send(refusePage(req));
      }
      return res.status(e.status).send(await machinesPage(req, values, e.message));
    }
    res.redirect('/machines');
  };
  r.post('/machines', machinePost('machine.create', createMachine));
  r.post('/machines/:id/active', machinePost('machine.active', setMachineActive));

  return r;
}
