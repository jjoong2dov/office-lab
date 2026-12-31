// 브라우저가 보낸 이름(User-Agent)을 '크롬 · 윈도우' 처럼 큰 것만 남긴 짧은 이름으로 바꾼다 (60편). 버전과 기기 이름은 버린다.
// 브라우저가 스스로 적어 보낸 것이라 틀릴 수 있다. 보여 주기만 하고, 무엇을 허락할지 정하는 데에는 쓰지 않는다.
export const UNKNOWN = '알 수 없음';

// 앞의 것부터 본다. 다른 브라우저도 이름에 Chrome 과 Safari 를 같이 적고, 아이폰은 Mac OS X 를, 안드로이드는 Linux 를 같이 적는다.
const BROWSERS = [
  [/\b(Edg|EdgA|EdgiOS)\//, '엣지'], [/\bWhale\//, '웨일'], [/\bSamsungBrowser\//, '삼성 인터넷'], [/\bOPR\//, '오페라'],
  [/\b(Firefox|FxiOS)\//, '파이어폭스'], [/\b(Chrome|CriOS)\//, '크롬'], [/\bVersion\/.*\bSafari\//, '사파리'],
];
const SYSTEMS = [
  [/\b(iPhone|iPad|iPod)\b/, 'iOS'], [/\bAndroid\b/, '안드로이드'], [/\bWindows\b/, '윈도우'],
  [/\bCrOS\b/, '크롬OS'], [/\bMac OS X\b/, '맥'], [/\bLinux\b/, '리눅스'],
];

const nameIn = (names, text) => names.find(([pattern]) => pattern.test(text))?.[1] ?? UNKNOWN;

export function shortAgent(userAgent) {
  const text = typeof userAgent === 'string' ? userAgent : '';
  const browser = nameIn(BROWSERS, text);
  const system = nameIn(SYSTEMS, text);
  return browser === UNKNOWN && system === UNKNOWN ? UNKNOWN : `${browser} · ${system}`;
}
