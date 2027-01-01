// 맡길 때 볼 한 장 (100편): 일마다 어디서 하는지, 지금 상태, 적어 둔 글, 해 본 것을 한 화면에 그린다.
// 준비됐는지는 handbook.js 의 isReady 가, 누가 여는지는 policy.js 의 canSeeHandbook 이 정한다. 멈추기, 백업, 되돌리기는 여기서 하지 않는다.
import crypto from 'node:crypto';
import express from 'express';
import { requireLogin } from '../auth.js';
import { record } from '../audit.js';
import { LATE_HOURS } from '../backup-status.js';
import { BODY_MAX, MEMO_MAX, READY_TEXT, isItem, loadHandbook, writeNote, writeTry } from '../handbook.js';
import { isKey } from '../orders.js';
import { canSeeHandbook, canSeeOps } from '../policy.js';
import { TaskError } from '../tasks.js';
import { layout, esc, csrfField, fmtDate, notFound } from '../views.js';

const pick = (from, names) => Object.fromEntries(names.map((k) => [k, typeof from?.[k] === 'string' ? from[k] : '']));
const hidden = (name, value) => `<input type="hidden" name="${name}" value="${esc(value)}" autocomplete="off">`;
const keyField = (back) => hidden('submit_key', back && !back.fresh && isKey(back.values.submit_key) ? back.values.submit_key : crypto.randomUUID());

// ── 지금 상태 ─────────────────────────────────
const didWhat = (x) => `${fmtDate(x.at)}에 ${esc(x.version)} ${x.action === 'release' ? '올림' : '(으)로 되돌림'}`;
const STATE = {
  start: ({ version }) => `떠 있는 버전 <b>${esc(version)}</b>`,
  pause: ({ paused }) => (paused ? `<span class="tag amber">멈춤</span> ${fmtDate(paused.paused_at)}부터 · ${esc(paused.reason)}` : '<span class="tag">열림</span>'),
  backup: ({ last, late, failedSince }) => `마지막 성공: ${last.ok ? fmtDate(last.ok.ended_at ?? last.ok.started_at) : '없음'}${late ? ` <span class="tag red">${LATE_HOURS}시간 안에 성공 없음</span>` : ''}${
    failedSince ? ' <span class="tag red">그 뒤에 안 된 때가 있음</span>' : ''}<br>마지막 복원 확인: ${last.restore ? fmtDate(last.restore.checked_at) : '없음'}`,
  error: ({ count }) => `아직 <b>새 오류</b>인 것 ${count}건`,
  rollback: ({ done, failed }) => `${done ? didWhat(done) : '올리거나 되돌린 적 없음'}${
    failed ? `<br><span class="tag red">안 됨</span> ${fmtDate(failed.at)}에 ${esc(failed.version)} ${failed.action === 'release' ? '올리기' : '되돌리기'}` : ''}`,
};
const stateOf = (x) => (x.state === null ? '<span class="tag red">읽지 못함</span>' : STATE[x.key](x.state));

const NOTES = {
  backup: '<p class="notice">백업이 성공했다는 것과 되살릴 수 있다는 것은 다릅니다. 마지막 복원 확인은 사람이 다른 DB 에 되살려 대조까지 마친 때입니다.</p>',
};
const PRACTICE = '<p class="notice">쓰고 있는 시스템이 아니라, 연습용으로 따로 둔 곳에서 해 보세요.</p>';

const RESULTS = { ok: '<span class="tag">됨</span>', stuck: '<span class="tag red">막힘</span>' };
const tryText = (t) => `${RESULTS[t.result]} <b>${esc(t.actor)} ${esc(t.actor_title)}</b> <span class="meta">${fmtDate(t.created_at)} · 버전 ${esc(t.app_version)}</span>${t.memo ? `<br>${esc(t.memo)}` : ''}`;
const byline = (n) => `<p class="meta">${n.version}차 · ${esc(n.author)} ${esc(n.author_title)} · ${fmtDate(n.created_at)}</p>`;

