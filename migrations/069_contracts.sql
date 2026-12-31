-- 69편: 계약의 끝나는 날과 통지기한. 쓰는 일은 src/contracts.js 가 한다.
-- 통지기한은 앱이 계산하지 않는다. 사람이 계약서를 보고 근거(basis)와 함께 적고, 모르면 비워 둔다.
-- 본 것(seen_on), 정한 것(decision), 통지한 것(told_on)은 따로다. 하나가 다른 하나를 채우지 않는다.
CREATE TABLE contracts (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name          text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 60),
  other_side    text NOT NULL CHECK (char_length(other_side) BETWEEN 1 AND 60),
  kind          text NOT NULL CHECK (kind IN ('rental', 'lease', 'service', 'subscription', 'other')),
  ends_on       date NULL,
  notice_on     date NULL,
  basis         text NULL CHECK (char_length(basis) BETWEEN 1 AND 200),
  owner_id      bigint NOT NULL REFERENCES users(id),
  seen_on       date NULL,
  decision      text NULL CHECK (decision IN ('keep', 'stop')),
  decided_by    bigint NULL REFERENCES users(id),
  decided_at    timestamptz NULL,
  decide_reason text NULL CHECK (char_length(decide_reason) BETWEEN 1 AND 200),
  told_on       date NULL,
  told_how      text NULL CHECK (told_how IN ('mail', 'paper', 'phone')),
  told_by       bigint NULL REFERENCES users(id),
  closed_at     timestamptz NULL,
  rev           int NOT NULL DEFAULT 1 CHECK (rev > 0),
  created_by    bigint NOT NULL REFERENCES users(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT contracts_notice_before_end_check CHECK (notice_on <= ends_on),
  CONSTRAINT contracts_notice_basis_check CHECK (notice_on IS NULL OR basis IS NOT NULL),
  CONSTRAINT contracts_decided_together_check CHECK (num_nonnulls(decision, decided_by, decided_at, decide_reason) IN (0, 4)),
  CONSTRAINT contracts_told_together_check CHECK (
    num_nonnulls(told_on, told_how, told_by) IN (0, 3)
    AND (told_on IS NULL OR decision IS NOT DISTINCT FROM 'stop'))
);
CREATE INDEX contracts_owner_idx ON contracts(owner_id);

-- 끝낸 계약은 바뀌지 않는다. 바꿀 때마다 rev 가 하나씩 는다.
CREATE FUNCTION contract_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.closed_at IS NOT NULL THEN
    RAISE EXCEPTION '끝낸 계약(%)은 바꿀 수 없습니다.', OLD.id;
  END IF;
  IF (NEW.id, NEW.created_by, NEW.created_at) IS DISTINCT FROM (OLD.id, OLD.created_by, OLD.created_at) THEN
    RAISE EXCEPTION '계약(%)의 번호와 만든 사람은 바꿀 수 없습니다.', OLD.id;
  END IF;
  IF NEW.rev <> OLD.rev + 1 THEN
    RAISE EXCEPTION '계약(%)을 바꿀 때는 rev 를 하나 올려야 합니다.', OLD.id;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER contracts_guard BEFORE UPDATE ON contracts FOR EACH ROW EXECUTE FUNCTION contract_guard();
CREATE TRIGGER contracts_no_delete BEFORE DELETE OR TRUNCATE ON contracts
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();

-- 이력. 바뀐 칸의 앞(old)과 뒤(new)만 적는다. 추가만 된다.
CREATE TABLE contract_events (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  contract_id bigint NOT NULL REFERENCES contracts(id),
  kind        text NOT NULL CHECK (kind IN ('create', 'edit', 'seen', 'decide', 'told', 'renew', 'close')),
  old         jsonb NOT NULL DEFAULT '{}',
  new         jsonb NOT NULL DEFAULT '{}',
  actor_id    bigint NOT NULL REFERENCES users(id),
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX contract_events_contract_idx ON contract_events(contract_id, id);
CREATE TRIGGER contract_events_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON contract_events
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();
