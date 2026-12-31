// 비품 빌려 쓰기 (55편): assets 와 asset_loans 를 읽고 바꾸는 일은 이 파일에만 둔다.
// 돌려줬다는 말(returning)은 돌아온 것이 아니다. 담당이 받아야(returned) 돌아온 것이다.
// 겹치는 예약을 마지막에 막는 것은 DB 의 배제 제약이다. 누가 할 수 있는지는 policy.js 가 정한다.
// 기록(audit_events)에 둔 곳과 상태 메모는 넣지 않는다. 오늘은 DB 시계, 한국 날짜이고, 날짜는 'YYYY-MM-DD' 글자다.
import { isDay } from './approval-delegation.js';
import { addDays } from './attendance.js';
import { record } from './audit.js';
import { readTx, withTransaction } from './db.js';
import { TODAY, employed } from './employed.js';
import { countInto } from './menu-counts.js';
import { canCancelLoan, canManageAssets, canReceiveLoan, canReturnLoan } from './policy.js';

export const AHEAD_DAYS = 60;   // 시작하는 날도 돌려줄 날도 오늘부터 며칠 뒤까지인가 (그 마지막 날도 된다)
export const MAX_DAYS = 30;     // 한 번에 며칠까지. 시작하는 날과 돌려줄 날을 모두 센다
export const CODE_MAX = 20;
export const NAME_MAX = 60;
export const TEXT_MAX = 200;    // 비고, 둔 곳, 상태 메모
export const HISTORY_MAX = 50;  // 지난 기록을 몇 건까지 보여 주나

// 업무 오류. status 는 응답 코드, message 는 화면에 보여 줄 말이다.
export class AssetError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const fail = (status, message) => { throw new AssetError(status, message); };

const toId = (v) => (/^\d{1,15}$/.test(String(v)) ? String(v) : null);
const period = (l) => `${l.from_on} ~ ${l.due_on}`;

// ── 읽기 ─────────────────────────────────────
export async function assetClock(db) {
  const { rows: [{ today }] } = await db.query(`SELECT to_char(${TODAY}, 'YYYY-MM-DD') AS today`);
  return { today, last: addDays(today, AHEAD_DAYS) };
}

// is_late: 아직 쓰는 중인데 돌려줄 날이 지났다. 반납 확인 중이면 담당 차례이므로 늦은 것이 아니다.
// is_over: 내주지 않은 채 기간이 지나간 예약.
const LOAN = `
  SELECT l.id, l.asset_id, l.user_id, l.status, to_char(l.from_on, 'YYYY-MM-DD') AS from_on, to_char(l.due_on, 'YYYY-MM-DD') AS due_on,
         l.handed_at, l.returned_place, l.returned_at, l.received_at, l.condition_note, l.cancelled_at,
         l.status = 'out' AND l.due_on < ${TODAY} AS is_late,
         l.status = 'booked' AND l.due_on < ${TODAY} AS is_over,
         u.display_name AS user_name, u.status = 'left' AS user_left, h.display_name AS handed_name, c.display_name AS received_name
    FROM asset_loans l JOIN users u ON u.id = l.user_id
    LEFT JOIN users h ON h.id = l.handed_by LEFT JOIN users c ON c.id = l.received_by`;

const isHeld = (l) => l.status === 'out' || l.status === 'returning';
const isWaiting = (l) => l.status === 'booked' && !l.is_over;

// 비품 한 대의 지금. now 는 들고 있는 사람의 대여이고, 없으면 오늘이 기간에 든 예약이다. next 는 그다음 예약.
function situation(asset, loans, today) {
  const waiting = loans.filter(isWaiting).sort((a, b) => (a.from_on < b.from_on ? -1 : 1));
  const now = loans.find(isHeld) ?? waiting.find((l) => l.from_on <= today) ?? null;
  return {
    ...asset, now, next: waiting.find((l) => l !== now) ?? null,
    state: !asset.active ? 'off' : now?.status ?? 'free',
    late: Boolean(now?.is_late),
  };
}

// 모든 비품. 늦은 것과 담당이 확인할 것이 먼저이고, 나머지는 코드 순서다. 늦은 날수로는 줄을 세우지 않는다.
export async function listAssets(pool) {
  return readTx(pool, async (db) => {
    const { today } = await assetClock(db);
    const { rows: assets } = await db.query('SELECT id, code, name, note, active FROM assets ORDER BY code');
    const { rows: loans } = await db.query(`${LOAN} WHERE l.status IN ('booked', 'out', 'returning')`);
    const byAsset = Map.groupBy(loans, (l) => l.asset_id);
    const rank = (a) => (a.late || a.state === 'returning' ? 0 : a.state === 'off' ? 2 : 1);
    return assets.map((a) => situation(a, byAsset.get(a.id) ?? [], today)).sort((a, b) => rank(a) - rank(b));
  });
}

