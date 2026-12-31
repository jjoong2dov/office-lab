// 수리 접수 화면 (76편). 영업팀이 아니면 모두 없는 주소와 같은 404 다.
// 무엇을 할 수 있는지와 물어볼 것인지는 repairs.js 가 정한다. 여기서는 그것을 그리기만 한다. 기준 금액도 거기서 온다.
// 기록: 바꾼 일은 repairs.js 가 남긴다. 볼 수 없는 사람의 저장(404)은 여기서 denied 로 남긴다. 없는 번호와 화면을 연 것은 남기지 않는다.
import crypto from 'node:crypto';
import express from 'express';
import { addDays } from '../attendance.js';
import { requireLogin } from '../auth.js';
import { record } from '../audit.js';
import { isKey } from '../orders.js';
import { canUseRepairs } from '../policy.js';
import {
  ACTIONS, AMOUNT_MAX, ASK_OVER, CUSTOMER_MAX, HOWS, ITEM_MAX, KEEP_DAYS, RECEIVED_BACK, SHOP_DAYS, SHOP_MAX, SYMPTOM_MAX,
  changeRepair, createRepair, daysIn, isAsking, isSlow, listRepairs, loadRepair, ownerChoices, tryForget, won,
} from '../repairs.js';
import { todayInSeoul } from '../stock.js';
import { TaskError } from '../tasks.js';
import { layout, esc, fmtDate, csrfField, notFound } from '../views.js';
import { dayText } from './tasks.js';

const NEW_FIELDS = ['customer', 'phone_last4', 'item', 'symptom', 'received_on', 'owner_id', 'submit_key'];
const ACTION_FIELDS = ['rev', 'shop', 'amount', 'agreed_on', 'agreed_how', 'checked', 'owner_id'];
const pick = (from, names) => Object.fromEntries(names.map((k) => [k, typeof from?.[k] === 'string' ? from[k] : '']));

const STATUS = { here: '우리가 받아 둠', quoting: '금액을 기다림', fixing: '고치는 중', ready: '돌아옴', returned: '돌려줌' };
const COLOR = { here: '', quoting: '', fixing: '', ready: ' amber', returned: ' gray' };
const EVENTS = {
  receive: '받음', send: '수리점에 보냄', estimate: '수리점이 말한 금액', agree: '고객이 하자고 함', refuse: '안 고침',
  fix: '고치게 함', back: '돌아옴', return: '고객에게 돌려줌', owner: '맡은 사람을 바꿈',
};
// '10만 원'. 만 원으로 나누어지지 않으면 숫자 그대로다.
const ASK_WORDS = ASK_OVER % 10000 === 0 ? `${(ASK_OVER / 10000).toLocaleString('ko-KR')}만 원` : won(ASK_OVER);
const HEARD_NOTE = '고객이 누른 것이 아닙니다. 직원이 듣고 적은 것입니다.';

const errorLine = (text) => (text ? `<p class="error" role="alert">${esc(text)}</p>` : '');
const options = (pairs, chosen) => pairs.map(([k, label]) => `<option value="${esc(k)}"${String(k) === String(chosen) ? ' selected' : ''}>${esc(label)}</option>`).join('');
const choose = '<option value="">골라 주세요</option>';
const ownerPairs = (owners) => owners.map((u) => [u.id, `${u.display_name} ${u.title}`]);
const ownerText = (x) => `${esc(x.owner_name)}${x.owner_ok || x.status === 'returned' ? '' : ' <span class="tag red">맡은 사람을 정해 주세요</span>'}`;
const customerText = (x) => (x.customer === null ? '<span class="meta">지움</span>' : `${esc(x.customer)} · ${esc(x.phone_last4)}`);
const sinceText = (x, today) => (daysIn(x, today) <= 0 ? '오늘부터' : `${daysIn(x, today)}일째`);
const slowTag = (x, today) => (isSlow(x, today) ? ' <span class="tag red">수리점에 물어보기</span>' : '');

// 금액을 기다리는 동안의 한마디
function quotingText(x) {
  if (x.unrepaired) return '고치지 않고 돌아오기를 기다립니다';
  if (x.estimate === null) return '금액을 기다립니다';
  return isAsking(x) ? '고객에게 금액을 물어봐야 합니다' : '금액을 들었고 아직 고치게 하지 않았습니다';
}

