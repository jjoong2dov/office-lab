-- 51편: 부서 달력. 여기에 적는 것은 외근(out)과 바쁨(busy)뿐이다.
-- 휴가는 leave_entries, 회의는 room_bookings 에서 볼 때마다 읽는다. 이 표로 베끼지 않는다.
CREATE TABLE calendar_entries (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id      bigint NOT NULL REFERENCES users(id),
  kind         text NOT NULL CHECK (kind IN ('out', 'busy')),
  title        text NULL,
  starts_at    timestamptz NOT NULL,
  ends_at      timestamptz NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  cancelled_at timestamptz NULL,
  -- 바쁨에는 이유를 적을 자리가 없다.
  CONSTRAINT calendar_entries_title_check CHECK (
    CASE kind WHEN 'busy' THEN title IS NULL
              ELSE title IS NOT NULL AND title ~ '\S' AND char_length(title) BETWEEN 1 AND 100 END),
  CONSTRAINT calendar_entries_period_check CHECK (
    ends_at > starts_at AND (starts_at AT TIME ZONE 'Asia/Seoul')::date = (ends_at AT TIME ZONE 'Asia/Seoul')::date)
);
CREATE INDEX calendar_entries_user_idx ON calendar_entries(user_id, starts_at) WHERE cancelled_at IS NULL;

-- 바꿀 수 있는 것은 cancelled_at 을 NULL 에서 시각으로 한 번뿐이다.
CREATE FUNCTION calendar_entry_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF to_jsonb(NEW) - 'cancelled_at' IS DISTINCT FROM to_jsonb(OLD) - 'cancelled_at'
     OR OLD.cancelled_at IS NOT NULL OR NEW.cancelled_at IS NULL THEN
    RAISE EXCEPTION '달력의 일정(%)은 한 번 취소하는 것만 할 수 있습니다.', OLD.id;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER calendar_entries_guard BEFORE UPDATE ON calendar_entries
  FOR EACH ROW EXECUTE FUNCTION calendar_entry_guard();

CREATE FUNCTION calendar_entry_no_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '달력의 일정은 지울 수 없습니다.';
END;
$$;
CREATE TRIGGER calendar_entries_no_delete BEFORE DELETE OR TRUNCATE ON calendar_entries
  FOR EACH STATEMENT EXECUTE FUNCTION calendar_entry_no_delete();
