// 회사 차 화면 (75편): 목록과 확인할 것, 차 넣기, 차 하나(떠남, 돌아옴, 최근 운행).
// 무엇을 할 수 있는지는 policy.js 와 vehicles.js 가 정한다. 볼 수 없는 운행은 vehicles.js 가 숫자만 넘긴다(secret).
// 기록: 바꾼 일은 vehicles.js 가 남긴다. 거부된 저장(403)은 여기서 denied 로 남긴다. 화면을 연 것은 남기지 않는다.
import crypto from 'node:crypto';
import express from 'express';
import { requireLogin } from '../auth.js';
import { record } from '../audit.js';
import { isKey } from '../orders.js';
import { canManageVehicles } from '../policy.js';
import { TaskError } from '../tasks.js';
import {
  ACTIONS, KM_MAX, NAME_MAX, PURPOSE_MAX, REASON_MAX, RECENT,
  canDo, changeTrip, createVehicle, gapText, gapToCheck, isUnchecked, kmText, listVehicles, loadVehicle, startTrip, stopVehicle, vehicleOfTrip,
} from '../vehicles.js';
import { layout, esc, csrfField, notFound } from '../views.js';
import { dayText, leftTag } from './tasks.js';

const NEW_FIELDS = ['name', 'start_km'];
const START_FIELDS = ['start_km', 'purpose', 'gap_reason', 'prev_km', 'submit_key'];
const ACTION_FIELDS = ['end_km', 'reason', 'note', 'rev'];
const pick = (from, names) => Object.fromEntries(names.map((k) => [k, typeof from?.[k] === 'string' ? from[k] : '']));

// 계기판 칸. 휴대폰에서 숫자 자판이 뜬다.
const kmInput = (label, name, value) => `<label>${label} <small>(km, 숫자만)</small> <input name="${name}" value="${esc(value)}" inputmode="numeric" pattern="\\s*[0-9]{1,7}\\s*" title="0부터 ${KM_MAX.toLocaleString('ko-KR')}까지의 숫자" autocomplete="off" required></label>`;
const errorLine = (text) => (text ? `<p class="error" role="alert">${esc(text)}</p>` : '');
const revField = (t) => `<input type="hidden" name="rev" value="${t.rev}" autocomplete="off">`;
const driverText = (t) => `${esc(t.driver_name)} ${esc(t.driver_title)}${leftTag(t.driver_left)}`;

