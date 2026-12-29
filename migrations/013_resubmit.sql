-- 13편: 다시 올리기와 올리기 키.
--   previous_doc_id: 반려·회수된 문서를 고쳐 다시 올린 문서면, 그 원래 문서. 한 문서를 이어서 올린 문서는 하나뿐이다.
--   submit_key:      쓰기 화면마다 서버가 만든 값. 같은 사람이 같은 키로 두 번 올릴 수 없다.
ALTER TABLE approval_docs
  ADD COLUMN previous_doc_id bigint NULL REFERENCES approval_docs(id),
  ADD COLUMN submit_key      uuid;

-- 끝난 문서는 트리거가 고치지 못하게 막으므로, 이미 있는 문서를 채우는 동안만 끈다.
ALTER TABLE approval_docs DISABLE TRIGGER approval_docs_guard;
UPDATE approval_docs SET submit_key = gen_random_uuid();
ALTER TABLE approval_docs ENABLE TRIGGER approval_docs_guard;

-- 기본값은 두지 않는다. 키를 빠뜨린 저장이 소리 없이 새 문서가 되지 않게 한다.
ALTER TABLE approval_docs ALTER COLUMN submit_key SET NOT NULL;
-- approval_docs_previous_doc_key 라는 이름은 src/routes/approvals.js 가 쓴다 (이 제약에 걸렸으면 409 로 답한다).
ALTER TABLE approval_docs
  ADD CONSTRAINT approval_docs_previous_doc_key UNIQUE (previous_doc_id),
  ADD CONSTRAINT approval_docs_submit_key_key   UNIQUE (requester_id, submit_key),
  ADD CONSTRAINT approval_docs_previous_self_check CHECK (previous_doc_id <> id);

-- 9편의 트리거 함수에 previous_doc_id, submit_key 변경 금지를 더한다.
CREATE OR REPLACE FUNCTION approval_docs_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status <> 'in_progress' THEN
    RAISE EXCEPTION '끝난 결재 문서(%)는 바꿀 수 없습니다.', OLD.id;
  END IF;
  IF NEW.title IS DISTINCT FROM OLD.title OR NEW.body IS DISTINCT FROM OLD.body
     OR NEW.form_id IS DISTINCT FROM OLD.form_id
     OR NEW.form_version_id IS DISTINCT FROM OLD.form_version_id
     OR NEW.field_values IS DISTINCT FROM OLD.field_values
     OR NEW.previous_doc_id IS DISTINCT FROM OLD.previous_doc_id
     OR NEW.submit_key IS DISTINCT FROM OLD.submit_key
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
