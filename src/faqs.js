// 자주 묻는 답 (97편): faqs, faq_versions, faq_checks, faq_doubts 를 읽고 바꾸는 일은 이 파일에만 둔다.
// 다시 확인할 때가 됐는지는 needsRecheck 하나가 정한다. 목록, 한 건, 홈, 메뉴의 숫자, 찾기가 같이 쓴다. 오래됐다는 것은 틀렸다는 뜻이 아니다.
// 지금 답이 어느 차수인지는 CURRENT 하나가 정한다. 저장하지 않으므로 from_on 이 오면 저절로 바뀐다.
// 누가 무엇을 할 수 있는지는 policy.js 가 정한다. 기록(audit_events)에 질문, 답, 남긴 말, 까닭은 넣지 않는다.
// 잠그는 순서는 질문 → 사용자다. 날은 한국 날짜 'YYYY-MM-DD' 글자이고 DB 시계다. 업무 오류는 TaskError 다.
import { isDay } from './approval-delegation.js';
import { record } from './audit.js';
import { readTx, withTransaction } from './db.js';
import { TODAY, employed } from './employed.js';
import { countInto } from './menu-counts.js';
import { notifyFaqOwner } from './notifications.js';
import { isKey } from './orders.js';
import { canAssignFaqs, canHandOverFaq, canRetireFaq, canSeeFaqDoubt, ownsFaq } from './policy.js';
import { todayInSeoul } from './stock.js';
import { TaskError, readText } from './tasks.js';

export const RECHECK_MONTHS = 12;   // 마지막으로 확인한 날부터 이만큼이 지나면 다시 확인한다. 화면의 글도 이것을 읽는다
export const QUESTION_MAX = 100;
export const BODY_MAX = 2000;
export const BASIS_MAX = 100;
export const REASON_MAX = 200;
export const DOUBT_MAX = 200;
export const BACK_MONTHS = 60;    // 새 질문의 from_on 은 이만큼 전부터
export const AHEAD_MONTHS = 12;   // 고친 답의 from_on 은 이만큼 뒤까지

// fresh 면 화면을 새 submit_key 로 다시 그린다.
const fail = (status, message, more = {}) => { throw Object.assign(new TaskError(status, message), more); };
const isId = (v) => /^\d{1,15}$/.test(String(v));

// ── 규칙 (DB 도 시계도 쓰지 않는다) ─────────────────────
// n 달 뒤(음수면 앞)의 같은 날. 그달에 그 날이 없으면 그달의 마지막 날이다.
export function addMonths(day, n) {
  const [y, m, d] = day.split('-').map(Number);
  const months = y * 12 + (m - 1) + n;
  const year = Math.floor(months / 12);
  const month = months - year * 12;
  const last = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return `${String(year).padStart(4, '0')}-${String(month + 1).padStart(2, '0')}-${String(Math.min(d, last)).padStart(2, '0')}`;
}

// 딱 RECHECK_MONTHS 뒤 같은 날까지는 괜찮고 그다음 날부터다.
export const needsRecheck = (lastCheckedOn, today) => today > addMonths(lastCheckedOn, RECHECK_MONTHS);

// ── 읽기 ─────────────────────────────────────
// 지금 답: from_on 이 day 이거나 지난 차수 가운데 가장 높은 것. 거둔 것은 아니다. f 는 faqs 의 별칭, day 는 SQL 의 날짜.
const CURRENT = (f, day) => `SELECT v.* FROM faq_versions v WHERE v.faq_id = ${f}.id AND v.withdrawn_at IS NULL AND v.from_on <= ${day} ORDER BY v.version DESC LIMIT 1`;

