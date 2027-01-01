// 자주 묻는 답 화면 (97편): 목록, 새로 적기, 하나. 재직자 모두가 본다.
// 지금 답과 다시 확인할 때가 됐는지는 faqs.js 가, 누가 무엇을 할 수 있는지는 policy.js 가 정한다. 여기서는 그것을 그리기만 한다.
// 오래된 답을 감추거나 틀렸다고 적지 않는다.
import crypto from 'node:crypto';
import express from 'express';
import { addDays } from '../attendance.js';
import { requireLogin } from '../auth.js';
import { record } from '../audit.js';
import {
  AHEAD_MONTHS, BACK_MONTHS, BASIS_MAX, BODY_MAX, BOXES, DOUBT_MAX, KINDS, QUESTION_MAX, REASON_MAX, RECHECK_MONTHS,
  addMonths, changeFaq, createFaq, listFaqs, loadFaq,
} from '../faqs.js';
import { loadCounts, markFaqRead } from '../notifications.js';
import { isKey } from '../orders.js';
import { canHandOverFaq, canRetireFaq, ownsFaq } from '../policy.js';
import { todayInSeoul } from '../stock.js';
import { TaskError, assigneeChoices } from '../tasks.js';
import { layout, esc, csrfField, notFound } from '../views.js';
import { whenText } from './parcels.js';
import { dayText } from './tasks.js';

const NEW_FIELDS = ['question', 'body', 'from_on', 'owner_id', 'basis', 'submit_key'];
const CHANGE_FIELDS = ['rev', 'body', 'from_on', 'basis', 'reason', 'owner_id'];
const pick = (from, names) => Object.fromEntries(names.map((k) => [k, typeof from?.[k] === 'string' ? from[k] : '']));
const errorLine = (text) => (text ? `<p class="error" role="alert">${esc(text)}</p>` : '');
const person = (name, title) => `${esc(name)} ${esc(title)}`;
const ownerText = (f) => (f.owner_left ? '<span class="tag amber">맡은 사람 없음</span>' : person(f.owner_name, f.owner_title));

const DUE = '다시 확인할 때가 됨';
const dueTag = (f) => (f.recheck ? ` <span class="tag amber">${DUE}</span>` : '');
const RULE = `마지막으로 확인한 날부터 ${RECHECK_MONTHS}달이 지나면 다시 확인합니다. 오래됐다는 것이 틀렸다는 뜻은 아닙니다.`;
const KEEP_OUT = '비밀번호와 개인 연락처는 적지 마세요. 재직자 모두가 봅니다.';

// 여러 화면이 같이 쓰는 칸
const bodyField = (value) => `<label>답 <small>(${BODY_MAX.toLocaleString('ko-KR')}자까지. 줄바꿈 그대로)</small> <textarea name="body" maxlength="${BODY_MAX}" required>${esc(value)}</textarea></label>`;
const dayField = (value, min, max, hint) => `<label>언제부터 이 방법인지 <small>(${hint})</small> <input type="date" name="from_on" value="${esc(value)}" min="${min}" max="${max}" required></label>`;
const basisField = (value) => `<label>무엇을 보고 확인했는지 <small>(${BASIS_MAX}자까지. 예: 취업규칙 3장, 담당자에게 물어봄)</small> <input name="basis" value="${esc(value)}" maxlength="${BASIS_MAX}" autocomplete="off" required></label>`;
const reasonField = (value) => `<label>까닭 <small>(${REASON_MAX}자까지)</small> <input name="reason" value="${esc(value)}" maxlength="${REASON_MAX}" autocomplete="off" required></label>`;
const ownerField = (people, chosen) => `<label>맡은 사람 <select name="owner_id" required><option value="">골라 주세요</option>${people
  .map((p) => `<option value="${p.id}"${String(p.id) === String(chosen) ? ' selected' : ''}>${esc(p.display_name)} ${esc(p.title)} (${esc(p.department_name)})</option>`).join('')}</select></label>`;

