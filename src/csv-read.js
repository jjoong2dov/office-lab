// CSV 글자를 줄과 칸으로 나눈다. DB 도 파일도 쓰지 않고, 칸의 뜻도 모른다.

// 읽을 수 없다. line 은 그 줄이 시작하는 파일의 줄 번호(1부터)이고, 파일 전체의 일이면 null 이다.
export class CsvError extends Error {
  constructor(line, message) { super(message); this.line = line; }
}

// 줄마다 칸의 배열을 돌려준다. 빈 줄은 [''] 로 남긴다 (줄 번호를 셀 수 있게).
//   맨 앞의 BOM 은 버리고, 줄 끝은 \n 과 \r\n 둘 다 된다. 마지막 줄 끝의 줄바꿈은 새 줄로 치지 않는다.
//   따옴표로 시작한 칸 안에서는 쉼표와 줄바꿈이 글자이고, "" 는 따옴표 한 개다.
export function parseCsv(text) {
  const s = text.startsWith('\ufeff') ? text.slice(1) : text;
  const rows = [];
  let row = [];
  let line = 1;        // 지금 읽는 파일의 줄
  let rowLine = 1;     // 지금 읽는 CSV 한 줄이 시작한 파일의 줄
  let i = 0;
  const atBreak = () => s[i] === '\n' || (s[i] === '\r' && s[i + 1] === '\n');

  while (i < s.length) {
    let cell = '';
    if (s[i] === '"') {
      i += 1;
      for (;;) {
        if (i >= s.length) throw new CsvError(rowLine, '따옴표가 닫히지 않았습니다.');
        if (s[i] === '"' && s[i + 1] === '"') { cell += '"'; i += 2; continue; }
        if (s[i] === '"') { i += 1; break; }
        if (s[i] === '\n') line += 1;
        cell += s[i];
        i += 1;
      }
      if (i < s.length && s[i] !== ',' && !atBreak()) throw new CsvError(rowLine, '닫는 따옴표 뒤에 다른 글자가 있습니다.');
    } else {
      const start = i;
      while (i < s.length && s[i] !== ',' && !atBreak()) i += 1;
      cell = s.slice(start, i);
    }
    row.push(cell);
    if (s[i] === ',') {
      i += 1;
      if (i < s.length) continue;
      row.push('');   // 파일이 쉼표로 끝나면 마지막 칸은 비어 있다
    }
    rows.push(row);
    row = [];
    if (i < s.length) i += s[i] === '\r' ? 2 : 1;
    line += 1;
    rowLine = line;
  }
  return rows;
}

// 올린 파일(Buffer)을 [{ line, cells }] 로. UTF-8 이 아니거나 첫 줄이 columns 와 다르면 CsvError.
// 빈 줄은 건너뛰고 첫 줄은 돌려주지 않는다. line 은 따옴표 안의 줄바꿈까지 센 파일의 줄 번호다.
export function readCsvFile(content, columns) {
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(content);
  } catch {
    throw new CsvError(null, 'UTF-8 로 저장한 CSV 파일이 아닙니다.');
  }
  const [head, ...body] = parseCsv(text);
  if (!head || head.length !== columns.length || head.some((c, i) => c.trim() !== columns[i])) {
    throw new CsvError(1, `첫 줄은 ${columns.join(',')} 이어야 합니다.`);
  }
  const height = (cells) => 1 + cells.reduce((n, c) => n + c.split('\n').length - 1, 0);
  const rows = [];
  let line = 1 + height(head);
  for (const cells of body) {
    if (cells.length > 1 || cells[0].trim() !== '') rows.push({ line, cells });
    line += height(cells);
  }
  return rows;
}
