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
