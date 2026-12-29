// 연습용 카드 파일 samples/card.csv 를 만든다. 모두 지어낸 내역이다.
// 이미 있는 결제(가온식당)와 취소할 결제(나루주유소)의 승인번호·승인일은 DB 에서 읽는다. 가상 데이터를 넣은 날이 오늘이 아니어도 맞는다.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { COLUMNS } from '../src/cards.js';
import { loadEnv, createPool } from '../src/db.js';

const file = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'samples', 'card.csv');

export async function sampleLines(db) {
  const { rows } = await db.query(
    `SELECT DISTINCT ON (t.merchant) t.merchant, c.last4, t.approval_no, to_char(t.approved_on, 'YYYY-MM-DD') AS on_day, t.amount
       FROM card_transactions t JOIN cards c ON c.id = t.card_id JOIN users u ON u.id = c.user_id
      WHERE u.username = 'lee' AND t.merchant IN ('가온식당', '나루주유소') AND t.amount > 0
      ORDER BY t.merchant, t.id`);
  const [known, fuel] = ['가온식당', '나루주유소'].map((m) => rows.find((r) => r.merchant === m));
  if (!known || !fuel) throw new Error('가상 카드 결제가 없습니다. 먼저 npm run db:migrate 와 npm run db:seed 를 돌려 주세요.');
  const { rows: [{ today, yesterday }] } = await db.query(
    `SELECT to_char(d, 'YYYY-MM-DD') AS today, to_char(d - 1, 'YYYY-MM-DD') AS yesterday FROM (SELECT (now() AT TIME ZONE 'Asia/Seoul')::date AS d) x`);
  return [
    COLUMNS,
    [known.last4, known.approval_no, known.on_day, known.merchant, known.amount, ''],
    [known.last4, '30009001', yesterday, '마루택시', '18000', ''],
    [fuel.last4, '30009002', today, fuel.merchant, `-${fuel.amount}`, fuel.approval_no],
    ['9999', '30009003', yesterday, '모르는 카드의 가게', '5000', ''],
  ].map((cells) => cells.join(','));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  loadEnv();
  const pool = createPool();
  try {
    const lines = await sampleLines(pool);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `\ufeff${lines.join('\n')}\n`);   // BOM 이 있어야 엑셀에서 한글이 깨지지 않는다
    console.log(`만들었습니다: ${file}`);
  } catch (e) {
    console.error(e.message);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}
