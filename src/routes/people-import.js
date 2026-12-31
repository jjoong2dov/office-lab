// 직원 명단 옮기기 화면 (58편): 올리기, 양식, 미리 보기, 넣기, 그만두기. 인사 담당만 한다. 다른 사람에게는 없는 주소와 같은 404 다.
// 미리 보기와 결과는 올린 본인만 본다. 올린 파일은 메모리에서만 읽고 디스크에 쓰지 않는다.
import express from 'express';
import { requireLogin } from '../auth.js';
import { record } from '../audit.js';
import { toCsv } from '../csv-write.js';
import { contentDisposition, receiveFile } from '../file-store.js';
import {
  ImportError, KEEP_MINUTES, ROSTER_COLUMNS, ROSTER_MAX_BYTES, ROSTER_MAX_LINES, RosterError, applyImport, clearExpired, createImport,
  dropImport, findImport, listDone, readDay,
} from '../people-import.js';
import { canManagePeople } from '../policy.js';
import { layout, esc, csrfField, fmtDate, notFound } from '../views.js';

const NO_LOGIN = '넣은 사람은 아직 비밀번호가 없어 로그인할 수 없습니다. 첫날부터 직원 정보의 비밀번호 번호 주기로 번호를 주면, 본인이 처음 비밀번호를 정합니다.';
const BACK = '<p class="meta"><a href="/people">직원</a> · <a href="/people/import">명단 올리기</a></p>';

