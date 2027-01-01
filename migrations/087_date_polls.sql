-- 87편: 날짜 모으기. 쓰는 일은 src/date-polls.js 가 한다.
-- 어느 날짜가 남는지는 저장하지 않는다. 볼 때마다 답으로 정한다. 안 되는 까닭은 적는 칸이 없다.

CREATE TABLE date_polls (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  title          text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 60 AND title ~ '\S'),
  closes_on      date NOT NULL,         -- 이날까지 답한다. 지났으면 status 가 아직 open 이어도 끝난 것으로 읽는다
  status         text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed', 'decided', 'cancelled')),
  decided_day    date NULL,
  decided_reason text NULL CHECK (char_length(decided_reason) BETWEEN 1 AND 200),   -- 안 되는 사람이 있는 날로 정했을 때만
  rev            int NOT NULL DEFAULT 1 CHECK (rev > 0),   -- 답하는 것으로는 오르지 않는다
  created_by     bigint NOT NULL REFERENCES users(id),     -- 여는 사람
  created_at     timestamptz NOT NULL DEFAULT now(),
  submit_key     uuid NOT NULL UNIQUE,
  CONSTRAINT date_polls_decided_check CHECK ((status = 'decided') = (decided_day IS NOT NULL)),
  CONSTRAINT date_polls_reason_check CHECK (decided_reason IS NULL OR status = 'decided')
);

CREATE TABLE date_poll_days (
  poll_id bigint NOT NULL REFERENCES date_polls(id),
  day     date NOT NULL,
  PRIMARY KEY (poll_id, day)
);

CREATE TABLE date_poll_people (
  poll_id     bigint NOT NULL REFERENCES date_polls(id),
  user_id     bigint NOT NULL REFERENCES users(id),
  must        boolean NOT NULL DEFAULT false,   -- 꼭 와야 하는 사람
  answered_at timestamptz NULL,                 -- 마지막으로 답한 때. 없으면 아직 답 안 한 것이다
  PRIMARY KEY (poll_id, user_id)
);
CREATE INDEX date_poll_people_user_idx ON date_poll_people(user_id);

-- 다른 모음의 날짜나 답할 사람이 아닌 사람의 답은 들어가지 않는다.
CREATE TABLE date_poll_answers (
  poll_id bigint NOT NULL,
  user_id bigint NOT NULL,
  day     date NOT NULL,
  ok      boolean NOT NULL,
  PRIMARY KEY (poll_id, user_id, day),
  FOREIGN KEY (poll_id, user_id) REFERENCES date_poll_people(poll_id, user_id),
  FOREIGN KEY (poll_id, day) REFERENCES date_poll_days(poll_id, day)
);

CREATE TABLE date_poll_events (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  poll_id    bigint NOT NULL REFERENCES date_polls(id),
  kind       text NOT NULL CHECK (kind IN ('open', 'must', 'close', 'decide', 'cancel')),
  actor_id   bigint NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX date_poll_events_poll_idx ON date_poll_events(poll_id);
CREATE TRIGGER date_poll_events_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON date_poll_events
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();

-- 정했거나 그만둔 것은 바뀌지 않고, 끝난 것은 다시 열리지 않는다. 정하는 날은 후보 가운데 하나다.
CREATE FUNCTION date_poll_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.id, NEW.title, NEW.created_by, NEW.created_at, NEW.submit_key)
     IS DISTINCT FROM (OLD.id, OLD.title, OLD.created_by, OLD.created_at, OLD.submit_key) THEN
    RAISE EXCEPTION '날짜 모으기(%)의 제목과 여는 사람은 바꿀 수 없습니다.', OLD.id;
  END IF;
  IF OLD.status IN ('decided', 'cancelled')
     AND (NEW.status, NEW.decided_day, NEW.decided_reason) IS DISTINCT FROM (OLD.status, OLD.decided_day, OLD.decided_reason) THEN
    RAISE EXCEPTION '날짜 모으기(%)는 이미 정했거나 그만두었습니다.', OLD.id;
  END IF;
  IF OLD.status = 'closed' AND NEW.status = 'open' THEN
    RAISE EXCEPTION '날짜 모으기(%)는 다시 열 수 없습니다.', OLD.id;
  END IF;
  IF NEW.decided_day IS NOT NULL AND NOT EXISTS (SELECT 1 FROM date_poll_days WHERE poll_id = NEW.id AND day = NEW.decided_day) THEN
    RAISE EXCEPTION '날짜 모으기(%)의 후보가 아닌 날짜입니다.', OLD.id;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER date_polls_guard BEFORE UPDATE ON date_polls FOR EACH ROW EXECUTE FUNCTION date_poll_guard();
