// 쓰는 업무 (98편): 꺼진 업무의 주소를 닫는 것과, 시스템 관리자가 켜고 끄는 화면.
import express from 'express';
import { requireLogin } from '../auth.js';
import { record } from '../audit.js';
import { FEATURES, FeatureOffError, REASON_MAX, canTurnOff, findFeature, isOff, listFeatures, readOff, turnFeature } from '../features.js';
import { canManageUsers } from '../policy.js';
import { TaskError } from '../tasks.js';
import { layout, esc, csrfField, fmtDate, notFound } from '../views.js';

const FIELDS = ['rev', 'state', 'reason'];
const pick = (from) => Object.fromEntries(FIELDS.map((k) => [k, typeof from?.[k] === 'string' ? from[k] : '']));
const STATES = { on: '켜짐', off: '꺼짐' };

// ── 닫힌 주소 ─────────────────────────────────
// 사용자를 읽은 바로 다음. 꺼진 업무(req.featuresOff)를 읽고, 그 업무의 주소로 왔으면 req.closedFeature 에 이름을 적어 둔다.
// 주소를 맞춰 보는 것은 express 에 맡긴다. 큰 글자나 끝의 / 처럼 원래 경로가 받아 주는 모양이면 여기서도 똑같이 걸린다.
export function readFeatures(pool) {
  const r = express.Router();
  r.use(async (req, res, next) => {
    if (req.user) req.featuresOff = await readOff(pool);   // 읽지 못하면 열어 두지 않고 오류로 끝낸다
    next();
  });
  for (const f of FEATURES) {
    r.use(f.path, (req, res, next) => {
      if (isOff(req.featuresOff, f.key)) req.closedFeature = f.key;
      next();
    });
  }
  return r;
}

// 닫힌 주소로 온 요청은 check 를 건너뛴다. 로그인한 것만 보고 404 라서다. 아래의 closedGate 가 반드시 끝내므로 저장까지 가지 않는다.
export const unlessClosed = (check) => (req, res, next) => (req.closedFeature ? next() : check(req, res, next));

// 까닭과 누가 껐는지는 여기에 적지 않는다.
function closedPage(req, res, key) {
  res.status(404).set('Cache-Control', 'private, no-store').send(layout(req, {
    title: '지금 쓰지 않는 업무',
    body: `<div class="empty"><h1>찾을 수 없습니다</h1><p data-feature-off="${key}">지금 쓰지 않는 업무입니다</p><p><a href="/">홈으로</a></p></div>`,
  }));
}

// 메뉴의 숫자를 읽은 다음(화면의 틀이 숫자를 쓴다), 모든 경로보다 먼저.
export const closedGate = (req, res, next) => (req.closedFeature ? closedPage(req, res, req.closedFeature) : next());

// 위를 지난 뒤, 저장하기 직전에 꺼진 것. 주소가 닫힌 것과 똑같이 답한다.
export function closedError(err, req, res, next) {
  if (!(err instanceof FeatureOffError) || res.headersSent) return next(err);
  req.featuresOff.add(err.key);
  closedPage(req, res, err.key);
}

