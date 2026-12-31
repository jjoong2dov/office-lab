-- 73편: 교육 신청과 대기. 쓰는 일은 src/courses.js 가 한다.
-- 대기 순번은 저장하지 않는다. 신청의 id 순서로 볼 때마다 센다.

CREATE TABLE courses (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name          text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 100),
  held_on       date NOT NULL,
  place         text NOT NULL CHECK (char_length(place) BETWEEN 1 AND 60),
  seats         int NOT NULL CHECK (seats BETWEEN 1 AND 200),
  wait_max      int NOT NULL CHECK (wait_max BETWEEN 0 AND 50),
  closes_on     date NOT NULL,   -- 이날까지 신청을 받는다
  info          text NOT NULL DEFAULT '' CHECK (char_length(info) <= 2000),
  owner_id      bigint NOT NULL REFERENCES users(id),
  cancelled_at  timestamptz NULL,
  cancel_reason text NULL CHECK (char_length(cancel_reason) BETWEEN 1 AND 200),
  rev           int NOT NULL DEFAULT 1 CHECK (rev > 0),   -- 담당이 바꿀 때만 오른다. 신청과 취소로는 오르지 않는다
  created_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT courses_days_check CHECK (closes_on <= held_on),
  CONSTRAINT courses_cancelled_check CHECK ((cancelled_at IS NULL) = (cancel_reason IS NULL))
);
CREATE INDEX courses_held_on_idx ON courses(held_on);
CREATE TRIGGER courses_no_delete BEFORE DELETE OR TRUNCATE ON courses
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();

-- 신청. 다시 신청하면 새 줄이라 맨 뒤가 된다. promoted_at 은 대기에서 확정된 때이고, 처음부터 확정이었으면 비어 있다.
-- seen_at 은 알릴 것(대기에서 확정됨, 교육이 취소됨)을 본인이 본 마지막 때다.
CREATE TABLE course_signups (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  course_id    bigint NOT NULL REFERENCES courses(id),
  user_id      bigint NOT NULL REFERENCES users(id),
  status       text NOT NULL CHECK (status IN ('in', 'waiting', 'cancelled')),
  created_at   timestamptz NOT NULL DEFAULT now(),
  promoted_at  timestamptz NULL,
  seen_at      timestamptz NULL,
  cancelled_at timestamptz NULL,
  CONSTRAINT course_signups_cancelled_check CHECK ((status = 'cancelled') = (cancelled_at IS NOT NULL)),
  CONSTRAINT course_signups_promoted_check CHECK (status <> 'waiting' OR promoted_at IS NULL)
);
CREATE UNIQUE INDEX course_signups_active_key ON course_signups(course_id, user_id) WHERE status <> 'cancelled';
CREATE INDEX course_signups_course_idx ON course_signups(course_id, id);
CREATE INDEX course_signups_user_idx ON course_signups(user_id) WHERE status <> 'cancelled';
CREATE TRIGGER course_signups_no_delete BEFORE DELETE OR TRUNCATE ON course_signups
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();

-- 이력. promote 는 저절로 된 일이라 actor_id 가 비어 있고, cause_id 가 그 까닭이 된 취소(cancel)나 정원 늘리기(seats)를 가리킨다.
CREATE TABLE course_events (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  course_id  bigint NOT NULL REFERENCES courses(id),
  signup_id  bigint NULL REFERENCES course_signups(id),
  kind       text NOT NULL CHECK (kind IN ('signup', 'cancel', 'promote', 'seats', 'off')),
  actor_id   bigint NULL REFERENCES users(id),
  cause_id   bigint NULL REFERENCES course_events(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT course_events_signup_check CHECK ((kind IN ('signup', 'cancel', 'promote')) = (signup_id IS NOT NULL)),
  CONSTRAINT course_events_cause_check CHECK ((kind = 'promote') = (cause_id IS NOT NULL)),
  CONSTRAINT course_events_actor_check CHECK (kind <> 'promote' OR actor_id IS NULL)
);
CREATE INDEX course_events_course_idx ON course_events(course_id, id);
CREATE TRIGGER course_events_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON course_events
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();
