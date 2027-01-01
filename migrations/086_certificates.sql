-- 86편: 재직증명서. 쓰는 일은 src/certificates.js 가 한다.
-- 인터넷으로 확인되는 기간이 지났는지는 저장하지 않는다. 볼 때마다 정한다. 며칠인지도 여기에 적지 않는다.

-- 낸 해마다 마지막으로 쓴 순번. 접수번호(76편)와 같은 방법이다.
CREATE TABLE certificate_counters (
  year    int PRIMARY KEY,
  last_no int NOT NULL CHECK (last_no >= 1)
);

CREATE TABLE certificates (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id    bigint NOT NULL REFERENCES users(id),
  items      text[] NOT NULL CHECK (items <@ ARRAY['department', 'title', 'hired'] AND array_position(items, NULL) IS NULL),   -- 본인이 고른 것. 비어 있어도 된다
  status     text NOT NULL DEFAULT 'asked' CHECK (status IN ('asked', 'issued', 'revoked', 'withdrawn', 'refused')),
  cert_no    text NULL UNIQUE CHECK (cert_no ~ '^C-[0-9]{4}-[0-9]{4,}$'),
  code       text NULL CHECK (code ~ '^[A-HJKMNP-Z2-9]{8}$'),   -- 헷갈리는 0 O 1 I L 은 없다
  snapshot   jsonb NULL,         -- 내준 때의 { name, department, title, hired }. 고르지 않은 것도 있지만 증명서에는 적지 않는다
  issued_on  date NULL,          -- 한국 날짜
  issued_by  bigint NULL REFERENCES users(id),
  revoked_at timestamptz NULL,
  reason     text NULL CHECK (char_length(reason) BETWEEN 1 AND 200 AND reason ~ '\S'),   -- 돌려보내거나 취소한 까닭
  rev        int NOT NULL DEFAULT 1 CHECK (rev > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  submit_key uuid NOT NULL UNIQUE,
  CONSTRAINT certificates_issued_check CHECK (num_nonnulls(cert_no, code, snapshot, issued_on, issued_by) = CASE WHEN status IN ('issued', 'revoked') THEN 5 ELSE 0 END),
  CONSTRAINT certificates_other_check CHECK (issued_by <> user_id),
  CONSTRAINT certificates_revoked_when_check CHECK ((status = 'revoked') = (revoked_at IS NOT NULL)),
  CONSTRAINT certificates_reason_when_check CHECK ((status IN ('revoked', 'refused')) = (reason IS NOT NULL))
);
CREATE UNIQUE INDEX certificates_one_asked_idx ON certificates(user_id) WHERE status = 'asked';   -- 신청은 한 사람에 한 번에 하나
CREATE INDEX certificates_user_idx ON certificates(user_id);

-- 누가 무엇을 신청했는지는 바뀌지 않는다. 한 번 내준 것의 내용은 취소한 뒤에도 바뀌지 않는다. 상태는 정한 길로만 간다.
CREATE FUNCTION certificate_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.id, NEW.user_id, NEW.items, NEW.created_at, NEW.submit_key)
     IS DISTINCT FROM (OLD.id, OLD.user_id, OLD.items, OLD.created_at, OLD.submit_key) THEN
    RAISE EXCEPTION '증명서(%)의 신청한 사람과 항목은 바꿀 수 없습니다.', OLD.id;
  END IF;
  IF OLD.status IN ('issued', 'revoked') AND (NEW.cert_no, NEW.code, NEW.snapshot, NEW.issued_on, NEW.issued_by)
     IS DISTINCT FROM (OLD.cert_no, OLD.code, OLD.snapshot, OLD.issued_on, OLD.issued_by) THEN
    RAISE EXCEPTION '이미 낸 증명서(%)의 내용은 바꿀 수 없습니다.', OLD.id;
  END IF;
  IF NEW.status <> OLD.status AND (OLD.status, NEW.status) NOT IN (('asked', 'issued'), ('asked', 'withdrawn'), ('asked', 'refused'), ('issued', 'revoked')) THEN
    RAISE EXCEPTION '증명서(%)는 % 에서 % 로 바꿀 수 없습니다.', OLD.id, OLD.status, NEW.status;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER certificates_guard BEFORE UPDATE ON certificates FOR EACH ROW EXECUTE FUNCTION certificate_guard();

CREATE FUNCTION certificate_delete_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status IN ('issued', 'revoked') THEN
    RAISE EXCEPTION '이미 낸 증명서(%)는 지울 수 없습니다.', OLD.id;
  END IF;
  RETURN OLD;
END;
$$;
CREATE TRIGGER certificates_delete_guard BEFORE DELETE ON certificates FOR EACH ROW EXECUTE FUNCTION certificate_delete_guard();
CREATE TRIGGER certificates_no_truncate BEFORE TRUNCATE ON certificates FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();

-- 확인 화면에서 틀린 것만. 하루가 지나면 지운다. 무엇을 넣었는지는 두지 않는다. 백업에는 행을 넣지 않는다 (scripts/backup-common.js).
CREATE TABLE certificate_tries (
  ip       text NOT NULL,
  tried_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX certificate_tries_ip_idx ON certificate_tries(ip, tried_at);
CREATE INDEX certificate_tries_old_idx ON certificate_tries(tried_at);
