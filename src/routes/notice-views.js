// 공지 확인의 화면 조각 (50편). 글 상세(boards.js) 안에 들어가는 것과 담당자의 확인 현황.
// 확인한 사람의 수와 이름은 peoplePage 에만 있다. 글 상세에는 보는 사람 자기 상태만 넣는다.
import { BODY_MAX, CHANGE_MAX } from '../notices.js';
import { canManageNotice, canOpenNotice } from '../policy.js';
import { esc, csrfField, fmtDate } from '../views.js';

const MEANING = '‘확인했음’을 누른 기록입니다. 읽거나 이해했는지를 판단하는 자료가 아닙니다. 확인 여부와 시각은 본인과 이 공지의 담당자만 봅니다.';
const WHO = '확인받기를 켠 때 이 게시판을 볼 수 있던 재직자가 확인 대상입니다. 나중에 입사하거나 옮겨 온 사람은 저절로 들어오지 않습니다.';

const changeItem = (v) => `<li data-change="${v.version}">${esc(v.what_changed)} <span class="meta">${esc(fmtDate(v.created_at))}</span></li>`;
const changeList = (list) => `<ul class="changes">${list.map(changeItem).join('')}</ul>`;

// 아직 공지가 아닌 글에서 글쓴이에게만 보이는 단추
export const openForm = (req, post) => (canOpenNotice(req.user, post) ? `<form class="card" method="post" action="/posts/${post.id}/notice">
${csrfField(req)}
<h2>확인받기</h2>
<p class="hint">${WHO} 한 번 켜면 끄지 못합니다.</p>
<div class="row"><button class="primary">확인받기 켜기</button></div>
</form>` : '');

// 본문을 포함한 공지 칸.
//   ack    { message, seen }: 옛 화면에서 누른 확인. seen 버전 뒤로 바뀐 점을 보여 준다
//   revise { message, values, stale(그사이 새 버전이 올라왔나) }: 저장하지 못한 고치기. 쓰던 내용을 그대로 되돌려 준다
export function noticeSection(req, notice, { ack = null, revise = null } = {}) {
  const { latest, mine, versions } = notice;
  const url = `/posts/${notice.post_id}/notice`;
  const since = (n) => versions.filter((v) => v.version > n);
  const again = mine === 'waiting' && notice.acked_version !== null;
  const top = [];
  if (ack) top.push(`<div class="error" role="alert"><p>${esc(ack.message)}</p>${changeList(since(Math.min(ack.seen, notice.acked_version ?? ack.seen)))}</div>`);
  else if (again) top.push(`<div class="notice"><p><b>전에 확인하셨지만 내용이 바뀌었습니다</b></p>${changeList(since(notice.acked_version))}</div>`);
  else if (latest.version > 1) top.push(`<div class="notice"><p><b>가장 최근에 바뀐 점</b></p>${changeList([latest])}</div>`);

  const state = {
    waiting: `<form method="post" action="${url}/ack">${csrfField(req)}<input type="hidden" name="version" value="${latest.version}">
<button class="primary">확인했음</button></form>`,
    acked: `<p class="ok">확인했습니다. <span class="meta">${esc(fmtDate(notice.acked_at))}</span></p>`,
    none: canManageNotice(req.user, notice) ? `<div class="row"><a class="btn ghost" href="${url}/people">누가 확인했는지 보기</a></div>`
      : '<p class="meta">이 공지의 확인 대상이 아닙니다. 확인받기를 켠 때의 사람만 대상입니다.</p>',
  }[mine];
  const old = versions.slice(0, -1).reverse();
  return `<section data-notice="${notice.post_id}" data-version="${latest.version}" data-mine="${mine}">
${top.join('\n')}
<div class="card post-body">${esc(latest.body)}</div>
<div class="card">${state}
<p class="hint">${MEANING}</p></div>
${old.length === 0 ? '' : `<details class="card"><summary>지난 내용</summary>
${old.map((v) => `<h2>${v.version}번째 내용 <span class="meta">${esc(fmtDate(v.created_at))}</span></h2>
${v.what_changed === null ? '' : `<p class="meta">바뀐 점: ${esc(v.what_changed)}</p>`}
<div class="post-body">${esc(v.body)}</div>`).join('\n')}
</details>`}
${canManageNotice(req.user, notice) ? reviseForm(req, notice, revise) : ''}
</section>`;
}

