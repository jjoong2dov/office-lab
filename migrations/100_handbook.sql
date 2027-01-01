-- 100편: 맡길 때 볼 한 장. 쓰는 일은 src/handbook.js 가 한다.
-- 준비됐는지와 지금 상태는 저장하지 않는다. 볼 때마다 읽는다.

-- 일마다 적어 둔 글. 고치면 차수(version)가 오른 새 줄이 생기고 앞 줄은 그대로 남는다.
CREATE TABLE handbook_notes (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  item       text NOT NULL CHECK (item IN ('start', 'pause', 'backup', 'error', 'rollback')),
  version    int NOT NULL CHECK (version > 0),
  body       text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 1000 AND body ~ '\S'),
  author_id  bigint NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  submit_key uuid NOT NULL UNIQUE,
  UNIQUE (item, version)
);
CREATE TRIGGER handbook_notes_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON handbook_notes
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();

-- 글을 보고 실제로 해 본 기록. 어느 차수의 글로 했는지는 note_id 가, 그때 떠 있던 버전은 app_version 이 가리킨다.
CREATE TABLE handbook_tries (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  note_id     bigint NOT NULL REFERENCES handbook_notes(id),
  result      text NOT NULL CHECK (result IN ('ok', 'stuck')),
  memo        text NULL CHECK (char_length(memo) BETWEEN 1 AND 200 AND memo ~ '\S'),
  app_version text NOT NULL CHECK (app_version <> ''),
  actor_id    bigint NOT NULL REFERENCES users(id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  submit_key  uuid NOT NULL UNIQUE,
  CONSTRAINT handbook_tries_stuck_check CHECK (result = 'ok' OR memo IS NOT NULL)
);
CREATE INDEX handbook_tries_note_idx ON handbook_tries(note_id, id);
CREATE TRIGGER handbook_tries_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON handbook_tries
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();
