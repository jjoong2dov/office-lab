// 계약의 통지기한 챙기기 (69편): contracts, contract_events 를 읽고 바꾸는 일은 이 파일에만 둔다 (연습 자료를 넣는 sample-contracts.js 만 빼고).
// 앱은 계약을 해석하지 않는다. 통지기한을 계산하지 않고, 저절로 연장으로 바꾸지도 않는다. 날짜는 사람이 적은 것뿐이다.
// 본 것(seen_on), 정한 것(decision), 통지한 것(told_on)은 서로 다르다. 하나를 적는다고 다른 것이 채워지지 않는다.
// 누가 보고 무엇을 할 수 있는지는 policy.js 가 정한다. 기록(audit_events)에 이름, 상대, 근거, 까닭은 넣지 않는다. 업무 오류는 TaskError 다.
import { isDay } from './approval-delegation.js';
import { addDays } from './attendance.js';
import { record } from './audit.js';
import { readTx, withTransaction } from './db.js';
import { TODAY, employed } from './employed.js';
import { UNKNOWN, countInto } from './menu-counts.js';
import { canDecideContract, canManageContracts, canReadContract, canTellContract, isContractHead, isContractOwner, readableContract } from './policy.js';
import { todayInSeoul } from './stock.js';
import { TaskError, readText } from './tasks.js';

export const LOOK_AGAIN_DAYS = 7;   // '봤음' 을 누른 뒤 며칠째 되는 날 다시 나오나
export const NEAR_DAYS = 7;         // 통지기한이 이만큼 안으로 남으면 '봤음' 으로 숨지 않는다. 위의 것과 숫자만 같고 다른 규칙이다
export const AHEAD_DAYS = 30;       // 통지기한 며칠 앞부터 '정할 것' 인가
export const HEAD_DAYS = 14;        // 통지기한이 이만큼 안으로 남았는데 정하지 않았으면 부서장에게도 나온다
export const NAME_MAX = 60;
export const BASIS_MAX = 200;
export const REASON_MAX = 200;

export const KINDS = { rental: '렌털', lease: '임대', service: '유지보수', subscription: '구독', other: '그 밖' };
export const DECISIONS = { keep: '계속 씀', stop: '그만 씀' };
export const TOLD_HOW = { mail: '메일', paper: '우편·문서', phone: '전화' };
export const STATES = { unknown: '확인 필요', over: '통지기한 지남', decide: '정할 것', tell: '통지할 것', ended: '끝난 뒤 정리' };

const fail = (status, message) => { throw new TaskError(status, message); };
const isId = (v) => /^\d{1,15}$/.test(String(v));

// ── 규칙 ─────────────────────────────────────
// 아래 셋은 DB 도 시계도 쓰지 않는다. 날짜는 'YYYY-MM-DD' 글자다.
export const daysUntil = (day, today) => (Date.parse(day) - Date.parse(today)) / 86400000;

// 지금 무엇을 챙겨야 하는가: STATES 의 하나나 null. '봤음' 은 보지 않는다. 위에서부터 먼저 맞는 하나다.
// 통지기한이 지난 것은 끝나는 날을 몰라도 '확인 필요' 보다 앞선다.
export function contractState({ ends_on: endsOn, notice_on: noticeOn, decision, told_on: toldOn, closed }, today) {
  if (closed) return null;
  const mustTell = decision === 'stop' && !toldOn;
  if (noticeOn && today > noticeOn && (!decision || mustTell)) return 'over';
  if (!endsOn || !noticeOn) return 'unknown';
  if (!decision && daysUntil(noticeOn, today) <= AHEAD_DAYS) return 'decide';
  if (mustTell) return 'tell';
  return today > endsOn ? 'ended' : null;
}

// 챙길 것에 나올까. '봤음' 은 '정할 것' 만, 그것도 통지기한이 가깝지 않을 때만 숨긴다.
export function needsLook(contract, today) {
  const state = contractState(contract, today);
  if (state !== 'decide') return state !== null;
  if (!contract.seen_on || daysUntil(contract.notice_on, today) <= NEAR_DAYS) return true;
  return today >= addDays(contract.seen_on, LOOK_AGAIN_DAYS);
}

