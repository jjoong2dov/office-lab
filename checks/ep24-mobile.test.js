// 24편 확인: 휴대폰 너비의 모양은 눈으로 보고, 여기서는 서버가 지켜야 할 것을 본다.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { startLab } from './helper.js';
import { ids, submitDoc, act, doc, docId, line, main } from './approvals-helper.js';
import { safeNext } from '../src/safe-next.js';

let lab, id;
before(async () => { lab = await startLab(); id = await ids(lab); });
after(async () => { await lab.stop(); });

const send = (who, names, extra = {}) => submitDoc(who, null, { title: '긴 문서', approver_ids: line(id, ...names), ...extra });
const raw = (path, body) => fetch(lab.base + path, { method: body ? 'POST' : 'GET', redirect: 'manual', ...(body ? { body: new URLSearchParams(body) } : {}) });

test('핵심: 로그인이 끊긴 채 반려를 누르면 처리되지 않고, 적던 이유를 돌려준다', async () => {
  const lee = await lab.as('lee');
  const r = await send(lee, ['seo']);
  const res = await raw(`${r.location}/reject`, { note: '금액이 <지난번>과 다릅니다', step: '1', _csrf: 'x' });
  const html = await res.text();
  assert.equal(res.status, 401);
  assert.match(html, /아직 처리되지 않았습니다/);
  assert.match(html, /금액이 &lt;지난번&gt;과 다릅니다/);
  assert.ok(html.includes(`name="next" value="${r.location}"`));
  assert.equal((await doc(lab, docId(r.location))).status, 'in_progress');
  const ok = await raw('/login', { username: 'seo', password: 'pass1234', next: r.location });
  assert.equal(ok.status, 302);
  assert.equal(ok.headers.get('location'), r.location);
  assert.equal((await doc(lab, docId(r.location))).status, 'in_progress', '로그인만으로 처리되지 않는다');
});

test('핵심: 돌아갈 주소는 우리 사이트의 경로만 받는다', async () => {
  assert.equal(safeNext('/approvals/12'), '/approvals/12');
  assert.equal(safeNext('/leave?on=2027-02-04'), '/leave?on=2027-02-04');
  for (const bad of ['//evil.example', '/\\evil.example', 'https://evil.example', 'javascript:alert(1)', '', undefined, ['/a'], '/a\nb', '/\t/evil.example', '/login', '/login?next=/a', '/logout', `/${'a'.repeat(2000)}`, 'approvals/1']) {
    assert.equal(safeNext(bad), '/', String(bad).slice(0, 30));
  }
  const res = await raw('/login', { username: 'seo', password: 'pass1234', next: '//evil.example' });
  assert.equal(res.headers.get('location'), '/');
});

test('정상: 로그인하지 않고 문서를 열면, 로그인한 뒤 그 문서로 간다. 못 보는 사람이면 404 다', async () => {
  const lee = await lab.as('lee');
  const r = await send(lee, ['seo']);
  const res = await raw(r.location);
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('location'), `/login?next=${encodeURIComponent(r.location)}`);
  assert.ok((await (await raw(res.headers.get('location'))).text()).includes(`value="${r.location}"`));
  assert.equal((await (await lab.as('kim')).get(r.location)).status, 404);
  const wrong = await raw('/login', { username: 'seo', password: '틀림', next: r.location });
  assert.equal(wrong.status, 401);
  assert.ok((await wrong.text()).includes(`value="${r.location}"`), '비밀번호를 틀려도 돌아갈 곳은 남는다');
});

test('정상: 목록에는 승인 단추가 없고, 문서에서는 본문 다음에 승인이 나온다', async () => {
  const [lee, seo] = [await lab.as('lee'), await lab.as('seo')];
  const r = await send(lee, ['seo'], { body: '문단\n\n'.repeat(80) + '마지막 문단입니다' });
  assert.doesNotMatch(main((await seo.get('/approvals')).text), /\/approve"/);
  const html = main((await seo.get(r.location)).text);
  assert.ok(html.indexOf('마지막 문단입니다') < html.indexOf(`action="${r.location}/approve"`));
  assert.match(html, /결재하러 내려가기/);
  assert.match(html, /<details[^>]*>[\s\S]*반려하기[\s\S]*\/reject"/);
  assert.doesNotMatch(main((await lee.get(r.location)).text), /결재하러 내려가기/, '올린 사람에게는 없다');
});

test('정상: 무엇을 승인하는지 금액까지 보이고, 처리한 뒤 다음 문서로 갈 수 있다', async () => {
  const [lee, seo] = [await lab.as('lee'), await lab.as('seo')];
  const [{ d }] = await lab.sql(`SELECT to_char(now() AT TIME ZONE 'Asia/Seoul', 'YYYY-MM-DD') AS d`);
  const a = await submitDoc(lee, id.form.EXPENSE, { title: '교통비', field_spent_on: d, field_amount: '45000', field_category: '교통', field_reason: '기차' });
  assert.match(main((await seo.get(a.location)).text).replace(/<[^>]*>/g, ''), /이도윤 · 경비 청구 · 45,000원/);
  const b = await send(lee, ['seo']);
  await act(seo, b.location, 'approve', { note: '' });
  assert.match(main((await seo.get(b.location)).text), /다음 결재할 문서/);
});

test('경계: 메뉴는 하나만 있고, 표의 칸마다 이름이 붙어 있고, 스크립트는 없다', async () => {
  const seo = await lab.as('seo');
  const html = (await seo.get('/approvals')).text;
  assert.equal(html.split('href="/leave"').length - 1, 1, '메뉴가 두 벌이면 화면 낭독기가 두 번 읽는다');
  assert.match(html, /name="viewport"/);
  const cells = main(html).match(/<tbody>[\s\S]*?<\/tbody>/)[0].match(/<td[^>]*>/g);
  assert.ok(cells.length > 0 && cells.every((c) => c.includes('data-label="')), '칸 이름');
  assert.doesNotMatch(html, /<script/i);
  const css = readFileSync(new URL('../public/style.css', import.meta.url), 'utf8');
  assert.match(css, /@media[^{]*max-width:\s*640px/);
});
