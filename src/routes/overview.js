// 한눈에 보기 화면: 칸 → 거래처 → 한 건. 칸마다 볼 수 있는 사람은 overview.js 의 can 이 정한다.
// 볼 수 없는 칸은 화면에도 없고 DB 에서도 읽지 않는다. 응답 순서: 404(없는 칸) → 403 → 400. 거부는 기록한다.
import express from 'express';
import { requireLogin } from '../auth.js';
import { record } from '../audit.js';
import { readTx } from '../db.js';
import { findPartner } from '../items.js';
import { CARDS, NO_PARTNER, byPartner, canSeeOverview, readCard, readMoment, sumAmounts, visibleCards } from '../overview.js';
import { layout, esc, fmtDate, notFound } from '../views.js';

const num = (n) => n.toLocaleString('ko-KR');
const won = (n) => `${num(n)}원`;
const missingTag = (text) => (text ? `<span class="tag amber">${esc(text)}</span>` : '');
const readAt = ({ at }) => `<p class="meta"><span data-read-at="${at.toISOString()}">${fmtDate(at)}</span>에 읽었습니다. 아래 금액은 모두 그 순간의 값입니다.</p>`;
const when = (card, { from, to }) => (card.kind === 'period' ? `${from}부터 ${to}까지 일어난 것` : `${to} 현재 남아 있는 것`);

export function overviewRoutes(pool) {
  const r = express.Router();
  r.use('/overview', requireLogin);

  async function refuse(req, res, message, detail = {}) {
    await record(pool, req, { action: 'overview.read', result: 'denied', detail });
    res.status(403).send(layout(req, {
      title: '할 수 없음', active: 'overview', body: `<div class="empty"><h1>할 수 없습니다</h1><p>${message}</p><p><a href="/">홈으로</a></p></div>`,
    }));
  }

  // ── 칸 ─────────────────────────────────────
  r.get('/overview', async (req, res) => {
    if (!canSeeOverview(req.user)) return refuse(req, res, '볼 수 있는 숫자가 없습니다.');
    const shown = visibleCards(req.user);
    const { moment, cards } = await readTx(pool, async (db) => {
      const now = await readMoment(db);
      const list = [];
      for (const card of shown) list.push({ ...card, ...await readCard(db, card, now) });   // 연결이 하나라 차례로 읽는다
      return { moment: now, cards: list };
    });
    const tile = (c) => `<a class="tile" data-card="${c.key}" data-amount="${c.total}" data-kind="${c.kind}" href="/overview/${c.key}"><b>${c.title}</b><strong>${won(c.total)}</strong><span class="meta">${c.tax} · ${c.about}</span>${missingTag(c.missingText)}</a>`;
    const part = (kind, title, days) => {
      const list = cards.filter((c) => c.kind === kind);
      return list.length === 0 ? '' : `<h2>${title} <span class="meta">${days}</span></h2>
<div class="tiles">
${list.map(tile).join('\n')}
</div>`;
    };
    // 볼 수 없는 칸의 이름은 안내에도 적지 않는다.
    const both = ['receivable', 'payable'].every((key) => shown.some((c) => c.key === key));
    const noNet = both ? ' 받을 돈에서 줄 돈을 뺀 값도 만들지 않습니다. 받을 날과 줄 날이 달라서 그 값으로 이번 주에 쓸 돈을 알 수 없습니다.' : '';
    return res.send(layout(req, {
      title: '한눈에 보기', active: 'overview',
      body: `<h1>한눈에 보기</h1>
${readAt(moment)}
<p class="notice">일어난 것과 남아 있는 것은 서로 더하거나 빼지 않습니다.${noNet} 통장 잔액은 이 앱이 모릅니다.</p>
${part('period', '이번 달에 일어난 것', `${moment.from}부터 ${moment.to}까지`)}
${part('asof', '오늘 남아 있는 것', `${moment.to} 현재`)}
<p class="meta">칸을 누르면 그 숫자를 만든 거래처와 한 건씩의 목록이 나옵니다.</p>`,
    }));
  });

  // ── 칸 하나 ───────────────────────────────────
  // ?partner= 의 거래처. 없는 거래처면 null.
  const partnerOf = async (db, asked) => (asked === NO_PARTNER.id ? NO_PARTNER : findPartner(db, asked));

  r.get('/overview/:key', async (req, res) => {
    const card = CARDS.find((c) => c.key === req.params.key);
    if (!card) return notFound(req, res);
    if (!card.can(req.user)) return refuse(req, res, '이 숫자를 볼 수 있는 사람이 아닙니다.', { card: card.key });

    const asked = req.query.partner;
    const { moment, rows, missingText, partner } = await readTx(pool, async (db) => {
      const now = await readMoment(db);
      return { moment: now, partner: asked === undefined ? null : await partnerOf(db, asked), ...await readCard(db, card, now) };
    });
    const wrong = asked !== undefined && !partner;
    const list = partner ? rows.filter((x) => x.partner_id === partner.id) : rows;
    const total = sumAmounts(list);
    const partnerRow = (p) => `<tr data-partner="${p.id}" data-amount="${p.amount}"><td data-label="거래처"><a href="/overview/${card.key}?partner=${p.id}">${esc(p.name)}</a></td><td class="num" data-label="건수">${num(p.count)}건</td><td class="num" data-label="금액"><b>${won(p.amount)}</b></td></tr>`;
    const itemRow = (x) => `<tr data-item data-amount="${x.amount}"><td class="day" data-label="${card.on}">${x.on}</td><td class="reason" data-label="무엇"><a href="${x.link}">${esc(x.label)}</a></td><td class="num" data-label="금액"><b>${won(x.amount)}</b></td></tr>`;
    const table = (head, lines) => `<table class="cards"><thead><tr>${head}<th class="num">금액</th></tr></thead><tbody>
${lines.join('\n')}
</tbody></table>`;
    let content = '<div class="card"><p class="meta">해당하는 것이 없습니다.</p></div>';
    if (list.length > 0) {
      content = partner ? table(`<th>${card.on}</th><th>무엇</th>`, list.map(itemRow))
        : table('<th>거래처</th><th class="num">건수</th>', byPartner(list).map(partnerRow));
    }
    const up = partner ? ` · <a href="/overview/${card.key}">${card.title}</a>` : '';
    // 빠진 것은 거래처로 나누지 않으므로 칸 전체의 목록에서만 알린다.
    return res.status(wrong ? 400 : 200).send(layout(req, {
      title: card.title, active: 'overview',
      body: `<p class="meta"><a href="/overview">한눈에 보기</a>${up}</p>
<h1>${card.title}${partner ? ` · ${esc(partner.name)}` : ''}</h1>
${readAt(moment)}
${wrong ? '<p class="error" role="alert">없는 거래처입니다. 아래는 모든 거래처입니다.</p>' : ''}
<section class="card"><p class="total"><strong data-total="${total}">${won(total)}</strong></p>
<p class="meta">${when(card, moment)} · ${card.tax} · ${card.about}</p>${partner ? '' : missingTag(missingText)}</section>
${content}`,
    }));
  });

  return r;
}