// ── 켜고 끄는 화면 ─────────────────────────────
export function featureRoutes(pool) {
  const r = express.Router();

  // 할 수 없는 사람이 바꾸려 한 것은 denied 로 남긴다 (있는 이름일 때만).
  r.use('/admin/features', requireLogin, async (req, res, next) => {
    if (canManageUsers(req.user)) return next();
    const key = req.path.replace(/^\/|\/$/g, '');
    const { state } = pick(req.body);
    if (req.method === 'POST' && findFeature(key) && Object.hasOwn(STATES, state)) {
      await record(pool, req, { action: `feature.${state}`, resourceType: 'feature', result: 'denied', detail: { key } });
    }
    notFound(req, res);
  });

  const form = (req, f, kept) => {
    const off = f.state === 'on';   // 누르면 끄는 것인가
    return `<form method="post" action="/admin/features/${f.key}">${csrfField(req)}<input type="hidden" name="rev" value="${f.rev}" autocomplete="off"><input type="hidden" name="state" value="${off ? 'off' : 'on'}">
<label>${off ? '끄는 까닭' : '켜는 까닭 <small>(안 적어도 됩니다)</small>'} <input name="reason" value="${esc(kept)}" maxlength="${REASON_MAX}"${off ? ' required' : ''}></label>
<button class="${off ? 'danger' : 'primary'}" aria-label="${f.label} ${off ? '끄기' : '켜기'}">${off ? '끄기' : '켜기'}</button></form>`;
  };

  function changed(f) {
    if (f.changed_at === null) return '<span class="meta">바꾼 적 없음</span>';
    return `${fmtDate(f.changed_at)} ${esc(f.changed_name)}${f.reason === null ? '' : `<div>까닭: ${esc(f.reason)}</div>`}`;
  }

  // failed 는 방금 하지 못한 것 { key, reason, error }. 적던 까닭을 그 줄에 돌려준다.
  async function page(req, failed = null) {
    const { features, events } = await listFeatures(pool);
    const row = (f) => `<tr data-feature="${f.key}" data-state="${f.state}" data-left="${f.left}">
<td data-label="업무"><b>${f.label}</b></td>
<td data-label="상태"><span class="tag${f.state === 'on' ? '' : ' gray'}">${STATES[f.state]}</span></td>
<td data-label="남은 일">남은 일 ${f.left}건<div class="meta">${f.what}</div>${canTurnOff(f.left) ? '' : '<p class="notice">남은 일을 끝내면 끌 수 있습니다</p>'}</td>
<td data-label="바꾼 것">${changed(f)}</td>
<td data-label="바꾸기">${form(req, f, failed?.key === f.key ? failed.reason : '')}</td></tr>`;
    const event = (e) => `<tr><td data-label="때">${fmtDate(e.created_at)}</td><td data-label="업무">${findFeature(e.key)?.label ?? esc(e.key)}</td>
<td data-label="한 일">${e.kind === 'on' ? '켬' : '끔'}</td><td data-label="누가">${esc(e.actor)}</td><td data-label="까닭">${e.reason === null ? '<span class="meta">안 적음</span>' : esc(e.reason)}</td></tr>`;
    return layout(req, {
      title: '쓰는 업무', active: 'admin',
      body: `<p class="meta"><a href="/admin/users">직원 목록</a></p>
<h1>쓰는 업무</h1>
<p class="lead">안 쓰는 업무를 끄면 메뉴, 주소, 저장, 홈의 할 일이 모두에게 함께 닫힙니다. <b>자료는 지우지 않습니다.</b> 다시 켜면 그대로 보입니다.</p>
${failed ? `<p class="error" role="alert">${esc(findFeature(failed.key).label)}: ${esc(failed.error)}</p>` : ''}
<table class="lines cards"><thead><tr><th>업무</th><th>상태</th><th>남은 일</th><th>마지막으로 바꾼 것</th><th>바꾸기</th></tr></thead><tbody>
${features.map(row).join('\n')}
</tbody></table>
<p class="meta">끌 수 있는 것은 이 ${FEATURES.length}가지뿐입니다. 결재, 직원, 재고처럼 다른 업무와 이어지는 것은 끌 수 없습니다. 누가 무엇을 볼 수 있는지는 켜져 있을 때의 규칙 그대로입니다.</p>
<h2>켜고 끈 이력</h2>
${events.length ? `<table class="cards"><thead><tr><th>때</th><th>업무</th><th>한 일</th><th>누가</th><th>까닭</th></tr></thead><tbody>
${events.map(event).join('\n')}
</tbody></table>` : '<div class="card"><p class="meta">아직 켜거나 끈 적이 없습니다.</p></div>'}`,
    });
  }

  r.get('/admin/features', async (req, res) => { res.set('Cache-Control', 'private, no-store').send(await page(req)); });

  r.post('/admin/features/:key', async (req, res) => {
    const { key } = req.params;
    const values = pick(req.body);
    try {
      await turnFeature(pool, { key, values, req });
    } catch (e) {
      if (!(e instanceof TaskError)) throw e;
      if (e.status === 404) return notFound(req, res);
      return res.status(e.status).send(await page(req, { key, reason: values.reason, error: e.message }));
    }
    res.redirect('/admin/features');
  });

  return r;
}
