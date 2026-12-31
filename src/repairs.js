// 고객이 맡긴 물건의 수리 접수 (76편): repairs, repair_events 를 읽고 바꾸는 일은 이 파일에만 둔다 (연습 자료를 넣는 sample-repairs.js 만 빼고).
// 고객에게 금액을 물어봐야 하는지는 mustAsk 하나가 정한다. '하자고 함' 은 고객이 누른 것이 아니라 직원이 듣고 적은 것이다.
// 누가 볼 수 있는지는 policy.js 가 정한다. 이름, 뒤 네 자리, 물건, 금액은 기록(audit_events)에 넣지 않는다. 업무 오류는 TaskError 다.
// 잠그는 순서는 늘 접수 → 사용자다. 날짜는 한국 날짜, 'YYYY-MM-DD' 글자다.
import { isDay } from './approval-delegation.js';
import { formatDocNo } from './approval-number.js';
import { addDays } from './attendance.js';
import { record } from './audit.js';
import { daysUntil } from './contracts.js';
import { readTx, withTransaction, writeWithin } from './db.js';
import { TODAY } from './employed.js';
import { countInto } from './menu-counts.js';
import { isKey } from './orders.js';
import { openInTx } from './pause.js';
import { canUseRepairs, repairOwnerOk } from './policy.js';
import { todayInSeoul } from './stock.js';
import { TaskError, readText } from './tasks.js';

export const ASK_OVER = 100000;      // 이 금액을 넘으면 고객에게 먼저 묻는다. 딱 이 금액은 묻지 않는다. 화면의 금액도 모두 여기서 온다
export const AMOUNT_MAX = 10_000_000;
export const CUSTOMER_MAX = 30;
export const ITEM_MAX = 60;
export const SYMPTOM_MAX = 500;
export const SHOP_MAX = 50;
export const RECEIVED_BACK = 7;      // 받은 날은 며칠 전까지 적을 수 있나
export const SHOP_DAYS = 7;          // 수리점에 이만큼을 넘게 있으면 물어본다
export const KEEP_DAYS = 90;         // 돌려준 날부터 이만큼이 지나면(그다음 날부터) 이름과 뒤 네 자리를 지운다
const FORGET_MS = 2000;

export const HOWS = { phone: '전화', visit: '만나서', mail: '메일' };
export const won = (n) => `${n.toLocaleString('ko-KR')}원`;

// fresh 면 화면을 새 submit_key 로 다시 그린다.
const fail = (status, message, more = {}) => { throw Object.assign(new TaskError(status, message), more); };
const isId = (v) => /^\d{1,15}$/.test(String(v));

// ── 규칙 ─────────────────────────────────────
// 이 금액으로 고치기 전에 고객에게 물어봐야 하는가. 금액 둘만 본다. DB 도 시계도 쓰지 않는다.
export function mustAsk({ estimate, agreed_amount: agreed }) {
  if (estimate === null || estimate === undefined || estimate <= ASK_OVER) return false;
  return agreed === null || agreed === undefined || agreed < estimate;
}

// 지금 고객에게 물어볼 것인가: 금액을 기다리는 것 가운데 안 고치기로 하지 않았고 mustAsk 인 것. 목록, 홈, 메뉴의 숫자가 쓴다.
export const isAsking = (r) => r.status === 'quoting' && !r.unrepaired && mustAsk(r);

// 지금 상태에 며칠째인가. 그 상태가 된 날은 0 이다.
export const daysIn = (r, today) => daysUntil(today, r.since_on);
export const isSlow = (r, today) => ['quoting', 'fixing'].includes(r.status) && daysIn(r, today) > SHOP_DAYS;

const WRONG = {
  here: '아직 수리점에 보내지 않았습니다.', quoting: '수리점의 금액을 기다리는 중입니다.', fixing: '수리점이 고치는 중입니다.',
  ready: '이미 우리에게 돌아왔습니다.', returned: '이미 고객에게 돌려주었습니다.',
};
const NO_FIX = '고객이 안 고치겠다고 한 것입니다.';
const onlyIn = (r, ...statuses) => (statuses.includes(r.status) ? '' : WRONG[r.status]);
const needsAmount = (r) => onlyIn(r, 'quoting') || (r.estimate === null ? '수리점이 말한 금액을 먼저 적어 주세요.' : '');

