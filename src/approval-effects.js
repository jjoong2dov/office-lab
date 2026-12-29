// 결재가 바뀔 때 같이 일어나야 하는 일을 양식 코드마다 등록한다. 결재 코드는 이 파일만 부르고, 무슨 일인지는 모른다.
//   submitted(client, ctx)  올릴 때      approved(client, ctx)  마지막 단계가 승인될 때      released(client, ctx)  반려·회수될 때
//     client 는 결재를 바꾸는 그 트랜잭션의 것이다. 던지면 결재까지 모두 되돌려진다.
//     ctx 는 { docId, requesterId, values(입력값), actorId(이번에 처리한 사람) }.
//   detail(db, ctx)         문서 상세에 덧붙일 칸 { title, rows: [[이름, 값]], notice } 또는 null
//   prefill(db, { userId, query })  쓰기 화면에 미리 채울 { title, values } 또는 null
// 없는 것은 적지 않아도 된다. 등록되지 않은 양식에는 아무 일도 일어나지 않는다.
import { AttendanceError, correctionEffects } from './attendance.js';
import { LeaveError } from './leave.js';
import { leaveEffects, cancelEffects } from './leave-requests.js';

const EFFECTS = new Map([
  ['LEAVE', leaveEffects],
  ['LEAVE_CANCEL', cancelEffects],
  ['ATT_FIX', correctionEffects],
]);

// 업무 규칙에 맞지 않아 거절됐다. message 는 화면에 보여 줄 이유다. 다른 오류는 그대로 지나가 500 이 된다.
export class EffectRefused extends Error {}

export async function runEffect(name, client, formCode, ctx) {
  try {
    await EFFECTS.get(formCode)?.[name]?.(client, ctx);
  } catch (e) {
    if (e instanceof LeaveError || e instanceof AttendanceError) throw new EffectRefused(e.message);
    throw e;
  }
}

export const effectDetail = async (db, formCode, ctx) => await EFFECTS.get(formCode)?.detail?.(db, ctx) ?? null;
export const effectPrefill = async (db, formCode, ctx) => await EFFECTS.get(formCode)?.prefill?.(db, ctx) ?? null;
