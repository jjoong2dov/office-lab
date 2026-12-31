// 자료 꺼내기 화면 (65편): 만들기, 앞서 만든 것, 받기. 반출 담당만 한다. 다른 사람에게는 시스템 관리자에게도 없는 주소와 같은 404 다.
import express from 'express';
import { requireLogin } from '../auth.js';
import { record } from '../audit.js';
import { ExportRequestError, KEEP_HOURS, LIST_MAX, REASON_MAX, fileNameOf, findExport, listExports, startExport, tidy } from '../exports.js';
import { sendStored } from '../file-store.js';
import { canDownloadExport, canExport } from '../policy.js';
import { layout, esc, csrfField, fmtDate, fmtSize, notFound } from '../views.js';

const STATUS = { running: ['만드는 중', 'amber'], ready: ['받을 수 있음', ''], failed: ['실패', 'red'], expired: ['지움', 'gray'] };

export function exportRoutes(pool, dir, filesDir) {
  const r = express.Router();
  r.use('/exports', requireLogin, async (req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    if (!canExport(req.user)) {
      const [, id] = req.path.match(/^\/(\d{1,15})\/file\/?$/) ?? [];
      await record(pool, req, { action: id ? 'export.download' : 'export.request', resourceType: 'export', resourceId: id ?? null, result: 'denied' });
      return notFound(req, res);
    }
    next();
  });

  async function send(req, res, { status = 200, error = '', reason = '' } = {}) {
    const rows = await listExports(pool);
    const row = (x) => {
      const [name, color] = STATUS[x.status];
      const more = {
        running: '<a href="/exports">새로 고침</a>',
        ready: canDownloadExport(req.user, x) ? `<a class="btn" href="/exports/${x.id}/file">받기</a><br><span class="meta">${fmtDate(x.expires_at)} 에 지웁니다</span>` : '<span class="meta">만든 사람만 받습니다</span>',
        failed: esc(x.fail_reason),
        expired: '',
      }[x.status];
      const made = x.tables !== null;
      return `<tr data-export="${x.id}" data-status="${x.status}"><td class="day" data-label="언제">${fmtDate(x.started_at)}</td><td data-label="누가">${esc(x.display_name)}</td>
<td class="reason" data-label="까닭">${esc(x.reason)}</td><td class="reason" data-label="상태"><span class="tag ${color}">${name}</span> ${more}</td>
<td class="reason" data-label="내용">${made ? `표 ${x.tables}개 · 첨부 ${x.files}개 · ${fmtSize(x.size_bytes)}<br><code style="overflow-wrap:anywhere">${x.sha256}</code>` : ''}</td></tr>`;
    };
    res.status(status).send(layout(req, {
      title: '자료 꺼내기', active: 'exports',
      body: `<h1>자료 꺼내기</h1>
${error ? `<p class="error" role="alert">${esc(error)}</p>` : ''}
<form class="card" method="post" action="/exports">${csrfField(req)}
<p class="notice"><b>모든 부서의 글, 월급, 연락처가 들어 있습니다</b></p>
<p>모든 표와 첨부 파일을 한 묶음(<code>.tar.gz</code>)으로 만듭니다. 비밀번호와 로그인은 들어가지 않습니다.</p>
<label>까닭 <input name="reason" value="${esc(reason)}" maxlength="${REASON_MAX}" required autocomplete="off" placeholder="왜 꺼내는지 (${REASON_MAX}자까지)"></label>
<label>지금 비밀번호 <input type="password" name="password" required autocomplete="current-password"></label>
<button class="primary">만들기</button></form>
<h2>앞서 만든 것</h2>
${rows.length ? `<table class="cards"><thead><tr><th>언제</th><th>누가</th><th>까닭</th><th>상태</th><th>내용과 sha256</th></tr></thead><tbody>
${rows.map(row).join('\n')}
</tbody></table>` : '<div class="card"><p class="meta">아직 없습니다.</p></div>'}
<div class="card"><h2>알아 둘 것</h2><ul>
<li><b>백업이 아닙니다.</b> 사람이 엑셀로 열어 보는 것입니다. 이 묶음으로 이 프로그램을 되살릴 수 없고, 다른 프로그램에 바로 들어간다는 뜻도 아닙니다.</li>
<li>만든 사람만 받고, ${KEEP_HOURS}시간이 지나면 지웁니다. 지우는 일은 이 화면을 열 때와 앱이 켜질 때 합니다.</li>
<li><b>받은 뒤의 파일은 앱이 지울 수 없습니다.</b> 다 쓰면 직접 지워 주세요.</li>
<li>한 번에 하나만 만듭니다. 만드는 동안 이 화면을 닫아도 됩니다.</li>
<li>받은 파일이 온전한지는 <code>npm run export:verify -- 파일</code> 로 봅니다. 거기서 나온 sha256 을 위의 것과 견줍니다.</li>
<li>최근 것부터 ${LIST_MAX}건이 나옵니다.</li>
</ul></div>`,
    }));
  }

  r.get('/exports', async (req, res) => {
    // 입력을 멈춘 동안에는 고치지 않는다. 뒷정리를 못 해도 화면은 연다 (지난 것은 어차피 받을 수 없다).
    if (!req.paused) await tidy(pool, dir).catch((e) => console.error('꺼낸 자료의 뒷정리를 하지 못했습니다.', e));
    await send(req, res);
  });

  r.post('/exports', async (req, res) => {
    const { reason, password } = req.body ?? {};
    try {
      await startExport(pool, { reason, password, req, dir, filesDir });
    } catch (e) {
      if (!(e instanceof ExportRequestError)) throw e;
      return send(req, res, { status: e.status, error: e.message, reason: typeof reason === 'string' ? reason : '' });
    }
    res.redirect('/exports');
  });

  r.get('/exports/:id/file', async (req, res, next) => {
    const x = await findExport(pool, req.params.id);
    if (!x) return notFound(req, res);
    if (!canDownloadExport(req.user, x)) {
      await record(pool, req, { action: 'export.download', resourceType: 'export', resourceId: x.id, result: 'denied' });
      return notFound(req, res);
    }
    if (!x.live) return notFound(req, res);
    const log = () => record(pool, req, { action: 'export.download', resourceType: 'export', resourceId: x.id, detail: { tables: x.tables, files: x.files } });
    const file = { storage_key: fileNameOf(x.storage_key), original_name: `예제상사 자료 ${x.on_day}.tar.gz`, content_type: 'application/gzip' };
    if (!await sendStored(res, next, dir, file, log)) return notFound(req, res);
  });

  return r;
}
