-- 72편: 회의록과 할 일. 쓰는 일은 src/meetings.js 가 한다.
-- 할 일은 처음 적힌 회의에 한 줄만 있고, 다음 회의로 이어질 때는 meeting_carried 가 같은 줄을 가리킨다.
-- 늦었는지와 몇 번째 이어지는지는 저장하지 않는다. 볼 때마다 정한다.

CREATE TABLE meeting_series (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name       text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 60),   -- 같은 이름이 여럿일 수 있다
  created_by bigint NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE meetings (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  series_id  bigint NOT NULL REFERENCES meeting_series(id),
  held_on    date NOT NULL,
  notes      text NOT NULL DEFAULT '' CHECK (char_length(notes) <= 5000),
  decisions  text[] NOT NULL DEFAULT '{}' CHECK (cardinality(decisions) <= 20),
  written_by bigint NOT NULL REFERENCES users(id),
  edited_at  timestamptz NULL,
  rev        int NOT NULL DEFAULT 1 CHECK (rev > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  submit_key uuid NOT NULL UNIQUE
);
CREATE INDEX meetings_series_idx ON meetings(series_id);
CREATE TRIGGER meetings_no_delete BEFORE DELETE OR TRUNCATE ON meetings
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();

-- 참석자. 적은 사람도 들어 있다. 누가 회의록을 볼 수 있는지를 이 표가 정하므로 나중에 바꾸지 않는다.
CREATE TABLE meeting_people (
  meeting_id bigint NOT NULL REFERENCES meetings(id),
  user_id    bigint NOT NULL REFERENCES users(id),
  PRIMARY KEY (meeting_id, user_id)
);
CREATE INDEX meeting_people_user_idx ON meeting_people(user_id);
CREATE TRIGGER meeting_people_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON meeting_people
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();

-- 할 일. meeting_id 는 처음 적힌 회의이고, 이어져도 바뀌지 않는다.
CREATE TABLE meeting_actions (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  meeting_id bigint NOT NULL REFERENCES meetings(id),
  body       text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 200),
  owner_id   bigint NOT NULL REFERENCES users(id),
  due_on     date NOT NULL,
  status     text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done', 'dropped')),
  closed_by  bigint NULL REFERENCES users(id),
  closed_at  timestamptz NULL,
  rev        int NOT NULL DEFAULT 1 CHECK (rev > 0),
  CONSTRAINT meeting_actions_closed_check CHECK ((status = 'open') = (closed_by IS NULL) AND (closed_by IS NULL) = (closed_at IS NULL))
);
CREATE INDEX meeting_actions_meeting_idx ON meeting_actions(meeting_id);
CREATE INDEX meeting_actions_owner_idx ON meeting_actions(owner_id) WHERE status = 'open';
CREATE TRIGGER meeting_actions_no_delete BEFORE DELETE OR TRUNCATE ON meeting_actions
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();

-- note 는 끝남이면 한 줄(없으면 NULL), 안 하기로 함과 날짜 바꿈이면 까닭, 맡은 사람을 바꿨으면 '누구 → 누구'.
CREATE TABLE meeting_action_log (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  action_id  bigint NOT NULL REFERENCES meeting_actions(id),
  kind       text NOT NULL CHECK (kind IN ('done', 'dropped', 'due', 'owner')),
  note       text NULL CHECK (char_length(note) BETWEEN 1 AND 200),
  old_on     date NULL,
  new_on     date NULL,
  actor_id   bigint NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT meeting_action_log_reason_check CHECK (kind = 'done' OR note IS NOT NULL),
  CONSTRAINT meeting_action_log_due_check CHECK ((kind = 'due') = (old_on IS NOT NULL) AND (old_on IS NULL) = (new_on IS NULL))
);
CREATE INDEX meeting_action_log_action_idx ON meeting_action_log(action_id, id);
CREATE TRIGGER meeting_action_log_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON meeting_action_log
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();

-- 그 회의를 적을 때 열려 있어 이어진 할 일. 할 일이 나중에 끝나도 이 줄은 남는다.
CREATE TABLE meeting_carried (
  meeting_id bigint NOT NULL REFERENCES meetings(id),
  action_id  bigint NOT NULL REFERENCES meeting_actions(id),
  PRIMARY KEY (meeting_id, action_id)
);
CREATE INDEX meeting_carried_action_idx ON meeting_carried(action_id, meeting_id);
CREATE TRIGGER meeting_carried_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON meeting_carried
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();
