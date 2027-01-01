// 횟수권 (96편): passes, pass_entries, pass_counters 를 읽고 쓰는 일은 이 파일에만 둔다.
// 남은 횟수는 저장하지 않고 passLeft 하나로 센다. 다시 볼 취소는 cancelsToCheck 하나가 정한다.
// 취소했다고 저절로 돌려주지 않는다. 돌려줄지(giveback) 안 돌려줄지(keep)는 사람이 적는다.
// 누가 볼 수 있는지는 policy.js 의 canSeePass 다. 기록(audit_events)에 손님 이름, 뒤 네 자리, 까닭은 넣지 않는다.
// 잠그는 순서는 횟수권 → 사용자다. 날은 한국 날짜, 시각은 DB 시계다. 업무 오류는 TaskError 다.
import { isDay } from './approval-delegation.js';
import { formatDocNo } from './approval-number.js';
import { record } from './audit.js';
import { readTx, withTransaction } from './db.js';
import { employed } from './employed.js';
import { isKey } from './orders.js';
import { canSeeAllPasses, canSeePass } from './policy.js';
import { todayInSeoul } from './stock.js';
import { TaskError, readText } from './tasks.js';

export const HOLDER_MAX = 20;
export const WHAT_MAX = 40;
export const TOTAL_MAX = 100;
export const FIX_MAX = 10;
export const REASON_MAX = 200;

// fresh 면 화면을 새 submit_key 로 다시 그린다. hidden 이면 있지만 볼 수 없는 것이다. again 이면 같은 날이라 한 번 멈춘 것이다.
const fail = (status, message, more = {}) => { throw Object.assign(new TaskError(status, message), more); };
const isId = (v) => /^\d{1,15}$/.test(String(v));

// ── 규칙 (DB 도 시계도 쓰지 않는다) ─────────────────────
export const passLeft = (total, entries) => entries.reduce((left, e) => left + e.delta, total);

// 다시 볼 취소의 줄 번호. 지금 규칙에서는 취소 모두다. 돌려줬는지(ref_id 로 안다)는 받기만 하고 보지 않는다.
export const cancelsToCheck = (entries) => entries.filter((e) => e.kind === 'cancel').map((e) => e.id);

// 이 줄을 가리키는 줄. use 면 그 취소, cancel 이면 돌려준 것이나 안 돌려주기로 한 것. 없으면 null.
const answerTo = (entries, id) => entries.find((e) => e.ref_id === id) ?? null;

// 줄마다 그때 남은 횟수(left), 가리킨 줄(ref), 이 줄을 가리키는 줄(answer)을 붙인다. entries 는 적은 순서다.
function explain(total, entries) {
  let left = total;
  return entries.map((e) => {
    left = passLeft(left, [e]);
    return { ...e, left, ref: entries.find((x) => x.id === e.ref_id) ?? null, answer: answerTo(entries, e.id) };
  });
}

// ── 읽기 ─────────────────────────────────────
const PASSES = `
  SELECT p.id::int AS id, p.pass_no, p.holder, p.tail, p.what, p.total, to_char(p.bought_on, 'YYYY-MM-DD') AS bought_on,
         p.department_id::int AS department_id, d.name AS department_name, p.created_at, u.display_name AS creator, u.title AS creator_title
    FROM passes p JOIN departments d ON d.id = p.department_id JOIN users u ON u.id = p.created_by`;
const ENTRIES = `
  SELECT e.id::int AS id, e.pass_id::int AS pass_id, e.kind, to_char(e.on_day, 'YYYY-MM-DD') AS on_day, e.delta, e.ref_id::int AS ref_id, e.note, e.created_at,
         a.display_name AS actor, a.title AS actor_title
    FROM pass_entries e JOIN users a ON a.id = e.actor_id`;
const entriesOf = async (db, id) => (await db.query(`${ENTRIES} WHERE e.pass_id = $1 ORDER BY e.id`, [id])).rows;

