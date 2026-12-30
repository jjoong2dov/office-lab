// 연습용 통장 파일 samples/bank.csv 를 만든다. 모두 지어낸 내역이고, 날짜는 오늘(서울) 기준이다. DB 를 쓰지 않는다.
// 첫 줄은 35편의 처음 입금(seed.js 의 FIRST_PAYMENT)과 같은 돈이다. 가상 데이터를 넣은 날과 같은 날에 만들어야 날짜가 맞는다.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BANK_COLUMNS } from '../src/bank-files.js';
import { FIRST_PAYMENT } from './seed.js';

const file = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'samples', 'bank.csv');

const dayBefore = (n) => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' }).format(Date.now() - n * 86_400_000);

export function sampleLines() {
  const [payer, , daysAgo, amount] = FIRST_PAYMENT;
  const yesterday = dayBefore(1);
  return [
    BANK_COLUMNS,
    [dayBefore(daysAgo), 'B-1001', payer, amount, '', ''],
    [yesterday, 'B-1002', '나래디자인', 154000, '', ''],
    [yesterday, 'B-1003', '정하나', 88000, '', ''],
    [yesterday, '', '모르는사람', 12300, '', ''],
    [yesterday, 'B-1004', '전기요금', '', 50000, ''],
  ].map((cells) => cells.join(','));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `\ufeff${sampleLines().join('\n')}\n`);   // BOM 이 있어야 엑셀에서 한글이 깨지지 않는다
  console.log(`만들었습니다: ${file}`);
}