export const isToldLate = (c) => Boolean(c.told_on && c.notice_on && c.told_on > c.notice_on);

// 맡은 사람이나 부서장으로서 챙길 것인가. 부서장에게는 통지기한이 가까운데(지난 것도) 정하지 않은 것만 나온다.
function isMyLook(user, c, today) {
  if (!needsLook(c, today)) return false;
  if (isContractOwner(user, c)) return true;
  return isContractHead(user, c) && !c.decision && c.notice_on !== null && daysUntil(c.notice_on, today) <= HEAD_DAYS;
}

// ── 읽기 ─────────────────────────────────────
// head_id 는 맡은 사람의 지금 부서의 부서장(auth.js 의 isHead 와 같은 뜻), 없으면 null. owner_left 는 맡은 사람이 퇴사했나.
const HEAD_OF = (dept) => `(SELECT h.user_id FROM department_heads h JOIN users x ON x.id = h.user_id AND x.department_id = h.department_id
   WHERE h.department_id = ${dept} AND h.starts_on <= ${TODAY} AND (h.ends_on IS NULL OR h.ends_on > ${TODAY}) AND ${employed('x')} LIMIT 1)`;
const VIEW = `SELECT * FROM (
  SELECT c.id, c.name, c.other_side, c.kind, to_char(c.ends_on, 'YYYY-MM-DD') AS ends_on, to_char(c.notice_on, 'YYYY-MM-DD') AS notice_on, c.basis,
         c.owner_id, o.display_name AS owner_name, o.status = 'left' AS owner_left, ${HEAD_OF('o.department_id')} AS head_id,
         to_char(c.seen_on, 'YYYY-MM-DD') AS seen_on, c.decision, c.decided_by, d.display_name AS decider, c.decided_at, c.decide_reason,
         to_char(c.told_on, 'YYYY-MM-DD') AS told_on, c.told_how, c.told_by, t.display_name AS teller,
         c.closed_at, c.closed_at IS NOT NULL AS closed, c.rev, c.created_at
    FROM contracts c JOIN users o ON o.id = c.owner_id LEFT JOIN users d ON d.id = c.decided_by LEFT JOIN users t ON t.id = c.told_by) v`;

// 이 사람이 볼 수 있는 계약 모두. 통지기한이 이른 것부터이고, 비어 있는 것은 뒤에 둔다. 읽은 줄마다 붙이는 것:
//   state 표시나 null, look 챙길 것에 나오나, my_look 내가 맡았거나 부서장으로서 챙길 것인가.
// 맡은 사람이 퇴사한 것은 표시와 상관없이 경영지원팀의 챙길 것이다.
export async function listContracts(db, user) {
  const today = await todayInSeoul(db);
  const { rows } = await db.query(`${VIEW} WHERE ${readableContract('v', '$1::bigint', '$2::boolean')} ORDER BY v.notice_on NULLS LAST, v.ends_on NULLS LAST, v.id`,
    [user.id, canManageContracts(user)]);
  return {
    today,
    contracts: rows.map((c) => {
      const myLook = isMyLook(user, c, today);
      const look = canManageContracts(user) ? !c.closed && (c.owner_left || needsLook(c, today)) : myLook;
      return { ...c, state: contractState(c, today), look, my_look: myLook };
    }),
  };
}

