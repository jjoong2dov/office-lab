-- 18편: 휴가 신청과 취소를 결재와 잇는다.
--   leave_requests: pending(올림) → approved(승인) / released(반려·회수), approved → cancelled(취소 요청이 승인됨)
--   leave_cancels:  pending → approved / released. 승인될 때까지 휴가는 계속 사용한 것이다.

-- 양식 코드에 밑줄을 받는다 (LEAVE_CANCEL). 문서번호의 앞부분이 되므로 여전히 대문자로 시작하고 끝난다.
ALTER TABLE approval_forms DROP CONSTRAINT approval_forms_code_check;
ALTER TABLE approval_forms ADD CONSTRAINT approval_forms_code_check CHECK (code ~ '^[A-Z][A-Z_]{0,18}[A-Z]$');

-- 회사 쉬는 날. 토·일은 넣지 않아도 세지 않는다.
CREATE TABLE company_holidays (
  on_day date PRIMARY KEY,
  name   text NOT NULL CHECK (name ~ '\S')
);

CREATE TABLE leave_requests (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  doc_id     bigint NOT NULL UNIQUE REFERENCES approval_docs(id),
  user_id    bigint NOT NULL REFERENCES users(id),
  start_on   date NOT NULL,
  last_on    date NOT NULL,
  days       numeric(4,1) NOT NULL CHECK (days > 0),
  status     text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'released', 'cancelled')),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT leave_requests_period_check CHECK (last_on >= start_on)
);
CREATE INDEX leave_requests_user_idx ON leave_requests(user_id, start_on);

CREATE TABLE leave_cancels (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  doc_id     bigint NOT NULL UNIQUE REFERENCES approval_docs(id),
  request_id bigint NOT NULL REFERENCES leave_requests(id),
  status     text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'released')),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX leave_cancels_one_pending ON leave_cancels(request_id) WHERE status = 'pending';

-- 기록이 어느 신청에서 나왔는지와, 취소로 돌아온 기록(양수).
ALTER TABLE leave_entries ADD COLUMN request_id bigint NULL REFERENCES leave_requests(id);
ALTER TABLE leave_entries DROP CONSTRAINT leave_entries_kind_check;
ALTER TABLE leave_entries ADD CONSTRAINT leave_entries_kind_check CHECK (kind IN ('use', 'adjust', 'cancel'));
ALTER TABLE leave_entries DROP CONSTRAINT leave_entries_sign_check;
ALTER TABLE leave_entries ADD CONSTRAINT leave_entries_sign_check
  CHECK (CASE kind WHEN 'use' THEN days < 0 WHEN 'cancel' THEN days > 0 ELSE days <> 0 END);
ALTER TABLE leave_entries ADD CONSTRAINT leave_entries_cancel_request_check CHECK (kind <> 'cancel' OR request_id IS NOT NULL);
-- 한 신청의 같은 날을 두 번 빼거나 두 번 돌려주지 못한다.
CREATE UNIQUE INDEX leave_entries_request_day_key ON leave_entries(request_id, kind, on_day) WHERE request_id IS NOT NULL;

-- 앞 편의 DB 를 이어 쓸 때: 승인된 휴가 신청의 기간 안에 하루짜리 사용 줄이 있으면 그 신청에 잇는다.
-- 새로 만드는 DB 에서는 아직 줄이 없으므로 하는 일이 없고, scripts/seed.js 가 같은 일을 한다.
CREATE TEMP TABLE leave_link ON COMMIT DROP AS
  SELECT e.id AS entry_id, min(d.id) AS doc_id
    FROM leave_entries e
    JOIN approval_docs d ON d.requester_id = e.user_id AND d.status = 'approved'
    JOIN approval_forms f ON f.id = d.form_id AND f.code = 'LEAVE'
   WHERE e.kind = 'use' AND e.days = -1
     AND to_char(e.on_day, 'YYYY-MM-DD') BETWEEN d.field_values->>'start_on' AND d.field_values->>'last_on'
   GROUP BY e.id;
INSERT INTO leave_requests(doc_id, user_id, start_on, last_on, days, status)
  SELECT d.id, d.requester_id, (d.field_values->>'start_on')::date, (d.field_values->>'last_on')::date, count(*), 'approved'
    FROM leave_link l JOIN approval_docs d ON d.id = l.doc_id
   GROUP BY d.id ORDER BY d.id;
ALTER TABLE leave_entries DISABLE TRIGGER leave_entries_append_only;
UPDATE leave_entries e SET request_id = r.id
  FROM leave_link l JOIN leave_requests r ON r.doc_id = l.doc_id WHERE e.id = l.entry_id;
ALTER TABLE leave_entries ENABLE TRIGGER leave_entries_append_only;

-- 상태만, 정해진 방향으로만 바뀐다. 다른 칸은 바뀌지 않는다.
CREATE FUNCTION leave_status_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF to_jsonb(NEW) - 'status' IS DISTINCT FROM to_jsonb(OLD) - 'status' THEN
    RAISE EXCEPTION '휴가 신청과 취소(% %)의 내용은 올린 뒤 바꿀 수 없습니다.', TG_TABLE_NAME, OLD.id;
  END IF;
  IF NOT ((OLD.status = 'pending' AND NEW.status IN ('approved', 'released'))
          OR (TG_TABLE_NAME = 'leave_requests' AND OLD.status = 'approved' AND NEW.status = 'cancelled')) THEN
    RAISE EXCEPTION '휴가 신청과 취소(% %)의 상태는 % 에서 % 로 바꿀 수 없습니다.', TG_TABLE_NAME, OLD.id, OLD.status, NEW.status;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER leave_requests_guard BEFORE UPDATE ON leave_requests FOR EACH ROW EXECUTE FUNCTION leave_status_guard();
CREATE TRIGGER leave_cancels_guard BEFORE UPDATE ON leave_cancels FOR EACH ROW EXECUTE FUNCTION leave_status_guard();

CREATE FUNCTION leave_no_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '휴가 신청과 취소(%)는 지울 수 없습니다.', TG_TABLE_NAME;
END;
$$;
CREATE TRIGGER leave_requests_no_delete BEFORE DELETE OR TRUNCATE ON leave_requests
  FOR EACH STATEMENT EXECUTE FUNCTION leave_no_delete();
CREATE TRIGGER leave_cancels_no_delete BEFORE DELETE OR TRUNCATE ON leave_cancels
  FOR EACH STATEMENT EXECUTE FUNCTION leave_no_delete();
