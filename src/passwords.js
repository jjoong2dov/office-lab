// 비밀번호를 정하고 바꾸는 일 (59편): 한 번만 쓰는 번호 주기, 번호로 새 비밀번호 정하기, 내 비밀번호 바꾸기. password_resets 는 이 파일만 쓴다.
// 번호와 비밀번호는 DB 에 해시로만 가고, 기록(audit_events)과 서버 로그와 오류 문구에는 넣지 않는다.
// 잠그는 순서는 늘 사용자 → 번호다. 시간은 DB 시계로 재고, 잠금을 기다린 뒤의 때를 보도록 clock_timestamp() 를 쓴다.
import crypto from 'node:crypto';
import { record } from './audit.js';
import { checkPassword, endOtherSessions, endSessions, hashPassword, verifyPassword } from './auth.js';
import { COMMON_PASSWORDS } from './common-passwords.js';
import { withTransaction } from './db.js';
import { employed } from './employed.js';
import { clearPause } from './login-pauses.js';

export const CODE_MINUTES = 15;
export const WRONG_MAX = 5;
export const PASSWORD_MIN = 10;
export const PASSWORD_MAX = 100;
export const CHECKED_HOW = { face: '얼굴을 보고', phone: '알고 있던 번호로 전화해서' };
const SAME_ANSWER = '아이디나 번호가 맞지 않거나 시간이 지났습니다.';

// 업무 오류. 경로가 status 로 답하고 message 를 화면에 보여 준다.
export class PasswordError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const fail = (status, message) => { throw new PasswordError(status, message); };

// ── 새 비밀번호의 규칙 ───────────────────────────────
// 맞으면 null, 아니면 화면에 보여 줄 말. 새로 정할 때만 본다. 이미 있는 비밀번호의 로그인에는 쓰지 않는다.
function passwordProblem({ username, password, password2 }) {
  if (password !== password2) return '새 비밀번호 두 칸이 서로 다릅니다.';
  const length = [...password].length;
  if (length < PASSWORD_MIN || length > PASSWORD_MAX) return `새 비밀번호는 ${PASSWORD_MIN}자에서 ${PASSWORD_MAX}자까지입니다.`;
  const lower = password.toLowerCase();
  if (lower.includes(username.toLowerCase())) return '새 비밀번호에 아이디를 넣을 수 없습니다.';
  if (COMMON_PASSWORDS.has(lower)) return '많은 사람이 쓰는 비밀번호라 받지 않습니다. 다른 것으로 정해 주세요.';
  return null;
}

// ── 번호 ─────────────────────────────────────
const LETTERS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';   // 0 O 1 I L 이 없다
const CODE_LENGTH = 10;
const newCode = () => Array.from({ length: CODE_LENGTH }, () => LETTERS[crypto.randomInt(LETTERS.length)]).join('');
const showCode = (code) => `${code.slice(0, 5)}-${code.slice(5)}`;
const readCode = (text) => text.trim().replaceAll('-', '').toUpperCase();

const LIVE = 'used_at IS NULL AND void_at IS NULL';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// 번호를 만든다. 번호는 이 함수가 돌려주는 값에만 있다. 권한과 자기 것인지는 경로가 먼저 본다.
export async function issueCode(pool, { userId, checkedHow, issueKey, req }) {
  if (!Object.hasOwn(CHECKED_HOW, checkedHow)) fail(400, '본인인지 어떻게 확인했는지 골라 주세요.');
  if (!UUID.test(issueKey)) fail(400, '번호를 주는 화면에서 다시 눌러 주세요.');
  const code = newCode();
  const hash = await hashPassword(code);   // 오래 걸리는 일이라 잠그기 전에 한다
  const usedKey = () => fail(409, '이미 번호를 준 요청입니다. 번호는 다시 보여 드리지 않습니다. 적어 두지 못했으면 새 번호를 주세요.');
  return withTransaction(pool, async (client) => {
    const { rows: [user] } = await client.query(
      `SELECT u.id, ${employed('u')} AS employed FROM users u WHERE u.id = $1 FOR NO KEY UPDATE`, [userId]);
    if ((await client.query('SELECT 1 FROM password_resets WHERE issue_key = $1', [issueKey])).rowCount > 0) usedKey();
    if (!user.employed) fail(409, '지금 재직 중인 사람에게만 번호를 줄 수 있습니다.');
    await client.query(`UPDATE password_resets SET void_at = clock_timestamp(), code_hash = NULL WHERE user_id = $1 AND ${LIVE}`, [user.id]);
    const { rows: [made] } = await client.query(
      `INSERT INTO password_resets(user_id, code_hash, checked_how, issued_by, issue_key, issued_at, expires_at)
       SELECT $1::bigint, $2::text, $3::text, $4::bigint, $5::uuid, t.at, t.at + make_interval(mins => $6) FROM (SELECT clock_timestamp() AS at) t
       ON CONFLICT (issue_key) DO NOTHING RETURNING expires_at`,
      [user.id, hash, checkedHow, req.user.id, issueKey, CODE_MINUTES]);
    if (!made) usedKey();   // 같은 열쇠가 다른 사람 앞으로 동시에 왔다
    await record(client, req, { action: 'password.code', resourceType: 'user', resourceId: user.id, detail: { checked_how: checkedHow } });
    return { code: showCode(code), expiresAt: made.expires_at };
  });
}

