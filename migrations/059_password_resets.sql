-- 59편: 비밀번호를 다시 정하는 한 번짜리 번호. 쓰는 일은 src/passwords.js 가 한다.
-- 번호 자체는 어디에도 없다. 해시만 두고, 번호를 쓰거나 버리면 해시도 비운다. 백업에는 행을 넣지 않는다 (scripts/backup-common.js).
CREATE TABLE password_resets (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id     bigint NOT NULL REFERENCES users(id),
  code_hash   text NULL,
  checked_how text NOT NULL CHECK (checked_how IN ('face', 'phone')),   -- 앱이 확인한 것이 아니라 담당이 확인했다고 적은 것
  issued_by   bigint NOT NULL REFERENCES users(id),
  issue_key   uuid NOT NULL UNIQUE,   -- 주는 화면의 한 번짜리 열쇠. 같은 요청이 다시 와도 새 번호를 만들지 않는다
  issued_at   timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL,
  wrong       int NOT NULL DEFAULT 0 CHECK (wrong BETWEEN 0 AND 5),
  used_at     timestamptz NULL,
  void_at     timestamptz NULL,
  CONSTRAINT password_resets_other_check CHECK (issued_by <> user_id),
  CONSTRAINT password_resets_time_check CHECK (expires_at > issued_at),
  CONSTRAINT password_resets_end_check CHECK (used_at IS NULL OR void_at IS NULL),
  CONSTRAINT password_resets_hash_check CHECK ((code_hash IS NULL) = (used_at IS NOT NULL OR void_at IS NOT NULL)),
  CONSTRAINT password_resets_too_many_check CHECK (wrong < 5 OR void_at IS NOT NULL)
);
-- 한 사람에게 살아 있는 번호는 하나
CREATE UNIQUE INDEX password_resets_live_idx ON password_resets(user_id) WHERE used_at IS NULL AND void_at IS NULL;

-- 끝난 번호는 되살리지 못한다. 누가 누구에게 어떻게 확인하고 주었는지는 바뀌지 않는다.
CREATE FUNCTION password_reset_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.used_at IS NOT NULL OR OLD.void_at IS NOT NULL
     OR (NEW.id, NEW.user_id, NEW.checked_how, NEW.issued_by, NEW.issue_key)
        IS DISTINCT FROM (OLD.id, OLD.user_id, OLD.checked_how, OLD.issued_by, OLD.issue_key) THEN
    RAISE EXCEPTION '비밀번호 번호의 기록(%)은 이렇게 바꿀 수 없습니다.', OLD.id;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER password_resets_guard BEFORE UPDATE ON password_resets
  FOR EACH ROW EXECUTE FUNCTION password_reset_guard();
CREATE TRIGGER password_resets_no_delete BEFORE DELETE OR TRUNCATE ON password_resets
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();
