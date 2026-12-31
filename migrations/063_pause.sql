-- 63편: 입력을 잠깐 멈춤과, 올리기·되돌리기의 결과. 쓰는 일은 src/pause.js 와 scripts/release.js 가 한다.
-- 두 표의 행은 백업에 넣지 않는다 (scripts/backup-common.js). 멈춘 채로 백업하므로, 넣으면 되살린 것도 멈춘 채로 열린다.

-- 늘 한 줄. paused_at 이 비어 있으면 멈추지 않은 것이다. 되살린 뒤에는 줄이 없을 수 있고, 그것도 멈추지 않은 것으로 친다.
CREATE TABLE app_pause (
  one       boolean PRIMARY KEY DEFAULT true CHECK (one),
  paused_at timestamptz NULL,
  reason    text NULL CHECK (char_length(reason) BETWEEN 1 AND 100),
  CONSTRAINT app_pause_both_check CHECK ((paused_at IS NULL) = (reason IS NULL))
);
INSERT INTO app_pause(one) VALUES (true);

-- step 은 마지막으로 하던 단계다. folder_name 은 이름만이다. 전체 경로는 적지 않는다.
CREATE TABLE releases (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  version     text NOT NULL,
  folder_name text NOT NULL CHECK (folder_name !~ '/' AND folder_name NOT IN ('', '.', '..')),
  action      text NOT NULL CHECK (action IN ('release', 'rollback')),
  step        text NOT NULL,
  ok          boolean NOT NULL,
  at          timestamptz NOT NULL DEFAULT now()
);
