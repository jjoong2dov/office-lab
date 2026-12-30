// 연습용 상대 표 samples/partner.csv 를 만든다. 지금 DB 의 가람문구 기록(오늘까지 60일)에서 한 줄을 빼고 날짜를 하루씩 늦춘 것이다.
// 무엇을 뺐는지는 출력하지 않는다. 앱에서 찾아보는 연습이다.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { addDays } from '../src/attendance.js';
import { toCsv } from '../src/csv-write.js';
import { createPool, loadEnv } from '../src/db.js';
import { PARTNER_COLUMNS } from '../src/statement-match.js';
import { buildStatement } from '../src/statements.js';
import { todayInSeoul } from '../src/stock.js';

const PARTNER = '가람문구';
const DAYS = 60;
const file = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'samples', 'partner.csv');

export async function partnerSample(db) {
  const { rows: [partner] } = await db.query('SELECT id FROM partners WHERE name = $1', [PARTNER]);
  if (!partner) throw new Error(`${PARTNER} 거래처가 없습니다. npm run db:reset 을 먼저 하세요.`);
  const asOf = await todayInSeoul(db);
  const { lines } = await buildStatement(db, { partnerId: partner.id, from: addDays(asOf, -DAYS), asOf });
  const lastOf = (kind) => lines.findLastIndex((l) => l.kind === kind);
  const skip = lastOf('return') >= 0 ? lastOf('return') : lastOf('payment');
  if (skip < 0) throw new Error(`${PARTNER}의 최근 ${DAYS}일에 반품도 입금도 없어 만들 수 없습니다.`);
  // 내용에 붙은 우리 번호(판매 3번)는 상대가 모르는 것이라 뺀다.
  const theirs = lines.filter((_, i) => i !== skip).map((l) => [addDays(l.on, 1), l.label.replace(/ \d+번$/, ''), BigInt(l.amount)]);
  return toCsv([PARTNER_COLUMNS, ...theirs]);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  loadEnv();
  const pool = createPool();
  try {
    const text = await partnerSample(pool);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
    console.log(`만들었습니다: ${file}`);
  } finally {
    await pool.end();
  }
}