// 하는 일마다: 지금 상태에서 왜 안 되는지(whyNot. 되면 ''. 아니면 409), 무엇이 바뀌고(set) 이력에 무엇이 남는지(event).
// save 는 잠근 접수를 받는다. 접수를 여기서 바꾸지 않고 돌려주기만 한다. 틀린 값은 400.
export const ACTIONS = {
  send: {
    whyNot: (r) => (r.status === 'here' ? '' : '우리가 받아 둔 것만 수리점에 보낼 수 있습니다.'),
    save(client, r, values) {
      const shop = readText(values.shop, { name: '수리점', max: SHOP_MAX });
      return { set: { status: 'quoting', shop }, event: { note: shop } };
    },
  },
  estimate: {
    whyNot: (r) => onlyIn(r, 'quoting', 'fixing') || (r.unrepaired ? NO_FIX : ''),
    save(client, r, values, { today }) {
      const text = values.amount.trim();
      const amount = /^\d{1,8}$/.test(text) ? Number(text) : 0;
      if (amount < 1 || amount > AMOUNT_MAX) fail(400, `‘금액’ 칸은 1부터 ${AMOUNT_MAX.toLocaleString('ko-KR')}까지의 숫자로만 적어 주세요. 쉼표와 ‘원’ 은 쓰지 않습니다.`);
      if (amount === r.estimate) fail(400, '지금과 같은 금액입니다. 바뀐 것이 없어 저장하지 않았습니다.');
      const stop = r.status === 'fixing' && mustAsk({ estimate: amount, agreed_amount: r.agreed_amount });
      return {
        set: { estimate: amount, estimate_on: today, ...(stop ? { status: 'quoting' } : {}) },
        event: { amount, note: stop ? '고치는 중에 올라 고객에게 다시 물어야 함' : null },
      };
    },
  },
  // 안 고치겠다고 했던 고객이 마음을 바꾸면 이것을 적는다. 그러면 '안 고침' 이 풀린다. 앞의 답은 이력에 남는다.
  agree: {
    whyNot: needsAmount,
    save(client, r, values, { today }) {
      const { agreed_on: on, agreed_how: how } = values;
      if (!isDay(on) || on < r.estimate_on || on > today) fail(400, `들은 날은 금액을 적은 날(${r.estimate_on})부터 오늘(${today})까지로 적어 주세요.`);
      if (!Object.hasOwn(HOWS, how)) fail(400, '어떻게 들었는지 골라 주세요.');
      return { set: { agreed_amount: r.estimate, agreed_on: on, agreed_how: how, unrepaired: false }, event: { amount: r.estimate, note: `${on} ${HOWS[how]}` } };
    },
  },
  refuse: {
    whyNot: (r) => needsAmount(r) || (r.unrepaired ? '이미 안 고침으로 적었습니다.' : ''),
    save: (client, r) => ({ set: { unrepaired: true }, event: { amount: r.estimate } }),
  },
  fix: {
    whyNot: (r) => needsAmount(r) || (r.unrepaired ? NO_FIX : '')
      || (mustAsk(r) ? `${won(ASK_OVER)}을 넘는 금액입니다. 고객이 ${won(r.estimate)}에 하자고 한 것을 먼저 적어 주세요.` : ''),
    save: (client, r) => ({
      set: { status: 'fixing' },
      event: { amount: r.estimate, note: r.agreed_amount === null || r.agreed_amount < r.estimate ? '고객에게 묻지 않음' : null },
    }),
  },
  back: {
    whyNot(r) {
      if (r.status === 'quoting') return r.unrepaired ? '' : '고치게 했거나 안 고침으로 적은 것만 돌아왔다고 적을 수 있습니다.';
      return onlyIn(r, 'fixing');
    },
    save: (client, r) => ({ set: { status: 'ready' }, event: { note: r.unrepaired ? '안 고친 채' : null } }),
  },
  return: {
    whyNot(r) {
      if (r.status === 'returned') return WRONG.returned;
      return ['here', 'ready'].includes(r.status) ? '' : '물건이 아직 수리점에 있습니다. 돌아온 다음에 돌려줄 수 있습니다.';
    },
    save(client, r, values) {
      if (values.checked !== '1') fail(400, '가져가는 사람을 확인하고 표시해 주세요.');
      const unsent = r.status === 'here';
      return { set: { status: 'returned', unrepaired: unsent || r.unrepaired }, event: { note: unsent ? '수리점에 보내지 않고 돌려줌' : null } };
    },
  },
  owner: {
    whyNot: (r) => (r.status === 'returned' ? WRONG.returned : ''),
    async save(client, r, values) {
      const owner = await lockOwner(client, values.owner_id);
      if (owner.id === r.owner_id) fail(400, '이미 맡은 사람입니다. 바뀐 것이 없어 저장하지 않았습니다.');
      return { set: { owner_id: owner.id }, event: { note: `${r.owner_name} → ${owner.display_name}` } };
    },
  },
};

