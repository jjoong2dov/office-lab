-- 71편: 매달 하는 일과 달마다 생기는 회차. 쓰는 일은 src/routines.js 가 한다.
-- 늦었는지는 저장하지 않는다. 볼 때마다 status 와 due_on 으로 정한다.

CREATE TABLE routines (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name          text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 100),
  how           text NOT NULL DEFAULT '' CHECK (char_length(how) <= 2000),
  day_no        int NOT NULL CHECK (day_no BETWEEN 1 AND 31),   -- 그날이 없는 달은 말일
  department_id bigint NOT NULL REFERENCES departments(id),
  owner_id      bigint NOT NULL REFERENCES users(id),
  starts_on     date NOT NULL,
  stopped_at    timestamptz NULL,
  rev           int NOT NULL DEFAULT 1 CHECK (rev > 0),
  created_by    bigint NOT NULL REFERENCES users(id),
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX routines_department_idx ON routines(department_id);
CREATE TRIGGER routines_no_delete BEFORE DELETE OR TRUNCATE ON routines
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();

-- 회차. 이름, 하는 법, 맡은 사람은 만들 때의 것이다. planned_on 은 원래 날짜, due_on 은 할 날짜.
-- note 는 한 것이면 한 줄(없으면 NULL), 건너뛴 것이면 까닭이다. 되돌리면 비우고, 지난 것은 아래의 이력에 남는다.
CREATE TABLE routine_runs (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  routine_id bigint NOT NULL REFERENCES routines(id),
  name       text NOT NULL,
  how        text NOT NULL,
  planned_on date NOT NULL,
  due_on     date NOT NULL,
  owner_id   bigint NOT NULL REFERENCES users(id),
  status     text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done', 'skipped', 'off')),
  done_by    bigint NULL REFERENCES users(id),
  done_at    timestamptz NULL,
  note       text NULL CHECK (char_length(note) BETWEEN 1 AND 200),
  rev        int NOT NULL DEFAULT 1 CHECK (rev > 0),
  UNIQUE (routine_id, planned_on),
  CONSTRAINT routine_runs_done_check CHECK ((status = 'done') = (done_by IS NOT NULL) AND (done_by IS NULL) = (done_at IS NULL)),
  CONSTRAINT routine_runs_skip_check CHECK (status <> 'skipped' OR note IS NOT NULL)
);
-- 한 일의 같은 달에 하나만. 날짜를 고쳐도, 여러 사람이 동시에 열어도 그렇다.
CREATE UNIQUE INDEX routine_runs_month_key ON routine_runs (routine_id, date_trunc('month', planned_on::timestamp));
CREATE INDEX routine_runs_open_idx ON routine_runs(due_on) WHERE status = 'open';

-- 회차에 한 일의 이력. 추가만 된다. owner 의 note 는 '앞 사람 → 새 사람' 이다.
CREATE TABLE routine_run_log (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  run_id     bigint NOT NULL REFERENCES routine_runs(id),
  kind       text NOT NULL CHECK (kind IN ('done', 'undo', 'skip', 'owner')),
  note       text NULL CHECK (char_length(note) BETWEEN 1 AND 200),
  actor_id   bigint NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX routine_run_log_run_idx ON routine_run_log(run_id, id);
CREATE TRIGGER routine_run_log_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON routine_run_log
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();