// 한 대와 앞으로의 예약, 지난 기록(최근 것부터). 없으면 null.
export async function loadAsset(pool, assetId) {
  const id = toId(assetId);
  if (id === null) return null;
  return readTx(pool, async (db) => {
    const { rows: [asset] } = await db.query('SELECT id, code, name, note, active FROM assets WHERE id = $1', [id]);
    if (!asset) return null;
    const { today } = await assetClock(db);
    const { rows: open } = await db.query(`${LOAN} WHERE l.asset_id = $1 AND l.status IN ('booked', 'out', 'returning') ORDER BY l.from_on`, [id]);
    const { rows: past } = await db.query(
      `${LOAN} WHERE l.asset_id = $1 AND (l.status IN ('returned', 'cancelled') OR (l.status = 'booked' AND l.due_on < ${TODAY}))
        ORDER BY l.from_on DESC, l.id DESC LIMIT ${HISTORY_MAX + 1}`, [id]);
    return {
      ...situation(asset, open, today), holder: open.find(isHeld) ?? null, waiting: open.filter(isWaiting),
      past: past.slice(0, HISTORY_MAX), hasMore: past.length > HISTORY_MAX,
    };
  });
}

// 대여 한 건이 어느 비품의 것인가. 없으면 null.
export async function assetOfLoan(db, loanId) {
  const id = toId(loanId);
  if (id === null) return null;
  return (await db.query('SELECT asset_id FROM asset_loans WHERE id = $1', [id])).rows[0]?.asset_id ?? null;
}

// 메뉴의 비품 옆 숫자: 반납 확인 중인 것. 담당에게만.
export function withAssets(pool) {
  return async (req, res, next) => {
    if (canManageAssets(req.user)) {
      await countInto(pool, req, 'assets', async (db) => (await db.query(`SELECT count(*)::int AS n FROM asset_loans WHERE status = 'returning'`)).rows[0].n);
    }
    next();
  };
}

// 이 사람에게서 아직 돌아오지 않은 것 (56편). 반납 확인 중도 담당이 받기 전이므로 들어간다. 둔 곳은 읽지 않는다.
export async function listHeldBy(db, userId) {
  return (await db.query(
    `SELECT l.asset_id, a.code, a.name, l.status, to_char(l.due_on, 'YYYY-MM-DD') AS due_on, l.handed_at
       FROM asset_loans l JOIN assets a ON a.id = l.asset_id
      WHERE l.user_id = $1 AND l.status IN ('out', 'returning') ORDER BY l.due_on, a.code`, [userId])).rows;
}

// 이 사람이 오늘까지 돌려줘야 하는 것 (57편). 반납했어요를 누른 것은 담당 차례이므로 빠진다.
export async function listToReturn(db, userId) {
  const { today } = await assetClock(db);
  return (await listHeldBy(db, userId)).filter((l) => l.status === 'out' && l.due_on <= today);
}

// ── 쓰기 ─────────────────────────────────────
// 글 한 줄을 다듬고 길이를 본다. 글자 수는 DB 의 char_length 와 같게 센다.
function readText(raw, { name, max, min = 1 }) {
  const text = raw.replace(/\s+/g, ' ').trim();
  if ([...text].length < min || [...text].length > max) fail(400, `‘${name}’ 칸을 ${min ? `1~${max}자로` : `${max}자까지만`} 적어 주세요.`);
  if (/\p{Cc}/u.test(text)) fail(400, `‘${name}’ 칸에 쓸 수 없는 글자가 있습니다.`);
  return text;
}

// 비품을 넣는다. 번호를 돌려준다.
export async function createAsset(pool, { values, req }) {
  if (!canManageAssets(req.user)) fail(403, '비품 담당만 비품을 넣을 수 있습니다.');
  const code = values.code.trim().toUpperCase();
  if (!/^[A-Z0-9][A-Z0-9-]*$/.test(code) || code.length > CODE_MAX) fail(400, `‘코드’ 칸은 영문자·숫자·- 로 ${CODE_MAX}자까지 적어 주세요. (예: NB-04)`);
  const name = readText(values.name, { name: '이름', max: NAME_MAX });
  const note = readText(values.note, { name: '비고', max: TEXT_MAX, min: 0 });
  return withTransaction(pool, async (client) => {
    const { rows: [made] } = await client.query(
      'INSERT INTO assets(code, name, note) VALUES ($1, $2, $3) ON CONFLICT (code) DO NOTHING RETURNING id', [code, name, note]);
    if (!made) fail(409, `${code} 은(는) 이미 있는 코드입니다. 한 대마다 다른 코드를 붙여 주세요.`);
    await record(client, req, { action: 'asset.create', resourceType: 'asset', resourceId: made.id });
    return made.id;
  });
}

