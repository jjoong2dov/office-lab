// 49편 확인: 명세서는 본인만 보고, 로그인할 수 없는 사람까지 전달을 챙긴다.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startLab } from './helper.js';
import { main, ids } from './approvals-helper.js';

let lab, id, M, choi, yoon, lee, kim, moon;
const row = async (sql, p) => (await lab.sql(sql, p))[0];
const post = async (who, path, f = {}) => { await who.get('/'); return who.post(path, f); };
const slipId = async (u, m = M) => (await row(`SELECT s.id::int AS id FROM pay_slips s JOIN pay_runs r ON r.id = s.run_id WHERE r.status = 'confirmed' AND r.month = ($1 || '-01')::date AND s.user_id = $2`, [m, id[u]])).id;
const board = async (who = choi) => { const text = (await who.get(`/payroll/${M}/delivery`)).text;
  return { text: main(text), total: Number(text.match(/data-total="(\d+)"/)?.[1]), todo: Number(text.match(/data-todo="(\d+)"/)?.[1]),
    list: [...text.matchAll(/<tr[^>]*data-slip="(\d+)"[^>]*data-status="(\w+)"[^>]*data-opened="(\d)"/g)].map((m) => [Number(m[1]), m[2], m[3]]) }; };
const MONEY = /\d{1,3},\d{3}원|2470000|2600000/;
const deliver = (n, f) => post(choi, `/payroll/slips/${n}/delivery`, { status: 'delivered', method: 'post', on_day: `${M}-28`, note: '', ...f });

before(async () => {
  lab = await startLab(); id = await ids(lab);
  M = (await row(`SELECT to_char(date_trunc('month', (now() AT TIME ZONE 'Asia/Seoul')::date) - interval '1 day', 'YYYY-MM') AS m`)).m;
  const s = await import('../scripts/sample-pay.js'), p = await import('../scripts/sample-payslips.js');
  await s.fillPay(lab.pool, M); await s.fillPreviousRun(lab.pool, M); await p.fillPayslips(lab.pool, M); await p.fillPayslips(lab.pool, M);
  [choi, yoon, lee, kim, moon] = await Promise.all(['choi', 'yoon', 'lee', 'kim', 'moon'].map((u) => lab.as(u)));
});
after(async () => { await lab.stop(); });

test('경계: 제공하기 전에는 본인에게도 없다', async () => {
  assert.equal((await lee.get(`/payslips/${await slipId('lee')}`)).status, 404); assert.doesNotMatch(main((await lee.get('/payslips')).text), /data-slip/);
  assert.equal((await post(lee, `/payroll/${M}/provide`)).status, 403); assert.equal((await post(yoon, `/payroll/${M}/provide`)).status, 403);
});

test('핵심: 제공하면 로그인할 수 없는 퇴사자는 챙길 것으로 남는다. 두 번 눌러도 한 번이다', async () => {
  const two = await lab.as('choi'); await Promise.all([choi.get('/'), two.get('/')]);
  const res = await Promise.all([choi, two].map((w) => w.post(`/payroll/${M}/provide`))); assert.ok(res.some((r) => r.status === 302)); assert.ok(res.every((r) => [302, 409].includes(r.status)));
  const b = await board(); assert.equal(b.total, 10); assert.equal(b.todo, 1); assert.deepEqual(b.list[0], [await slipId('han'), 'needed', '0']); assert.equal(b.list.filter((x) => x[1] === 'provided').length, 9);
  assert.equal((await lab.sql('SELECT 1 FROM pay_slip_deliveries')).length, 10); assert.doesNotMatch(b.text, MONEY); assert.doesNotMatch(b.text, /example\.com|나래로/);
});

test('핵심: 본인만 보고, 남의 주소는 없는 주소와 같다', async () => {
  const n = await slipId('lee'); const res = await lee.get(`/payslips/${n}`); assert.equal(res.status, 200); assert.match(res.headers.get('cache-control') || '', /no-store/);
  const t = main(res.text); for (const w of ['이도윤', '2,600,000', '2,470,000', '4%', '학습용 급여명세서']) assert.ok(t.includes(w), w); assert.match(t, /S\d{4}/);
  const strip = (x) => x.replace(/value="[^"]*"/g, ''); const no = await kim.get('/payslips/999999'); const other = await kim.get(`/payslips/${n}`);
  assert.equal(other.status, 404); assert.equal(strip(other.text), strip(no.text)); assert.equal((await moon.get(`/payslips/${n}`)).status, 404);
});

