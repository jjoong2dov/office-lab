// 견적의 금액 (67편). DB 도 시계도 쓰지 않는다. 견적의 금액을 셈하는 곳은 여기뿐이다.
// 순서: 할인한 단가(원 아래 버림) → 줄 금액 → 공급가(줄의 합) → 세금(원 아래 버림) → 합계.
// 소수를 거치지 않게 BigInt 로 센다. 0.71 같은 수를 곱하면 71원이 70원이 될 수 있다.
import { taxOf } from './dues.js';

// discount 는 0~30 의 정수(%), qty 와 listPrice 는 양의 정수다. 할인한 단가가 0원인지는 부르는 쪽이 본다.
export function quoteTotals({ discount, lines }) {
  const keep = BigInt(100 - discount);
  const counted = lines.map(({ qty, listPrice }) => {
    const unitPrice = (BigInt(listPrice) * keep) / 100n;   // BigInt 의 나눗셈은 아래를 버린다
    return { unitPrice, amount: unitPrice * BigInt(qty) };
  });
  const supply = counted.reduce((sum, l) => sum + l.amount, 0n);
  const tax = taxOf(supply);
  // 주문과 같은 크기 제한(orders.js 의 PRICE_MAX, QTY_MAX) 안에서는 합계도 Number 가 정확히 담는다.
  return {
    lines: counted.map((l) => ({ unitPrice: Number(l.unitPrice), amount: Number(l.amount) })),
    supply: Number(supply), tax: Number(tax), total: Number(supply + tax),
  };
}
