// 결재가 바뀔 때 같이 일어나야 하는 일을 양식 코드마다 등록한다. 결재 코드는 이 파일만 부르고, 무슨 일인지는 모른다.
//   submitted(client, ctx)  올릴 때      approved(client, ctx)  마지막 단계가 승인될 때      released(client, ctx)  반려·회수될 때
//     client 는 결재를 바꾸는 그 트랜잭션의 것이다. 던지면 결재까지 모두 되돌려진다.
//     ctx 는 { docId, requesterId, values(입력값), actorId(이번에 처리한 사람) }.
//   beforeApprove(client, ctx)  어느 단계든 승인하기 전에. 던지면 409 와 그 이유로 막는다.
//   beforeAttach(client, { docId, head })  진행 중인 문서를 잠근 뒤, 파일을 붙이기 전에. head 는 파일 앞부분이다.
//     던지면 그 오류의 status(400 이나 409)와 이유로 막는다. { contentType } 을 돌려주면 저장하는 종류를 그것으로 쓴다.
//   lineAmount(values)      결재선 규칙과 견줄 금액. 등록하지 않은 양식은 금액이 결재선을 바꾸지 않는다.
//   writeNotices            쓰기 화면 위에 보일 안내 글의 목록
//   detail(db, { docId, isRequester, isApprover })  문서 상세에 덧붙일 칸 또는 null. 뒤의 둘은 보는 사람이 누구인지다.
//     { title, rows: [[이름, 값]], notice(하나) 또는 notices(여럿), attachClosed(첨부를 더 받지 않는 이유) }
//   prefill(db, { userId, query })  쓰기 화면에 미리 채울 { title, values } 또는 null
// 없는 것은 적지 않아도 된다. 등록되지 않은 양식에는 아무 일도 일어나지 않는다.
import { AttendanceError, correctionEffects } from './attendance.js';
import { ExpenseError, expenseEffects } from './expenses.js';
import { LeaveError } from './leave.js';
import { leaveEffects, cancelEffects } from './leave-requests.js';

const EFFECTS = new Map([
  ['LEAVE', leaveEffects],
  ['LEAVE_CANCEL', cancelEffects],
  ['ATT_FIX', correctionEffects],
  ['EXPENSE', expenseEffects],
]);

// 업무 규칙에 맞지 않아 거절됐다. message 는 화면에 보여 줄 이유, status 는 업무 쪽이 정한 응답 코드(없으면 400)다. 다른 오류는 그대로 지나가 500 이 된다.
export class EffectRefused extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

export async function runEffect(name, client, formCode, ctx) {
  try {
    return await EFFECTS.get(formCode)?.[name]?.(client, ctx);
  } catch (e) {
    if (e instanceof LeaveError || e instanceof AttendanceError || e instanceof ExpenseError) throw new EffectRefused(e.message, e.status);
    throw e;
  }
}

// 이 양식의 결재선이 금액에 따라 달라지는가, 달라진다면 그 금액은 얼마인가 (아니면 undefined)
export const usesLineAmount = (formCode) => EFFECTS.get(formCode)?.lineAmount !== undefined;
export const lineAmountOf = (formCode, values) => EFFECTS.get(formCode)?.lineAmount?.(values);
export const effectWriteNotices = (formCode) => EFFECTS.get(formCode)?.writeNotices ?? [];
export const effectDetail = async (db, formCode, ctx) => await EFFECTS.get(formCode)?.detail?.(db, ctx) ?? null;
export const effectPrefill = async (db, formCode, ctx) => await EFFECTS.get(formCode)?.prefill?.(db, ctx) ?? null;
