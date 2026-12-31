// 깨진 쿠키가 와도 오류 화면이 아니라 로그인 화면으로 보낸다.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startLab } from './helper.js';

let lab;
before(async () => { lab = await startLab(); });
after(async () => { await lab?.stop(); });

test('경계: 쿠키 값이 깨졌으면 로그인하지 않은 것과 같다', async () => {
  for (const cookie of ['sid=%', 'sid=%E0%A4%A', 'sid=abc', 'sid=']) {
    const r = await fetch(`${lab.base}/`, { headers: { cookie }, redirect: 'manual' });
    assert.equal(r.status, 302, cookie);
    assert.equal(r.headers.get('location'), '/login', cookie);
  }
});
