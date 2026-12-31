// 메뉴와 위쪽 줄의 숫자를 읽는 틀 (57편). 숫자 하나를 못 세도 화면은 떠야 하므로, 그 숫자만 '?' 로 두고 넘어간다.
// 까닭은 서버 로그에만 남긴다. 숫자마다 무엇을 세는지는 각 파일의 with… 함수가 정한다.
import { readWithin } from './db.js';

const COUNT_MS = 1000;   // 숫자 하나를 기다리는 시간. 모든 화면이 기다리므로 홈의 목록(2초)보다 짧다
export const UNKNOWN = '?';

// load(db) 가 준 수를 req.counts[key] 에 넣는다. 던지지 않는다.
export async function countInto(pool, req, key, load) {
  req.counts ??= {};
  try {
    req.counts[key] = await readWithin(pool, COUNT_MS, load);
  } catch (e) {
    console.error(`메뉴의 숫자(${key})를 세지 못했습니다.`, e);
    req.counts[key] = UNKNOWN;
  }
}
