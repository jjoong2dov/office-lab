-- 56편: 남은 업무 넘기기. 업무 요청(52편)의 맡은 사람·부탁한 사람을 이력과 함께 바꾼다. 쓰는 일은 src/handover.js 가 한다.
ALTER TABLE task_events
  ADD COLUMN from_user_id bigint NULL REFERENCES users(id),
  ADD COLUMN to_user_id   bigint NULL REFERENCES users(id),
  ADD COLUMN side         text   NULL CHECK (side IN ('assignee', 'requester'));

ALTER TABLE task_events DROP CONSTRAINT task_events_kind_check;
ALTER TABLE task_events ADD CONSTRAINT task_events_kind_check
  CHECK (kind IN ('create', 'accept', 'ask', 'answer', 'due', 'done', 'reopen', 'return', 'cancel', 'handover'));
ALTER TABLE task_events DROP CONSTRAINT task_events_note_needed_check;
ALTER TABLE task_events ADD CONSTRAINT task_events_note_needed_check CHECK (
  kind NOT IN ('ask', 'answer', 'due', 'done', 'reopen', 'return', 'handover') OR (note IS NOT NULL AND note ~ '\S'));
ALTER TABLE task_events ADD CONSTRAINT task_events_handover_check CHECK (
  CASE WHEN kind = 'handover' THEN num_nonnulls(from_user_id, to_user_id, side) = 3 AND from_user_id <> to_user_id
       ELSE num_nonnulls(from_user_id, to_user_id, side) = 0 END);

-- 제목·본문은 바뀌지 않는다. 두 사람은 같은 트랜잭션에서 먼저 넣은 handover 이력과 똑같이만, 끝나지 않은 동안에, 한쪽씩 바뀐다.
-- 그때 상태와 끝날 날은 그대로여야 한다.
CREATE OR REPLACE FUNCTION task_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  moved_side text;
  old_user   bigint;
  new_user   bigint;
  last_event task_events%ROWTYPE;
  is_ours    boolean;
BEGIN
  IF (NEW.id, NEW.title, NEW.body, NEW.created_at) IS DISTINCT FROM (OLD.id, OLD.title, OLD.body, OLD.created_at) THEN
    RAISE EXCEPTION '업무 요청(%)의 제목·본문은 바꿀 수 없습니다.', OLD.id;
  END IF;
  IF (NEW.requester_id, NEW.assignee_id) IS NOT DISTINCT FROM (OLD.requester_id, OLD.assignee_id) THEN
    RETURN NEW;
  END IF;

  IF NEW.requester_id <> OLD.requester_id AND NEW.assignee_id <> OLD.assignee_id THEN
    RAISE EXCEPTION '업무 요청(%)의 두 사람을 한꺼번에 바꿀 수 없습니다.', OLD.id;
  END IF;
  IF OLD.status IN ('done', 'cancelled')
     OR (NEW.status, NEW.due_on, NEW.closed_at) IS DISTINCT FROM (OLD.status, OLD.due_on, OLD.closed_at) THEN
    RAISE EXCEPTION '업무 요청(%)은 끝나기 전에, 상태와 끝날 날을 그대로 두고 넘겨야 합니다.', OLD.id;
  END IF;
  IF NEW.assignee_id <> OLD.assignee_id THEN
    moved_side := 'assignee';  old_user := OLD.assignee_id;  new_user := NEW.assignee_id;
  ELSE
    moved_side := 'requester'; old_user := OLD.requester_id; new_user := NEW.requester_id;
  END IF;
  -- 가장 최근 이력이 이 트랜잭션에서 넣은, 이 변경 그대로의 handover 인가.
  SELECT * INTO last_event FROM task_events e WHERE e.task_id = OLD.id ORDER BY e.id DESC LIMIT 1;
  SELECT e.xmin = pg_current_xact_id()::xid INTO is_ours FROM task_events e WHERE e.id = last_event.id;
  IF is_ours IS NOT TRUE
     OR (last_event.kind, last_event.side, last_event.from_user_id, last_event.to_user_id)
        IS DISTINCT FROM ('handover', moved_side, old_user, new_user) THEN
    RAISE EXCEPTION '업무 요청(%)의 담당은 넘긴 이력과 함께만 바뀝니다.', OLD.id;
  END IF;
  RETURN NEW;
END;
$$;