CREATE TRIGGER date_polls_no_delete BEFORE DELETE OR TRUNCATE ON date_polls
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();

-- 날짜 후보와 답할 사람은 열 때만 넣는다. 'open' 이력을 적은 다음에는 더 넣을 수 없다.
CREATE FUNCTION date_poll_only_at_open() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM date_poll_events WHERE poll_id = NEW.poll_id) THEN
    RAISE EXCEPTION '날짜 모으기(%)를 연 뒤에는 날짜와 답할 사람을 더할 수 없습니다.', NEW.poll_id;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER date_poll_days_only_at_open BEFORE INSERT ON date_poll_days FOR EACH ROW EXECUTE FUNCTION date_poll_only_at_open();
CREATE TRIGGER date_poll_days_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON date_poll_days
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();
CREATE TRIGGER date_poll_people_only_at_open BEFORE INSERT ON date_poll_people FOR EACH ROW EXECUTE FUNCTION date_poll_only_at_open();
CREATE TRIGGER date_poll_people_no_delete BEFORE DELETE OR TRUNCATE ON date_poll_people
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();

-- 꼭 와야 하는 사람은 정하거나 그만두기 전까지, 답한 때는 끝나기 전까지만 바뀐다.
CREATE FUNCTION date_poll_person_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE now_status text := (SELECT status FROM date_polls WHERE id = OLD.poll_id);
BEGIN
  IF (NEW.poll_id, NEW.user_id) IS DISTINCT FROM (OLD.poll_id, OLD.user_id) THEN
    RAISE EXCEPTION '날짜 모으기(%)의 답할 사람은 바꿀 수 없습니다.', OLD.poll_id;
  END IF;
  IF now_status IN ('decided', 'cancelled') OR (now_status = 'closed' AND NEW.answered_at IS DISTINCT FROM OLD.answered_at) THEN
    RAISE EXCEPTION '날짜 모으기(%)는 이미 끝났습니다.', OLD.poll_id;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER date_poll_people_guard BEFORE UPDATE ON date_poll_people FOR EACH ROW EXECUTE FUNCTION date_poll_person_guard();

-- 답은 끝나기 전까지만 넣고 바꾼다. 누구의 어느 날짜인지는 바뀌지 않고, 지우지 않는다.
CREATE FUNCTION date_poll_answer_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND (NEW.poll_id, NEW.user_id, NEW.day) IS DISTINCT FROM (OLD.poll_id, OLD.user_id, OLD.day) THEN
    RAISE EXCEPTION '날짜 모으기(%)의 답은 됨과 안 됨만 바꿀 수 있습니다.', OLD.poll_id;
  END IF;
  IF (SELECT status FROM date_polls WHERE id = NEW.poll_id) <> 'open' THEN
    RAISE EXCEPTION '날짜 모으기(%)는 이미 끝났습니다.', NEW.poll_id;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER date_poll_answers_guard BEFORE INSERT OR UPDATE ON date_poll_answers FOR EACH ROW EXECUTE FUNCTION date_poll_answer_guard();
CREATE TRIGGER date_poll_answers_no_delete BEFORE DELETE OR TRUNCATE ON date_poll_answers
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();
