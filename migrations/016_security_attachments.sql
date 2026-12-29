-- 16편: 보안 문서와 결재 첨부.
-- 누가 제목·본문·첨부를 보는지는 src/policy.js 의 표가 정한다. 여기서는 올린 뒤 바뀌면 안 되는 것과 보안 문서의 참조자를 막는다.
ALTER TABLE approval_docs
  ADD COLUMN security_level text NOT NULL DEFAULT 'normal' CHECK (security_level IN ('normal','confidential'));

-- 9편의 트리거 함수(13편에서 고친 것)에 security_level 변경 금지를 더한다.
CREATE OR REPLACE FUNCTION approval_docs_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status <> 'in_progress' THEN
    RAISE EXCEPTION '끝난 결재 문서(%)는 바꿀 수 없습니다.', OLD.id;
  END IF;
  IF NEW.title IS DISTINCT FROM OLD.title OR NEW.body IS DISTINCT FROM OLD.body
     OR NEW.security_level IS DISTINCT FROM OLD.security_level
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

-- 보안 문서에는 참조자를 넣지 못한다. 등급이 바뀌지 않으므로 넣을 때만 보면 된다 (UPDATE 는 14편의 트리거가 막는다).
CREATE FUNCTION approval_cc_not_confidential() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM approval_docs WHERE id = NEW.doc_id AND security_level = 'confidential') THEN
    RAISE EXCEPTION '보안 문서(%)에는 참조자를 넣을 수 없습니다.', NEW.doc_id;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER approval_cc_not_confidential BEFORE INSERT ON approval_cc
  FOR EACH ROW EXECUTE FUNCTION approval_cc_not_confidential();

-- 결재 문서의 첨부. 파일은 5편의 파일 폴더에 storage_key(UUID)를 이름으로 둔다.
CREATE TABLE approval_attachments (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  doc_id        bigint NOT NULL REFERENCES approval_docs(id),
  storage_key   uuid NOT NULL UNIQUE,
  original_name text NOT NULL CHECK (char_length(original_name) BETWEEN 1 AND 255),
  size_bytes    bigint NOT NULL CHECK (size_bytes >= 0),
  content_type  text NOT NULL,
  uploaded_by   bigint NOT NULL REFERENCES users(id),
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX approval_attachments_doc_idx ON approval_attachments(doc_id, id);

CREATE FUNCTION approval_attachments_frozen() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '결재 첨부는 붙인 뒤 바꾸거나 지울 수 없습니다.';
END;
$$;
CREATE TRIGGER approval_attachments_frozen BEFORE UPDATE OR DELETE ON approval_attachments
  FOR EACH STATEMENT EXECUTE FUNCTION approval_attachments_frozen();
