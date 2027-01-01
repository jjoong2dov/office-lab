-- 97편: 자주 묻는 답. 쓰는 일은 src/faqs.js 가 한다.
-- 지금 답이 어느 차수인지, 다시 확인할 때가 됐는지는 저장하지 않는다. 볼 때마다 날짜로 정한다.

CREATE TABLE faqs (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  question      text NOT NULL CHECK (char_length(question) BETWEEN 1 AND 100 AND question ~ '\S'),
  owner_id      bigint NOT NULL REFERENCES users(id),
  status        text NOT NULL DEFAULT 'live' CHECK (status IN ('live', 'retired')),
  retire_reason text NULL CHECK (char_length(retire_reason) BETWEEN 1 AND 200 AND retire_reason ~ '\S'),
  rev           int NOT NULL DEFAULT 1 CHECK (rev > 0),
  created_by    bigint NOT NULL REFERENCES users(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  submit_key    uuid NOT NULL UNIQUE,
  CONSTRAINT faqs_retired_check CHECK ((status = 'retired') = (retire_reason IS NOT NULL))
);
CREATE INDEX faqs_owner_idx ON faqs(owner_id) WHERE status = 'live';

-- 질문과 만든 사람은 바뀌지 않고, 내린 것은 아무것도 바뀌지 않는다.
CREATE FUNCTION faq_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status = 'retired' THEN
    RAISE EXCEPTION '내린 답(%)은 바꿀 수 없습니다.', OLD.id;
  END IF;
  IF (NEW.id, NEW.question, NEW.created_by, NEW.created_at, NEW.submit_key) IS DISTINCT FROM (OLD.id, OLD.question, OLD.created_by, OLD.created_at, OLD.submit_key) THEN
    RAISE EXCEPTION '질문(%)과 만든 사람은 고칠 수 없습니다.', OLD.id;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER faqs_guard BEFORE UPDATE ON faqs FOR EACH ROW EXECUTE FUNCTION faq_guard();
CREATE TRIGGER faqs_no_delete BEFORE DELETE OR TRUNCATE ON faqs FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();

-- 답. 고치면 차수가 하나 오른 줄이 더해진다. from_on 부터 이 답이고, created_on 은 적은 날(한국 날짜)이다.
CREATE TABLE faq_versions (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  faq_id          bigint NOT NULL REFERENCES faqs(id),
  version         int NOT NULL CHECK (version > 0),
  body            text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 2000 AND body ~ '\S'),
  from_on         date NOT NULL,
  basis           text NOT NULL CHECK (char_length(basis) BETWEEN 1 AND 100 AND basis ~ '\S'),
  actor_id        bigint NOT NULL REFERENCES users(id),
  created_on      date NOT NULL,
  withdrawn_at    timestamptz NULL,
  withdraw_reason text NULL CHECK (char_length(withdraw_reason) BETWEEN 1 AND 200 AND withdraw_reason ~ '\S'),
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (faq_id, version),
  CONSTRAINT faq_versions_withdrawn_check CHECK ((withdrawn_at IS NULL) = (withdraw_reason IS NULL))
);

-- 바뀌는 것은 아직 안 온 답을 거두는 것뿐이고 한 번만이다.
CREATE FUNCTION faq_version_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.withdrawn_at IS NOT NULL OR NEW.withdrawn_at IS NULL OR OLD.from_on <= (clock_timestamp() AT TIME ZONE 'Asia/Seoul')::date
     OR (NEW.id, NEW.faq_id, NEW.version, NEW.body, NEW.from_on, NEW.basis, NEW.actor_id, NEW.created_on, NEW.created_at)
        IS DISTINCT FROM (OLD.id, OLD.faq_id, OLD.version, OLD.body, OLD.from_on, OLD.basis, OLD.actor_id, OLD.created_on, OLD.created_at) THEN
    RAISE EXCEPTION '적은 답(%의 %차)은 고칠 수 없습니다. 아직 안 온 답을 거두는 것만 됩니다.', OLD.faq_id, OLD.version;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER faq_versions_guard BEFORE UPDATE ON faq_versions FOR EACH ROW EXECUTE FUNCTION faq_version_guard();
CREATE TRIGGER faq_versions_no_delete BEFORE DELETE OR TRUNCATE ON faq_versions FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();

-- 답은 그대로인데 아직 맞는지 다시 본 것. 추가만 된다.
CREATE TABLE faq_checks (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  faq_id     bigint NOT NULL,
  version    int NOT NULL,
  basis      text NOT NULL CHECK (char_length(basis) BETWEEN 1 AND 100 AND basis ~ '\S'),
  checked_on date NOT NULL,
  actor_id   bigint NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (faq_id, version) REFERENCES faq_versions(faq_id, version)
);
CREATE INDEX faq_checks_version_idx ON faq_checks(faq_id, version, checked_on DESC, id DESC);
CREATE TRIGGER faq_checks_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON faq_checks
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();

-- '다른 것 같아요' 로 남긴 말. 한 사람이 한 질문에 처리 안 된 것은 하나다.
CREATE TABLE faq_doubts (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  faq_id     bigint NOT NULL REFERENCES faqs(id),
  body       text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 200 AND body ~ '\S'),
  actor_id   bigint NOT NULL REFERENCES users(id),
  settled_at timestamptz NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX faq_doubts_one_open ON faq_doubts(faq_id, actor_id) WHERE settled_at IS NULL;

-- 알림함(23편)은 결재 문서만 가리켰다. 맡은 사람이 된 것도 알리도록 질문을 가리키는 칸을 더한다. 둘 가운데 하나만 있다.
-- 같은 사람이 넘겼다가 다시 맡을 수 있으므로 'faq' 는 한 번으로 묶지 않는다 (UNIQUE 의 doc_id 가 NULL 이라 걸리지 않는다).
ALTER TABLE notifications
  ALTER COLUMN doc_id DROP NOT NULL,
  ADD COLUMN faq_id bigint NULL REFERENCES faqs(id),
  DROP CONSTRAINT notifications_kind_check,
  ADD CONSTRAINT notifications_kind_check CHECK (kind IN ('turn','approved','rejected','handed','faq')),
  ADD CONSTRAINT notifications_target_check CHECK (num_nonnulls(doc_id, faq_id) = 1 AND (kind = 'faq') = (faq_id IS NOT NULL));
