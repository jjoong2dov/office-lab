// 입력을 잠깐 멈춤 (63편). app_pause 를 읽고 쓰는 일은 이 파일에만 둔다.
// 저장 요청은 공유 잠금을 얻은 뒤에 멈췄는지 보고, 응답이 끝날 때까지 쥔다.
// 멈추는 쪽은 멈춤을 먼저 켠 뒤 같은 잠금을 혼자 얻어 본다. 얻었으면 그 전에 시작한 저장이 모두 끝난 것이고, 그 뒤의 저장은 멈춘 것을 본다.
// 잠금은 모두 연결에 딸린 것이라, 쥔 채로 연결이 끊기면 DB 가 푼다.
import pg from 'pg';
import { layout } from './views.js';

export const REASON_MAX = 100;
const WAIT_MS = 30000;
const HOLD_MAX = 5;              // 따로 둔 묶음의 연결 수. 저장은 한 번에 이만큼까지 돌고 나머지는 차례를 기다린다
const LOST_MS = 60000;           // 브라우저가 끊긴 저장이 끝내 답을 만들지 않을 때 잠금을 놓는 시간

const WRITES = [63, 1];          // 저장(공유)과 멈춤(전용)
const OPS = [63, 2];             // 멈추기·열기·올리기·되돌리기는 한 번에 하나만

const sleep = (ms) => new Promise((ok) => { setTimeout(ok, ms); });

// ── 읽기 ──
// 멈췄으면 { paused_at, reason }, 아니면 null. 줄이 없으면 멈추지 않은 것이다.
export async function pauseState(db) {
  return (await db.query('SELECT paused_at, reason FROM app_pause WHERE paused_at IS NOT NULL')).rows[0] ?? null;
}
export const isPaused = async (db) => await pauseState(db) !== null;

// ── 멈추기와 열기 ──
// fn(client) 이 도는 동안 다른 멈추기·열기·올리기·되돌리기는 하지 못한다. 기다리지 않고 바로 오류를 낸다.
export async function withOps(pool, fn) {
  const client = await pool.connect();
  const onError = () => {};      // 도는 중에 끊기면 다음 질의가 오류를 낸다. 여기서 프로그램이 죽지 않게 한다
  client.on('error', onError);
  let broken = false;
  try {
    const { rows: [{ got }] } = await client.query('SELECT pg_try_advisory_lock($1::int, $2::int) AS got', OPS);
    if (!got) throw new Error('다른 멈추기·열기·올리기·되돌리기가 돌고 있습니다. 끝난 뒤에 다시 하세요.');
    try {
      return await fn(client);
    } finally {
      await client.query('SELECT pg_advisory_unlock($1::int, $2::int)', OPS).catch(() => { broken = true; });
    }
  } finally {
    client.off('error', onError);
    client.release(broken);
  }
}

// 멈춤을 켠 뒤에 부른다. 그 전에 시작한 저장이 모두 끝나면 돌아오고, waitMs 안에 안 끝나면 오류를 던진다.
// 줄을 서서 기다리지 않고 되풀이해 물어본다. 줄을 서면 그 뒤에 온 저장이 503 을 받지 못하고 같이 기다린다.
export async function waitForWrites(client, waitMs = WAIT_MS) {
  const deadline = Date.now() + waitMs;
  for (;;) {
    const { rows: [{ got }] } = await client.query('SELECT pg_try_advisory_lock($1::int, $2::int) AS got', WRITES);
    if (got) {
      await client.query('SELECT pg_advisory_unlock($1::int, $2::int)', WRITES);
      return;
    }
    if (Date.now() >= deadline) throw new Error(`하던 저장이 ${waitMs / 1000}초 안에 끝나지 않았습니다.`);
    await sleep(Math.min(100, Math.max(1, deadline - Date.now())));
  }
}

const setOpen = (db) => db.query(
  'INSERT INTO app_pause(one) VALUES (true) ON CONFLICT (one) DO UPDATE SET paused_at = NULL, reason = NULL');

// 멈추고, 하던 저장이 끝나면 돌아온다. 이미 멈춰 있으면 까닭만 바꾸고, 못 기다렸어도 앞의 멈춤은 그대로 둔다.
export async function pause(pool, { reason, waitMs = WAIT_MS } = {}) {
  const text = typeof reason === 'string' ? reason.trim() : '';
  if (text === '' || [...text].length > REASON_MAX || /\p{Cc}/u.test(text)) throw new Error(`까닭을 1자에서 ${REASON_MAX}자 사이로 한 줄에 적어 주세요.`);
  await withOps(pool, async (client) => {
    const already = await isPaused(client);
    try {
      await client.query(
        `INSERT INTO app_pause(one, paused_at, reason) VALUES (true, now(), $1)
         ON CONFLICT (one) DO UPDATE SET paused_at = COALESCE(app_pause.paused_at, now()), reason = EXCLUDED.reason`, [text]);
      await waitForWrites(client, waitMs);
    } catch (e) {
      if (already) throw new Error(`${e.message} 앞서 멈춘 것은 그대로 멈춰 있습니다.`);
      try { await setOpen(pool); } catch (e2) {   // 쥐고 있던 연결이 끊겼을 수 있어 묶음에서 새로 얻는다
        throw new Error(`${e.message} 멈춤을 도로 풀지도 못했습니다(${e2.message}). npm run resume 으로 열어 주세요.`);
      }
      throw new Error(`${e.message} 멈춤을 도로 풀었습니다.`);
    }
  });
}

