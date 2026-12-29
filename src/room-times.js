// 회의실 시간 계산. DB 도 시계도 쓰지 않는다. 시각은 '10:00' 모양의 글자이고, 시작은 포함하고 끝은 포함하지 않는다.
export const SLOT = 30;            // 몇 분 단위로 잡나
export const MAX_MINUTES = 240;    // 한 번에 가장 길게. 코드에서는 여기에만 둔다 (DB 의 CHECK 는 따로다)
export const OPEN = '08:00';
export const CLOSE = '20:00';

export const toMinutes = (time) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
export const toTime = (minutes) => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;

const [open, close] = [toMinutes(OPEN), toMinutes(CLOSE)];
const marks = Array.from({ length: (close - open) / SLOT + 1 }, (_, i) => toTime(open + i * SLOT));
export const STARTS = marks.slice(0, -1);   // 시작으로 고를 수 있는 시각
export const ENDS = marks.slice(1);         // 끝으로 고를 수 있는 시각

// 끝과 시작이 같은 것은 겹치지 않는다. 'HH:MM' 은 글자 순서가 곧 시각 순서다.
export const overlaps = (a, b) => a.start < b.end && b.start < a.end;

// minutes 만큼 비어 있는 시간 모두. 이른 시각부터 30분씩 옮겨 가며 본다.
export function freeSlots(bookings, minutes) {
  return STARTS.filter((start) => toMinutes(start) + minutes <= close)
    .map((start) => ({ start, end: toTime(toMinutes(start) + minutes) }))
    .filter((slot) => !bookings.some((b) => overlaps(slot, b)));
}

// 비어 있는 30분 칸을 이어 붙인 시간대. from 보다 이른 칸은 뺀다.
export function gaps(bookings, from = OPEN) {
  const out = [];
  for (const slot of freeSlots(bookings, SLOT)) {
    if (slot.start < from) continue;
    if (out.at(-1)?.end === slot.start) out.at(-1).end = slot.end;
    else out.push({ ...slot });
  }
  return out;
}

// 원하던 시작 시각에서 가까운 것부터 count 개를 골라 이른 순서로. 똑같이 가까우면 이른 것이 먼저다.
export function nearest(slots, start, count) {
  const far = (s) => Math.abs(toMinutes(s.start) - toMinutes(start));
  return [...slots].sort((a, b) => far(a) - far(b)).slice(0, count).sort((a, b) => (a.start < b.start ? -1 : 1));
}