// 한 건과 이력. 모두 같은 순간의 값이다. 없거나 볼 수 없으면 contract 가 null 이고, exists 로 둘을 가른다 (거부를 기록할 때만 쓴다).
export async function loadContract(pool, user, id) {
  if (!isId(id)) return { contract: null, exists: false };
  return readTx(pool, async (db) => {
    const { rows: [contract] } = await db.query(`${VIEW} WHERE v.id = $1`, [id]);
    if (!canReadContract(user, contract)) return { contract: null, exists: Boolean(contract) };
    const { rows: events } = await db.query(
      `SELECT e.id, e.kind, e.old, e.new, e.created_at, u.display_name AS actor FROM contract_events e JOIN users u ON u.id = e.actor_id
        WHERE e.contract_id = $1 ORDER BY e.id DESC`, [id]);
    const people = events.flatMap((e) => [e.old, e.new].flatMap((v) => [v.owner_id, v.decided_by, v.told_by])).filter(Boolean);
    const { rows: names } = await db.query('SELECT id, display_name FROM users WHERE id = ANY($1::bigint[])', [people]);
    const today = await todayInSeoul(db);
    return { exists: true, contract: { ...contract, state: contractState(contract, today) }, events, names: new Map(names.map((n) => [n.id, n.display_name])), today };
  });
}

// 맡을 수 있는 사람: 재직자
export async function ownerChoices(db) {
  return (await db.query(
    `SELECT u.id, u.display_name, u.title, d.name AS department_name FROM users u JOIN departments d ON d.id = u.department_id
      WHERE ${employed('u')} ORDER BY d.id, u.display_name, u.id`)).rows;
}

// 메뉴의 '계약' 을 보일지 정한다: 볼 계약이 하나라도 있으면(끝낸 것도) user.seesContracts 가 true. 세지 못했으면 보인다.
export function withContracts(pool) {
  return async (req, res, next) => {
    if (req.user && !canManageContracts(req.user)) {
      await countInto(pool, req, 'contracts', async (db) => (await db.query(
        `SELECT 1 FROM (${VIEW}) w WHERE ${readableContract('w', '$1::bigint', 'false')} LIMIT 1`, [req.user.id])).rowCount);
      req.user.seesContracts = req.counts.contracts === UNKNOWN || req.counts.contracts > 0;
    }
    next();
  };
}

// ── 쓰기 ─────────────────────────────────────
// 화면에서 온 날짜 둘과 근거. 빈칸은 null 이고, 앱이 채우지 않는다.
function readDates(values) {
  const day = (raw, name) => {
    const v = raw.trim();
    if (v !== '' && !isDay(v)) fail(400, `${name}은 실제로 있는 날로 적거나 비워 주세요.`);
    return v || null;
  };
  const endsOn = day(values.ends_on, '끝나는 날');
  const noticeOn = day(values.notice_on, '통지기한');
  const basis = values.basis.trim() === '' ? null : readText(values.basis, { name: '근거', max: BASIS_MAX });
  if (noticeOn && !basis) fail(400, '통지기한을 적었으면 계약서의 어느 조항인지 근거도 적어 주세요. 모르면 통지기한을 비워 둡니다.');
  if (noticeOn && endsOn && noticeOn > endsOn) fail(400, '통지기한은 끝나는 날과 같거나 그보다 앞이어야 합니다.');
  return { ends_on: endsOn, notice_on: noticeOn, basis };
}

function readFields(values) {
  const name = readText(values.name, { name: '이름', max: NAME_MAX });
  const otherSide = readText(values.other_side, { name: '상대', max: NAME_MAX });
  if (!Object.hasOwn(KINDS, values.kind)) fail(400, '종류를 골라 주세요.');
  const dates = readDates(values);
  if (!isId(values.owner_id)) fail(400, '맡은 사람을 골라 주세요.');
  return { name, other_side: otherSide, kind: values.kind, ...dates, owner_id: String(Number(values.owner_id)) };
}

// 맡을 사람이 재직 중인지 본다. 저장이 끝날 때까지 퇴사 처리와 섞이지 않게 줄을 잠근다.
async function checkOwner(client, userId) {
  const { rowCount } = await client.query(`SELECT 1 FROM users u WHERE u.id = $1 AND ${employed('u')} FOR SHARE`, [userId]);
  if (rowCount === 0) fail(400, '맡은 사람을 다시 골라 주세요. 재직 중인 사람만 맡을 수 있습니다.');
}

