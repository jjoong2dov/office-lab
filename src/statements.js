// 잔액표: 한 거래처의 시작 전 잔액부터 기준일의 잔액까지. 세는 것은 buildStatement 한 곳뿐이고 화면, 내려받기, 확정, 다시 세기가 모두 이것을 쓴다.
// partner_statements 를 읽고 쓰는 일은 이 파일에만 둔다. 확정한 표는 고치지 않고 새 버전을 더한다.
// 오간 것은 dues.js 의 DUE_MOVES 와 payments.js 의 RECEIVED, WRITEOFFS 다. 충당은 우리끼리 옮긴 것이라 넣지 않는다.
// 금액은 BigInt 로만 셈하고, 글자로 넘긴다.
import { isDay } from './approval-delegation.js';
import { record } from './audit.js';
import { withTransaction } from './db.js';
import { DUE_KINDS, DUE_MOVES } from './dues.js';
import { findPartner } from './items.js';
import { RECEIVED, WRITEOFFS } from './payments.js';
import { todayInSeoul } from './stock.js';

export const STATEMENT_NOTICE = '거래처와 잔액을 맞추어 보는 자료입니다. 법적인 확인서가 아닙니다.';
const LINE_KINDS = { ...DUE_KINDS, payment: '입금', writeoff: '차액 정리' };

// 업무 오류. status 는 응답 코드, message 는 화면에 보여 줄 말이다.
export class StatementError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const fail = (status, message) => { throw new StatementError(status, message); };

// 기간을 읽는다. 오지 않은 칸은 기본값(이번 달 1일부터 오늘)이다.
export async function readPeriod(db, { from, to } = {}) {
  const today = await todayInSeoul(db);
  const asOf = to === undefined ? today : to;
  if (!isDay(asOf)) fail(400, '끝나는 날은 실제로 있는 날을 YYYY-MM-DD 로 적어 주세요.');
  const start = from === undefined ? `${asOf.slice(0, 7)}-01` : from;
  if (!isDay(start)) fail(400, '시작하는 날은 실제로 있는 날을 YYYY-MM-DD 로 적어 주세요.');
  if (asOf > today) fail(400, '끝나는 날은 오늘까지만 됩니다.');
  if (start > asOf) fail(400, '시작하는 날은 끝나는 날보다 뒤일 수 없습니다.');
  return { from: start, asOf };
}

// 잔액표 { opening, closing, lines: [{ on, kind, label, amount, running }] }. from 앞의 것은 모두 opening 에 더한다.
// 한 문장으로 읽으므로 읽는 사이에 들어온 기록이 반만 섞이지 않는다. 같은 날은 적은 순서다.
export async function buildStatement(db, { partnerId, from, asOf }) {
  const { rows } = await db.query(
    `SELECT to_char(m.on_day, 'YYYY-MM-DD') AS on_day, m.kind, m.id, m.amount
       FROM (SELECT 1 AS source, d.id, d.partner_id, d.kind, d.on_day, d.amount, d.created_at FROM (${DUE_MOVES}) d
             UNION ALL SELECT 2, p.id, p.partner_id, 'payment', p.on_day, -p.amount, p.created_at FROM (${RECEIVED}) p
             UNION ALL SELECT 3, w.id, w.partner_id, 'writeoff', w.on_day, -w.amount, w.created_at FROM (${WRITEOFFS}) w) m
      WHERE m.partner_id = $1 AND m.on_day <= $2::date ORDER BY m.on_day, m.created_at, m.source, m.id`, [partnerId, asOf]);
  let running = 0n;
  let opening = 0n;
  const lines = [];
  for (const m of rows) {
    running += BigInt(m.amount);
    if (m.on_day < from) opening = running;
    else lines.push({ on: m.on_day, kind: m.kind, label: `${LINE_KINDS[m.kind]} ${m.id}번`, amount: m.amount, running: String(running) });
  }
  return { opening: String(opening), closing: String(running), lines };
}

// ── 확정 ─────────────────────────────────────
// 화면의 숫자가 아니라 지금 다시 센 것을 저장하고 번호를 돌려준다. 같은 거래처·기간은 하나씩 차례로 확정해 버전이 겹치지 않는다.
export async function freezeStatement(pool, { partnerId, from, asOf, req }) {
  return withTransaction(pool, async (client) => {
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`statement ${partnerId} ${from} ${asOf}`]);
    const partner = await findPartner(client, partnerId);
    const { opening, closing, lines } = await buildStatement(client, { partnerId, from, asOf });
    const { rows: [{ version }] } = await client.query(
      'SELECT coalesce(max(version), 0) + 1 AS version FROM partner_statements WHERE partner_id = $1 AND from_on = $2 AND as_of = $3', [partnerId, from, asOf]);
    const { rows: [{ id }] } = await client.query(
      `INSERT INTO partner_statements(partner_id, partner_name, from_on, as_of, version, opening, closing, lines, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
      [partnerId, partner.name, from, asOf, version, opening, closing, JSON.stringify(lines), req.user.id]);
    await record(client, req, {
      action: 'statement.create', resourceType: 'statement', resourceId: id, detail: { partner_id: Number(partnerId), version },
    });
    return id;
  });
}

const STATEMENTS = `SELECT s.id, s.partner_id, s.partner_name, to_char(s.from_on, 'YYYY-MM-DD') AS from_on, to_char(s.as_of, 'YYYY-MM-DD') AS as_of,
            s.version, s.opening, s.closing, s.lines, s.created_at, u.display_name AS creator
       FROM partner_statements s JOIN users u ON u.id = s.created_by`;

// 이 거래처의 확정한 표. 최근 것부터.
export async function listStatements(db, partnerId) {
  return (await db.query(`${STATEMENTS} WHERE s.partner_id = $1 ORDER BY s.id DESC`, [partnerId])).rows;
}

// 견줄 때는 날짜·종류·금액만 본다. 같은 날 안의 순서와 번호는 보지 않는다.
const numbersOf = (s) => [s.opening, s.closing, ...s.lines.map((l) => `${l.on} ${l.kind} ${l.amount}`).sort()].join('\n');

// 확정한 표 하나와, 같은 기간을 지금 다시 센 것(now), 둘이 다른지(changed). 없으면 null.
export async function findStatement(db, id) {
  if (!/^\d{1,15}$/.test(String(id))) return null;
  const { rows: [saved] } = await db.query(`${STATEMENTS} WHERE s.id = $1`, [id]);
  if (!saved) return null;
  const now = await buildStatement(db, { partnerId: saved.partner_id, from: saved.from_on, asOf: saved.as_of });
  return { ...saved, now, changed: numbersOf(saved) !== numbersOf(now) };
}
