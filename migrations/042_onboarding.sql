-- 42편: 입사 준비. 입사 예정자(onboardings), 부서마다 할 일(onboarding_tasks), 끝냄·되돌림의 기록(onboarding_task_log).
-- 할 일의 목록과 끝낼 날을 정하는 규칙은 DB 가 보지 않는다. src/onboarding.js 의 TASKS 한 곳에 있다.

-- 역할에 hr_manager(인사 담당)를 더한다. system_admin 과는 따로다.
ALTER TABLE user_roles DROP CONSTRAINT user_roles_role_check;
ALTER TABLE user_roles ADD CONSTRAINT user_roles_role_check
  CHECK (role IN ('system_admin', 'auditor', 'form_admin', 'leave_admin', 'card_admin', 'stock_admin', 'count_approver', 'cost_viewer', 'closer', 'payer', 'pay_approver', 'hr_manager'));

-- 있으면 그날(한국 날짜)부터 직원이다. 비어 있으면 앞 편까지의 사람이고, 날짜를 보지 않는다. 조건은 src/employed.js 에 있다.
ALTER TABLE users ADD COLUMN starts_on date NULL;

-- submit_key 는 쓰기 화면을 열 때마다 새로 생기는 값이다. 같은 화면에서 두 번 눌러도 한 명만 들어간다.
CREATE TABLE onboardings (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  display_name  text NOT NULL CHECK (char_length(display_name) <= 50 AND display_name ~ '\S'),
  department_id bigint NOT NULL REFERENCES departments(id),
  title         text NOT NULL CHECK (char_length(title) <= 50 AND title ~ '\S'),
  starts_on     date NOT NULL,
  status        text NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'joined', 'cancelled')),
  user_id       bigint NULL UNIQUE REFERENCES users(id),
  created_by    bigint NOT NULL REFERENCES users(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  submit_key    uuid NOT NULL UNIQUE,
  cancel_note   text NULL CHECK (char_length(cancel_note) <= 200 AND cancel_note ~ '\S'),
  closed_by     bigint NULL REFERENCES users(id),
  closed_at     timestamptz NULL,
  CONSTRAINT onboardings_joined_check CHECK (status <> 'joined' OR user_id IS NOT NULL),
  CONSTRAINT onboardings_closed_check CHECK (num_nonnulls(closed_by, closed_at) = CASE status WHEN 'waiting' THEN 0 ELSE 2 END),
  CONSTRAINT onboardings_note_check CHECK ((status = 'cancelled') = (cancel_note IS NOT NULL))
);
CREATE INDEX onboardings_waiting_idx ON onboardings(starts_on, id) WHERE status = 'waiting';

CREATE TABLE onboarding_tasks (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  onboarding_id bigint NOT NULL REFERENCES onboardings(id),
  code          text NOT NULL CHECK (code <> ''),
  label         text NOT NULL CHECK (label <> ''),
  department_id bigint NOT NULL REFERENCES departments(id),
  due_on        date NOT NULL,
  done_by       bigint NULL REFERENCES users(id),
  done_at       timestamptz NULL,
  UNIQUE (onboarding_id, code),
  CONSTRAINT onboarding_tasks_done_check CHECK (num_nonnulls(done_by, done_at) IN (0, 2))
);
CREATE INDEX onboarding_tasks_open_idx ON onboarding_tasks(due_on, id) WHERE done_at IS NULL;

CREATE TABLE onboarding_task_log (
  id      bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  task_id bigint NOT NULL REFERENCES onboarding_tasks(id),
  action  text NOT NULL CHECK (action IN ('done', 'undone')),
  note    text NULL CHECK (char_length(note) <= 200 AND note ~ '\S'),
  by_user bigint NOT NULL REFERENCES users(id),
  at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT onboarding_task_log_reason_check CHECK (action <> 'undone' OR note IS NOT NULL)
);
CREATE INDEX onboarding_task_log_task_idx ON onboarding_task_log(task_id, id);

-- 기다리는 사람만 바뀐다. 바뀌는 것은 계정(한 번)과 상태뿐이다. 입사했거나 취소한 줄은 그대로 남는다.
CREATE FUNCTION onboarding_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status <> 'waiting'
     OR (OLD.user_id IS NOT NULL AND NEW.user_id IS DISTINCT FROM OLD.user_id)
     OR to_jsonb(NEW) - ARRAY['status', 'user_id', 'cancel_note', 'closed_by', 'closed_at']
        IS DISTINCT FROM to_jsonb(OLD) - ARRAY['status', 'user_id', 'cancel_note', 'closed_by', 'closed_at'] THEN
    RAISE EXCEPTION '입사 예정자(%)는 이렇게 바꿀 수 없습니다.', OLD.id;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER onboardings_guard BEFORE UPDATE ON onboardings
  FOR EACH ROW EXECUTE FUNCTION onboarding_guard();

-- 할 일은 끝냄과 되돌림만 바뀐다. 취소한 사람의 할 일은 바뀌지 않는다.
CREATE FUNCTION onboarding_task_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF to_jsonb(NEW) - ARRAY['done_by', 'done_at'] IS DISTINCT FROM to_jsonb(OLD) - ARRAY['done_by', 'done_at']
     OR EXISTS (SELECT 1 FROM onboardings WHERE id = OLD.onboarding_id AND status = 'cancelled') THEN
    RAISE EXCEPTION '할 일(%)은 이렇게 바꿀 수 없습니다.', OLD.id;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER onboarding_tasks_guard BEFORE UPDATE ON onboarding_tasks
  FOR EACH ROW EXECUTE FUNCTION onboarding_task_guard();

CREATE TRIGGER onboardings_no_delete BEFORE DELETE OR TRUNCATE ON onboardings
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();
CREATE TRIGGER onboarding_tasks_no_delete BEFORE DELETE OR TRUNCATE ON onboarding_tasks
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();
CREATE TRIGGER onboarding_task_log_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON onboarding_task_log
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();