const addEvent = (client, { id, kind, old, now, actorId }) => client.query(
  'INSERT INTO contract_events(contract_id, kind, old, new, actor_id) VALUES ($1, $2, $3::jsonb, $4::jsonb, $5)',
  [id, kind, JSON.stringify(old), JSON.stringify(now), actorId]);

export async function createContract(pool, { values, req }) {
  const f = readFields(values);
  return withTransaction(pool, async (client) => {
    await checkOwner(client, f.owner_id);
    const { rows: [made] } = await client.query(
      `INSERT INTO contracts(name, other_side, kind, ends_on, notice_on, basis, owner_id, created_by)
       VALUES ($1, $2, $3, $4::date, $5::date, $6, $7, $8) RETURNING id`,
      [f.name, f.other_side, f.kind, f.ends_on, f.notice_on, f.basis, f.owner_id, req.user.id]);
    const filled = Object.fromEntries(Object.entries(f).filter(([, v]) => v !== null));
    await addEvent(client, { id: made.id, kind: 'create', old: {}, now: filled, actorId: req.user.id });
    await record(client, req, { action: 'contract.create', resourceType: 'contract', resourceId: made.id });
    return made.id;
  });
}

const NO_DECISION = { decision: null, decided_by: null, decide_reason: null };
const NOT_TOLD = { told_on: null, told_how: null, told_by: null };

// 할 수 있는 일마다: 누가(can), 왜 안 되는지(only), 무엇이 바뀌는지(work).
// work 는 잠근 계약과 적은 값을 받아 바꿀 칸만 돌려준다. 여기서 쓰지 않는다. 틀린 값은 400, 지금 상태에서 안 되면 409.
export const ACTIONS = {
  edit: {
    can: canManageContracts, only: '계약을 고치는 것은 경영지원팀만 할 수 있습니다.',
    async work(client, c, values) {
      const f = readFields(values);
      // 퇴사한 사람이 맡은 채로도 다른 칸은 고칠 수 있다. 새로 고른 사람만 본다.
      if (f.owner_id !== c.owner_id) await checkOwner(client, f.owner_id);
      // 날짜나 맡은 사람이 바뀌면 앞의 '봤음' 은 지금 것을 본 것이 아니다.
      const fresh = f.ends_on !== c.ends_on || f.notice_on !== c.notice_on || f.owner_id !== c.owner_id;
      return fresh ? { ...f, seen_on: null } : f;
    },
  },
  seen: {
    can: canTellContract, only: '‘봤음’ 은 맡은 사람과 경영지원팀만 누를 수 있습니다.',
    work: (client, c, values, { today }) => ({ seen_on: today }),
  },
  decide: {
    can: canDecideContract, only: '계속 쓸지는 맡은 사람과 그 부서장만 정할 수 있습니다.',
    work(client, c, values, { me }) {
      if (!Object.hasOwn(DECISIONS, values.decision)) fail(400, '계속 쓸지 그만 쓸지 골라 주세요.');
      const reason = readText(values.reason, { name: '까닭', max: REASON_MAX });
      if (values.decision === c.decision && reason === c.decide_reason) fail(400, '이미 그렇게 정했습니다. 바뀐 것이 없어 저장하지 않았습니다.');
      // 정한 것이 바뀌면 앞의 통지를 새 결정에 쓰지 않는다. 까닭만 고치면 그대로 둔다.
      return { decision: values.decision, decided_by: me, decide_reason: reason, ...(values.decision === c.decision ? {} : NOT_TOLD) };
    },
    detail: (changes) => ({ decision: changes.decision }),
  },
  told: {
    can: canTellContract, only: '통지한 것은 맡은 사람과 경영지원팀만 적을 수 있습니다.',
    work(client, c, values, { today, me }) {
      if (c.decision !== 'stop') fail(409, '그만 쓰기로 정한 계약에만 통지를 적을 수 있습니다.');
      if (!isDay(values.told_on)) fail(400, '알린 날은 실제로 있는 날로 적어 주세요.');
      if (values.told_on > today) fail(400, `알린 날은 오늘(${today})까지만 적을 수 있습니다. 아직 알리지 않았으면 알린 뒤에 적어 주세요.`);
      if (!Object.hasOwn(TOLD_HOW, values.told_how)) fail(400, '어떻게 알렸는지 골라 주세요.');
      return { told_on: values.told_on, told_how: values.told_how, told_by: me };
    },
  },
  renew: {
    can: canManageContracts, only: '연장된 것은 경영지원팀만 적을 수 있습니다.',
    work(client, c, values) {
      const dates = readDates(values);
      if (!dates.ends_on) fail(400, '연장됐으면 새 끝나는 날을 적어 주세요.');
      if (c.ends_on && dates.ends_on <= c.ends_on) fail(400, `새 끝나는 날은 지금 끝나는 날(${c.ends_on})보다 뒤여야 합니다. 잘못 적은 날짜는 ‘고치기’ 로 바로잡습니다.`);
      return { ...dates, seen_on: null, ...NO_DECISION, ...NOT_TOLD };
    },
  },
  close: {
    can: canManageContracts, only: '끝낸 것은 경영지원팀만 적을 수 있습니다.',
    work: () => ({ closed_at: true }),
  },
};