export function handbookRoutes(pool, backupDir) {
  const r = express.Router();
  r.use('/handbook', requireLogin, (req, res, next) => { res.set('Cache-Control', 'private, no-store'); next(); });

  // failed 는 방금 저장하지 못한 것 { kind, item, values, status, error, fresh }. 적던 글을 돌려준다.
  async function page(req, failed = null) {
    const items = await loadHandbook(pool, { backupDir });
    const ready = items.filter((x) => x.ready).length;
    const ops = canSeeOps(req.user);
    const where = (w) => {
      const opens = w.code.startsWith('/') && (!w.opsOnly || ops);
      return `${opens ? `<a href="${w.code}"><code>${w.code}</code></a>` : `<code>${esc(w.code)}</code>`} ${esc(w.text)}${w.opsOnly ? ' <b>(운영 담당만 열 수 있음)</b>' : ''}`;
    };
    const backOf = (kind, x) => (failed?.kind === kind && failed.item === x.key ? failed : null);

    const noteForm = (x) => {
      const back = backOf('note', x);
      return `<details${back ? ' open' : ''}><summary>${x.note ? '글 고치기' : '글 적기'}</summary><form method="post" action="/handbook/${x.key}/notes">${csrfField(req)}${hidden('based_on', x.note?.version ?? 0)}${keyField(back)}
<label>적어 둘 글 <small>(${BODY_MAX.toLocaleString('ko-KR')}자까지. 줄바꿈 그대로 나옵니다)</small> <textarea name="body" maxlength="${BODY_MAX}" required>
${esc(back ? back.values.body : x.note?.body)}</textarea></label>
<p class="meta">비밀번호, 접속 주소, 열쇠 파일의 내용은 적지 마세요. 어디에 있고 누구에게 물어보는지만 적습니다.${x.note ? ' 앞 글은 지워지지 않고 접혀서 남고, 해 본 것은 새 글로 다시 셉니다.' : ''}</p>
<button class="primary">저장</button></form></details>`;
    };
    const tryForm = (x) => {
      const back = backOf('try', x);
      if (!x.note) return back?.values.memo ? `<p class="meta">저장되지 않은, 적던 것입니다.</p><p class="post-body">${esc(back.values.memo)}</p>` : '';
      // 글이 바뀌어 못 적은 것이면 됐는지는 비워 둔다. 지금 글로 다시 해 본 다음 고른다.
      const chosen = back && back.status !== 409 ? back.values.result : '';
      const choice = (value, text) => `<label class="check"><input type="radio" name="result" value="${value}"${chosen === value ? ' checked' : ''} required> ${text}</label>`;
      return `<details${back ? ' open' : ''}><summary>해 봄 적기</summary><form method="post" action="/handbook/${x.key}/tries">${csrfField(req)}${hidden('note_id', x.note.id)}${keyField(back)}
<p class="meta">위의 지금 글(${x.note.version}차)을 보고 실제로 해 본 것만 적습니다. 적은 것은 고치거나 지울 수 없습니다.</p>
${choice('ok', '됐다')}
${choice('stuck', '막혔다')}
<label>어디서 막혔는지 <small>(${MEMO_MAX}자까지. 막혔으면 꼭 적습니다. 비밀번호와 접속 주소는 적지 마세요)</small> <input name="memo" value="${esc(back?.values.memo)}" maxlength="${MEMO_MAX}" autocomplete="off"></label>
<button class="primary">적기</button></form></details>`;
    };
    const oldNote = (n) => `<details data-old-note="${n.version}"><summary>앞 글 ${n.version}차</summary>${byline(n)}<p class="post-body">${esc(n.body)}</p>
${n.tries.length ? `<p class="meta">이 글로 해 본 것</p><ul class="own">${n.tries.map((t) => `<li>${tryText(t)}</li>`).join('\n')}</ul>` : ''}</details>`;

    const section = (x) => `<section class="card" id="item-${x.key}" data-item="${x.key}" data-ready="${x.ready ? 1 : 0}" data-tries="${x.tries.length}">
<h2>${esc(x.label)} ${x.ready ? '<span class="tag">준비됨</span>' : '<span class="tag gray">아직</span>'}</h2>
${backOf('note', x) || backOf('try', x) ? `<p class="error">${esc(failed.error)}</p>` : ''}
<dl class="fields"><dt>어디서</dt><dd>${x.where.map(where).join('<br>')}</dd>
<dt>지금 상태</dt><dd data-state>${stateOf(x)}</dd></dl>
${NOTES[x.key] ?? ''}
<h3>적어 둔 글</h3>
${x.note ? `<p class="post-body">${esc(x.note.body)}</p>${byline(x.note)}` : '<p class="meta">적어 둔 글이 없습니다.</p>'}
${noteForm(x)}
<h3>해 본 것</h3>
${x.practice ? PRACTICE : ''}
${x.tries.length ? `<ul class="own">${x.tries.map((t) => `<li data-try="${t.result}">${tryText(t)}</li>`).join('\n')}</ul>` : `<p class="meta">${x.note ? '지금 글로 해 본 사람이 없습니다.' : '글을 먼저 적어야 해 봄을 적을 수 있습니다.'}</p>`}
${tryForm(x)}
${x.old.map(oldNote).join('\n')}</section>`;

    const wrong = failed && items.find((x) => x.key === failed.item);
    return layout(req, {
      title: '맡길 때 볼 한 장', active: 'handbook',
      body: `<h1>맡길 때 볼 한 장</h1>
${wrong ? `<p class="error" role="alert"><a href="#item-${wrong.key}">${esc(wrong.label)}</a>: ${esc(failed.error)}</p>` : ''}
<p data-ready="${ready}" data-total="${items.length}">넘겨줄 준비가 된 일: ${items.length}가지 가운데 <b>${ready}</b></p>
<p class="meta">${READY_TEXT} 이 ${items.length}가지에 대한 표시일 뿐, 시스템 전체를 문제없이 맡을 수 있다는 뜻은 아닙니다.</p>
<p class="notice">비밀번호, 접속 주소, 열쇠 파일의 내용은 적지 마세요. 어디에 있고 누구에게 물어보는지만 적습니다.</p>
<p class="meta">지금 상태는 이 화면을 열 때 읽은 것입니다. 여기서 멈추기, 백업, 되돌리기를 실행하지는 않습니다.</p>
${items.map(section).join('\n')}`,
    });
  }

  r.get('/handbook', async (req, res) => {
    if (!canSeeHandbook(req.user)) return notFound(req, res);
    res.send(await page(req));
  });

  const save = (path, kind, fields, write) => r.post(`/handbook/:item/${path}`, async (req, res) => {
    const { item } = req.params;
    if (!isItem(item)) return notFound(req, res);
    const denied = async () => {
      await record(pool, req, { action: `handbook.${kind}`, resourceType: `handbook_${kind}`, result: 'denied', detail: { item } });
      notFound(req, res);
    };
    if (!canSeeHandbook(req.user)) return denied();
    const values = pick(req.body, fields);
    try {
      await write(pool, { item, values, req });
    } catch (e) {
      if (!(e instanceof TaskError)) throw e;
      if (e.status === 404) return denied();   // 누르는 사이에 역할을 거두었다
      return res.status(e.status).send(await page(req, { kind, item, values, status: e.status, error: e.message, fresh: e.fresh }));
    }
    res.redirect('/handbook');
  });
  save('notes', 'note', ['based_on', 'body', 'submit_key'], writeNote);
  save('tries', 'try', ['note_id', 'result', 'memo', 'submit_key'], writeTry);

  return r;
}