function reviseForm(req, notice, failed) {
  // 409 뒤에는 지금 내용을 위에 보여 주었으므로, 다시 저장하면 지금 버전에서 고친 것이 된다.
  const v = failed ? { ...failed.values, version: failed.stale ? notice.latest.version : failed.values.version } : { body: notice.latest.body, what_changed: '', again: false, version: notice.latest.version };
  return `<details class="card" id="revise"${failed ? ' open' : ''}><summary>내용 고치기</summary>
<form method="post" action="/posts/${notice.post_id}/notice/revise">
${csrfField(req)}<input type="hidden" name="version" value="${esc(v.version)}">
${failed ? `<p class="error" role="alert">${esc(failed.message)}</p>` : ''}
<label>본문 <textarea name="body" maxlength="${BODY_MAX}" required>${esc(v.body)}</textarea></label>
<label>무엇이 바뀌었는지 (한 줄) <input name="what_changed" value="${esc(v.what_changed)}" maxlength="${CHANGE_MAX}" required></label>
<label class="check"><input type="checkbox" name="again" value="1"${v.again ? ' checked' : ''}> 다시 확인받기</label>
<p class="hint">고르면 이미 확인한 사람도 모두 처음부터 다시 확인합니다. 고르지 않으면 앞서 한 확인이 그대로 유효합니다. 앞 내용은 ‘지난 내용’에 남고, 제목은 고칠 수 없습니다.</p>
<div class="row"><button class="primary">새 내용으로 올리기</button></div>
</form></details>`;
}

// 담당자의 확인 현황. 아직인 사람이 있는 부서가 먼저, 부서 안에서도 아직인 사람이 먼저다. 빠진 사람은 맨 아래에 모은다.
// 이름 순서다. 확인한 시각으로 줄 세우지 않는다.
export function peopleBody(post, people) {
  const of = (state) => people.filter((p) => p.state === state);
  const [waiting, acked, gone] = [of('waiting'), of('acked'), of('gone')];
  const groups = [...Map.groupBy([...waiting, ...acked], (p) => p.department_name)].map(([name, list]) => ({ name, list }));   // 아직인 사람부터 넣으므로 그 부서가 앞에 온다
  if (gone.length > 0) groups.push({ name: '대상에서 빠짐', list: gone });
  const tag = {
    waiting: () => '<span class="tag amber">아직</span>',
    acked: () => '<span class="tag">확인함</span>',
    gone: (p) => `<span class="tag gray">대상에서 빠짐</span> <span class="meta">${p.employed ? '이제 이 게시판을 볼 수 없음' : '퇴사'}</span>`,
  };
  const row = (p) => `<tr data-person="${p.user_id}" data-state="${p.state}"><td data-label="이름">${esc(p.display_name)} ${esc(p.title)}</td><td data-label="상태">${tag[p.state](p)}</td>
<td data-label="마지막 확인">${p.acked_version === null ? '<span class="meta">없음</span>' : `${esc(fmtDate(p.acked_at))} <span class="meta">${p.acked_version}번째 내용</span>`}</td></tr>`;
  return `<p class="meta"><a href="/posts/${post.id}">← 글로 돌아가기</a></p>
<h1>확인 현황</h1>
<p class="lead">${esc(post.title)}</p>
<div class="card" data-people="${people.length}" data-acked="${acked.length}" data-waiting="${waiting.length}">
<p class="total">아직 <strong>${waiting.length}</strong>명</p>
<p>처음 대상 ${people.length}명 · 확인함 ${acked.length}명 · 대상에서 빠짐 ${gone.length}명</p>
<p class="hint">${MEANING}</p><p class="hint">${WHO}</p></div>
<table class="cards"><thead><tr><th>이름</th><th>상태</th><th>마지막 확인</th></tr></thead>
${groups.map((g) => `<tbody><tr class="group"><th colspan="3" scope="rowgroup">${esc(g.name)}</th></tr>
${g.list.map(row).join('\n')}</tbody>`).join('\n') || '<tbody><tr><td colspan="3">확인받을 사람이 없습니다.</td></tr></tbody>'}
</table>`;
}
