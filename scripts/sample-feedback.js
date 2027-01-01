// 연습용: 불편 묶음 둘(글 다섯과 셋)과 안 묶은 글 하나. 99편의 불편 모음 화면에서 쓴다. 글은 모두 지어낸 것이다.
//   npm run sample:feedback    이미 있으면 아무것도 넣지 않는다. 그사이에 빼거나 끝낸 것도 그대로 둔다
// 이 명령이 넣은 것은 submit_key 가 아래의 정해진 값이다. 직접 넣으므로 기록(audit_events)에는 남지 않는다.
import { fileURLToPath } from 'node:url';
import { createPool, loadEnv, withTransaction } from '../src/db.js';
import { employed } from '../src/employed.js';
import { addFeedback, addTopic, putInto, screenLabel } from '../src/feedback.js';

const SORTER = 'choi';
// 재고 묶음을 먼저 만든다. daysAgo 는 며칠 전에 적은 것으로 할지다.
const TOPICS = [
  {
    screen: 'stock', title: '창고를 매번 다시 고른다', posts: [
      { who: 'moon', daysAgo: 9, doing: '안양 창고의 재고 확인', stuck: '품목을 바꿀 때마다 창고를 다시 골라야 한다' },
      { who: 'moon', daysAgo: 7, doing: '입고한 것 확인', stuck: '다른 화면에 갔다 오면 창고가 처음 것으로 돌아가 있다' },
      { who: 'moon', daysAgo: 6, doing: '볼펜이 몇 자루 남았는지 보기', stuck: '창고를 또 골라야 해서 한참 걸렸다' },
      { who: 'moon', daysAgo: 3, doing: '안양 창고의 품목 여러 개 보기', stuck: '한 품목을 볼 때마다 창고를 다시 골랐다' },
      { who: 'moon', daysAgo: 1, doing: '아침에 재고 둘러보기', stuck: '오늘도 창고부터 다시 골랐다' },
    ],
  },
  {
    screen: 'approvals', title: '휴대폰에서 의견 칸이 작다', posts: [
      { who: 'kim', daysAgo: 5, doing: '휴대폰으로 결재 의견 적기', stuck: '의견 칸이 작아서 쓴 글이 다 안 보인다' },
      { who: 'lee', daysAgo: 4, doing: '이동하면서 결재하기', stuck: '의견을 두 줄만 적어도 앞 줄이 가려진다' },
      { who: 'park', daysAgo: 2, doing: '반려하는 까닭 적기', stuck: '휴대폰에서 칸이 좁아 오타를 못 봤다' },
    ],
  },
];
const LOOSE = { screen: 'calendar', who: 'seo', daysAgo: 1, doing: '다음 달 일정 보기', stuck: '다음 달로 가려면 여러 번 눌러야 한다' };
const keyOf = (n) => `99000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

// 넣었으면 묶음의 [{ id, screen, title, count }], 이미 있으면 null.
export async function fillFeedback(pool) {
  return withTransaction(pool, async (client) => {
    await client.query(`SELECT pg_advisory_xact_lock(hashtext('sample-feedback'))`);   // 동시에 두 번 돌려도 한 벌만 넣는다
    if ((await client.query('SELECT 1 FROM feedback_topics WHERE submit_key = $1', [keyOf(1)])).rowCount) return null;
    const idOf = async (username) => {
      const { rows: [u] } = await client.query(`SELECT u.id FROM users u WHERE u.username = $1 AND ${employed('u')}`, [username]);
      if (!u) throw new Error(`재직 중인 ${username} 가 없습니다. 연습 DB 면 npm run db:reset 을 먼저 하세요.`);
      return u.id;
    };
    let n = 0;
    const write = async (screen, { who, doing, stuck, daysAgo }) => addFeedback(client, { screen, doing, stuck, daysAgo, actorId: await idOf(who), submitKey: keyOf(100 + ++n) });
    const out = [];
    for (const [i, { screen, title, posts }] of TOPICS.entries()) {
      const id = await addTopic(client, { screen, title, actorId: await idOf(SORTER), submitKey: keyOf(i + 1) });
      for (const post of posts) await putInto(client, await write(screen, post), id);
      out.push({ id, screen, title, count: posts.length });
    }
    await write(LOOSE.screen, LOOSE);
    return out;
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  loadEnv();
  const pool = createPool();
  try {
    const made = await fillFeedback(pool);
    if (made === null) console.log('이미 있어 그대로 두었습니다.');
    else {
      for (const t of made) console.log(`/feedback/topics/${t.id} ${screenLabel(t.screen)}: ${t.title} (글 ${t.count})`);
      console.log(`/feedback/inbox 안 묶은 글 하나 (${screenLabel(LOOSE.screen)})`);
    }
    console.log('lee 로 /feedback, choi 로 /feedback/inbox 에서 봅니다.');
  } catch (e) {
    console.error(`만들지 못했습니다: ${e.message}`);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}
