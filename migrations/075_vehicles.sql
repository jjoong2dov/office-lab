-- 75편: 회사 차 운행일지. 쓰는 일은 src/vehicles.js 가 한다.
-- 차 번호는 칸을 만들지 않는다. 확인할 것인지도 저장하지 않는다. 볼 때마다 prev_km 과 start_km 으로 정한다.

CREATE TABLE vehicles (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name       text NOT NULL UNIQUE CHECK (char_length(name) BETWEEN 1 AND 30),
  start_km   integer NOT NULL CHECK (start_km BETWEEN 0 AND 2000000),   -- 처음 계기판
  stopped_at timestamptz NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER vehicles_no_delete BEFORE DELETE OR TRUNCATE ON vehicles
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();

CREATE TABLE vehicle_trips (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  vehicle_id bigint NOT NULL REFERENCES vehicles(id),
  driver_id  bigint NOT NULL REFERENCES users(id),
  out_on     date NOT NULL,
  start_km   integer NOT NULL CHECK (start_km BETWEEN 0 AND 2000000),
  prev_km    integer NOT NULL CHECK (prev_km BETWEEN 0 AND 2000000),   -- 떠날 때 본 앞 기록의 끝. start_km 과 달라도 맞추지 않는다
  gap_reason text NULL CHECK (char_length(gap_reason) BETWEEN 1 AND 200),
  purpose    text NOT NULL CHECK (char_length(purpose) BETWEEN 1 AND 100),
  in_on      date NULL,   -- 돌아온 것을 적은 날
  end_km     integer NULL CHECK (end_km BETWEEN 0 AND 2000000),
  ended_by   bigint NULL REFERENCES users(id),   -- driver_id 와 다르면 대신 적은 것이다
  checked_by bigint NULL REFERENCES users(id),
  checked_at timestamptz NULL,
  check_note text NULL CHECK (char_length(check_note) BETWEEN 1 AND 200),
  rev        int NOT NULL DEFAULT 1 CHECK (rev > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  submit_key uuid NOT NULL UNIQUE,
  CONSTRAINT vehicle_trips_gap_check CHECK ((start_km = prev_km) = (gap_reason IS NULL)),
  CONSTRAINT vehicle_trips_ended_check CHECK (num_nulls(in_on, end_km, ended_by) IN (0, 3)),
  CONSTRAINT vehicle_trips_checked_check CHECK (num_nulls(checked_by, checked_at, check_note) IN (0, 3)),
  CONSTRAINT vehicle_trips_days_check CHECK (in_on >= out_on),
  CONSTRAINT vehicle_trips_distance_check CHECK (end_km - start_km BETWEEN 0 AND 2000)
);
CREATE UNIQUE INDEX vehicle_trips_one_open_idx ON vehicle_trips(vehicle_id) WHERE end_km IS NULL;
CREATE INDEX vehicle_trips_vehicle_idx ON vehicle_trips(vehicle_id, id);
CREATE INDEX vehicle_trips_driver_open_idx ON vehicle_trips(driver_id) WHERE end_km IS NULL;
CREATE TRIGGER vehicle_trips_no_delete BEFORE DELETE OR TRUNCATE ON vehicle_trips
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();

-- 떠날 때 적은 것은 바뀌지 않는다. 숫자를 앞 기록에 맞춰 고치는 길이 없다.
CREATE FUNCTION vehicle_trip_start_fixed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '떠날 때 적은 것은 고칠 수 없습니다.';
END;
$$;
CREATE TRIGGER vehicle_trips_start_fixed BEFORE UPDATE ON vehicle_trips FOR EACH ROW
  WHEN ((OLD.vehicle_id, OLD.driver_id, OLD.start_km, OLD.prev_km, OLD.gap_reason, OLD.purpose, OLD.created_at, OLD.submit_key)
    IS DISTINCT FROM (NEW.vehicle_id, NEW.driver_id, NEW.start_km, NEW.prev_km, NEW.gap_reason, NEW.purpose, NEW.created_at, NEW.submit_key))
  EXECUTE FUNCTION vehicle_trip_start_fixed();

-- 돌아온 계기판을 고친 이력. 추가만 된다.
CREATE TABLE vehicle_trip_fixes (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  trip_id    bigint NOT NULL REFERENCES vehicle_trips(id),
  old_km     integer NOT NULL,
  new_km     integer NOT NULL CHECK (new_km BETWEEN 0 AND 2000000),
  reason     text NOT NULL CHECK (char_length(reason) BETWEEN 1 AND 200),
  actor_id   bigint NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT vehicle_trip_fixes_changed_check CHECK (new_km <> old_km)
);
CREATE INDEX vehicle_trip_fixes_trip_idx ON vehicle_trip_fixes(trip_id, id);
CREATE TRIGGER vehicle_trip_fixes_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON vehicle_trip_fixes
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();
