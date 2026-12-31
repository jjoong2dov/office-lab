// 자료실 화면 (53편): 목록, 새 문서, 상세와 새 파일 올리기, 내려받기, 그만 쓰기. 볼 수 없는 문서는 없는 주소와 같은 404 다.
// 저장하는 규칙은 library.js 가, 파일을 받고 보내는 일은 file-store.js 가 한다.
// 기록: 바꾼 일은 library.js 가 남긴다. 거부와 내려받기는 여기서 남긴다.
import express from 'express';
import { requireLogin } from '../auth.js';
import { record } from '../audit.js';
import { FILE_MAX_BYTES, receiveFile, sendStored } from '../file-store.js';
import {
  LibraryError, NOTE_MAX, PURPOSE_MAX, TITLE_MAX, addFile, createDoc, downloadName, listDocs, loadDoc, resumeDoc, stopDoc,
} from '../library.js';
import { canManageLibraryDoc, canReadLibraryDoc } from '../policy.js';
import { layout, esc, fmtDate, fmtSize, csrfField, notFound } from '../views.js';

const NOTES = `<ul class="meta">
<li>파일을 잠그는 기능이 아닙니다. 내려받은 파일을 각자 고치는 것은 막지 못합니다.</li>
<li>올릴 때 고른 버전을 그대로 믿습니다. 파일이 정말 그 버전에서 나왔는지는 알지 못합니다.</li>
<li>이 자료실에 올린 파일만 압니다. 다른 곳에 더 새로운 파일이 있는지는 알지 못합니다.</li>
</ul>`;
const MAX_TEXT = `${FILE_MAX_BYTES / 1024 / 1024}MB 까지`;

// 요청에서 쓰는 칸만, 글자 하나인 것만 읽는다.
const pick = (from, names) => Object.fromEntries(names.map((k) => [k, typeof from?.[k] === 'string' ? from[k] : '']));
const placeTag = (d) => (d.department_id === null ? '<span class="tag gray">전 직원</span>' : `<span class="tag">${esc(d.department_name)}</span>`);
const errorLine = (error) => (error ? `<p class="error" role="alert">${esc(error)}</p>` : '');

