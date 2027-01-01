// 연습용: 맡길 때 볼 다섯 가지에 글을 하나씩, 해 본 것 셋. 100편의 맡길 때 볼 한 장에서 쓴다. 해 본 것은 지어낸 것이다.
//   npm run sample:handbook    적어 둔 글이 하나라도 있으면 아무것도 넣지 않는다
// 직접 넣으므로 기록(audit_events)에는 남지 않는다. 글의 명령은 이 저장소의 README 에 있는 것이다.
import { fileURLToPath } from 'node:url';
import { createPool, loadEnv, withTransaction } from '../src/db.js';
import { employed } from '../src/employed.js';
import { ITEMS, addNote, addTry, lockItem } from '../src/handbook.js';

const PREFIX = '연습: ';
const AUTHOR = 'jung';
const BODIES = {
  start: `서버의 코드 폴더에서 npm start 로 켠다. 끄는 것은 켠 창에서 Ctrl+C 다.
켠 뒤에 /healthz 를 열어 "ok":true 와 버전을 본다.
DB 접속 주소는 코드 폴더의 .env 에 있다. 모르면 개발팀 정유나에게 물어본다.`,
  pause: `서버의 코드 폴더에서 npm run pause -- "새 버전을 올립니다" 를 한다. '이제 멈췄습니다' 가 나와야 멈춘 것이다.
멈춘 동안 보는 것은 되고 저장은 안 된다.
끝나면 npm run resume 으로 연다. 여는 것을 잊지 않는다.`,
  backup: `운영의 매일 도는 백업(/ops/backups)에서 마지막 성공이 24시간 안인지 본다. 운영 담당만 열 수 있다.
서버에서는 cron 이 매일 02:00 에 npm run backup:daily 와 같은 일을 한다. 안 됐으면 backup-daily.log 를 본다.
되살려 보는 것은 npm run restore 이고, 늘 새로 만든 빈 DB 와 빈 폴더에만 한다.`,
  error: `직원에게 화면에 나온 번호(E- 로 시작)를 물어본다.
운영의 오류(/ops/errors)에서 그 번호로 찾는다. 소문자여도 되고 줄표가 없어도 된다.
오류의 원문은 서버 출력에서 같은 번호로 찾는다.`,
  rollback: `서버의 코드 폴더에서 npm run rollback 을 하고 서버를 다시 켠다. 코드만 바뀌고 입력한 자료는 그대로다.
새 버전이 migration 을 하나라도 더했으면 되돌리지 않는다. 그때는 개발팀 정유나에게 물어본다.
켠 뒤에 /healthz 에서 버전을 본다.`,
};
const TRIES = [
  { item: 'backup', who: 'choi', result: 'ok', memo: null },
  { item: 'error', who: 'choi', result: 'stuck', memo: '운영 화면이 열리지 않음. 권한이 없는 것 같음' },
  { item: 'start', who: 'jung', result: 'ok', memo: null },
];
const keyOf = (n) => `10000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

// 넣었으면 { notes, tries } 의 수, 이미 글이 있으면 null.
export async function fillHandbook(pool) {
  return withTransaction(pool, async (client) => {
    for (const { key } of ITEMS) await lockItem(client, key);   // 화면에서 적는 것, 동시에 두 번 돌린 것과 섞이지 않는다
    if ((await client.query('SELECT 1 FROM handbook_notes LIMIT 1')).rowCount) return null;
    const idOf = async (username) => {
      const { rows: [u] } = await client.query(`SELECT u.id FROM users u WHERE u.username = $1 AND ${employed('u')}`, [username]);
      if (!u) throw new Error(`재직 중인 ${username} 가 없습니다. 연습 DB 면 npm run db:reset 을 먼저 하세요.`);
      return u.id;
    };
    const notes = {};
    for (const [i, { key }] of ITEMS.entries()) {
      notes[key] = await addNote(client, { item: key, version: 1, body: PREFIX + BODIES[key], authorId: await idOf(AUTHOR), submitKey: keyOf(i + 1) });
    }
    for (const [i, { item, who, result, memo }] of TRIES.entries()) {
      await addTry(client, { noteId: notes[item], result, memo: memo && PREFIX + memo, actorId: await idOf(who), submitKey: keyOf(101 + i) });
    }
    return { notes: ITEMS.length, tries: TRIES.length };
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  loadEnv();
  const pool = createPool();
  try {
    const made = await fillHandbook(pool);
    console.log(made === null ? '이미 적어 둔 글이 있어 그대로 두었습니다.' : `글 ${made.notes}개와 해 본 것 ${made.tries}개를 넣었습니다.`);
    console.log('jung 이나 choi 로 /handbook 에서 봅니다.');
  } catch (e) {
    console.error(`만들지 못했습니다: ${e.message}`);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}
