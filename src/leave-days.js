// 휴가 날수 세기. DB 도 시계도 쓰지 않는다. 날짜는 모두 'YYYY-MM-DD' 글자다.

// startOn 부터 lastOn 까지(둘 다 포함) 토·일과 holidays(날짜 글자의 배열)를 뺀 날짜들.
export function leaveDays(startOn, lastOn, holidays) {
  const off = new Set(holidays);
  const days = [];
  const d = new Date(`${startOn}T00:00:00Z`);
  for (let day = startOn; day <= lastOn; day = d.toISOString().slice(0, 10)) {
    const weekday = d.getUTCDay();
    if (weekday !== 0 && weekday !== 6 && !off.has(day)) days.push(day);
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return days;
}
