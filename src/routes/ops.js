// 운영 화면 (62편): 매일 도는 백업의 상태만 보여 준다. 운영 담당이 아니면 없는 주소와 같은 404.
// 백업 파일을 받거나 지우는 길은 만들지 않는다. 폴더의 전체 경로도 보여 주지 않는다.
import express from 'express';
import { requireLogin } from '../auth.js';
import { LATE_HOURS, NOT_REMOVED, backupState } from '../backup-status.js';
import { canSeeOps } from '../policy.js';
import { layout, esc, fmtDate, fmtSize, notFound } from '../views.js';

const STATUS = {
  running: ['도는 중', 'amber'], ok: ['성공', ''], failed: ['실패', 'red'], skipped: ['건너뜀', 'gray'], cut: ['중간에 멈춤', 'red'],
};
const tag = (status) => `<span class="tag ${STATUS[status][1]}">${STATUS[status][0]}</span>`;

export function opsRoutes(pool, backupDir) {
  const r = express.Router();
  r.use('/ops', requireLogin, (req, res, next) => (canSeeOps(req.user) ? next() : notFound(req, res)));

  r.get('/ops/backups', async (req, res) => {
    const { last, late, failedSince, notRemoved, runs } = await backupState(pool, { outDir: backupDir });
    const began = (x) => `${fmtDate(x.started_at)}에 시작`;
    const why = (x) => (x.reason ? ` · ${esc(x.reason)}` : '');
    const box = (key, title, x, text) => `<dl class="fields" data-last="${key}"><dt>${title}</dt><dd>${x ? text(x) : '없음'}</dd></dl>`;
    const row = (x) => `<tr data-run="${x.id}" data-status="${x.status}"><td class="day">${fmtDate(x.started_at)}</td><td>${tag(x.status)}</td>
<td>${esc(x.reason ?? '')}</td><td class="num">${x.size_bytes === null ? '' : fmtSize(x.size_bytes)}</td></tr>`;
    res.send(layout(req, {
      title: '운영', active: 'ops',
      body: `<h1>매일 도는 백업</h1>
${late ? `<p class="error" data-late><b>어젯밤 백업이 없습니다.</b> 마지막 성공이 ${LATE_HOURS}시간 안에 없습니다.</p>` : ''}
${failedSince ? `<p class="error" data-failed-since>마지막 성공 뒤에 백업이 안 된 때가 있습니다: ${began(last.fail)} · ${last.fail.status === 'cut' ? STATUS.cut[0] : esc(last.fail.reason)}</p>` : ''}
${notRemoved ? `<p class="notice" data-not-removed>백업은 됐지만 ${NOT_REMOVED}. 까닭은 명령의 출력에 있습니다.</p>` : ''}
<div class="card lasts">
${box('try', '마지막 시도', last.try, (x) => `${began(x)} ${tag(x.status)}`)}
${box('ok', '마지막 성공', last.ok, (x) => (x.ended_at ? `${fmtDate(x.ended_at)}에 끝남` : began(x)))}
${box('fail', '마지막 실패', last.fail, (x) => `${began(x)} ${tag(x.status)}${why(x)}`)}
${box('restore', '마지막 복원 확인', last.restore, (x) => `${fmtDate(x.checked_at)} · ${esc(x.folder)}`)}
</div>
<h2>최근 ${runs.length}번</h2>
${runs.length ? `<table><thead><tr><th>시작한 때</th><th>결과</th><th>까닭</th><th class="num">크기</th></tr></thead><tbody>
${runs.map(row).join('\n')}
</tbody></table>` : '<div class="card"><p class="meta">표에 적힌 것이 없습니다.</p></div>'}
<div class="card"><h2>알아 둘 것</h2><ul>
<li><b>백업이 성공했다는 것과 되살릴 수 있다는 것은 다릅니다.</b> 마지막 복원 확인은 사람이 다른 DB 에 되살려 대조까지 마친 때입니다.</li>
<li>컴퓨터가 꺼져 있으면 백업도, 이 화면의 알림도 없습니다.</li>
<li>같은 컴퓨터에 둔 백업은 그 컴퓨터가 고장 나면 같이 없어집니다. 다른 곳에 옮기는 일은 이 앱이 하지 않습니다.</li>
<li>여기서는 상태만 봅니다. 백업 파일을 받거나 지울 수 없습니다.</li>
</ul></div>`,
    }));
  });
  return r;
}