// 볼 수 있는 횟수권 모두와 그 줄. 최근에 만든 것부터.
async function visiblePasses(db, user) {
  const { rows: passes } = await db.query(
    `${PASSES} WHERE $1::boolean OR p.department_id = $2 ORDER BY p.id DESC`, [canSeeAllPasses(user), user.departmentId]);
  const { rows } = await db.query(`${ENTRIES} WHERE e.pass_id = ANY($1::bigint[]) ORDER BY e.id`, [passes.map((p) => p.id)]);
  const byPass = new Map(passes.map((p) => [p.id, []]));
  for (const e of rows) byPass.get(e.pass_id).push(e);
  return passes.map((p) => ({ ...p, left: passLeft(p.total, byPass.get(p.id)), entries: byPass.get(p.id) }));
}

// 다 쓴 것은 아래로.
export async function listPasses(pool, user) {
  return readTx(pool, async (db) => ({
    today: await todayInSeoul(db),
    passes: (await visiblePasses(db, user)).sort((a, b) => (a.left === 0) - (b.left === 0)),
  }));
}

// 다시 볼 취소: 아직 안 정한 것부터, 먼저 취소한 것부터. done 은 'giveback', 'keep', 아직이면 ''.
export async function listCancels(pool, user) {
  return readTx(pool, async (db) => ({
    today: await todayInSeoul(db),
    cancels: (await visiblePasses(db, user)).flatMap((pass) => {
      const wanted = new Set(cancelsToCheck(pass.entries));
      return explain(pass.total, pass.entries).filter((e) => wanted.has(e.id))
        .map((e) => ({ id: e.id, pass, used_on: e.ref.on_day, cancelled_on: e.on_day, done: e.answer?.kind ?? '' }));
    }).sort((a, b) => (a.done !== '') - (b.done !== '') || a.id - b.id),
  }));
}

// 하나와 그 줄. 없거나 볼 수 없으면 found 가 null 이고, 있는데 볼 수 없으면 hidden 이 true 다.
export async function loadPass(pool, user, id) {
  if (!isId(id)) return { found: null, hidden: false };
  return readTx(pool, async (db) => {
    const { rows: [pass] } = await db.query(`${PASSES} WHERE p.id = $1`, [id]);
    if (!pass || !canSeePass(user, pass)) return { found: null, hidden: Boolean(pass) };
    const entries = await entriesOf(db, id);
    return { found: { today: await todayInSeoul(db), pass: { ...pass, left: passLeft(pass.total, entries) }, entries: explain(pass.total, entries) }, hidden: false };
  });
}

// ── 쓰기 ─────────────────────────────────────
// 저장이 끝날 때까지 퇴사, 부서 이동과 섞이지 않게 내 줄을 잠그고 다시 읽는다. 재직 중이 아니면 undefined.
async function lockMe(client, req) {
  await client.query('SELECT 1 FROM users WHERE id = $1 FOR SHARE', [req.user.id]);
  return (await client.query(
    `SELECT u.id::int AS id, u.department_id::int AS "departmentId", d.name AS "departmentName"
       FROM users u JOIN departments d ON d.id = u.department_id WHERE u.id = $1 AND ${employed('u')}`, [req.user.id])).rows[0];
}

// 이 키로 이미 저장한 횟수권의 번호. 없으면 null, 다른 사람이 쓴 키면 409.
const SAVED = {
  pass: 'SELECT id::int AS pass_id, created_by::int AS actor_id FROM passes WHERE submit_key = $1',
  entry: 'SELECT pass_id::int AS pass_id, actor_id::int AS actor_id FROM pass_entries WHERE submit_key = $1',
};
async function savedBy(db, what, { values, req }) {
  if (!isKey(values.submit_key)) return null;
  const { rows: [found] } = await db.query(SAVED[what], [values.submit_key]);
  if (!found) return null;
  return found.actor_id === Number(req.user.id) ? found.pass_id : fail(409, '이 화면의 확인 값은 이미 쓰였습니다. 내용을 확인하고 다시 눌러 주세요.', { fresh: true });
}
function needKey(values) {
  if (!isKey(values.submit_key)) fail(400, '화면의 확인 값이 없습니다. 내용을 확인하고 다시 눌러 주세요.', { fresh: true });
}

// 다음 번호. 만든 날의 연도로 센다. 되돌려지면 번호도 되돌려진다.
async function nextPassNo(client, madeOn) {
  const year = madeOn.slice(0, 4);
  const { rows: [{ last_no: seq }] } = await client.query(
    `INSERT INTO pass_counters(year, last_no) VALUES ($1, 1)
     ON CONFLICT (year) DO UPDATE SET last_no = pass_counters.last_no + 1 RETURNING last_no`, [Number(year)]);
  return formatDocNo({ code: 'P', year, seq });
}

