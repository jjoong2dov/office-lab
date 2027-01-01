// 재직증명서 화면 (86편): 목록, 신청, 증명서 하나, 인쇄. 그리고 로그인 없이 열리는 확인 화면(/verify).
// 누가 보고 무엇을 할 수 있는지는 certificates.js 와 policy.js 가 정한다. 여기서는 그것을 그리기만 한다. 며칠인지도 거기서 온다.
// 기록: 바꾼 일과 확인한 결과는 certificates.js 가 남긴다. 증명서를 연 것(open, print)과 거부된 것은 여기서 남긴다.
import crypto from 'node:crypto';
import express from 'express';
import { addDays } from '../attendance.js';
import { requireLogin } from '../auth.js';
import { record } from '../audit.js';
import {
  ACTIONS, ITEMS, LOOKUP_DAYS, NO_HIRED, REASON_MAX, TRY_LIMIT, TRY_MINUTES,
  askCertificate, askState, canDo, changeCertificate, listCertificates, loadCertificate, lookupOpen, verifyCertificate,
} from '../certificates.js';
import { isKey } from '../orders.js';
import { canManageCertificates } from '../policy.js';
import { TaskError } from '../tasks.js';
import { layout, esc, csrfField, notFound } from '../views.js';
import { whenText } from './parcels.js';
import { dayText, leftTag } from './tasks.js';

const textOf = (v) => (typeof v === 'string' ? v : '');
const errorLine = (text) => (text ? `<p class="error" role="alert">${esc(text)}</p>` : '');

const PRACTICE = '연습용 · 실제로 쓸 수 없음';
const LOOKUP_NOTE = `번호와 확인 글자로 인터넷에서 확인되는 기간은 낸 날부터 ${LOOKUP_DAYS}일입니다. 증명서가 유효한 기간이 아닙니다.`;
const LEFT_NOTE = '퇴사한 사람도 증명서를 달라고 할 수 있습니다. 앱에 들어올 수 없어 직접 물어 옵니다. 이 예제에는 퇴사한 사람에게 내주는 기능이 없으니 앱 밖에서 처리해 주세요.';

// 상태마다 [짧은 이름, 색, 한 문장]
const STATUS = {
  asked: ['신청함', 'tag', '경영지원팀이 내주기를 기다리고 있습니다'],
  issued: ['내줌', 'tag', '내준 증명서입니다'],
  revoked: ['회사가 취소한 문서', 'tag red', '회사가 취소한 문서입니다'],
  withdrawn: ['본인이 거둠', 'tag gray', '본인이 거둔 신청입니다'],
  refused: ['돌려보냄', 'tag amber', '경영지원팀이 돌려보냈습니다'],
};
const statusTag = (c) => `<span class="${STATUS[c.status][1]}">${STATUS[c.status][0]}</span>`;
const itemsText = (c) => ['이름', ...c.items.map((n) => ITEMS[n]), '낸 날'].join(', ');
const yearOf = (c) => c.today.slice(0, 4);

// 확인 화면의 답마다 [모양, 글]
const ANSWERS = {
  match: ['ok', '우리 회사가 낸 기록이 있습니다'],
  revoked: ['error', '회사가 취소한 문서입니다'],
  closed: ['notice', '인터넷으로 확인되는 기간이 지났습니다. 가짜라는 뜻이 아닙니다. 회사에 물어보세요'],
  none: ['notice', '맞는 기록이 없습니다. 번호와 글자를 다시 봐 주세요'],
};

// 회사 밖의 사람이 보거나 종이로 뽑는 화면의 틀. 메뉴, 직원 이름, 알림 숫자, 멈춤 알림이 없다. 로그인한 사람이 열어도 같다.
const paper = ({ title, head = '', body }) => `<!doctype html>
<html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">${head}
<title>${esc(title)} · 예제상사</title><link rel="stylesheet" href="/style.css"></head>
<body class="paper"><main>
${body}
</main></body></html>`;