// 비품 줄을 잠근다. 예약·내주기·받기·쓰지 않음은 모두 이것을 먼저 하므로 같은 비품의 일은 차례로 된다.
async function lockAsset(client, assetId) {
  const { rows: [asset] } = await client.query('SELECT id, code, active FROM assets WHERE id = $1 FOR NO KEY UPDATE', [assetId]);
  return asset ?? fail(404, '없는 비품입니다.');
}

// 쓰지 않음(수리·폐기)과 다시 쓰기
export async function setActive(pool, { assetId, active, req }) {
  if (!canManageAssets(req.user)) fail(403, '비품 담당만 바꿀 수 있습니다.');
  if (active !== '1' && active !== '0') fail(400, '쓰지 않음으로 바꿀지 다시 쓸지 골라 주세요.');
  const on = active === '1';
  await withTransaction(pool, async (client) => {
    const asset = await lockAsset(client, assetId);
    if (asset.active === on) fail(409, on ? '이미 쓰고 있는 비품입니다.' : '이미 쓰지 않는 비품입니다.');
    if (!on) {
      const { rows: [busy] } = await client.query(
        `${LOAN} WHERE l.asset_id = $1 AND (l.status IN ('out', 'returning') OR (l.status = 'booked' AND l.due_on >= ${TODAY}))
          ORDER BY l.status = 'booked', l.from_on LIMIT 1`, [asset.id]);
      if (busy) {
        fail(409, isHeld(busy) ? `${busy.user_name} 님에게서 아직 돌아오지 않아 쓰지 않음으로 바꿀 수 없습니다. 먼저 받아 주세요.`
          : `앞으로의 예약(${busy.user_name}, ${period(busy)})이 있어 쓰지 않음으로 바꿀 수 없습니다. 먼저 예약을 취소해 주세요.`);
      }
    }
    await client.query('UPDATE assets SET active = $2 WHERE id = $1', [asset.id, on]);
    await record(client, req, { action: 'asset.active', resourceType: 'asset', resourceId: asset.id, detail: { active: on } });
  });
}

// 예약한다. 날짜가 규칙에 안 맞으면 400, 쓰지 않는 비품이거나 기간이 겹치면 409.
export async function bookAsset(pool, { assetId, values, req }) {
  const { from_on: from, due_on: due } = values;
  if (!isDay(from) || !isDay(due)) fail(400, '시작하는 날과 돌려줄 날은 실제로 있는 날로 적어 주세요.');
  if (due < from) fail(400, '돌려줄 날은 시작하는 날과 같거나 그 뒤여야 합니다.');
  if (due > addDays(from, MAX_DAYS - 1)) fail(400, `한 번에 ${MAX_DAYS}일까지 빌릴 수 있습니다. 시작하는 날과 돌려줄 날을 모두 셉니다.`);
  try {
    await withTransaction(pool, async (client) => {
      const asset = await lockAsset(client, assetId);
      const { today, last } = await assetClock(client);
      if (from < today || due > last) fail(400, `오늘(${today})부터 ${AHEAD_DAYS}일 뒤(${last})까지의 날만 고를 수 있습니다.`);
      if (!asset.active) fail(409, '쓰지 않는 비품이라 예약할 수 없습니다.');
      const { rows: [made] } = await client.query(
        'INSERT INTO asset_loans(asset_id, user_id, from_on, due_on) VALUES ($1, $2, $3::date, $4::date) RETURNING id', [asset.id, req.user.id, from, due]);
      await record(client, req, { action: 'asset.book', resourceType: 'asset_loan', resourceId: made.id });
    });
  } catch (e) {
    if (e.code !== '23P01') throw e;
    const { rows } = await pool.query(
      `${LOAN} WHERE l.asset_id = $1 AND l.status IN ('booked', 'out', 'returning') AND l.from_on <= $3::date AND l.due_on >= $2::date ORDER BY l.from_on`,
      [assetId, from, due]);
    fail(409, rows.length ? `이미 잡힌 기간과 겹칩니다: ${rows.map((l) => `${period(l)} (${l.user_name})`).join(', ')}. 돌려줄 날도 빌린 날로 셉니다.`
      : '겹치는 예약이 있었는데 그사이 없어졌습니다. 다시 예약해 보세요.');
  }
}