export function faqRoutes(pool) {
  const r = express.Router();
  r.use('/faqs', requireLogin, (req, res, next) => { res.set('Cache-Control', 'private, no-store'); next(); });

  // ── 목록 ───────────────────────────────────
  r.get('/faqs', async (req, res) => {
    const box = req.query.box ?? 'all';
    if (typeof box !== 'string' || !Object.hasOwn(BOXES, box)) {
      return res.status(400).send(layout(req, {
        title: '없는 목록', active: 'faqs', body: '<div class="empty"><h1>없는 목록입니다</h1><p><a href="/faqs">자주 묻는 답</a></p></div>',
      }));
    }
    const { today, faqs } = await listFaqs(pool, box);
    const year = today.slice(0, 4);
    const tabs = Object.entries(BOXES)
      .map(([k, label]) => `<a class="btn${k === box ? '' : ' ghost'}" href="/faqs${k === 'all' ? '' : `?box=${k}`}"${k === box ? ' aria-current="page"' : ''}>${label}</a>`).join('');
    const row = (f) => `<tr data-faq="${f.id}" data-recheck="${f.recheck ? 1 : 0}" data-owner="${f.owner_left ? '' : f.owner_id}"><td class="reason" data-label="질문"><a href="/faqs/${f.id}">${esc(f.question)}</a></td>
<td data-label="맡은 사람">${ownerText(f)}</td><td data-label="마지막으로 확인한 날">${dayText(f.last_on, year)}${dueTag(f)}</td></tr>`;
    res.send(layout(req, {
      title: '자주 묻는 답', active: 'faqs',
      body: `<div class="bar"><h1>자주 묻는 답</h1><a class="btn" href="/faqs/new">질문과 답 적기</a></div>
<p class="lead">질문마다 지금 쓰는 답이 하나입니다.</p>
<div class="row tabs">${tabs}</div>
${faqs.length ? `<table class="cards"><thead><tr><th>질문</th><th>맡은 사람</th><th>마지막으로 확인한 날</th></tr></thead><tbody>
${faqs.map(row).join('\n')}
</tbody></table>` : `<div class="card"><p class="meta">${box === 'recheck' ? '다시 확인할 것이 없습니다.' : '적은 질문이 없습니다.'}</p></div>`}
<p class="meta">${RULE} 다시 확인할 것이 위에, 그 안에서는 오래된 것부터 나옵니다.</p>`,
    }));
  });

  // ── 새로 적기 ─────────────────────────────────
  async function newPage(req, values, { error = '', fresh = false } = {}) {
    const today = await todayInSeoul(pool);
    const people = await assigneeChoices(pool, 0);   // 나를 포함한 재직자 모두
    return layout(req, {
      title: '질문과 답 적기', active: 'faqs',
      body: `<p class="meta"><a href="/faqs">자주 묻는 답</a></p><h1>질문과 답 적기</h1>
${errorLine(error)}
<p class="notice">${KEEP_OUT}</p>
<form class="card" method="post" action="/faqs">${csrfField(req)}<input type="hidden" name="submit_key" value="${!fresh && isKey(values.submit_key) ? values.submit_key : crypto.randomUUID()}" autocomplete="off">
<label>질문 <small>(${QUESTION_MAX}자까지)</small> <input name="question" value="${esc(values.question)}" maxlength="${QUESTION_MAX}" autocomplete="off" required></label>
${bodyField(values.body)}
${dayField(values.from_on, addMonths(today, -BACK_MONTHS), today, '5년 전부터 오늘까지')}
${ownerField(people, values.owner_id)}
${basisField(values.basis)}
<p class="meta">질문은 고칠 수 없습니다. 답은 맡은 사람만 고치고, 고쳐도 앞의 답이 남습니다.</p>
<button class="primary">적기</button></form>`,
    });
  }

  // new 는 /faqs/:id 보다 먼저 와야 번호로 읽지 않는다
  r.get('/faqs/new', async (req, res) => { res.send(await newPage(req, { ...pick({}, NEW_FIELDS), owner_id: String(req.user.id) })); });

  r.post('/faqs', async (req, res) => {
    const values = pick(req.body, NEW_FIELDS);
    let id;
    try {
      id = await createFaq(pool, { values, req });
    } catch (e) {
      if (!(e instanceof TaskError)) throw e;
      if (e.status === 403) await record(pool, req, { action: 'faq.create', resourceType: 'faq', result: 'denied' });
      return res.status(e.status).send(await newPage(req, values, { error: e.message, fresh: e.fresh }));
    }
    res.redirect(`/faqs/${id}`);
  });

  // ── 하나 ──────────────────────────────────────
  // failed 는 방금 하지 못한 일 { kind, values, error }. 적던 것을 돌려준다.
  async function faqPage(req, { today, faq: f, versions, doubts_seen: doubts }, failed = null) {
    const year = today.slice(0, 4);
    const day = (d) => dayText(d, year);
    const live = f.status === 'live';
    const mine = live && ownsFaq(req.user, f);
    const next = versions.find((v) => v.state === 'next');
    const back = (kind) => (failed?.kind === kind ? failed.values : null);
    const wrote = (v) => `<p class="meta">${person(v.actor, v.actor_title)} · ${day(v.created_on)}에 적음 · 확인한 것: ${esc(v.basis)}</p>`;
    const form = (kind, inner) => `<form method="post" action="/faqs/${f.id}/${kind}">${csrfField(req)}${kind === 'doubts' ? '' : `<input type="hidden" name="rev" value="${f.rev}" autocomplete="off">`}${inner}</form>`;
    const fold = (kind, title, inner) => `<details class="card"${back(kind) ? ' open' : ''}><summary>${title}</summary>${form(kind, inner)}</details>`;

    const nextPart = next ? `<section class="card" data-next-version="${next.version}"><h2>${day(next.from_on)}부터 바뀜</h2>
<p class="post-body">${esc(next.body)}</p>${wrote(next)}<p class="meta">그날 전까지는 위의 답이 지금 답입니다.</p></section>` : '';

    const until = (v) => (v.next_on <= v.from_on ? `${day(v.from_on)}부터였지만 같은 날 새 답으로 바뀜` : `${day(v.from_on)}부터 ${day(addDays(v.next_on, -1))}까지 씀`);
    const oldPart = versions.filter((v) => v.state === 'old' || v.state === 'withdrawn').map((v) => `<details class="card" data-old-version="${v.version}"><summary>${v.version}차 · ${
      v.state === 'old' ? until(v) : `거둔 답 (${day(v.from_on)}부터 쓰려던 것)`}</summary>
${v.state === 'withdrawn' ? `<p class="notice">지금 답이 된 적이 없습니다. 거둔 까닭: ${esc(v.withdraw_reason)}</p>` : ''}<p class="post-body">${esc(v.body)}</p>${wrote(v)}</details>`).join('\n');

    const myDoubt = doubts.find((d) => d.actor_id === Number(req.user.id));
    const doubtPart = live ? `${f.doubts ? `<p class="notice">확인해 달라는 말이 ${f.doubts}건 있음</p>` : ''}
${doubts.length ? `<section class="card"><h2>확인해 달라는 말</h2><ul class="hits">${doubts.map((d) => `<li>${esc(d.body)}<p class="meta">${person(d.actor, d.actor_title)} · ${whenText(d.created_at, year)}</p></li>`).join('\n')}</ul>
<p class="meta">남긴 사람, 맡은 사람, 경영지원팀에게만 보입니다. 맡은 사람이 확인하거나 지금 답을 고치면 사라집니다.</p></section>` : ''}` : '';

    const forms = [];
    if (mine) {
      forms.push(`<section class="card"><h2>아직 맞는지 확인하기</h2>${form('check', `<p class="meta">답이 그대로일 때 씁니다. 무엇을 봤는지 적어야 확인한 날이 바뀝니다.</p>${basisField(back('check')?.basis)}<button class="primary">지금 답이 맞음</button>`)}</section>`);
      if (next) {
        forms.push(fold('withdraw', '바뀔 답 거두기', `<p class="meta">${day(next.from_on)}부터 바뀔 답을 잘못 적었을 때 씁니다. 거둔 답은 까닭과 함께 남습니다. 그날까지 또 고치려면 먼저 거두어야 합니다.</p>${reasonField(back('withdraw')?.reason)}<button class="danger">거두기</button>`));
      } else {
        const b = back('edit');
        forms.push(fold('edit', '답 고치기', `<p class="notice">${KEEP_OUT}</p>${bodyField(b?.body ?? f.body)}
${dayField(b?.from_on ?? today, f.from_on, addMonths(today, AHEAD_MONTHS), `${day(f.from_on)}부터 1년 뒤까지. 앞으로 올 날이면 그날 바뀝니다`)}${basisField(b?.basis)}
<p class="meta">앞의 답은 지워지지 않고 아래에 남습니다.</p><button class="primary">새 답으로 고치기</button>`));
      }
    } else if (live) {
      const text = back('doubts')?.body ?? myDoubt?.body;
      forms.push(`<details class="card"${back('doubts') ? ' open' : ''}><summary>다른 것 같아요</summary>${form('doubts', `<label>무엇이 다른지 한 줄 <small>(${DOUBT_MAX}자까지)</small> <input name="body" value="${esc(text)}" maxlength="${DOUBT_MAX}" autocomplete="off" required></label>
<p class="meta">맡은 사람의 홈에 나옵니다. 남긴 말과 이름은 나와 맡은 사람, 경영지원팀만 봅니다. 비밀번호와 개인 연락처는 적지 마세요.${myDoubt ? ' 이미 남긴 말이 있어 글만 바뀝니다.' : ''}</p><button>${myDoubt ? '남긴 말 바꾸기' : '남기기'}</button>`)}</details>`);
    }
    if (live && canHandOverFaq(req.user, f)) {
      const people = await assigneeChoices(pool, f.owner_id);
      forms.push(fold('owner', f.owner_left ? '맡을 사람 정하기' : '다른 사람에게 넘기기', `${ownerField(people, back('owner')?.owner_id)}<p class="meta">받는 사람에게 알림이 갑니다. 받겠다고 누르는 단계는 없습니다.</p><button>${f.owner_left ? '정하기' : '넘기기'}</button>`));
    }
    if (live && canRetireFaq(req.user, f)) {
      forms.push(fold('retire', '이 질문 내리기', `<p class="meta">이제 안 쓰는 질문일 때만 씁니다. 목록과 찾기에서 빠지고, 되돌릴 수 없습니다.</p>${reasonField(back('retire')?.reason)}<button class="danger">내림</button>`));
    }

    // 그사이에 상태나 맡은 사람이 바뀌어 칸이 없어졌으면 적던 것만이라도 돌려준다
    const shown = { edit: mine && !next, check: mine, withdraw: mine && next, retire: live && canRetireFaq(req.user, f), doubts: live && !mine, owner: true };
    const lost = failed && !shown[failed.kind] ? [failed.values.body, failed.values.basis, failed.values.reason].filter(Boolean).join('\n') : '';

    return layout(req, {
      title: f.question, active: 'faqs',
      body: `<p class="meta"><a href="/faqs">자주 묻는 답</a></p>
<h1>${esc(f.question)}${live ? '' : ' <span class="tag gray">내린 답</span>'}</h1>
${errorLine(failed?.error)}
${lost ? `<div class="card"><p class="meta">저장되지 않은, 적던 것입니다.</p><p class="post-body">${esc(lost)}</p></div>` : ''}
${live ? '' : `<p class="notice">이제 쓰지 않는 질문입니다. 까닭: ${esc(f.retire_reason)}</p>`}
<article class="card" data-version="${f.version}"><h2>${live ? '지금 답' : '내리기 전의 답'} <small>${f.version}차 · ${day(f.from_on)}부터</small></h2>
<p class="post-body">${esc(f.body)}</p>
<p data-checked="${f.last_on}" data-recheck="${live && f.recheck ? 1 : 0}"><b>${person(f.last_name, f.last_title)}</b> · ${day(f.last_on)}에 ${f.last_is_check ? '확인함' : '적음'} · 확인한 것: ${esc(f.last_basis)}${live ? dueTag(f) : ''}</p>
<p class="meta">맡은 사람: ${ownerText(f)}</p></article>
${live && f.recheck ? `<p class="meta">${RULE}</p>` : ''}
${nextPart}
${doubtPart}
${forms.join('\n')}
${oldPart ? `<h2>앞의 답</h2>\n${oldPart}` : ''}`,
    });
  }

  r.get('/faqs/:id', async (req, res) => {
    const found = await loadFaq(pool, req.user, req.params.id);
    if (!found) return notFound(req, res);
    // 이 화면의 위쪽 숫자에도 방금 읽은 것이 빠지게 다시 센다.
    if (await markFaqRead(pool, { userId: req.user.id, faqId: found.faq.id })) Object.assign(req.counts, await loadCounts(pool, req.user.id));
    res.send(await faqPage(req, found));
  });

  for (const kind of KINDS) {
    r.post(`/faqs/:id/${kind}`, async (req, res) => {
      const { id } = req.params;
      const values = pick(req.body, CHANGE_FIELDS);
      try {
        await changeFaq(pool, { id, kind, values, req });
      } catch (e) {
        if (!(e instanceof TaskError)) throw e;
        const found = e.status === 404 ? null : await loadFaq(pool, req.user, id);
        if (!found) return notFound(req, res);
        if (e.status === 403) await record(pool, req, { action: 'faq.event', resourceType: 'faq', resourceId: id, result: 'denied', detail: { kind } });
        return res.status(e.status).send(await faqPage(req, found, { kind, values, error: e.message }));
      }
      res.redirect(`/faqs/${Number(id)}`);
    });
  }

  return r;
}
