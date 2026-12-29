-- 21편: 카드 내역. 카드 결제 한 건은 진행 중이거나 승인된 청구 하나에만 이어진다. 그것을 막는 것은 card_claim_links 의 부분 UNIQUE 다.

-- 역할에 card_admin(카드 내역 가져오기)을 더한다.
ALTER TABLE user_roles DROP CONSTRAINT user_roles_role_check;
ALTER TABLE user_roles ADD CONSTRAINT user_roles_role_check
  CHECK (role IN ('system_admin', 'auditor', 'form_admin', 'leave_admin', 'card_admin'));

-- 카드번호 전체는 어디에도 저장하지 않는다. 끝 네 자리만 둔다.
CREATE TABLE cards (
  id      bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  last4   text NOT NULL UNIQUE CHECK (last4 ~ '^[0-9]{4}$'),
  user_id bigint NOT NULL REFERENCES users(id)
);
CREATE INDEX cards_user_idx ON cards(user_id);

-- 카드사가 준 내역 그대로. 음수는 승인 취소이고, 어느 결제의 취소인지(original_approval_no)가 꼭 있다.
CREATE TABLE card_transactions (
  id                   bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  card_id              bigint NOT NULL REFERENCES cards(id),
  approval_no          text NOT NULL CHECK (approval_no <> ''),
  approved_on          date NOT NULL,
  merchant             text NOT NULL CHECK (merchant <> ''),
  amount               bigint NOT NULL CHECK (amount <> 0),
  original_approval_no text NULL CHECK (original_approval_no <> ''),
  imported_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (card_id, approval_no, approved_on),
  CONSTRAINT card_transactions_cancel_check CHECK ((amount < 0) = (original_approval_no IS NOT NULL))
);
CREATE INDEX card_transactions_cancel_idx ON card_transactions(card_id, original_approval_no) WHERE amount < 0;

CREATE FUNCTION card_transaction_locked() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '카드 내역은 고치거나 지울 수 없습니다 (% 불가).', TG_OP;
END;
$$;
CREATE TRIGGER card_transactions_locked BEFORE UPDATE OR DELETE OR TRUNCATE ON card_transactions
  FOR EACH STATEMENT EXECUTE FUNCTION card_transaction_locked();

-- 결제와 청구의 연결. 반려·회수되면 active 만 false 가 되고 줄은 남는다.
CREATE TABLE card_claim_links (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  transaction_id bigint NOT NULL REFERENCES card_transactions(id),
  claim_id       bigint NOT NULL UNIQUE REFERENCES expense_claims(id),
  active         boolean NOT NULL DEFAULT true,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX card_claim_links_one_active ON card_claim_links(transaction_id) WHERE active;

-- 넣을 때: 자기 카드의 결제이고, 청구의 금액과 쓴 날이 결제와 같아야 한다.
-- 바꿀 때: 반려·회수된 청구의 active 를 true → false 로만.
CREATE FUNCTION card_claim_link_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NOT NEW.active OR NOT EXISTS (
      SELECT 1 FROM card_transactions t
        JOIN cards c ON c.id = t.card_id
        JOIN expense_claims e ON e.user_id = c.user_id AND e.amount = t.amount AND e.spent_on = t.approved_on
       WHERE t.id = NEW.transaction_id AND e.id = NEW.claim_id AND e.status = 'pending') THEN
      RAISE EXCEPTION '카드 결제(%)와 청구(%)를 이을 수 없습니다.', NEW.transaction_id, NEW.claim_id;
    END IF;
    RETURN NEW;
  END IF;
  IF to_jsonb(NEW) - 'active' IS DISTINCT FROM to_jsonb(OLD) - 'active' OR NOT OLD.active OR NEW.active THEN
    RAISE EXCEPTION '카드 연결(%)은 푸는 것만 할 수 있습니다.', OLD.id;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM expense_claims WHERE id = OLD.claim_id AND status = 'released') THEN
    RAISE EXCEPTION '반려·회수되지 않은 청구의 카드 연결(%)은 풀 수 없습니다.', OLD.id;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER card_claim_links_guard BEFORE INSERT OR UPDATE ON card_claim_links
  FOR EACH ROW EXECUTE FUNCTION card_claim_link_guard();

CREATE FUNCTION card_claim_link_no_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '카드 연결 기록은 지울 수 없습니다.';
END;
$$;
CREATE TRIGGER card_claim_links_no_delete BEFORE DELETE OR TRUNCATE ON card_claim_links
  FOR EACH STATEMENT EXECUTE FUNCTION card_claim_link_no_delete();

-- 청구의 상태에 confirmed(확인 완료)를 더한다. 카드로 한 청구는 회사가 이미 낸 돈이라 payable(지급 대기)이 되지 않는다.
ALTER TABLE expense_claims DROP CONSTRAINT expense_claims_status_check;
ALTER TABLE expense_claims ADD CONSTRAINT expense_claims_status_check CHECK (status IN ('pending', 'payable', 'confirmed', 'released'));

-- 20편의 함수를 바꾼다: 카드에 이어진 청구만 confirmed, 이어지지 않은 청구만 payable 이 될 수 있다.
CREATE OR REPLACE FUNCTION expense_claim_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF to_jsonb(NEW) - 'status' - 'decided_at' IS DISTINCT FROM to_jsonb(OLD) - 'status' - 'decided_at' THEN
    RAISE EXCEPTION '경비 청구(%)의 내용은 올린 뒤 바꿀 수 없습니다.', OLD.id;
  END IF;
  IF NOT (OLD.status = 'pending' AND NEW.status IN ('payable', 'confirmed', 'released')) THEN
    RAISE EXCEPTION '경비 청구(%)의 상태는 % 에서 % 로 바꿀 수 없습니다.', OLD.id, OLD.status, NEW.status;
  END IF;
  IF NEW.status <> 'released'
     AND (NEW.status = 'confirmed') <> EXISTS (SELECT 1 FROM card_claim_links WHERE claim_id = OLD.id AND active) THEN
    RAISE EXCEPTION '카드로 한 청구만 confirmed, 내 돈으로 한 청구만 payable 이 될 수 있습니다 (%).', OLD.id;
  END IF;
  RETURN NEW;
END;
$$;
