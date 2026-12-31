// 두 달의 월급을 항목(줄)마다 견준다. DB 도 시계도 쓰지 않는다.
// 까닭은 앱이 아는 것만 붙인다. 까닭이 붙었다고 금액이 맞다는 뜻은 아니다.
import { DEDUCTIONS } from './pay-calc.js';

export const UNKNOWN = '까닭 모름';
export const NO_PREVIOUS = '견줄 달이 없음';
// 화면에 보이는 순서
const ORDER = [UNKNOWN, NO_PREVIOUS, '입사', '퇴사', '중간에 입사한 달이 지남', '급여 조건이 바뀜', '요율이 바뀜', '추가 수당', '기타 줄'];

const isDeduct = (code) => Object.hasOwn(DEDUCTIONS, code);
const grossOf = (slip) => slip.lines.filter((l) => !isDeduct(l.code)).reduce((sum, l) => sum + l.amount, 0);
const midMonth = (day, month) => day !== null && day.startsWith(month) && day > `${month}-01`;

// 줄은 code 와 이름으로 짝을 짓는다. 같은 짝이 여럿이면(이름이 같은 기타 줄) 더한다. 한쪽에만 있으면 0원과 견준다.
function diffLines(before, after) {
  const pairs = new Map();
  for (const [side, slip] of [['after', after], ['before', before]]) {
    for (const { code, label, amount } of slip?.lines ?? []) {
      const key = JSON.stringify([code, label]);
      if (!pairs.has(key)) pairs.set(key, { code, label, before: 0, after: 0 });
      pairs.get(key)[side] += amount;
    }
  }
  return [...pairs.values()].filter((l) => l.before !== l.after);
}

// 줄마다 까닭을 찾는다. 까닭을 찾지 못한 줄이 하나라도 있으면, 다른 줄의 까닭과 함께 '까닭 모름' 도 붙는다.
function reasonsOf({ before, after, lines, facts }) {
  const { month, prev_month: prevMonth, rates_changed: rates } = facts;
  const { hired_on: hired = null, left_on: left = null, terms_changed: terms = [] } = facts.people[(after ?? before).user_id] ?? {};
  const found = new Set();
  const byHand = (code) => ({ extra: '추가 수당', other: '기타 줄' }[code]);

  if (!after) return [left !== null && left <= `${month}-01` ? '퇴사' : UNKNOWN];
  if (!before) {
    found.add(hired !== null && hired.slice(0, 7) > prevMonth ? '입사' : UNKNOWN);
    for (const l of lines) if (byHand(l.code)) found.add(byHand(l.code));
  } else {
    const grossMoved = grossOf(before) !== grossOf(after);
    for (const { code } of lines) {
      const why = [];
      if (byHand(code)) why.push(byHand(code));
      else if (isDeduct(code)) {
        if (rates.includes(code)) why.push('요율이 바뀜');
        else if (grossMoved) continue;   // 총액을 따라 움직인 것이다. 총액이 달라진 까닭은 그 줄에 붙는다
      } else {
        if (terms.includes(code)) why.push('급여 조건이 바뀜');
        if (midMonth(hired, prevMonth)) why.push('중간에 입사한 달이 지남');
        if (midMonth(left, month)) why.push('퇴사');
      }
      for (const w of why.length > 0 ? why : [UNKNOWN]) found.add(w);
    }
  }
  return ORDER.filter((r) => found.has(r));
}

// prevSlips  견줄 확정본의 명세 [{ user_id, net, lines: [{ code, label, amount }] }]. 견줄 달이 없으면 null
// slips      이번 달의 명세. 같은 모양이다
// facts      { month, prev_month, rates_changed: ['a'], people: { <user_id>: { hired_on, left_on, terms_changed: ['base'] } } }
//            달은 'YYYY-MM', 날은 'YYYY-MM-DD' 나 null. left_on 은 그날부터 직원이 아닌 날이다.
// 달라진 사람만 [{ user_id, lines: [{ code, label, before, after }], net_before, net_after, reasons }] 로 돌려준다.
// 한 달에만 있는 사람은 언제나 들어간다. '까닭 모름' 이 맨 위고, 그 밖에는 받은 순서다(이번에 없는 사람은 뒤).
export function comparePay(prevSlips, slips, facts) {
  const prev = new Map((prevSlips ?? []).map((s) => [s.user_id, s]));
  const here = new Set(slips.map((s) => s.user_id));
  const pairs = [
    ...slips.map((after) => ({ before: prev.get(after.user_id) ?? null, after })),
    ...(prevSlips ?? []).filter((s) => !here.has(s.user_id)).map((before) => ({ before, after: null })),
  ];
  const changed = [];
  for (const { before, after } of pairs) {
    const lines = diffLines(before, after);
    if (before && after && lines.length === 0) continue;
    changed.push({
      user_id: (after ?? before).user_id, lines, net_before: before?.net ?? 0, net_after: after?.net ?? 0,
      reasons: prevSlips === null ? [NO_PREVIOUS] : reasonsOf({ before, after, lines, facts }),
    });
  }
  const unknown = (c) => c.reasons.includes(UNKNOWN);
  return [...changed.filter(unknown), ...changed.filter((c) => !unknown(c))];
}
