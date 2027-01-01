-- 99편: 불편 모음. 쓰는 일은 src/feedback.js 가 한다.
-- 글 수와 사람 수, 먼저 볼 순서는 저장하지 않는다. 볼 때마다 센다.

CREATE TABLE feedback_topics (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  screen     text NOT NULL CHECK (screen ~ '^[a-z]+(-[a-z]+)*$'),   -- 왼쪽 메뉴의 key
  title      text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 60 AND title ~ '\S'),
  status     text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done', 'held')),
  result     text NULL CHECK (char_length(result) BETWEEN 1 AND 300 AND result ~ '\S'),
  rev        int NOT NULL DEFAULT 1 CHECK (rev > 0),
  created_by bigint NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  closed_at  timestamptz NULL,
  submit_key uuid NOT NULL UNIQUE,
  UNIQUE (id, screen),   -- 아래의 글이 화면까지 함께 가리킨다
  CONSTRAINT feedback_topics_closed_check CHECK ((status = 'open') = (result IS NULL) AND (status = 'open') = (closed_at IS NULL))
);

-- 화면과 제목은 바뀌지 않고, 끝낸 것은 아무것도 바뀌지 않는다.
CREATE FUNCTION feedback_topic_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status <> 'open' THEN
    RAISE EXCEPTION '끝낸 묶음(%)은 바꿀 수 없습니다.', OLD.id;
  END IF;
  IF (NEW.id, NEW.screen, NEW.title, NEW.created_by, NEW.created_at, NEW.submit_key)
     IS DISTINCT FROM (OLD.id, OLD.screen, OLD.title, OLD.created_by, OLD.created_at, OLD.submit_key) THEN
    RAISE EXCEPTION '묶음(%)의 화면과 제목은 고칠 수 없습니다.', OLD.id;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER feedback_topics_guard BEFORE UPDATE ON feedback_topics FOR EACH ROW EXECUTE FUNCTION feedback_topic_guard();
CREATE TRIGGER feedback_topics_no_delete BEFORE DELETE OR TRUNCATE ON feedback_topics
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();

CREATE TABLE feedbacks (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  screen       text NOT NULL CHECK (screen ~ '^[a-z]+(-[a-z]+)*$'),
  doing        text NOT NULL CHECK (char_length(doing) BETWEEN 1 AND 100 AND doing ~ '\S'),
  stuck        text NOT NULL CHECK (char_length(stuck) BETWEEN 1 AND 200 AND stuck ~ '\S'),
  actor_id     bigint NOT NULL REFERENCES users(id),
  topic_id     bigint NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  blanked_at   timestamptz NULL,
  blanked_by   bigint NULL REFERENCES users(id),
  blank_reason text NULL CHECK (char_length(blank_reason) BETWEEN 1 AND 200 AND blank_reason ~ '\S'),
  submit_key   uuid NOT NULL UNIQUE,
  CONSTRAINT feedbacks_topic_fkey FOREIGN KEY (topic_id, screen) REFERENCES feedback_topics(id, screen),   -- 다른 화면의 묶음에는 들어가지 않는다
  CONSTRAINT feedbacks_blank_check CHECK (num_nonnulls(blanked_at, blanked_by, blank_reason) IN (0, 3)
    AND (blanked_at IS NULL OR (doing = '(지움)' AND stuck = '(지움)')))
);
CREATE INDEX feedbacks_topic_idx ON feedbacks(topic_id);
CREATE INDEX feedbacks_actor_idx ON feedbacks(actor_id, id DESC);

-- 바뀌는 것은 어느 묶음인지와, 한 번뿐인 지우기의 다섯 칸이다. 끝낸 묶음에는 넣고 빼지 못한다.
CREATE FUNCTION feedback_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.id, NEW.screen, NEW.actor_id, NEW.created_at, NEW.submit_key) IS DISTINCT FROM (OLD.id, OLD.screen, OLD.actor_id, OLD.created_at, OLD.submit_key) THEN
    RAISE EXCEPTION '적은 글(%)은 고칠 수 없습니다.', OLD.id;
  END IF;
  IF (NEW.doing, NEW.stuck, NEW.blanked_at, NEW.blanked_by, NEW.blank_reason)
     IS DISTINCT FROM (OLD.doing, OLD.stuck, OLD.blanked_at, OLD.blanked_by, OLD.blank_reason)
     AND (OLD.blanked_at IS NOT NULL OR NEW.blanked_at IS NULL) THEN
    RAISE EXCEPTION '적은 글(%)은 고칠 수 없습니다. 한 번 지우는 것만 됩니다.', OLD.id;
  END IF;
  IF NEW.topic_id IS DISTINCT FROM OLD.topic_id THEN
    IF OLD.topic_id IS NOT NULL AND NEW.topic_id IS NOT NULL THEN
      RAISE EXCEPTION '글(%)은 이미 묶음에 있습니다. 먼저 빼야 합니다.', OLD.id;
    END IF;
    IF EXISTS (SELECT 1 FROM feedback_topics WHERE id IN (OLD.topic_id, NEW.topic_id) AND status <> 'open') THEN
      RAISE EXCEPTION '끝낸 묶음에는 글(%)을 넣거나 뺄 수 없습니다.', OLD.id;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER feedbacks_guard BEFORE UPDATE ON feedbacks FOR EACH ROW EXECUTE FUNCTION feedback_guard();
CREATE TRIGGER feedbacks_no_delete BEFORE DELETE OR TRUNCATE ON feedbacks
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();

-- 알림은 결재 문서, 자주 묻는 답, 묶음 가운데 하나를 가리킨다. 묶음은 한 번만 끝나므로 한 사람에게 하나다.
ALTER TABLE notifications
  ADD COLUMN topic_id bigint NULL REFERENCES feedback_topics(id),
  DROP CONSTRAINT notifications_kind_check,
  ADD CONSTRAINT notifications_kind_check CHECK (kind IN ('turn','approved','rejected','handed','faq','feedback')),
  DROP CONSTRAINT notifications_target_check,
  ADD CONSTRAINT notifications_target_check CHECK (num_nonnulls(doc_id, faq_id, topic_id) = 1
    AND (kind = 'faq') = (faq_id IS NOT NULL) AND (kind = 'feedback') = (topic_id IS NOT NULL));
CREATE UNIQUE INDEX notifications_topic_once ON notifications(user_id, topic_id) WHERE topic_id IS NOT NULL;
