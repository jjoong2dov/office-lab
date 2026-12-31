// 택배 화면 (74편): 목록, 적기, 택배 하나. 볼 수 없는 것은 없는 주소와 같은 404 다.
// 무엇을 할 수 있는지는 policy.js 와 parcels.js 의 ACTIONS 가 정한다. 여기서는 그것을 그리기만 한다.
// 기록: 바꾼 일은 parcels.js 가 남긴다. 거부된 저장(404, 403)은 여기서 denied 로 남긴다. 없는 번호와 화면을 연 것은 남기지 않는다.
import crypto from 'node:crypto';
import express from 'express';
import { addDays } from '../attendance.js';
import { requireLogin } from '../auth.js';
import { record } from '../audit.js';
import { isKey } from '../orders.js';
import {
  ACTIONS, BACK_DAYS, KINDS, OLD_DAYS, PLACE_MAX, REASON_MAX,
  canDo, changeParcel, createParcel, isOld, listParcels, loadParcel, ownerChoices,
} from '../parcels.js';
import { canManageParcels } from '../policy.js';
import { todayInSeoul } from '../stock.js';
import { TaskError } from '../tasks.js';
import { layout, esc, csrfField, notFound } from '../views.js';
import { dayText, leftTag } from './tasks.js';

const NEW_FIELDS = ['owner_id', 'kind', 'place', 'arrived_on', 'submit_key'];
const pick = (from, names) => Object.fromEntries(names.map((k) => [k, typeof from?.[k] === 'string' ? from[k] : '']));

const PRIVATE_NOTE = '보낸 사람, 내용물, 송장 번호는 적지 마세요. 개인 물건일 수 있습니다.';
const APP_NOTE = '메일이나 문자는 가지 않습니다. 받을 사람이 앱을 열어야 보입니다.';

// '1월 5일 14:10'. 올해가 아니면 연도를 붙인다.
export function whenText(at, year) {
  const [day, time] = new Date(at).toLocaleString('sv-SE', { timeZone: 'Asia/Seoul', dateStyle: 'short', timeStyle: 'short' }).split(' ');
  return `${dayText(day, year)} ${time}`;
}
// '김하늘 대리가', '이도윤 사원이'
export function subject(name, title) {
  const last = title.charCodeAt(title.length - 1) - 0xac00;
  return `${esc(name)} ${esc(title)}${last >= 0 && last < 11172 && last % 28 !== 0 ? '이' : '가'}`;
}
const ownerText = (p) => `${esc(p.owner_name)} ${esc(p.owner_title)}${p.owner_left ? ' <span class="tag red">받을 사람 퇴사</span>' : ''}`;
const oldTag = (p, today) => (isOld(p, today) ? ' <span class="tag amber">오래 있음</span>' : '');
const options = (pairs, chosen) => pairs.map(([k, label]) => `<option value="${esc(k)}"${String(k) === String(chosen) ? ' selected' : ''}>${esc(label)}</option>`).join('');
const choose = '<option value="">골라 주세요</option>';

const BUTTONS = { take: '가져가기', got: '받았음' };
const hidden = (req, p) => `${csrfField(req)}<input type="hidden" name="rev" value="${p.rev}" autocomplete="off">`;
// 적을 것 없이 바로 누르는 단추. 할 수 없으면 그리지 않는다.
const quick = (req, p) => Object.keys(BUTTONS).filter((kind) => canDo(kind, req.user, p))
  .map((kind) => `<form class="act" method="post" action="/parcels/${p.id}/${kind}">${hidden(req, p)}<button class="primary">${BUTTONS[kind]}</button></form>`).join('');

