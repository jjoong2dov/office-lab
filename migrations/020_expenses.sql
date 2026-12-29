-- 20편: 경비 청구. 금액에 따라 결재 단계가 더 붙고, 마지막 승인은 지급 대기가 된다.

-- 청구 금액이 min_amount 이상일 때만 그 단계가 붙는다. 금액이 없는 양식은 0 인 줄만 쓴다.
ALTER TABLE approval_line_rules ADD COLUMN min_amount bigint NOT NULL DEFAULT 0 CHECK (min_amount >= 0);

-- pending(올림) → payable(지급 대기. 돈을 보냈다는 뜻이 아니다) / released(반려·회수)
CREATE TABLE expense_claims (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  doc_id     bigint NOT NULL UNIQUE REFERENCES approval_docs(id),
  user_id    bigint NOT NULL REFERENCES users(id),
  spent_on   date NOT NULL,
  amount     bigint NOT NULL CHECK (amount BETWEEN 1 AND 10000000),
  category   text NOT NULL,
  status     text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'payable', 'released')),
  created_at timestamptz NOT NULL DEFAULT now(),
  decided_at timestamptz NULL,
  CONSTRAINT expense_claims_decided_check CHECK ((status = 'pending') = (decided_at IS NULL))
);
CREATE INDEX expense_claims_user_day_idx ON expense_claims(user_id, spent_on);

-- 처리되지 않은 것의 상태와 처리 시각만, 한 번만 바뀐다.
CREATE FUNCTION expense_claim_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF to_jsonb(NEW) - 'status' - 'decided_at' IS DISTINCT FROM to_jsonb(OLD) - 'status' - 'decided_at' THEN
    RAISE EXCEPTION '경비 청구(%)의 내용은 올린 뒤 바꿀 수 없습니다.', OLD.id;
  END IF;
  IF NOT (OLD.status = 'pending' AND NEW.status IN ('payable', 'released')) THEN
    RAISE EXCEPTION '경비 청구(%)의 상태는 % 에서 % 로 바꿀 수 없습니다.', OLD.id, OLD.status, NEW.status;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER expense_claims_guard BEFORE UPDATE ON expense_claims
  FOR EACH ROW EXECUTE FUNCTION expense_claim_guard();

CREATE FUNCTION expense_claim_no_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '경비 청구는 지울 수 없습니다.';
END;
$$;
CREATE TRIGGER expense_claims_no_delete BEFORE DELETE OR TRUNCATE ON expense_claims
  FOR EACH STATEMENT EXECUTE FUNCTION expense_claim_no_delete();
