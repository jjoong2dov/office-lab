// 출퇴근 화면: 오늘 찍기와 최근 기록. 늘 로그인한 사람 자신의 것만 읽고 쓴다 (다른 사람을 가리키는 주소가 없다).
import express from 'express';
import { requireLogin } from '../auth.js';
import {
  AttendanceError, CORRECTION_DAYS, KINDS, LIST_DAYS, attendanceOf, correctionFormId, punch,
} from '../attendance.js';
import { layout, esc, csrfField } from '../views.js';

const WEEKDAYS = '일월화수목금토';
const NOTICE = `<p class="notice">찍힌 시각과 승인된 정정만 보여 줍니다. 일한 시간을 계산하거나 지각을 판정하지 않습니다. 근무 시간과 수당은 법과 회사 규정을 확인해야 합니다.</p>`;

// 오늘 카드의 한쪽. 찍었으면 찍힌 시각을, 아니면 버튼을 보여 준다.
const punchBox = (req, kind, cell) => `<div><h2>${KINDS[kind]}</h2>
${cell.original !== null ? `<p class="punched" data-punched="${kind}">${esc(cell.original)}</p>`
    : `<form method="post" action="/attendance/punch">${csrfField(req)}<input type="hidden" name="kind" value="${kind}"><button class="primary">${KINDS[kind]} 찍기</button></form>`}</div>`;

// 표의 한 칸. 인정되는 값이 맨 앞이고, 정정됐으면 원래 값을 그 아래에 둔다.
function cellHtml(day, kind, { today, formId }) {
  const c = day[kind];
  const parts = [];
  if (c.corrected !== null) {
    parts.push(`<b>${esc(c.corrected)}</b> <span class="tag">정정됨</span>`,
      `<span class="meta">원래 ${esc(c.original ?? '기록 없음')}</span>`,
      `<span class="meta">승인 <a href="/approvals/${c.corrected_doc_id}">${esc(c.approved_by)}</a></span>`);
  } else if (c.original !== null) parts.push(`<b>${esc(c.original)}</b>`);
  else parts.push(`<span class="meta">${day.workOn < today ? '기록 없음' : '-'}</span>`);
  // 처리 중인 요청이 있으면 또 올릴 수 없으므로 정정 링크 대신 그 문서를 잇는다.
  if (c.pending_doc_id !== null) parts.push(`<a class="tag amber" href="/approvals/${c.pending_doc_id}">정정 요청 중</a>`);
  else if (day.canCorrect && formId) {
    parts.push(`<a href="/approvals/new?form=${formId}&amp;work_on=${day.workOn}&amp;kind=${kind}" aria-label="${day.workOn} ${KINDS[kind]} 정정">정정</a>`);
  }
  return `<td data-att="${kind}">${parts.join('<br>')}</td>`;
}

export function attendanceRoutes(pool) {
  const r = express.Router();
  r.use('/attendance', requireLogin);

  async function page(req, error = '') {
    const { today, now, days } = await attendanceOf(pool, req.user.id);
    const formId = await correctionFormId(pool);
    const row = (d) => `<tr data-work-on="${d.workOn}"><td class="day">${d.workOn} (${WEEKDAYS[d.weekday]})${d.workOn === today ? ' <span class="tag gray">오늘</span>' : ''}</td>
${cellHtml(d, 'in', { today, formId })}
${cellHtml(d, 'out', { today, formId })}</tr>`;
    return layout(req, {
      title: '출퇴근', active: 'attendance',
      body: `<div class="bar"><h1>출퇴근</h1>${formId ? `<a class="btn ghost" href="/approvals/new?form=${formId}">정정 요청</a>` : ''}</div>
${error ? `<p class="error">${esc(error)}</p>` : ''}
<div class="card"><p class="meta">오늘 ${today} (${WEEKDAYS[now.weekday]}) · 누른 순간의 서버 시각이 남고, 찍은 뒤에는 바꿀 수 없습니다.</p>
<div class="punches">${punchBox(req, 'in', now.in)}${punchBox(req, 'out', now.out)}</div></div>
<h2>최근 ${LIST_DAYS}일</h2>
<table><thead><tr><th>날짜</th><th>출근</th><th>퇴근</th></tr></thead><tbody>
${days.map(row).join('\n')}
</tbody></table>
<p class="meta">빠뜨렸거나 틀린 기록은 그날부터 ${CORRECTION_DAYS}일 안에 정정을 요청할 수 있습니다. 부서장이 승인하면 반영되고, 원래 기록은 그대로 남습니다. 기록이 없는 주말은 나오지 않습니다.</p>
${NOTICE}`,
    });
  }

  r.get('/attendance', async (req, res) => { res.send(await page(req)); });

  // 요청에서는 kind 만 읽는다. 시각이나 날짜가 들어 있어도 보지 않는다.
  r.post('/attendance/punch', async (req, res) => {
    try {
      await punch(pool, { userId: req.user.id, kind: req.body?.kind, req });
    } catch (e) {
      if (e instanceof AttendanceError) return res.status(400).send(await page(req, e.message));
      throw e;
    }
    res.redirect('/attendance');
  });

  return r;
}
