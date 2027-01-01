// 한 번에 찾기 화면 (54편). 찾는 칸은 모든 화면의 위쪽에 있는 것 하나다(views.js). 여기에는 결과와 '지난 파일까지 찾기' 가 있다.
// 무엇이 나오는지는 search.js 가 정한다. 결과의 링크는 원래 화면으로 가고, 그 화면이 권한을 다시 본다.
// 기록에는 찾았다는 것과 history 여부만 남긴다. 찾은 말과 건수는 넣지 않는다.
import express from 'express';
import { requireLogin } from '../auth.js';
import { record } from '../audit.js';
import { mark, search, snippet } from '../search.js';
import { layout, esc, fmtDate } from '../views.js';

const NOTES = `<ul class="meta">
<li>게시판 글의 제목과 본문, 자료실 문서의 제목·쓰임·파일 이름, 자주 묻는 질문과 지금 답에서 찾습니다. 결재 문서와 파일 안의 글은 찾지 않습니다.</li>
<li>띄어 쓴 말은 모두 들어 있는 것만 나옵니다.</li>
<li>찾은 말은 앱의 기록에는 남지 않지만, 주소에 들어가므로 이 브라우저의 방문 기록에는 남습니다.</li>
</ul>`;

const html = (parts) => parts.map((p) => (p.hit ? `<mark>${esc(p.text)}</mark>` : esc(p.text))).join('');

export function searchRoutes(pool) {
  const r = express.Router();

  r.get('/search', (req, res, next) => {
    res.set({ 'Cache-Control': 'private, no-store', 'Referrer-Policy': 'same-origin' });
    next();
  }, requireLogin, async (req, res) => {
    const q = typeof req.query.q === 'string' ? req.query.q : '';
    const history = req.query.history === '1';
    const { words, error, posts, docs, faqs } = await search(pool, req.user, q, { history });
    if (words.length) await record(pool, req, { action: 'search.run', detail: { history } });

    const section = (kind, title, found, row) => `<section class="card" data-kind="${kind}" data-total="${found.total}">
<h2>${title} <span class="count">${found.total}건</span></h2>
${found.rows.length ? `<ul class="hits">
${found.rows.map(row).join('\n')}
</ul>` : '<p class="meta">찾은 것이 없습니다.</p>'}
${found.total > found.rows.length ? '<p class="notice">더 있습니다. 말을 하나 더 적어 보세요.</p>' : ''}</section>`;

    const postRow = (p) => {
      const cut = snippet(p.body, words);
      return `<li data-hit="post-${p.id}"><a href="/posts/${p.id}">${html(mark(p.title, words))}</a>
${cut.length ? `<p>${html(cut)}</p>` : ''}
<p class="meta">${esc(p.board_name)} · ${esc(fmtDate(p.created_at))}</p></li>`;
    };
    // 지난 파일은 상세의 그 버전 줄로 간다.
    const docRow = (d) => `<li data-hit="doc-${d.id}${d.past ? `-v${d.version}` : ''}"><a href="/library/${d.id}${d.past ? `#v${d.version}` : ''}">${html(mark(d.title, words))}</a>
${d.past ? '<span class="tag amber">지난 파일</span>' : ''}${d.stopped ? ' <span class="tag gray">그만 쓴 문서</span>' : ''}
<p>${html(mark(d.purpose, words))}</p>
<p class="meta">자료실 · v${d.version} · 올릴 때 이름 ${html(mark(d.file_name, words))} · ${esc(fmtDate(d.created_at))}</p></li>`;

    const faqRow = (f) => {
      const cut = snippet(f.body, words);
      return `<li data-hit="faq-${f.id}"><a href="/faqs/${f.id}">${html(mark(f.question, words))}</a>
${cut.length ? `<p>${html(cut)}</p>` : ''}
<p class="meta">자주 묻는 답 · ${esc(f.from_on)}부터</p></li>`;
    };

    res.send(layout(req, {
      title: '찾기', find: q,
      body: `<h1>찾기</h1>
<div class="row"><label class="check"><input type="checkbox" name="history" value="1" form="find"${history ? ' checked' : ''}> 지난 파일까지 찾기</label>
<button class="btn ghost" form="find">다시 찾기</button></div>
<p class="meta">켜면 자료실의 지난 파일과 그만 쓴 문서도 나옵니다.</p>
${error ? `<p class="error" role="alert">${esc(error)}</p>` : ''}
${words.length ? section('post', '게시판', posts, postRow) + section('doc', '자료실', docs, docRow) + section('faq', '자주 묻는 답', faqs, faqRow) : ''}
${NOTES}`,
    }));
  });

  return r;
}
