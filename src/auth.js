// 로그인, 세션, CSRF. 이 파일은 시작 코드에 들어 있는 기반이다.
import crypto from 'node:crypto';
import { promisify } from 'node:util';
import { TODAY, employed } from './employed.js';
import { loginPage, keptFrom } from './login-page.js';
import { safeNext } from './safe-next.js';
import { shortAgent } from './user-agent.js';

const scrypt = promisify(crypto.scrypt);
const COOKIE = 'sid';
export const SESSION_HOURS = 12;

// 로그인의 시간과 횟수 (60편). 바꿔 보려면 여기만 고친다.
export const IDLE_MINUTES = 1440;         // 마지막으로 쓴 지 이만큼 지나면 끊는다. 지금은 위의 12시간이 먼저 온다
export const WRONG_LIMIT = 5;             // 같은 아이디로 이만큼 틀리면 멈춘다
export const WRONG_WINDOW_MINUTES = 10;   // 첫 번째 틀린 때부터 이 안에 틀린 것만 센다
export const PAUSE_MINUTES = 5;           // 멈추는 시간

export async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const key = await scrypt(password, salt, 32);
  return `scrypt$${salt.toString('hex')}$${key.toString('hex')}`;
}

// 아직 비밀번호가 없는 계정의 password_hash (58편). 해시의 모양이 아니라서 아래 verifyPassword 가 어떤 비밀번호에도 false 다.
export const NO_PASSWORD = 'none';

export async function verifyPassword(password, stored) {
  const [kind, saltHex, keyHex] = String(stored).split('$');
  if (kind !== 'scrypt' || !saltHex || !keyHex) return false;
  const key = await scrypt(password, Buffer.from(saltHex, 'hex'), 32);
  return crypto.timingSafeEqual(key, Buffer.from(keyHex, 'hex'));
}

// 견줄 해시가 없는 때(없는 아이디, 아직 비밀번호가 없는 계정)에도 같은 계산을 한 번 하고 false 다.
// 답하는 시간으로 아이디가 있는지 알기 어렵게.
const decoy = hashPassword(crypto.randomBytes(16).toString('hex'));
export async function checkPassword(password, stored) {
  const real = typeof stored === 'string' && stored.startsWith('scrypt$');
  const same = await verifyPassword(password, real ? stored : await decoy);
  return real && same;
}

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

function readCookie(req, name) {
  for (const part of (req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i <= 0 || part.slice(0, i).trim() !== name) continue;
    try { return decodeURIComponent(part.slice(i + 1).trim()); } catch { return null; }   // 깨진 값은 로그인하지 않은 것과 같다
  }
  return null;
}

// 살아 있는 로그인의 조건. 요청마다 보는 곳과 목록이 같은 것을 쓴다.
const LIVE = `s.expires_at > now() AND s.last_seen_at > now() - make_interval(mins => ${IDLE_MINUTES})`;

export async function createSession(pool, req, res, userId) {
  const token = crypto.randomBytes(32).toString('hex');
  await pool.query(
    `INSERT INTO sessions(token_hash, user_id, csrf_token, expires_at, agent)
     VALUES ($1, $2, $3, now() + make_interval(hours => $4), $5)`,
    [sha256(token), userId, crypto.randomBytes(16).toString('hex'), SESSION_HOURS, shortAgent(req.headers['user-agent'])],
  );
  res.setHeader('Set-Cookie', `${COOKIE}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_HOURS * 3600}`);
}

export function clearCookie(res) {
  res.setHeader('Set-Cookie', `${COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`);
}

export async function destroySession(pool, req, res) {
  const token = readCookie(req, COOKIE);
  if (token) await pool.query('DELETE FROM sessions WHERE token_hash = $1', [sha256(token)]);
  clearCookie(res);
}

// 이 사람의 로그인을 모두 끊는다 (59편). 부르는 쪽의 트랜잭션 안에서 부른다.
export async function endSessions(client, userId) {
  await client.query('DELETE FROM sessions WHERE user_id = $1', [userId]);
}

// 로그인한 사람의 로그인 가운데 이 요청의 것만 남기고 끊는다. 살아 있던 것을 몇 개 끊었는지 돌려준다.
export async function endOtherSessions(client, req) {
  const { rows } = await client.query(
    `DELETE FROM sessions s WHERE s.user_id = $1 AND s.id <> $2 RETURNING ${LIVE} AS live`, [req.user.id, req.sessionId]);
  return rows.filter((r) => r.live).length;
}

// 이 사람의 로그인 하나를 번호로 끊는다 (60편). others: 다른 사람의 번호라 건드리지 않았다. count: 살아 있던 것을 끊었으면 1.
// 끊긴 로그인은 줄이 없어 누구 것이었는지 모른다. 그래서 없는 번호는 이미 끊긴 것으로 친다.
export async function endSession(client, userId, id) {
  const { rows: [gone] } = await client.query(
    `DELETE FROM sessions s WHERE s.id = $1 AND s.user_id = $2 RETURNING ${LIVE} AS live`, [id, userId]);
  if (gone) return { others: false, count: gone.live ? 1 : 0 };
  const { rowCount } = await client.query('SELECT 1 FROM sessions WHERE id = $1 AND user_id <> $2', [id, userId]);
  return { others: rowCount > 0, count: 0 };
}

