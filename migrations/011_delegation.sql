-- 11편: 대신 결재. 결재자가 기간을 정해 맡기고(approval_delegations), 퇴사한 결재자의 단계는 관리자가 넘긴다(assignee_id).
-- 단계에는 세 사람을 따로 둔다.
--   approver_id: 원래 결재자. 올린 뒤 바뀌지 않는다.
--   assignee_id: 지금 담당. 처음에는 원래 결재자이고, 넘기면 받은 사람이 된다.
--   acted_by:    실제로 승인·반려한 사람. 담당이거나 담당의 결재를 맡은 사람이다.

-- 기간 겹침 제약에서 번호(=)와 기간(&&)을 한 gist 색인에 넣는 데 쓴다. PostgreSQL 13 부터 DB 주인이 설치할 수 있다.
CREATE EXTENSION IF NOT EXISTS btree_gist;

-- 맡기기. starts_on 과 last_on 을 모두 포함한다 (소속 이력의 ends_on 과 다르다).
CREATE TABLE approval_delegations (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  delegator_id bigint NOT NULL REFERENCES users(id),
  delegate_id  bigint NOT NULL REFERENCES users(id),
  starts_on    date NOT NULL,
  last_on      date NOT NULL,
  revoked_at   timestamptz NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT approval_delegations_self_check CHECK (delegator_id <> delegate_id),
  CONSTRAINT approval_delegations_period_check CHECK (last_on >= starts_on),
  -- 같은 사람이 맡긴 기간끼리는 겹치지 않는다. 거둔 줄은 보지 않는다.
  CONSTRAINT approval_delegations_no_overlap
    EXCLUDE USING gist (delegator_id WITH =, daterange(starts_on, last_on, '[]') WITH &&) WHERE (revoked_at IS NULL)
);
CREATE INDEX approval_delegations_delegate_idx ON approval_delegations(delegate_id);

-- 고칠 수 있는 것은 비어 있던 revoked_at 을 채우는 것(거두기)뿐이다.
CREATE FUNCTION approval_delegations_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL
     OR NEW.id IS DISTINCT FROM OLD.id
     OR NEW.delegator_id IS DISTINCT FROM OLD.delegator_id
     OR NEW.delegate_id IS DISTINCT FROM OLD.delegate_id
     OR NEW.starts_on IS DISTINCT FROM OLD.starts_on
     OR NEW.last_on IS DISTINCT FROM OLD.last_on
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION '맡기기(%)는 한 번 거두는 것 말고는 바꿀 수 없습니다.', OLD.id;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER approval_delegations_guard BEFORE UPDATE ON approval_delegations FOR EACH ROW EXECUTE FUNCTION approval_delegations_guard();

CREATE FUNCTION approval_delegations_no_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '맡기기는 지울 수 없습니다. 거두면 끝납니다.';
END;
$$;
CREATE TRIGGER approval_delegations_no_delete BEFORE DELETE ON approval_delegations FOR EACH STATEMENT EXECUTE FUNCTION approval_delegations_no_delete();

ALTER TABLE approval_steps
  ADD COLUMN assignee_id bigint REFERENCES users(id),
  ADD COLUMN acted_by    bigint NULL REFERENCES users(id);
-- 처리된 단계는 트리거가 고치지 못하게 막으므로, 이미 있는 단계를 채우는 동안만 끈다.
ALTER TABLE approval_steps DISABLE TRIGGER approval_steps_guard;
UPDATE approval_steps SET assignee_id = approver_id,
                          acted_by = CASE WHEN status IN ('approved','rejected') THEN approver_id END;
ALTER TABLE approval_steps ENABLE TRIGGER approval_steps_guard;
ALTER TABLE approval_steps ALTER COLUMN assignee_id SET NOT NULL;
-- 처리한 사람은 승인·반려된 단계에만 있다.
ALTER TABLE approval_steps ADD CONSTRAINT approval_steps_acted_by_check
  CHECK ((status IN ('approved','rejected')) = (acted_by IS NOT NULL));
-- 한 문서에서 한 사람이 두 단계의 담당이 될 수 없다. 담당으로 문서를 찾는 색인도 된다.
ALTER TABLE approval_steps ADD CONSTRAINT approval_steps_assignee_key UNIQUE (assignee_id, doc_id);

-- 9편의 트리거 함수에 assignee_id 규칙을 더한다: 기다리는 단계에서만, 처리와 따로 바꾼다.
CREATE OR REPLACE FUNCTION approval_steps_guard() RETURNS trigger LANGUAGE plpgsql AS $$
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
  IF NEW.assignee_id IS DISTINCT FROM OLD.assignee_id AND NEW.status <> 'waiting' THEN
    RAISE EXCEPTION '담당(문서 %, %단계)은 기다리는 단계에서만 바꿀 수 있습니다.', OLD.doc_id, OLD.step_no;
  END IF;
  RETURN NEW;
END;
$$;
