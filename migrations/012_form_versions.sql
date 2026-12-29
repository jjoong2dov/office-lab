-- 12편: 결재 양식의 버전. 양식을 고치는 것은 고쳐 쓰기가 아니라 버전 추가다.
-- 문서는 올린 순간의 버전을 가리키고, 그 버전의 칸 정의로 검증되고 그려진다.

-- fields 는 칸 정의의 배열이다: { key, label, type, required, max_length }. 자세한 규칙은 src/approval-form.js 가 확인한다.
-- 양식의 "지금 버전"은 version 이 가장 큰 줄이다 (따로 표시해 두지 않는다).
CREATE TABLE approval_form_versions (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  form_id    bigint NOT NULL REFERENCES approval_forms(id),
  version    int NOT NULL CHECK (version >= 1),
  fields     jsonb NOT NULL,
  created_by bigint NULL REFERENCES users(id),   -- migration 이나 가상 데이터가 만든 버전은 비어 있다
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (form_id, version),
  UNIQUE (form_id, id),   -- 문서의 (form_id, form_version_id) 외래 키가 가리킨다
  CONSTRAINT approval_form_versions_fields_check
    CHECK (CASE WHEN jsonb_typeof(fields) = 'array' THEN jsonb_array_length(fields) <= 20 ELSE false END)
);

-- 한 번 만든 버전은 바꾸지도 지우지도 않는다.
CREATE FUNCTION approval_form_versions_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '양식 버전은 바꾸거나 지울 수 없습니다. 새 버전을 더하세요.';
END;
$$;
CREATE TRIGGER approval_form_versions_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON approval_form_versions
  FOR EACH STATEMENT EXECUTE FUNCTION approval_form_versions_append_only();

-- 이미 있는 양식에는 칸이 없는 1버전을 만든다.
INSERT INTO approval_form_versions(form_id, version, fields) SELECT id, 1, '[]' FROM approval_forms ORDER BY id;

ALTER TABLE approval_docs
  ADD COLUMN form_version_id bigint,
  ADD COLUMN field_values    jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(field_values) = 'object');
-- 끝난 문서는 트리거가 고치지 못하게 막으므로, 이미 있는 문서를 채우는 동안만 끈다.
ALTER TABLE approval_docs DISABLE TRIGGER approval_docs_guard;
UPDATE approval_docs d SET form_version_id = v.id
  FROM approval_form_versions v WHERE v.form_id = d.form_id AND v.version = 1;
ALTER TABLE approval_docs ENABLE TRIGGER approval_docs_guard;
ALTER TABLE approval_docs ALTER COLUMN form_version_id SET NOT NULL;
-- 양식과 버전을 함께 묶어, 다른 양식의 버전을 가리킬 수 없게 한다.
ALTER TABLE approval_docs ADD CONSTRAINT approval_docs_form_version_fkey
  FOREIGN KEY (form_id, form_version_id) REFERENCES approval_form_versions(form_id, id);

-- 9편의 트리거 함수에 form_version_id, field_values 변경 금지를 더한다.
CREATE OR REPLACE FUNCTION approval_docs_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status <> 'in_progress' THEN
    RAISE EXCEPTION '끝난 결재 문서(%)는 바꿀 수 없습니다.', OLD.id;
  END IF;
  IF NEW.title IS DISTINCT FROM OLD.title OR NEW.body IS DISTINCT FROM OLD.body
     OR NEW.form_id IS DISTINCT FROM OLD.form_id
     OR NEW.form_version_id IS DISTINCT FROM OLD.form_version_id
     OR NEW.field_values IS DISTINCT FROM OLD.field_values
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

-- 양식을 관리하는 역할. 시스템 관리자(계정·조직)와 따로다.
ALTER TABLE user_roles DROP CONSTRAINT user_roles_role_check;
ALTER TABLE user_roles ADD CONSTRAINT user_roles_role_check CHECK (role IN ('system_admin', 'auditor', 'form_admin'));
