// 맡길 때 볼 한 장 (100편): handbook_notes, handbook_tries 를 읽고 쓰는 일은 이 파일에만 둔다.
// 준비됐는지는 isReady 하나가 정한다. 화면의 안내 글(READY_TEXT)도 바로 옆에 둔다.
// 지금 상태는 62~64편의 함수로 읽기만 한다. 여기서 멈추기, 백업, 되돌리기를 실행하지 않는다.
// 잠그는 순서는 일의 이름(advisory) → 사용자다. 업무 오류는 TaskError 다. 기록(audit_events)에 글과 막힌 까닭은 넣지 않는다.
import { record } from './audit.js';
import { backupState } from './backup-status.js';
import { readTx, readWithin, withTransaction } from './db.js';
import { employed } from './employed.js';
import { countNew } from './errors.js';
import { isKey } from './orders.js';
import { pauseState } from './pause.js';
import { canSeeHandbook } from './policy.js';
import { lastReleases } from './release-steps.js';
import { TaskError, readText } from './tasks.js';
import { VERSION } from './version.js';

export const BODY_MAX = 1000;
export const MEMO_MAX = 200;
const STATE_MS = 2000;   // 지금 상태 하나를 읽는 데 기다리는 시간

// fresh 면 화면을 새 submit_key 로 다시 그린다.
const fail = (status, message, more = {}) => { throw Object.assign(new TaskError(status, message), more); };

// ── 다섯 가지 일 ─────────────────────────────────
// where 는 어디서 하는지. code 는 명령이나 주소이고, opsOnly 면 운영 담당만 열 수 있는 주소다.
// practice 면 쓰고 있는 시스템이 아니라 연습용으로 따로 둔 곳에서 해 본다.
// read 는 지금 상태를 읽는다. 볼 때마다 부른다.
export const ITEMS = [
  {
    key: 'start', label: '켜고 끄기',
    where: [
      { code: 'npm start', text: '서버의 코드 폴더에서 켠다. 끄는 것은 켠 창에서 Ctrl+C' },
      { code: '/healthz', text: '켜졌는지와 떠 있는 버전을 본다' },
    ],
    read: async () => ({ version: VERSION }),
  },
  {
    key: 'pause', label: '입력 멈추기와 열기', practice: true,
    where: [
      { code: 'npm run pause -- "까닭"', text: '서버에서 멈춘다' },
      { code: 'npm run resume', text: '서버에서 다시 연다' },
      { code: '/ops/releases', text: '멈췄는지 본다', opsOnly: true },
    ],
    read: async (db) => ({ paused: await pauseState(db) }),
  },
  {
    key: 'backup', label: '백업이 되고 있는지 보기',
    where: [
      { code: '/ops/backups', text: '마지막 시도, 성공, 실패, 복원 확인을 본다', opsOnly: true },
      { code: 'npm run backup:daily', text: '서버에서 매일 도는 명령' },
    ],
    read: async (db, { backupDir }) => backupState(db, { outDir: backupDir }),
  },
  {
    key: 'error', label: '오류 번호로 찾기',
    where: [{ code: '/ops/errors', text: '직원이 말한 번호(E-…)로 찾는다', opsOnly: true }],
    read: async (db) => ({ count: await countNew(db) }),
  },
  {
    key: 'rollback', label: '앞 버전으로 되돌리기', practice: true,
    where: [
      { code: 'npm run rollback', text: '서버에서 코드만 앞 버전으로 바꾼다. 그다음 서버를 다시 켠다' },
      { code: '/ops/releases', text: '올리고 되돌린 결과를 본다', opsOnly: true },
    ],
    read: async (db) => lastReleases(db),
  },
];
export const isItem = (key) => ITEMS.some((x) => x.key === key);

// ── 규칙 (DB 도 시계도 쓰지 않는다) ─────────────────────
// 넘겨줄 준비가 됐는가: 적어 둔 글이 있으면 된다.
// note 는 지금 글 { id, author_id } 이거나 null, tries 는 지금 글로 해 본 것 [{ result, actor_id }] 이다. tries 는 아직 보지 않는다.
export const isReady = ({ note, tries }) => note !== null;
export const READY_TEXT = '적어 둔 글이 있으면 준비된 것으로 셉니다. 해 본 기록은 줄마다 따로 봐 주세요.';