// 질문 하나가 한 줄. $1 은 오늘이다. last_* 는 지금 답을 적은 것과 확인한 것 가운데 늦은 것(같은 날이면 확인)이다.
const FAQS = `
  SELECT f.id::int AS id, f.question, f.owner_id::int AS owner_id, f.status, f.retire_reason, f.rev, f.created_at,
         o.display_name AS owner_name, o.title AS owner_title, o.status = 'left' AS owner_left, o.left_on,
         c.version, c.body, to_char(c.from_on, 'YYYY-MM-DD') AS from_on,
         to_char(l.day, 'YYYY-MM-DD') AS last_on, l.basis AS last_basis, l.checked AS last_is_check, lu.display_name AS last_name, lu.title AS last_title,
         d.n AS doubts, d.since AS doubts_since
    FROM faqs f JOIN users o ON o.id = f.owner_id
    CROSS JOIN LATERAL (${CURRENT('f', '$1::date')}) c
    CROSS JOIN LATERAL (
      SELECT x.* FROM (
        SELECT c.created_on AS day, c.basis, c.actor_id, false AS checked, 0::bigint AS id
        UNION ALL SELECT k.checked_on, k.basis, k.actor_id, true, k.id FROM faq_checks k WHERE k.faq_id = f.id AND k.version = c.version) x
       ORDER BY x.day DESC, x.id DESC LIMIT 1) l
    JOIN users lu ON lu.id = l.actor_id
    CROSS JOIN LATERAL (SELECT count(*)::int AS n, min(created_at) AS since FROM faq_doubts WHERE faq_id = f.id AND settled_at IS NULL) d`;

const judge = (today) => (f) => ({ ...f, recheck: needsRecheck(f.last_on, today) });
const byOldest = (a, b) => b.recheck - a.recheck || (a.last_on < b.last_on ? -1 : a.last_on > b.last_on ? 1 : a.id - b.id);

export const BOXES = { all: '모두', recheck: '다시 확인할 것' };

// 다시 확인할 것이 위이고, 그 안에서는 오래된 것부터. 내린 것은 없다.
export async function listFaqs(pool, box) {
  return readTx(pool, async (db) => {
    const today = await todayInSeoul(db);
    const faqs = (await db.query(`${FAQS} WHERE f.status = 'live'`, [today])).rows.map(judge(today)).sort(byOldest);
    return { today, faqs: box === 'recheck' ? faqs.filter((f) => f.recheck) : faqs };
  });
}

// 홈에 나올 것. turn 은 assign(맡은 사람이 퇴사해 새로 정할 것. 경영지원팀에게)이나 check(내가 맡았고 다시 확인할 것이거나 확인해 달라는 말이 있는 것).
// 퇴사한 사람은 들어오지 못하므로 한 질문이 두 번 나오지 않는다. since 는 그렇게 된 때다.
export async function listMyFaqs(db, user) {
  const today = await todayInSeoul(db);
  const { rows } = await db.query(`${FAQS} WHERE f.status = 'live' AND (f.owner_id = $2 OR ($3::boolean AND o.status = 'left'))`, [today, user.id, canAssignFaqs(user)]);
  return rows.map(judge(today)).flatMap((f) => {
    if (f.owner_left) return [{ ...f, turn: 'assign', since: f.left_on }];
    if (!f.recheck && f.doubts === 0) return [];
    const due = f.recheck ? new Date(`${addMonths(f.last_on, RECHECK_MONTHS)}T00:00:00+09:00`) : null;
    return [{ ...f, turn: 'check', since: due && (f.doubts === 0 || due < f.doubts_since) ? due : f.doubts_since }];
  });
}

// 메뉴의 자주 묻는 답 옆 숫자: 내가 다시 확인할 것. 확인해 달라는 말만 있는 것은 세지 않는다.
export function withFaqs(pool) {
  return async (req, res, next) => {
    if (req.user) {
      await countInto(pool, req, 'faqs', async (db) => {
        const today = await todayInSeoul(db);
        const { rows } = await db.query(`${FAQS} WHERE f.status = 'live' AND f.owner_id = $2`, [today, req.user.id]);
        return rows.map(judge(today)).filter((f) => f.recheck).length;
      });
    }
    next();
  };
}

