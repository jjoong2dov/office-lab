-- 9편: 결재. 문서(approval_docs) 하나에 결재 단계(approval_steps)가 1~5개, 한 단계에 한 사람이다.
-- 앞 단계가 승인해야 다음 단계 차례가 된다. 지금 차례는 문서의 current_step 이 가리킨다.
--   문서: in_progress → approved / rejected / withdrawn. 끝난 문서는 다시 바뀌지 않는다.
--   단계: waiting → approved / rejected / skipped(앞에서 반려됐거나 회수되어 처리하지 않음).
-- 올린 사람과 결재자의 소속·직급은 올린 당시 값을 남긴다 (2편의 글과 같은 이유).
CREATE TABLE approval_docs (
  id                        bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  requester_id              bigint NOT NULL REFERENCES users(id),
  requester_department_id   bigint NOT NULL REFERENCES departments(id),
  requester_department_name text NOT NULL,
  requester_title           text NOT NULL,
  title                     text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 200),
  body                      text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 20000),
  status                    text NOT NULL DEFAULT 'in_progress' CHECK (status IN ('in_progress','approved','rejected','withdrawn')),
  current_step              int NULL,
  created_at                timestamptz NOT NULL DEFAULT now(),
  closed_at                 timestamptz NULL,
  -- 진행 중일 때만 지금 차례가 있고, 끝났을 때만 끝난 시각이 있다.
  CONSTRAINT approval_docs_current_step_check CHECK ((status = 'in_progress') = (current_step IS NOT NULL)),
  CONSTRAINT approval_docs_closed_check CHECK ((status = 'in_progress') = (closed_at IS NULL))
);
CREATE INDEX approval_docs_requester_idx ON approval_docs(requester_id, created_at DESC);

CREATE TABLE approval_steps (
  doc_id                   bigint NOT NULL REFERENCES approval_docs(id),
  step_no                  int NOT NULL CHECK (step_no BETWEEN 1 AND 5),
  approver_id              bigint NOT NULL REFERENCES users(id),
  approver_department_id   bigint NOT NULL REFERENCES departments(id),
  approver_department_name text NOT NULL,
  approver_title           text NOT NULL,
  status                   text NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting','approved','rejected','skipped')),
  note                     text NULL CHECK (note IS NULL OR char_length(note) BETWEEN 1 AND 1000),
  acted_at                 timestamptz NULL,
  PRIMARY KEY (doc_id, step_no),
  UNIQUE (doc_id, approver_id),
  -- 반려에는 의견이 꼭 있다.
  CONSTRAINT approval_steps_reject_note_check CHECK (status <> 'rejected' OR note IS NOT NULL),
  -- 처리 시각은 사람이 승인·반려한 단계에만 있다.
  CONSTRAINT approval_steps_acted_check CHECK ((status IN ('approved','rejected')) = (acted_at IS NOT NULL))
);
CREATE INDEX approval_steps_approver_idx ON approval_steps(approver_id, doc_id);

-- 끝난 문서는 바뀌지 않고, 내용과 올린 사람은 올린 뒤 바뀌지 않는다. 앱 밖에서 고쳐도 DB 가 막는다.
CREATE FUNCTION approval_docs_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status <> 'in_progress' THEN
    RAISE EXCEPTION '끝난 결재 문서(%)는 바꿀 수 없습니다.', OLD.id;
  END IF;
  IF NEW.title IS DISTINCT FROM OLD.title OR NEW.body IS DISTINCT FROM OLD.body
     OR NEW.requester_id IS DISTINCT FROM OLD.requester_id
     OR NEW.requester_department_id IS DISTINCT FROM OLD.requester_department_id
     OR NEW.requester_department_name IS DISTINCT FROM OLD.requester_department_name
     OR NEW.requester_title IS DISTINCT FROM OLD.requester_title
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION '결재 문서(%)의 내용은 올린 뒤 바꿀 수 없습니다.', OLD.id;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER approval_docs_guard BEFORE UPDATE ON approval_docs FOR EACH ROW EXECUTE FUNCTION approval_docs_guard();

-- 처리된 단계는 바뀌지 않고, 결재선(누가 몇 번째인지)과 당시 소속은 올린 뒤 바뀌지 않는다.
CREATE FUNCTION approval_steps_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status <> 'waiting' THEN
    RAISE EXCEPTION '처리된 결재 단계(문서 %, %단계)는 바꿀 수 없습니다.', OLD.doc_id, OLD.step_no;
  END IF;
  IF NEW.doc_id IS DISTINCT FROM OLD.doc_id OR NEW.step_no IS DISTINCT FROM OLD.step_no
     OR NEW.approver_id IS DISTINCT FROM OLD.approver_id
     OR NEW.approver_department_id IS DISTINCT FROM OLD.approver_department_id
     OR NEW.approver_department_name IS DISTINCT FROM OLD.approver_department_name
     OR NEW.approver_title IS DISTINCT FROM OLD.approver_title THEN
    RAISE EXCEPTION '결재선(문서 %, %단계)은 올린 뒤 바꿀 수 없습니다.', OLD.doc_id, OLD.step_no;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER approval_steps_guard BEFORE UPDATE ON approval_steps FOR EACH ROW EXECUTE FUNCTION approval_steps_guard();

-- 결재 문서와 단계는 지우지 않는다.
CREATE FUNCTION approvals_no_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '결재 문서와 단계(%)는 지울 수 없습니다.', TG_TABLE_NAME;
END;
$$;
CREATE TRIGGER approval_docs_no_delete BEFORE DELETE ON approval_docs FOR EACH STATEMENT EXECUTE FUNCTION approvals_no_delete();
CREATE TRIGGER approval_steps_no_delete BEFORE DELETE ON approval_steps FOR EACH STATEMENT EXECUTE FUNCTION approvals_no_delete();