// ── 읽기 ─────────────────────────────────────
// 일마다 연결과 트랜잭션이 따로라, 하나를 못 읽어도 나머지는 나온다. 못 읽은 것은 null 이고 까닭은 서버 출력에만 남긴다.
async function readState(pool, item, more) {
  try {
    return await readWithin(pool, STATE_MS, (db) => item.read(db, more));
  } catch (e) {
    console.error(`지금 상태를 읽지 못했습니다 (${item.key}): ${e.message}`);
    return null;
  }
}

// 다섯 가지를 정해 둔 차례로: { key, label, where, practice, state, note, tries, old, ready }.
// note 는 지금 글(없으면 null), tries 는 지금 글로 해 본 것, old 는 앞 글(새것부터)이고 저마다 tries 가 있다.
export async function loadHandbook(pool, { backupDir }) {
  // 연결은 한 번에 네 개까지만 쓴다 (앱의 묶음은 다섯 개). 켜진 버전은 DB 를 쓰지 않으므로 먼저 읽는다.
  const [first, ...rest] = ITEMS;
  const states = [await first.read(), ...await Promise.all(rest.map((x) => readState(pool, x, { backupDir })))];
  const { notes, tries } = await readTx(pool, async (db) => ({
    notes: (await db.query(
      `SELECT n.id::int AS id, n.item, n.version, n.body, n.author_id::int AS author_id, n.created_at, u.display_name AS author, u.title AS author_title
         FROM handbook_notes n JOIN users u ON u.id = n.author_id ORDER BY n.version DESC`)).rows,
    tries: (await db.query(
      `SELECT t.id::int AS id, t.note_id::int AS note_id, t.result, t.memo, t.app_version, t.actor_id::int AS actor_id, t.created_at,
              u.display_name AS actor, u.title AS actor_title
         FROM handbook_tries t JOIN users u ON u.id = t.actor_id ORDER BY t.id DESC`)).rows,
  }));
  return ITEMS.map((item, i) => {
    const [note = null, ...old] = notes.filter((n) => n.item === item.key).map((n) => ({ ...n, tries: tries.filter((t) => t.note_id === n.id) }));
    const now = note?.tries ?? [];
    return { ...item, state: states[i], note, tries: now, old, ready: isReady({ note, tries: now }) };
  });
}

// ── 쓰기 ─────────────────────────────────────
// 첫 글에는 잠글 줄이 없으므로 일의 이름으로 잠근다. 글과 해 봄을 저장하는 트랜잭션은 모두 이것을 먼저 부른다.
export const lockItem = (client, item) => client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 100))', [`handbook:${item}`]);
// 지금 글 { id, version }. 없으면 null.
async function currentNote(client, item) {
  return (await client.query(
    'SELECT id::int AS id, version FROM handbook_notes WHERE item = $1 ORDER BY version DESC LIMIT 1', [item])).rows[0] ?? null;
}

// 한 줄을 넣는다. 잠그고 볼 것은 부르는 쪽이 이미 했다. 연습 자료도 이 둘을 쓴다.
export async function addNote(client, { item, version, body, authorId, submitKey }) {
  return (await client.query(
    `INSERT INTO handbook_notes(item, version, body, author_id, submit_key, created_at)
     VALUES ($1, $2, $3, $4, $5, clock_timestamp()) RETURNING id::int AS id`, [item, version, body, authorId, submitKey])).rows[0].id;
}
export async function addTry(client, { noteId, result, memo, actorId, submitKey }) {
  return (await client.query(
    `INSERT INTO handbook_tries(note_id, result, memo, app_version, actor_id, submit_key, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, clock_timestamp()) RETURNING id::int AS id`, [noteId, result, memo, VERSION, actorId, submitKey])).rows[0].id;
}

