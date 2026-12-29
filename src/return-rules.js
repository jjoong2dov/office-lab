// 출하 취소, 반품, 입고 취소가 며칠 안에 되는가. DB 도 시계도 쓰지 않는다. 날짜는 모두 'YYYY-MM-DD' 글자다.
// 날수는 모두 이 예제가 지어낸 규칙이다.
export const CANCEL_DAYS = 3;
export const RETURN_DAYS = 14;
export const RECEIPT_CANCEL_DAYS = 3;

const DAY_MS = 86_400_000;
const at = (day) => Date.parse(`${day}T00:00:00Z`);
const within = (from, to, days) => {
  const passed = (at(to) - at(from)) / DAY_MS;
  return passed >= 0 && passed <= days;   // 날짜가 아니면 NaN 이라 false
};

// 보낸 날(입고는 받은 날)부터 days 일째 되는 날
const plusDays = (day, days) => new Date(at(day) + days * DAY_MS).toISOString().slice(0, 10);
export const lastCancelDay = (shippedOn) => plusDays(shippedOn, CANCEL_DAYS);
export const lastReturnDay = (shippedOn) => plusDays(shippedOn, RETURN_DAYS);
export const lastReceiptCancelDay = (receivedOn) => plusDays(receivedOn, RECEIPT_CANCEL_DAYS);

export const canCancelShipment = ({ shippedOn, today }) => within(shippedOn, today, CANCEL_DAYS);
export const canCancelReceipt = ({ receivedOn, today }) => within(receivedOn, today, RECEIPT_CANCEL_DAYS);

// today 에는 반품 날짜(물건이 돌아온 날)를 준다. 늦게 적어도 기한 안에 돌아왔으면 받는다.
export const canReturn = ({ shippedOn, today }) => within(shippedOn, today, RETURN_DAYS);
