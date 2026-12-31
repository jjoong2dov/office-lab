-- 48편: 월급의 올림·돌려보냄·확정. 올리는 순간의 초안을 줄마다 저장하고, 확정한 뒤 틀린 것은 정정으로 옆에 붙인다.
-- 확정은 송금이 아니다. 보낸 날(paid_on)은 따로 적는다. 쓰는 일은 src/pay-runs.js 가 한다.

CREATE TABLE pay_runs (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  month        date NOT NULL CHECK (extract(day FROM month) = 1),
  version      integer NOT NULL CHECK (version >= 1),
  status       text NOT NULL DEFAULT 'submitted' CHECK (status IN ('submitted', 'returned', 'confirmed')),
  pay_on       date NOT NULL,
  submitted_by bigint NOT NULL REFERENCES users(id),
  -- 잠금을 기다린 시간이 끼어들지 않게, 트랜잭션을 시작한 때가 아니라 줄을 넣는 때다.
  submitted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  decided_by   bigint NULL REFERENCES users(id),
  decided_at   timestamptz NULL,
  return_note  text NULL CHECK (char_length(return_note) <= 200 AND return_note ~ '\S'),
  paid_on      date NULL,
  paid_by      bigint NULL REFERENCES users(id),
  UNIQUE (month, version),
  CONSTRAINT pay_runs_pay_on_check CHECK (pay_on >= month AND pay_on < month + interval '2 months'),
  CONSTRAINT pay_runs_decided_check CHECK (num_nonnulls(decided_by, decided_at) = CASE WHEN status = 'submitted' THEN 0 ELSE 2 END),
  CONSTRAINT pay_runs_other_person_check CHECK (status <> 'confirmed' OR decided_by <> submitted_by),
  CONSTRAINT pay_runs_note_check CHECK ((return_note IS NOT NULL) = (status = 'returned')),
  CONSTRAINT pay_runs_paid_check CHECK (num_nonnulls(paid_on, paid_by) IN (0, 2) AND (paid_on IS NULL OR status = 'confirmed'))
);
-- 한 달에 살아 있는 것(올렸거나 확정한 것)은 하나다.
CREATE UNIQUE INDEX pay_runs_one_live_idx ON pay_runs(month) WHERE status IN ('submitted', 'confirmed');

-- 이름부터 직급까지는 올릴 때의 값이다. 공제는 음수라서 gross + deduct = net 이다 (pay-calc.js 와 같다).
-- 근무 분을 모르면(연습용으로 바로 만든 확정본) 0 이 아니라 NULL 이다.
CREATE TABLE pay_slips (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  run_id          bigint NOT NULL REFERENCES pay_runs(id),
  user_id         bigint NOT NULL REFERENCES users(id),
  display_name    text NOT NULL,
  staff_no        text NOT NULL,
  department_name text NOT NULL,
  title           text NOT NULL,
  gross           integer NOT NULL CHECK (gross >= 0),
  deduct          integer NOT NULL CHECK (deduct <= 0),
  net             integer NOT NULL,
  work_minutes    integer NULL CHECK (work_minutes >= 0),
  extra_minutes   integer NULL CHECK (extra_minutes >= 0),
  UNIQUE (run_id, user_id)
);

CREATE TABLE pay_slip_lines (
  slip_id bigint NOT NULL REFERENCES pay_slips(id),
  line_no integer NOT NULL CHECK (line_no >= 1),
  kind    text NOT NULL CHECK (kind IN ('pay', 'deduct')),
  code    text NOT NULL,
  label   text NOT NULL,
  amount  integer NOT NULL,
  basis   text NOT NULL,
  PRIMARY KEY (slip_id, line_no)
);

CREATE TABLE pay_run_seen (
  run_id  bigint NOT NULL REFERENCES pay_runs(id),
  user_id bigint NOT NULL REFERENCES users(id),
  seen_by bigint NOT NULL REFERENCES users(id),
  seen_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (run_id, user_id),
  CONSTRAINT pay_run_seen_self_check CHECK (seen_by <> user_id)
);

