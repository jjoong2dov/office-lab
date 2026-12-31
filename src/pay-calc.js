// 월급 초안의 계산. DB 도 시계도 쓰지 않는다. 모두 학습용이다: 실제 보험 요율, 소득세, 최저임금, 연장·야간·휴일 수당은 없다.
// 금액은 원 단위 정수다. 원 미만을 버리는 일은 wonOf 한 곳에서, 줄마다 한 번만 한다.

export const DEDUCTIONS = { a: '학습용 공제 A', b: '학습용 공제 B' };
export const RATE_UNIT = 10_000;   // 요율은 소수 넷째 자리까지다. 정수로 바꿔 곱한다

const comma = (n) => n.toLocaleString('ko-KR');
export const won = (n) => `${comma(n)}원`;
export const rateUnits = (rate) => Math.round(Number(rate) * RATE_UNIT);
export const percentText = (rate) => `${rateUnits(rate) / 100}%`;

// amount × times ÷ by 에서 원 미만을 버린다.
const wonOf = (amount, times, by) => Number(BigInt(amount) * BigInt(times) / BigInt(by));

const DAY = 86_400_000;
const dayNo = (day) => Date.parse(`${day}T00:00:00Z`) / DAY;

// 그달의 날수와 재직한 날수(달력 날짜). left_on 은 그날부터 직원이 아닌 날이다. hired_on 이 없으면 처음부터 있던 것으로 센다.
export function serviceDays(month, { hired_on: hired, left_on: left }) {
  const [year, m] = month.split('-').map(Number);
  const first = Date.UTC(year, m - 1, 1) / DAY, next = Date.UTC(year, m, 1) / DAY;
  const from = hired === null ? first : Math.max(first, dayNo(hired));
  const until = left === null ? next : Math.min(next, dayNo(left));
  return { total: next - first, worked: Math.max(0, until - from) };
}

// month 'YYYY-MM'
// person { hired_on, left_on }  'YYYY-MM-DD' 나 null
// term { base, allowance }      그달에 쓸 급여 조건. 없으면 null
// rates { a, b }                그달에 쓸 요율(0.0400 같은 글자나 수). 없는 것은 넣지 않는다
// work { extra, absent }        마감한 근무의 확인된 정한 시간 밖(분)과 결근 일수. 마감본이 없으면 null
// extraInput { amount, source } 사람이 적은 수당. 적지 않았으면 null (0원과 다르다)
// others [{ label, amount, reason }]  취소하지 않은 기타 줄
//
// lines 의 공제는 음수라서 모두 더하면 net 이다. deduct 도 음수다.
// blocks { code, text } 가 하나라도 있으면 gross, deduct, net 은 null 이고, lines 에는 거기까지 계산된 줄만 있다.
export function calcPay({ month, person, term, rates, work, extraInput, others }) {
  const lines = [], blocks = [];
  const pay = (code, label, amount, basis) => lines.push({ kind: 'pay', code, label, amount, basis });
  const block = (code, text) => blocks.push({ code, text });

  const { total, worked } = serviceDays(month, person);
  if (person.hired_on === null) block('hired_on', '입사일이 없어 재직한 날을 셀 수 없습니다');
  else if (worked === 0) block('service', '그달에 재직한 날이 없습니다');

  if (!term) block('term', '그달에 맞는 급여 조건이 없습니다');
  else {
    for (const [code, label] of [['base', '기본급'], ['allowance', '고정 수당']]) {
      const amount = term[code];
      if (worked === total) pay(code, label, amount, `${won(amount)} (그달을 모두 재직)`);
      else pay(code, label, wonOf(amount, worked, total), `${won(amount)} × ${worked}일 ÷ ${total}일`);
    }
  }

  if (!work) block('work', '마감한 근무에 이 사람의 기록이 없습니다');
  if (extraInput) pay('extra', '정한 시간 밖 수당', extraInput.amount, `확인된 ${comma(work?.extra ?? 0)}분 · 사람이 적은 금액 · 출처: ${extraInput.source}`);
  else if (work?.extra > 0) block('extra', `확인된 정한 시간 밖 ${comma(work.extra)}분의 수당 금액을 아직 적지 않았습니다`);

  for (const o of others) pay('other', o.label, o.amount, `사람이 적은 금액 · 이유: ${o.reason}`);

  for (const [code, label] of Object.entries(DEDUCTIONS)) {
    if (rates[code] === undefined || rates[code] === null) block(`rate_${code}`, `그달에 맞는 ${label} 요율이 없습니다`);
  }
  const gross = lines.reduce((sum, l) => sum + l.amount, 0);
  if (blocks.length === 0 && gross < 0) block('negative', `총액이 0원보다 작습니다 (${won(gross)})`);
  if (blocks.length > 0) return { lines, gross: null, deduct: null, net: null, blocks };

  let deduct = 0;
  for (const [code, label] of Object.entries(DEDUCTIONS)) {
    const amount = 0 - wonOf(gross, rateUnits(rates[code]), RATE_UNIT);
    lines.push({ kind: 'deduct', code, label, amount, basis: `${won(gross)} × ${percentText(rates[code])}` });
    deduct += amount;
  }
  return { lines, gross, deduct, net: gross + deduct, blocks };
}
