// CSV 쓰기. DB 를 쓰지 않는다. 내려받는 CSV 는 모두 이 파일의 규칙을 쓴다.

export const BOM = '\ufeff';   // 엑셀이 한글을 UTF-8 로 읽게 한다

// 엑셀이 계산식으로 읽을 수 있는 글자인가. 탭과 줄바꿈으로 시작하는 것도 넣는다 (65편).
export const looksLikeFormula = (s) => /^[=+\-@\t\r\n]/.test(s);

// 쉼표·따옴표·줄바꿈이 있으면 큰따옴표로 감싼다.
export const quoteCell = (s) => (/[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);

// 한 칸. 글자가 수식으로 읽히지 않게 앞에 ' 를 붙인다.
// 앱이 계산한 숫자(number, bigint)는 음수여도 수식이 아니므로 그대로 둔다.
function csvCell(v) {
  const s = String(v ?? '');
  const isNumber = typeof v === 'number' || typeof v === 'bigint';
  return quoteCell(!isNumber && looksLikeFormula(s) ? `'${s}` : s);
}

// 줄의 배열을 파일 내용으로.
export const toCsv = (lines) => `${BOM}${lines.map((l) => l.map(csvCell).join(',')).join('\r\n')}\r\n`;