export function parcelRoutes(pool) {
  const r = express.Router();
  // 누구에게 무엇이 왔는지가 들어 있다. 로그아웃한 뒤 브라우저나 중간 서버에 남지 않게 한다.
  r.use('/parcels', requireLogin, (req, res, next) => { res.set('Cache-Control', 'private, no-store'); next(); });

  const stopPage = (req, title, text) => layout(req, {
    title, active: 'parcels', body: `<div class="empty"><h1>${title}</h1><p>${esc(text)}</p><p><a href="/parcels">택배로</a></p></div>`,
  });

  // ── 목록 ───────────────────────────────────
  const BOXES = { mine: '내가 받을 것', team: '우리 부서에 온 것', all: '안 끝난 모든 것' };
  const EMPTY = { mine: '받을 것이 없습니다.', team: '둔 곳에 있는 우리 부서 사람의 것이 없습니다. 내 것은 ‘내가 받을 것’ 에 있습니다.', all: '안 끝난 것이 없습니다.' };

  r.get('/parcels', async (req, res) => {
    const box = typeof req.query.box === 'string' && Object.hasOwn(BOXES, req.query.box) ? req.query.box : 'mine';
    if (box === 'all' && !canManageParcels(req.user)) return res.status(403).send(stopPage(req, '볼 수 없습니다', '모든 택배는 경영지원팀만 볼 수 있습니다.'));
    const { today, parcels } = await listParcels(pool, req.user, box);
    const year = today.slice(0, 4);
    const row = (p) => `<tr data-parcel="${p.id}" data-status="${p.status}" data-old="${isOld(p, today) ? 1 : 0}"><td data-label="종류"><a href="/parcels/${p.id}">${KINDS[p.kind]}</a></td>
<td data-label="받을 사람">${ownerText(p)}</td>
<td data-label="지금">${p.status === 'here' ? `<b>${esc(p.place)}</b>` : `${subject(p.holder_name, p.holder_title)} 가지고 있음${leftTag(p.holder_left)}`}</td>
<td data-label="도착한 날">${dayText(p.arrived_on, year)}${oldTag(p, today)}</td><td class="act" data-label="할 일">${quick(req, p)}</td></tr>`;
    const tabs = Object.entries(BOXES).filter(([key]) => key !== 'all' || canManageParcels(req.user))
      .map(([key, label]) => `<a class="btn${key === box ? '' : ' ghost'}" href="/parcels?box=${key}"${key === box ? ' aria-current="page"' : ''}>${label}</a>`).join('');
    res.send(layout(req, {
      title: '택배', active: 'parcels',
      body: `<div class="bar"><h1>택배</h1><a class="btn" href="/parcels/new">도착한 것 적기</a></div>
<div class="row tabs">${tabs}</div>
${parcels.length ? `<table class="cards"><thead><tr><th>종류</th><th>받을 사람</th><th>지금</th><th>도착한 날</th><th>할 일</th></tr></thead><tbody>
${parcels.map(row).join('\n')}
</tbody></table>` : `<div class="card"><p class="meta">${EMPTY[box]}</p></div>`}
<p class="meta">물건을 손에 든 다음에 누르세요. 같은 부서 사람이 대신 가져가면 받을 사람에게 누가 언제 가져갔는지 보입니다. ‘오래 있음’ 은 도착한 지 ${OLD_DAYS}일을 넘긴 것입니다. ${APP_NOTE}</p>`,
    }));
  });

  // ── 적기 ───────────────────────────────────
  async function newPage(req, values, { error = '', fresh = false } = {}) {
    const [owners, today] = await Promise.all([ownerChoices(pool), todayInSeoul(pool)]);
    const key = !fresh && isKey(values.submit_key) ? values.submit_key : crypto.randomUUID();
    return layout(req, {
      title: '도착한 것 적기', active: 'parcels',
      body: `<p class="meta"><a href="/parcels">택배</a></p><h1>도착한 것 적기</h1>
${error ? `<p class="error" role="alert">${esc(error)}</p>` : ''}
<form class="card" method="post" action="/parcels">${csrfField(req)}<input type="hidden" name="submit_key" value="${key}" autocomplete="off">
<label>받을 사람 <select name="owner_id" required>${choose}${options(owners.map((u) => [u.id, `${u.display_name} ${u.title} · ${u.department_name}`]), values.owner_id)}</select></label>
<label>종류 <select name="kind" required>${choose}${options(Object.entries(KINDS), values.kind)}</select></label>
<label>둔 곳 <small>(예: 1층 안내실 둘째 선반)</small> <input name="place" value="${esc(values.place)}" maxlength="${PLACE_MAX}" required></label>
<p class="notice">${PRIVATE_NOTE}</p>
<label>도착한 날 <small>(오늘이나 지난 ${BACK_DAYS}일 안)</small> <input type="date" name="arrived_on" value="${esc(values.arrived_on || (error ? '' : today))}" min="${addDays(today, -BACK_DAYS)}" max="${today}" required></label>
<p class="meta">적은 뒤에는 받을 사람과 종류를 고칠 수 없습니다. ${APP_NOTE}</p>
<button class="primary">적기</button></form>`,
    });
  }

  // /parcels/:id 보다 먼저 와야 new 를 번호로 읽지 않는다
  r.get('/parcels/new', async (req, res) => res.send(await newPage(req, pick({}, NEW_FIELDS))));

  r.post('/parcels', async (req, res) => {
    const values = pick(req.body, NEW_FIELDS);
    let id;
    try {
      id = await createParcel(pool, { values, req });
    } catch (e) {
      if (!(e instanceof TaskError)) throw e;
      return res.status(e.status).send(await newPage(req, values, { error: e.message, fresh: e.fresh }));
    }
    res.redirect(`/parcels/${id}`);
  });

  // ── 택배 하나 ─────────────────────────────────
  function nowText(p, events, year) {
    if (p.status === 'here') return `‘${esc(p.place)}’ 에 있습니다. ${dayText(p.arrived_on, year)} 도착`;
    if (p.status === 'held') return `${subject(p.holder_name, p.holder_title)} 가지고 있습니다. ${whenText(p.taken_at, year)}에 가져감`;
    if (p.status === 'done') return `${subject(p.owner_name, p.owner_title)} 받았습니다. ${whenText(p.ended_at, year)}`;
    return `돌려보냈습니다. ${whenText(p.ended_at, year)} · 까닭: ${esc(events.at(-1).reason)}`;
  }

  const EVENTS = {
    arrive: (e) => `도착을 적음 · 둔 곳: ${esc(e.place)}`,
    take: (e, p) => (e.actor_id === p.owner_id ? '본인이 가져감' : '대신 가져감'),
    got: () => '본인이 받았음',
    putback: (e) => `여기 다시 둠 · 둔 곳: ${esc(e.place)}`,
    move: (e) => `옮김 · 둔 곳: ${esc(e.place)}`,
    back: (e) => `돌려보냄 · 까닭: ${esc(e.reason)}`,
  };

  // failed 는 방금 하지 못한 일 { kind, values, error }. 적던 글을 그 칸에 돌려준다.
  function page(req, { parcel: p, events, today }, failed = null) {
    const year = today.slice(0, 4);
    const form = (kind, title, inside, button, style = 'primary') => (!canDo(kind, req.user, p) ? '' : `<details class="card" data-form="${kind}"${failed?.kind === kind ? ' open' : ''}><summary>${title}</summary>
<form method="post" action="/parcels/${p.id}/${kind}">${hidden(req, p)}${inside(failed?.kind === kind ? esc(failed.values[ACTIONS[kind].text]) : '')}
<button class="${style}">${button}</button></form></details>`);
    const placeField = (label) => (value) => `<label>${label} <input name="place" value="${value}" maxlength="${PLACE_MAX}" required></label><p class="notice">${PRIVATE_NOTE}</p>`;
    const forms = [
      form('putback', '잘못 가져갔으면 여기 다시 둠', placeField('다시 둔 곳'), '여기 다시 둠'),
      form('move', '둔 곳 옮김', placeField('옮긴 곳'), '옮김'),
      form('back', '돌려보내기', (value) => `<label>까닭 <small>(이 택배를 볼 수 있는 사람에게 보입니다)</small> <input name="reason" value="${value}" maxlength="${REASON_MAX}" required></label>
<p class="notice">되돌릴 수 없습니다. ${PRIVATE_NOTE}</p>`, '돌려보냄', 'danger'),
    ].join('\n');
    // 그 칸이 화면에 없으면 적던 글을 따로 보여 준다.
    const typed = failed && ACTIONS[failed.kind].text && !canDo(failed.kind, req.user, p) ? failed.values[ACTIONS[failed.kind].text].trim() : '';
    const mine = p.status === 'held' && Number(p.holder_id) === req.user.id;
    const stuck = p.owner_left && ['here', 'held'].includes(p.status);
    return layout(req, {
      title: `${p.owner_name} ${KINDS[p.kind]}`, active: 'parcels',
      body: `<p class="meta"><a href="/parcels">택배</a> · ${KINDS[p.kind]}</p>
${failed ? `<p class="error" role="alert">${esc(failed.error)}</p>` : ''}
<section class="card" data-status="${p.status}"><h1>${nowText(p, events, year)}</h1>
<p>${ownerText(p)}에게 온 ${KINDS[p.kind]}${oldTag(p, today)}${p.status === 'held' ? leftTag(p.holder_left) : ''}</p>
${quick(req, p)}
${mine ? '<p class="meta">받을 사람에게 전해 주세요. 받을 사람이 ‘받았음’ 을 눌러야 끝납니다.</p>' : ''}
${stuck ? `<p class="notice">받을 사람이 퇴사해 아무도 가져갈 수 없습니다. ${p.status === 'held' ? '가지고 있는 사람이 다시 두면 ' : ''}경영지원팀이 까닭을 적고 돌려보냅니다. 저절로 돌려보내지 않습니다.</p>` : ''}</section>
${typed ? `<div class="card"><p class="meta">저장되지 않은, 적던 글입니다.</p><p class="post-body">${esc(typed)}</p></div>` : ''}
${forms}
<section class="card"><dl class="fields"><dt>받을 사람</dt><dd>${ownerText(p)} · ${esc(p.owner_department)}</dd><dt>종류</dt><dd>${KINDS[p.kind]}</dd><dt>도착한 날</dt><dd>${dayText(p.arrived_on, year)}</dd></dl></section>
<h2>이력</h2>
<ul class="card own logs">${events.map((e) => `<li data-event="${e.kind}"><b>${esc(e.actor)} ${esc(e.actor_title)}</b> ${EVENTS[e.kind](e, p)} <span class="meta">${whenText(e.created_at, year)}</span></li>`).join('\n')}</ul>`,
    });
  }

  r.get('/parcels/:id', async (req, res) => {
    const found = await loadParcel(pool, req.user, req.params.id);
    if (!found) return notFound(req, res);
    res.send(page(req, found));
  });

  for (const kind of Object.keys(ACTIONS)) {
    r.post(`/parcels/:id/${kind}`, async (req, res) => {
      const { id } = req.params;
      const values = pick(req.body, ['rev', 'place', 'reason']);
      let visible;
      try {
        visible = await changeParcel(pool, { id, kind, values, req });
      } catch (e) {
        if (!(e instanceof TaskError)) throw e;
        if (e.status === 403 || e.hidden) await record(pool, req, { action: 'parcel.event', resourceType: 'parcel', resourceId: id, result: 'denied', detail: { kind } });
        if (e.status === 404) return notFound(req, res);
        const found = await loadParcel(pool, req.user, id);
        // 누르는 사이에 끝나서 이제 볼 수 없으면, 까닭(누가 받았는지)만 알려 준다.
        return res.status(e.status).send(found ? page(req, found, { kind, values, error: e.message }) : stopPage(req, '저장하지 않았습니다', e.message));
      }
      res.redirect(visible ? `/parcels/${Number(id)}` : '/parcels');
    });
  }

  return r;
}
