// 계좌 변경 확인 (95편): account_changes, account_change_checks 를 읽고 바꾸는 일은 이 파일에만 둔다.
// 확인됐는지는 checkState 하나가 정한다. 목록, 한 건, 홈, 메뉴의 숫자, 끝냄, 지급 화면이 같이 쓴다. 닫은 것은 다시 정하지 않고 closed_state 를 쓴다.
// 앱은 거래처의 계좌를 바꾸지 않고, 돈을 보내거나 막지 않는다. 계좌는 뒤 네 자리만 받고, 글에 번호를 적으면 받지 않는다.
// 누가 볼 수 있는지는 policy.js 의 canSeeAccountChanges 다. 기록(audit_events)에 거래처 이름, 뒷자리, 적은 글은 넣지 않는다.
// 잠그는 순서는 거래처나 요청의 줄 → 사용자다. 날은 한국 날짜, 시각은 DB 시계다. 업무 오류는 TaskError 다.
import { isDay } from './approval-delegation.js';
import { record } from './audit.js';
import { readTx, withTransaction } from './db.js';
import { TODAY, employed } from './employed.js';
import { countInto } from './menu-counts.js';
import { isKey } from './orders.js';
import { canSeeAccountChanges } from './policy.js';
import { todayInSeoul } from './stock.js';
import { TaskError, readText } from './tasks.js';

export const CAME_BY = { mail: '메일', phone: '전화', message: '문자나 메신저', paper: '종이' };
export const VIAS = { known: '전부터 알던 연락처', given: '바뀌었다는 연락에 적혀 있던 연락처' };
export const RESULTS = { yes: '맞다고 함', no: '그런 적 없다고 함', none: '연락이 안 됨' };
export const NOTE_MAX = 100;
export const REASON_MAX = 200;
export const DENIED_DAYS = 180;   // 그런 적 없다고 한 것을 적은 지 이만큼이 안 지났으면 지급 화면에서 알린다
const DIGITS_MAX = 8;             // 글에서 숫자가 이보다 많이 이어지면 계좌나 전화번호로 본다

// fresh 면 화면을 새 submit_key 로 다시 그린다. hidden 이면 있지만 볼 수 없는 것이다.
const fail = (status, message, more = {}) => { throw Object.assign(new TaskError(status, message), more); };
const isId = (v) => /^\d{1,15}$/.test(String(v));

// ── 규칙 (DB 도 시계도 쓰지 않는다) ─────────────────────
// 전부터 알던 연락처(known)로 물은 것만 본다. 한 번이라도 그런 적 없다고 했으면 뒤에 맞다고 해도 풀리지 않는다.
// 지금 규칙에서는 누가 물었든 된다. 적은 사람(created_by)과 물은 사람(checked_by)은 받기만 하고 보지 않는다.
export function checkState({ checks }) {
  const known = checks.filter((c) => c.via === 'known');
  if (known.some((c) => c.result === 'no')) return 'denied';
  return known.some((c) => c.result === 'yes') ? 'verified' : 'unverified';
}

// 지급 화면에서 알릴 것인가. denied_days 는 그런 적 없다고 마지막으로 적은 지 며칠인지, 그런 적이 없으면 null.
export function warnsPayment({ status, state, denied_days: days }) {
  return (status === 'open' && state !== 'verified') || (days !== null && days < DENIED_DAYS);
}

// 계좌나 전화번호로 보이는가. 붙임표와 빈칸은 빼고 센다. 전각 숫자나 보이지 않는 글자를 끼운 것도 같다.
const LONG_NUMBER = new RegExp(`\\p{Nd}{${DIGITS_MAX + 1}}`, 'u');
export const hasLongNumber = (text) => LONG_NUMBER.test(text.normalize('NFKC').replace(/[\s\p{Pd}\p{Cf}\u2212]/gu, ''));

