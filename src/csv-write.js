// CSV 쓰기. DB 를 쓰지 않는다. 내려받는 CSV 는 모두 이 함수를 쓴다.

// 한 칸. 글자가 엑셀에서 수식으로 읽히지 않게 =, +, -, @ 로 시작하면 앞에 ' 를 붙이고, 쉼표·따옴표·줄바꿈이 있으면 큰따옴표로 감싼다.
// 앱이 계산한 숫자(number, bigint)는 음수여도 수식이 아니므로 그대로 둔다.
function csvCell(v) {
  let s = String(v ?? '');
  if (typeof v !== 'number' && typeof v !== 'bigint' && /^[=+\-@]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

// 줄의 배열을 파일 내용으로. 맨 앞의 BOM 은 엑셀이 한글을 UTF-8 로 읽게 한다.
export const toCsv = (lines) => `\ufeff${lines.map((l) => l.map(csvCell).join(',')).join('\r\n')}\r\n`;
