// 커피 주문 모으기 (83편): drink_* 표를 읽고 바꾸는 일은 이 파일에만 둔다 (연습 자료를 넣는 sample-drinks.js 만 빼고).
// 묶는 것은 orderSheet 하나다. 화면의 주문표와 복사할 글이 같이 쓴다.
// 마감하는 때가 지났으면 status 가 아직 open 이어도 마감된 것으로 읽는다. 적어 두는 것은 그 뒤 처음 열거나 저장할 때 settle 이 한다.
// 기록(audit_events)에 이름과 고른 것은 넣지 않는다. 업무 오류는 TaskError 다. 시각은 DB 시계다.
// 잠그는 순서는 늘 모음(번호 순서) → 사용자(번호 순서) → 고른 것이다.
import { isDay } from './approval-delegation.js';
import { record } from './audit.js';
import { readTx, withTransaction } from './db.js';
import { employed } from './employed.js';
import { countInto } from './menu-counts.js';
import { isKey } from './orders.js';
import { openInTx } from './pause.js';
import { TaskError, readText } from './tasks.js';

export const TITLE_MAX = 40;
export const CLOSE_DAYS = 7;       // 마감하는 때는 지금부터 이만큼(24시간씩) 안
export const MENU_MAX = 20;
export const NAME_MAX = 20;
export const PRICE = [100, 50000];
export const LARGE_MAX = 5000;
export const PEOPLE_MAX = 30;      // 모으는 사람까지
export const REASON_MAX = 100;
export const TEMPS = { hot: '따뜻하게', ice: '차갑게' };
export const SIZES = { regular: '보통', large: '크게' };
const DAY = 24 * 3600000;

// fresh 면 화면을 새 submit_key 로 다시 그린다. hidden 이면 있지만 볼 수 없는 것이다.
const fail = (status, message, more = {}) => { throw Object.assign(new TaskError(status, message), more); };
const isId = (v) => /^\d{1,15}$/.test(String(v));
const has = (table, key) => typeof key === 'string' && Object.hasOwn(table, key);
export const won = (n) => `${n.toLocaleString('ko-KR')}원`;

const LATE = '마감됐습니다. 모으는 사람에게 말하세요';
const CHANGED = '저장하지 않았습니다. 이 화면을 연 뒤에 바뀐 것이 있습니다. 지금 상태를 확인하고 다시 눌러 주세요.';

// ── 규칙 ─────────────────────────────────────
// 메뉴와 온도가 같은 것끼리 묶는다. DB 도 시계도 쓰지 않는다.
// rows 는 음료를 고른 사람만 [{ line_no, name, temp, size, price }]. price 는 그 사람이 낼 돈이다.
export function orderSheet(rows) {
  const lines = new Map();
  for (const { line_no, name, temp, size, price } of rows) {
    const key = `${line_no}-${temp}`;
    if (!lines.has(key)) lines.set(key, { line_no, name, temp, count: 0, large: 0, amount: 0 });
    const line = lines.get(key);
    line.count += 1;
    line.large += size === 'large' ? 1 : 0;
    line.amount += price;
  }
  // 많은 것부터, 같으면 메뉴를 적은 순서, 그다음 따뜻한 것부터
  return [...lines.values()].sort((a, b) => b.count - a.count || a.line_no - b.line_no || (a.temp === 'hot' ? -1 : 1));
}

export const sheetTotal = (sheet) => ({ count: sheet.reduce((n, l) => n + l.count, 0), amount: sheet.reduce((n, l) => n + l.amount, 0) });

// 복사할 글
export function copyText(sheet) {
  const { count, amount } = sheetTotal(sheet);
  return [...sheet.map((l) => `${l.name} ${TEMPS[l.temp]} ${l.count}잔`), `모두 ${count}잔 ${won(amount)}`].join('\n');
}

// 모으는 사람이 하는 일마다, 지금 상태에서 왜 안 되는지. 되면 ''
const over = (r) => (r.status === 'cancelled' ? '취소된 주문입니다.' : r.status === 'ordered' ? '이미 주문했습니다. 이제 바꾸거나 취소할 수 없습니다.' : '');
const WHY_NOT = {
  close: (r) => over(r) || (r.status === 'closed' ? '이미 마감됐습니다.' : ''),
  ordered: (r) => over(r) || (r.status === 'open' ? '아직 마감 전입니다. 먼저 마감해 주세요.' : ''),
  change: (r) => over(r) || (r.status === 'open' ? '마감 전에는 각자 자기 것만 바꿉니다. 남의 것을 대신 고를 수 없습니다.' : ''),
  cancel: over,
};
export const OWNER_ACTIONS = Object.keys(WHY_NOT);
// 화면에 단추를 보일까. 저장할 때와 같은 조건이다.
export const canDo = (kind, user, r) => r.created_by === Number(user.id) && WHY_NOT[kind](r) === '';
export const canChoose = (r) => r.status === 'open';
export const hasNews = (r, mine) => mine.notice && (r.status === 'closed' || r.status === 'ordered');

