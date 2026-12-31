// 커피 주문 화면 (83편): 목록, 열기, 주문 하나. 답할 사람이 아니면 없는 주소와 같은 404 다.
// 무엇을 할 수 있는지와 묶는 것은 drinks.js 가 정한다. 여기서는 그것을 그리기만 한다.
// 기록: 바꾼 일은 drinks.js 가 남긴다. 거부된 저장(404, 403)은 여기서 denied 로 남긴다. 없는 번호와 화면을 연 것은 남기지 않는다.
import crypto from 'node:crypto';
import express from 'express';
import { requireLogin } from '../auth.js';
import { record } from '../audit.js';
import {
  CLOSE_DAYS, LARGE_MAX, MENU_MAX, NAME_MAX, OWNER_ACTIONS, PEOPLE_MAX, PRICE, REASON_MAX, SIZES, TEMPS, TITLE_MAX,
  canChoose, canDo, choose, copyText, createRound, hasNews, listRounds, loadRound, markSeen, ownerAction, peopleChoices, sheetTotal, won,
} from '../drinks.js';
import { isKey } from '../orders.js';
import { TaskError } from '../tasks.js';
import { layout, esc, csrfField, notFound } from '../views.js';
import { whenText } from './parcels.js';
import { leftTag } from './tasks.js';

const NEW_FIELDS = ['title', 'closes_at', 'menu', 'large_extra', 'submit_key'];
const FIELDS = ['rev', 'choice', 'menu_id', 'temp', 'size', 'user_id', 'reason', 'at'];
const pick = (from, names) => Object.fromEntries(names.map((k) => [k, typeof from?.[k] === 'string' ? from[k] : '']));
// 화면의 네모 칸은 people 을 사람마다 하나씩 보낸다. 쉼표로 이은 글자 하나로 맞춘다.
const pickPeople = (raw) => [raw ?? ''].flat().filter((v) => typeof v === 'string').join(',');

const localTime = (at) => new Date(at).toLocaleString('sv-SE', { timeZone: 'Asia/Seoul', dateStyle: 'short', timeStyle: 'short' }).replace(' ', 'T');   // 'YYYY-MM-DDTHH:MM'
const yearOf = (r) => localTime(r.now).slice(0, 4);
const nameOf = (u) => `${esc(u.display_name)} ${esc(u.title)}`;
const options = (pairs, chosen) => pairs.map(([k, label]) => `<option value="${esc(k)}"${String(k) === String(chosen) ? ' selected' : ''}>${esc(label)}</option>`).join('');
const pickOne = '<option value="">골라 주세요</option>';

const STATUS = { open: '고르는 중', closed: '마감', ordered: '주문했음', cancelled: '취소' };
const STATUS_COLOR = { open: '', closed: ' amber', ordered: ' gray', cancelled: ' gray' };
const statusTag = (r) => `<span class="tag${STATUS_COLOR[r.status]}">${STATUS[r.status]}</span>`;
const stateOf = (p) => p.choice ?? 'wait';
const drinkText = (name, p) => `${esc(name)} ${TEMPS[p.temp]}${p.size === 'large' ? ` ${SIZES.large}` : ''}`;
const choiceText = (name, p) => ({ wait: '<span class="tag amber">아직 안 고름</span>', none: '안 마심', drink: p.choice === 'drink' ? drinkText(name, p) : '' }[stateOf(p)]);

const MONEY_NOTE = '낼 돈은 연 때의 메뉴 값에 크게면 더하는 값을 더한 것입니다. 할인, 배달비, 실제 결제는 다루지 않습니다.';
const APP_NOTE = '앱은 주문도 결제도 하지 않습니다. 주문은 모으는 사람이 직접 합니다.';

