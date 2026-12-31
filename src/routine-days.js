// 매달 하는 일의 날짜 계산 (71편). DB 도 시계도 쓰지 않는다. 날짜는 'YYYY-MM-DD' 글자다.
const two = (n) => String(n).padStart(2, '0');

// from 부터 to 까지(둘 다 포함)의 원래 날짜들. 그날이 없는 달은 그달의 마지막 날이다.
// 달마다 dayNo 에서 새로 정하므로, 앞달이 28일이었다고 다음 달도 28일이 되지 않는다.
export function plannedDays(dayNo, from, to) {
  const out = [];
  let [year, month] = from.split('-').map(Number);
  for (;;) {
    const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
    const day = `${String(year).padStart(4, '0')}-${two(month)}-${two(Math.min(dayNo, last))}`;
    if (day > to) return out;
    if (day >= from) out.push(day);
    month += 1;
    if (month > 12) { month = 1; year += 1; }
  }
}

// 원래 날짜로 할 날짜를 정한다. 지금은 그대로다. holidays 는 회사 쉬는 날(날짜 글자의 배열)이다.
// 쉬는 날을 피하는 규칙은 여기만 고친다. 회차를 만들 때 한 번 정하고, 이미 생긴 회차에는 다시 쓰지 않는다.
export function dueOf(planned, holidays) {
  return planned;
}
