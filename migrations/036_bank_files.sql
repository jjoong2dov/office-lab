-- 36편: 통장 입금 파일 맞추기. 올린 파일(bank_imports)과 그 안의 입금 줄(bank_rows). 파일 자체와 계좌번호는 저장하지 않는다.
-- 이름을 견주는 규칙(payerKey)은 DB 가 보지 않는다. src/payment-suggest.js 에만 있다. DB 는 날짜와 금액이 같은지까지만 본다.

-- ── 올린 파일 ───────────────────────────────────
-- 이미 있던 입금 줄(same_*)과 출금 줄(out_count)은 bank_rows 에 넣지 않으므로 건수를 여기에 둔다.
-- differs 는 같은 거래인데 금액이나 이름이 다른 줄의 번호다. same_count 에도 들어 있다.
CREATE TABLE bank_imports (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  file_hash   text NOT NULL UNIQUE CHECK (file_hash ~ '^[0-9a-f]{64}$'),
  row_count   integer NOT NULL CHECK (row_count > 0),   -- 입금 줄과 출금 줄
  in_total    bigint NOT NULL CHECK (in_total >= 0),    -- 파일의 입금 합계
  out_count   integer NOT NULL CHECK (out_count >= 0),
  same_count  integer NOT NULL CHECK (same_count >= 0),
  same_total  bigint NOT NULL CHECK (same_total >= 0),
  differs     integer[] NOT NULL DEFAULT '{}' CHECK (cardinality(differs) <= same_count),
  imported_by bigint NOT NULL REFERENCES users(id),
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- ── 입금 줄 ────────────────────────────────────
-- payment_id 와 decided 가 모두 비어 있으면 확인 필요다. payment_id 만 있으면 올릴 때 바로 새로 넣은 줄이다.
-- same_row_id: 거래번호가 없는 줄을 사람이 "같은 돈"이라고 했는데 그 입금이 이미 다른 줄에 이어져 있을 때, 그 줄의 번호다.
--   한 입금은 줄 하나에만 이어지므로(payment_id UNIQUE) 이때 payment_id 는 비워 둔다.
CREATE TABLE bank_rows (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  import_id   bigint NOT NULL REFERENCES bank_imports(id),
  line_no     integer NOT NULL CHECK (line_no > 1),
  tx_no       text NULL CHECK (char_length(tx_no) BETWEEN 1 AND 50),
  paid_on     date NOT NULL,
  payer_name  text NOT NULL CHECK (char_length(payer_name) <= 60 AND payer_name ~ '\S'),
  amount      bigint NOT NULL CHECK (amount > 0),
  memo        text NOT NULL DEFAULT '' CHECK (char_length(memo) <= 200),
  payment_id  bigint NULL UNIQUE REFERENCES payments_in(id),
  same_row_id bigint NULL REFERENCES bank_rows(id),
  decided     text NULL CHECK (decided IN ('new', 'same_payment')),
  decided_by  bigint NULL REFERENCES users(id),
  decided_at  timestamptz NULL,
  UNIQUE (tx_no, paid_on),
  UNIQUE (import_id, line_no),
  CONSTRAINT bank_rows_decision_check CHECK (
    CASE WHEN decided IS NULL THEN num_nonnulls(decided_by, decided_at, same_row_id) = 0
         ELSE num_nonnulls(decided_by, decided_at) = 2 AND num_nonnulls(payment_id, same_row_id) = 1 END),
  CONSTRAINT bank_rows_same_row_check CHECK (same_row_id IS NULL OR (decided = 'same_payment' AND tx_no IS NULL AND same_row_id <> id))
);

CREATE TRIGGER bank_imports_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON bank_imports
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();
CREATE TRIGGER bank_rows_no_delete BEFORE DELETE OR TRUNCATE ON bank_rows
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();

-- 바뀌는 것은 확인 필요한 줄을 정하는 것 한 번뿐이다. 이어진 입금은 날짜와 금액이 같아야 한다.
CREATE FUNCTION bank_row_check() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF OLD.payment_id IS NOT NULL OR OLD.decided IS NOT NULL OR NEW.decided IS NULL THEN
      RAISE EXCEPTION '통장 줄(%)은 확인 필요일 때 한 번만 정할 수 있습니다.', OLD.id;
    END IF;
    IF to_jsonb(NEW) - ARRAY['payment_id', 'same_row_id', 'decided', 'decided_by', 'decided_at']
       <> to_jsonb(OLD) - ARRAY['payment_id', 'same_row_id', 'decided', 'decided_by', 'decided_at'] THEN
      RAISE EXCEPTION '통장 줄(%)의 내용은 바꿀 수 없습니다.', OLD.id;
    END IF;
  END IF;
  IF NEW.payment_id IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM payments_in WHERE id = NEW.payment_id AND (paid_on, amount) = (NEW.paid_on, NEW.amount)) THEN
    RAISE EXCEPTION '통장 줄과 입금(%)의 날짜나 금액이 다릅니다.', NEW.payment_id;
  END IF;
  IF NEW.same_row_id IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM bank_rows WHERE id = NEW.same_row_id AND payment_id IS NOT NULL AND (paid_on, amount) = (NEW.paid_on, NEW.amount)) THEN
    RAISE EXCEPTION '통장 줄(%)과 날짜나 금액이 다르거나 입금에 이어지지 않은 줄입니다.', NEW.same_row_id;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER bank_rows_check BEFORE INSERT OR UPDATE ON bank_rows
  FOR EACH ROW EXECUTE FUNCTION bank_row_check();

