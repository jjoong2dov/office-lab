-- 88편: 회사 도장. 허락받은 서류와 실제로 찍은 것을 따로 적는다. 쓰는 일은 src/stamps.js 가 한다.
-- 허락과 다른지, 찍기로 한 날이 지났는지는 저장하지 않는다. 볼 때마다 정한다. 도장 그림과 서류 파일은 두지 않는다.

-- 연도마다 마지막으로 쓴 순번. 접수번호(76편)와 같은 방법이다.
CREATE TABLE stamp_counters (
  year    int PRIMARY KEY,
  last_no int NOT NULL CHECK (last_no >= 1)
);

CREATE TABLE stamp_requests (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  stamp_no      text NOT NULL UNIQUE CHECK (stamp_no ~ '^S-[0-9]{4}-[0-9]{4,}$'),
  doc_title     text NOT NULL CHECK (char_length(doc_title) BETWEEN 1 AND 80),
  version_label text NOT NULL CHECK (char_length(version_label) BETWEEN 1 AND 20),   -- 서류가 몇 번째 것인지. 예: 3차 수정본
  receiver      text NOT NULL CHECK (char_length(receiver) BETWEEN 1 AND 60),
  copies        int NOT NULL CHECK (copies BETWEEN 1 AND 20),      -- 찍겠다고 한 부수
  stamp_on      date NOT NULL,                                     -- 찍기로 한 날
  department_id bigint NOT NULL REFERENCES departments(id),        -- 신청한 때의 부서
  status        text NOT NULL DEFAULT 'asked' CHECK (status IN ('asked', 'ready', 'used', 'refused', 'cancelled')),
  checked_by    bigint NULL REFERENCES users(id),
  checked_at    timestamptz NULL,
  used_copies   int NULL CHECK (used_copies BETWEEN 1 AND 50),     -- 실제로 찍었다고 적은 부수. 바로잡으면 새 수다
  used_on       date NULL,
  used_by       bigint NULL REFERENCES users(id),                  -- '찍었음' 을 적은 사람. 찍은 사람과 다를 수 있다
  used_reason   text NULL CHECK (char_length(used_reason) BETWEEN 1 AND 200),   -- 지금 부수를 적을 때의 까닭
  counted_by    bigint NULL REFERENCES users(id),                  -- 마지막으로 부수를 적은 사람 ('찍었음' 이나 '바로잡음')
  reviewed_by   bigint NULL REFERENCES users(id),
  reviewed_at   timestamptz NULL,
  rev           int NOT NULL DEFAULT 1 CHECK (rev > 0),
  created_by    bigint NOT NULL REFERENCES users(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  submit_key    uuid NOT NULL UNIQUE,
  CONSTRAINT stamp_requests_checked_check CHECK (num_nulls(checked_by, checked_at) IN (0, 2) AND (status NOT IN ('ready', 'used') OR checked_by IS NOT NULL)),
  CONSTRAINT stamp_requests_check_other_check CHECK (checked_by <> created_by),
  CONSTRAINT stamp_requests_used_check CHECK (num_nonnulls(used_copies, used_on, used_by, counted_by) = CASE WHEN status = 'used' THEN 4 ELSE 0 END),
  CONSTRAINT stamp_requests_reason_check CHECK (CASE WHEN status = 'used' THEN used_copies = copies OR used_reason IS NOT NULL ELSE used_reason IS NULL END),
  CONSTRAINT stamp_requests_reviewed_check CHECK (num_nulls(reviewed_by, reviewed_at) IN (0, 2) AND (reviewed_by IS NULL OR (status = 'used' AND used_copies <> copies))),
  CONSTRAINT stamp_requests_review_other_check CHECK (reviewed_by <> counted_by)
);
CREATE INDEX stamp_requests_owner_idx ON stamp_requests(created_by, id);
CREATE INDEX stamp_requests_department_idx ON stamp_requests(department_id, id);
CREATE INDEX stamp_requests_open_idx ON stamp_requests(status) WHERE status IN ('asked', 'ready');
CREATE INDEX stamp_requests_diff_idx ON stamp_requests(id) WHERE status = 'used' AND used_copies <> copies AND reviewed_by IS NULL;

-- 상태는 정한 길로만 간다. 서류가 바뀌면 앞의 확인을 쓰지 못한다. 끝난 것의 서류는 바뀌지 않는다.
CREATE FUNCTION stamp_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.id, NEW.stamp_no, NEW.department_id, NEW.created_by, NEW.created_at, NEW.submit_key)
     IS DISTINCT FROM (OLD.id, OLD.stamp_no, OLD.department_id, OLD.created_by, OLD.created_at, OLD.submit_key) THEN
    RAISE EXCEPTION '도장 신청(%)의 번호, 신청한 사람과 부서는 바꿀 수 없습니다.', OLD.id;
  END IF;
  IF NEW.status <> OLD.status AND (OLD.status, NEW.status) NOT IN
     (('asked', 'ready'), ('asked', 'refused'), ('asked', 'cancelled'), ('ready', 'used'), ('ready', 'cancelled'), ('ready', 'asked')) THEN
    RAISE EXCEPTION '도장 신청(%)은 % 에서 % 로 바꿀 수 없습니다.', OLD.id, OLD.status, NEW.status;
  END IF;
  IF (NEW.doc_title, NEW.version_label, NEW.receiver, NEW.copies) IS DISTINCT FROM (OLD.doc_title, OLD.version_label, OLD.receiver, OLD.copies)
     AND NOT (OLD.status IN ('asked', 'ready') AND NEW.status = 'asked' AND NEW.checked_by IS NULL) THEN
    RAISE EXCEPTION '도장 신청(%)의 서류가 바뀌면 다시 확인받아야 합니다.', OLD.id;
  END IF;
  IF NEW.stamp_on <> OLD.stamp_on AND OLD.status NOT IN ('asked', 'ready') THEN
    RAISE EXCEPTION '이미 끝난 도장 신청(%)의 찍을 날은 바꿀 수 없습니다.', OLD.id;
  END IF;
  IF OLD.status = 'used' AND (NEW.used_on, NEW.used_by, NEW.checked_by, NEW.checked_at)
     IS DISTINCT FROM (OLD.used_on, OLD.used_by, OLD.checked_by, OLD.checked_at) THEN
    RAISE EXCEPTION '도장 신청(%)에 적은 찍은 날과 적은 사람, 확인은 바꿀 수 없습니다.', OLD.id;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER stamp_requests_guard BEFORE UPDATE ON stamp_requests FOR EACH ROW EXECUTE FUNCTION stamp_guard();