// ── 읽기 ─────────────────────────────────────
const CHANGES = `
  SELECT c.id::int AS id, c.partner_id::int AS partner_id, p.name AS partner_name, c.came_by, to_char(c.came_on, 'YYYY-MM-DD') AS came_on, c.tail, c.note,
         c.status, c.cancel_reason, c.closed_state, c.closed_at, c.rev, c.created_by::int AS created_by, c.created_at,
         u.display_name AS creator, u.title AS creator_title, cu.display_name AS closer, cu.title AS closer_title, k.checks, k.denied_days
    FROM account_changes c JOIN partners p ON p.id = c.partner_id JOIN users u ON u.id = c.created_by LEFT JOIN users cu ON cu.id = c.closed_by
    CROSS JOIN LATERAL (
      SELECT coalesce(json_agg(json_build_object('via', x.via, 'result', x.result, 'checked_by', x.checked_by) ORDER BY x.id), '[]') AS checks,
             ${TODAY} - max((x.created_at AT TIME ZONE 'Asia/Seoul')::date) FILTER (WHERE x.via = 'known' AND x.result = 'no') AS denied_days
        FROM account_change_checks x WHERE x.change_id = c.id) k`;

const judge = (c) => ({ ...c, state: c.status === 'open' ? checkState(c) : c.closed_state });
const isTodo = (c) => c.status === 'open' && c.state !== 'verified';
const deniedFirst = (a, b) => (b.state === 'denied') - (a.state === 'denied');

export const BOXES = { todo: '확인할 것', all: '모두' };

// 안 끝났고 확인 안 된 것과 그런 적 없다고 한 것. 그런 적 없다고 한 것부터, 먼저 적은 것부터.
const listTodo = async (db) => (await db.query(`${CHANGES} WHERE c.status = 'open' ORDER BY c.id`)).rows.map(judge).filter(isTodo).sort(deniedFirst);

// 볼 수 있는지는 부르는 쪽이 이미 봤다.
export async function listAccountChanges(pool, box) {
  return readTx(pool, async (db) => ({
    today: await todayInSeoul(db),
    changes: box === 'todo' ? await listTodo(db) : (await db.query(`${CHANGES} ORDER BY c.id DESC`)).rows.map(judge),
  }));
}

// 홈에 나올 것. 경영지원팀이면 모두 같은 것을 본다.
export const listAccountTodos = async (db, user) => (canSeeAccountChanges(user) ? listTodo(db) : []);

// 메뉴의 계좌 변경 확인 옆 숫자. 홈에 나오는 것과 같다.
export function withAccountChanges(pool) {
  return async (req, res, next) => {
    if (canSeeAccountChanges(req.user)) await countInto(pool, req, 'account', async (db) => (await listAccountTodos(db, req.user)).length);
    next();
  };
}

// 이 거래처에 지급할 때 알릴 것. 그런 적 없다고 한 것부터. 지급을 막지는 않는다.
export const listPaymentWarnings = async (db, partnerId) => (
  await db.query(`${CHANGES} WHERE c.partner_id = $1 ORDER BY c.id`, [partnerId])).rows.map(judge).filter(warnsPayment).sort(deniedFirst);

// 새로 적는 화면: 사는 곳들과, 그곳에 안 끝난 요청이 몇 건 있는지
export async function loadNewChange(pool) {
  return readTx(pool, async (db) => ({
    today: await todayInSeoul(db),
    partners: (await db.query(
      `SELECT p.id::int AS id, p.name, p.stopped_at, (SELECT count(*)::int FROM account_changes c WHERE c.partner_id = p.id AND c.status = 'open') AS open_changes
         FROM partners p WHERE p.kind IN ('supplier', 'both') ORDER BY p.stopped_at IS NOT NULL, p.name`)).rows,
  }));
}

// 하나와 물어본 기록(asked), 같은 거래처의 안 끝난 다른 요청(others). 없거나 볼 수 없으면 found 가 null 이고, 있는데 볼 수 없으면 hidden 이 true 다.
export async function loadAccountChange(pool, user, id) {
  if (!isId(id)) return { found: null, hidden: false };
  return readTx(pool, async (db) => {
    const { rows: [change] } = await db.query(`${CHANGES} WHERE c.id = $1`, [id]);
    if (!change || !canSeeAccountChanges(user)) return { found: null, hidden: Boolean(change) };
    const { rows: asked } = await db.query(
      `SELECT x.via, x.result, x.note, x.created_at, u.display_name AS checker, u.title AS checker_title
         FROM account_change_checks x JOIN users u ON u.id = x.checked_by WHERE x.change_id = $1 ORDER BY x.id`, [id]);
    const { rows: others } = await db.query(
      `SELECT id::int AS id, to_char(came_on, 'YYYY-MM-DD') AS came_on FROM account_changes WHERE partner_id = $1 AND status = 'open' AND id <> $2 ORDER BY id`, [change.partner_id, id]);
    return { found: { today: await todayInSeoul(db), change: judge(change), asked, others }, hidden: false };
  });
}

