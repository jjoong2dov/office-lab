// 거래처를 모르는 입금의 후보와 근거. 읽기만 한다. 거래처를 정하는 것은 언제나 사람이고, 35편의 주소(/payments/:id/partner)로만 한다.
import { dueBoard } from './dues.js';
import { listPartners } from './items.js';
import { decidedPayers } from './payments.js';

// 근거와 화면에 보일 말. 이 순서로 보인다.
export const REASONS = {
  name: '보낸 이름이 거래처 이름과 같습니다',
  remembered: '같은 이름의 입금을 가장 최근에 이 거래처로 정했습니다',
  amount: '남은 금액이 입금액과 똑같은 받을 돈이 있습니다',
};

// 이름을 견줄 때 쓰는 값. 빈칸과 (주)·㈜·주식회사 를 뺀다. 이름을 견주는 규칙은 여기 하나뿐이다.
// NFKC 는 ㈜ 를 (주) 로, 전각 괄호와 글자를 보통 글자로 바꾼다. 뺀 다음 남는 것이 없으면 빼지 않은 이름을 쓴다.
export function payerKey(name) {
  const plain = String(name).normalize('NFKC').replace(/\s+/g, '');
  return plain.replace(/\(주\)|주식회사/g, '') || plain;
}

// 입금 여럿의 후보. 입금 번호 → [{ id, name, stopped, why: ['name', …] }]. 거래처를 정했거나 취소한 입금은 빈 배열이다.
// 근거가 많은 것부터, 같으면 REASONS 의 순서로.
export async function suggestPartners(db, payments) {
  const open = payments.filter((p) => p.partner_id === null && !p.cancelled);
  const out = new Map(payments.map((p) => [p.id, []]));
  if (open.length === 0) return out;
  const partners = (await listPartners(db)).filter((p) => p.kind !== 'supplier');
  const { dues } = await dueBoard(db);
  const remembered = new Map();   // 가장 최근에 정한 것이 먼저 온다
  for (const d of await decidedPayers(db)) {
    const key = payerKey(d.payer_name);
    if (!remembered.has(key)) remembered.set(key, d.partner_id);
  }
  const byBalance = Map.groupBy(dues, (d) => String(d.balance));
  const names = partners.map((p) => [p, payerKey(p.name)]);
  const order = Object.keys(REASONS);
  for (const payment of open) {
    const key = payerKey(payment.payer_name);
    const owing = new Set((byBalance.get(String(payment.amount)) ?? []).map((d) => d.partner_id));
    const found = names.map(([p, name]) => ({
      id: p.id, name: p.name, stopped: Boolean(p.stopped_at),
      why: [name === key && 'name', remembered.get(key) === p.id && 'remembered', owing.has(p.id) && 'amount'].filter(Boolean),
    })).filter((c) => c.why.length > 0);
    found.sort((a, b) => b.why.length - a.why.length || order.indexOf(a.why[0]) - order.indexOf(b.why[0]));
    out.set(payment.id, found);
  }
  return out;
}
