// 연습용: 영업팀의 지난달과 이번 달 예산 500,000원씩과 경비 셋. 78편의 부서 경비 화면에서 쓴다.
//   npm run sample:budget     없는 것만 넣는다. 이미 정한 예산과 이번 달에 이미 올린 연습 경비는 그대로 둔다
// 경비는 화면과 같은 길(routes/approvals.js)로 올리고, 영수증을 붙이고, 승인한다. 그래서 기록과 알림도 남는다.
// 앱을 통째로 켜지 않는다. 켤 때 하는 뒷정리(꺼내다 멈춘 자료 등)가 돌고 있는 앱의 일을 건드리지 않게, 결재 경로만 잠깐 띄운다.
// 지난달 예산은 화면으로는 정할 수 없어 표에 바로 넣는다.
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { prepareFilesDir } from '../src/app.js';
import { checkCsrf, createSession, destroySession, loadUser } from '../src/auth.js';
import { setBudget } from '../src/budgets.js';
import { loadForms } from '../src/approval-form.js';
import { createPool, loadEnv, withTransaction } from '../src/db.js';
import { withCounts } from '../src/notifications.js';
import { canSetBudget } from '../src/policy.js';
import { approvalRoutes } from '../src/routes/approvals.js';

const DEPARTMENT = '영업팀';
const AMOUNT = 500000;
const SETTER = 'yoon';
const CLAIMS = [
  { who: 'kim', title: '연습: 거래처 방문 숙박', on: 'first', amount: 120000, category: '숙박', approvers: ['seo', 'yoon'] },
  { who: 'lee', title: '연습: 행사 물품', on: 'first', amount: 230000, category: '물품', approvers: [] },
  { who: 'kim', title: '연습: 지난달 말 식비', on: 'last_month', amount: 80000, category: '식비', approvers: [] },
];
// 지어낸 영수증. 회색 줄 몇 개를 그린 작은 PNG 다.
const RECEIPT = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAADAAAABACAAAAAB5S6uaAAAAN0lEQVR42mP4TyJgGNUwqgGvBhusYDSUBkc8YIuN0WAdzQ+j+WE0lEbzw2g8YIuV0WAd1YADAADUB3xM8MsDqwAAAABJRU5ErkJggg==', 'base64');

