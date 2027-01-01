// 앱의 마지막 오류 처리와 그 화면 (64편). 오류의 원문, 파일 이름, 표 이름은 화면에 내지 않는다.
// 여기서 또 오류가 나면 express 가 원문을 화면에 내므로, 화면을 그리다 실패해도 답이 나가게 한다.
import { ClosedMonthError } from './db.js';
import { reportError } from './errors.js';
import { layout, esc, fmtDate } from './views.js';

const READS = ['GET', 'HEAD', 'OPTIONS'];

// 주소나 본문을 읽을 수 없어 express 가 거절한 것(400, 413 등). 앱의 고장이 아니라 번호를 만들지 않는다.
const refusedByExpress = (err) => err?.status >= 400 && err.status < 500 && (err.expose === true || err instanceof URIError);

// 보내려던 파일의 머리글이 남아 있으면 오류 화면이 파일로 내려받아진다.
const FILE_HEADERS = ['Content-Type', 'Content-Length', 'Content-Disposition', 'Content-Encoding', 'ETag', 'Last-Modified'];

function send(req, res, status, title, inner) {
  const body = `<div class="empty"><h1>${title}</h1>${inner}<p><a href="/">홈으로</a></p></div>`;
  let html;
  try {
    // 메뉴의 숫자를 읽기 전에 난 오류면 로그인하지 않은 틀로 그린다. layout 이 숫자를 쓰기 때문이다.
    html = layout({ user: req.counts ? req.user : null, counts: req.counts, csrf: req.csrf, paused: req.paused, featuresOff: req.featuresOff }, { title, body });
  } catch (e) {
    console.error('오류 화면의 틀을 그리지 못했습니다.', e);
    html = `<!doctype html><html lang="ko"><meta charset="utf-8"><title>${title}</title><body>${body}</body></html>`;
  }
  for (const name of FILE_HEADERS) res.removeHeader(name);
  res.set('Cache-Control', 'no-store').status(status).send(html);
}

export function lastErrorHandler(pool) {
  return async (err, req, res, next) => {   // eslint-disable-line no-unused-vars
    if (!res.headersSent) {
      // 경로가 잊고 받지 않은 마감 오류. 500 이 되지 않게 여기서도 받는다.
      if (err instanceof ClosedMonthError || err?.code === 'MC001') return send(req, res, 409, '적을 수 없습니다', `<p>${new ClosedMonthError().message}</p>`);
      if (refusedByExpress(err)) {
        return send(req, res, err.status, err.status === 413 ? '보낸 내용이 너무 큽니다' : '요청을 읽을 수 없습니다', '<p>처리하지 않았습니다.</p>');
      }
      // 다 보내기 전에 브라우저가 끊었다. 볼 사람도 고칠 것도 없다. end 는 저장의 잠금을 놓게 한다 (63편).
      if (!req.complete && (req.aborted || req.destroyed)) return res.end();
    }
    const { code, saved, at } = await reportError(pool, req, err);
    if (res.headersSent) {   // 이미 보내기 시작한 답은 바꿀 수 없다. 끊어야 받는 쪽이 덜 받은 것을 안다
      if (!res.writableEnded) {
        res.destroy();
        res.end();
      }
      return undefined;
    }
    return send(req, res, 500, '오류가 났습니다', `<p>오류 번호 <b data-error-code>${code}</b></p>
<p>${esc(fmtDate(at))}</p>
<p>${saved ? '이 번호를 운영 담당에게 알려 주세요.' : '이 번호는 저장하지 못했습니다. 지금 시각과 하던 일을 알려 주세요.'}</p>
${READS.includes(req.method) ? '' : '<p class="notice">저장됐는지 확실하지 않습니다. 목록에서 먼저 확인하고 다시 눌러 주세요.</p>\n'}`);
  };
}