CREATE TRIGGER stamp_requests_no_delete BEFORE DELETE OR TRUNCATE ON stamp_requests
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();

-- 이력. 추가만 된다.
-- copies: ask 와 change 는 그때 신청한 부수, use 와 fix 는 그때 적은 실제 부수.
-- note: refuse, use, fix 는 까닭. change 는 찍을 날을 바꿨을 때 '앞 날 → 새 날'.
CREATE TABLE stamp_events (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  request_id    bigint NOT NULL REFERENCES stamp_requests(id),
  kind          text NOT NULL CHECK (kind IN ('ask', 'change', 'check', 'refuse', 'cancel', 'use', 'fix', 'review')),
  copies        int NULL CHECK (copies BETWEEN 1 AND 50),
  note          text NULL CHECK (char_length(note) BETWEEN 1 AND 200),
  doc_title     text NULL,
  version_label text NULL,
  receiver      text NULL,
  actor_id      bigint NOT NULL REFERENCES users(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT stamp_events_doc_check CHECK (num_nonnulls(doc_title, version_label, receiver) = CASE WHEN kind IN ('ask', 'change') THEN 3 ELSE 0 END),
  CONSTRAINT stamp_events_copies_kind_check CHECK ((kind IN ('ask', 'change', 'use', 'fix')) = (copies IS NOT NULL)),
  CONSTRAINT stamp_events_note_kind_check CHECK (kind NOT IN ('refuse', 'fix') OR note IS NOT NULL)
);
CREATE INDEX stamp_events_request_idx ON stamp_events(request_id, id);
CREATE TRIGGER stamp_events_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON stamp_events
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();
