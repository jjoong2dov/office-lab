// "재직 중"의 뜻은 여기 하나뿐이다: 퇴사하지 않았고, 첫날(starts_on)이 정해져 있으면 그날(한국 날짜)이 됐다.
// 로그인, 사람을 고르는 목록, 저장하기 전의 확인이 모두 이 조건을 쓴다. status = 'active' 만 보면 첫날 전인 사람이 섞인다.
// 읽을 때마다 DB 시계로 정하므로 밤에 도는 작업이 없다.
export const TODAY =`(now() AT TIME ZONE 'Asia/Seoul')::date`;

// users 의 별칭을 받아 SQL 조건을 돌려준다.
export const employed = (u) => `(${u}.status = 'active' AND (${u}.starts_on IS NULL OR ${u}.starts_on <= ${TODAY}))`;

// 퇴사하지 않았지만 첫날이 아직 오지 않은 사람인가 (SQL 조건)
export const beforeStart = (u) => `(${u}.status = 'active' AND ${u}.starts_on IS NOT NULL AND ${u}.starts_on > ${TODAY})`;