// 한 줄을 넣는다. 볼 것은 부르는 쪽이 이미 봤다. at 은 연습 자료만 준다: 'YYYY-MM-DDTHH:MM:SS+09:00'.
export async function addPass(client, { holder, tail, what, total, boughtOn, departmentId, actorId, submitKey, at = null }) {
  const passNo = await nextPassNo(client, at ?? await todayInSeoul(client));
  return (await client.query(
    `INSERT INTO passes(pass_no, holder, tail, what, total, bought_on, department_id, created_by, created_at, submit_key)
     VALUES ($1, $2, $3, $4, $5, $6::date, $7, $8, coalesce($9::timestamptz, clock_timestamp()), $10) RETURNING id::int AS id`,
    [passNo, holder, tail, what, total, boughtOn, departmentId, actorId, at, submitKey])).rows[0].id;
}
export async function addEntry(client, { passId, kind, onDay, delta, refId = null, note = null, actorId, submitKey, at = null }) {
  return (await client.query(
    `INSERT INTO pass_entries(pass_id, kind, on_day, delta, ref_id, note, actor_id, created_at, submit_key)
     VALUES ($1, $2, $3::date, $4, $5, $6, $7, coalesce($8::timestamptz, clock_timestamp()), $9) RETURNING id::int AS id`,
    [passId, kind, onDay, delta, refId, note, actorId, at, submitKey])).rows[0].id;
}

function readPass(values, today) {
  const holder = readText(values.holder, { name: '손님', max: HOLDER_MAX });
  const tail = values.tail.trim() || null;
  if (tail !== null && !/^\d{4}$/.test(tail)) fail(400, '전화번호는 뒤 네 자리만 숫자 4개로 적어 주세요. 없으면 비워 둡니다.');
  const what = readText(values.what, { name: '무엇', max: WHAT_MAX });
  const total = /^\d{1,3}$/.test(values.total.trim()) ? Number(values.total) : 0;
  if (total < 1 || total > TOTAL_MAX) fail(400, `산 횟수는 1부터 ${TOTAL_MAX}까지의 숫자로 적어 주세요.`);
  if (!isDay(values.bought_on) || values.bought_on > today) fail(400, `산 날은 오늘(${today})까지의 실제로 있는 날로 적어 주세요.`);
  return { holder, tail, what, total, boughtOn: values.bought_on };
}

// 만들고 번호를 돌려준다. 같은 화면에서 두 번 눌렀으면 처음 저장한 것의 번호다.
export async function createPass(pool, { values, req }) {
  const before = await savedBy(pool, 'pass', { values, req });
  if (before !== null) return before;
  needKey(values);
  try {
    return await withTransaction(pool, async (client) => {
      const me = await lockMe(client, req);
      if (!me) fail(403, '재직 중인 사람만 만들 수 있습니다.');   // 로그인을 확인한 뒤에 퇴사 처리됐다
      const fields = readPass(values, await todayInSeoul(client));
      const id = await addPass(client, { ...fields, departmentId: me.departmentId, actorId: me.id, submitKey: values.submit_key });
      await record(client, req, { action: 'pass.create', resourceType: 'pass', resourceId: id });
      return id;
    });
  } catch (e) {
    if (e.code === '23505' && e.constraint === 'passes_submit_key_key') return savedBy(pool, 'pass', { values, req });   // 같은 키가 동시에 왔다
    throw e;
  }
}

// 가리킨 줄의 번호. 이 횟수권의 그 종류가 아니면 400, 이미 처리했으면 409.
function pointed({ entries }, refId, kind, { wrong, done }) {
  const row = isId(refId) ? entries.find((e) => e.id === Number(refId)) : null;
  if (!row || row.kind !== kind) fail(400, wrong);
  if (answerTo(entries, row.id)) fail(409, done);
  return row.id;
}
const USE_ROW = { wrong: '이 횟수권의 쓴 줄 가운데 하나를 골라 주세요.', done: '이미 취소한 줄입니다.' };
const CANCEL_ROW = { wrong: '이 횟수권의 취소한 줄 가운데 하나를 골라 주세요.', done: '이미 돌려줬거나 돌려주지 않기로 한 취소입니다. 아래 적은 줄을 확인해 주세요.' };