// ── 읽기 ─────────────────────────────────────
// 이름과 뒤 네 자리를 지울 때가 됐나 (SQL 조건). 지우는 것과 읽는 것이 같이 쓴다. 아직 못 지웠어도 화면과 찾기에는 나오지 않는다.
const EXPIRED = `coalesce((r.returned_at AT TIME ZONE 'Asia/Seoul')::date < ${TODAY} - ${KEEP_DAYS}, false)`;

// 금액은 int 로 읽는다. bigint 그대로면 글자로 와서 크기를 견줄 수 없다. asked_at 은 지금 금액을 적은 때다.
const VIEW = `SELECT * FROM (
  SELECT r.id, r.repair_no, CASE WHEN NOT ${EXPIRED} THEN r.customer END AS customer, CASE WHEN NOT ${EXPIRED} THEN r.phone_last4 END AS phone_last4,
         r.item, r.symptom, to_char(r.received_on, 'YYYY-MM-DD') AS received_on, r.owner_id, o.display_name AS owner_name, ${repairOwnerOk('o')} AS owner_ok,
         r.status, r.shop, r.estimate::int AS estimate, to_char(r.estimate_on, 'YYYY-MM-DD') AS estimate_on,
         r.agreed_amount::int AS agreed_amount, to_char(r.agreed_on, 'YYYY-MM-DD') AS agreed_on, r.agreed_how, r.unrepaired,
         r.status_since, to_char(r.status_since AT TIME ZONE 'Asia/Seoul', 'YYYY-MM-DD') AS since_on, r.rev,
         (SELECT max(e.created_at) FROM repair_events e WHERE e.repair_id = r.id AND e.kind = 'estimate') AS asked_at
    FROM repairs r JOIN users o ON o.id = r.owner_id) v`;

const findRepair = async (db, id) => (await db.query(`${VIEW} WHERE v.id = $1`, [id])).rows[0];

// q 가 없으면 안 끝난 것 모두, 있으면 접수번호(뒤 숫자만도 된다)나 전화번호 뒤 네 자리가 맞는 것. 돌려준 것도 찾는다. 받은 지 오래된 것부터다.
export async function listRepairs(pool, q = '') {
  const word = q.trim().toUpperCase();
  return readTx(pool, async (db) => {
    const { rows: repairs } = word === ''
      ? await db.query(`${VIEW} WHERE v.status <> 'returned' ORDER BY v.received_on, v.id`)
      : await db.query(
        `${VIEW} WHERE v.repair_no = $1::text OR ($2::boolean AND (v.repair_no LIKE '%-' || $1::text OR v.phone_last4 = $1::text))
          ORDER BY v.status = 'returned', v.received_on, v.id`, [word, /^\d{4,9}$/.test(word)]);
    return { today: await todayInSeoul(db), repairs };
  });
}

// 하나와 이력(먼저 적은 것부터). 없으면 null. 볼 수 있는 사람인지는 부르기 전에 canUseRepairs 로 본다.
export async function loadRepair(pool, id) {
  if (!isId(id)) return null;
  return readTx(pool, async (db) => {
    const repair = await findRepair(db, id);
    if (!repair) return null;
    const { rows: events } = await db.query(
      `SELECT e.id, e.kind, e.amount::int AS amount, e.note, e.created_at, u.display_name AS actor
         FROM repair_events e JOIN users u ON u.id = e.actor_id WHERE e.repair_id = $1 ORDER BY e.id`, [id]);
    return { repair, events, today: await todayInSeoul(db) };
  });
}

// 맡을 수 있는 사람: 영업팀 재직자
export async function ownerChoices(db) {
  return (await db.query(`SELECT u.id, u.display_name, u.title FROM users u WHERE ${repairOwnerOk('u')} ORDER BY u.display_name, u.id`)).rows;
}

// 우리가 고객에게 말할 차례인 것: 금액을 물어볼 것과 돌아온 것
const needsUs = (r) => isAsking(r) || r.status === 'ready';

// 그 가운데 내가 맡은 것 (홈)
export async function listMyRepairs(db, user) {
  if (!canUseRepairs(user)) return [];
  return (await db.query(`${VIEW} WHERE v.owner_id = $1 AND v.status IN ('quoting', 'ready') ORDER BY v.received_on, v.id`, [user.id])).rows.filter(needsUs);
}

