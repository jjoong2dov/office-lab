// 올리기·되돌리기의 단계 (63편). 명령(scripts/release.js)과 운영 화면이 같은 이름을 쓴다. 표(releases.step)에는 왼쪽 것이 들어간다.
export const STEPS = {
  folder: '폴더 확인', paused: '멈췄는지 확인', backup: '백업', migrate: 'migration 적용', health: '새 코드 띄워 보기',
  compare: 'migration 견주기', switch: 'current 바꾸기',
};