test('정상: 처음 연 때는 한 번만 남고, 목록과 첫 화면에는 금액이 없다', async () => {
  const n = await slipId('lee'); await lee.get(`/payslips/${n}`);
  assert.equal((await lab.sql('SELECT 1 FROM pay_slip_views WHERE slip_id = $1 AND viewer_id = $2', [n, id.lee])).length, 1);
  assert.ok((await board()).list.some((x) => x[0] === n && x[1] === 'provided' && x[2] === '1'));
  const list = main((await lee.get('/payslips')).text); assert.match(list, /data-opened="1"/); assert.doesNotMatch(list, MONEY); assert.doesNotMatch(main((await lee.get('/')).text), /2,470,000/);
});

test('핵심: 담당자는 까닭을 적어야 열고, 열 때마다 남고, 본인이 그 기록을 본다', async () => {
  const n = await slipId('lee'); const page = await choi.get(`/payslips/${n}`); assert.equal(page.status, 200); assert.doesNotMatch(main(page.text), MONEY);
  assert.equal((await post(choi, `/payslips/${n}/open`, { reason: ' ' })).status, 400);
  const open = await post(choi, `/payslips/${n}/open`, { reason: '공제 문의 답변' }); assert.equal(open.status, 200); assert.match(open.text, /2,470,000/);
  assert.doesNotMatch(main((await choi.get(`/payslips/${n}`)).text), MONEY);
  const mine = main((await lee.get(`/payslips/${n}`)).text); assert.match(mine, /최지우/); assert.match(mine, /공제 문의 답변/);
  assert.equal((await post(kim, `/payslips/${n}/open`, { reason: '궁금' })).status, 404); await assert.rejects(lab.sql('DELETE FROM pay_slip_views'));
});

test('정상: 퇴사자에게는 다른 방법으로 전달하고, 반송되면 다시 챙길 것이 된다', async () => {
  const n = await slipId('han'); assert.equal((await deliver(n, { on_day: '2999-01-01' })).status, 400); assert.equal((await deliver(n, { method: 'pigeon' })).status, 400);
  assert.equal((await deliver(n, {})).status, 302); assert.equal((await board()).todo, 0);
  assert.equal((await deliver(n, { status: 'failed', note: '반송됨' })).status, 302); assert.equal((await board()).todo, 1);
  assert.equal((await deliver(n, { method: 'paper' })).status, 302); assert.equal((await board()).todo, 0);
  assert.equal((await lab.sql('SELECT 1 FROM pay_slip_deliveries WHERE slip_id = $1', [n])).length, 4); await assert.rejects(lab.sql('UPDATE pay_slip_deliveries SET note = $1', ['x']));
});

test('핵심: 명세서는 확정한 때의 값이다. 정정은 아래에 따로 나온다', async () => {
  const n = await slipId('kim'); await kim.get(`/payslips/${n}`);
  await lab.sql(`UPDATE users SET title = '부장', display_name = '김바다' WHERE id = $1`, [id.kim]);
  assert.equal((await post(choi, `/payroll/${M}/${id.kim}/corrections`, { label: '빠진 식대', amount: '12000', reason: '확인' })).status, 302);
  const t = main((await kim.get(`/payslips/${n}`)).text); assert.match(t, /김하늘/); assert.match(t, /대리/); assert.doesNotMatch(t, /부장/); assert.match(t, /빠진 식대/); assert.match(t, /12,000/);
});

test('기록: 까닭과 금액은 남지 않는다', async () => {
  const all = JSON.stringify(await lab.sql(`SELECT action, detail FROM audit_events WHERE action LIKE 'payslip.%'`));
  for (const a of ['provide', 'open', 'delivery']) assert.ok(all.includes(`payslip.${a}`), a); assert.doesNotMatch(all, /공제 문의|2470000|반송/);
});
