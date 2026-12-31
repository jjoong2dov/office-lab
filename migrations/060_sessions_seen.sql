-- 60편: 내 로그인 보기와 끊기, 여러 번 틀리면 잠깐 멈춤.
-- 화면과 주소에는 id 만 쓴다. IP 주소는 어디에도 두지 않는다.
ALTER TABLE sessions
  ADD COLUMN id           bigserial UNIQUE,
  ADD COLUMN last_seen_at timestamptz NOT NULL DEFAULT now(),   -- 사람이 마지막으로 쓴 때. 1분에 한 번까지만 고친다
  ADD COLUMN agent        text;                                 -- '크롬 · 윈도우' 같은 짧은 이름만. 전에 있던 로그인은 비어 있다

-- 앱이 만들어 쓰는 비밀 값. 비어 있으면 앱이 새로 만든다. 백업에는 행을 넣지 않는다 (scripts/backup-common.js).
CREATE TABLE app_secrets (
  name  text PRIMARY KEY,
  value text NOT NULL
);

-- 틀린 로그인의 수. 쓰는 일은 src/login-pauses.js 가 한다. 아이디는 HMAC 으로만 있다. 백업에는 행을 넣지 않는다.
CREATE TABLE login_pauses (
  key_hash       text PRIMARY KEY,
  wrong          int NOT NULL CHECK (wrong > 0),
  first_wrong_at timestamptz NOT NULL,
  paused_until   timestamptz NULL
);
