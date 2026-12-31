// 결재가 바뀔 때 같이 일어나야 하는 일을 양식 코드마다 등록한다. 결재 코드는 이 파일만 부르고, 무슨 일인지는 모른다.
//   submitted(client, ctx)  올릴 때      approved(client, ctx)  마지막 단계가 승인될 때      released(client, ctx)  반려·회수될 때
//     client 는 결재를 바꾸는 그 트랜잭션의 것이다. 던지면 결재까지 모두 되돌려진다.
//     ctx 는 { docId, requesterId, values(입력값), actorId(이번에 처리한 사람), req(감사 기록에 넘길 요청) }. submitted 에는 inputs(아래)도 있다.
//   beforeApprove(client, ctx)  어느 단계든 승인하기 전에. 던지면 409 와 그 이유로 막는다.
//   beforeAttach(client, { docId, head })  진행 중인 문서를 잠근 뒤, 파일을 붙이기 전에. head 는 파일 앞부분이다.
//     던지면 그 오류의 status(400 이나 409)와 이유로 막는다. { contentType } 을 돌려주면 저장하는 종류를 그것으로 쓴다.
//   lineAmount(values)      결재선 규칙과 견줄 금액. 등록하지 않은 양식은 금액이 결재선을 바꾸지 않는다.
//   writeNotices            쓰기 화면 위에 보일 안내 글의 목록
//   costKeys                원가인 칸의 이름(key). 문서를 읽을 수 있어도 policy.js 의 canSeeDocCost 가 아니면 상세에 값을 넣지 않는다.
//   detail(db, { docId, isRequester, isApprover, seesCost })  문서 상세에 덧붙일 칸 또는 null. 뒤의 셋은 보는 사람이 누구이고 원가를 볼 수 있는지다.
//     { title, rows: [[이름, 값]], notice(하나) 또는 notices(여럿), attachClosed(첨부를 더 받지 않는 이유) }
//   writeMark(db, { user })    쓰기 화면의 위에 보일 표시 하나 { name, value, text } 또는 null. 화면에 data-<name>="<value>" 로 적힌다.
//   decideMark(db, { docId })  지금 결재할 수 있는 사람에게만, 결재하는 칸에 보일 표시. 모양은 위와 같다.
//   prefill(db, { userId, query })  쓰기 화면에 미리 채울 { title, values } 또는 null
// 양식의 칸이 아닌 값을 같이 받아, 그 값이 칸을 정하는 양식은 아래를 등록한다.
//   inputKeys               주소와 요청에서 더 읽을 이름의 목록. 읽은 것은 inputs({ 이름: 값 })로 넘기고, 쓰기 화면의 숨은 칸이 된다.
//   inheritInputs(db, { docId })  고쳐서 다시 올릴 때 원래 문서에서 이어받을 inputs 또는 null. 요청에 든 것보다 앞선다.
//   fixedValues(db, { userId, inputs, opening })  inputs 가 정하는 { title, values, notice } 또는 null. 이 칸들은 고칠 수 없고, 요청에 든 값은 버린다.
//     opening 은 쓰기 화면을 여는 중인지다. 던지면 그 오류의 status 와 이유로 막는다.
//   sameInputs(client, { docId, inputs })  같은 키로 다시 온 요청의 inputs 가 그 문서를 올릴 때와 같은가
// 없는 것은 적지 않아도 된다. 등록되지 않은 양식에는 아무 일도 일어나지 않는다.
import { AttendanceError, correctionEffects } from './attendance.js';
import { budgetEffects } from './budgets.js';
import { CardError } from './cards.js';
import { ExpenseError,expenseEffects } from './expenses.js';
import { LeaveError } from './leave.js';
import { leaveEffects, cancelEffects } from './leave-requests.js';
import { PurchaseError, purchaseEffects } from './purchase.js';

const EFFECTS = new Map([
  ['LEAVE', leaveEffects],
  ['LEAVE_CANCEL', cancelEffects],
  ['ATT_FIX', correctionEffects],
  ['EXPENSE', { ...expenseEffects, ...budgetEffects }],
  ['PO_REQ', purchaseEffects],
]);

// 업무 규칙에 맞지 않아 거절됐다. message 는 화면에 보여 줄 이유, status 는 업무 쪽이 정한 응답 코드(없으면 400), back 은 돌아갈 주소(없을 수 있다)다. 다른 오류는 그대로 지나가 500 이 된다.
export class EffectRefused extends Error {
  constructor(message, status = 400, back = null) { super(message); this.status = status; this.back = back; }
}

export async function runEffect(name, client, formCode, ctx) {
  try {
    return await EFFECTS.get(formCode)?.[name]?.(client, ctx);
  } catch (e) {
    if ([LeaveError, AttendanceError, ExpenseError, CardError, PurchaseError].some((k) => e instanceof k)) throw new EffectRefused(e.message, e.status, e.back);
    throw e;
  }
}

// 이 양식의 결재선이 금액에 따라 달라지는가, 달라진다면 그 금액은 얼마인가 (아니면 undefined)
export const usesLineAmount = (formCode) => EFFECTS.get(formCode)?.lineAmount !== undefined;
export const lineAmountOf = (formCode, values) => EFFECTS.get(formCode)?.lineAmount?.(values);
export const effectWriteNotices = (formCode) => EFFECTS.get(formCode)?.writeNotices ?? [];
export const effectCostKeys = (formCode) => EFFECTS.get(formCode)?.costKeys ?? [];
export const effectDetail = async (db, formCode, ctx) => await EFFECTS.get(formCode)?.detail?.(db, ctx) ?? null;
export const effectWriteMark = async (db, formCode, ctx) => await EFFECTS.get(formCode)?.writeMark?.(db, ctx) ?? null;
export const effectDecideMark = async (db, formCode, ctx) => await EFFECTS.get(formCode)?.decideMark?.(db, ctx) ?? null;
// 이 양식이 요청(주소의 query 나 본문)에서 더 받는 값. 원래 문서(previousId)에서 이어받을 것이 있으면 그것을 쓴다.
export async function effectInputs(db, formCode, source, previousId = null) {
  const inherited = previousId === null ? null : await runEffect('inheritInputs', db, formCode, { docId: previousId });
  if (inherited) return inherited;
  const keys = (EFFECTS.get(formCode)?.inputKeys ?? []).filter((k) => source?.[k] !== undefined);
  return Object.fromEntries(keys.map((k) => [k, source[k]]));
}
export const effectFixedValues = async (db, formCode, ctx) => await runEffect('fixedValues', db, formCode, ctx) ?? null;
export const effectSameInputs = async (client, formCode, ctx) => await runEffect('sameInputs', client, formCode, ctx) ?? true;
export const effectPrefill = async (db, formCode, ctx) => await EFFECTS.get(formCode)?.prefill?.(db, ctx) ?? null;