CREATE TABLE pay_corrections (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  slip_id     bigint NOT NULL REFERENCES pay_slips(id),
  label       text NOT NULL CHECK (char_length(label) <= 50 AND label ~ '\S'),
  amount      integer NOT NULL CHECK (amount <> 0),
  reason      text NOT NULL CHECK (char_length(reason) <= 200 AND reason ~ '\S'),
  created_by  bigint NOT NULL REFERENCES users(id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  settled_on  date NULL,
  settled_how text NULL CHECK (char_length(settled_how) <= 200 AND settled_how ~ '\S'),
  settled_by  bigint NULL REFERENCES users(id),
  CONSTRAINT pay_corrections_settled_check CHECK (num_nonnulls(settled_on, settled_how, settled_by) IN (0, 3))
);
CREATE INDEX pay_corrections_slip_idx ON pay_corrections(slip_id, id);
CREATE INDEX pay_corrections_open_idx ON pay_corrections(id) WHERE settled_on IS NULL;

-- 올림·확정(배타)과 수당·기타 줄 적기·봤음(공유)이 같이 쓰는 잠금 번호. 달마다가 아니라 하나다.
-- 앞 달이 확정되면 뒤 달이 견줄 상대가 바뀌므로 달끼리도 차례를 세운다.
CREATE FUNCTION pay_run_key() RETURNS bigint LANGUAGE sql IMMUTABLE AS $$
  SELECT hashtextextended('pay-run', 0)
$$;

-- ── 바뀌는 것 ────────────────────────────────
-- 올림에서 시작한다. 그 뒤에 바뀌는 것은 결정 한 번과, 확정한 것의 지급 확인 한 번뿐이다.
CREATE FUNCTION pay_run_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  may_change text[];
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'submitted' THEN
      RAISE EXCEPTION '월급은 올림에서 시작합니다.';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status = 'submitted' AND NEW.status IN ('returned', 'confirmed') AND NEW.paid_on IS NULL THEN
    may_change := '{status,decided_by,decided_at,return_note}';
  ELSIF OLD.status = 'confirmed' AND OLD.paid_on IS NULL AND NEW.paid_on IS NOT NULL THEN
    may_change := '{paid_on,paid_by}';
  ELSE
    RAISE EXCEPTION '월급(%)은 이미 정해져 바꿀 수 없습니다.', OLD.id;
  END IF;
  IF to_jsonb(NEW) - may_change IS DISTINCT FROM to_jsonb(OLD) - may_change THEN
    RAISE EXCEPTION '월급(%)의 다른 칸은 바꿀 수 없습니다.', OLD.id;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER pay_runs_guard BEFORE INSERT OR UPDATE ON pay_runs
  FOR EACH ROW EXECUTE FUNCTION pay_run_guard();
CREATE TRIGGER pay_runs_no_delete BEFORE DELETE OR TRUNCATE ON pay_runs
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();

CREATE TRIGGER pay_slips_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON pay_slips
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();
CREATE TRIGGER pay_slip_lines_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON pay_slip_lines
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();

-- 정해진 월급에는 사람도 줄도 더하지 못한다.
CREATE FUNCTION pay_slip_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  now_status text;
BEGIN
  IF TG_TABLE_NAME = 'pay_slips' THEN
    SELECT status INTO now_status FROM pay_runs WHERE id = NEW.run_id FOR SHARE;
  ELSE
    SELECT r.status INTO now_status FROM pay_slips s JOIN pay_runs r ON r.id = s.run_id WHERE s.id = NEW.slip_id FOR SHARE OF r;
  END IF;
  IF now_status IS DISTINCT FROM 'submitted' THEN
    RAISE EXCEPTION '이미 정해진 월급에는 더할 수 없습니다.';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER pay_slips_guard BEFORE INSERT ON pay_slips FOR EACH ROW EXECUTE FUNCTION pay_slip_guard();
CREATE TRIGGER pay_slip_lines_guard BEFORE INSERT ON pay_slip_lines FOR EACH ROW EXECUTE FUNCTION pay_slip_guard();

-- 줄의 합이 총액·공제·실수령액과 맞는지 트랜잭션 끝에 본다. TG_ARGV[0] 은 명세 번호가 있는 칸이다.
CREATE FUNCTION pay_slip_adds_up() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  target bigint := (to_jsonb(NEW) ->> TG_ARGV[0])::bigint;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pay_slips s
     WHERE s.id = target AND s.net = s.gross + s.deduct
       AND s.gross  = (SELECT coalesce(sum(amount), 0) FROM pay_slip_lines WHERE slip_id = s.id AND kind = 'pay')
       AND s.deduct = (SELECT coalesce(sum(amount), 0) FROM pay_slip_lines WHERE slip_id = s.id AND kind = 'deduct')) THEN
    RAISE EXCEPTION '월급 명세(%)의 줄의 합이 총액·공제·실수령액과 맞지 않습니다.', target;
  END IF;
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER pay_slips_add_up AFTER INSERT ON pay_slips
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION pay_slip_adds_up('id');
CREATE CONSTRAINT TRIGGER pay_slip_lines_add_up AFTER INSERT ON pay_slip_lines
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION pay_slip_adds_up('slip_id');

-- 정정은 확정한 월급에만 붙고, 바뀌는 것은 처리한 것을 적는 한 번뿐이다.
CREATE FUNCTION pay_correction_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.settled_on IS NOT NULL OR NOT EXISTS (
      SELECT 1 FROM pay_slips s JOIN pay_runs r ON r.id = s.run_id WHERE s.id = NEW.slip_id AND r.status = 'confirmed') THEN
      RAISE EXCEPTION '정정은 확정한 월급에 처리 전으로만 붙입니다.';
    END IF;
  ELSIF OLD.settled_on IS NOT NULL OR NEW.settled_on IS NULL
     OR to_jsonb(NEW) - '{settled_on,settled_how,settled_by}'::text[] IS DISTINCT FROM to_jsonb(OLD) - '{settled_on,settled_how,settled_by}'::text[] THEN
    RAISE EXCEPTION '정정(%)은 처리한 것을 한 번 적는 것만 됩니다.', OLD.id;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER pay_corrections_guard BEFORE INSERT OR UPDATE ON pay_corrections
  FOR EACH ROW EXECUTE FUNCTION pay_correction_guard();
CREATE TRIGGER pay_corrections_no_delete BEFORE DELETE OR TRUNCATE ON pay_corrections
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();
