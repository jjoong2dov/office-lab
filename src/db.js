import fs from 'node:fs';
import pg from 'pg';

// .env 를 읽는다 (별도 라이브러리 없이)
export function loadEnv(file = new URL('../.env', import.meta.url)) {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
  }
}

export function createPool(url = process.env.DATABASE_URL) {
  if (!url) throw new Error('DATABASE_URL 이 없습니다. .env.example 을 .env 로 복사해 고치세요.');
  return new pg.Pool({ connectionString: url, max: 5 });
}

// 마감한 달의 날짜로 넣으려 했다 (33편). 넣는 길이 여럿이라 DB 트리거가 오류 코드 MC001 로 막고, 여기서 한 번에 바꾼다.
export class ClosedMonthError extends Error {
  constructor() { super('마감한 달입니다. 정정으로 적어 주세요'); this.status = 409; }
}

// 한 트랜잭션으로 묶어 실행한다. fn 이 오류를 던지면 전부 되돌리고 그 오류를 다시 던진다 (MC001 은 ClosedMonthError 로).
export async function withTransaction(pool, fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const out = await fn(client);
    await client.query('COMMIT');
    return out;
  } catch (e) {
    await client.query('ROLLBACK');
    throw e.code === 'MC001' ? new ClosedMonthError() : e;
  } finally {
    client.release();
  }
}

// 여러 번 읽어도 모두 같은 순간의 값이다 (41편). 읽는 동안 다른 사람이 저장한 것은 보이지 않고, 쓰려고 하면 DB 가 막는다.
export async function readTx(pool, fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const out = await fn(client);
    await client.query('COMMIT');
    return out;
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
}

// ms 안에 끝나는 읽기 (57편). fn(db) 는 자기 연결과 자기 트랜잭션에서 돌므로, 여기서 난 오류가 다른 읽기를 망치지 않는다.
// 시간이 넘으면 기다리기를 그만두고 오류를 던진다. 그때 DB 가 하던 일도 멈춘다: 문장마다 남은 시간을 statement_timeout 으로 준다.
// (연결만 끊으면 DB 는 그 문장을 끝까지 돌린다.) 연결을 기다린 시간도 ms 에 들어간다.
export const readWithin = (pool, ms, fn) => within(pool, ms, 'BEGIN READ ONLY', fn);
// 같은 틀의 쓰기 (64편). 시간이 넘으면 되돌린다.
export const writeWithin = (pool, ms, fn) => within(pool, ms, 'BEGIN', fn);

async function within(pool, ms, begin, fn) {
  const deadline = Date.now() + ms;
  let held = null;
  let over = false;
  let timer;
  const ignore = () => {};   // 쓰는 중에 끊기면 다음 질의가 오류를 낸다. 여기서 프로그램이 죽지 않게 한다
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => { over = true; reject(new Error(`${ms}ms 안에 끝내지 못했습니다.`)); }, ms);
  });
  const work = async () => {
    const client = await pool.connect();
    if (over) return client.release();   // 기다리다 시간이 지난 뒤에 온 연결은 쓰지 않고 돌려준다
    held = client;
    client.on('error', ignore);
    await client.query(begin);
    const db = {
      async query(...args) {
        await client.query(`SET LOCAL statement_timeout = ${Math.max(1, deadline - Date.now())}`);
        return client.query(...args);
      },
    };
    const out = await fn(db);
    await client.query('COMMIT');
    return out;
  };
  try {
    const out = await Promise.race([work(), late]);
    held.off('error', ignore);
    held.release();
    return out;
  } catch (e) {
    // 시간이 넘었으면 아직 쓰는 중일 수 있는 연결이라 버린다. 아니면 되돌리고 다시 쓴다.
    if (over) held?.release(true);
    else if (held) await held.query('ROLLBACK').then(() => { held.off('error', ignore); held.release(); }, (broken) => held.release(broken));
    throw e;
  } finally {
    clearTimeout(timer);
  }
}
