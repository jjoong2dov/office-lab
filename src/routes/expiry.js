// 곧 만료 화면 (81편). 보는 것은 재직자 모두, 만료일을 적는 것은 재고 담당(canManageItems)만. 원가는 읽지도 보이지도 않는다.
// 순서는 DB 가 준 그대로다. 어디에 드는지는 expiry.js 의 expiryState 하나가 정한다. 거부된 저장(403)은 여기서 denied 로 남긴다.
import express from 'express';
import { requireLogin } from '../auth.js';
import { record } from '../audit.js';
import { readTx } from '../db.js';
import { ExpiryError, SOON_DAYS, daysLeft, listExpiry, setLotExpiry } from '../expiry.js';
import { canManageItems } from '../policy.js';
import { todayInSeoul } from '../stock.js';
import { layout, esc, csrfField, notFound } from '../views.js';

const num = (n) => n.toLocaleString('ko-KR');
const GROUPS = [
  ['over', '지난 것', '출하에서는 저절로 빠집니다. 버릴 때는 나감으로 적습니다. 나감은 지난 것부터 빠집니다.'],
  ['soon', `${SOON_DAYS}일 안`, '만료일 당일까지 보낼 수 있습니다.'],
  ['unknown', '만료일을 모르는 것', '만료일을 적을 때까지 출하에서 빠집니다. 상자에 적힌 날짜를 보고 적습니다.'],
  ['ok', `${SOON_DAYS}일 넘게 남은 것`, ''],
];

function leftText(l, today) {
  if (l.expires_on === null) return '';
  const days = daysLeft(l.expires_on, today);
  if (days === 0) return '오늘까지';
  return days < 0 ? `${num(-days)}일 지남` : `${num(days)}일 남음`;
}

export function expiryRoutes(pool) {
  const r = express.Router();
  r.use('/expiry', requireLogin);

  // failed 는 막힌 { lotId, value, error }. 적던 날짜를 그 칸에 돌려준다.
  async function page(req, failed = null) {
    const { lots, today } = await readTx(pool, async (db) => {
      const day = await todayInSeoul(db);
      return { today: day, lots: await listExpiry(db, day) };
    });
    const manage = canManageItems(req.user);
    const form = (l) => `<form class="row" method="post" action="/expiry/lots/${l.id}">${csrfField(req)}<input type="date" name="expires_on" value="${esc(failed?.lotId === l.id ? failed.value : '')}" required aria-label="묶음 ${l.id}의 만료일"><button class="btn ghost">만료일 적기</button></form>`;
    const when = (l) => (l.expires_on !== null ? `<b>${l.expires_on}</b><br><span class="meta">${leftText(l, today)}</span>` : manage ? form(l) : '<span class="tag amber">모름</span>');
    const row = (l) => `<tr id="lot-${l.id}" data-lot="${l.id}" data-expiry="${l.state}" data-left="${l.left_qty}"><td data-label="만료일">${when(l)}</td><td data-label="품목"><a href="/stock/${l.item_id}?warehouse=${l.warehouse_id}">${esc(l.name)}</a><div class="meta">${esc(l.code)}</div></td>
<td data-label="창고">${esc(l.warehouse)}</td><td class="num" data-label="남은 수량">${num(l.left_qty)}${esc(l.unit)}</td><td class="day" data-label="들어온 날">${l.in_on}</td><td data-label="묶음">${l.id}</td></tr>`;
    const section = ([state, title, about]) => {
      const mine = lots.filter((l) => l.state === state);
      if (mine.length === 0) return '';
      return `<h2>${title} <span class="meta">${num(mine.length)}묶음</span></h2>
${about ? `<p class="meta">${about}</p>` : ''}
<table class="cards"><thead><tr><th>만료일</th><th>품목</th><th>창고</th><th class="num">남은 수량</th><th>들어온 날</th><th>묶음</th></tr></thead><tbody>
${mine.map(row).join('\n')}
</tbody></table>`;
    };
    return layout(req, {
      title: '곧 만료', active: 'expiry',
      body: `<h1>곧 만료</h1>
<p class="notice">상자에 적힌 만료일을 사람이 보고 적은 것입니다. <b>써도 되는지, 먹어도 되는지는 앱이 정하지 않습니다.</b></p>
${failed ? `<p class="error" role="alert">${esc(failed.error)}</p>` : ''}
${lots.length ? GROUPS.map(section).join('\n') : '<div class="card"><p class="meta">만료일을 챙기는 품목의 남은 재고가 없습니다. 품목 화면의 고치기에서 켭니다.</p></div>'}
<p class="meta">적은 만료일은 고칠 수 없습니다. 잘못 적었으면 그 묶음을 나감으로 빼고 다시 들어옴으로 넣습니다. 나감은 만료일이 이른 묶음부터 빠지므로, 앞에 다른 묶음이 있으면 재고 화면에서 그 묶음의 들어옴 줄을 되돌리거나 발주 화면에서 입고를 취소합니다. 그러면 그 묶음에서 먼저 빠집니다.</p>`,
    });
  }

  r.get('/expiry', async (req, res) => { res.send(await page(req)); });

  r.post('/expiry/lots/:id', async (req, res) => {
    const { id } = req.params;
    const value = typeof req.body?.expires_on === 'string' ? req.body.expires_on : '';
    let lotId;
    try {
      lotId = await setLotExpiry(pool, { id, expiresOn: value, req });
    } catch (e) {
      if (!(e instanceof ExpiryError)) throw e;
      if (e.status === 404) return notFound(req, res);
      if (e.status === 403) await record(pool, req, { action: 'lot.expiry', resourceType: 'stock_lot', resourceId: id, result: 'denied' });
      return res.status(e.status).send(await page(req, { lotId: String(BigInt(id)), value, error: e.message }));
    }
    res.redirect(`/expiry#lot-${lotId}`);
  });

  return r;
}