// 결재 경로만 있는 앱에 사람마다 로그인해 요청을 보낸다. 끝나면 만든 로그인을 지우고 닫는다.
async function withApprovals(pool, fn) {
  const app = express();
  app.use(express.urlencoded({ extended: false, limit: '1mb' }), loadUser(pool), checkCsrf, withCounts(pool), approvalRoutes(pool, prepareFilesDir()));
  const server = await new Promise((ok, no) => {
    const s = app.listen(0, '127.0.0.1', () => ok(s));
    s.once('error', no);
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const logins = new Map();
  const jar = () => {
    let cookie = '';
    return { get cookie() { return cookie; }, setHeader: (_, v) => { cookie = v.split(';')[0]; } };
  };
  async function login(username) {
    if (logins.has(username)) return logins.get(username);
    const { rows: [user] } = await pool.query('SELECT id FROM users WHERE username = $1', [username]);
    if (!user) throw new Error(`${username} 이 없습니다. 연습 DB 면 npm run db:reset 을 먼저 하세요.`);
    const res = jar();
    await createSession(pool, { headers: { 'user-agent': 'sample-budget' } }, res, user.id);
    const token = crypto.createHash('sha256').update(res.cookie.slice('sid='.length)).digest('hex');
    const { rows: [{ csrf_token: csrf }] } = await pool.query('SELECT csrf_token FROM sessions WHERE token_hash = $1', [token]);
    logins.set(username, { cookie: res.cookie, csrf });
    return logins.get(username);
  }
  // 저장되면 302 다. 아니면 화면에 나온 까닭을 붙여 오류를 던진다.
  async function post(username, path, fields, file = null) {
    const { cookie, csrf } = await login(username);
    const body = file ? new FormData() : new URLSearchParams();
    for (const [k, v] of Object.entries({ _csrf: csrf, ...fields })) body.append(k, v);
    if (file) body.append('file', new Blob([file], { type: 'image/png' }), '연습용-영수증.png');
    const res = await fetch(base + path, { method: 'POST', headers: { cookie }, body, redirect: 'manual' });
    const text = await res.text();
    if (res.status === 302 && res.headers.get('location') !== '/login') return res.headers.get('location');
    const why = text.match(/<p class="error"[^>]*>([^<]*)/)?.[1] ?? text.match(/<h1>[^<]*<\/h1><p>([^<]*)/)?.[1] ?? '';
    throw new Error(`${username} 의 ${path} 가 ${res.status} 로 끝났습니다. ${why}`);
  }
  try {
    return await fn(post);
  } finally {
    for (const { cookie } of logins.values()) await destroySession(pool, { headers: { cookie } }, { setHeader() {} });
    await new Promise((ok) => { server.close(ok); server.closeAllConnections(); });
  }
}

async function addBudgets(pool, days) {
  const { rows: [dept] } = await pool.query('SELECT id FROM departments WHERE name = $1', [DEPARTMENT]);
  const { rows: [setter] } = await pool.query(
    `SELECT u.id::int AS id, d.name AS "departmentName", EXISTS (SELECT 1 FROM department_heads h WHERE h.user_id = u.id AND h.department_id = d.id
              AND h.starts_on <= $2::date AND (h.ends_on IS NULL OR h.ends_on > $2::date)) AS "isHead"
       FROM users u JOIN departments d ON d.id = u.department_id WHERE u.username = $1`, [SETTER, days.today]);
  if (!dept || !canSetBudget(setter)) throw new Error(`${DEPARTMENT}과 경영지원팀 부서장 ${SETTER} 이 있어야 합니다. 연습 DB 면 npm run db:reset 을 먼저 하세요.`);
  const isSet = async (month) => (await pool.query(
    'SELECT 1 FROM dept_budgets WHERE department_id = $1 AND month = $2::date', [dept.id, `${month}-01`])).rowCount > 0;
  const done = [];

  const last = days.last_month.slice(0, 7);
  const made = await withTransaction(pool, async (client) => {
    const { rows: [budget] } = await client.query(
      'INSERT INTO dept_budgets(department_id, month, amount) VALUES ($1, $2::date, $3) ON CONFLICT DO NOTHING RETURNING id', [dept.id, `${last}-01`, AMOUNT]);
    if (budget) await client.query('INSERT INTO dept_budget_log(budget_id, new_amount, actor_id) VALUES ($1, $2, $3)', [budget.id, AMOUNT, setter.id]);
    return Boolean(budget);
  });
  done.push({ title: `${DEPARTMENT} ${last} 예산`, made });

  const month = days.today.slice(0, 7), already = await isSet(month);
  if (!already) {
    await setBudget(pool, { values: { department_id: String(dept.id), month, amount: String(AMOUNT), reason: '', rev: '0' }, req: { user: setter } });
  }
  done.push({ title: `${DEPARTMENT} ${month} 예산`, made: !already });
  return done;
}

// 경비 하나. 앞서 돌다 멈췄으면 남은 것(영수증, 승인)만 한다. 사람이 반려하거나 회수한 것은 다시 올리지 않는다.
async function addClaim(pool, post, form, days, c) {
  const read = async () => (await pool.query(
    `SELECT d.id, d.status, (SELECT count(*)::int FROM approval_attachments a WHERE a.doc_id = d.id) AS receipts,
            (SELECT u.username FROM approval_steps s JOIN users u ON u.id = s.assignee_id WHERE s.doc_id = d.id AND s.step_no = d.current_step) AS turn
       FROM approval_docs d JOIN users r ON r.id = d.requester_id
      WHERE r.username = $1 AND d.form_id = $2 AND d.title = $3 AND (d.created_at AT TIME ZONE 'Asia/Seoul')::date >= $4::date
      ORDER BY d.id LIMIT 1`, [c.who, form.id, c.title, days.first])).rows[0];
  let doc = await read();
  const made = !doc;
  if (made) {
    await post(c.who, '/approvals', {
      form_id: form.id, form_version_id: form.version_id, submit_key: crypto.randomUUID(), title: c.title, body: '부서 경비 화면을 보려고 넣은 연습 자료입니다.',
      field_spent_on: days[c.on], field_amount: String(c.amount), field_category: c.category, field_reason: '연습용으로 지어낸 것',
    });
    doc = await read();
  }
  if (doc.status === 'in_progress' && doc.receipts === 0) await post(c.who, `/approvals/${doc.id}/attachments`, {}, RECEIPT);
  for (const approver of c.approvers) {
    const now = await read();
    if (now.status === 'in_progress' && now.turn === approver) await post(approver, `/approvals/${doc.id}/approve`, { note: '' });
  }
  return { title: `${c.title} ${c.amount.toLocaleString('ko-KR')}원`, made };
}

// [{ title, made }]. made 가 false 면 이미 있어 그대로 둔 것이다.
export async function fillBudget(pool) {
  const lock = await pool.connect();   // 동시에 두 번 돌려도 한 벌만 넣는다
  try {
    await lock.query(`SELECT pg_advisory_lock(hashtext('sample-budget'))`);
    const { rows: [days] } = await lock.query(
      `SELECT to_char(today, 'YYYY-MM-DD') AS today, to_char(date_trunc('month', today), 'YYYY-MM-DD') AS first, to_char(date_trunc('month', today) - interval '1 day', 'YYYY-MM-DD') AS last_month
         FROM (SELECT (now() AT TIME ZONE 'Asia/Seoul')::date AS today) t`);
    const form = (await loadForms(pool)).find((f) => f.code === 'EXPENSE');
    if (!form) throw new Error('경비 청구 양식이 없습니다. npm run db:seed 를 먼저 하세요.');
    const done = await addBudgets(pool, days);
    await withApprovals(pool, async (post) => {
      for (const c of CLAIMS) done.push(await addClaim(pool, post, form, days, c));
    });
    return done;
  } finally {
    lock.release(true);   // 연결을 닫으면 잠금도 풀린다
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  loadEnv();
  const pool = createPool();
  try {
    for (const d of await fillBudget(pool)) console.log(`${d.title}: ${d.made ? '넣었습니다.' : '이미 있어 그대로 두었습니다.'}`);
    console.log('seo 로 /budgets 에서 봅니다.');
  } catch (e) {
    console.error(`만들지 못했습니다: ${e.message}`);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}