const text = (v) => (v === null || v === undefined ? null : String(v));

// 계약 하나를 바꾼다. 볼 수 없으면 404, 할 수 없는 사람이면 403, 끝냈거나 그사이에 바뀌었으면 409.
// 계약 줄을 먼저 잠그고 나서 다시 읽는다. 동시에 와도 뒤에 온 것은 앞의 결과를 보고 거절된다.
export async function changeContract(pool, { id, kind, values, req }) {
  const action = ACTIONS[kind];
  await withTransaction(pool, async (client) => {
    await client.query('SELECT 1 FROM contracts WHERE id = $1 FOR UPDATE', [id]);
    const { rows: [c] } = await client.query(`${VIEW} WHERE v.id = $1`, [id]);
    if (!canReadContract(req.user, c)) fail(404, '없는 계약입니다.');
    if (!action.can(req.user, c)) fail(403, action.only);
    if (c.closed) fail(409, '끝낸 계약은 바꿀 수 없습니다.');
    if (values.rev !== String(c.rev)) fail(409, '보고 있는 사이에 계약이 바뀌었습니다. 아래의 지금 내용을 확인해 주세요.');
    const today = await todayInSeoul(client);
    const changes = await action.work(client, c, values, { today, me: String(req.user.id) });

    const { closed_at: closing, ...cells } = changes;
    const changed = Object.keys(cells).filter((k) => text(cells[k]) !== text(c[k]));
    // '봤음' 은 같은 날 다시 눌러도 탈이 없다. 나머지는 바뀐 것이 없으면 이력에 빈 줄을 남기지 않는다.
    if (changed.length === 0 && !closing) {
      if (kind === 'seen') return;
      fail(400, '바뀐 것이 없어 저장하지 않았습니다.');
    }
    // 칸의 이름은 위의 ACTIONS 에서만 온다. 화면에서 온 글자는 모두 값 자리로 간다.
    const sets = changed.map((k, i) => `${k} = $${i + 2}`);
    if ('decision' in cells) sets.push(`decided_at = ${cells.decision === null ? 'NULL' : 'clock_timestamp()'}`);
    if (closing) sets.push('closed_at = clock_timestamp()');
    await client.query(`UPDATE contracts SET ${sets.join(', ')}, rev = rev + 1 WHERE id = $1`, [id, ...changed.map((k) => cells[k])]);
    const side = (from) => Object.fromEntries(changed.map((k) => [k, text(from[k])]));
    await addEvent(client, { id, kind, old: side(c), now: closing ? { closed_on: today } : side(cells), actorId: req.user.id });
    await record(client, req, { action: `contract.${kind}`, resourceType: 'contract', resourceId: id, detail: action.detail?.(changes) ?? {} });
  });
}