// 살아 있는 번호가 있는 재직 중인 사람과 그 번호를 잠근다. 없으면 null.
async function lockLive(client, username) {
  if (username.includes('\0')) return null;   // DB 가 받지 못하는 글자
  const { rows: [user] } = await client.query(
    `SELECT u.id FROM users u WHERE u.username = $1 AND ${employed('u')}
        AND EXISTS (SELECT 1 FROM password_resets r WHERE r.user_id = u.id AND ${LIVE}) FOR NO KEY UPDATE OF u`, [username]);
  if (!user) return null;
  const { rows: [live] } = await client.query(
    `SELECT id, user_id, code_hash, expires_at <= clock_timestamp() AS over FROM password_resets WHERE user_id = $1 AND ${LIVE} FOR UPDATE`, [user.id]);
  return live ?? null;
}

// 번호로 새 비밀번호를 정한다. 안 되면 PasswordError(400).
// 견주는 동안 번호를 잠근다. 한꺼번에 여러 번 보내도 다섯 번을 넘겨 견줄 수 없고, 맞는 번호도 한 번만 쓰인다.
export async function resetPassword(pool, { username: rawName, code: rawCode, password, password2, req }) {
  const username = rawName.trim();
  // 트랜잭션 안에서 오류를 던지면 틀린 횟수까지 되돌려진다. 할 말을 돌려받아, 저장한 뒤에 알린다.
  const problem = await withTransaction(pool, async (client) => {
    const live = await lockLive(client, username);
    const same = await checkPassword(readCode(rawCode), live && !live.over ? live.code_hash : null);   // 견줄 번호가 없을 때도 같은 만큼 계산한다
    if (!live) return SAME_ANSWER;
    if (live.over) {
      await client.query('UPDATE password_resets SET void_at = clock_timestamp(), code_hash = NULL WHERE id = $1', [live.id]);
      return SAME_ANSWER;
    }
    if (!same) {
      await client.query(
        `UPDATE password_resets SET wrong = wrong + 1,
                void_at = CASE WHEN wrong + 1 >= $2 THEN clock_timestamp() END,
                code_hash = CASE WHEN wrong + 1 >= $2 THEN NULL ELSE code_hash END
          WHERE id = $1`, [live.id, WRONG_MAX]);
      await record(client, req, { action: 'password.wrong', resourceType: 'user', resourceId: live.user_id, result: 'denied', actorId: null });
      return SAME_ANSWER;
    }
    const bad = passwordProblem({ username, password, password2 });
    if (bad) return bad;
    await client.query('UPDATE users SET password_hash = $2 WHERE id = $1', [live.user_id, await hashPassword(password)]);
    await client.query('UPDATE password_resets SET used_at = clock_timestamp(), code_hash = NULL WHERE id = $1', [live.id]);
    await endSessions(client, live.user_id);
    await clearPause(client, username);   // 여러 번 틀려 멈춰 있었으면 푼다 (60편)
    await record(client, req, { action: 'password.reset', resourceType: 'user', resourceId: live.user_id, actorId: live.user_id });
    return null;
  });
  if (problem) fail(400, problem);
}

// ── 내 비밀번호 바꾸기 ─────────────────────────────
// 로그인한 사람이 자기 비밀번호를 바꾼다. 이 요청의 로그인만 남긴다. 안 되면 PasswordError(400).
export async function changePassword(pool, { current, password, password2, req }) {
  const wrong = () => fail(400, '지금 비밀번호가 맞지 않습니다.');
  const { rows: [user] } = await pool.query('SELECT password_hash FROM users WHERE id = $1', [req.user.id]);
  if (!await verifyPassword(current, user.password_hash)) wrong();
  const bad = passwordProblem({ username: req.user.username, password, password2 });
  if (bad) fail(400, bad);
  const hash = await hashPassword(password);
  await withTransaction(pool, async (client) => {
    // 확인한 뒤에 다른 곳에서 먼저 바뀌었으면 적은 비밀번호는 이미 옛 것이다.
    const { rowCount } = await client.query(
      'UPDATE users SET password_hash = $3 WHERE id = $1 AND password_hash = $2', [req.user.id, user.password_hash, hash]);
    if (rowCount === 0) wrong();
    await endOtherSessions(client, req);
    await record(client, req, { action: 'password.change', resourceType: 'user', resourceId: req.user.id });
  });
}