// 홈에서 이 사람이 할 일. 한 모음에 하나뿐이다 (모으는 사람이 자기 것을 바꾸면 알리지 않는다). 없으면 null
export function turnOf(me, r) {
  if (r.status === 'open') return r.choice === null ? 'pick' : null;
  if (r.status === 'closed' && r.created_by === me) return 'order';
  return hasNews(r, r) ? 'changed' : null;
}

// ── 읽기 ─────────────────────────────────────
// stored 는 적혀 있는 상태, status 와 version 은 마감하는 때까지 본 지금의 것이다.
const VIEW = `SELECT v.* FROM (
  SELECT r.id, r.title, r.closes_at, r.large_extra, r.cancel_reason, r.rev, r.created_at, c.now, r.status AS stored,
         CASE WHEN r.status = 'open' AND r.closes_at <= c.now THEN 'closed' ELSE r.status END AS status,
         CASE WHEN r.status = 'open' AND r.closes_at <= c.now THEN 1 ELSE r.version END AS version,
         r.created_by::int AS created_by, o.display_name AS owner_name, o.title AS owner_title, o.status = 'left' AS owner_left
    FROM drink_rounds r JOIN users o ON o.id = r.created_by CROSS JOIN (SELECT clock_timestamp() AS now) c) v`;

const findRound = async (db, id) => (await db.query(`${VIEW} WHERE v.id = $1`, [id])).rows[0];
const isMember = async (db, id, userId) => (await db.query('SELECT 1 FROM drink_people WHERE round_id = $1 AND user_id = $2', [id, userId])).rowCount === 1;

// 내가 답할 사람인 것. 최근 것부터. choice 부터는 내 것이다.
const MINE = `SELECT v.*, p.choice, p.temp, p.size, p.notice, p.chosen_at, m.name AS menu_name
  FROM (${VIEW}) v JOIN drink_people p ON p.round_id = v.id AND p.user_id = $1 LEFT JOIN drink_menu m ON m.id = p.menu_id`;
export async function listRounds(pool, user) {
  await settle(pool, user.id);
  return (await pool.query(`${MINE} ORDER BY v.id DESC`, [user.id])).rows;
}

// 홈에 나올 것. turn 은 pick(고르기), order(주문하기), changed(바뀐 것 보기). 읽기만 한다.
export async function listMyDrinks(db, user) {
  const { rows } = await db.query(`${MINE} WHERE v.stored IN ('open', 'closed') OR (v.stored = 'ordered' AND p.notice) ORDER BY v.closes_at, v.id`, [user.id]);
  return rows.map((r) => ({ ...r, turn: turnOf(Number(user.id), r) })).filter((r) => r.turn !== null);
}

export function withDrinks(pool) {
  return async (req, res, next) => {
    if (req.user) await countInto(pool, req, 'drinks', async (db) => (await listMyDrinks(db, req.user)).filter((r) => r.turn === 'pick').length);
    next();
  };
}

