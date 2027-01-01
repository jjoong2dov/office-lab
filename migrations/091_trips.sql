-- 91편: 출장비. 미리 받은 돈, 쓴 돈, 회사가 인정한 돈을 나눠 적는다. 쓰는 일은 src/trips.js 가 한다.
-- 셈한 것은 확정하기 전에는 저장하지 않는다. 볼 때마다 센다. 확정할 때만 그때의 숫자를 settled 에 굳힌다.
-- 회사 차의 운행(vehicle_trips, 75편)과는 다른 것이다.

-- 적은 해마다 마지막으로 쓴 순번. 증명서 번호(86편)와 같은 방법이다.
CREATE TABLE trip_counters (
  year    int PRIMARY KEY,
  last_no int NOT NULL CHECK (last_no >= 1)
);

CREATE TABLE trips (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  trip_no    text NOT NULL UNIQUE CHECK (trip_no ~ '^T-[0-9]{4}-[0-9]{4,}$'),
  user_id    bigint NOT NULL REFERENCES users(id),
  place      text NOT NULL CHECK (char_length(place) BETWEEN 1 AND 40),
  purpose    text NOT NULL CHECK (char_length(purpose) BETWEEN 1 AND 100),
  from_on    date NOT NULL,
  to_on      date NOT NULL,
  advance    bigint NOT NULL DEFAULT 0 CHECK (advance BETWEEN 0 AND 5000000),   -- 미리 준 돈 (원). 0 이면 준 적이 없다
  advance_on date NULL,
  status     text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'sent', 'settled')),
  settled    jsonb NULL,         -- 확정한 때의 { spent, counted, held, diff, way, advance }. 확정한 화면은 이것만 보인다
  settled_by bigint NULL REFERENCES users(id),
  settled_at timestamptz NULL,
  rev        int NOT NULL DEFAULT 1 CHECK (rev > 0),   -- 이력이 한 줄 늘 때마다 1 씩 는다
  created_at timestamptz NOT NULL DEFAULT now(),
  submit_key uuid NOT NULL UNIQUE,
  CONSTRAINT trips_days_check CHECK (from_on <= to_on),
  CONSTRAINT trips_advance_on_check CHECK ((advance = 0) = (advance_on IS NULL)),
  CONSTRAINT trips_settled_check CHECK (num_nonnulls(settled, settled_by, settled_at) = CASE WHEN status = 'settled' THEN 3 ELSE 0 END),
  CONSTRAINT trips_settled_other_check CHECK (settled_by <> user_id)
);
CREATE INDEX trips_user_idx ON trips(user_id);
CREATE INDEX trips_sent_idx ON trips(id) WHERE status = 'sent';

CREATE TABLE trip_costs (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  trip_id         bigint NOT NULL REFERENCES trips(id),
  spent_on        date NOT NULL,
  kind            text NOT NULL CHECK (kind IN ('ride', 'stay', 'meal', 'etc')),
  amount          bigint NOT NULL CHECK (amount BETWEEN 1 AND 5000000),
  note            text NOT NULL DEFAULT '' CHECK (char_length(note) <= 60),
  proof           boolean NOT NULL,                       -- 증빙이 있다고 본인이 적은 것. 없어도 인정 안 함이 되지 않는다
  decision        text NOT NULL DEFAULT 'wait' CHECK (decision IN ('wait', 'yes', 'no')),
  decision_reason text NULL CHECK (char_length(decision_reason) BETWEEN 1 AND 200),
  decided_by      bigint NULL REFERENCES users(id),
  created_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT trip_costs_reason_check CHECK ((decision = 'no') = (decision_reason IS NOT NULL)),
  CONSTRAINT trip_costs_decided_check CHECK ((decision = 'wait') = (decided_by IS NULL))
);
CREATE INDEX trip_costs_trip_idx ON trip_costs(trip_id, id);