// 하나와 모든 차수. 없으면 null. versions 는 높은 차수부터이고 state 는 now, next(아직 안 옴), old, withdrawn 이다.
// next_on 은 그 답 다음에 쓴 답이 시작한 날이다. doubts_seen 은 이 사람이 볼 수 있는 말뿐이다. 볼 수 없는 것은 화면에 넘기지 않는다.
export async function loadFaq(pool, user, id) {
  if (!isId(id)) return null;
  return readTx(pool, async (db) => {
    const today = await todayInSeoul(db);
    const { rows: [row] } = await db.query(`${FAQS} WHERE f.id = $2`, [today, id]);
    if (!row) return null;
    const faq = judge(today)(row);
    const { rows: versions } = await db.query(
      `SELECT v.version, v.body, to_char(v.from_on, 'YYYY-MM-DD') AS from_on, v.basis, to_char(v.created_on, 'YYYY-MM-DD') AS created_on, v.withdrawn_at, v.withdraw_reason,
              u.display_name AS actor, u.title AS actor_title
         FROM faq_versions v JOIN users u ON u.id = v.actor_id WHERE v.faq_id = $1 ORDER BY v.version DESC`, [id]);
    let nextOn = null;
    for (const v of versions) {
      v.state = v.withdrawn_at ? 'withdrawn' : v.from_on > today ? 'next' : v.version === faq.version ? 'now' : 'old';
      v.next_on = nextOn;
      if (!v.withdrawn_at) nextOn = v.from_on;
    }
    const { rows: doubts } = await db.query(
      `SELECT d.body, d.actor_id::int AS actor_id, d.created_at, u.display_name AS actor, u.title AS actor_title
         FROM faq_doubts d JOIN users u ON u.id = d.actor_id WHERE d.faq_id = $1 AND d.settled_at IS NULL ORDER BY d.id`, [id]);
    return { today, faq, versions, doubts_seen: doubts.filter((d) => canSeeFaqDoubt(user, faq, d)) };
  });
}

// 찾기(54편)가 쓴다. 질문과 지금 답. 내린 것은 빠지고, 아직 안 온 답과 앞 답에서는 찾지 않는다.
export const FAQ_SEARCH = `
  SELECT f.id, f.question, c.body, to_char(c.from_on, 'YYYY-MM-DD') AS from_on, c.from_on AS sort_on
    FROM faqs f CROSS JOIN LATERAL (${CURRENT('f', TODAY)}) c WHERE f.status = 'live'`;

// ── 쓰기 ─────────────────────────────────────
// 저장이 끝날 때까지 퇴사, 부서 이동과 섞이지 않게 내 줄을 잠그고 다시 읽는다. 재직 중이 아니면 undefined.
async function lockMe(client, req) {
  await client.query('SELECT 1 FROM users WHERE id = $1 FOR SHARE', [req.user.id]);
  return (await client.query(
    `SELECT u.id::int AS id, d.name AS "departmentName" FROM users u JOIN departments d ON d.id = u.department_id WHERE u.id = $1 AND ${employed('u')}`, [req.user.id])).rows[0];
}

// 맡을 사람의 번호. 저장이 끝날 때까지 퇴사하지 못하게 잠근다.
async function readOwner(client, raw) {
  const { rows: [owner] } = isId(raw) ? await client.query(`SELECT u.id::int AS id FROM users u WHERE u.id = $1 AND ${employed('u')} FOR SHARE`, [raw]) : { rows: [] };
  return owner ? owner.id : fail(400, '맡을 사람을 재직 중인 사람 가운데에서 골라 주세요.');
}

function readDay(raw, from, to, what) {
  if (!isDay(raw) || raw < from || raw > to) fail(400, `언제부터 이 방법인지는 ${what}(${from})부터 ${to}까지의 실제로 있는 날로 적어 주세요.`);
  return raw;
}
const readBody = (values) => readText(values.body, { name: '답', max: BODY_MAX, lines: true });
const readBasis = (values) => readText(values.basis, { name: '무엇을 보고 확인했는지', max: BASIS_MAX });
const readReason = (values) => readText(values.reason, { name: '까닭', max: REASON_MAX });

// 한 줄을 넣는다. 볼 것은 부르는 쪽이 이미 봤다. 연습 자료도 이 둘을 쓴다.
// at 은 연습 자료만 준다: 'YYYY-MM-DDTHH:MM:SS+09:00'.
export async function addFaq(client, { question, ownerId, actorId, submitKey, at = null }) {
  return (await client.query(
    `INSERT INTO faqs(question, owner_id, created_by, created_at, submit_key) VALUES ($1, $2, $3, coalesce($4::timestamptz, clock_timestamp()), $5) RETURNING id::int AS id`,
    [question, ownerId, actorId, at, submitKey])).rows[0].id;
}
export async function addVersion(client, { faqId, version, body, fromOn, basis, actorId, createdOn, at = null }) {
  await client.query(
    `INSERT INTO faq_versions(faq_id, version, body, from_on, basis, actor_id, created_on, created_at)
     VALUES ($1, $2, $3, $4::date, $5, $6, $7::date, coalesce($8::timestamptz, clock_timestamp()))`, [faqId, version, body, fromOn, basis, actorId, createdOn, at]);
}

