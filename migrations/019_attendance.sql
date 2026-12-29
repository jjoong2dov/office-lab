-- 19편: 출퇴근 기록과 정정. 찍힌 기록은 바꾸지 않고, 승인된 정정을 옆에 붙인다.
-- 인정되는 값은 저장하지 않는다. 볼 때마다 가장 나중에 승인된 정정, 없으면 찍힌 기록으로 정한다 (src/attendance.js).

CREATE TABLE attendance_punches (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id    bigint NOT NULL REFERENCES users(id),
  work_on    date NOT NULL,
  kind       text NOT NULL CHECK (kind IN ('in', 'out')),
  punched_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, work_on, kind),
  CONSTRAINT attendance_punches_day_check CHECK (work_on = (punched_at AT TIME ZONE 'Asia/Seoul')::date)
);

CREATE FUNCTION attendance_punch_locked() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '출퇴근 기록은 고치거나 지울 수 없습니다 (% 불가). 정정 요청을 올려 주세요.', TG_OP;
END;
$$;
CREATE TRIGGER attendance_punches_locked BEFORE UPDATE OR DELETE OR TRUNCATE ON attendance_punches
  FOR EACH STATEMENT EXECUTE FUNCTION attendance_punch_locked();

-- 정정 요청: pending(올림) → approved(승인) / released(반려·회수)
CREATE TABLE attendance_corrections (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  doc_id       bigint NOT NULL UNIQUE REFERENCES approval_docs(id),
  user_id      bigint NOT NULL REFERENCES users(id),
  work_on      date NOT NULL,
  kind         text NOT NULL CHECK (kind IN ('in', 'out')),
  corrected_at timestamptz NOT NULL,
  status       text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'released')),
  created_at   timestamptz NOT NULL DEFAULT now(),
  decided_at   timestamptz NULL,
  CONSTRAINT attendance_corrections_day_check CHECK (work_on = (corrected_at AT TIME ZONE 'Asia/Seoul')::date),
  CONSTRAINT attendance_corrections_decided_check CHECK ((status = 'pending') = (decided_at IS NULL))
);
CREATE UNIQUE INDEX attendance_corrections_one_pending ON attendance_corrections(user_id, work_on, kind) WHERE status = 'pending';
CREATE INDEX attendance_corrections_cell_idx ON attendance_corrections(user_id, work_on, kind);

-- 처리되지 않은 것의 상태와 처리 시각만, 한 번만 바뀐다.
CREATE FUNCTION attendance_correction_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF to_jsonb(NEW) - 'status' - 'decided_at' IS DISTINCT FROM to_jsonb(OLD) - 'status' - 'decided_at' THEN
    RAISE EXCEPTION '출퇴근 정정(%)의 내용은 올린 뒤 바꿀 수 없습니다.', OLD.id;
  END IF;
  IF NOT (OLD.status = 'pending' AND NEW.status IN ('approved', 'released')) THEN
    RAISE EXCEPTION '출퇴근 정정(%)의 상태는 % 에서 % 로 바꿀 수 없습니다.', OLD.id, OLD.status, NEW.status;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER attendance_corrections_guard BEFORE UPDATE ON attendance_corrections
  FOR EACH ROW EXECUTE FUNCTION attendance_correction_guard();

CREATE FUNCTION attendance_correction_no_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '출퇴근 정정은 지울 수 없습니다.';
END;
$$;
CREATE TRIGGER attendance_corrections_no_delete BEFORE DELETE OR TRUNCATE ON attendance_corrections
  FOR EACH STATEMENT EXECUTE FUNCTION attendance_correction_no_delete();
