// 연차 계산. DB 도 시계도 쓰지 않는다. 같은 값을 주면 늘 같은 답이 나온다.
// 날짜는 모두 'YYYY-MM-DD' 글자라서 글자 순서가 곧 날짜 순서다.
// 발생 일수와 규칙은 계산을 보여 주려고 지어낸 가상 규칙이다. 실제 연차는 법과 회사 규정을 확인해야 한다.

const yearOf = (day) => Number(day.slice(0, 4));
const isLeap = (y) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;

// 입사하고 years 년 뒤의 기념일. 입사한 날이 0년이다. 2월 29일이 없는 해에는 2월 28일이다.
function anniversary(hiredOn, years) {
  const year = yearOf(hiredOn) + years;
  const monthDay = hiredOn.slice(5);
  return `${String(year).padStart(4, '0')}-${monthDay === '02-29' && !isLeap(year) ? '02-28' : monthDay}`;
}

function dayBefore(day) {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

// 기념일 day 에 발생하는 일수. 그날 적용되던 규칙 한 벌(적용 시작일이 가장 늦은 것)만 보고, 그 안에서 햇수에 맞는 줄을 고른다.
// 맞는 규칙이 없으면 0일이고 from 은 null 이다.
function grantOn(rules, day, years) {
  const started = rules.filter((r) => r.effective_from <= day);
  const from = started.reduce((max, r) => (max === null || r.effective_from > max ? r.effective_from : max), null);
  const row = started.filter((r) => r.effective_from === from && r.min_years <= years)
    .reduce((best, r) => (best === null || r.min_years > best.min_years ? r : best), null);
  return row ? { days: Number(row.days), from } : { days: 0, from: null };
}

// on 이 든 연차의 한 해: 기념일(periodStart)부터 다음 기념일(nextStart) 전날(periodEnd)까지. 입사일이 없거나 입사 전이면 null.
export function leavePeriod(hiredOn, on) {
  if (!hiredOn || on < hiredOn) return null;
  let years = yearOf(on) - yearOf(hiredOn);
  if (anniversary(hiredOn, years) > on) years -= 1;
  const nextStart = anniversary(hiredOn, years + 1);
  return { years, periodStart: anniversary(hiredOn, years), periodEnd: dayBefore(nextStart), nextStart };
}

// on 이 든 해의 남은 연차와 그 근거. 입사일이 없거나 입사 전이면 null.
// 그 해의 기록은 on 보다 뒤의 것도 모두 더한다. 같은 날의 기록은 entries 에 든 순서를 지킨다.
// pending 은 그 해에 신청 중인(결재가 안 끝난) 일수의 합이다. 남은 연차에서는 빼지 않고, 더 신청할 수 있는 만큼(available)에서만 뺀다.
export function leaveBalance({ hiredOn, rules, entries, on, pending = 0 }) {
  const period = leavePeriod(hiredOn, on);
  if (!period) return null;
  const { years, periodStart, periodEnd, nextStart } = period;

  const grant = grantOn(rules, periodStart, years);
  const inPeriod = entries
    .filter((e) => e.on_day >= periodStart && e.on_day <= periodEnd)
    .sort((a, b) => (a.on_day === b.on_day ? 0 : a.on_day < b.on_day ? -1 : 1));

  let total = 0;
  const lines = [
    {
      kind: 'grant', on_day: periodStart, days: grant.days,
      reason: `입사 만 ${years}년 · ${grant.from ? `${grant.from}부터 적용된 규칙` : '적용되는 규칙이 없음'}`,
    },
    ...inPeriod.map((e) => ({ kind: e.kind, on_day: e.on_day, days: Number(e.days), reason: e.reason })),
  ].map((line) => ({ ...line, total: (total += line.days) }));

  const sum = (kind) => lines.reduce((n, l) => (l.kind === kind ? n + l.days : n), 0);
  return {
    periodStart, periodEnd, years,
    granted: grant.days, used: 0 - sum('use') - sum('cancel'), adjusted: sum('adjust'), remaining: total,
    pending, available: total - pending,
    lines,
    next: { on_day: nextStart, days: grantOn(rules, nextStart, years + 1).days },
  };
}