// ── 쓰기 ─────────────────────────────────────
// 이 표에 적는 모든 글은 이것으로 읽는다.
function readNote(raw, options) {
  if (hasLongNumber(raw)) fail(400, '계좌나 전화번호를 적지 마세요');
  return readText(raw, options);
}
const readChoice = (value, choices, message) => (Object.hasOwn(choices, value) ? value : fail(400, message));
function readFields(values, today) {
  const cameBy = readChoice(values.came_by, CAME_BY, '어떻게 왔는지 골라 주세요.');
  if (!isDay(values.came_on) || values.came_on > today) fail(400, `언제 왔는지는 오늘(${today})까지의 실제로 있는 날로 적어 주세요.`);
  const tail = values.tail.trim();
  if (!/^\d{4}$/.test(tail)) fail(400, '새 계좌는 뒤 네 자리만 숫자 4개로 적어 주세요.');
  const note = values.note.trim() === '' ? '' : readNote(values.note, { name: '한 줄', max: NOTE_MAX });
  return { cameBy, cameOn: values.came_on, tail, note };
}

// 저장이 끝날 때까지 퇴사, 부서 이동과 섞이지 않게 내 줄을 잠그고 다시 읽는다. 재직 중이 아니면 undefined.
async function lockMe(client, req) {
  await client.query('SELECT 1 FROM users WHERE id = $1 FOR SHARE', [req.user.id]);
  return (await client.query(
    `SELECT u.id::int AS id, d.name AS "departmentName" FROM users u JOIN departments d ON d.id = u.department_id WHERE u.id = $1 AND ${employed('u')}`, [req.user.id])).rows[0];
}

// 한 줄을 넣는다. 볼 것은 부르는 쪽이 이미 봤다. 연습 자료도 이 둘을 쓴다.
export async function addAccountChange(client, { partnerId, cameBy, cameOn, tail, note, actorId, submitKey }) {
  return (await client.query(
    `INSERT INTO account_changes(partner_id, came_by, came_on, tail, note, created_by, created_at, submit_key)
     VALUES ($1, $2, $3::date, $4, $5, $6, clock_timestamp(), $7) RETURNING id::int AS id`, [partnerId, cameBy, cameOn, tail, note, actorId, submitKey])).rows[0].id;
}
export async function addCheckLine(client, { changeId, via, result, note, actorId }) {
  await client.query(
    'INSERT INTO account_change_checks(change_id, via, result, note, checked_by, created_at) VALUES ($1, $2, $3, $4, $5, clock_timestamp())', [changeId, via, result, note, actorId]);
}

const ONLY = '계좌 변경 확인은 경영지원팀만 할 수 있습니다.';

// 적고 번호를 돌려준다. 차례대로: 볼 수 없으면 403, 이미 쓴 키면 처음 저장한 것(다른 사람의 것이면 409), 적은 것이 틀리면 400.
// 같은 거래처에 안 끝난 것이 있어도 저장한다. 알리는 것은 화면이 한다.
export async function createAccountChange(pool, { values, req }) {
  const saved = async (db) => {
    if (!isKey(values.submit_key)) return null;
    const { rows: [found] } = await db.query('SELECT id::int AS id, created_by::int AS created_by FROM account_changes WHERE submit_key = $1', [values.submit_key]);
    if (!found) return null;
    return found.created_by === Number(req.user.id) ? found.id : fail(409, '이 화면의 확인 값은 이미 쓰였습니다. 내용을 확인하고 다시 눌러 주세요.', { fresh: true });
  };
  if (!canSeeAccountChanges(req.user)) fail(403, ONLY);
  const before = await saved(pool);
  if (before !== null) return before;
  if (!isKey(values.submit_key)) fail(400, '화면의 확인 값이 없습니다. 내용을 확인하고 다시 눌러 주세요.', { fresh: true });
  try {
    return await withTransaction(pool, async (client) => {
      const { rows: [partner] } = isId(values.partner_id)
        ? await client.query('SELECT id, kind FROM partners WHERE id = $1 FOR SHARE', [values.partner_id]) : { rows: [] };
      const me = await lockMe(client, req);
      if (!canSeeAccountChanges(me)) fail(403, ONLY);   // 로그인을 확인한 뒤에 부서를 옮겼거나 퇴사 처리됐다
      if (!partner || partner.kind === 'customer') fail(400, '사는 곳으로 적어 둔 거래처를 골라 주세요.');
      const fields = readFields(values, await todayInSeoul(client));
      const id = await addAccountChange(client, { partnerId: partner.id, ...fields, actorId: me.id, submitKey: values.submit_key });
      await record(client, req, { action: 'account_change.create', resourceType: 'account_change', resourceId: id });
      return id;
    });
  } catch (e) {
    if (e.code === '23505' && e.constraint === 'account_changes_submit_key_key') return saved(pool);   // 같은 키가 동시에 왔다
    throw e;
  }
}