// 지금 어디에 있는지 한 문장. 앱은 적은 것만 안다.
function whereText(x, today, year) {
  const unfixed = x.unrepaired ? ' 안 고친 채' : '';
  if (x.status === 'returned') return `고객이${unfixed} 가져갔습니다 (${dayText(x.since_on, year)})`;
  const where = {
    here: () => '우리가 받아 두었습니다',
    quoting: () => `수리점 ‘${esc(x.shop)}’ 에 있습니다. ${quotingText(x)}`,
    fixing: () => `수리점 ‘${esc(x.shop)}’ 에 있습니다. 고치는 중입니다`,
    ready: () => `우리에게${unfixed} 돌아와 있습니다`,
  }[x.status]();
  return `${where} · ${sinceText(x, today)}`;
}

// 지금 다음에 할 일 하나
function nextOf(x) {
  if (x.status !== 'quoting') return { here: 'send', fixing: 'back', ready: 'return' }[x.status];
  if (x.unrepaired) return 'back';
  if (x.estimate === null) return 'estimate';
  return isAsking(x) ? 'agree' : 'fix';
}

export function repairRoutes(pool) {
  const r = express.Router();
  // 고객의 이름과 전화번호 뒤 네 자리가 들어 있다. 로그아웃한 뒤 브라우저나 중간 서버에 남지 않게 한다.
  r.use('/repairs', requireLogin, (req, res, next) => { res.set('Cache-Control', 'private, no-store'); next(); });

  const denied = (req, action, id = null, detail = {}) => record(pool, req, { action, resourceType: 'repair', resourceId: id, result: 'denied', detail });

  // ── 목록과 찾기 ──────────────────────────────
  r.get('/repairs', async (req, res) => {
    if (!canUseRepairs(req.user)) return notFound(req, res);
    await tryForget(pool);
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const { today, repairs } = await listRepairs(pool, q);
    if (q !== '' && repairs.length === 1) return res.redirect(`/repairs/${repairs[0].id}`);

    const year = today.slice(0, 4);
    const asking = q === '' ? repairs.filter(isAsking) : [];
    const askLine = (x) => `<li><a href="/repairs/${x.id}">${esc(x.repair_no)}</a> ${esc(x.item)} · <b>${won(x.estimate)}</b>
<p class="meta">${customerText(x)} · ${x.agreed_amount === null ? '아직 묻지 않음' : `앞에는 ${won(x.agreed_amount)}에 하자고 함`} · 맡은 사람 ${ownerText(x)}</p></li>`;
    const row = (x) => {
      const shop = ['quoting', 'fixing'].includes(x.status) ? `<div class="meta">${esc(x.shop)}</div>` : '';
      return `<tr data-repair="${x.id}" data-status="${x.status}" data-ask="${isAsking(x) ? 1 : 0}"><td class="doc-no" data-label="접수번호"><a href="/repairs/${x.id}">${esc(x.repair_no)}</a></td>
<td class="reason" data-label="물건">${esc(x.item)}</td><td class="reason" data-label="고객">${customerText(x)}</td>
<td data-label="지금"><span class="tag${COLOR[x.status]}">${STATUS[x.status]}</span>${x.unrepaired ? ' <span class="tag gray">안 고침</span>' : ''}${shop}</td>
<td data-label="며칠째">${x.status === 'returned' ? dayText(x.since_on, year) : sinceText(x, today)}${slowTag(x, today)}</td>
<td class="num" data-label="금액">${x.estimate === null ? '' : won(x.estimate)}${isAsking(x) ? ' <span class="tag amber">물어볼 것</span>' : ''}</td><td data-label="맡은 사람">${ownerText(x)}</td></tr>`;
    };
    res.send(layout(req, {
      title: '수리 접수', active: 'repairs',
      body: `<div class="bar"><h1>수리 접수</h1><a class="btn" href="/repairs/new">물건 받기</a></div>
<form class="row search" method="get" action="/repairs" role="search"><input type="search" name="q" value="${esc(q)}" maxlength="20" aria-label="접수번호나 전화번호 뒤 네 자리" placeholder="접수번호나 전화번호 뒤 네 자리" autocomplete="off"><button class="primary">찾기</button></form>
${asking.length ? `<section class="card"><h2>고객에게 물어볼 것 ${asking.length}건</h2>
<p class="meta">${won(ASK_OVER)}을 넘는 금액입니다. 고객이 하자고 한 것을 적기 전에는 고치게 할 수 없습니다.</p>
<ul class="todos">${asking.map(askLine).join('\n')}</ul></section>` : ''}
<h2>${q === '' ? '안 끝난 것' : `‘${esc(q)}’ 로 찾은 것`} ${repairs.length}건</h2>
${repairs.length ? `<table class="cards"><thead><tr><th>접수번호</th><th>물건</th><th>고객</th><th>지금</th><th>며칠째</th><th class="num">금액</th><th>맡은 사람</th></tr></thead><tbody>
${repairs.map(row).join('\n')}
</tbody></table>` : `<div class="card"><p class="meta">${q === '' ? '맡아 둔 물건이 없습니다.' : '맞는 접수가 없습니다. 접수번호는 R-2027-0001 처럼 적거나 뒤 숫자 네 자리만 적습니다.'}</p></div>`}
${q === '' ? '' : '<p><a href="/repairs">안 끝난 것 모두 보기</a></p>'}
<p class="meta">받은 지 오래된 것부터입니다. 돌려준 것은 찾으면 나옵니다. 수리점에서 한 상태로 ${SHOP_DAYS}일을 넘으면 ‘수리점에 물어보기’ 가 붙습니다.
돌려준 날부터 ${KEEP_DAYS}일이 지나면 이름과 전화번호 뒤 네 자리를 지웁니다. ${KEEP_DAYS}일은 이 예제의 숫자이고 회사가 정합니다.</p>`,
    }));
  });

  // ── 접수 ───────────────────────────────────
  async function newPage(req, values, { error = '', fresh = false } = {}) {
    const [owners, today] = await Promise.all([ownerChoices(pool), todayInSeoul(pool)]);
    const key = !fresh && isKey(values.submit_key) ? values.submit_key : crypto.randomUUID();
    return layout(req, {
      title: '물건 받기', active: 'repairs',
      body: `<p class="meta"><a href="/repairs">수리 접수</a></p><h1>물건 받기</h1>
${errorLine(error)}
<p class="notice">맡을 때 고객에게 말하세요: <b>“${ASK_WORDS}까지는 여쭤보지 않고 고칩니다”</b></p>
<form class="card" method="post" action="/repairs">${csrfField(req)}<input type="hidden" name="submit_key" value="${key}" autocomplete="off">
<p class="notice">전화번호 전체, 주소, 물건의 비밀번호는 적지 마세요.</p>
<label>고객이 불러 달라는 이름 <input name="customer" value="${esc(values.customer)}" maxlength="${CUSTOMER_MAX}" autocomplete="off" required></label>
<label>전화번호 뒤 네 자리 <input name="phone_last4" value="${esc(values.phone_last4)}" inputmode="numeric" pattern="\\s*[0-9]{4}\\s*" title="숫자 네 자리" autocomplete="off" required></label>
<label>물건 <input name="item" value="${esc(values.item)}" maxlength="${ITEM_MAX}" required></label>
<label>어디가 이상한지 <textarea class="short" name="symptom" maxlength="${SYMPTOM_MAX}" required>
${esc(values.symptom)}</textarea></label>
<p class="meta">물건과 이상한 점에는 고객의 이름과 전화번호를 적지 마세요. 이 두 칸은 지워지지 않고 남습니다. 받은 뒤에는 위의 네 칸을 고칠 수 없습니다.</p>
<label>받은 날 <input type="date" name="received_on" value="${esc(values.received_on || (error ? '' : today))}" min="${addDays(today, -RECEIVED_BACK)}" max="${today}" required></label>
<label>맡은 사람 <select name="owner_id" required>${choose}${options(ownerPairs(owners), values.owner_id)}</select></label>
<button class="primary">받고 번호 붙이기</button></form>`,
    });
  }

  // /repairs/:id 보다 먼저 와야 new 를 번호로 읽지 않는다
  r.get('/repairs/new', async (req, res) => {
    if (!canUseRepairs(req.user)) return notFound(req, res);
    res.send(await newPage(req, { ...pick({}, NEW_FIELDS), owner_id: String(req.user.id) }));
  });

  r.post('/repairs', async (req, res) => {
    const values = pick(req.body, NEW_FIELDS);
    let id;
    try {
      id = await createRepair(pool, { values, req });
    } catch (e) {
      if (!(e instanceof TaskError)) throw e;
      if (e.status === 404) {
        await denied(req, 'repair.create');
        return notFound(req, res);
      }
      return res.status(e.status).send(await newPage(req, values, { error: e.message, fresh: e.fresh }));
    }
    res.redirect(`/repairs/${id}`);
  });

  // ── 하나 ───────────────────────────────────
  // failed 는 방금 하지 못한 일 { kind, values, error }. 적던 것을 그 칸에 돌려준다.
  async function page(req, { repair: x, events, today }, failed = null) {
    const year = today.slice(0, 4);
    const can = (kind) => ACTIONS[kind].whyNot(x) === '';
    const typed = (kind, name, first = '') => (failed?.kind === kind ? failed.values[name] : first);
    const next = nextOf(x);
    const open = failed && can(failed.kind) ? failed.kind : next;   // 펼쳐 둘 칸
    const owners = can('owner') ? (await ownerChoices(pool)).filter((u) => u.id !== x.owner_id) : [];

    // 종류마다 [제목, 칸, 단추, 단추의 모양]. 지금 할 수 있는 것만 부른다.
    const FORMS = {
      send: () => ['수리점에 보내기', `<label>수리점 이름 <input name="shop" value="${esc(typed('send', 'shop'))}" maxlength="${SHOP_MAX}" required></label>
<p class="meta">물건을 넘긴 다음에 적습니다.</p>`, '보냄'],
      estimate: () => [x.estimate === null ? '수리점이 말한 금액 적기' : '금액이 바뀌었으면 다시 적기', `${x.estimate === null ? '' : `<p>지금: <b>${won(x.estimate)}</b></p>`}
<label>수리점이 말한 금액 <small>(원, 숫자만)</small> <input name="amount" value="${esc(typed('estimate', 'amount'))}" inputmode="numeric" pattern="\\s*[0-9]{1,8}\\s*" title="1부터 ${AMOUNT_MAX.toLocaleString('ko-KR')}까지의 숫자" autocomplete="off" required></label>
<p class="meta">${won(ASK_OVER)}을 넘으면 고객에게 먼저 묻습니다. 고객이 하자고 한 금액 안이면 다시 묻지 않습니다.${x.status === 'fixing' ? ' 다시 물어야 하면 ‘금액을 기다림’ 으로 돌아갑니다. 그때는 수리점에도 멈춰 달라고 말하세요. 앱은 알리지 않습니다.' : ''}</p>`, '금액 적기'],
      agree: () => [x.unrepaired ? '고객이 마음을 바꿔 하자고 했으면 적기' : '고객이 하자고 한 것 적기', `<p>금액: <b>${won(x.estimate)}</b></p>
<p class="notice">${HEARD_NOTE} 고객에게 이 금액을 말하고 답을 들은 다음에 적습니다.</p>
<label>들은 날 <input type="date" name="agreed_on" value="${esc(typed('agree', 'agreed_on', today))}" min="${x.estimate_on}" max="${today}" required></label>
<label>어떻게 <select name="agreed_how" required>${choose}${options(Object.entries(HOWS), typed('agree', 'agreed_how'))}</select></label>`, `${won(x.estimate)}에 하자고 함`],
      fix: () => ['고치게 하기', `<p>금액: <b>${won(x.estimate)}</b>${x.agreed_amount === null ? ` <span class="meta">(${won(ASK_OVER)}까지는 고객에게 묻지 않습니다)</span>` : ''}</p>
<p class="meta">수리점에 고쳐 달라고 말한 다음에 적습니다.</p>`, '고치는 중으로'],
      refuse: () => ['고객이 안 고치겠다고 하면', `<p class="meta">${won(x.estimate)}에 안 하겠다고 한 것으로 남습니다. ${HEARD_NOTE} 물건이 돌아오면 안 고친 채 돌려줍니다.</p>`, '안 고침', 'danger'],
      back: () => ['수리점에서 돌아왔으면', `<p class="meta">물건을 손에 든 다음에 적습니다.${x.unrepaired ? ' 안 고친 채 돌아온 것으로 남습니다.' : ''}</p>`, '돌아옴'],
      return: () => [x.status === 'here' ? '수리점에 보내지 않고 바로 돌려주기' : '고객에게 돌려주기', `<p class="notice">번호를 아는 것만으로는 본인이라고 할 수 없습니다. 어떻게 확인할지는 회사가 정합니다.</p>
<label class="check"><input type="checkbox" name="checked" value="1" required> 가져가는 사람을 확인했습니다</label>
<p class="meta">되돌릴 수 없습니다.</p>`, '돌려줌'],
      owner: () => ['맡은 사람 바꾸기', `<label>새로 맡을 사람 <select name="owner_id" required>${choose}${options(ownerPairs(owners), typed('owner', 'owner_id'))}</select></label>`, '바꾸기'],
    };
    const form = (kind) => {
      const [title, inside, button, style = 'primary'] = FORMS[kind]();
      return `<details class="card" data-form="${kind}"${kind === open ? ' open' : ''}><summary>${title}</summary>
<form method="post" action="/repairs/${x.id}/${kind}">${csrfField(req)}<input type="hidden" name="rev" value="${x.rev}" autocomplete="off">
${inside}
<button class="${style}">${button}</button></form></details>`;
    };
    // 다음에 할 일이 맨 위다
    const kinds = Object.keys(FORMS).filter(can).sort((a, b) => (b === next) - (a === next));

    // 그 칸이 화면에 없으면 적던 것을 따로 보여 준다.
    const lost = failed && !can(failed.kind)
      ? [failed.values.shop, failed.values.amount, failed.values.agreed_on, HOWS[failed.values.agreed_how]].filter((v) => v?.trim()) : [];
    const agreedText = x.agreed_amount === null ? ''
      : `<dt>고객이 하자고 한 것</dt><dd>${won(x.agreed_amount)} · ${dayText(x.agreed_on, year)} · ${HOWS[x.agreed_how]}<br><span class="meta">${HEARD_NOTE}</span></dd>`;
    const event = (e) => `<li data-event="${e.kind}"><b>${EVENTS[e.kind]}</b>${e.amount === null ? '' : ` ${won(e.amount)}`}${e.note === null ? '' : ` · ${esc(e.note)}`}
<div class="meta">${esc(e.actor)} 적음 · ${esc(fmtDate(e.created_at))}</div></li>`;

    return layout(req, {
      title: `${x.repair_no} ${x.item}`, active: 'repairs',
      body: `<p class="what" data-where="${x.status}">${whereText(x, today, year)}${slowTag(x, today)}</p>
<p class="meta"><a href="/repairs">수리 접수</a></p>
<h1>${esc(x.repair_no)} <small>${esc(x.item)}</small></h1>
${errorLine(failed?.error)}
${lost.length ? `<div class="card"><p class="meta">저장되지 않은, 적던 것입니다.</p><p class="post-body">${esc(lost.join('\n'))}</p></div>` : ''}
${x.owner_ok || x.status === 'returned' ? '' : '<p class="notice"><b>맡은 사람을 정해 주세요.</b> 맡은 사람이 퇴사했거나 영업팀이 아닙니다. 그동안 누구의 홈에도 나오지 않습니다.</p>'}
${isAsking(x) ? `<p class="notice"><b>고객에게 ${won(x.estimate)}에 고칠지 물어보세요.</b> ${won(ASK_OVER)}을 넘어서, 하자고 한 것을 적기 전에는 고치게 할 수 없습니다.</p>` : ''}
${kinds.length ? `<h2>다음에 할 일</h2>\n${kinds.map(form).join('\n')}` : ''}
<section class="card"><dl class="fields"><dt>고객</dt><dd>${x.customer === null ? `돌려준 지 ${KEEP_DAYS}일이 지나 이름과 뒤 네 자리를 지웠습니다` : `${esc(x.customer)} · 전화번호 뒤 네 자리 ${esc(x.phone_last4)}`}</dd>
<dt>어디가 이상한지</dt><dd class="post-body">${esc(x.symptom)}</dd><dt>받은 날</dt><dd>${dayText(x.received_on, year)}</dd><dt>맡은 사람</dt><dd>${ownerText(x)}</dd>
${x.shop === null ? '' : `<dt>수리점</dt><dd>${esc(x.shop)}</dd>`}${x.estimate === null ? '' : `<dt>수리점이 말한 금액</dt><dd><b>${won(x.estimate)}</b> · ${dayText(x.estimate_on, year)}에 적음${x.unrepaired ? ' · 안 고침' : ''}</dd>`}${agreedText}</dl></section>
<h2>이력</h2>
<ul class="card own logs">${events.map(event).join('\n')}</ul>
<p class="meta">앱은 직원이 적은 것만 압니다. 고객에게도 수리점에도 아무것도 보내지 않습니다. 이력은 고치거나 지울 수 없습니다.</p>`,
    });
  }

  r.get('/repairs/:id', async (req, res) => {
    const found = canUseRepairs(req.user) ? await loadRepair(pool, req.params.id) : null;
    if (!found) return notFound(req, res);
    res.send(await page(req, found));
  });

  for (const kind of Object.keys(ACTIONS)) {
    r.post(`/repairs/:id/${kind}`, async (req, res) => {
      const { id } = req.params;
      const values = pick(req.body, ACTION_FIELDS);
      try {
        await changeRepair(pool, { id, kind, values, req });
      } catch (e) {
        if (!(e instanceof TaskError)) throw e;
        const found = await loadRepair(pool, id);
        if (e.status === 404) {
          if (found) await denied(req, 'repair.event', id, { kind });
          return notFound(req, res);
        }
        return res.status(e.status).send(await page(req, found, { kind, values, error: e.message }));
      }
      res.redirect(`/repairs/${Number(id)}`);
    });
  }

  return r;
}