export function drinkRoutes(pool) {
  const r = express.Router();
  r.use('/drinks', requireLogin, (req, res, next) => { res.set('Cache-Control', 'private, no-store'); next(); });

  // ── 목록 ───────────────────────────────────
  r.get('/drinks', async (req, res) => {
    const rounds = await listRounds(pool, req.user);
    const row = (d) => `<tr data-drink="${d.id}" data-status="${d.status}" data-mine="${stateOf(d)}"><td class="reason" data-label="제목"><a href="/drinks/${d.id}">${esc(d.title)}</a></td>
<td data-label="모으는 사람">${esc(d.owner_name)} ${esc(d.owner_title)}${leftTag(d.owner_left)}</td><td data-label="마감하는 때">${whenText(d.closes_at, yearOf(d))}</td>
<td data-label="지금">${statusTag(d)}</td><td data-label="내 것">${choiceText(d.menu_name, d)}${hasNews(d, d) ? ' <span class="tag red">바뀜</span>' : ''}</td></tr>`;
    res.send(layout(req, {
      title: '커피 주문', active: 'drinks',
      body: `<div class="bar"><h1>커피 주문</h1><a class="btn" href="/drinks/new">커피 주문 모으기</a></div>
${rounds.length ? `<table class="cards"><thead><tr><th>제목</th><th>모으는 사람</th><th>마감하는 때</th><th>지금</th><th>내 것</th></tr></thead><tbody>
${rounds.map(row).join('\n')}
</tbody></table>` : '<div class="card"><p class="meta">내가 답할 커피 주문이 없습니다.</p></div>'}
<p class="meta">내가 답할 사람인 것만 최근 것부터 나옵니다. ${APP_NOTE}</p>`,
    }));
  });

  // ── 열기 ───────────────────────────────────
  async function newPage(req, values, { error = '', fresh = false } = {}) {
    const people = await peopleChoices(pool, req.user);
    const chosen = new Set(values.people.split(',').map((v) => v.trim()));
    const key = !fresh && isKey(values.submit_key) ? values.submit_key : crypto.randomUUID();
    const now = Date.now();
    return layout(req, {
      title: '커피 주문 모으기', active: 'drinks',
      body: `<p class="meta"><a href="/drinks">커피 주문</a></p><h1>커피 주문 모으기</h1>
${error ? `<p class="error" role="alert">${esc(error)}</p>` : ''}
<form class="card" method="post" action="/drinks">${csrfField(req)}<input type="hidden" name="submit_key" value="${key}" autocomplete="off">
<label>제목 <input name="title" value="${esc(values.title)}" maxlength="${TITLE_MAX}" placeholder="오후 커피" required></label>
<label>마감하는 때 <small>(지금부터 ${CLOSE_DAYS}일 안. 이때부터는 아무도 고를 수 없습니다)</small> <input type="datetime-local" name="closes_at" value="${esc(values.closes_at)}" min="${localTime(now)}" max="${localTime(now + CLOSE_DAYS * 24 * 3600000)}" required></label>
<label>메뉴 <small>(한 줄에 ‘이름, 값’. ${MENU_MAX}줄까지, 이름은 ${NAME_MAX}자까지, 값은 ${PRICE.map(won).join('~')}. 값에는 쉼표를 넣지 않습니다)</small> <textarea class="short" name="menu" placeholder="아메리카노, 3000" required>
${esc(values.menu)}</textarea></label>
<label>큰 것으로 바꾸면 더하는 값 <small>(원. 없으면 0, ${won(LARGE_MAX)}까지)</small> <input name="large_extra" value="${esc(values.large_extra)}" inputmode="numeric" required></label>
<p><b>답할 사람</b> <small>(나는 저절로 들어갑니다. 모두 ${PEOPLE_MAX}명까지)</small></p>
<div class="picks">${people.map((u) => `<label class="check"><input type="checkbox" name="people" value="${u.id}"${chosen.has(String(u.id)) ? ' checked' : ''}> ${nameOf(u)} <small>${esc(u.department_name)}</small></label>`).join('\n')}</div>
<p class="meta">연 뒤에는 메뉴와 값, 답할 사람을 바꿀 수 없습니다. 틀렸으면 취소하고 다시 엽니다. 메일이나 문자는 가지 않습니다. 답할 사람이 앱을 열어야 보입니다.</p>
<button class="primary">열기</button></form>`,
    });
  }

  // /drinks/:id 보다 먼저 와야 new 를 번호로 읽지 않는다
  r.get('/drinks/new', async (req, res) => res.send(await newPage(req, { ...pick({}, NEW_FIELDS), large_extra: '0', people: '' })));

  r.post('/drinks', async (req, res) => {
    const values = { ...pick(req.body, NEW_FIELDS), people: pickPeople(req.body?.people) };
    let id;
    try {
      id = await createRound(pool, { values, req });
    } catch (e) {
      if (!(e instanceof TaskError)) throw e;
      return res.status(e.status).send(await newPage(req, values, { error: e.message, fresh: e.fresh }));
    }
    res.redirect(`/drinks/${id}`);
  });

  // ── 주문 하나 ─────────────────────────────────
  // failed 는 방금 하지 못한 일 { kind, values, error }. 적던 것을 돌려준다.
  function page(req, { round: d, menu, people, mine, sheet }, failed = null) {
    const when = (at) => whenText(at, yearOf(d));
    const open = d.status === 'open';
    const waiting = people.filter((p) => p.choice === null);
    const total = sheetTotal(sheet);
    const back = (kind) => (failed?.kind === kind ? failed.values : null);
    const menuOptions = menu.map((m) => [m.id, `${m.name} ${won(m.price)}`]);
    const start = (kind) => `<form method="post" action="/drinks/${d.id}/${kind}">${csrfField(req)}`;
    const rev = `<input type="hidden" name="rev" value="${d.rev}" autocomplete="off">`;
    const radios = (name, table, value, required) => Object.entries(table)
      .map(([k, label]) => `<label class="check"><input type="radio" name="${name}" value="${k}"${value === k ? ' checked' : ''}${required ? ' required' : ''}> ${label}</label>`).join('');
    // 온도는 미리 골라 두지 않는다. 아무도 말하지 않은 온도가 주문에 들어가지 않게.
    const drinkFields = (v, required) => `<label>메뉴 <select name="menu_id"${required ? ' required' : ''}>${pickOne}${options(menuOptions, v.menu_id)}</select></label>
<fieldset class="level"><legend>온도</legend>${radios('temp', TEMPS, v.temp, required)}</fieldset>
<fieldset class="level"><legend>크기</legend>${radios('size', { ...SIZES, large: `${SIZES.large} (+${won(d.large_extra)})` }, v.size || 'regular', required)}</fieldset>`;

    const chooser = !canChoose(d) ? '' : `<section class="card"><h2>내 것 고르기</h2>
<p>지금: <b>${choiceText(mine.name, mine)}</b></p>
<p class="notice">누가 무엇을 골랐는지 답할 사람 모두에게 이름과 함께 보입니다.</p>
${start('choose')}<input type="hidden" name="choice" value="drink">${drinkFields(back('choose') ?? mine, true)}
<button class="primary">이걸로 고르기</button></form>
${start('choose')}<input type="hidden" name="choice" value="none"><button>안 마심</button></form>
<p class="meta">${when(d.closes_at)} 전까지 몇 번이든 바꿀 수 있고, 마지막 것 하나만 남습니다. 안 고르면 주문에 들어가지 않습니다.</p></section>`;

    const news = !hasNews(d, mine) ? '' : `<section class="card"><h2>내 것이 바뀌었습니다</h2>
<p>모으는 사람이 <b>${choiceText(mine.name, mine)}</b>${mine.choice === 'none' ? '으로' : ' (으)로'} 바꿨습니다. 까닭: ${esc(mine.changed_reason)}</p>
${start('seen')}<input type="hidden" name="at" value="${mine.chosen_at.toISOString()}" autocomplete="off"><button class="primary">봤음</button></form></section>`;

    const line = (l) => `<tr data-line="${l.line_no}" data-temp="${l.temp}" data-count="${l.count}"><td data-label="메뉴">${esc(l.name)}</td><td data-label="온도">${TEMPS[l.temp]}</td>
<td class="num" data-label="잔 수"><b>${l.count}잔</b>${l.large ? ` <span class="tag amber">크게 ${l.large}잔 섞여 있음</span>` : ''}</td><td class="num" data-label="금액">${won(l.amount)}</td></tr>`;
    const orderTable = `<section class="card"><h2>${open ? '지금까지' : d.version > 0 ? `주문표 ${d.version}차` : '취소하기 전까지'}</h2>
<table class="cards" data-sheet data-version="${d.version}"><thead><tr><th>메뉴</th><th>온도</th><th class="num">잔 수</th><th class="num">금액</th></tr></thead><tbody>
${sheet.map(line).join('\n')}
</tbody></table>
${sheet.length ? '' : '<p class="meta">고른 음료가 없습니다.</p>'}
<p data-total="${total.amount}"><b>모두 ${total.count}잔 ${won(total.amount)}</b></p>
${waiting.length ? `<p class="notice">아직 안 고른 사람 ${waiting.length}명: ${waiting.map(nameOf).join(', ')}. 주문표에 들어 있지 않습니다.</p>` : ''}
${sheet.length ? `<h2>복사할 글</h2>
<pre data-copy>${esc(copyText(sheet))}</pre>
${sheet.some((l) => l.large) ? '<p class="meta">복사할 글에는 크기가 없습니다. 크게 고른 잔은 위의 표를 보고 따로 말해 주세요.</p>' : ''}` : ''}
<p class="meta">${MONEY_NOTE} ${APP_NOTE}</p></section>`;

    const person = (p) => `<tr data-person="${p.user_id}" data-choice="${stateOf(p)}" data-amount="${p.amount}"><td data-label="이름">${nameOf(p)}${leftTag(p.has_left)}</td>
<td class="reason" data-label="고른 것">${choiceText(p.name, p)}${p.changed_reason ? ` <span class="tag gray">바뀜</span> <span class="meta">${esc(p.changed_reason)}</span>` : ''}</td><td class="num" data-label="낼 돈">${won(p.amount)}</td></tr>`;

    // 모으는 사람의 일
    const can = (kind) => canDo(kind, req.user, d);
    const reasonField = (kind) => `<label>까닭 <input name="reason" value="${esc(back(kind)?.reason ?? '')}" maxlength="${REASON_MAX}" required></label>`;
    const drinkers = people.filter((p) => p.choice === 'drink');
    const change = back('change') ?? { choice: 'drink' };
    const owner = [
      can('close') ? `<section class="card"><h2>모으는 사람</h2>${start('close')}${rev}<button class="primary">지금 마감</button></form>
<p class="meta">누르지 않아도 ${when(d.closes_at)}에 마감됩니다. 마감하면 다시 열 수 없습니다.</p></section>` : '',
      can('ordered') ? `<section class="card"><h2>모으는 사람</h2>${start('ordered')}${rev}<button class="primary">주문했음</button></form>
<p class="meta">직접 주문한 다음에 누릅니다. 누르면 더는 바꾸거나 취소할 수 없습니다.</p></section>` : '',
      can('change') && drinkers.length ? `<details class="card"${back('change') ? ' open' : ''}><summary>품절이라 바꾸기</summary>
<p class="notice">바꾸기 전에 본인에게 물어보세요. 바뀐 사람의 홈에 나옵니다.</p>
${start('change')}${rev}<label>누구의 것 <select name="user_id" required>${pickOne}${options(drinkers.map((p) => [p.user_id, `${p.display_name} ${p.title} · ${p.name} ${TEMPS[p.temp]} ${SIZES[p.size]}`]), change.user_id)}</select></label>
<fieldset class="level"><legend>무엇으로</legend>${radios('choice', { drink: '다른 음료', none: '안 마심' }, change.choice, true)}</fieldset>
${drinkFields(change, false)}
${reasonField('change')}
<p class="meta">‘안 마심’ 이면 메뉴, 온도, 크기는 보지 않습니다. 안 마신다고 한 사람과 안 고른 사람에게는 음료를 넣어 줄 수 없습니다. 바꿀 때마다 주문표의 차수가 하나 오릅니다. 까닭은 모두에게 보입니다.</p>
<button class="primary">바꾸기</button></form></details>` : '',
      can('cancel') ? `<details class="card"${back('cancel') ? ' open' : ''}><summary>취소하기</summary>${start('cancel')}${rev}${reasonField('cancel')}
<p class="meta">되돌릴 수 없습니다. 모두의 홈에서 사라집니다.</p><button class="danger">취소</button></form></details>` : '',
    ].join('\n');
    // 그 사이에 할 수 없게 됐으면 적던 까닭만이라도 돌려준다.
    const lost = failed?.values.reason?.trim() && !(can(failed.kind) && (failed.kind !== 'change' || drinkers.length)) ? failed.values.reason : '';

    return layout(req, {
      title: d.title, active: 'drinks',
      body: `<p class="meta"><a href="/drinks">커피 주문</a></p>
<h1>${esc(d.title)} ${statusTag(d)}</h1>
<p class="lead">${esc(d.owner_name)} ${esc(d.owner_title)}${leftTag(d.owner_left)} 모음 · 마감하는 때 ${when(d.closes_at)}</p>
${failed ? `<p class="error" role="alert">${esc(failed.error)}</p>` : ''}
${lost ? `<div class="card"><p class="meta">저장되지 않은, 적던 까닭입니다.</p><p class="post-body">${esc(lost)}</p></div>` : ''}
${d.status === 'cancelled' ? `<p class="notice"><b>취소된 주문입니다.</b> 까닭: ${esc(d.cancel_reason)}</p>` : ''}
${news}${chooser}
${orderTable}
<section class="card"><h2>사람마다</h2>
<table class="cards"><thead><tr><th>이름</th><th>고른 것</th><th class="num">낼 돈</th></tr></thead><tbody>
${people.map(person).join('\n')}
</tbody></table></section>
${owner}
<details class="card"><summary>메뉴와 값</summary><ul>${menu.map((m) => `<li>${esc(m.name)} ${won(m.price)}</li>`).join('')}</ul><p class="meta">크게는 ${won(d.large_extra)}을 더합니다. 연 뒤에는 바꿀 수 없습니다.</p></details>`,
    });
  }

  r.get('/drinks/:id', async (req, res) => {
    const found = await loadRound(pool, req.user, req.params.id);
    if (!found) return notFound(req, res);
    res.send(page(req, found));
  });

  const DO = { choose, seen: markSeen, ...Object.fromEntries(OWNER_ACTIONS.map((kind) => [kind, (p, given) => ownerAction(p, { ...given, kind })])) };
  for (const [kind, run] of Object.entries(DO)) {
    r.post(`/drinks/:id/${kind}`, async (req, res) => {
      const { id } = req.params;
      const values = pick(req.body, FIELDS);
      try {
        await run(pool, { id, values, req });
      } catch (e) {
        if (!(e instanceof TaskError)) throw e;
        if (e.status === 403 || e.hidden) await record(pool, req, { action: 'drink.event', resourceType: 'drink', resourceId: id, result: 'denied', detail: { kind } });
        const found = e.status === 404 ? null : await loadRound(pool, req.user, id);
        if (!found) return notFound(req, res);
        return res.status(e.status).send(page(req, found, { kind, values, error: e.message }));
      }
      res.redirect(`/drinks/${Number(id)}`);
    });
  }

  return r;
}
