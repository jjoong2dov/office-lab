// 우리 줄과 상대 줄의 짝짓기, 상대가 보낸 표 읽기. DB 도 시계도 쓰지 않는다. 누가 맞는지는 정하지 않는다.
import { isDay } from './approval-delegation.js';
import { CsvError, readCsvFile } from './csv-read.js';

export const MATCH_DAYS = 3;
export const PARTNER_COLUMNS = ['날짜', '내용', '금액'];
export const PARTNER_MAX_BYTES = 1024 * 1024;
export const PARTNER_MAX_LINES = 2000;   // 첫 줄(칸 이름)은 세지 않는다
const LABEL_MAX = 200;
const SHOWN_ERRORS = 20;

const dayNo = (day) => Date.parse(`${day}T00:00:00Z`) / 86_400_000;

// 줄은 { on, amount, label }. 금액이 부호까지 같고 날짜가 days 일 안인 줄끼리 잇는다. 한 줄은 한 번만 짝이 된다.
// 날짜가 가까운 짝부터, 같으면 앞의 줄부터 고른다. { pairs: [{ ours, theirs }], oursOnly, theirsOnly } 의 순서는 받은 순서다.
export function matchLines(ours, theirs, days = MATCH_DAYS) {
  const byAmount = Map.groupBy(theirs.map((t, j) => ({ j, amount: String(t.amount), day: dayNo(t.on) })), (t) => t.amount);
  const candidates = ours.flatMap((o, i) => {
    const day = dayNo(o.on);
    return (byAmount.get(String(o.amount)) ?? []).map((t) => ({ i, j: t.j, gap: Math.abs(t.day - day) })).filter((c) => c.gap <= days);
  }).sort((a, b) => a.gap - b.gap || a.i - b.i || a.j - b.j);
  const pairOf = new Map();
  const used = new Set();
  for (const { i, j } of candidates) {
    if (pairOf.has(i) || used.has(j)) continue;
    pairOf.set(i, j);
    used.add(j);
  }
  return {
    pairs: ours.flatMap((o, i) => (pairOf.has(i) ? [{ ours: o, theirs: theirs[pairOf.get(i)] }] : [])),
    oursOnly: ours.filter((_, i) => !pairOf.has(i)),
    theirsOnly: theirs.filter((_, j) => !used.has(j)),
  };
}

// 상대의 표를 읽을 수 없다. problems 는 [{ line(없으면 null), reason }]. 칸의 값은 넣지 않는다.
export class PartnerFileError extends Error {
  constructor(problems) { super('상대의 표를 읽을 수 없습니다.'); this.problems = problems; }
}

// 한 줄의 모양을 본다. 맞으면 { row }, 아니면 { reason }. 1,000 처럼 세 자리마다 쉼표가 있는 금액도 읽는다.
function readRow(cells) {
  if (cells.length !== PARTNER_COLUMNS.length) return { reason: `칸이 ${PARTNER_COLUMNS.length}개여야 합니다.` };
  const [on, label, text] = cells.map((c) => c.replace(/\s+/g, ' ').trim());
  if (!isDay(on)) return { reason: '날짜는 실제로 있는 날을 YYYY-MM-DD 로 적습니다.' };
  if ([...label].length > LABEL_MAX) return { reason: `내용은 ${LABEL_MAX}자까지입니다.` };
  const amount = /^-?(?:\d{1,13}|\d{1,3}(?:,\d{3}){1,4})$/.test(text) ? BigInt(text.replaceAll(',', '')) : 0n;
  if (amount === 0n) return { reason: '금액은 0이 아닌 정수여야 합니다. 받을 돈이 줄면 앞에 - 를 붙입니다.' };
  return { row: { on, label, amount: String(amount) } };
}

// 파일 내용(Buffer)을 [{ on, label, amount }] 로. 하나라도 틀리면 PartnerFileError.
export function readPartnerFile(content) {
  let lines;
  try {
    lines = readCsvFile(content, PARTNER_COLUMNS);
  } catch (e) {
    if (e instanceof CsvError) throw new PartnerFileError([{ line: e.line, reason: e.message }]);
    throw e;
  }
  const whole = (reason) => { throw new PartnerFileError([{ line: null, reason }]); };
  if (lines.length === 0) whole('내역이 한 줄도 없습니다.');
  if (lines.length > PARTNER_MAX_LINES) whole(`한 번에 ${PARTNER_MAX_LINES.toLocaleString('ko-KR')}줄까지 견줄 수 있습니다. 기간을 나눠 주세요.`);
  const read = lines.map(({ line, cells }) => ({ line, ...readRow(cells) }));
  const problems = read.filter((r) => r.reason).map(({ line, reason }) => ({ line, reason }));
  if (problems.length > SHOWN_ERRORS) {
    throw new PartnerFileError([...problems.slice(0, SHOWN_ERRORS), { line: null, reason: `이 밖에 틀린 줄이 ${problems.length - SHOWN_ERRORS}개 더 있습니다.` }]);
  }
  if (problems.length > 0) throw new PartnerFileError(problems);
  return read.map((r) => r.row);
}