// 줄을 잠그고 나서 읽는다. 차례대로: 없거나 볼 수 없으면 404, 닫은 것이거나 rev 가 다르면 409.
async function lockChange(client, { id, values, req, how }) {
  const { rowCount } = isId(id) ? await client.query(`SELECT 1 FROM account_changes WHERE id = $1 FOR ${how}`, [id]) : { rowCount: 0 };
  if (rowCount === 0) fail(404, '없는 것입니다.');
  const me = await lockMe(client, req);
  if (!canSeeAccountChanges(me)) fail(404, '없는 것입니다.', { hidden: true });
  const change = judge((await client.query(`${CHANGES} WHERE c.id = $1`, [id])).rows[0]);
  if (change.status !== 'open') fail(409, `이미 ${change.status === 'done' ? '끝낸' : '그만둔'} 것입니다. 더 적거나 바꿀 수 없습니다. 새로 알게 된 것은 요청을 새로 적고 거기에 남겨 주세요.`);
  if (values.rev !== String(change.rev)) fail(409, '저장하지 않았습니다. 이 화면을 연 뒤에 바뀐 것이 있습니다. 지금 상태를 확인하고 다시 눌러 주세요.');
  return { me, change };
}

// 물어본 것을 한 줄 더한다. 더하기끼리는 막지 않도록 FOR SHARE 로 잠그고 rev 를 올리지 않는다. 그래서 동시에 적은 것은 모두 남는다.
export async function addCheck(pool, { id, values, req }) {
  await withTransaction(pool, async (client) => {
    const { me, change } = await lockChange(client, { id, values, req, how: 'SHARE' });
    const via = readChoice(values.via, VIAS, '어떤 연락처로 물었는지 골라 주세요.');
    const result = readChoice(values.result, RESULTS, '뭐라고 했는지 골라 주세요.');
    const note = readNote(values.note, { name: '누구에게 물었는지', max: NOTE_MAX });
    await addCheckLine(client, { changeId: change.id, via, result, note, actorId: me.id });
    await record(client, req, { action: 'account_change.check', resourceType: 'account_change', resourceId: change.id, detail: { via, result } });
  });
}

const NOT_DONE = {
  unverified: '확인 안 된 것은 끝낼 수 없습니다. 전부터 알던 연락처로 물어 맞다는 답을 먼저 적어 주세요.',
  denied: '거래처가 그런 적 없다고 한 것은 끝낼 수 없습니다. 보내지 말고, 정리가 되면 까닭을 적고 그만두어 주세요.',
};
// 닫는다. status 는 'done' 이나 'cancelled'. 확인됐는지는 잠근 다음에 다시 정하고, 그 값을 closed_state 에 남긴다.
async function closeChange(pool, { id, values, req }, status) {
  await withTransaction(pool, async (client) => {
    const { me, change } = await lockChange(client, { id, values, req, how: 'UPDATE' });
    if (status === 'done' && change.state !== 'verified') fail(409, NOT_DONE[change.state]);
    const reason = status === 'cancelled' ? readNote(values.reason, { name: '까닭', max: REASON_MAX }) : null;
    await client.query(
      `UPDATE account_changes SET status = $2, cancel_reason = $3, closed_state = $4, closed_by = $5, closed_at = clock_timestamp(), rev = rev + 1 WHERE id = $1`,
      [change.id, status, reason, change.state, me.id]);
    await record(client, req, { action: 'account_change.close', resourceType: 'account_change', resourceId: change.id, detail: { status } });
  });
}
export const finishAccountChange = (pool, args) => closeChange(pool, args, 'done');
export const cancelAccountChange = (pool, args) => closeChange(pool, args, 'cancelled');
