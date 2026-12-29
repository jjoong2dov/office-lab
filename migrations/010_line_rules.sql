-- 10편: 결재선 자동 지정. 양식과 올린 사람의 부서로 규칙이 결재선을 정한다.
-- 규칙에는 사람이 아니라 자리(어느 부서의 부서장)를 적고, 올리는 순간 사람으로 풀어 approval_steps 에 고정한다.

-- 결재 양식. rule 은 규칙이 결재선을 정하고, manual 은 올린 사람이 고른다.
CREATE TABLE approval_forms (
  id        bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  code      text NOT NULL UNIQUE CHECK (code ~ '^[A-Z]{2,10}$'),
  name      text NOT NULL UNIQUE,
  line_mode text NOT NULL CHECK (line_mode IN ('rule','manual'))
);

-- 결재선 규칙. department_id 는 올린 사람의 부서이고, NULL 이면 전용 규칙이 없는 모든 부서에 쓴다.
CREATE TABLE approval_line_rules (
  id                     bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  form_id                bigint NOT NULL REFERENCES approval_forms(id),
  department_id          bigint NULL REFERENCES departments(id),
  step_no                int NOT NULL CHECK (step_no BETWEEN 1 AND 5),
  approver_kind          text NOT NULL CHECK (approver_kind IN ('requester_head','dept_head')),
  approver_department_id bigint NULL REFERENCES departments(id),
  -- dept_head 만 부서를 적는다.
  CONSTRAINT approval_line_rules_department_check CHECK ((approver_kind = 'dept_head') = (approver_department_id IS NOT NULL))
);
-- NULL 끼리는 서로 다른 값으로 보므로 0 으로 바꿔 "모든 부서" 규칙도 단계마다 하나로 막는다.
CREATE UNIQUE INDEX approval_line_rules_step_idx ON approval_line_rules(form_id, COALESCE(department_id, 0), step_no);

-- 부서장 지정 이력. 기간은 starts_on 부터 ends_on 전날까지다 (2편의 소속 이력과 같다).
CREATE TABLE department_heads (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  department_id bigint NOT NULL REFERENCES departments(id),
  user_id       bigint NOT NULL REFERENCES users(id),
  starts_on     date NOT NULL,
  ends_on       date NULL,
  CONSTRAINT department_heads_period_check CHECK (ends_on >= starts_on)
);
-- 한 부서에 열린 부서장 줄은 하나뿐이다.
CREATE UNIQUE INDEX department_heads_one_open_idx ON department_heads(department_id) WHERE ends_on IS NULL;

-- 9편의 결재는 결재자를 직접 고르는 일반 결재 양식이 된다.
INSERT INTO approval_forms(code, name, line_mode) VALUES ('GEN', '일반 결재', 'manual');

ALTER TABLE approval_docs ADD COLUMN form_id bigint REFERENCES approval_forms(id);
-- 끝난 문서는 트리거가 고치지 못하게 막으므로, 이미 있는 문서를 채우는 동안만 끈다.
ALTER TABLE approval_docs DISABLE TRIGGER approval_docs_guard;
UPDATE approval_docs SET form_id = (SELECT id FROM approval_forms WHERE code = 'GEN');
ALTER TABLE approval_docs ENABLE TRIGGER approval_docs_guard;
ALTER TABLE approval_docs ALTER COLUMN form_id SET NOT NULL;

-- 9편의 트리거 함수에 form_id 변경 금지를 더한다.
CREATE OR REPLACE FUNCTION approval_docs_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status <> 'in_progress' THEN
    RAISE EXCEPTION '끝난 결재 문서(%)는 바꿀 수 없습니다.', OLD.id;
  END IF;
  IF NEW.title IS DISTINCT FROM OLD.title OR NEW.body IS DISTINCT FROM OLD.body
     OR NEW.form_id IS DISTINCT FROM OLD.form_id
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
