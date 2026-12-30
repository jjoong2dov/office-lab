// 한눈에 보기: 시즌 5의 숫자를 모은 칸. 칸의 숫자도, 거래처마다의 합도, 한 건 목록도 모두 rows 하나를 더한 것이다.
// 여기서 새로 세지 않는다. 앞 편들의 함수가 준 줄을 고르고 모양만 맞춘다. 금액은 BigInt 다.
// 부르는 쪽이 can 을 먼저 보고, 볼 수 없는 칸은 rows 도 missing 도 부르지 않는다.
import { DUE_KINDS, dueBoard } from './dues.js';
import { groupRows, lossRows, marginRows, sumLosses, sumRows } from './margins.js';
import { listBills, sentPayouts } from './payables.js';
import { listPayments } from './payments.js';
import { canReadDues, canReadPayables, canReadSales, canSeeCost } from './policy.js';
import { SALE_KINDS, listSales, unrecordedShipments } from './sales.js';

export const NO_PARTNER = { id: '0', name: '모르는 돈' };
const NO_TAX = '부가세 뺌';
const WITH_TAX = '부가세 넣음';
export const sumAmounts = (rows) => rows.reduce((sum, r) => sum + r.amount, 0n);

const num = (n) => n.toLocaleString('ko-KR');
const within = (day, { from, to }) => day >= from && day <= to;

// ── 앞 편들의 줄을 칸의 줄로 ─────────────────────────
const dueRows = (pick, amountOf, dayOf) => async (db) => (await dueBoard(db)).dues.filter(pick).map((d) => ({
  partner_id: d.partner_id, partner_name: d.partner_now, amount: amountOf(BigInt(d.balance)),
  link: `/dues/${d.id}`, label: `받을 돈 ${d.id}번 · ${DUE_KINDS[d.kind]}`, on: dayOf(d),
}));

const paymentRows = (pick, amountOf) => async (db, range) => (await listPayments(db)).payments.filter((p) => pick(p, range)).map((p) => ({
  partner_id: p.partner_id ?? NO_PARTNER.id, partner_name: p.partner ?? NO_PARTNER.name, amount: BigInt(amountOf(p)),
  link: `/payments/${p.id}`, label: `입금 ${p.id}번 · ${p.payer_name}`, on: p.paid_on,
}));

async function saleRows(db, range) {
  const sales = await listSales(db, range.from.slice(0, 7));
  return sales.filter((a) => within(a.sold_on, range)).map((a) => ({
    partner_id: a.partner_id, partner_name: a.partner_now, amount: BigInt(a.amount),
    link: `/sales/${a.id}`, label: `판매 ${a.id}번 · ${SALE_KINDS[a.kind]}${a.order_no ? ` · ${a.order_no}` : ''}`, on: a.sold_on,
  }));
}

// 원가를 모르는 판매는 줄이 없다. 몇 건인지는 missing 이 알린다.
async function marginItems(db, range) {
  return groupRows(await marginRows(db, range), (r) => r.sale_id).filter((g) => g.unknown === 0).map((g) => {
    const s = g.rows[0];
    const goods = s.item_id === null ? '' : ` · ${s.item_name}${g.rows.length > 1 ? ` 외 ${g.rows.length - 1}` : ''}`;
    return {
      partner_id: s.partner_id, partner_name: s.partner_now, amount: g.margin,
      link: `/margins/${g.key}`, label: `판매 ${g.key}번 · ${SALE_KINDS[s.kind]}${goods}`, on: s.on,
    };
  });
}

const lossItems = async (db, range) => (await lossRows(db, range)).filter((l) => l.cost !== null).map((l) => ({
  partner_id: l.partner_id, partner_name: l.partner_now, amount: l.cost,
  link: `/margins/losses?month=${l.on.slice(0, 7)}#loss-${l.id}`, label: `${l.item_name} ${num(l.discard_qty)}${l.unit} 버림`, on: l.on,
}));

const billRows = async (db) => (await listBills(db)).bills.filter((b) => BigInt(b.left) !== 0n).map((b) => ({
  partner_id: b.partner_id, partner_name: b.partner_now, amount: BigInt(b.left), link: `/bills/${b.id}`, label: `명세서 ${b.bill_no}`, on: b.due_on,
}));

const payoutRows = async (db, range) => (await sentPayouts(db, range)).map((p) => ({
  partner_id: p.partner_id, partner_name: p.partner_now, amount: BigInt(p.amount),
  link: `/bills/${p.bill_id}#payout-${p.id}`, label: `지급 ${p.id}번 · 명세서 ${p.bill_no}`, on: p.sent_on,
}));

// ── 숫자에 들어 있지 않은 것 (없으면 빈 글자) ──────────────────
async function unrecorded(db, range) {
  const n = (await unrecordedShipments(db)).filter((s) => within(s.shipped_on, range)).length;
  return n > 0 ? `판매로 적지 않은 출하 ${num(n)}건` : '';
}
const unknownText = (n) => (n > 0 ? `원가를 몰라 ${num(n)}건 빠짐` : '');
const unknownSales = async (db, range) => unknownText(sumRows(await marginRows(db, range)).unknown);
const unknownLosses = async (db, range) => unknownText(sumLosses(await lossRows(db, range)).unknown);
// 요청하거나 승인만 한 지급은 줄 돈에서 이미 빠졌고 보낸 돈에는 아직 없다.
async function unsentPayouts(db) {
  const { totalLeft, totalUnsent } = await listBills(db);
  const waiting = totalUnsent - totalLeft;
  return waiting > 0n ? `요청했지만 아직 안 보낸 ${num(waiting)}원 빠짐` : '';
}