// 메뉴의 숫자: 내 것만이 아니라 영업팀 전체의 것. 다른 부서는 세지 않는다.
export function withRepairs(pool) {
  return async (req, res, next) => {
    if (canUseRepairs(req.user)) {
      await countInto(pool, req, 'repairs', async (db) => {
        const { rows } = await db.query(
          `SELECT status, unrepaired, estimate::int AS estimate, agreed_amount::int AS agreed_amount FROM repairs WHERE status IN ('quoting', 'ready')`);
        return rows.filter(needsUs).length;
      });
    }
    next();
  };
}

// ── 지우기 ───────────────────────────────────
// 돌려준 지 KEEP_DAYS 일이 지난 것의 이름과 뒤 네 자리를 지우고 지운 수를 돌려준다. 저절로 하는 일이라 기록에 누구라고 적지 않는다.
// 입력을 멈춘 동안에는(63편) 지우지 않는다. 함께 열어도 같은 줄을 두 번 세지 않는다: 뒤의 UPDATE 는 앞의 것이 지운 줄을 건너뛴다.
export async function forgetOld(pool) {
  return writeWithin(pool, FORGET_MS, async (db) => {
    const { rowCount: waiting } = await db.query(`SELECT 1 FROM repairs r WHERE r.customer IS NOT NULL AND ${EXPIRED} LIMIT 1`);
    if (waiting === 0 || !await openInTx(db)) return 0;
    const { rowCount: count } = await db.query(
      `UPDATE repairs r SET customer = NULL, phone_last4 = NULL, rev = rev + 1 WHERE r.customer IS NOT NULL AND ${EXPIRED}`);
    if (count > 0) await record(db, null, { action: 'repair.forget', resourceType: 'repair', detail: { count } });
    return count;
  });
}

// 목록을 열 때와 앱을 켤 때 부른다. 던지지 않는다. 실패하면 다음에 다시 한다.
export const tryForget = (pool) => forgetOld(pool).catch((e) => console.error(`수리 접수의 지난 이름을 지우지 못했습니다: ${e.message}`));

// ── 쓰기 ─────────────────────────────────────
// 내가 지금도 영업팀 재직자인가. 저장이 끝날 때까지 퇴사나 부서 이동과 섞이지 않게 줄을 잠근다. 아니면 404.
async function lockMe(client, req) {
  const { rowCount } = await client.query(`SELECT 1 FROM users u WHERE u.id = $1 AND ${repairOwnerOk('u')} FOR SHARE`, [req.user.id]);
  if (rowCount === 0) fail(404, '없는 접수입니다.');
}

async function lockOwner(client, userId) {
  const { rows: [owner] } = !isId(userId) ? { rows: [] } : await client.query(
    `SELECT u.id, u.display_name FROM users u WHERE u.id = $1 AND ${repairOwnerOk('u')} FOR SHARE`, [userId]);
  return owner ?? fail(400, '맡은 사람을 다시 골라 주세요. 영업팀의 재직자만 맡을 수 있습니다.');
}

// 다음 접수번호. 되돌려지면 번호도 되돌려진다. 연도는 받은 날이 아니라 적은 날의 것이다.
export async function nextRepairNo(client) {
  const year = (await todayInSeoul(client)).slice(0, 4);
  const { rows: [{ last_no: seq }] } = await client.query(
    `INSERT INTO repair_counters(year, last_no) VALUES ($1, 1)
     ON CONFLICT (year) DO UPDATE SET last_no = repair_counters.last_no + 1 RETURNING last_no`, [Number(year)]);
  return formatDocNo({ code: 'R', year, seq });
}

const addEvent = (client, { id, kind, amount = null, note = null, actorId }) => client.query(
  'INSERT INTO repair_events(repair_id, kind, amount, note, actor_id, created_at) VALUES ($1, $2, $3, $4, $5, clock_timestamp())', [id, kind, amount, note, actorId]);

