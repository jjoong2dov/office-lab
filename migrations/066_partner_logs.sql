-- 66편: 거래처의 담당, 연락 기록과 다음 연락. 쓰는 일은 src/partner-logs.js 가 한다.
-- 돈을 언제 준다는 약속(37편 partner_contacts)과는 따로다.

-- 거래처마다 담당 한 명. 줄이 있어도 그 사람이 영업팀의 재직자가 아니면 담당으로 치지 않는다 (볼 때마다 policy.js 의 조건으로 정한다).
CREATE TABLE partner_owners (
  partner_id bigint PRIMARY KEY REFERENCES partners(id) ON DELETE CASCADE,   -- 거래가 없는 거래처를 지울 때 같이 지워진다
  user_id    bigint NOT NULL REFERENCES users(id),
  rev        int NOT NULL DEFAULT 1 CHECK (rev > 0)
);
CREATE INDEX partner_owners_user_idx ON partner_owners(user_id);

-- scope 는 지금은 늘 'owner'(적은 사람과 담당)다.
CREATE TABLE partner_logs (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  partner_id bigint NOT NULL REFERENCES partners(id),
  talked_on  date NOT NULL,
  method     text NOT NULL CHECK (method IN ('phone', 'mail', 'visit')),
  body       text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 1000),
  scope      text NOT NULL DEFAULT 'owner' CHECK (scope IN ('owner', 'team')),
  created_by bigint NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  submit_key uuid NOT NULL UNIQUE,
  UNIQUE (id, partner_id)   -- 아래 표가 거래처까지 맞는지 외래 키로 본다
);
CREATE INDEX partner_logs_partner_idx ON partner_logs(partner_id, id DESC);
CREATE TRIGGER partner_logs_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON partner_logs
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();

-- 다음 연락. 기록 하나에 많아야 하나. 끝나는 길은 둘이다: done(새 기록 done_log_id 로), dropped(까닭 reason 을 적고).
CREATE TABLE partner_follows (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  log_id      bigint NOT NULL UNIQUE,
  partner_id  bigint NOT NULL REFERENCES partners(id),
  what        text NOT NULL CHECK (char_length(what) BETWEEN 1 AND 100),
  due_on      date NOT NULL,
  status      text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done', 'dropped')),
  done_log_id bigint NULL CHECK (done_log_id <> log_id),
  reason      text NULL CHECK (char_length(reason) BETWEEN 1 AND 200),
  closed_by   bigint NULL REFERENCES users(id),
  closed_at   timestamptz NULL,
  rev         int NOT NULL DEFAULT 1 CHECK (rev > 0),
  FOREIGN KEY (log_id, partner_id) REFERENCES partner_logs(id, partner_id),
  FOREIGN KEY (done_log_id, partner_id) REFERENCES partner_logs(id, partner_id),
  CONSTRAINT partner_follows_done_check CHECK ((status = 'done') = (done_log_id IS NOT NULL)),
  CONSTRAINT partner_follows_dropped_check CHECK ((status = 'dropped') = (reason IS NOT NULL)),
  CONSTRAINT partner_follows_closed_check CHECK (num_nonnulls(closed_by, closed_at) = CASE WHEN status = 'open' THEN 0 ELSE 2 END)
);
CREATE INDEX partner_follows_open_idx ON partner_follows(partner_id, due_on) WHERE status = 'open';

-- 끝난 것은 바뀌지 않는다. 열린 것도 어느 기록의 무엇인지는 바뀌지 않는다.
CREATE FUNCTION partner_follow_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status <> 'open' THEN
    RAISE EXCEPTION '끝난 다음 연락(%)은 바꿀 수 없습니다.', OLD.id;
  END IF;
  IF (NEW.id, NEW.log_id, NEW.partner_id, NEW.what) IS DISTINCT FROM (OLD.id, OLD.log_id, OLD.partner_id, OLD.what) THEN
    RAISE EXCEPTION '다음 연락(%)의 기록과 할 일은 바꿀 수 없습니다.', OLD.id;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER partner_follows_guard BEFORE UPDATE ON partner_follows FOR EACH ROW EXECUTE FUNCTION partner_follow_guard();
CREATE TRIGGER partner_follows_no_delete BEFORE DELETE OR TRUNCATE ON partner_follows
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();

-- 미룬 이력. 추가만 된다.
CREATE TABLE partner_follow_moves (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  follow_id  bigint NOT NULL REFERENCES partner_follows(id),
  old_on     date NOT NULL,
  new_on     date NOT NULL,
  reason     text NOT NULL CHECK (char_length(reason) BETWEEN 1 AND 200),
  by_id      bigint NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT partner_follow_moves_moved_check CHECK (old_on <> new_on)
);
CREATE INDEX partner_follow_moves_follow_idx ON partner_follow_moves(follow_id, id);
CREATE TRIGGER partner_follow_moves_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON partner_follow_moves
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();
