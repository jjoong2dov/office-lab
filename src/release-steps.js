// 올리기·되돌리기의 단계 (63편). 명령(scripts/release.js)과 운영 화면이 같은 이름을 쓴다. 표(releases.step)에는 왼쪽 것이 들어간다.
export const STEPS = {
  folder: '폴더 확인', paused: '멈췄는지 확인', backup: '백업', migrate: 'migration 적용', health: '새 코드 띄워 보기',
  compare: 'migration 견주기', switch: 'current 바꾸기',
};

// 마지막으로 올리거나 되돌린 것(done)과, 그 뒤에 하려다 안 된 마지막 것(failed) (100편). 저마다 { id, version, action, at } 이고 없으면 null.
export async function lastReleases(db) {
  const last = async (ok) => (await db.query('SELECT id, version, action, at FROM releases WHERE ok = $1 ORDER BY id DESC LIMIT 1', [ok])).rows[0] ?? null;
  const done = await last(true);
  const failed = await last(false);
  return { done, failed: failed && (!done || BigInt(failed.id) > BigInt(done.id)) ? failed : null };
}