-- 누구의 어떤 출장인지는 바뀌지 않는다. 상태는 정한 길로만 가고, 안 정한 줄이 있으면 확정되지 않는다. 확정한 것은 아무것도 바뀌지 않는다.
CREATE FUNCTION trip_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status = 'settled' THEN
    RAISE EXCEPTION '정산을 확정한 출장(%)은 바꿀 수 없습니다.', OLD.id;
  END IF;
  IF (NEW.id, NEW.trip_no, NEW.user_id, NEW.place, NEW.purpose, NEW.from_on, NEW.to_on, NEW.created_at, NEW.submit_key)
     IS DISTINCT FROM (OLD.id, OLD.trip_no, OLD.user_id, OLD.place, OLD.purpose, OLD.from_on, OLD.to_on, OLD.created_at, OLD.submit_key) THEN
    RAISE EXCEPTION '출장(%)의 번호, 사람, 어디, 무슨 일, 날짜는 바꿀 수 없습니다.', OLD.id;
  END IF;
  IF NEW.status <> OLD.status AND (OLD.status, NEW.status) NOT IN (('open', 'sent'), ('sent', 'open'), ('sent', 'settled')) THEN
    RAISE EXCEPTION '출장(%)은 % 에서 % 로 바꿀 수 없습니다.', OLD.id, OLD.status, NEW.status;
  END IF;
  IF NEW.status = 'settled' AND EXISTS (SELECT 1 FROM trip_costs WHERE trip_id = OLD.id AND decision = 'wait') THEN
    RAISE EXCEPTION '아직 정하지 않은 줄이 있어 출장(%)을 확정할 수 없습니다.', OLD.id;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER trips_guard BEFORE UPDATE ON trips FOR EACH ROW EXECUTE FUNCTION trip_guard();
CREATE TRIGGER trips_no_delete BEFORE DELETE OR TRUNCATE ON trips
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();

-- 줄은 적은 그대로 두고, 바뀌는 것은 인정했는지뿐이다. 확정한 출장에는 줄을 더하거나 바꾸거나 지울 수 없다.
-- 출장의 줄을 잠그고 보므로 막 확정하는 중인 출장에 끼어들지 못한다.
CREATE FUNCTION trip_cost_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  now_status text;
BEGIN
  IF TG_OP = 'UPDATE' AND (NEW.id, NEW.trip_id, NEW.spent_on, NEW.kind, NEW.amount, NEW.note, NEW.proof, NEW.created_at)
     IS DISTINCT FROM (OLD.id, OLD.trip_id, OLD.spent_on, OLD.kind, OLD.amount, OLD.note, OLD.proof, OLD.created_at) THEN
    RAISE EXCEPTION '쓴 돈의 줄(%)은 고칠 수 없습니다. 빼고 다시 적습니다.', OLD.id;
  END IF;
  SELECT status INTO now_status FROM trips WHERE id = CASE WHEN TG_OP = 'INSERT' THEN NEW.trip_id ELSE OLD.trip_id END FOR SHARE;
  IF now_status = 'settled' THEN
    RAISE EXCEPTION '정산을 확정한 출장의 줄은 바꿀 수 없습니다.';
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER trip_costs_guard BEFORE INSERT OR UPDATE OR DELETE ON trip_costs FOR EACH ROW EXECUTE FUNCTION trip_cost_guard();
CREATE TRIGGER trip_costs_no_truncate BEFORE TRUNCATE ON trip_costs
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();

-- 이력. 추가만 된다.
-- note: advance 는 앞에 적은 금액과 준 날(처음이면 없음), uncost 는 뺀 줄의 날과 금액, decide 는 어느 줄을 어떻게 정했는지와 까닭, back 은 까닭.
CREATE TABLE trip_events (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  trip_id    bigint NOT NULL REFERENCES trips(id),
  kind       text NOT NULL CHECK (kind IN ('create', 'advance', 'cost', 'uncost', 'send', 'back', 'decide', 'settle')),
  note       text NULL CHECK (char_length(note) BETWEEN 1 AND 300),
  actor_id   bigint NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX trip_events_trip_idx ON trip_events(trip_id, id);
CREATE TRIGGER trip_events_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON trip_events
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();
