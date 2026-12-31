// 꺼낸 묶음이 온전한지 본다: npm run export:verify -- <파일>
// DB 가 필요 없고 디스크에 풀지 않는다. 틀린 것이 있으면 한 줄씩 찍고 종료 코드 1.
import path from 'node:path';
import { sha256File, verifyBundle } from '../src/export-bundle.js';

const arg = process.argv[2];
if (!arg) {
  console.error('쓰는 법: npm run export:verify -- <받은 묶음 파일>');
  process.exitCode = 1;
} else {
  const file = path.resolve(process.env.INIT_CWD || process.cwd(), arg);   // npm 은 코드 폴더로 옮겨서 돌린다
  const { ok, problems } = await verifyBundle(file);
  if (ok) {
    console.log('묶음 안의 파일이 확인.txt, 건수.csv, 첨부 목록과 모두 맞습니다.');
    console.log(`묶음의 sha256: ${await sha256File(file)}`);
    console.log("'자료 꺼내기' 화면의 sha256 과 같은지도 보세요. 다르면 만든 뒤에 바뀐 것입니다.");
  } else {
    for (const p of problems) console.error(p);
    console.error(`맞지 않습니다 (${problems.length}가지).`);
    process.exitCode = 1;
  }
}