export async function resume(pool) {
  await withOps(pool, setOpen);
}

// ── 저장하는 쪽 ──
// 앱의 묶음마다 잠금만 얻는 작은 묶음을 하나 둔다. 앱의 묶음에서 얻으면, 잠금을 쥔 저장들이 정작 저장할 연결을 서로 기다리게 된다.
const lockPools = new WeakMap();
function lockPoolOf(pool) {
  let locks = lockPools.get(pool);
  if (!locks) {
    // password 는 pg 가 펼쳐지지 않게 숨겨 두어 따로 옮긴다
    locks = new pg.Pool({ ...pool.options, password: pool.options.password, max: HOLD_MAX });
    locks.on('error', (e) => console.error(`쉬던 잠금 연결이 끊겼습니다: ${e.message}`));
    lockPools.set(pool, locks);
    const end = pool.end.bind(pool);
    pool.end = async (...args) => { await locks.end(); return end(...args); };   // 앱의 묶음을 닫으면 같이 닫는다
  }
  return locks;
}

// 공유 잠금을 얻고, 그다음에 멈췄는지 본다. → { paused, release }. release 는 여러 번 불러도 한 번만 놓는다.
async function hold(pool) {
  const client = await lockPoolOf(pool).connect();
  const onError = (e) => console.error(`저장 중에 잠금 연결이 끊겼습니다: ${e.message}`);
  client.on('error', onError);
  let released = false;
  const release = async () => {
    if (released) return;
    released = true;
    let broken = false;
    await client.query('SELECT pg_advisory_unlock_shared($1::int, $2::int)', WRITES).catch(() => { broken = true; });
    client.off('error', onError);
    client.release(broken);      // 풀지 못했으면 연결을 버린다. 끊기면 DB 가 푼다
  };
  try {
    await client.query('SELECT pg_advisory_lock_shared($1::int, $2::int)', WRITES);
    return { paused: await pauseState(client), release };
  } catch (e) {
    await release();
    throw e;
  }
}

// 요청이 아닌 저장(날짜가 된 인사 발령)이 쓴다. 멈췄으면 fn 을 부르지 않고 { paused: true }, 아니면 { paused: false, result }.
export async function whileOpen(pool, fn) {
  const { paused, release } = await hold(pool);
  try {
    return paused ? { paused: true } : { paused: false, result: await fn() };
  } finally {
    await release();
  }
}

// 짧은 트랜잭션 하나로 끝나는, 요청이 아닌 저장(매달 하는 일의 회차)이 쓴다. 그 트랜잭션이 끝날 때까지 공유 잠금을 쥔다. 멈췄으면 false.
// 저장할 연결로 잠금도 얻으므로 위의 작은 묶음이 필요 없다.
export async function openInTx(db) {
  await db.query('SELECT pg_advisory_xact_lock_shared($1::int, $2::int)', WRITES);
  return !await isPaused(db);
}

// 응답이 끝나면 놓는다. 브라우저가 먼저 끊겨도 저장은 계속 돌고 있을 수 있으므로, 그때는 경로가 답을 다 만들 때까지 쥔다.
function releaseAfter(res, release) {
  let timer = null;
  const done = () => { clearTimeout(timer); release(); };
  res.once('finish', done);
  res.once('close', () => {
    if (res.writableEnded) done();
    else timer = setTimeout(done, LOST_MS).unref();
  });
  const end = res.end;
  res.end = function endAndRelease(...args) {
    const out = end.apply(this, args);
    if (res.closed || res.destroyed) done();
    return out;
  };
}

const READS = ['GET', 'HEAD', 'OPTIONS'];
const LOGIN_PATH = /^\/(login|logout)\/?$/i;   // 멈춘 동안에도 된다

// 앱에 끼운다. 저장 요청은 멈췄으면 503, 아니면 잠금을 쥐고 보낸다. req.paused 는 화면 맨 위의 알림에 쓴다 (views.js).
export function holdWrites(pool) {
  return async (req, res, next) => {
    if (READS.includes(req.method) || LOGIN_PATH.test(req.path)) {
      try { req.paused = await pauseState(pool); } catch (e) { console.error('멈췄는지 읽지 못했습니다.', e); }   // 알림 때문에 화면을 막지 않는다
      return next();
    }
    const { paused, release } = await hold(pool);   // 여기서 난 오류는 저장하지 않고 500 이 된다
    if (paused) {
      await release();
      req.paused = paused;
      return res.status(503).send(layout(req, {
        title: '저장되지 않았습니다',
        body: `<div class="empty"><h1>적던 것은 저장되지 않았습니다</h1><p>입력을 잠깐 멈춘 동안에는 저장할 수 없습니다. 보는 것은 됩니다.</p>
<p>저절로 다시 보내지 않습니다. 뒤로 가서 적던 것을 복사해 두었다가, 다시 열리면 직접 보내 주세요.</p><p><a href="/">홈으로</a></p></div>`,
      }));
    }
    req.holdsWrite = true;
    releaseAfter(res, release);
    next();
  };
}
