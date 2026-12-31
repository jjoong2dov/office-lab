-- 45편: 근무 확인. 확인할 것은 저장하지 않는다. 볼 때마다 기록에서 다시 찾는다 (src/work-checks.js 의 findChecks).
-- 여기에는 사람이 적은 답과 결론만 둔다. 찍힌 기록(attendance_punches)과 정정은 건드리지 않는다.

-- 반차가 오전인지 오후인지. NULL 이면 모르는 반차이거나 반차가 아니다.
ALTER TABLE leave_entries ADD COLUMN half text NULL CHECK (half IN ('am', 'pm'));
ALTER TABLE leave_entries ADD CONSTRAINT leave_entries_half_use_check CHECK (half IS NULL OR (kind = 'use' AND days = -0.5));

-- 본인의 답. 여러 번 적을 수 있다. kind 가 self 인 첫 답은 기록에 안 나타나는 것을 본인이 더한 것이다.
CREATE TABLE work_check_answers (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id    bigint NOT NULL REFERENCES users(id),
  work_on    date NOT NULL,
  kind       text NOT NULL CHECK (kind IN ('missing_in', 'missing_out', 'missing_day', 'on_leave', 'off_day', 'late_out', 'self')),
  answer     text NOT NULL CHECK (char_length(answer) <= 500 AND answer ~ '\S'),
  start_at   time NULL,
  end_at     time NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT work_check_answers_times_check CHECK (num_nonnulls(start_at, end_at) IN (0, 2) AND (start_at IS NULL OR start_at < end_at))
);
CREATE INDEX work_check_answers_idx ON work_check_answers(user_id, work_on, kind, id);

-- 결론. 고치지 않고 덧붙이며, 가장 나중 것(id 가 큰 것)이 쓰인다. answered 는 적을 때 본인의 답이 있었는가다.
CREATE TABLE work_check_verdicts (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id    bigint NOT NULL REFERENCES users(id),
  work_on    date NOT NULL,
  kind       text NOT NULL CHECK (kind IN ('missing_in', 'missing_out', 'missing_day', 'on_leave', 'off_day', 'late_out', 'self')),
  verdict    text NOT NULL CHECK (verdict IN ('worked', 'not_worked', 'fixed')),
  start_at   time NULL,
  end_at     time NULL,
  basis      text NOT NULL CHECK (char_length(basis) <= 500 AND basis ~ '\S'),
  answered   boolean NOT NULL,
  decided_by bigint NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT work_check_verdicts_self_check CHECK (decided_by <> user_id),
  CONSTRAINT work_check_verdicts_times_check CHECK (
    CASE verdict WHEN 'not_worked' THEN num_nonnulls(start_at, end_at) = 0
                 ELSE num_nonnulls(start_at, end_at) = 2 AND start_at < end_at END)
);
CREATE INDEX work_check_verdicts_idx ON work_check_verdicts(user_id, work_on, kind, id);

CREATE TRIGGER work_check_answers_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON work_check_answers
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();
CREATE TRIGGER work_check_verdicts_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON work_check_verdicts
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();