-- 파일의 입금 줄은 모두 어딘가에 있어야 한다. 줄을 다 넣은 다음(커밋할 때) 건수와 합계를 센다.
CREATE FUNCTION bank_import_adds_up() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  n     bigint;
  total bigint;
BEGIN
  SELECT count(*), coalesce(sum(amount), 0) INTO n, total FROM bank_rows WHERE import_id = NEW.id;
  IF n + NEW.same_count + NEW.out_count <> NEW.row_count OR total + NEW.same_total <> NEW.in_total THEN
    RAISE EXCEPTION '올린 파일(%)의 줄이나 합계가 맞지 않습니다.', NEW.id;
  END IF;
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER bank_imports_add_up AFTER INSERT ON bank_imports
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION bank_import_adds_up();

-- ── 거래처를 정한 때 ─────────────────────────────────
-- 후보의 근거 remembered 는 "가장 최근에 정한 것"이라 언제 정했는지가 있어야 한다. 앱이 적지 않고 트리거가 적는다.
ALTER TABLE payments_in ADD COLUMN partner_set_at timestamptz NULL;

-- 이미 있던 입금: 거래처를 바꾼 기록이 있으면 그때, 없으면 적은 때. 이은 입금도 채워야 해서 35편의 트리거를 잠시 뗀다.
DROP TRIGGER payments_in_update_check ON payments_in;
UPDATE payments_in p SET partner_set_at = coalesce(
  (SELECT max(e.at) FROM audit_events e
    WHERE e.action = 'payment.partner' AND e.result = 'ok' AND e.resource_type = 'payment' AND e.resource_id = p.id), p.created_at)
  WHERE p.partner_id IS NOT NULL;
ALTER TABLE payments_in ADD CONSTRAINT payments_in_partner_set_check CHECK ((partner_id IS NULL) = (partner_set_at IS NULL));

-- 35편의 함수를 바꾼다: 거래처를 바꾸면 정한 때도 같이 바뀐다. 나머지 규칙은 그대로다.
CREATE OR REPLACE FUNCTION payment_in_update_check() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF to_jsonb(NEW) - 'partner_id' <> to_jsonb(OLD) - 'partner_id' THEN
    RAISE EXCEPTION '입금(%)은 거래처만 바꿀 수 있습니다.', OLD.id;
  END IF;
  IF payment_linked(OLD.id) <> 0 OR EXISTS (SELECT 1 FROM payment_in_cancels WHERE payment_id = OLD.id) THEN
    RAISE EXCEPTION '이은 것이 있거나 취소한 입금(%)의 거래처는 바꿀 수 없습니다.', OLD.id;
  END IF;
  IF NEW.partner_id IS DISTINCT FROM OLD.partner_id THEN
    NEW.partner_set_at := CASE WHEN NEW.partner_id IS NOT NULL THEN now() END;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER payments_in_update_check BEFORE UPDATE ON payments_in
  FOR EACH ROW EXECUTE FUNCTION payment_in_update_check();

CREATE FUNCTION payment_in_partner_set() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.partner_set_at := CASE WHEN NEW.partner_id IS NOT NULL THEN now() END;
  RETURN NEW;
END;
$$;
CREATE TRIGGER payments_in_partner_set BEFORE INSERT ON payments_in
  FOR EACH ROW EXECUTE FUNCTION payment_in_partner_set();

-- 같은 돈을 찾을 때 날짜와 금액으로 고른다.
CREATE INDEX payments_in_day_amount_idx ON payments_in(paid_on, amount);