// 이 키로 이미 저장한 질문의 번호. 없으면 null, 다른 사람이 쓴 키면 409.
async function savedBy(db, { values, req }) {
  if (!isKey(values.submit_key)) return null;
  const { rows: [found] } = await db.query('SELECT id::int AS id, created_by::int AS created_by FROM faqs WHERE submit_key = $1', [values.submit_key]);
  if (!found) return null;
  return found.created_by === Number(req.user.id) ? found.id : fail(409, '이 화면의 확인 값은 이미 쓰였습니다. 내용을 확인하고 다시 눌러 주세요.', { fresh: true });
}

// 만들고 번호를 돌려준다. 같은 화면에서 두 번 눌렀으면 처음 저장한 것의 번호다.
export async function createFaq(pool, { values, req }) {
  const before = await savedBy(pool, { values, req });
  if (before !== null) return before;
  if (!isKey(values.submit_key)) fail(400, '화면의 확인 값이 없습니다. 내용을 확인하고 다시 눌러 주세요.', { fresh: true });
  try {
    return await withTransaction(pool, async (client) => {
      const me = await lockMe(client, req);
      if (!me) fail(403, '재직 중인 사람만 적을 수 있습니다.');   // 로그인을 확인한 뒤에 퇴사 처리됐다
      const today = await todayInSeoul(client);
      const question = readText(values.question, { name: '질문', max: QUESTION_MAX });
      const body = readBody(values);
      const fromOn = readDay(values.from_on, addMonths(today, -BACK_MONTHS), today, '5년 전');
      const ownerId = await readOwner(client, values.owner_id);
      const basis = readBasis(values);
      const id = await addFaq(client, { question, ownerId, actorId: me.id, submitKey: values.submit_key });
      await addVersion(client, { faqId: id, version: 1, body, fromOn, basis, actorId: me.id, createdOn: today });
      await notifyFaqOwner(client, { faqId: id, toUserId: ownerId, actorId: me.id });
      await record(client, req, { action: 'faq.create', resourceType: 'faq', resourceId: id });
      return id;
    });
  } catch (e) {
    if (e.code === '23505' && e.constraint === 'faqs_submit_key_key') return savedBy(pool, { values, req });   // 같은 키가 동시에 왔다
    throw e;
  }
}

const settle = (client, faqId) => client.query('UPDATE faq_doubts SET settled_at = clock_timestamp() WHERE faq_id = $1 AND settled_at IS NULL', [faqId]);
const ONLY_OWNER = (what) => `맡은 사람만 ${what} 수 있습니다.`;

