-- 22편: 회의실 예약. 같은 회의실의 겹치는 시간을 마지막에 막는 것은 room_bookings 의 배제 제약이다.

-- 배제 제약에서 room_id 의 = 를 gist 색인으로 견주려면 필요하다.
CREATE EXTENSION IF NOT EXISTS btree_gist;

CREATE TABLE rooms (
  id     bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name   text NOT NULL UNIQUE CHECK (name <> ''),
  seats  int NOT NULL CHECK (seats > 0),
  active boolean NOT NULL DEFAULT true
);

-- 시작은 포함하고 끝은 포함하지 않는다('[)'). 끝나는 시각에 바로 다음 예약이 시작할 수 있다.
CREATE TABLE room_bookings (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  room_id      bigint NOT NULL REFERENCES rooms(id),
  user_id      bigint NOT NULL REFERENCES users(id),
  title        text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 100),
  starts_at    timestamptz NOT NULL,
  ends_at      timestamptz NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  cancelled_at timestamptz NULL,
  CONSTRAINT room_bookings_length_check CHECK (ends_at > starts_at AND ends_at - starts_at <= interval '4 hours'),
  CONSTRAINT room_bookings_no_overlap
    EXCLUDE USING gist (room_id WITH =, tstzrange(starts_at, ends_at, '[)') WITH &&) WHERE (cancelled_at IS NULL)
);
CREATE INDEX room_bookings_start_idx ON room_bookings(starts_at) WHERE cancelled_at IS NULL;

-- 바꿀 수 있는 것은 cancelled_at 을 NULL 에서 시각으로 한 번뿐이다.
CREATE FUNCTION room_booking_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF to_jsonb(NEW) - 'cancelled_at' IS DISTINCT FROM to_jsonb(OLD) - 'cancelled_at'
     OR OLD.cancelled_at IS NOT NULL OR NEW.cancelled_at IS NULL THEN
    RAISE EXCEPTION '회의실 예약(%)은 한 번 취소하는 것만 할 수 있습니다.', OLD.id;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER room_bookings_guard BEFORE UPDATE ON room_bookings
  FOR EACH ROW EXECUTE FUNCTION room_booking_guard();

CREATE FUNCTION room_booking_no_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '회의실 예약은 지울 수 없습니다.';
END;
$$;
CREATE TRIGGER room_bookings_no_delete BEFORE DELETE OR TRUNCATE ON room_bookings
  FOR EACH STATEMENT EXECUTE FUNCTION room_booking_no_delete();
