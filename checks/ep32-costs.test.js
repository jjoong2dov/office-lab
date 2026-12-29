// 32편 확인: 원가와 그것을 짐작할 수 있는 값이 화면·파일·정렬·안내 어디로도 새지 않는다.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startLab } from './helper.js';
import { ids, main, submitDoc } from './approvals-helper.js';
import { refs, day } from './orders-helper.js';

let lab, r, who;
before(async () => {
  lab = await startLab(); r = await refs(lab); who = {};
  for (const n of ['lee', 'seo', 'moon', 'choi', 'yoon', 'jung']) who[n] = await lab.as(n);
});
after(async () => { await lab.stop(); });

const COST = { 'PAPER-A4': 15200, 'PEN-BK': 310, 'FILE-CL': 420, 'TONER-01': 43700 };
const PRICE = { 'PAPER-A4': 21000, 'PEN-BK': 700, 'FILE-CL': 900, 'TONER-01': 61000 };
// 토큰(csrf, uuid)에 우연히 든 숫자는 빼고 본다
const plain = (t) => t.replace(/[0-9a-f]{8,}(-[0-9a-f]{4,}){0,4}/gi, '');
const has = (text, n) => new RegExp(`(?<![\\d,])(${n}|${n.toLocaleString('ko-KR')})(?![\\d,])`).test(plain(text));
const row = (html, code) => main(html).match(new RegExp(`<tr[^>]*data-price-item="${code}"[\\s\\S]*?</tr>`))?.[0];
const total = async (code) => (await lab.sql('SELECT coalesce(sum(qty), 0)::int AS n FROM stock_entries WHERE item_id = $1', [r.item[code]]))[0].n;
// 짐작할 수 있는 값까지: 원가, 이익, 이익률, 재고 금액
const secrets = async (code) => [COST[code], PRICE[code] - COST[code], (await total(code)) * COST[code]];
const rate = (code) => (((PRICE[code] - COST[code]) / PRICE[code]) * 100).toFixed(1);

test('핵심: 원가 담당에게는 다 보이고, 손으로 계산한 값과 같다', async () => {
  const html = (await who.yoon.get('/prices')).text;
  for (const code of Object.keys(COST)) {
    const tr = row(html, code);
    for (const n of [PRICE[code], ...await secrets(code)]) assert.ok(has(tr, n), `${code} ${n}`);
    assert.ok(tr.includes(rate(code)), `${code} ${rate(code)}`);
  }
  assert.equal(rate('TONER-01'), '28.4');
});

test('핵심: 영업팀·재고 담당·시스템 관리자의 화면과 파일에는 어느 값도 없다', async () => {
  for (const name of ['lee', 'seo', 'moon', 'choi']) {
    for (const path of ['/prices', '/prices.csv', ...Object.values(r.item).map((i) => `/items/${i}`), '/stock', '/items', ...(['lee', 'seo'].includes(name) ? ['/orders/new'] : [])]) {
      const res = await who[name].get(path);
      assert.equal(res.status, 200, `${name} ${path}`);
      for (const code of Object.keys(COST)) {
        for (const n of (await secrets(code)).filter((x) => x > 100)) assert.ok(!has(res.text, n), `${name} ${path} 에 ${code} 의 ${n}`);
        assert.ok(!res.text.includes(`${rate(code)}%`), `${name} ${path} 이익률`);
      }
      assert.doesNotMatch(res.text, /\*\*\*|margin|stock_value/, `${name} ${path}`);
    }
    assert.ok(has(row((await who[name].get('/prices')).text, 'TONER-01'), 61000));
  }
  for (const name of ['moon', 'choi']) assert.equal((await who[name].get('/orders/new')).status, 403, `${name} 는 주문을 넣지 않는다`);
});

test('핵심: 정렬로도 알아낼 수 없다', async () => {
  for (const s of ['cost', 'margin', 'stock_value']) {
    for (const p of ['/prices', '/prices.csv']) {
      assert.equal((await who.lee.get(`${p}?sort=${s}`)).status, 400, `${p} ${s}`);
      assert.equal((await who.yoon.get(`${p}?sort=${s}`)).status, 200);
    }
  }
  assert.equal((await who.lee.get('/prices?sort=price')).status, 200);
  assert.equal((await who.yoon.get('/prices?sort=없음')).status, 400);
});

