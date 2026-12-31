// 운영의 오류 화면 (64편): 번호로 찾고, 고쳤는지 표시한다. ops.js 가 /ops 전체를 운영 담당에게만 연 뒤에 부른다.
import { KEEP_DAYS, LIST_MAX, MEMO_MAX, ReportError, changeReport, findReport, listReports, readCode, removeOldReports } from '../errors.js';
import { layout, esc, csrfField, fmtDate, notFound } from '../views.js';

const STATUS = { new: ['새 오류', 'red'], looking: ['보는 중', 'amber'], done: ['끝남', 'gray'] };
const KIND = { db: 'DB', file: '파일', app: '앱' };
const tag = (s) => `<span class="tag ${STATUS[s][1]}">${STATUS[s][0]}</span>`;
const who = (x) => (x.display_name === null ? '로그인하지 않음' : esc(x.display_name));

export function addErrorRoutes(r, pool, tabs) {
  // 입력을 멈춘 동안에는 지우지 않는다. 지우지 못해도 화면은 연다 (지난 것은 어차피 보이지 않는다).
  r.use('/ops/errors', async (req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    if (req.method === 'GET' && !req.paused) await removeOldReports(pool).catch((e) => console.error('지난 오류 기록을 지우지 못했습니다.', e));
    next();
  });

  r.get('/ops/errors', async (req, res) => {
    const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 100) : '';
    const code = readCode(q);
    const rows = q === '' ? await listReports(pool) : [code && await findReport(pool, code)].filter(Boolean);
    let none = `최근 ${KEEP_DAYS}일 안에 난 오류가 없습니다.`;
    if (code) none = `${code} 를 찾지 못했습니다. ${KEEP_DAYS}일이 지났거나, 표에 적지 못한 번호일 수 있습니다. 서버 출력에서도 찾아보세요.`;
    else if (q) none = '오류 번호는 E-7K3M-Q9TX 같은 여덟 자입니다. 0, O, 1, I, L 은 쓰지 않습니다.';
    const row = (x) => `<tr data-error="${x.code}" data-status="${x.status}"><td><a href="/ops/errors/${x.code}">${x.code}</a></td><td class="day">${fmtDate(x.happened_at)}</td>
<td>${esc(x.method)} ${esc(x.route)}</td><td>${KIND[x.kind]}</td><td>${who(x)}</td><td>${tag(x.status)}</td><td>${esc(x.memo ?? '')}</td></tr>`;
    res.send(layout(req, {
      title: '운영', active: 'ops',
      body: `<h1>오류</h1>
${tabs('/ops/errors')}
<form class="row search" method="get" action="/ops/errors"><input name="q" value="${esc(q)}" maxlength="100" aria-label="오류 번호" placeholder="E-7K3M-Q9TX" autocomplete="off"><button class="btn">번호로 찾기</button>
${q ? '<a class="btn ghost" href="/ops/errors">모두 보기</a>' : ''}</form>
${rows.length ? `<table><thead><tr><th>번호</th><th>언제</th><th>화면</th><th>종류</th><th>누구</th><th>표시</th><th>메모</th></tr></thead><tbody>
${rows.map(row).join('\n')}
</tbody></table>` : `<div class="card"><p class="meta">${esc(none)}</p></div>`}
<div class="card"><h2>알아 둘 것</h2><ul>
<li>최근 것부터 ${LIST_MAX}건이 나옵니다. ${KEEP_DAYS}일이 지난 것은 지웁니다.</li>
<li>주소에 든 값, 적은 글, 오류의 원문은 여기에 없습니다. 원문은 서버 출력에서 같은 번호로 찾습니다.</li>
<li>DB 가 고장 난 동안의 오류는 여기에 없을 수 있습니다. 서버 출력에는 있습니다.</li>
</ul></div>`,
    }));
  });

  // typed: 저장하지 못했을 때 칸에 도로 채울 것. kept: 다른 사람이 먼저 바꿔 저장하지 못한 메모
  const page = (req, x, { error, typed = x, kept } = {}) => layout(req, {
    title: x.code, active: 'ops',
    body: `<h1>${x.code} ${tag(x.status)}</h1>
${tabs('')}
${error ? `<p class="error" role="alert">${esc(error)}</p>` : ''}
${kept ? `<p class="notice">저장하지 못한 메모: ${esc(kept)}</p>` : ''}
<div class="card"><dl class="fields"><dt>언제</dt><dd>${fmtDate(x.happened_at)}</dd>
<dt>방식</dt><dd>${esc(x.method)}</dd><dt>화면</dt><dd>${esc(x.route)}</dd><dt>종류</dt><dd>${KIND[x.kind]}</dd>
<dt>누구</dt><dd>${who(x)}</dd><dt>앱 버전</dt><dd>${esc(x.version)}</dd><dt>요청 번호</dt><dd>${esc(x.request_id)}</dd></dl>
<p class="meta">오류의 원문은 서버 출력에서 ${x.code} 로 찾습니다.</p></div>
<form class="card" method="post" action="/ops/errors/${x.code}">${csrfField(req)}<input type="hidden" name="rev" value="${x.rev}">
<label>표시 <select name="status">${Object.entries(STATUS).map(([k, [name]]) => `<option value="${k}"${k === typed.status ? ' selected' : ''}>${name}</option>`).join('')}</select></label>
<label>메모 <input name="memo" value="${esc(typed.memo ?? '')}" maxlength="${MEMO_MAX}" autocomplete="off"></label>
<button class="btn">저장</button></form>
<p><a href="/ops/errors">목록으로</a></p>`,
  });

  r.get('/ops/errors/:code', async (req, res) => {
    const code = readCode(req.params.code);
    const x = code && await findReport(pool, code);
    if (!x) return notFound(req, res);
    res.send(page(req, x));
  });

  r.post('/ops/errors/:code', async (req, res) => {
    const code = readCode(req.params.code);
    if (!code) return notFound(req, res);
    const { status, memo, rev } = req.body ?? {};
    try {
      await changeReport(pool, req, code, { status, memo, rev });
    } catch (e) {
      if (!(e instanceof ReportError)) throw e;
      const x = await findReport(pool, code);
      if (e.status === 404 || !x) return notFound(req, res);
      const text = typeof memo === 'string' ? memo : '';
      const more = e.status === 409 ? { kept: text } : { typed: { status, memo: text } };
      return res.status(e.status).send(page(req, x, { error: e.message, ...more }));
    }
    res.redirect(`/ops/errors/${code}`);
  });
}