const readReason = (values) => readText(values.reason, { name: '까닭', max: REASON_MAX });
function readFix(raw) {
  const delta = /^[+-]?\d{1,2}$/.test(raw.trim()) ? Number(raw) : 0;
  if (delta === 0 || Math.abs(delta) > FIX_MAX) fail(400, `바로잡을 횟수는 -${FIX_MAX}부터 ${FIX_MAX}까지, 0이 아닌 숫자로 적어 주세요.`);
  return delta;
}

// 종류마다 적은 것을 읽어 넣을 줄을 만든다. c 는 { pass, entries, left, today } 이고 모두 횟수권을 잠근 다음에 읽은 것이다.
const READ = {
  use(c, values) {
    if (c.left < 1) fail(409, '다 쓴 횟수권입니다. 더 쓸 수 없습니다.');
    const onDay = values.on_day;
    if (!isDay(onDay) || onDay < c.pass.bought_on || onDay > c.today) fail(400, `쓴 날은 산 날(${c.pass.bought_on})부터 오늘(${c.today})까지로 적어 주세요.`);
    if (values.again !== '1' && c.entries.some((e) => e.kind === 'use' && e.on_day === onDay)) fail(400, '그날 이미 한 번 적었습니다', { again: true });
    return { onDay, delta: -1 };
  },
  cancel: (c, values) => ({ delta: 0, refId: pointed(c, values.ref_id, 'use', USE_ROW) }),
  giveback: (c, values) => ({ delta: 1, refId: pointed(c, values.ref_id, 'cancel', CANCEL_ROW) }),
  keep: (c, values) => ({ delta: 0, refId: pointed(c, values.ref_id, 'cancel', CANCEL_ROW), note: readReason(values) }),
  fix: (c, values) => ({ delta: readFix(values.delta), note: readReason(values) }),
};
export const KINDS = Object.keys(READ);

// 한 줄을 적고, 보여 줄 횟수권의 번호를 돌려준다. 횟수권을 잠그고 세므로, 동시에 와도 차례로 세어 되는 것만 저장한다.
// 차례대로: 볼 수 없으면 404, 이미 쓴 키면 처음 저장한 것(다른 사람의 것이면 409), 그다음이 READ 의 검사, 끝으로 남은 횟수의 범위(409).
export async function writeEntry(pool, { id, kind, values, req }) {
  try {
    return await withTransaction(pool, async (client) => {
      const { rowCount } = isId(id) ? await client.query('SELECT 1 FROM passes WHERE id = $1 FOR UPDATE', [id]) : { rowCount: 0 };
      if (rowCount === 0) fail(404, '없는 횟수권입니다.');
      const me = await lockMe(client, req);
      const { rows: [pass] } = await client.query(`${PASSES} WHERE p.id = $1`, [id]);
      if (!me || !canSeePass(me, pass)) fail(404, '없는 횟수권입니다.', { hidden: true });
      const before = await savedBy(client, 'entry', { values, req });
      if (before !== null) return before;
      needKey(values);

      const entries = await entriesOf(client, id);
      const today = await todayInSeoul(client);
      const entry = { onDay: today, ...READ[kind]({ pass, entries, left: passLeft(pass.total, entries), today }, values) };
      const left = passLeft(pass.total, [...entries, entry]);
      if (left < 0) fail(409, '남은 횟수가 0보다 작아집니다. 저장하지 않았습니다.');
      if (left > pass.total) fail(409, `남은 횟수가 산 횟수(${pass.total}번)보다 많아집니다. 저장하지 않았습니다. 이미 바로잡은 줄이 있는지 확인해 주세요.`);
      await addEntry(client, { passId: pass.id, kind, ...entry, actorId: me.id, submitKey: values.submit_key });
      await record(client, req, { action: 'pass.entry', resourceType: 'pass', resourceId: pass.id, detail: { kind } });
      return pass.id;
    });
  } catch (e) {
    // 같은 키가 다른 횟수권에 동시에 왔다. 같은 횟수권이면 위에서 잠그므로 여기까지 오지 않는다.
    if (e.code === '23505' && e.constraint === 'pass_entries_submit_key_key') return savedBy(pool, 'entry', { values, req });
    throw e;
  }
}
