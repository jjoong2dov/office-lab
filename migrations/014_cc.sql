-- 14편: 참조자. 결재선 밖에서 문서를 읽기만 하는 사람이다. 올린 사람이 올릴 때 정하고, 그 뒤에는 바뀌지 않는다.
-- 부서·직급은 지정한 당시 값을 남긴다. 읽는 권한은 사람(user_id)을 따르므로 부서를 옮겨도 계속 읽는다.
CREATE TABLE approval_cc (
  doc_id          bigint NOT NULL REFERENCES approval_docs(id),
  user_id         bigint NOT NULL REFERENCES users(id),
  department_id   bigint NOT NULL REFERENCES departments(id),
  department_name text NOT NULL,
  title           text NOT NULL,
  PRIMARY KEY (doc_id, user_id)
);

CREATE FUNCTION approval_cc_frozen() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '참조자는 올린 뒤 바꾸거나 지울 수 없습니다.';
END;
$$;
CREATE TRIGGER approval_cc_frozen BEFORE UPDATE OR DELETE ON approval_cc FOR EACH STATEMENT EXECUTE FUNCTION approval_cc_frozen();

-- 문서함 목록용 색인. 나머지 둘은 이미 있어 다시 만들지 않는다.
--   approval_docs(requester_id, created_at DESC): 9편의 approval_docs_requester_idx
--   approval_steps(assignee_id):                  11편의 UNIQUE (assignee_id, doc_id) 가 앞 칸으로 찾는다
CREATE INDEX approval_cc_user_idx ON approval_cc(user_id);
CREATE INDEX approval_steps_acted_by_idx ON approval_steps(acted_by);