export function certificateRoutes(pool) {
  const r = express.Router();
  // 이름과 확인 글자가 들어 있다. 로그아웃한 뒤 브라우저나 중간 서버에 남지 않게 한다.
  r.use('/certificates', requireLogin, (req, res, next) => { res.set('Cache-Control', 'private, no-store'); next(); });

  const log = (req, action, resourceId, detail, result) => record(pool, req, { action, resourceType: 'certificate', resourceId, result, detail });
  const messagePage = (req, title, text, back = '/certificates') => layout(req, {
    title, active: 'certificates', body: `<div class="empty"><h1>${title}</h1><p>${text}</p><p><a href="${back}">돌아가기</a></p></div>`,
  });

  // ── 목록 ───────────────────────────────────
  r.get('/certificates', async (req, res) => {
    const manages = canManageCertificates(req.user);
    const all = req.query.box === 'all';
    if (all && !manages) return res.status(403).send(messagePage(req, '할 수 없습니다', '모두의 증명서는 경영지원팀만 볼 수 있습니다.'));
    const certs = await listCertificates(pool, req.user, { all });
    const tab = (href, label, on) => `<a class="btn${on ? '' : ' ghost'}" href="${href}"${on ? ' aria-current="page"' : ''}>${label}</a>`;
    const who = (c) => (all ? `<td data-label="신청한 사람">${esc(c.owner_name)} ${esc(c.owner_title)}${leftTag(c.owner_left)}</td>` : '');
    const row = (c) => `<tr data-cert="${c.id}" data-status="${c.status}">${who(c)}<td data-label="신청한 때"><a href="/certificates/${c.id}">${whenText(c.created_at, yearOf(c))}</a></td>
<td class="reason" data-label="적는 것">${itemsText(c)}</td><td data-label="번호">${esc(c.cert_no)}</td>
<td data-label="낸 날">${c.issued_on ? dayText(c.issued_on, yearOf(c)) : ''}</td><td data-label="지금">${statusTag(c)}</td></tr>`;
    res.send(layout(req, {
      title: '증명서', active: 'certificates',
      body: `<div class="bar"><h1>재직증명서</h1><a class="btn" href="/certificates/new">신청하기</a></div>
${manages ? `<div class="row tabs">${tab('/certificates', '내 것', !all)}${tab('/certificates?box=all', '모두', all)}</div>` : ''}
${certs.length ? `<table class="cards"><thead><tr>${all ? '<th>신청한 사람</th>' : ''}<th>신청한 때</th><th>적는 것</th><th>번호</th><th>낸 날</th><th>지금</th></tr></thead><tbody>
${certs.map(row).join('\n')}
</tbody></table>` : `<div class="card"><p class="meta">${all ? '신청한 증명서가 없습니다.' : '내가 신청한 증명서가 없습니다.'}</p></div>`}
${manages ? `<p class="notice">${LEFT_NOTE}</p>` : ''}
<p class="meta">${PRACTICE}. 본인과 경영지원팀만 봅니다. ${LOOKUP_NOTE}</p>`,
    }));
  });

  // ── 신청 ───────────────────────────────────
  // items 는 쉼표로 이은 글자다. 화면의 칸은 같은 이름을 여러 번 보내므로 여기서 잇는다.
  const itemsOf = (body) => [body?.items ?? ''].flat().map(textOf).join(',');

  async function newPage(req, { items = '', submit_key: key = '' } = {}, { error = '', fresh = false } = {}) {
    const { asked, has_hired: hasHired } = await askState(pool, req.user.id);
    const picked = items.split(',').map((s) => s.trim());
    const box = ([name, label]) => `<label class="check"><input type="checkbox" name="items" value="${name}"${picked.includes(name) ? ' checked' : ''}> ${label}</label>`;
    return layout(req, {
      title: '재직증명서 신청', active: 'certificates',
      body: `<p class="meta"><a href="/certificates">증명서</a></p><h1>재직증명서 신청</h1>
${errorLine(error)}
${asked ? `<p class="notice">아직 끝나지 않은 <a href="/certificates/${asked}">신청</a>이 있습니다. 신청은 한 번에 하나만 됩니다.</p>` : ''}
<form class="card" method="post" action="/certificates">${csrfField(req)}<input type="hidden" name="submit_key" value="${!fresh && isKey(key) ? key : crypto.randomUUID()}" autocomplete="off">
<fieldset class="level"><legend>증명서에 넣을 항목</legend>
${Object.entries(ITEMS).map(box).join('\n')}</fieldset>
${hasHired ? '' : `<p class="notice">입사일은 고를 수 없습니다. ${NO_HIRED}</p>`}
<p>이름과 낸 날은 늘 들어갑니다. 고르지 않은 항목은 증명서에 적지 않습니다. 받는 곳에 필요한 것만 고르세요.</p>
<p class="meta">경영지원팀이 내주는 때의 직원 정보로 적힙니다. ${PRACTICE}.</p>
<button class="primary">신청하기</button></form>`,
    });
  }

  // new 는 /certificates/:id 보다 먼저 와야 번호로 읽지 않는다
  r.get('/certificates/new', async (req, res) => { res.send(await newPage(req)); });

  r.post('/certificates', async (req, res) => {
    const values = { items: itemsOf(req.body), submit_key: textOf(req.body?.submit_key) };
    let id;
    try {
      id = await askCertificate(pool, { values, req });
    } catch (e) {
      if (!(e instanceof TaskError)) throw e;
      if (e.status === 403) await log(req, 'cert.ask', null, {}, 'denied');
      return res.status(e.status).send(await newPage(req, values, { error: e.message, fresh: e.fresh }));
    }
    res.redirect(`/certificates/${id}`);
  });

  // ── 증명서 하나 ─────────────────────────────────
  // failed 는 방금 하지 못한 일 { kind, values, error }. 적던 까닭을 돌려준다.
  function page(req, c, failed = null) {
    const manages = canManageCertificates(req.user);
    const mine = c.user_id === Number(req.user.id);
    const may = (kind) => canDo(kind, req.user, c);
    const form = (kind, inner) => `<form method="post" action="/certificates/${c.id}/${kind}">${csrfField(req)}<input type="hidden" name="rev" value="${c.rev}" autocomplete="off">${inner}</form>`;
    // 까닭을 적는 일. 방금 못 한 일이면 펼쳐 두고 적던 글을 돌려준다.
    const withReason = (kind, title, note) => {
      if (!may(kind)) return '';
      const again = failed?.kind === kind;
      return `<details class="card"${again ? ' open' : ''}><summary>${title}</summary><p class="meta">${note}</p>
${form(kind, `<label>까닭 <small>(본인에게 보입니다)</small> <input name="reason" value="${esc(again ? failed.values.reason : '')}" maxlength="${REASON_MAX}" autocomplete="off" required></label><button class="danger">${title}</button>`)}</details>`;
    };
    const blocked = manages && c.status === 'asked' ? ACTIONS.issue.whyNot(c) || (mine ? '본인 것은 다른 경영지원팀 사람이 내줍니다.' : '') : '';
    const lookup = c.status !== 'issued' ? '' : `<p class="meta">${lookupOpen(c.issued_on, c.today) ? `받은 곳에서 ${addDays(c.issued_on, LOOKUP_DAYS)}까지 번호로 확인할 수 있습니다.`
      : '번호로 확인되는 기간이 지났습니다. 증명서가 무효가 된 것은 아닙니다.'} ${LOOKUP_NOTE}</p>`;
    return layout(req, {
      title: '재직증명서', active: 'certificates',
      body: `<p class="what" data-now="${c.status}">${STATUS[c.status][2]}</p>
<p class="meta"><a href="/certificates${mine ? '' : '?box=all'}">증명서</a></p>
<h1>재직증명서</h1>
${errorLine(failed?.error)}
${blocked ? `<p class="notice">${blocked}</p>` : ''}
${c.status === 'issued' ? `<p><a class="btn" href="/certificates/${c.id}/print">증명서 보기 · 인쇄</a></p>` : ''}
${may('issue') ? `<section class="card">${form('issue', '<button class="primary">내주기</button>')}<p class="meta">지금의 직원 정보로 적히고 번호와 확인 글자가 붙습니다. 내준 뒤에는 고칠 수 없습니다. 틀렸으면 취소하고 다시 냅니다.</p></section>` : ''}
<section class="card"><dl class="fields"><dt>신청한 사람</dt><dd>${esc(c.owner_name)} ${esc(c.owner_title)}${leftTag(c.owner_left)}</dd>
<dt>신청한 때</dt><dd>${whenText(c.created_at, yearOf(c))}</dd>
<dt>적는 것</dt><dd>${itemsText(c)}</dd>
<dt>지금</dt><dd>${statusTag(c)}</dd>
${c.cert_no ? `<dt>번호</dt><dd>${esc(c.cert_no)}</dd><dt>낸 날</dt><dd>${c.issued_on}</dd><dt>내준 사람</dt><dd>${esc(c.issuer_name)} ${esc(c.issuer_title)}</dd>` : ''}
${c.revoked_at ? `<dt>취소한 때</dt><dd>${whenText(c.revoked_at, yearOf(c))}</dd>` : ''}
${c.reason ? `<dt>까닭</dt><dd>${esc(c.reason)}</dd>` : ''}</dl>
${lookup}</section>
${may('withdraw') ? `<section class="card">${form('withdraw', '<button>신청 거두기</button>')}</section>` : ''}
${withReason('refuse', '돌려보내기', '내주지 않고 끝냅니다. 본인은 다시 신청할 수 있습니다.')}
${withReason('revoke', '취소하기', '되돌릴 수 없습니다. 확인 화면에 ‘회사가 취소한 문서’ 라고 나오고 까닭은 나오지 않습니다. 이미 준 종이는 거둘 수 없습니다.')}
<p class="meta">${PRACTICE}. 본인과 경영지원팀만 봅니다.</p>`,
    });
  }

  // 볼 수 있으면 증명서, 아니면 404 로 답하고 null. 볼 수 없는 것을 열려 한 것은 denied 로 남긴다.
  async function findOr404(req, res, kind) {
    const { cert, hidden } = await loadCertificate(pool, req.user, req.params.id);
    if (cert) return cert;
    if (hidden) await log(req, 'cert.event', req.params.id, { kind }, 'denied');
    notFound(req, res);
    return null;
  }

  r.get('/certificates/:id', async (req, res) => {
    const c = await findOr404(req, res, 'open');
    if (!c) return;
    await log(req, 'cert.event', c.id, { kind: 'open' });
    res.send(page(req, c));
  });

  // 굳은 값(snapshot)과 고른 항목만 쓴다. 지금의 직원 정보는 적지 않는다.
  r.get('/certificates/:id/print', async (req, res) => {
    const c = await findOr404(req, res, 'print');
    if (!c) return;
    if (c.status !== 'issued') {
      const why = c.status === 'revoked' ? '회사가 취소한 문서입니다.' : '내준 증명서가 아닙니다.';
      return res.status(409).send(messagePage(req, '인쇄할 수 없습니다', why, `/certificates/${c.id}`));
    }
    await log(req, 'cert.event', c.id, { kind: 'print' });
    const field = (name, label, value) => `<dt>${label}</dt><dd data-field="${name}">${esc(value)}</dd>`;
    res.send(paper({
      title: '재직증명서',
      body: `<p class="meta no-print"><a href="/certificates/${c.id}">돌아가기</a> · 종이로 뽑으려면 브라우저의 인쇄(Ctrl+P)를 누르세요.</p>
<h1>재직증명서</h1>
<p class="notice"><b>${PRACTICE}</b></p>
<dl class="fields">${field('name', '이름', c.snapshot.name)}
${c.items.map((n) => field(n, ITEMS[n], c.snapshot[n])).join('\n')}
${field('issued', '낸 날', c.issued_on)}</dl>
<p>위 사람은 낸 날에 예제상사에 다니고 있었습니다.</p>
<section class="card"><h2>낸 기록 확인하기</h2>
<dl class="fields"><dt>번호</dt><dd><b>${esc(c.cert_no)}</b></dd><dt>확인 글자</dt><dd><b>${esc(c.code)}</b></dd><dt>확인하는 주소</dt><dd>${esc(req.get('host'))}/verify</dd></dl>
<p class="meta">${LOOKUP_NOTE} ${addDays(c.issued_on, LOOKUP_DAYS)}까지 확인되고, 그 뒤에는 회사에 물어보세요.</p></section>`,
    }));
  });

  for (const kind of Object.keys(ACTIONS)) {
    r.post(`/certificates/:id/${kind}`, async (req, res) => {
      const { id } = req.params;
      const values = { rev: textOf(req.body?.rev), reason: textOf(req.body?.reason) };
      try {
        await changeCertificate(pool, { id, kind, values, req });
      } catch (e) {
        if (!(e instanceof TaskError)) throw e;
        if (e.status === 403 || e.hidden) await log(req, 'cert.event', id, { kind }, 'denied');
        const c = e.status === 404 ? null : (await loadCertificate(pool, req.user, id)).cert;
        if (!c) return notFound(req, res);
        return res.status(e.status).send(page(req, c, { kind, values, error: e.message }));
      }
      res.redirect(`/certificates/${Number(id)}`);
    });
  }

  // ── 확인 화면 (로그인 없이) ───────────────────────────
  // 넣은 것은 POST 본문으로만 받는다. 주소에 남지 않게, 답도 옮겨 가지 않고 그 자리에서 한다.
  // 요청 위조를 막는 방식은 /login 과 같다: 로그인하지 않았으면 토큰이 없고, 로그인한 사람의 요청은 auth.js 의 checkCsrf 가 토큰을 본다.
  r.use('/verify', (req, res, next) => { res.set({ 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' }); next(); });

  function verifyPage(req, { certNo = '', code = '', answer = null, error = '' } = {}) {
    const [look, text] = ANSWERS[answer?.result] ?? [];
    return paper({
      title: '재직증명서 확인', head: '<meta name="robots" content="noindex">',
      body: `<h1>재직증명서 확인</h1>
<p class="notice"><b>${PRACTICE}</b></p>
${errorLine(error)}
${text ? `<p class="${look}" role="status" data-result="${answer.result}">${text}</p>` : ''}
${answer?.result === 'match' ? `<dl class="fields"><dt>낸 날</dt><dd>${answer.issued_on}</dd><dt>이름</dt><dd>${esc(answer.name)}</dd></dl>` : ''}
<form class="card" method="post" action="/verify">${req.user ? csrfField(req) : ''}
<label>번호 <input name="cert_no" value="${esc(certNo.slice(0, 50))}" maxlength="50" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="C-2027-0001" required></label>
<label>확인 글자 <small>(8자)</small> <input name="code" value="${esc(code.slice(0, 50))}" maxlength="50" autocomplete="off" autocapitalize="characters" spellcheck="false" required></label>
<button class="primary">확인하기</button></form>
<ul>
<li>낸 기록이 있다는 것은 <b>그날 우리가 냈다는 기록이 있다는 뜻</b>입니다. 지금도 다닌다는 뜻이 아니고, 종이의 다른 글자가 바뀌지 않았다는 뜻도 아닙니다.</li>
<li>${LOOKUP_NOTE}</li>
<li>확인 글자에는 숫자 0과 1, 영문 O, I, L 이 없습니다.</li>
<li>한 인터넷 주소에서 ${TRY_MINUTES}분 동안 ${TRY_LIMIT}번 틀리면 잠시 확인할 수 없습니다. 한 회사에서 여러 사람이 쓰면 같이 막힐 수 있습니다.</li>
</ul>`,
    });
  }

  r.get('/verify', (req, res) => { res.send(verifyPage(req)); });

  r.post('/verify', async (req, res) => {
    const typed = { certNo: textOf(req.body?.cert_no), code: textOf(req.body?.code) };
    // 앱에 직접 이어진 상대의 주소. 요청에 적혀 온 X-Forwarded-For 는 누구나 지어낼 수 있어 보지 않는다.
    const ip = (req.socket.remoteAddress ?? 'unknown').replace(/^::ffff:(?=\d+\.)/i, '');
    let answer;
    try {
      answer = await verifyCertificate(pool, { ...typed, ip, req });
    } catch (e) {
      if (!(e instanceof TaskError)) throw e;
      return res.status(e.status).send(verifyPage(req, { ...typed, error: e.message }));
    }
    if (answer.result === 'blocked') {
      const error = `이 인터넷 주소에서 여러 번 틀려 잠시 막았습니다. ${TRY_MINUTES}분쯤 뒤에 다시 해 주세요. 지금 넣은 것이 맞는지는 보지 않았습니다.`;
      return res.status(429).send(verifyPage(req, { ...typed, error }));
    }
    res.send(verifyPage(req, { ...typed, answer }));
  });

  return r;
}