// 하는 일마다: state 는 지금 상태에서 안 되면 409 의 말, may 는 이 사람이 할 수 있는가(아니면 no 를 말하고 403), run 이 적은 것을 읽어 저장한다.
// c 는 { client, faq, pending, me, today } 이고 모두 질문을 잠근 다음에 읽은 것이다. pending 은 아직 안 온 답(없으면 null)이다.
const WORK = {
  edit: {
    state: ({ pending }) => (pending ? `${pending.from_on}부터 바뀔 답이 이미 있습니다. 그날까지는 또 고칠 수 없습니다. 잘못 적었으면 먼저 거두어 주세요.` : ''),
    may: ownsFaq, no: ONLY_OWNER('고칠'),
    async run({ client, faq, me, today }, values) {
      const body = readBody(values);
      const fromOn = readDay(values.from_on, faq.from_on, addMonths(today, AHEAD_MONTHS), '지금 답이 시작한 날');
      const basis = readBasis(values);
      const { rows: [{ version }] } = await client.query('SELECT max(version) + 1 AS version FROM faq_versions WHERE faq_id = $1', [faq.id]);   // 거둔 차수도 센다
      await addVersion(client, { faqId: faq.id, version, body, fromOn, basis, actorId: me.id, createdOn: today });
      if (fromOn <= today) await settle(client, faq.id);
    },
  },
  check: {
    may: ownsFaq, no: ONLY_OWNER('확인할'),
    async run({ client, faq, me, today }, values) {
      await client.query(
        'INSERT INTO faq_checks(faq_id, version, basis, checked_on, actor_id, created_at) VALUES ($1, $2, $3, $4::date, $5, clock_timestamp())',
        [faq.id, faq.version, readBasis(values), today, me.id]);
      await settle(client, faq.id);
    },
  },
  withdraw: {
    state: ({ pending }) => (pending ? '' : '거둘 답이 없습니다. 아직 시작하지 않은 답만 거둘 수 있습니다.'),
    may: ownsFaq, no: ONLY_OWNER('거둘'),
    async run({ client, faq, pending }, values) {
      await client.query('UPDATE faq_versions SET withdrawn_at = clock_timestamp(), withdraw_reason = $3 WHERE faq_id = $1 AND version = $2', [faq.id, pending.version, readReason(values)]);
    },
  },
  owner: {
    may: canHandOverFaq, no: '맡은 사람만 넘길 수 있습니다. 맡은 사람이 퇴사했으면 경영지원팀이 새로 정합니다.',
    async run({ client, faq, me }, values) {
      const ownerId = await readOwner(client, values.owner_id);
      if (ownerId === faq.owner_id) fail(400, '지금 맡은 사람과 다른 사람을 골라 주세요.');
      await client.query('UPDATE faqs SET owner_id = $2 WHERE id = $1', [faq.id, ownerId]);
      await notifyFaqOwner(client, { faqId: faq.id, toUserId: ownerId, actorId: me.id });
    },
  },
  retire: {
    may: canRetireFaq, no: '맡은 사람이나 경영지원팀만 내릴 수 있습니다.',
    async run({ client, faq }, values) {
      await client.query(`UPDATE faqs SET status = 'retired', retire_reason = $2, rev = rev + 1 WHERE id = $1`, [faq.id, readReason(values)]);
    },
  },
  // 누구나, rev 없이. 같은 사람이 또 남기면 글만 바뀐다.
  doubts: {
    anyRev: true, may: () => true,
    async run({ client, faq, me }, values) {
      await client.query(
        `INSERT INTO faq_doubts(faq_id, body, actor_id, created_at) VALUES ($1, $2, $3, clock_timestamp())
         ON CONFLICT (faq_id, actor_id) WHERE settled_at IS NULL DO UPDATE SET body = EXCLUDED.body`, [faq.id, readText(values.body, { name: '다른 것 같은 점', max: DOUBT_MAX }), me.id]);
    },
  },
};
export const KINDS = Object.keys(WORK);

// 차례대로: 없으면 404, 지금 상태에서 안 되면 409, 이 사람이 못 하면 403, 옛 화면이면 409, 적은 것이 틀리면 400.
// rev 는 말을 남길 때도 오른다. 맡은 사람이 아직 못 본 말이 확인 한 번에 사라지지 않게 하려는 것이다.
export async function changeFaq(pool, { id, kind, values, req }) {
  const { state, may, no, anyRev, run } = WORK[kind];
  await withTransaction(pool, async (client) => {
    const { rowCount } = isId(id) ? await client.query('SELECT 1 FROM faqs WHERE id = $1 FOR UPDATE', [id]) : { rowCount: 0 };
    const me = rowCount ? await lockMe(client, req) : null;
    if (!me) fail(404, '없는 질문입니다.');
    const today = await todayInSeoul(client);
    const { rows: [faq] } = await client.query(`${FAQS} WHERE f.id = $2`, [today, id]);
    const { rows: [pending = null] } = await client.query(
      `SELECT version, to_char(from_on, 'YYYY-MM-DD') AS from_on FROM faq_versions WHERE faq_id = $1 AND withdrawn_at IS NULL AND from_on > $2::date`, [id, today]);
    const c = { client, faq, pending, me, today };
    const stuck = faq.status === 'retired' ? '내린 답입니다. 아무것도 바꿀 수 없습니다.' : state?.(c);
    if (stuck) fail(409, stuck);
    if (!may(me, faq)) fail(403, no);
    if (!anyRev && values.rev !== String(faq.rev)) fail(409, '저장하지 않았습니다. 이 화면을 연 뒤에 바뀐 것이 있습니다. 지금 것을 확인하고 다시 눌러 주세요.');
    await run(c, values);
    if (kind !== 'retire') await client.query('UPDATE faqs SET rev = rev + 1 WHERE id = $1', [faq.id]);   // 내림은 스스로 올린다. 내린 뒤에는 줄을 바꿀 수 없다
    await record(client, req, { action: 'faq.event', resourceType: 'faq', resourceId: faq.id, detail: { kind } });
  });
}
