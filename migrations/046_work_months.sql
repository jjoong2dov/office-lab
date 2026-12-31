-- 46편: 한 달 근무 마감. 마감하는 순간의 날마다 숫자와 근거를 저장하고, 고칠 일은 정정 줄로 옆에 붙인다. 마감을 푸는 길은 없다.
-- 판매·재고의 월 마감(33편 month_closes)과는 따로다. 세는 일은 src/work-months.js 의 countDay 가 한다.

CREATE TABLE work_closings (
  id        bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  month     date NOT NULL UNIQUE CHECK (extract(day FROM month) = 1),
  closed_by bigint NOT NULL REFERENCES users(id),
  -- 트랜잭션을 시작한 때(now())가 아니라 줄을 넣는 때다. 잠금을 기다린 시간이 끼어들지 않게 한다.
  closed_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

-- 숫자는 모두 분이다. 남은 확인거리는 마감할 때 늘 0건이라 두지 않는다. basis 는 한 줄에 한 문장이다.
CREATE TABLE work_closing_days (
  closing_id    bigint NOT NULL REFERENCES work_closings(id),
  user_id       bigint NOT NULL REFERENCES users(id),
  work_on       date NOT NULL,
  regular       integer NOT NULL CHECK (regular BETWEEN 0 AND 1440),
  extra         integer NOT NULL CHECK (extra BETWEEN 0 AND 1440),
  leave_minutes integer NOT NULL CHECK (leave_minutes >= 0),
  basis         text NOT NULL,
  PRIMARY KEY (closing_id, user_id, work_on)
);

-- 정정. 마감본에 있는 날에만 붙는다. 자기 것은 적지 못한다.
CREATE TABLE work_adjustments (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  closing_id bigint NOT NULL REFERENCES work_closings(id),
  user_id    bigint NOT NULL REFERENCES users(id),
  work_on    date NOT NULL,
  field      text NOT NULL CHECK (field IN ('regular', 'extra', 'leave')),
  minutes    integer NOT NULL CHECK (minutes <> 0),
  reason     text NOT NULL CHECK (char_length(reason) <= 200 AND reason ~ '\S'),
  created_by bigint NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (closing_id, user_id, work_on) REFERENCES work_closing_days(closing_id, user_id, work_on),
  CONSTRAINT work_adjustments_self_check CHECK (created_by <> user_id)
);
CREATE INDEX work_adjustments_day_idx ON work_adjustments(closing_id, user_id, work_on, id);

CREATE TRIGGER work_closings_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON work_closings
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();
CREATE TRIGGER work_closing_days_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON work_closing_days
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();
CREATE TRIGGER work_adjustments_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON work_adjustments
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();

-- 마감(배타)과 답·결론(공유)이 같이 쓰는, 달마다의 잠금 번호. 앱도 이 함수로 얻는다.
CREATE FUNCTION work_month_key(day date) RETURNS bigint LANGUAGE sql STABLE AS $$
  SELECT hashtextextended('work-month:' || to_char(day, 'YYYY-MM'), 0)
$$;

-- 지난달까지만 마감한다.
CREATE FUNCTION work_closing_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(work_month_key(NEW.month));
  IF NEW.month >= date_trunc('month', clock_timestamp() AT TIME ZONE 'Asia/Seoul') THEN
    RAISE EXCEPTION '끝나지 않은 달(%)은 마감할 수 없습니다.', NEW.month;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER work_closings_guard BEFORE INSERT ON work_closings
  FOR EACH ROW EXECUTE FUNCTION work_closing_guard();

-- 마감한 달에는 답도 결론도 넣지 못한다. 공유 잠금을 먼저 잡으므로 진행 중인 마감이 있으면 끝난 다음에 보고,
-- 먼저 들어온 결론이 있으면 마감이 그것을 기다렸다가 읽는다. 오류 코드 MC001 은 db.js 가 409 로 바꾼다.
CREATE FUNCTION refuse_closed_work_month() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_advisory_xact_lock_shared(work_month_key(NEW.work_on));
  IF EXISTS (SELECT 1 FROM work_closings WHERE month = date_trunc('month', NEW.work_on)::date) THEN
    RAISE EXCEPTION '근무를 마감한 달입니다. 정정으로 적어 주세요' USING ERRCODE = 'MC001';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER work_check_answers_month_open BEFORE INSERT ON work_check_answers
  FOR EACH ROW EXECUTE FUNCTION refuse_closed_work_month();
CREATE TRIGGER work_check_verdicts_month_open BEFORE INSERT ON work_check_verdicts
  FOR EACH ROW EXECUTE FUNCTION refuse_closed_work_month();