test('정상: 내려받은 파일이 화면과 같은 열이고, 한글이 깨지지 않는다', async () => {
  const [a, b] = [await who.lee.get('/prices.csv'), await who.yoon.get('/prices.csv')];
  assert.deepEqual([...a.body.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
  const head = (x) => x.text.replace(/^\ufeff/, '').split(/\r?\n/)[0];
  assert.match(head(b), /원가/);
  assert.doesNotMatch(head(a), /원가|이익|재고 금액/);
  assert.match(head(a), /판매가/);
  await who.moon.get('/items');
  assert.equal((await who.moon.post('/items', { code: 'EVIL', name: '=1+1', unit: '개' })).status, 302);
  assert.match((await who.lee.get('/prices.csv')).text, /'=1\+1/);
});

test('핵심: 발주 단가는 원가다. 자기가 올린 결재 문서에서만 본다', async () => {
  const id = await ids(lab);
  const d = await submitDoc(who.lee, id.form.PO_REQ, { title: '토너 발주', field_item_code: 'TONER-01', field_partner: '다온종이', field_qty: '3', field_unit_price: '45678', field_reason: '부족' });
  assert.equal(d.status, 302);
  assert.ok(has((await who.lee.get(d.location)).text, 45678));
  const [po] = await lab.sql('SELECT id::int AS id, unit_price::int AS p FROM purchase_orders ORDER BY id LIMIT 1');
  for (const name of ['lee', 'moon', 'choi']) for (const p of ['/purchases', `/purchases/${po.id}`]) assert.ok(!has((await who[name].get(p)).text, po.p), `${name} ${p}`);
  assert.ok(has((await who.yoon.get(`/purchases/${po.id}`)).text, po.p));
});

test('핵심: 원가를 바꾸면 그날부터이고, 지난 줄은 남는다', async () => {
  const item = r.item['PEN-BK'];
  const set = async (n, what, f) => { await who[n].get('/prices'); return who[n].post(`/items/${item}/${what}`, f); };
  assert.equal((await set('yoon', 'costs', { cost: '333', on: await day(lab, 0), source: 'purchase' })).status, 302);
  assert.ok(has(row((await who.yoon.get('/prices')).text, 'PEN-BK'), 333));
  assert.equal((await set('yoon', 'costs', { cost: '999', on: await day(lab, 5), source: 'quote' })).status, 302);
  assert.ok(has(row((await who.yoon.get('/prices')).text, 'PEN-BK'), 333), '아직 시작하지 않은 원가');
  assert.equal((await set('yoon', 'costs', { cost: '334', on: await day(lab, 0), source: 'manual' })).status, 409);
  assert.equal((await set('yoon', 'costs', { cost: '334', on: await day(lab, -1), source: 'manual' })).status, 400);
  assert.equal((await lab.sql('SELECT count(*)::int AS n FROM item_costs WHERE item_id = $1', [item]))[0].n, 3);
  for (const n of ['lee', 'seo', 'moon', 'choi']) {
    const x = await set(n, 'costs', { cost: '1', on: await day(lab, 6), source: 'manual' });
    assert.equal(x.status, 403, n);
    assert.ok(!has(x.text, 333));
  }
  assert.equal((await set('lee', 'prices', { price: '750', on: await day(lab, 0) })).status, 302);
  assert.equal((await set('moon', 'prices', { price: '1', on: await day(lab, 1) })).status, 403);
  await assert.rejects(lab.sql('UPDATE item_costs SET cost = 1'));
});

test('권한: 개발팀은 가격표를 볼 수 없다', async () => {
  for (const p of ['/prices', '/prices.csv']) assert.equal((await who.jung.get(p)).status, 403, p);
});

test('기록: 금액을 남기지 않는다', async () => {
  const rows = await lab.sql(`SELECT action, detail FROM audit_events WHERE action IN ('cost.set', 'price.set', 'price.export')`);
  assert.equal(new Set(rows.map((x) => x.action)).size, 3);
  for (const x of rows) assert.doesNotMatch(JSON.stringify(x.detail), /333|999|750/, x.action);
  assert.ok(rows.some((x) => x.detail.with_cost === true) && rows.some((x) => x.detail.with_cost === false));
});
