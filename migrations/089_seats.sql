-- 89편: 유료 프로그램의 자리. 누가 가졌고, 본인이 언제 마지막으로 썼다고 답했는지 적는다. 쓰는 일은 src/services.js 가 한다.
-- 왜 다시 볼 자리인지는 저장하지 않는다. 볼 때마다 정한다. 비밀번호와 결제 카드를 적는 칸은 두지 않는다.

CREATE TABLE services (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name          text NOT NULL UNIQUE CHECK (char_length(name) BETWEEN 1 AND 40),
  seats         int NOT NULL CHECK (seats BETWEEN 1 AND 500),                 -- 산 자리 수
  seat_price    bigint NOT NULL CHECK (seat_price BETWEEN 0 AND 1000000),     -- 한 자리의 한 달 값 (원)
  owner_id      bigint NOT NULL REFERENCES users(id),                         -- 누구에게 물을지
  changeable_on date NULL,                                                    -- 자리를 줄일 수 있는 날
  asked_at      timestamptz NULL,                                             -- 마지막으로 물어본 때
  rev           int NOT NULL DEFAULT 1 CHECK (rev > 0),
  created_by    bigint NOT NULL REFERENCES users(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  submit_key    uuid NOT NULL UNIQUE
);
CREATE TRIGGER services_no_delete BEFORE DELETE OR TRUNCATE ON services
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();

CREATE TABLE service_seats (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  service_id   bigint NOT NULL REFERENCES services(id),
  user_id      bigint NOT NULL REFERENCES users(id),
  assigned_on  date NOT NULL,
  released_on  date NULL,
  last_used_on date NULL,                        -- 본인이 답한 마지막으로 쓴 날
  never_used   boolean NOT NULL DEFAULT false,   -- 본인이 '받은 뒤로 안 씀' 이라고 답했나
  answered_at  timestamptz NULL,                 -- 비어 있으면 아직 답이 없는 것이다. 안 쓴다는 뜻이 아니다
  kept_until   date NULL,                        -- '그대로 둠' 의 마지막 날 (이날까지)
  kept_reason  text NULL CHECK (char_length(kept_reason) BETWEEN 1 AND 100),
  kept_why     text NULL CHECK (kept_why IN ('left', 'idle')),   -- 어느 까닭을 보고 그대로 두기로 했나. 까닭이 달라지면 다시 위로 간다
  CONSTRAINT service_seats_released_check CHECK (released_on >= assigned_on),
  CONSTRAINT service_seats_used_check CHECK (last_used_on >= assigned_on),
  CONSTRAINT service_seats_answer_check CHECK (
    CASE WHEN answered_at IS NULL THEN last_used_on IS NULL AND NOT never_used ELSE (last_used_on IS NULL) = never_used END),
  CONSTRAINT service_seats_kept_check CHECK (num_nulls(kept_until, kept_reason, kept_why) IN (0, 3))
);
CREATE UNIQUE INDEX service_seats_open_key ON service_seats(service_id, user_id) WHERE released_on IS NULL;
CREATE INDEX service_seats_user_idx ON service_seats(user_id) WHERE released_on IS NULL;

-- 누구의 어느 자리인지와 받은 날은 바뀌지 않는다. 거둔 자리는 더 바뀌지 않는다. 다시 주면 새 줄이다.
CREATE FUNCTION service_seat_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.released_on IS NOT NULL THEN
    RAISE EXCEPTION '이미 거둔 자리(%)는 바꿀 수 없습니다.', OLD.id;
  END IF;
  IF (NEW.id, NEW.service_id, NEW.user_id, NEW.assigned_on) IS DISTINCT FROM (OLD.id, OLD.service_id, OLD.user_id, OLD.assigned_on) THEN
    RAISE EXCEPTION '자리(%)의 프로그램, 가진 사람, 받은 날은 바꿀 수 없습니다.', OLD.id;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER service_seats_guard BEFORE UPDATE ON service_seats FOR EACH ROW EXECUTE FUNCTION service_seat_guard();
CREATE TRIGGER service_seats_no_delete BEFORE DELETE OR TRUNCATE ON service_seats
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();

-- 이력. 추가만 된다.
-- note: create 와 edit 는 자리 수와 값 (edit 는 얼마에서 얼마로), ask 는 몇 명에게, answer 는 답한 것, keep 은 까닭.
CREATE TABLE service_events (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  service_id bigint NOT NULL REFERENCES services(id),
  seat_id    bigint NULL REFERENCES service_seats(id),
  kind       text NOT NULL CHECK (kind IN ('create', 'edit', 'assign', 'release', 'ask', 'answer', 'keep')),
  note       text NULL CHECK (char_length(note) BETWEEN 1 AND 300),
  actor_id   bigint NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT service_events_seat_check CHECK ((kind IN ('assign', 'release', 'answer', 'keep')) = (seat_id IS NOT NULL))
);
CREATE INDEX service_events_service_idx ON service_events(service_id, id);
CREATE INDEX service_events_assign_idx ON service_events(seat_id) WHERE kind = 'assign';
CREATE TRIGGER service_events_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON service_events
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();