// 접수하고 id 를 돌려준다. 같은 사람이 같은 submit_key 를 또 보내면 다른 것은 보지 않고 처음 저장한 것의 id 다.
export async function createRepair(pool, { values, req }) {
  const me = Number(req.user.id);
  const saved = async () => {
    if (!isKey(values.submit_key)) return null;
    const { rows: [found] } = await pool.query('SELECT id, created_by FROM repairs WHERE submit_key = $1', [values.submit_key]);
    return found ? { id: found.id, mine: Number(found.created_by) === me } : null;
  };
  const usedKey = () => fail(409, '이 화면의 확인 값은 이미 쓰였습니다. 내용을 확인하고 다시 눌러 주세요.', { fresh: true });

  const before = await saved();
  if (before?.mine) return before.id;
  if (!canUseRepairs(req.user)) fail(404, '없는 주소입니다.');
  if (before) usedKey();
  if (!isKey(values.submit_key)) fail(400, '화면의 확인 값이 없습니다. 내용을 확인하고 다시 눌러 주세요.', { fresh: true });

  const customer = readText(values.customer, { name: '고객이 불러 달라는 이름', max: CUSTOMER_MAX });
  const last4 = values.phone_last4.trim();
  if (!/^\d{4}$/.test(last4)) fail(400, '전화번호는 뒤 네 자리만 숫자로 적어 주세요. 전체 번호는 받지 않습니다.');
  const item = readText(values.item, { name: '물건', max: ITEM_MAX });
  const symptom = readText(values.symptom, { name: '어디가 이상한지', max: SYMPTOM_MAX, lines: true });

  try {
    return await withTransaction(pool, async (client) => {
      await lockMe(client, req);
      const today = await todayInSeoul(client);
      const first = addDays(today, -RECEIVED_BACK);
      const on = values.received_on;
      if (!isDay(on) || on < first || on > today) fail(400, `받은 날은 ${first}부터 오늘(${today})까지로 적어 주세요.`);
      const owner = await lockOwner(client, values.owner_id);
      // 우리에게 있은 날은 적은 날이 아니라 받은 날부터 센다.
      const { rows: [{ id }] } = await client.query(
        `INSERT INTO repairs(repair_no, customer, phone_last4, item, symptom, received_on, owner_id, status_since, created_by, submit_key)
         VALUES ($1, $2, $3, $4, $5, $6::date, $7,
                 CASE WHEN $8::boolean THEN clock_timestamp() ELSE $6::date::timestamp AT TIME ZONE 'Asia/Seoul' END, $9, $10) RETURNING id`,
        [await nextRepairNo(client), customer, last4, item, symptom, on, owner.id, on === today, me, values.submit_key]);
      await addEvent(client, { id, kind: 'receive', actorId: me });
      await record(client, req, { action: 'repair.create', resourceType: 'repair', resourceId: id });
      return id;
    });
  } catch (e) {
    // 같은 키가 동시에 왔다. UNIQUE 가 하나만 받았고, 이쪽은 번호까지 되돌려졌다.
    if (e.code !== '23505' || e.constraint !== 'repairs_submit_key_key') throw e;
    const first = await saved();
    return first.mine ? first.id : usedKey();
  }
}

// 접수 하나에 ACTIONS 의 일을 한다. 차례대로: 볼 수 없거나 없으면 404, 지금 상태에서 안 되면 409, 옛 화면이면 409, 틀린 값이면 400.
// 볼 수 있는 사람은 모두 할 수 있어서 403 은 없다. 줄을 먼저 잠그고 다시 읽는다. 동시에 와도 뒤에 온 것은 앞의 결과를 보고 거절된다.
export async function changeRepair(pool, { id, kind, values, req }) {
  const action = ACTIONS[kind];
  await withTransaction(pool, async (client) => {
    const { rowCount } = isId(id) ? await client.query('SELECT 1 FROM repairs WHERE id = $1 FOR UPDATE', [id]) : { rowCount: 0 };
    if (rowCount === 0) fail(404, '없는 접수입니다.');
    await lockMe(client, req);
    const r = await findRepair(client, id);
    const why = action.whyNot(r);
    if (why) fail(409, why);
    if (values.rev !== String(r.rev)) fail(409, '저장하지 않았습니다. 이 화면을 연 뒤에 바뀐 것이 있습니다. 지금 상태와 이력을 확인하고 다시 눌러 주세요.');
    const { set, event } = await action.save(client, r, values, { today: await todayInSeoul(client) });
    const next = { ...r, ...set };
    await client.query(
      `UPDATE repairs SET status = $2::text, shop = $3, estimate = $4, estimate_on = $5::date, agreed_amount = $6, agreed_on = $7::date, agreed_how = $8,
              unrepaired = $9, owner_id = $10, rev = rev + 1,
              status_since = CASE WHEN status = $2::text THEN status_since ELSE clock_timestamp() END,
              returned_at = CASE WHEN $2::text = 'returned' THEN clock_timestamp() END WHERE id = $1`,
      [id, next.status, next.shop, next.estimate, next.estimate_on, next.agreed_amount, next.agreed_on, next.agreed_how, next.unrepaired, next.owner_id]);
    await addEvent(client, { id, kind, ...event, actorId: req.user.id });
    await record(client, req, { action: 'repair.event', resourceType: 'repair', resourceId: id, detail: { kind } });
  });
}