export function libraryRoutes(pool, filesDir) {
  const r = express.Router();
  r.use('/library', requireLogin);

  r.get('/library', async (req, res) => {
    const stopped = req.query.stopped === '1';
    const all = await listDocs(pool, req.user);
    const docs = all.filter((d) => (d.stopped_at !== null) === stopped);
    const count = (want) => all.filter((d) => (d.stopped_at !== null) === want).length;
    const tab = (want, href, label) => `<a class="btn${want === stopped ? '' : ' ghost'}" href="${href}"${want === stopped ? ' aria-current="page"' : ''}>${label} ${count(want)}</a>`;
    const row = (d) => `<tr data-doc="${d.id}" data-version="${d.file.version}">
<td data-label="제목"><a href="/library/${d.id}">${esc(d.title)}</a></td>
<td data-label="쓰임">${esc(d.purpose)}</td>
<td data-label="볼 수 있는 곳">${placeTag(d)}</td>
<td data-label="마지막 고침">${esc(d.file.uploader_name)} <span class="meta">${esc(fmtDate(d.file.created_at))}</span></td>
<td data-label="${stopped ? '마지막 파일' : '지금 쓰는 파일'}"><a href="/library/${d.id}/files/current">v${d.file.version} 내려받기</a></td></tr>`;
    res.send(layout(req, {
      title: '자료실', active: 'library',
      body: `<div class="bar"><h1>자료실</h1><a class="btn" href="/library/new">새 문서</a></div>
<p class="lead">계속 고쳐 쓰는 문서를 한 곳에 둡니다. 문서마다 지금 쓰는 파일은 하나입니다.</p>
<div class="row tabs">${tab(false, '/library', '쓰는 문서')}${tab(true, '/library?stopped=1', '그만 쓴 문서')}</div>
${docs.length ? `<table class="cards"><thead><tr><th>제목</th><th>쓰임</th><th>볼 수 있는 곳</th><th>마지막으로 고친 사람과 날</th><th>${stopped ? '마지막 파일' : '지금 쓰는 파일'}</th></tr></thead><tbody>
${docs.map(row).join('\n')}
</tbody></table>` : `<div class="card"><p class="meta">${stopped ? '그만 쓴 문서가 없습니다.' : '아직 문서가 없습니다.'}</p></div>`}
${NOTES}`,
    }));
  });

  // ── 새 문서 ─────────────────────────────────
  const NEW_FIELDS = ['title', 'purpose', 'scope'];
  function newPage(req, res, status = 200, error = '') {
    const values = pick(req.body, NEW_FIELDS);
    const scope = (key, label) => `<label class="check"><input type="radio" name="scope" value="${key}"${values.scope === key ? ' checked' : ''} required> ${label}</label>`;
    res.status(status).send(layout(req, {
      title: '새 문서', active: 'library',
      body: `<p class="meta"><a href="/library">자료실</a></p>
<h1>새 문서</h1>
<form class="card" method="post" action="/library" enctype="multipart/form-data">
${csrfField(req)}
${errorLine(error)}${error ? '<p class="meta">파일은 다시 골라 주세요.</p>' : ''}
<label>제목 <input name="title" value="${esc(values.title)}" maxlength="${TITLE_MAX}" required></label>
<label>쓰임 <input name="purpose" value="${esc(values.purpose)}" maxlength="${PURPOSE_MAX}" required></label>
<fieldset class="level"><legend>볼 수 있는 곳</legend>${scope('mine', `내 부서 (${esc(req.user.departmentName)})`)}${scope('all', '전 직원')}</fieldset>
<label>파일 (${MAX_TEXT}) <input type="file" name="file" required></label>
<p class="meta">제목에 ‘최종’이나 날짜를 붙이지 않아도 됩니다. 버전은 앱이 붙입니다. 만든 뒤에는 제목·쓰임·볼 수 있는 곳을 고칠 수 없습니다. 만든 사람이 문서 담당자가 됩니다.</p>
<p class="meta">볼 수 있는 사람은 누구나 새 파일로 바꿀 수 있습니다.</p>
<div class="row"><button class="primary">만들기</button><a class="btn ghost" href="/library">그만두기</a></div>
</form>`,
    }));
  }

  r.get('/library/new', (req, res) => newPage(req, res));

  r.post('/library', receiveFile(filesDir, newPage), async (req, res) => {
    try {
      res.redirect(`/library/${await createDoc(pool, { file: req.file, values: pick(req.body, NEW_FIELDS), req })}`);
    } catch (e) {
      if (!(e instanceof LibraryError)) throw e;
      newPage(req, res, e.status, e.message);
    }
  });

  // ── 상세 ────────────────────────────────────
  // failed 는 방금 하지 못한 일 { kind: 'file'|'stop'|'resume', values, error, base }. base 는 옛 버전을 보고 고쳤을 때 고른 버전.
  function show(req, res, doc, status = 200, failed = null) {
    const [now, ...past] = doc.files;
    const owner = canManageLibraryDoc(req.user, doc);
    const stopped = doc.stopped_at !== null;
    const href = (f) => `/library/${doc.id}/files/${f.version}`;
    const who = (f) => `${esc(f.uploader_name)} · ${esc(fmtDate(f.created_at))}`;
    const valuesOf = (kind) => (failed?.kind === kind ? failed.values : {});

    // 고른 버전 뒤에 올라온 것들. 누가 언제 무엇을 고쳤는지.
    const since = failed?.base ? `<div class="card" data-since="${failed.base}"><h2>v${failed.base} 뒤에 바뀐 것</h2><ul class="own">
${doc.files.filter((f) => f.version > failed.base).map((f) => `<li><b>v${f.version}</b> ${esc(f.change_note)} <span class="meta">${who(f)}</span></li>`).join('\n')}
</ul><p><a class="btn" href="${href(now)}">지금 쓰는 파일(v${now.version}) 내려받기</a></p>
<p class="meta">올린 파일은 저장하지 않았습니다. 지금 쓰는 파일에 고친 것을 옮겨 적은 뒤 그 파일을 올려 주세요.</p></div>` : '';

    const v = valuesOf('file');
    // 옛 버전이라 거절됐으면 다시 직접 고르게 비워 둔다.
    const picked = failed?.base ? '' : v.base_version;
    const upload = `<section class="card"><h2>새 파일로 바꾸기</h2>
<form method="post" action="/library/${doc.id}/files" enctype="multipart/form-data">${csrfField(req)}
<label>어느 파일을 보고 고쳤나요 <select name="base_version" required><option value="">고르세요</option>
${doc.files.map((f) => `<option value="${f.version}"${String(f.version) === picked ? ' selected' : ''}>v${f.version}${f === now ? ' 지금 쓰는 파일' : ''}</option>`).join('\n')}
</select></label>
<p class="meta">내려받은 파일 이름 끝의 _v 숫자를 보고 고릅니다. 앱은 고른 것을 믿을 뿐, 파일이 정말 그 버전에서 나왔는지는 알지 못합니다.</p>
<label>무엇을 고쳤는지 <input name="change_note" value="${esc(v.change_note)}" maxlength="${NOTE_MAX}" required></label>
<label>파일 (${MAX_TEXT}) <input type="file" name="file" required></label>
<button class="primary">올리기</button></form></section>`;
    // 올리는 칸이 없어졌으면(그만 쓴 문서) 적던 글을 따로 돌려준다.
    const lost = stopped && v.change_note?.trim() ? `<div class="card"><p class="meta">저장되지 않은, 적던 글입니다.</p><p class="post-body">${esc(v.change_note)}</p></div>` : '';

    const manage = !owner ? '' : stopped
      ? `<section class="card"><h2>다시 쓰기</h2><form method="post" action="/library/${doc.id}/resume">${csrfField(req)}
<p class="meta">목록에 다시 나오고 새 파일을 올릴 수 있습니다. 그만 쓴 까닭은 지워집니다.</p><button class="primary">다시 쓰기</button></form></section>`
      : `<details class="card"${failed?.kind === 'stop' ? ' open' : ''}><summary>그만 쓰기</summary><form method="post" action="/library/${doc.id}/stop">${csrfField(req)}
<label>까닭 <input name="note" value="${esc(valuesOf('stop').note)}" maxlength="${NOTE_MAX}" required></label>
<p class="meta">목록에서 빠지고 새 파일을 올릴 수 없습니다. 파일은 지워지지 않고, 담당자가 다시 쓸 수 있습니다.</p><button class="danger">그만 쓰기</button></form></details>`;

    const pastRow = (f) => `<tr id="v${f.version}" data-file-version="${f.version}">
<td data-label="버전">v${f.version}</td>
<td data-label="고친 것">${esc(f.change_note)}</td>
<td data-label="올린 사람">${who(f)}</td>
<td data-label="올릴 때 이름">${esc(f.original_name)} <span class="meta">${fmtSize(f.size_bytes)}</span></td>
<td data-label="받기"><a href="${href(f)}">v${f.version} 내려받기</a></td></tr>`;

    res.status(status).send(layout(req, {
      title: doc.title, active: 'library',
      body: `<p class="meta"><a href="/library">자료실</a></p>
<h1>${esc(doc.title)}</h1>
<p class="lead">${esc(doc.purpose)}</p>
${errorLine(failed?.error)}${since}${lost}
${stopped ? `<p class="notice"><b>그만 쓴 문서</b>입니다 (${esc(fmtDate(doc.stopped_at))}). 까닭: ${esc(doc.stop_note)}</p>` : ''}
<section class="card current-file" data-current="${now.version}">
<h2>${stopped ? '마지막으로 쓰던 파일' : '지금 쓰는 파일'}</h2>
<p class="file-name">${esc(downloadName(doc.title, now))}</p>
<p>${esc(now.change_note)} <span class="meta">${who(now)} · ${fmtSize(now.size_bytes)} · 올릴 때 이름 ${esc(now.original_name)}</span></p>
<p><a class="btn" href="${href(now)}">v${now.version} 내려받기</a></p>
<p class="meta">${stopped ? '' : '이 자료실에 등록된 지금 쓰는 파일입니다. '}다른 곳에 더 새로운 파일이 있는지는 알지 못합니다.</p>
</section>
<div class="card"><dl class="fields">
<dt>볼 수 있는 곳</dt><dd>${placeTag(doc)}</dd>
<dt>문서 담당자</dt><dd>${esc(doc.owner_name)}${doc.owner_left ? ' <span class="tag gray">퇴사</span>' : ''}</dd>
</dl></div>
${stopped ? '' : upload}
<h2>지난 파일</h2>
${past.length ? `<p class="notice">아래는 지금 쓰는 파일이 아닙니다. 예전 내용을 확인할 때만 받으세요.</p>
<table class="cards"><thead><tr><th>버전</th><th>고친 것</th><th>올린 사람</th><th>올릴 때 이름</th><th>받기</th></tr></thead><tbody>
${past.map(pastRow).join('\n')}
</tbody></table>` : '<p class="meta">지난 파일이 없습니다.</p>'}
${manage}
${NOTES}`,
    }));
  }

  // 볼 수 있는 문서면 req.doc 에 둔다. 아니면 거부를 기록하고(없는 번호는 기록하지 않는다) 404. 올리는 파일은 이것을 지난 뒤에야 읽는다.
  const findDoc = (action) => async (req, res, next) => {
    const doc = await loadDoc(pool, req.params.id);
    if (canReadLibraryDoc(req.user, doc)) { req.doc = doc; return next(); }
    if (doc) await record(pool, req, { action, resourceType: 'library_doc', resourceId: doc.id, result: 'denied' });
    notFound(req, res);
  };

  r.get('/library/:id', findDoc('library.read'), (req, res) => show(req, res, req.doc));

  // 거절됐을 때. 그사이에 바뀌었을 수 있으므로 다시 읽어 지금 상태를 보여 준다.
  async function refuse(req, res, kind, values, e) {
    if (!(e instanceof LibraryError)) throw e;
    const denied = (action, detail) => record(pool, req, { action, resourceType: 'library_doc', resourceId: req.doc.id, result: 'denied', detail });
    if (e.conflict) await denied('library.conflict', e.conflict);
    if (e.status === 403) await denied(`library.${kind}`);
    show(req, res, await loadDoc(pool, req.params.id), e.status, { kind, values, error: e.message, base: e.conflict?.base });
  }

  const FILE_FIELDS = ['base_version', 'change_note'];
  r.post('/library/:id/files', findDoc('library.replace'),
    receiveFile(filesDir, (req, res, status, error) => show(req, res, req.doc, status, { kind: 'file', values: pick(req.body, FILE_FIELDS), error })),
    async (req, res) => {
      const values = pick(req.body, FILE_FIELDS);
      try {
        await addFile(pool, { docId: req.doc.id, file: req.file, values, req });
      } catch (e) { return refuse(req, res, 'file', values, e); }
      res.redirect(`/library/${req.doc.id}`);
    });

  // 내려받기. current 는 언제나 지금 쓰는 파일이다. 이름은 올린 사람이 붙인 것이 아니라 앱이 만든다.
  r.get('/library/:id/files/:version', findDoc('library.read'), async (req, res, next) => {
    const { doc } = req;
    const file = req.params.version === 'current' ? doc.files[0] : doc.files.find((f) => String(f.version) === req.params.version);
    if (!file) return notFound(req, res);
    const log = () => record(pool, req, { action: 'library.download', resourceType: 'library_doc', resourceId: doc.id, detail: { version: file.version } });
    if (!await sendStored(res, next, filesDir, { ...file, original_name: downloadName(doc.title, file) }, log)) return notFound(req, res);
  });

  for (const [kind, work] of [['stop', stopDoc], ['resume', resumeDoc]]) {
    r.post(`/library/:id/${kind}`, findDoc(`library.${kind}`), async (req, res) => {
      const values = pick(req.body, ['note']);
      try {
        await work(pool, { docId: req.doc.id, values, req });
      } catch (e) { return refuse(req, res, kind, values, e); }
      res.redirect(`/library/${req.doc.id}`);
    });
  }

  return r;
}
