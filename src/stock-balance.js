// 남은 수량의 흐름. DB 도 시계도 쓰지 않는다.
// entries: [{ id, on: 'YYYY-MM-DD', qty }]. 순서는 상관없고, 받은 배열은 바꾸지 않는다.
// 결과: 날짜, 그다음 번호(적은 순서)로 늘어놓은 [{ id, on, qty, balance }]. balance 는 그 줄까지 더한 수량이다.
export function runningBalance(entries) {
  let balance = 0;
  return [...entries]
    .sort((a, b) => (a.on < b.on ? -1 : a.on > b.on ? 1 : a.id - b.id))
    .map(({ id, on, qty }) => {
      balance += qty;
      return { id, on, qty, balance };
    });
}
