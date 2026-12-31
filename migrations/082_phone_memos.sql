-- 82편: 대신 받은 전화. 쓰는 일은 src/phone-memos.js 가 한다.
-- 늦었는지와 대신 챙길 사람 차례인지는 저장하지 않는다. 볼 때마다 정한다. 그 기준 시간도 여기에 적지 않는다.

CREATE TABLE phone_memos (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  to_id       bigint NOT NULL REFERENCES users(id),   -- 받을 사람
  backup_id   bigint NOT NULL REFERENCES users(id),   -- 대신 챙길 사람
  caller      text NULL CHECK (char_length(caller) BETWEEN 1 AND 30),   -- 끝난 지 오래되면 번호, 용건과 함께 지운다
  phone       text NULL CHECK (phone ~ '^[0-9-]+$' AND char_length(replace(phone, '-', '')) BETWEEN 4 AND 15),
  about       text NULL CHECK (char_length(about) BETWEEN 1 AND 200),
  call_by     timestamptz NULL,       -- 언제까지 다시 걸지
  status      text NOT NULL DEFAULT 'wait' CHECK (status IN ('wait', 'tried', 'done', 'drop')),
  tries       int NOT NULL DEFAULT 0 CHECK (tries >= 0),
  last_try_at timestamptz NULL,
  seen_at     timestamptz NULL,       -- 받을 사람이 본 때. 대신 챙길 사람이 본 것은 적지 않는다
  closed_at   timestamptz NULL,
  rev         int NOT NULL DEFAULT 1 CHECK (rev > 0),
  created_by  bigint NOT NULL REFERENCES users(id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  submit_key  uuid NOT NULL UNIQUE,
  CONSTRAINT phone_memos_people_check CHECK (to_id <> backup_id AND to_id <> created_by),
  CONSTRAINT phone_memos_closed_check CHECK ((status IN ('done', 'drop')) = (closed_at IS NOT NULL)),
  CONSTRAINT phone_memos_status_tries_check CHECK ((tries > 0) = (last_try_at IS NOT NULL) AND (status <> 'wait' OR tries = 0) AND (status <> 'tried' OR tries > 0)),
  CONSTRAINT phone_memos_forgotten_check CHECK (num_nulls(caller, phone, about) IN (0, 3) AND (caller IS NOT NULL OR closed_at IS NOT NULL))
);
CREATE INDEX phone_memos_to_idx ON phone_memos(to_id);
CREATE INDEX phone_memos_backup_idx ON phone_memos(backup_id);
CREATE INDEX phone_memos_writer_idx ON phone_memos(created_by);
CREATE INDEX phone_memos_to_forget_idx ON phone_memos(closed_at) WHERE caller IS NOT NULL;

-- 누구에게 온 것인지는 바뀌지 않고, 끝난 것은 다시 열리지 않는다. 이름, 번호, 용건은 지울 수만 있다.
CREATE FUNCTION phone_memo_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.id, NEW.to_id, NEW.backup_id, NEW.created_by, NEW.submit_key)
     IS DISTINCT FROM (OLD.id, OLD.to_id, OLD.backup_id, OLD.created_by, OLD.submit_key) THEN
    RAISE EXCEPTION '전화 메모(%)의 받을 사람, 대신 챙길 사람, 적은 사람은 바꿀 수 없습니다.', OLD.id;
  END IF;
  IF OLD.status IN ('done', 'drop') AND NEW.status <> OLD.status THEN
    RAISE EXCEPTION '전화 메모(%)는 이미 끝났습니다.', OLD.id;
  END IF;
  IF (NEW.caller IS NOT NULL AND NEW.caller IS DISTINCT FROM OLD.caller)
     OR (NEW.phone IS NOT NULL AND NEW.phone IS DISTINCT FROM OLD.phone)
     OR (NEW.about IS NOT NULL AND NEW.about IS DISTINCT FROM OLD.about) THEN
    RAISE EXCEPTION '전화 메모(%)의 이름, 번호, 용건은 지울 수만 있습니다.', OLD.id;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER phone_memos_guard BEFORE UPDATE ON phone_memos FOR EACH ROW EXECUTE FUNCTION phone_memo_guard();
CREATE TRIGGER phone_memos_no_delete BEFORE DELETE OR TRUNCATE ON phone_memos
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();

-- 이력. 추가만 된다. 이름, 번호, 용건은 넣지 않는다.
CREATE TABLE phone_memo_events (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  memo_id    bigint NOT NULL REFERENCES phone_memos(id),
  kind       text NOT NULL CHECK (kind IN ('write', 'seen', 'tried', 'done', 'drop')),
  actor_id   bigint NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX phone_memo_events_memo_idx ON phone_memo_events(memo_id, id);
CREATE TRIGGER phone_memo_events_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON phone_memo_events
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();
