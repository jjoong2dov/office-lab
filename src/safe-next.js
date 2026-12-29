// 로그인한 뒤 돌아갈 주소. 우리 사이트의 경로만 받고, 받을 수 없으면 홈('/')을 돌려준다.
// 돌아갈 주소를 쓰는 곳은 모두 이 함수를 거친다. 그 문서를 볼 수 있는지는 여기서 보지 않는다 (원래 경로가 본다).
const NEXT_MAX = 2000;
const HERE = 'http://here.invalid';

export function safeNext(value) {
  if (typeof value !== 'string' || value.length > NEXT_MAX) return '/';
  // 브라우저는 '//곳' 과 '/\곳' 을 다른 사이트로 읽고, 주소 안의 탭과 줄바꿈은 지우고 읽는다.
  if (!/^\/(?![/\\])/.test(value) || /\p{Cc}/u.test(value)) return '/';
  // 브라우저가 읽는 대로 풀어서 한 번 더 본다 ('/a/../login' 은 '/login' 이다).
  if (!URL.canParse(value, HERE)) return '/';
  const url = new URL(value, HERE);
  if (url.origin !== HERE || /^\/(login|logout)(\/|$)/i.test(url.pathname)) return '/';
  return value;
}
