// 남은 업무 넘기기 화면 (56편). 볼 수 없는 사람에게는 없는 주소와 같은 404 다.
// 부서장과 인사 담당에게도 제목·상대·끝날 날·상태만 보인다. 상세로 가는 링크는 본인에게만 있다.
// 기록: 넘긴 일은 tasks.js 의 addEvent 가 남긴다. 볼 수 없는 사람의 시도는 여기서 handover.read 의 denied 로 남긴다.
import express from 'express';
import { requireLogin } from '../auth.js';
import { record } from '../audit.js';
import { MOVED_DAYS, canSeeHandover, findPerson, handOver, listHandover, listPassedOn } from '../handover.js';
import { NOTE_MAX, TaskError, assigneeChoices } from '../tasks.js';
import { layout, esc, fmtDate, csrfField, notFound } from '../views.js';
import { STATUS, dayText, leftTag, leftText } from './tasks.js';

const textOf = (v) => (typeof v === 'string' ? v : '');
const listOf = (v) => (v === undefined ? [] : [v].flat().map(textOf));

const NOTES = `<ul class="meta">
<li>여기서 넘기는 것은 업무 요청뿐입니다. 결재는 결재 맡기기와 멈춘 결재 넘기기로 넘깁니다. 게시판 글, 자료실의 담당자, 회의실 예약은 넘기지 않습니다.</li>
<li>요청을 맡는다고 게시판이나 자료실을 볼 권한이 생기지 않습니다. 필요한 자료는 새 담당자가 볼 수 있는 곳에 두고 전할 말에 적어 주세요.</li>
<li>본인은 언제나 넘길 수 있습니다. 퇴사했거나, 부서를 옮기는 발령이 예정됐거나, 반영된 지 ${MOVED_DAYS}일 안이면 부서장과 인사 담당도 넘길 수 있습니다. 그들에게는 제목·상대·끝날 날·상태만 보입니다.</li>
<li>안 넘긴 일이나 안 돌려준 비품이 있어도 퇴사 처리와 발령은 막히지 않습니다.</li>
</ul>`;

const LOAN_STATUS = { out: '쓰는 중', returning: '반납 확인 중' };