// 모음 하나: 메뉴, 사람마다 고른 것과 낼 돈(amount), 주문표. 없거나 볼 수 없으면 null.
// 마감 전(적힌 차수가 0)에는 퇴사한 사람을 뺀다. 마감한 뒤의 퇴사는 그대로 둔다.
export async function loadRound(pool, user, id) {
  if (!isId(id)) return null;
  await settle(pool, user.id, id);
  return readTx(pool, async (db) => {
    const round = await findRound(db, id);
    if (!round || !await isMember(db, id, user.id)) return null;
    const { rows: menu } = await db.query('SELECT id, line_no, name, price FROM drink_menu WHERE round_id = $1 ORDER BY line_no', [id]);
    const { rows } = await db.query(
      `SELECT p.user_id::int AS user_id, u.display_name, u.title, u.status = 'left' AS has_left, p.choice, p.menu_id, p.temp, p.size, p.chosen_at, p.changed_reason, p.notice,
              m.line_no, m.name, CASE WHEN p.choice = 'drink' THEN m.price + CASE WHEN p.size = 'large' THEN r.large_extra ELSE 0 END ELSE 0 END AS amount
         FROM drink_people p JOIN drink_rounds r ON r.id = p.round_id JOIN users u ON u.id = p.user_id LEFT JOIN drink_menu m ON m.id = p.menu_id
        WHERE p.round_id = $1 AND NOT (r.version = 0 AND u.status = 'left') ORDER BY u.display_name, u.id`, [id]);
    const sheet = orderSheet(rows.filter((p) => p.choice === 'drink').map((p) => ({ line_no: p.line_no, name: p.name, temp: p.temp, size: p.size, price: p.amount })));
    return { round, menu, people: rows, mine: rows.find((p) => p.user_id === Number(user.id)), sheet };
  });
}

// 답할 수 있는 사람: 나를 뺀 재직자
export async function peopleChoices(db, user) {
  return (await db.query(
    `SELECT u.id::int AS id, u.display_name, u.title, d.name AS department_name FROM users u JOIN departments d ON d.id = u.department_id
      WHERE ${employed('u')} AND u.id <> $1 ORDER BY d.id, u.display_name, u.id`, [user.id])).rows;
}

// ── 마감 ─────────────────────────────────────
const addEvent = (client, req, id, kind, more = {}) => record(client, req, { action: 'drink.event', resourceType: 'drink', resourceId: id, detail: { kind }, ...more });

// 모음을 잠근 뒤에 부른다. 답할 사람 가운데 퇴사한 사람을 빼고 1차로 적는다.
async function closeIn(client, req, id, more) {
  await client.query(`DELETE FROM drink_people p USING users u WHERE p.round_id = $1 AND u.id = p.user_id AND u.status = 'left'`, [id]);
  await client.query(`UPDATE drink_rounds SET status = 'closed', version = 1, rev = rev + 1 WHERE id = $1`, [id]);
  await addEvent(client, req, id, 'close', more);
}

// 이 사람이 답할 모음(id 를 주면 그것만) 가운데 마감하는 때가 지났는데 아직 open 인 것을 마감으로 적는다.
// 저절로 되는 일이라 기록에 누구라고 적지 않는다. 입력을 멈춘 동안에는(63편) 적지 않는다. 그래도 화면에는 마감으로 보인다.
// 함께 열어도 한 번만 적는다: 기다렸다 잠근 쪽은 조건을 다시 보고 넘어간다.
async function settle(pool, userId, id = null) {
  const due = (more) => `SELECT r.id FROM drink_rounds r WHERE r.status = 'open' AND r.closes_at <= clock_timestamp() AND ($2::bigint IS NULL OR r.id = $2)
      AND EXISTS (SELECT 1 FROM drink_people p WHERE p.round_id = r.id AND p.user_id = $1) ${more}`;
  if ((await pool.query(due('LIMIT 1'), [userId, id])).rowCount === 0) return;
  await withTransaction(pool, async (client) => {
    if (!await openInTx(client)) return;
    for (const r of (await client.query(due('ORDER BY r.id FOR UPDATE'), [userId, id])).rows) await closeIn(client, null, r.id);
  });
}

// 퇴사 처리의 앞부분. 사용자 줄을 잠그기 전에 부른다. 마감하는 때가 이미 지난 모음은 퇴사하기 전에 마감으로 적어, 그 사람 것이 주문표에 남게 한다.
// 아직 안 지난 것은 잠가 두기만 한다. 퇴사가 끝나면 화면에서 빠지고, 마감할 때 줄도 빠진다.
export async function closeDueBeforeLeaving(client, userId) {
  const { rows } = await client.query(
    `SELECT r.id FROM drink_rounds r WHERE r.status = 'open' AND EXISTS (SELECT 1 FROM drink_people p WHERE p.round_id = r.id AND p.user_id = $1)
      ORDER BY r.id FOR UPDATE`, [userId]);
  const { rows: due } = await client.query('SELECT id FROM drink_rounds WHERE id = ANY($1::bigint[]) AND closes_at <= clock_timestamp() ORDER BY id', [rows.map((r) => r.id)]);
  for (const r of due) await closeIn(client, null, r.id);
}