// 하는 일마다: 누가, 어떤 상태에서, 할 수 없는 사람에게 할 말, 받는 글, 바꾸는 칸(v.actor 는 하는 사람, v.body 는 적은 글).
const MOVES = {
  hand: { from: ['booked'], can: canManageAssets, denied: () => '비품 담당만 내줄 수 있습니다.', set: `status = 'out', handed_by = v.actor, handed_at = clock_timestamp()` },
  return: {
    from: ['out'], can: canReturnLoan, denied: () => '빌린 사람만 ‘반납했어요’를 누를 수 있습니다. 담당은 물건을 받고 ‘받았음’을 누릅니다.',
    text: ['place', '어디에 두었는지'], set: `status = 'returning', returned_place = v.body, returned_at = clock_timestamp()`,
  },
  receive: {
    from: ['out', 'returning'], can: canReceiveLoan,
    denied: (user) => (canManageAssets(user) ? '자기가 빌린 것은 받을 수 없습니다. 다른 비품 담당이 받아야 합니다.' : '비품 담당만 받을 수 있습니다.'),
    text: ['condition_note', '상태'], set: `status = 'returned', received_by = v.actor, received_at = clock_timestamp(), condition_note = v.body`,
  },
  cancel: { from: ['booked'], can: canCancelLoan, denied: () => '예약한 사람과 비품 담당만 취소할 수 있습니다.', set: `status = 'cancelled', cancelled_at = clock_timestamp()` },
};
export const KINDS = Object.keys(MOVES);

// 지금 내줄 수 없는 까닭. 내줄 수 있으면 null. holder 는 그 비품을 들고 있는 대여(없으면 null)다. 화면과 처리가 같이 쓴다.
export function handBlock(loan, holder, today) {
  if (holder) return `${holder.user_name} 님에게서 아직 돌아오지 않았습니다(${holder.status === 'returning' ? '반납 확인 중' : '쓰는 중'}, 돌려줄 날 ${holder.due_on}). 먼저 받아야 내줄 수 있습니다.`;
  if (loan.from_on > today) return `시작하는 날(${loan.from_on}) 전에는 내줄 수 없습니다.`;
  if (loan.is_over) return '기간이 지난 예약입니다. 다시 예약해야 내줄 수 있습니다.';
  if (loan.user_left) return '예약한 사람이 퇴사했습니다. 예약을 취소해 주세요.';
  return null;
}

// 대여 한 건에 한 가지 일을 한다. 할 수 없는 사람이면 403, 순서에 안 맞으면 409, 글이 비었으면 400.
// 잠근 뒤에 상태를 다시 보므로, 동시에 와도 뒤에 온 것은 앞의 결과를 보고 거절된다.
export async function moveLoan(pool, { loanId, kind, values, req }) {
  const move = MOVES[kind];
  await withTransaction(pool, async (client) => {
    await lockAsset(client, await assetOfLoan(client, loanId));
    const { rows: [loan] } = await client.query(`${LOAN} WHERE l.id = $1`, [loanId]);
    if (!move.can(req.user, loan)) fail(403, move.denied(req.user));
    if (!move.from.includes(loan.status)) fail(409, '지금 상태에서는 할 수 없는 일입니다. 그사이에 바뀌었을 수 있으니 아래의 지금 상태를 봐 주세요.');
    if (kind === 'hand') {
      const { rows: [holder] } = await client.query(`${LOAN} WHERE l.asset_id = $1 AND l.status IN ('out', 'returning')`, [loan.asset_id]);
      const block = handBlock(loan, holder ?? null, (await assetClock(client)).today);
      if (block) fail(409, block);
      // 저장이 끝날 때까지 퇴사 처리와 섞이지 않게 빌리는 사람의 줄을 잠근다.
      const { rowCount } = await client.query(`SELECT 1 FROM users u WHERE u.id = $1 AND ${employed('u')} FOR SHARE`, [loan.user_id]);
      if (rowCount === 0) fail(409, '예약한 사람이 퇴사했습니다. 예약을 취소해 주세요.');
    }
    const text = move.text ? readText(values[move.text[0]], { name: move.text[1], max: TEXT_MAX }) : null;
    await client.query(
      `UPDATE asset_loans l SET ${move.set} FROM (SELECT $2::bigint AS actor, $3::text AS body) v WHERE l.id = $1`, [loan.id, req.user.id, text]);
    await record(client, req, { action: `asset.${kind}`, resourceType: 'asset_loan', resourceId: loan.id });
  });
}