// 역할을 다시 읽는다. 그사이에 거두었거나 퇴사했으면 없는 주소와 같다.
async function lockMe(client, req) {
  await client.query('SELECT 1 FROM users WHERE id = $1 FOR SHARE', [req.user.id]);
  const { rows: [me] } = await client.query(
    `SELECT ARRAY(SELECT role FROM user_roles WHERE user_id = u.id) AS roles FROM users u WHERE u.id = $1 AND ${employed('u')}`, [req.user.id]);
  if (!me || !canSeeHandbook(me)) fail(404, '없는 것입니다.');
}

// 일을 잠그고 work(client) 를 한다. 같은 사람이 같은 submit_key 로 이미 저장했으면 아무것도 하지 않고 돌아온다. 다른 사람이 쓴 키면 409.
const OWNER = { handbook_notes: 'author_id', handbook_tries: 'actor_id' };
async function once(pool, table, { item, key, req }, work) {
  if (!canSeeHandbook(req.user) || !isItem(item)) fail(404, '없는 것입니다.');
  if (!isKey(key)) fail(400, '화면의 확인 값이 없습니다. 내용을 확인하고 다시 눌러 주세요.', { fresh: true });
  const saved = async (db) => {
    const { rows: [found] } = await db.query(`SELECT ${OWNER[table]}::int AS owner FROM ${table} WHERE submit_key = $1`, [key]);
    if (found && found.owner !== Number(req.user.id)) fail(409, '이 화면의 확인 값은 이미 쓰였습니다. 내용을 확인하고 다시 눌러 주세요.', { fresh: true });
    return Boolean(found);
  };
  try {
    await withTransaction(pool, async (client) => {
      await lockItem(client, item);
      await lockMe(client, req);
      // 잠근 다음에 본다. 같은 키가 동시에 왔으면 뒤의 것은 여기서 앞의 것을 본다.
      if (!await saved(client)) await work(client);
    });
  } catch (e) {
    // 같은 키가 다른 일의 글로 동시에 왔다. 잠금이 달라 서로 기다리지 않는다.
    if (e.code === '23505' && e.constraint === `${table}_submit_key_key` && await saved(pool)) return;
    throw e;
  }
}

// 새 글을 적는다. 앞 글은 그대로 두고 차수만 오른다. 그사이에 바뀌었으면 409, 글이 틀리면 400.
export async function writeNote(pool, { item, values, req }) {
  await once(pool, 'handbook_notes', { item, key: values.submit_key, req }, async (client) => {
    const before = (await currentNote(client, item))?.version ?? 0;
    if (values.based_on !== String(before)) fail(409, '저장하지 않았습니다. 이 화면을 연 뒤에 다른 글이 적혔습니다. 지금 글을 확인하고 다시 눌러 주세요.');
    const body = readText(values.body, { name: '적어 둘 글', max: BODY_MAX, lines: true });
    const version = before + 1;
    const id = await addNote(client, { item, version, body, authorId: req.user.id, submitKey: values.submit_key });
    await record(client, req, { action: 'handbook.note', resourceType: 'handbook_note', resourceId: id, detail: { item, version } });
  });
}

// 지금 글로 해 본 것을 적는다. 글이 없거나 지금 글이 아니면 409, 값이 틀리면 400.
export async function writeTry(pool, { item, values, req }) {
  await once(pool, 'handbook_tries', { item, key: values.submit_key, req }, async (client) => {
    const note = await currentNote(client, item);
    if (!note) fail(409, '적어 둔 글이 없습니다. 글을 먼저 적고, 그 글을 보고 해 본 다음 적어 주세요.');
    if (values.note_id !== String(note.id)) fail(409, '저장하지 않았습니다. 지금 글로 해 본 것만 적을 수 있습니다. 지금 글을 보고 다시 해 본 다음 적어 주세요.');
    const { result } = values;
    if (result !== 'ok' && result !== 'stuck') fail(400, '됐는지 막혔는지를 골라 주세요.');
    const memo = result === 'ok' && values.memo.trim() === '' ? null : readText(values.memo, { name: '어디서 막혔는지', max: MEMO_MAX });
    const id = await addTry(client, { noteId: note.id, result, memo, actorId: req.user.id, submitKey: values.submit_key });
    await record(client, req, { action: 'handbook.try', resourceType: 'handbook_try', resourceId: id, detail: { item, result } });
  });
}