// ── 쓰기: 열기 ─────────────────────────────────
// 저장이 끝날 때까지 퇴사와 섞이지 않게 잠그고, 그 가운데 재직자의 번호를 돌려준다.
async function lockEmployed(client, ids) {
  await client.query('SELECT 1 FROM users WHERE id = ANY($1::bigint[]) ORDER BY id FOR SHARE', [ids]);
  const { rows } = await client.query(`SELECT u.id FROM users u WHERE u.id = ANY($1::bigint[]) AND ${employed('u')}`, [ids]);
  return new Set(rows.map((u) => Number(u.id)));
}

// 'YYYY-MM-DDTHH:MM'(한국 시간) → Date
function readClosesAt(raw) {
  const [day, time, ...rest] = raw.split('T');
  if (rest.length || !isDay(day) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time ?? '')) fail(400, '마감하는 때는 실제로 있는 날짜와 시각으로 적어 주세요.');
  return new Date(`${day}T${time}:00+09:00`);
}

// 값에 쉼표를 넣은 줄('유자차, 4,500')을 500원으로 읽지 않게, 쉼표는 한 줄에 하나만 받는다. 빈 줄은 넘어간다.
function readMenu(raw) {
  const [min, max] = PRICE;
  const lines = raw.split(/\r\n?|\n/).filter((l) => l.trim() !== '');
  if (lines.length < 1 || lines.length > MENU_MAX) fail(400, `메뉴는 1~${MENU_MAX}줄로 적어 주세요.`);
  const menu = lines.map((l, i) => {
    const cells = l.split(',');
    if (cells.length !== 2) fail(400, `메뉴 ${i + 1}번째 줄을 ‘이름, 값’ 으로 적어 주세요. 쉼표는 이름과 값 사이에만 씁니다.`);
    const name = readText(cells[0], { name: `메뉴 ${i + 1}번째 줄의 이름`, max: NAME_MAX });
    const price = /^\d{1,6}$/.test(cells[1].trim()) ? Number(cells[1]) : 0;
    if (price < min || price > max) fail(400, `메뉴 ${i + 1}번째 줄의 값은 ${min}~${max} 사이의 숫자로만 적어 주세요.`);
    return { name, price };
  });
  const twice = menu.find((m, i) => menu.findIndex((x) => x.name === m.name) !== i);
  if (twice) fail(400, `메뉴에 ‘${twice.name}’ 이 두 번 있습니다.`);
  return menu;
}

function readPeople(raw, me) {
  const ids = raw.split(',').map((v) => v.trim()).filter(Boolean);
  if (!ids.every(isId)) fail(400, '답할 사람을 다시 골라 주세요.');
  const people = [...new Set([me, ...ids.map(Number)])];
  if (people.length > PEOPLE_MAX) fail(400, `답할 사람은 나까지 모두 ${PEOPLE_MAX}명까지입니다.`);
  return people;
}