export function handoverRoutes(pool) {
  const r = express.Router();
  // 다른 사람의 남은 일이 들어 있다. 로그아웃한 뒤 브라우저나 중간 서버에 남지 않게 한다.
  r.use('/handover', requireLogin, (req, res, next) => { res.set('Cache-Control', 'private, no-store'); next(); });

  // 누구의 것인가. 적지 않았으면 본인이다. 볼 수 없으면 거부를 기록하고(없는 사람은 기록하지 않는다) 404 로 답한 뒤 null.
  async function findTarget(req, res, raw) {
    const person = await findPerson(pool, raw === undefined ? req.user.id : raw);
    if (person && await canSeeHandover(pool, req.user, person.user_id)) return person;
    if (person) await record(pool, req, { action: 'handover.read', resourceType: 'user', resourceId: person.user_id, result: 'denied' });
    notFound(req, res);
    return null;
  }

  // failed 는 방금 넘기지 못한 것 { ids, to, note, error, problems }
  async function page(req, person, failed = null) {
    const isMe = Number(person.user_id) === req.user.id;
    const [{ assigned, asked, department, loans }, people, passed] = await Promise.all([
      listHandover(pool, person.user_id), assigneeChoices(pool, person.user_id), isMe ? listPassedOn(pool, person.user_id) : []]);
    const colleagues = people.filter((p) => Number(p.department_id) === Number(department.id));
    const open = [...assigned, ...asked];
    const chosen = new Set(failed?.ids);
    // 적던 것은 고른 요청이 있는 칸에 돌려준다. 고른 것이 하나도 남아 있지 않으면 모든 칸에 돌려준다.
    const anyLeft = open.some((t) => chosen.has(String(t.id)));

    const row = (t) => `<tr data-task="${t.id}" data-side="${t.side}">
<td data-label="고르기"><input type="checkbox" name="task_ids" value="${t.id}" aria-label="${t.id}번 고르기"${chosen.has(String(t.id)) ? ' checked' : ''}></td>
<td data-label="번호">${t.id}</td>
<td data-label="제목">${isMe ? `<a href="/tasks/${t.id}">${esc(t.title)}</a>` : esc(t.title)}</td>
<td data-label="상대">${esc(t.other_name)}${leftTag(t.other_left)}</td>
<td data-label="끝날 날" class="day">${dayText(t.due)}${leftText(t)}</td>
<td data-label="상태">${STATUS[t.status]}</td></tr>`;

    const block = ({ title, help, tasks, takers, otherName }) => {
      if (tasks.length === 0) return `<div class="card"><h2>${title} 0</h2><p class="meta">남은 것이 없습니다.</p></div>`;
      const keep = failed && (!anyLeft || tasks.some((t) => chosen.has(String(t.id)))) ? failed : { to: '', note: '' };
      return `<form class="card" method="post" action="/handover">${csrfField(req)}<input type="hidden" name="user" value="${person.user_id}">
<h2>${title} ${tasks.length}</h2>
<p class="meta">${help}</p>
<table class="cards"><thead><tr><th></th><th>번호</th><th>제목</th><th>${otherName}</th><th>끝날 날</th><th>상태</th></tr></thead><tbody>
${tasks.map(row).join('\n')}
</tbody></table>
<label>새 담당자 <select name="to" required><option value="">고르세요</option>
${takers.map((p) => `<option value="${p.id}"${String(p.id) === keep.to ? ' selected' : ''}>${esc(p.display_name)} ${esc(p.title)} (${esc(p.department_name)})</option>`).join('\n')}
</select></label>
${takers.length === 0 ? '<p class="notice">받을 수 있는 동료가 없습니다.</p>' : ''}
<label>전할 말 <small>(이 요청의 두 사람이 봅니다. 고른 요청 모두에 똑같이 남습니다)</small> <textarea class="short" name="note" maxlength="${NOTE_MAX}" required>
${esc(keep.note)}</textarea></label>
<p class="meta">누르면 바로 넘어갑니다. 상태와 끝날 날은 그대로입니다. 고른 것 가운데 하나라도 안 되면 모두 넘어가지 않습니다.</p>
<button class="primary">고른 것 넘기기</button></form>`;
    };

    const error = !failed ? '' : `<div class="error" role="alert"><p>${esc(failed.error)}</p>${failed.problems.length === 0 ? '' : `<ul>${failed.problems.map((p) => `<li>${esc(p)}</li>`).join('')}</ul>`}</div>`;
    const lost = failed && open.length === 0 && failed.note.trim() !== ''
      ? `<div class="card"><p class="meta">저장되지 않은, 적던 글입니다.</p><p class="post-body">${esc(failed.note)}</p></div>` : '';

    return layout(req, {
      title: '남은 일 넘기기', active: 'tasks',
      body: `<p class="meta"><a href="/tasks">업무 요청</a></p>
<h1>${isMe ? '' : `${esc(person.display_name)}${leftTag(person.has_left)} · `}남은 일 넘기기</h1>
<p class="lead">안 끝난 업무 요청을 새 담당자에게 넘깁니다.${isMe ? '' : ' 본문과 주고받은 말은 보이지 않습니다.'}</p>
${error}${lost}
<section data-open="${open.length}">
${block({
    title: '맡은 일', tasks: assigned, takers: people, otherName: '부탁한 사람',
    help: '새 담당자는 이 요청의 처음부터의 이력을 봅니다. 지금 담당자는 넘긴 때까지의 이력만 볼 수 있고 처리할 수는 없습니다. 부탁한 사람에게는 새 소식으로 보입니다.',
  })}
${block({
    title: '부탁한 일', tasks: asked, takers: colleagues, otherName: '맡은 사람',
    help: `답할 사람이 없어지지 않게 ${esc(department.name)} 동료에게 넘깁니다. 넘긴 사람은 그 요청을 더 볼 수 없습니다. ${isMe ? '필요 없어진 부탁은 업무 요청 화면에서 취소합니다.' : '여기서 취소할 수는 없습니다. 취소는 부탁한 본인이 업무 요청 화면에서 합니다.'}`,
  })}
</section>
<section class="card" data-assets="${loans.length}"><h2>아직 돌려주지 않은 비품 ${loans.length}</h2>
${loans.length === 0 ? '<p class="meta">없습니다.</p>' : `<ul>${loans.map((l) => `<li><a href="/assets/${l.asset_id}">${esc(l.code)} ${esc(l.name)}</a> <span class="meta">돌려줄 날 ${l.due_on} · ${LOAN_STATUS[l.status]}</span></li>`).join('')}</ul>`}
<p class="meta">보기만 합니다. 반납은 비품 화면에서 합니다. 담당이 받기 전(반납 확인 중)이면 아직 돌아온 것이 아닙니다.</p></section>
${passed.length === 0 ? '' : `<section class="card"><h2>전에 맡았던 일</h2><ul>${passed.map((t) => `<li><a href="/tasks/${t.id}">${esc(t.title)}</a> <span class="meta">${esc(fmtDate(t.passed_at))} 에 넘어감</span></li>`).join('')}</ul></section>`}
${NOTES}`,
    });
  }

  r.get('/handover', async (req, res) => {
    const person = await findTarget(req, res, req.query.user);
    if (person) res.send(await page(req, person));
  });

  r.post('/handover', async (req, res) => {
    const person = await findTarget(req, res, req.body?.user);
    if (!person) return;
    const ids = listOf(req.body?.task_ids);
    const to = textOf(req.body?.to);
    const note = textOf(req.body?.note);
    try {
      await handOver(pool, { viewer: req.user, userId: person.user_id, taskIds: ids, toUserId: to, note, req });
    } catch (e) {
      if (!(e instanceof TaskError)) throw e;
      if (e.status === 404) return notFound(req, res);
      return res.status(e.status).send(await page(req, person, { ids, to, note, error: e.message, problems: e.problems ?? [] }));
    }
    res.redirect(Number(person.user_id) === req.user.id ? '/handover' : `/handover?user=${person.user_id}`);
  });

  return r;
}
