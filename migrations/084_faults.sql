-- 84편: 고장 신고. 쓰는 일은 src/faults.js 가 한다.
-- 같은 기계의 같은 증상은 안 끝난 것이 하나뿐이다. 겪은 사람은 fault_people 에 모인다.

CREATE TABLE machines (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  code       text NOT NULL UNIQUE CHECK (char_length(code) BETWEEN 1 AND 10),
  name       text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 30),
  place      text NOT NULL CHECK (char_length(place) BETWEEN 1 AND 30),
  active     boolean NOT NULL DEFAULT true,   -- 쓰는 중인지. 아니면 신고할 수 없다
  created_by bigint NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE faults (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  machine_id bigint NOT NULL REFERENCES machines(id),
  symptom    text NOT NULL CHECK (symptom IN ('power', 'jam', 'print', 'slow', 'etc')),
  status     text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'fixed')),
  fixed_at   timestamptz NULL,   -- 지금 fixed 일 때만 있다. 다시 열리면 비우고, 앞의 것은 fault_events 에 남는다
  fix_note   text NULL CHECK (char_length(fix_note) BETWEEN 1 AND 200),
  reopened   int NOT NULL DEFAULT 0 CHECK (reopened >= 0),
  rev        int NOT NULL DEFAULT 1 CHECK (rev > 0),
  created_by bigint NOT NULL REFERENCES users(id),   -- 처음 신고한 사람
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT faults_fixed_check CHECK (num_nonnulls(fixed_at, fix_note) = CASE status WHEN 'fixed' THEN 2 ELSE 0 END)
);
CREATE UNIQUE INDEX faults_one_open ON faults(machine_id, symptom) WHERE status = 'open' AND symptom <> 'etc';
CREATE INDEX faults_machine_idx ON faults(machine_id, symptom, fixed_at);

CREATE TABLE fault_people (
  fault_id  bigint NOT NULL REFERENCES faults(id),
  user_id   bigint NOT NULL REFERENCES users(id),
  note      text NOT NULL DEFAULT '' CHECK (char_length(note) <= 100),
  joined_at timestamptz NOT NULL DEFAULT now(),
  told      boolean NOT NULL DEFAULT false,   -- 고쳤다는 것을 확인했는지. 다시 열리면 모두 false 로 돌아간다
  PRIMARY KEY (fault_id, user_id)
);
CREATE INDEX fault_people_user_idx ON fault_people(user_id);

-- 이력. 추가만 된다. report, join, reopen 의 actor_id 는 겪은 사람이고, fix, split 은 처리한 사람이다.
-- 신고한 사람의 한 줄은 넣지 않는다. note 는 무엇을 해서 고쳤는지만이다.
CREATE TABLE fault_events (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  fault_id   bigint NOT NULL REFERENCES faults(id),
  kind       text NOT NULL CHECK (kind IN ('report', 'join', 'fix', 'reopen', 'split')),
  note       text NULL CHECK (char_length(note) BETWEEN 1 AND 200),
  actor_id   bigint NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT fault_events_fix_note_check CHECK ((kind = 'fix') = (note IS NOT NULL))
);
CREATE INDEX fault_events_fault_idx ON fault_events(fault_id);
CREATE TRIGGER fault_events_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON fault_events
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();

-- 어느 기계의 무슨 증상인지는 바뀌지 않는다. 잘못 묶인 사람은 다른 건으로 옮긴다.
CREATE FUNCTION fault_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.id, NEW.machine_id, NEW.symptom, NEW.created_by, NEW.created_at)
     IS DISTINCT FROM (OLD.id, OLD.machine_id, OLD.symptom, OLD.created_by, OLD.created_at) THEN
    RAISE EXCEPTION '고장 신고(%)의 기계, 증상, 처음 신고한 사람은 바꿀 수 없습니다.', OLD.id;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER faults_guard BEFORE UPDATE ON faults FOR EACH ROW EXECUTE FUNCTION fault_guard();
CREATE TRIGGER faults_no_delete BEFORE DELETE OR TRUNCATE ON faults
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();