// 열고 번호를 돌려준다. 같은 사람이 같은 submit_key 를 또 보내면 다른 것은 보지 않고 처음 저장한 것의 번호다.
export async function createRound(pool, { values, req }) {
  const me = Number(req.user.id);
  if (!isKey(values.submit_key)) fail(400, '화면의 확인 값이 없습니다. 내용을 확인하고 다시 눌러 주세요.', { fresh: true });
  const saved = async () => {
    const { rows: [found] } = await pool.query('SELECT id, created_by::int AS created_by FROM drink_rounds WHERE submit_key = $1', [values.submit_key]);
    if (!found) return null;
    return found.created_by === me ? found.id : fail(409, '이 화면의 확인 값은 이미 쓰였습니다. 내용을 확인하고 다시 눌러 주세요.', { fresh: true });
  };
  const before = await saved();
  if (before !== null) return before;

  const title = readText(values.title, { name: '제목', max: TITLE_MAX });
  const closesAt = readClosesAt(values.closes_at);
  const menu = readMenu(values.menu);
  const large = /^\d{1,4}$/.test(values.large_extra.trim()) ? Number(values.large_extra) : -1;
  if (large < 0 || large > LARGE_MAX) fail(400, `큰 것으로 바꾸면 더하는 값은 0~${LARGE_MAX} 사이의 숫자로만 적어 주세요.`);
  const people = readPeople(values.people, me);

  try {
    return await withTransaction(pool, async (client) => {
      const working = await lockEmployed(client, people);
      if (!working.has(me)) fail(403, '재직 중인 사람만 열 수 있습니다.');   // 로그인을 확인한 뒤에 퇴사 처리됐다
      if (working.size !== people.length) fail(400, '답할 사람을 다시 골라 주세요. 재직 중인 사람만 고를 수 있습니다.');
      const { rows: [{ now }] } = await client.query('SELECT clock_timestamp() AS now');
      if (closesAt <= now || closesAt - now > CLOSE_DAYS * DAY) fail(400, `마감하는 때는 지금부터 ${CLOSE_DAYS}일 안으로 적어 주세요.`);
      const { rows: [{ id }] } = await client.query(
        `INSERT INTO drink_rounds(title, closes_at, large_extra, created_by, created_at, submit_key) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
        [title, closesAt, large, me, now, values.submit_key]);
      await client.query(
        `INSERT INTO drink_menu(round_id, line_no, name, price) SELECT $1, t.line_no, t.name, t.price FROM unnest($2::text[], $3::int[]) WITH ORDINALITY AS t(name, price, line_no)`,
        [id, menu.map((m) => m.name), menu.map((m) => m.price)]);
      await client.query('INSERT INTO drink_people(round_id, user_id) SELECT $1, unnest($2::bigint[])', [id, people]);
      await record(client, req, { action: 'drink.create', resourceType: 'drink', resourceId: id });
      return id;
    });
  } catch (e) {
    // 같은 키가 동시에 왔다. UNIQUE 가 하나만 받았다.
    if (e.code === '23505' && e.constraint === 'drink_rounds_submit_key_key') return saved();
    throw e;
  }
}

// ── 쓰기: 고르기와 모으는 사람의 일 ───────────────────────
// 모음을 잠그고 다시 읽은 다음 fn(client, round) 을 한다. 없거나 볼 수 없으면 404.
// lock 이 SHARE 면 여럿이 함께 들어오고, 마감(UPDATE)은 그들이 끝나기를 기다린다. 마감 뒤에 들어온 쪽은 마감된 것을 본다.
async function inRound(pool, { id, req, lock }, fn) {
  const me = Number(req.user.id);
  if (!isId(id)) fail(404, '없는 주문입니다.');
  await settle(pool, me, id);
  return withTransaction(pool, async (client) => {
    const { rowCount } = await client.query(`SELECT 1 FROM drink_rounds WHERE id = $1 FOR ${lock}`, [id]);
    if (rowCount === 0) fail(404, '없는 주문입니다.');
    const working = await lockEmployed(client, [me]);
    if (!working.has(me) || !await isMember(client, id, me)) fail(404, '없는 주문입니다.', { hidden: true });
    return fn(client, await findRound(client, id), me);
  });
}

// 고른 음료를 읽는다. 메뉴는 이 모음의 것이어야 한다.
async function readDrink(client, roundId, values) {
  const { rows: [menu] } = isId(values.menu_id) ? await client.query('SELECT id FROM drink_menu WHERE round_id = $1 AND id = $2', [roundId, values.menu_id]) : { rows: [] };
  if (!menu) fail(400, '메뉴를 하나 골라 주세요.');
  if (!has(TEMPS, values.temp)) fail(400, '따뜻하게인지 차갑게인지 골라 주세요.');
  if (!has(SIZES, values.size)) fail(400, '크기를 보통과 크게 가운데 골라 주세요.');
  return [menu.id, values.temp, values.size];
}
async function readChoice(client, roundId, values) {
  if (values.choice === 'none') return ['none', null, null, null];
  if (values.choice !== 'drink') fail(400, '음료를 고르거나 ‘안 마심’ 을 눌러 주세요.');
  return ['drink', ...await readDrink(client, roundId, values)];
}

// 내 것을 고른다. 몇 번이든 바꾸고, 나중에 저장된 것이 남는다.
export async function choose(pool, { id, values, req }) {
  await inRound(pool, { id, req, lock: 'SHARE' }, async (client, r, me) => {
    if (r.status === 'cancelled') fail(409, '취소된 주문입니다.');
    if (r.status !== 'open') fail(409, LATE);
    const picked = await readChoice(client, r.id, values);
    await client.query(
      `UPDATE drink_people SET choice = $3, menu_id = $4, temp = $5, size = $6, chosen_at = clock_timestamp() WHERE round_id = $1 AND user_id = $2`, [r.id, me, ...picked]);
    await addEvent(client, req, r.id, 'choose');
  });
}

// 하는 일마다 바꾸는 것
const WORK = {
  close: (client, r, values, req) => closeIn(client, req, r.id),
  async ordered(client, r, values, req) {
    await client.query(`UPDATE drink_rounds SET status = 'ordered', rev = rev + 1 WHERE id = $1`, [r.id]);
    await addEvent(client, req, r.id, 'ordered');
  },
  async cancel(client, r, values, req) {
    const reason = readText(values.reason, { name: '까닭', max: REASON_MAX });
    await client.query(`UPDATE drink_rounds SET status = 'cancelled', cancel_reason = $2, rev = rev + 1 WHERE id = $1`, [r.id, reason]);
    await addEvent(client, req, r.id, 'cancel');
  },
  // 이미 음료를 고른 사람의 것만. 안 마신다고 했거나 안 고른 사람에게 음료를 넣어 주지 않는다.
  async change(client, r, values, req) {
    const { rows: [p] } = isId(values.user_id)
      ? await client.query('SELECT user_id::int AS user_id, choice, menu_id, temp, size FROM drink_people WHERE round_id = $1 AND user_id = $2', [r.id, values.user_id]) : { rows: [] };
    if (!p) fail(400, '누구의 것을 바꿀지 골라 주세요.');
    if (p.choice !== 'drink') fail(409, `${p.choice === 'none' ? '안 마신다고 한' : '안 고른'} 사람의 것은 바꿀 수 없습니다.`);
    const picked = await readChoice(client, r.id, values);
    const reason = readText(values.reason, { name: '까닭', max: REASON_MAX });
    if ([p.choice, p.menu_id, p.temp, p.size].every((v, i) => v === picked[i])) fail(400, '지금과 같은 것입니다. 바뀐 것이 없어 저장하지 않았습니다.');
    await client.query(
      `UPDATE drink_people SET choice = $3, menu_id = $4, temp = $5, size = $6, chosen_at = clock_timestamp(), changed_reason = $7, notice = $8 WHERE round_id = $1 AND user_id = $2`,
      [r.id, p.user_id, ...picked, reason, p.user_id !== r.created_by]);   // 모으는 사람이 자기 것을 바꾼 것은 알리지 않는다
    await client.query('UPDATE drink_rounds SET version = version + 1, rev = rev + 1 WHERE id = $1', [r.id]);
    await addEvent(client, req, r.id, 'change');
  },
};

// 차례대로: 볼 수 없으면 404, 지금 상태에서 안 되면 409, 모으는 사람이 아니면 403, 옛 화면이면 409, 적은 것이 틀리면 400.
export async function ownerAction(pool, { id, kind, values, req }) {
  await inRound(pool, { id, req, lock: 'UPDATE' }, async (client, r, me) => {
    const why = WHY_NOT[kind](r);
    if (why) fail(409, why);
    if (r.created_by !== me) fail(403, '모으는 사람만 할 수 있습니다.');
    // 뒤의 것은 잠그기를 기다리는 사이에 마감하는 때가 된 것이다. 다시 그리는 화면이 마감으로 적는다.
    if (values.rev !== String(r.rev) || r.status !== r.stored) fail(409, CHANGED);
    await WORK[kind](client, r, values, req);
  });
}

// 바뀐 본인이 봤다. at 은 화면이 보여 준 것이 정해진 때(없어도 된다). 그 뒤에 또 바뀌었으면 못 본 것이므로 적지 않는다.
export async function markSeen(pool, { id, values, req }) {
  await inRound(pool, { id, req, lock: 'SHARE' }, async (client, r, me) => {
    if (r.status === 'open' || r.status === 'cancelled') fail(409, r.status === 'open' ? '아직 마감 전입니다.' : '취소된 주문입니다.');
    const { rows: [p] } = await client.query('SELECT changed_reason, notice, chosen_at FROM drink_people WHERE round_id = $1 AND user_id = $2 FOR UPDATE', [r.id, me]);
    if (p.changed_reason === null) fail(403, '‘봤음’ 은 바뀐 본인만 누를 수 있습니다.');
    if (!p.notice) fail(409, '이미 본 것으로 적혀 있습니다.');
    if (values.at !== '' && values.at !== p.chosen_at.toISOString()) fail(409, '그 사이에 한 번 더 바뀌었습니다. 아래의 지금 것을 확인하고 다시 눌러 주세요.');
    await client.query('UPDATE drink_people SET notice = false WHERE round_id = $1 AND user_id = $2', [r.id, me]);
    await addEvent(client, req, r.id, 'seen');
  });
}
