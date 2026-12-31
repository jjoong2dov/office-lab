-- 52편: 업무 요청. 부탁한 사람 한 명과 맡은 사람 한 명. 지금 누구 차례인지는 status 하나로 정해진다 (src/tasks.js 의 TURN).
-- 쓰는 일은 src/tasks.js 가 한다.
CREATE TABLE tasks (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  title        text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 100 AND title ~ '\S'),
  body         text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 2000 AND body ~ '\S'),
  requester_id bigint NOT NULL REFERENCES users(id),
  assignee_id  bigint NOT NULL REFERENCES users(id),
  due_on       date NOT NULL,
  status       text NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'doing', 'asking', 'done', 'cancelled')),
  created_at   timestamptz NOT NULL DEFAULT now(),
  closed_at    timestamptz NULL,
  CONSTRAINT tasks_two_people_check CHECK (requester_id <> assignee_id),
  CONSTRAINT tasks_closed_check CHECK ((status IN ('done', 'cancelled')) = (closed_at IS NOT NULL))
);
CREATE INDEX tasks_requester_idx ON tasks(requester_id, due_on);
CREATE INDEX tasks_assignee_idx ON tasks(assignee_id, due_on);

-- 제목·본문·부탁한 사람은 바뀌지 않는다.
CREATE FUNCTION task_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.id, NEW.title, NEW.body, NEW.requester_id, NEW.created_at)
     IS DISTINCT FROM (OLD.id, OLD.title, OLD.body, OLD.requester_id, OLD.created_at) THEN
    RAISE EXCEPTION '업무 요청(%)의 제목·본문·부탁한 사람은 바꿀 수 없습니다.', OLD.id;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER tasks_guard BEFORE UPDATE ON tasks FOR EACH ROW EXECUTE FUNCTION task_guard();

CREATE FUNCTION task_no_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '업무 요청은 지울 수 없습니다.';
END;
$$;
CREATE TRIGGER tasks_no_delete BEFORE DELETE OR TRUNCATE ON tasks
  FOR EACH STATEMENT EXECUTE FUNCTION task_no_delete();

-- 이력. 추가만 된다. 말로 넘기는 일은 글이 비면 저장되지 않고, 날짜가 바뀌는 일은 옛 날짜와 새 날짜가 모두 있다.
CREATE TABLE task_events (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  task_id    bigint NOT NULL REFERENCES tasks(id),
  actor_id   bigint NOT NULL REFERENCES users(id),
  kind       text NOT NULL CHECK (kind IN ('create', 'accept', 'ask', 'answer', 'due', 'done', 'reopen', 'return', 'cancel')),
  note       text NULL CHECK (char_length(note) <= 500),
  old_due    date NULL,
  new_due    date NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT task_events_note_needed_check CHECK (
    kind NOT IN ('ask', 'answer', 'due', 'done', 'reopen', 'return') OR (note IS NOT NULL AND note ~ '\S')),
  CONSTRAINT task_events_due_check CHECK (
    CASE WHEN kind IN ('due', 'reopen') THEN old_due IS NOT NULL AND new_due IS NOT NULL
         ELSE old_due IS NULL AND new_due IS NULL END),
  -- 같은 날짜로 바꾼 것은 이력이 아니다. 다시 부탁할 때는 앞의 날짜를 그대로 써도 된다.
  CONSTRAINT task_events_due_moved_check CHECK (kind <> 'due' OR old_due <> new_due)
);
CREATE INDEX task_events_task_idx ON task_events(task_id, id);
CREATE TRIGGER task_events_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON task_events
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();

-- 그 사람이 상세를 마지막으로 열었을 때 본 이력의 번호. 본인의 '새 소식' 에만 쓰고, 상대에게는 보여 주지 않는다.
CREATE TABLE task_seen (
  task_id       bigint NOT NULL REFERENCES tasks(id),
  user_id       bigint NOT NULL REFERENCES users(id),
  last_event_id bigint NOT NULL REFERENCES task_events(id),
  PRIMARY KEY (task_id, user_id)
);
