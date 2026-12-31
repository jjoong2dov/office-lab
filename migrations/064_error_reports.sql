-- 64편: 예상하지 못한 오류(500)의 번호. 읽고 쓰는 일은 src/errors.js 에만 둔다.
-- 주소의 값, 적은 글, 파일 이름, 오류의 원문은 넣지 않는다. 원문은 서버 출력에만 있다.
-- 이 표의 행은 백업에 넣지 않는다 (scripts/backup-common.js).
CREATE TABLE error_reports (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  code        text NOT NULL UNIQUE CHECK (code ~ '^E-[A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4}$'),
  happened_at timestamptz NOT NULL,
  method      text NOT NULL,
  route       text NOT NULL CHECK (route !~ '[?]'),   -- 화면의 모양: /tasks/:id 또는 '알 수 없음'
  kind        text NOT NULL CHECK (kind IN ('db', 'file', 'app')),
  user_id     bigint NULL REFERENCES users(id),
  version     text NOT NULL,
  request_id  uuid NOT NULL,
  status      text NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'looking', 'done')),
  memo        text NULL CHECK (char_length(memo) BETWEEN 1 AND 200),
  rev         integer NOT NULL DEFAULT 1
);
CREATE INDEX error_reports_happened_idx ON error_reports(happened_at DESC, id DESC);