export function peopleImportRoutes(pool) {
  const r = express.Router();
  // 사람들의 이름과 아이디가 들어 있다. 로그아웃한 뒤 브라우저나 중간 서버에 남지 않게 한다.
  // 권한은 본문을 읽기 전에 본다. 인사 담당이 아니면 올린 파일을 읽지 않는다.
  r.use('/people/import', requireLogin, async (req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    if (!canManagePeople(req.user)) {
      const [, id, what] = req.path.match(/^\/(\d{1,15})(?:\/(\w+))?\/?$/) ?? [];
      await record(pool, req, {
        action: what === 'drop' ? 'people.import_drop' : 'people.import', resourceType: 'people_import', resourceId: id ?? null, result: 'denied',
      });
      return notFound(req, res);
    }
    await clearExpired(pool);
    next();
  });

  // ── 올리기 ───────────────────────────────────
  async function sendUpload(req, res, { status = 200, error = '' } = {}) {
    const done = await listDone(pool);
    const row = (i) => `<tr><td class="day" data-label="언제">${Number(i.uploaded_by) === req.user.id ? `<a href="/people/import/${i.id}">${fmtDate(i.closed_at)}</a>` : fmtDate(i.closed_at)}</td><td data-label="누가">${esc(i.uploader)}</td><td class="num" data-label="몇 명">${i.total}명</td></tr>`;
    res.status(status).send(layout(req, {
      title: '명단 올리기', active: 'people',
      body: `<p class="meta"><a href="/people">직원</a></p>
<h1>명단 올리기</h1>
${error ? `<div class="card"><p class="error" role="alert">받지 않았습니다. 한 명도 넣지 않았습니다.</p><p>${esc(error)}</p></div>` : ''}
<form class="card" method="post" action="/people/import" enctype="multipart/form-data">
${csrfField(req)}
<label>직원 명단 <input type="file" name="file" accept=".csv,text/csv" required></label>
<p class="meta">엑셀에서 <b>CSV UTF-8</b> 이나 <b>CSV</b> 로 저장한 파일, ${ROSTER_MAX_LINES}줄, ${ROSTER_MAX_BYTES / 1024 / 1024}MB 까지. 첫 줄은 <code>${ROSTER_COLUMNS.join(',')}</code> 이고 순서는 바뀌어도 됩니다. 비밀번호·역할·월급 칸이 있으면 받지 않습니다.</p>
<p class="meta">올리면 미리 보기가 나옵니다. 확인하고 <b>넣기</b> 를 누르기 전에는 한 명도 생기지 않습니다. 새 직원만 넣고, 이미 있는 사람의 정보는 고치지 않습니다.</p>
<div class="row"><button class="primary">올려서 확인하기</button><a class="btn ghost" href="/people/import/sample.csv">양식 내려받기</a></div>
</form>
<p class="notice">${NO_LOGIN}</p>
<h2>앞서 넣은 기록</h2>
${done.length === 0 ? '<div class="card"><p class="meta">아직 없습니다.</p></div>' : `<table class="cards"><thead><tr><th>언제</th><th>누가</th><th class="num">몇 명</th></tr></thead><tbody>
${done.map(row).join('\n')}
</tbody></table>`}`,
    }));
  }

  r.get('/people/import', (req, res) => sendUpload(req, res));

  r.get('/people/import/sample.csv', (req, res) => {
    res.set({
      'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': contentDisposition('직원 명단 양식.csv'), 'X-Content-Type-Options': 'nosniff',
    });
    res.send(toCsv([ROSTER_COLUMNS]));
  });

  // 너무 큰 파일도 다른 받지 못하는 파일과 같이 400 이다.
  r.post('/people/import',
    receiveFile(null, (req, res, status, reason) => sendUpload(req, res, { status: 400, error: reason }), { maxBytes: ROSTER_MAX_BYTES, inMemory: true }),
    async (req, res) => {
      let id;
      try {
        id = await createImport(pool, { content: req.file.buffer, userId: req.user.id });
      } catch (e) {
        if (!(e instanceof RosterError)) throw e;
        return sendUpload(req, res, { status: 400, error: e.message });
      }
      res.redirect(`/people/import/${id}`);
    });

  // ── 미리 보기와 결과 ──────────────────────────────
  const show = (text) => (text === '' ? '<span class="meta">비어 있음</span>' : esc(text));

  function previewBody(req, f) {
    const row = (p) => {
      const bad = p.problems.length > 0;
      const day = readDay(p.starts_on_text);
      return `<tr data-line="${p.line_no}" data-bad="${bad ? 1 : 0}"><td class="num" data-label="줄">${p.line_no}</td>
<td class="reason" data-label="확인">${bad ? `<span class="tag red">틀린 줄</span><ul>${p.problems.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : '<span class="tag">넣을 것</span>'}</td>
<td class="reason" data-label="아이디">${show(p.username)}</td><td class="reason" data-label="이름">${show(p.display_name)}</td><td class="reason" data-label="직함">${show(p.title)}</td><td class="reason" data-label="부서">${show(p.department_name)}</td><td class="reason" data-label="첫날">${day ?? show(p.starts_on_text)}</td></tr>`;
    };
    const ok = f.total - f.bad;
    return `<section class="card" data-total="${f.total}" data-ok="${ok}" data-bad="${f.bad}" data-skipped="${f.skipped}">
<p>전체 <b>${f.total}</b> · 넣을 것 <b>${ok}</b> · 틀린 줄 <b>${f.bad}</b></p>
${f.skipped > 0 ? `<p class="meta">빈 줄 ${f.skipped}줄은 건너뛰었습니다.</p>` : ''}
<p>${f.bad > 0 ? '틀린 줄이 있어 넣을 수 없습니다. 엑셀에서 고쳐 <a href="/people/import">다시 올려 주세요</a>.' : '아직 한 명도 넣지 않았습니다. 아래를 확인하고 넣어 주세요.'}</p>
<div class="row">${f.bad > 0 ? '' : `<form class="inline" method="post" action="/people/import/${f.id}/apply">${csrfField(req)}<button class="primary">${f.total}명 넣기</button></form>`}
<form class="inline" method="post" action="/people/import/${f.id}/drop">${csrfField(req)}<button class="btn ghost">그만두기</button></form></div>
<p class="meta">${fmtDate(f.expires_at)} 까지 쓸 수 있습니다 (올린 때부터 ${KEEP_MINUTES}분). 넣거나 그만두면 아래 내용은 바로 지워집니다.</p>
</section>
<p class="notice">${NO_LOGIN}</p>
<p class="meta">줄 번호는 엑셀에서 보이는 번호입니다. 틀린 줄이 먼저 나옵니다.</p>
<table class="cards"><thead><tr><th class="num">줄</th><th>확인</th>${ROSTER_COLUMNS.map((c) => `<th>${c}</th>`).join('')}</tr></thead><tbody>
${f.rows.map(row).join('\n')}
</tbody></table>`;
  }

  function body(req, f) {
    const again = '<p><a class="btn" href="/people/import">다시 올리기</a></p>';
    if (f.status === 'done') {
      return `<section class="card" data-done="${f.total}"><p><b>${f.total}명</b>을 넣었습니다. <span class="meta">${fmtDate(f.closed_at)}</span></p>
<p class="meta">올린 줄의 내용은 지웠습니다. 첫날이 아직 오지 않은 사람은 그날부터 직원 목록에 나옵니다.</p><p><a href="/people">직원으로</a></p></section>
<p class="notice">${NO_LOGIN}</p>`;
    }
    if (f.status === 'dropped') return `<section class="card"><p>그만두었습니다. 한 명도 넣지 않았고, 올린 줄의 내용은 지웠습니다.</p>${again}</section>`;
    if (f.status === 'expired') return `<section class="card"><p>올린 지 ${KEEP_MINUTES}분이 지나 내용을 지웠습니다. 한 명도 넣지 않았습니다.</p>${again}</section>`;
    return previewBody(req, f);
  }

  // 없거나 남의 것이면 404.
  async function sendImport(req, res, { status = 200, error = '' } = {}) {
    const f = await findImport(pool, { id: req.params.id, userId: req.user.id });
    if (!f) return notFound(req, res);
    res.status(status).send(layout(req, {
      title: `올린 명단 ${f.id}`, active: 'people',
      body: `${BACK}
<h1>${f.status === 'preview' ? '넣기 전에 확인하기' : `올린 명단 ${f.id}`}</h1>
${error ? `<p class="error" role="alert">${esc(error)}</p>` : ''}
${body(req, f)}`,
    }));
  }

  r.get('/people/import/:id', (req, res) => sendImport(req, res));

  for (const [what, run] of [['apply', applyImport], ['drop', dropImport]]) {
    r.post(`/people/import/:id/${what}`, async (req, res) => {
      let found;
      try {
        found = await run(pool, { id: req.params.id, req });
      } catch (e) {
        if (!(e instanceof ImportError)) throw e;
        return sendImport(req, res, { status: e.status, error: e.message });
      }
      if (!found) return notFound(req, res);
      res.redirect(`/people/import/${found.id}`);
    });
  }

  return r;
}