// 이 사람의 살아 있는 로그인. 최근에 쓴 것부터. 토큰의 해시는 꺼내지 않는다.
export async function listSessions(pool, userId) {
  const { rows } = await pool.query(
    `SELECT s.id, s.agent, s.created_at, s.last_seen_at FROM sessions s
      WHERE s.user_id = $1 AND ${LIVE} ORDER BY s.last_seen_at DESC, s.id DESC`, [userId]);
  return rows.map((s) => ({ ...s, id: Number(s.id) }));
}

// 요청마다 쿠키 → 세션 → 사용자를 DB 에서 다시 읽는다.
// 재직 중이 아닌 사람(퇴사했거나 첫날 전)은 세션 행이 남아 있어도 로그인한 사람으로 취급하지 않는다.
// 역할(roles)도 요청마다 다시 읽는다. 역할을 빼면 다시 로그인하지 않아도 다음 요청부터 바로 막힌다.
// 마지막으로 쓴 때도 고친다. 1분에 한 번까지만 쓴다. 화면이 저절로 보내는 요청은 X-Background: 1 을 붙이고, 쓴 것으로 치지 않는다.
export function loadUser(pool) {
  return async (req, res, next) => {
    req.user = null;
    req.csrf = null;
    req.sessionId = null;
    const token = readCookie(req, COOKIE);
    if (token) {
      const { rows } = await pool.query(
        `SELECT u.id, u.username, u.display_name, u.title, u.department_id,
                d.name AS department_name, s.csrf_token, s.id AS session_id,
                s.last_seen_at <= now() - interval '1 minute' AS seen_old,
                ARRAY(SELECT role FROM user_roles WHERE user_id = u.id ORDER BY role) AS roles,
                EXISTS (SELECT 1 FROM department_heads h WHERE h.user_id = u.id AND h.department_id = u.department_id
                           AND h.starts_on <= ${TODAY} AND (h.ends_on IS NULL OR h.ends_on > ${TODAY})) AS is_head
           FROM sessions s
           JOIN users u ON u.id = s.user_id
           JOIN departments d ON d.id = u.department_id
          WHERE s.token_hash = $1 AND ${LIVE} AND ${employed('u')}`,
        [sha256(token)],
      );
      if (rows[0]) {
        const r = rows[0];
        req.user = {
          id: Number(r.id), username: r.username, displayName: r.display_name, title: r.title,
          departmentId: Number(r.department_id), departmentName: r.department_name,
          roles: r.roles,
          isHead: r.is_head,   // 지금 자기 부서의 부서장인가
        };
        req.csrf = r.csrf_token;
        req.sessionId = Number(r.session_id);
        if (r.seen_old && req.headers['x-background'] !== '1') {
          await pool.query(`UPDATE sessions SET last_seen_at = now() WHERE id = $1 AND last_seen_at <= now() - interval '1 minute'`, [req.sessionId]);
        }
      }
    }
    next();
  };
}

const DECIDE_PATH = /^(\/approvals\/\d{1,15})\/(approve|reject)\/?$/;

// 로그인하지 않았으면 로그인 화면으로. GET 은 돌아갈 주소를 붙인다 (홈이면 붙이지 않는다).
// 결재의 승인·반려는 화면을 옮기지 않고 401 로 바로 답해, 처리되지 않았다는 것과 적던 이유를 보여 준다.
// 여기서는 아무것도 처리하거나 기록하지 않는다. 누구인지 모르기 때문이다.
export function requireLogin(req, res, next) {
  if (req.user) return next();
  if (req.method === 'POST') {
    const m = req.originalUrl.split('?')[0].match(DECIDE_PATH);
    if (!m) return res.redirect('/login');
    return res.status(401).send(loginPage(req, { next: m[1], kept: keptFrom(m[2], req.body?.note) }));
  }
  const to = safeNext(req.originalUrl);
  res.redirect(to === '/' ? '/login' : `/login?next=${encodeURIComponent(to)}`);
}

export const CSRF_MESSAGE = '요청을 확인할 수 없습니다. 화면을 새로 고친 뒤 다시 시도하세요.';

// 요청에 실려 온 토큰이 세션의 토큰과 같은가.
export function csrfOk(req) {
  const sent = req.body?._csrf || req.headers['x-csrf-token'];
  return Boolean(sent && req.csrf && sent === req.csrf);
}

export const isMultipart = (req) => /^multipart\//i.test(req.headers['content-type'] || '');

// 번호로 새 비밀번호를 정하는 화면(59편)은 로그인하지 않은 사람의 것이라 토큰이 없다. 로그인했는지도 보지 않는다.
// 대신 routes/passwords.js 가 다른 사이트에서 온 요청을 막는다.
const NO_TOKEN_PATH = /^\/password\/?$/i;

// 로그인한 사용자의 POST 는 화면에 심어 둔 토큰이 같이 와야 한다.
// multipart 요청은 본문을 읽기 전에는 _csrf 를 알 수 없어서 여기서는 건너뛴다.
// 건너뛴 요청은 그 경로가 본문을 읽은 뒤에 csrfOk() 로 같은 검사를 해야 한다 (app.js 가 그런 경로만 통과시킨다).
export function checkCsrf(req, res, next) {
  if (req.method !== 'POST' || !req.user || NO_TOKEN_PATH.test(req.path)) return next();
  if (isMultipart(req)) return next();
  if (!csrfOk(req)) return res.status(403).send(CSRF_MESSAGE);
  next();
}