// ── 칸 ──────────────────────────────────────
// kind: period 는 from 부터 to 까지 일어난 것, asof 는 지금 남아 있는 것 (from, to 를 쓰지 않는다).
// on 은 줄의 날짜가 무슨 날인지, about 은 칸에 적는 설명. 그 칸을 보는 사람이 볼 수 없는 다른 칸의 이름은 about 에 적지 않는다.
export const CARDS = [
  {
    key: 'sales', title: '판매 금액', kind: 'period', tax: NO_TAX, can: canReadSales, on: '판매 날짜',
    about: '취소와 반품을 뺀 금액', rows: saleRows, missing: unrecorded,
  },
  {
    key: 'margin', title: '판매차익', kind: 'period', tax: NO_TAX, can: canSeeCost, on: '판매 날짜',
    about: '판매 금액에서 나간 물건의 원가를 뺀 것. 회사의 이익이 아닙니다', rows: marginItems, missing: unknownSales,
  },
  {
    key: 'loss', title: '폐기 손실', kind: 'period', tax: NO_TAX, can: canSeeCost, on: '검수한 날',
    about: '반품을 살펴보고 버린 물건의 원가', rows: lossItems, missing: unknownLosses,
  },
  {
    key: 'received', title: '들어온 돈', kind: 'period', tax: WITH_TAX, can: canReadDues, on: '들어온 날',
    about: '통장에 들어온 날로 셉니다. 취소한 입금은 없습니다', rows: paymentRows((p, range) => !p.cancelled && within(p.paid_on, range), (p) => p.amount),
  },
  {
    key: 'paid', title: '보낸 돈', kind: 'period', tax: WITH_TAX, can: canReadPayables, on: '보낸 날',
    about: '은행에서 보냈다고 적은 지급', rows: payoutRows,
  },
  {
    key: 'receivable', title: '받을 돈', kind: 'asof', tax: WITH_TAX, can: canReadDues, on: '받을 날',
    about: '아직 잇지 않은 입금은 빼지 않았습니다', rows: dueRows((d) => BigInt(d.balance) > 0n, (n) => n, (d) => d.due_on),
  },
  {
    key: 'late', title: '그중 받을 날이 지난 것', kind: 'asof', tax: WITH_TAX, can: canReadDues, on: '받을 날',
    about: '받을 돈 안에 들어 있습니다', rows: dueRows((d) => d.days_late > 0, (n) => n, (d) => d.due_on),
  },
  {
    key: 'credit', title: '돌려줄 금액', kind: 'asof', tax: WITH_TAX, can: canReadDues, on: '보낸 날',
    about: '거래처에 돌려주어야 할 것. 받을 돈에서 빼지 않았습니다', rows: dueRows((d) => BigInt(d.balance) < 0n, (n) => -n, (d) => d.on_day),
  },
  {
    key: 'unlinked', title: '아직 잇지 않은 입금', kind: 'asof', tax: WITH_TAX, can: canReadDues, on: '들어온 날',
    about: '들어왔지만 어느 받을 돈의 것인지 정하지 않은 돈', rows: paymentRows((p) => BigInt(p.left) !== 0n, (p) => p.left),
  },
  {
    key: 'payable', title: '줄 돈', kind: 'asof', tax: WITH_TAX, can: canReadPayables, on: '줄 날',
    about: '명세서에서 지급을 요청한 것까지 뺀 금액', rows: billRows, missing: unsentPayouts,
  },
];

export const visibleCards = (user) => CARDS.filter((c) => c.can(user));
export const canSeeOverview = (user) => visibleCards(user).length > 0;

// 이 트랜잭션(readTx)의 때 { at, from, to }. to 는 오늘, from 은 이번 달 1일. 받을 날이 지났는지(dues.js)도 같은 now() 로 정해진다.
export async function readMoment(db) {
  const { rows: [{ at, today }] } = await db.query(`SELECT now() AS at, to_char(now() AT TIME ZONE 'Asia/Seoul', 'YYYY-MM-DD') AS today`);
  return { at, from: `${today.slice(0, 7)}-01`, to: today };
}

// 칸 하나를 읽는다: { rows, total, missingText }
export async function readCard(db, card, range) {
  const rows = await card.rows(db, range);
  return { rows, total: sumAmounts(rows), missingText: card.missing ? await card.missing(db, range) : '' };
}

// 거래처마다 [{ id, name, count, amount }]. 금액이 큰 것부터.
export function byPartner(rows) {
  return [...Map.groupBy(rows, (r) => r.partner_id)]
    .map(([id, list]) => ({ id, name: list[0].partner_name, count: list.length, amount: sumAmounts(list) }))
    .sort((a, b) => (a.amount < b.amount ? 1 : a.amount > b.amount ? -1 : 0));
}