export function vehicleRoutes(pool) {
  const r = express.Router();
  // 누가 어디에 갔는지가 들어 있다. 로그아웃한 뒤 브라우저나 중간 서버에 남지 않게 한다.
  r.use('/vehicles', requireLogin, (req, res, next) => { res.set('Cache-Control', 'private, no-store'); next(); });

  const denied = (req, action, resourceType, resourceId = null) => record(pool, req, { action, resourceType, resourceId, result: 'denied' });

  function nowText(req, v) {
    if (v.stopped) return '<span class="tag gray">사용 중지</span>';
    if (!v.open) return '탈 수 있음';
    if (v.open.secret) return '다른 사람이 타고 있음';
    return Number(v.open.driver_id) === req.user.id ? '내가 타고 있음' : `${driverText(v.open)} 타고 있음`;
  }

  // ── 목록 ───────────────────────────────────
  // failed 는 방금 하지 못한 확인 { id, values, error }
  async function listPage(req, failed = null) {
    const { vehicles, gaps, today } = await listVehicles(pool, req.user);
    const year = today.slice(0, 4);
    const row = (v) => `<tr data-vehicle="${v.id}" data-out="${v.open ? 1 : 0}" data-km="${v.last_km}"><td data-label="차"><a href="/vehicles/${v.id}">${esc(v.name)}</a></td>
<td data-label="지금">${nowText(req, v)}</td><td data-label="마지막 계기판" class="num">${kmText(v.last_km)}</td></tr>`;
    const gapRow = (t) => `<tr data-gap="${t.id}" data-gap-kind="${gapToCheck(t)}"><td data-label="차"><a href="/vehicles/${t.vehicle_id}">${esc(t.vehicle_name)}</a></td>
<td data-label="떠난 날">${dayText(t.out_on, year)} · ${driverText(t)}</td><td data-label="앞 기록" class="num">${kmText(t.prev_km)}</td><td data-label="떠날 때" class="num">${kmText(t.start_km)}</td>
<td data-label="차이">${gapText(t)}</td><td data-label="까닭" class="reason">${esc(t.gap_reason)}</td>
<td class="act" data-label="확인"><form class="act" method="post" action="/vehicles/trips/${t.id}/check">${csrfField(req)}${revField(t)}<label>확인한 것 <input name="note" value="${esc(failed?.id === t.id ? failed.values.note : '')}" maxlength="${REASON_MAX}" required></label><button class="primary">확인함</button></form></td></tr>`;
    return layout(req, {
      title: '회사 차', active: 'vehicles',
      body: `<div class="bar"><h1>회사 차</h1>${canManageVehicles(req.user) ? '<a class="btn" href="/vehicles/new">차 넣기</a>' : ''}</div>
${errorLine(failed?.error)}
${vehicles.length ? `<table class="cards"><thead><tr><th>차</th><th>지금</th><th class="num">마지막 계기판</th></tr></thead><tbody>
${vehicles.map(row).join('\n')}
</tbody></table>` : '<div class="card"><p class="meta">넣은 차가 없습니다.</p></div>'}
<p class="meta">차를 누르면 떠난 것과 돌아온 것을 적습니다. 예약은 받지 않습니다.</p>
${gaps === null ? '' : `<h2>확인할 것 ${gaps.length}건</h2>
${gaps.length ? `<table class="cards"><thead><tr><th>차</th><th>떠난 날</th><th class="num">앞 기록</th><th class="num">떠날 때</th><th>차이</th><th>까닭</th><th>확인</th></tr></thead><tbody>
${gaps.map(gapRow).join('\n')}
</tbody></table>` : '<div class="card"><p class="meta">앞 기록과 이어지지 않는 것이 없습니다.</p></div>'}
<p class="meta">떠날 때 숫자가 앞 기록과 다른 운행입니다. 앞에서 안 적었을 수도, 잘못 적었을 수도 있습니다. 확인해도 숫자는 바뀌지 않습니다.</p>`}`,
    });
  }

  r.get('/vehicles', async (req, res) => res.send(await listPage(req)));

  // ── 차 넣기 ─────────────────────────────────
  const refusePage = (req, text) => layout(req, {
    title: '할 수 없습니다', active: 'vehicles', body: `<div class="empty"><h1>할 수 없습니다</h1><p>${esc(text)}</p><p><a href="/vehicles">회사 차로</a></p></div>`,
  });
  const newPage = (req, values, error = '') => layout(req, {
    title: '차 넣기', active: 'vehicles',
    body: `<p class="meta"><a href="/vehicles">회사 차</a></p><h1>차 넣기</h1>
${errorLine(error)}
<form class="card" method="post" action="/vehicles">${csrfField(req)}
<label>부르는 이름 <small>(예: 업무용 1호)</small> <input name="name" value="${esc(values.name)}" maxlength="${NAME_MAX}" required></label>
<p class="notice">차 번호는 적지 마세요.</p>
${kmInput('처음 계기판', 'start_km', values.start_km)}
<p class="meta">넣은 뒤에는 이름과 처음 계기판을 고칠 수 없습니다. 그만 쓰는 차는 지우지 않고 사용 중지합니다.</p>
<button class="primary">넣기</button></form>`,
  });

  // /vehicles/:id 보다 먼저 와야 new 를 번호로 읽지 않는다
  r.get('/vehicles/new', (req, res) => {
    if (!canManageVehicles(req.user)) return res.status(403).send(refusePage(req, '차는 경영지원팀만 넣을 수 있습니다.'));
    res.send(newPage(req, pick({}, NEW_FIELDS)));
  });

  r.post('/vehicles', async (req, res) => {
    const values = pick(req.body, NEW_FIELDS);
    let id;
    try {
      id = await createVehicle(pool, { values, req });
    } catch (e) {
      if (!(e instanceof TaskError)) throw e;
      if (e.status === 403) {
        await denied(req, 'vehicle.create', 'vehicle');
        return res.status(403).send(refusePage(req, e.message));
      }
      return res.status(e.status).send(newPage(req, values, e.message));
    }
    res.redirect(`/vehicles/${id}`);
  });

  // ── 차 하나 ─────────────────────────────────
  // failed 는 방금 하지 못한 일 { kind, values, error, askReason, fresh }. 적던 것을 그 칸에 돌려준다.
  function page(req, { vehicle: v, trips, fixes, today }, failed = null) {
    const year = today.slice(0, 4);
    const typed = (kind, name) => (failed?.kind === kind ? failed.values[name] : '');

    // 까닭 칸은 두 숫자가 달라서 멈춘 다음에 나온다.
    const startForm = () => {
      const reason = typed('start', 'gap_reason');
      const key = !failed?.fresh && isKey(typed('start', 'submit_key')) ? typed('start', 'submit_key') : crypto.randomUUID();
      return `<h2>떠남</h2><form method="post" action="/vehicles/${v.id}/trips">${csrfField(req)}<input type="hidden" name="submit_key" value="${key}" autocomplete="off"><input type="hidden" name="prev_km" value="${v.prev_km}" autocomplete="off">
${kmInput('떠날 때 계기판', 'start_km', typed('start', 'start_km'))}
<p class="meta">차에 보이는 숫자를 그대로 적으세요. 앞 기록과 달라도 맞추지 않습니다.</p>
<label>가는 곳과 일 <input name="purpose" value="${esc(typed('start', 'purpose'))}" maxlength="${PURPOSE_MAX}" required></label>
${failed?.askReason || reason ? `<label>숫자가 다른 까닭 <small>(모르면 ‘모름’)</small> <input name="gap_reason" value="${esc(reason)}" maxlength="${REASON_MAX}"></label>` : ''}
<p class="meta">가는 곳과 까닭은 나와 경영지원팀에게만 보입니다.</p>
<button class="primary">떠남</button></form>`;
    };
    const endForm = (t) => `<h2>돌아옴</h2><form method="post" action="/vehicles/trips/${t.id}/end">${csrfField(req)}${revField(t)}
${kmInput('돌아왔을 때 계기판', 'end_km', typed('end', 'end_km'))}
${Number(t.driver_id) === req.user.id ? '' : '<p class="meta">탄 사람 대신 적으면 ‘대신 적음’ 으로 남습니다.</p>'}
<button class="primary">돌아옴</button></form>`;

    let now;
    if (v.stopped) now = '<p class="notice">사용 중지한 차입니다. 지난 기록은 그대로 있습니다.</p>';
    else if (!v.open) now = startForm();
    else {
      const t = v.open;
      const who = t.secret ? '다른 사람이 타고 있음' : `${nowText(req, v)} · ${dayText(t.out_on, year)} 떠남`;
      now = `<p><b>${who}</b></p><p>떠날 때 계기판: ${kmText(t.start_km)}${gapText(t) ? ` · ${gapText(t)}` : ''}</p>
${t.secret ? '' : `<p class="post-body">가는 곳과 일: ${esc(t.purpose)}</p>`}
${canSee(t) && canDo('end', req.user, t, today) ? endForm(t) : ''}`;
    }

    const fixable = trips.find((t) => canSee(t) && canDo('fix', req.user, t, today));
    const fixForm = fixable ? `<details class="card"${failed?.kind === 'fix' ? ' open' : ''}><summary>돌아온 계기판을 잘못 적었으면 고치기</summary>
<form method="post" action="/vehicles/trips/${fixable.id}/fix">${csrfField(req)}${revField(fixable)}
<p>지금 적힌 것: 떠날 때 ${kmText(fixable.start_km)}, 돌아왔을 때 <b>${kmText(fixable.end_km)}</b></p>
${kmInput('맞는 계기판', 'end_km', typed('fix', 'end_km'))}
<label>까닭 <input name="reason" value="${esc(typed('fix', 'reason'))}" maxlength="${REASON_MAX}" required></label>
<p class="meta">오늘 안에, 다음 사람이 타기 전에만 고칠 수 있습니다. 앞의 숫자도 남습니다.</p>
<button class="primary">고치기</button></form></details>` : '';
    const stopForm = canManageVehicles(req.user) && !v.stopped && !v.open ? `<details class="card"><summary>그만 쓰는 차면 사용 중지</summary>
<form method="post" action="/vehicles/${v.id}/stop">${csrfField(req)}<p class="notice">되돌릴 수 없습니다. 지난 기록은 남습니다.</p><button class="danger">사용 중지</button></form></details>` : '';

    // 그 칸이 화면에 없으면 적던 글을 따로 보여 준다.
    const hasForm = !failed || { start: !v.stopped && !v.open, end: v.open && canSee(v.open), fix: Boolean(fixable) }[failed.kind];
    const lost = hasForm ? [] : ['start_km', 'purpose', 'gap_reason', 'end_km', 'reason'].map((k) => failed.values[k]?.trim()).filter(Boolean);

    const gapCell = (t) => {
      if (!gapText(t)) return '이어짐';
      if (t.secret) return gapText(t);
      const tag = t.checked_at ? ' <span class="tag gray">확인함</span>' : isUnchecked(t) ? ' <span class="tag amber">확인할 것</span>' : '';
      const note = t.checked_at && canManageVehicles(req.user) ? `<br><span class="meta">${esc(t.checked_name)}: ${esc(t.check_note)}</span>` : '';
      return `${gapText(t)}${tag}<br><span class="meta">앞 기록 ${kmText(t.prev_km)} · 까닭: ${esc(t.gap_reason)}</span>${note}`;
    };
    const endCell = (t) => {
      if (t.end_km === null) return '안 돌아옴';
      if (t.secret) return kmText(t.end_km);
      const instead = t.ended_by !== t.driver_id ? ` <span class="tag gray">대신 적음</span><br><span class="meta">${esc(t.ended_name)}</span>` : '';
      return kmText(t.end_km) + instead + fixes.filter((f) => f.trip_id === t.id)
        .map((f) => `<br><span class="meta">고침: ${kmText(f.old_km)} → ${kmText(f.new_km)} · ${esc(f.actor)} · ${esc(f.reason)}</span>`).join('');
    };
    const dates = (t) => `${dayText(t.out_on, year)}${t.in_on && t.in_on !== t.out_on ? ` ~ ${dayText(t.in_on, year)}` : ''}`;
    const row = (t) => `<tr data-trip="${t.id}"><td data-label="날짜">${t.secret ? '' : dates(t)}</td><td data-label="탄 사람">${t.secret ? '다른 사람' : driverText(t)}</td>
<td data-label="떠날 때">${kmText(t.start_km)}</td><td data-label="돌아왔을 때" class="reason">${endCell(t)}</td><td data-label="앞 기록과" class="reason">${gapCell(t)}</td><td data-label="가는 곳과 일" class="reason">${t.secret ? '' : esc(t.purpose)}</td></tr>`;

    return layout(req, {
      title: v.name, active: 'vehicles',
      body: `<p class="meta"><a href="/vehicles">회사 차</a></p><h1>${esc(v.name)}</h1>
${errorLine(failed?.error)}
${lost.length ? `<div class="card"><p class="meta">저장되지 않은, 적던 것입니다.</p><p class="post-body">${esc(lost.join('\n'))}</p></div>` : ''}
<section class="card"><p class="what" data-prev="${v.prev_km}">앞 기록의 끝: ${kmText(v.prev_km)}</p>
${now}</section>
${fixForm}
<h2>최근 운행 <small class="meta">(${RECENT}건까지)</small></h2>
${trips.length ? `<table class="cards"><thead><tr><th>날짜</th><th>탄 사람</th><th>떠날 때</th><th>돌아왔을 때</th><th>앞 기록과</th><th>가는 곳과 일</th></tr></thead><tbody>
${trips.map(row).join('\n')}
</tbody></table>` : '<div class="card"><p class="meta">아직 운행이 없습니다. 앞 기록의 끝은 처음 계기판입니다.</p></div>'}
<p class="meta">다른 사람의 운행은 숫자만 보입니다.</p>
${stopForm}`,
    });
  }

  const canSee = (t) => !t.secret;

  // 하지 못한 일의 응답: 지금 상태로 다시 그린 차 화면. 차가 없으면 404.
  async function failedPage(req, res, vehicleId, e, failed) {
    const found = e.status === 404 ? null : await loadVehicle(pool, req.user, vehicleId);
    if (!found) return notFound(req, res);
    res.status(e.status).send(page(req, found, { ...failed, error: e.message, askReason: e.askReason, fresh: e.fresh }));
  }

  r.get('/vehicles/:id', async (req, res) => {
    const found = await loadVehicle(pool, req.user, req.params.id);
    if (!found) return notFound(req, res);
    res.send(page(req, found));
  });

  r.post('/vehicles/:id/stop', async (req, res) => {
    const { id } = req.params;
    try {
      await stopVehicle(pool, { id, req });
    } catch (e) {
      if (!(e instanceof TaskError)) throw e;
      if (e.status === 403) await denied(req, 'vehicle.stop', 'vehicle', id);
      return failedPage(req, res, id, e, { kind: 'stop', values: {} });
    }
    res.redirect(`/vehicles/${Number(id)}`);
  });

  r.post('/vehicles/:id/trips', async (req, res) => {
    const { id } = req.params;
    const values = pick(req.body, START_FIELDS);
    let vehicleId;
    try {
      vehicleId = await startTrip(pool, { vehicleId: id, values, req });
    } catch (e) {
      if (!(e instanceof TaskError)) throw e;
      if (e.status === 403) await denied(req, 'trip.start', 'vehicle', id);
      return failedPage(req, res, id, e, { kind: 'start', values });
    }
    res.redirect(`/vehicles/${vehicleId}`);
  });

  for (const kind of Object.keys(ACTIONS)) {
    r.post(`/vehicles/trips/:id/${kind}`, async (req, res) => {
      const { id } = req.params;
      const values = pick(req.body, ACTION_FIELDS);
      const vehicleId = await vehicleOfTrip(pool, id);
      if (vehicleId === null) return notFound(req, res);
      try {
        await changeTrip(pool, { id, kind, values, req });
      } catch (e) {
        if (!(e instanceof TaskError)) throw e;
        if (e.status === 403) await denied(req, `trip.${kind}`, 'trip', id);
        if (kind === 'check') return res.status(e.status).send(await listPage(req, { id: String(Number(id)), values, error: e.message }));
        return failedPage(req, res, vehicleId, e, { kind, values });
      }
      res.redirect(kind === 'check' ? '/vehicles' : `/vehicles/${vehicleId}`);
    });
  }

  return r;
}
