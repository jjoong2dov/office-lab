-- 35편: 입금 잇기. 통장에 들어온 돈(payments_in)과 어느 받을 돈에 이었는지(due_settlements)를 따로 적는다. 남은 금액은 저장하지 않는다.
-- 차액을 혼자 정리할 수 있는 한도는 DB 가 보지 않는다. src/payments.js 와 src/policy.js 가 정한다.

-- ── 들어온 돈 ───────────────────────────────────
-- paid_on 은 통장에 실제로 들어온 날, booked_on 은 여기에 적은 날이다. 마감한 달에 들어온 돈은 paid_on 만 지난 날이다.
CREATE TABLE payments_in (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  partner_id bigint NULL REFERENCES partners(id),
  payer_name text NOT NULL CHECK (char_length(payer_name) <= 60 AND payer_name ~ '\S'),
  paid_on    date NOT NULL,
  booked_on  date NOT NULL,
  amount     bigint NOT NULL CHECK (amount > 0),
  memo       text NOT NULL DEFAULT '' CHECK (char_length(memo) <= 200),
  created_by bigint NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  submit_key uuid NOT NULL UNIQUE,
  CONSTRAINT payments_in_days_check CHECK (paid_on <= booked_on)
);
CREATE INDEX payments_in_partner_idx ON payments_in(partner_id);

CREATE TABLE payment_in_cancels (
  payment_id   bigint PRIMARY KEY REFERENCES payments_in(id),
  reason       text NOT NULL CHECK (char_length(reason) <= 200 AND reason ~ '\S'),
  cancelled_by bigint NOT NULL REFERENCES users(id),
  cancelled_on date NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now()
);

-- ── 받을 돈을 줄인 기록 ──────────────────────────────
-- payment 는 입금을 이은 것, credit 은 돌려줄 돈(credit_due_id)을 due_id 로 옮긴 것, writeoff 는 모자란 차액을 정리한 것이다.
-- reverses_id 가 있으면 그 기록을 푼 것이다. 금액은 언제나 양수이고, 푼 기록은 반대로 센다.
CREATE TABLE due_settlements (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  kind          text NOT NULL CHECK (kind IN ('payment', 'credit', 'writeoff')),
  due_id        bigint NOT NULL REFERENCES dues(id),
  payment_id    bigint NULL REFERENCES payments_in(id),
  credit_due_id bigint NULL REFERENCES dues(id),
  amount        bigint NOT NULL CHECK (amount > 0),
  reason_code   text NULL CHECK (reason_code IN ('fee', 'discount', 'other')),
  note          text NOT NULL DEFAULT '',
  booked_on     date NOT NULL,
  created_by    bigint NOT NULL REFERENCES users(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  reverses_id   bigint NULL UNIQUE REFERENCES due_settlements(id),
  CONSTRAINT due_settlements_columns_check CHECK (
    CASE kind
      WHEN 'payment'  THEN payment_id IS NOT NULL AND num_nonnulls(credit_due_id, reason_code) = 0
      WHEN 'credit'   THEN credit_due_id IS NOT NULL AND credit_due_id <> due_id AND num_nonnulls(payment_id, reason_code) = 0
      WHEN 'writeoff' THEN reason_code IS NOT NULL AND num_nonnulls(payment_id, credit_due_id) = 0 END),
  CONSTRAINT due_settlements_note_check CHECK (
    CASE WHEN kind = 'payment' THEN note = '' ELSE char_length(note) <= 200 AND note ~ '\S' END)
);
CREATE INDEX due_settlements_due_idx ON due_settlements(due_id);
CREATE INDEX due_settlements_payment_idx ON due_settlements(payment_id);
CREATE INDEX due_settlements_credit_idx ON due_settlements(credit_due_id);

-- ── 셈 ──────────────────────────────────────
-- 받을 돈의 남은 금액. 이 셈은 여기에만 둔다. 원래 줄이 아니거나 없는 번호면 NULL 이다. 음수면 돌려줄 돈이다.
CREATE FUNCTION due_balance(due_id bigint) RETURNS bigint LANGUAGE sql STABLE AS $$
  SELECT (d.total
      + coalesce((SELECT sum(c.total) FROM dues c WHERE c.root_id = d.id), 0)
      - coalesce((SELECT sum(CASE WHEN s.reverses_id IS NULL THEN s.amount ELSE -s.amount END) FROM due_settlements s WHERE s.due_id = d.id), 0)
      + coalesce((SELECT sum(CASE WHEN s.reverses_id IS NULL THEN s.amount ELSE -s.amount END) FROM due_settlements s WHERE s.credit_due_id = d.id), 0))::bigint
    FROM dues d WHERE d.id = $1 AND d.root_id IS NULL
$$;

-- 입금에서 받을 돈에 이은 금액 (푼 것은 뺀다)
CREATE FUNCTION payment_linked(payment_id bigint) RETURNS bigint LANGUAGE sql STABLE AS $$
  SELECT coalesce(sum(CASE WHEN s.reverses_id IS NULL THEN s.amount ELSE -s.amount END), 0)::bigint
    FROM due_settlements s WHERE s.payment_id = $1
$$;

-- 아직 안 이은 돈. 취소한 입금은 0 이다.
CREATE FUNCTION payment_left(payment_id bigint) RETURNS bigint LANGUAGE sql STABLE AS $$
  SELECT CASE WHEN EXISTS (SELECT 1 FROM payment_in_cancels c WHERE c.payment_id = p.id) THEN 0 ELSE p.amount - payment_linked(p.id) END
    FROM payments_in p WHERE p.id = $1
$$;

-- ── 지키는 것 ───────────────────────────────────
CREATE TRIGGER payments_in_no_delete BEFORE DELETE OR TRUNCATE ON payments_in
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();
CREATE TRIGGER payment_in_cancels_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON payment_in_cancels
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();
CREATE TRIGGER due_settlements_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON due_settlements
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();

-- 장부에 넣은 날은 마감한 달일 수 없다. 실제로 들어온 날(paid_on)은 보지 않는다.
CREATE TRIGGER payments_in_month_open BEFORE INSERT ON payments_in
  FOR EACH ROW EXECUTE FUNCTION refuse_closed_month('booked_on');
CREATE TRIGGER payment_in_cancels_month_open BEFORE INSERT ON payment_in_cancels
  FOR EACH ROW EXECUTE FUNCTION refuse_closed_month('cancelled_on');
CREATE TRIGGER due_settlements_month_open BEFORE INSERT ON due_settlements
  FOR EACH ROW EXECUTE FUNCTION refuse_closed_month('booked_on');

-- 입금에서 바뀔 수 있는 것은 거래처뿐이고, 이은 것이 없고 취소하지 않았을 때만이다. 줄은 UPDATE 가 이미 잠갔다.
CREATE FUNCTION payment_in_update_check() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF to_jsonb(NEW) - 'partner_id' <> to_jsonb(OLD) - 'partner_id' THEN
    RAISE EXCEPTION '입금(%)은 거래처만 바꿀 수 있습니다.', OLD.id;
  END IF;
  IF payment_linked(OLD.id) <> 0 OR EXISTS (SELECT 1 FROM payment_in_cancels WHERE payment_id = OLD.id) THEN
    RAISE EXCEPTION '이은 것이 있거나 취소한 입금(%)의 거래처는 바꿀 수 없습니다.', OLD.id;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER payments_in_update_check BEFORE UPDATE ON payments_in
  FOR EACH ROW EXECUTE FUNCTION payment_in_update_check();

-- 이은 것이 남은 입금은 취소하지 못한다. 입금을 잠그고 센다.
CREATE FUNCTION payment_in_cancel_check() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM 1 FROM payments_in WHERE id = NEW.payment_id FOR UPDATE;
  IF payment_linked(NEW.payment_id) <> 0 THEN
    RAISE EXCEPTION '이은 것이 남은 입금(%)은 취소할 수 없습니다.', NEW.payment_id;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER payment_in_cancels_check BEFORE INSERT ON payment_in_cancels
  FOR EACH ROW EXECUTE FUNCTION payment_in_cancel_check();

-- 한도와 짝. 잠그는 순서는 입금 → 받을 돈(번호순)이고, 앱도 같은 순서로 먼저 잠근다. 잠근 다음의 문장이 새로 읽는다.
CREATE FUNCTION due_settlement_check() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  original due_settlements;
  partner  bigint;
BEGIN
  PERFORM 1 FROM payments_in WHERE id = NEW.payment_id FOR UPDATE;
  PERFORM 1 FROM dues WHERE id IN (NEW.due_id, NEW.credit_due_id) ORDER BY id FOR UPDATE;

  IF NEW.reverses_id IS NOT NULL THEN
    SELECT * INTO original FROM due_settlements WHERE id = NEW.reverses_id;
    IF original.id IS NULL OR original.reverses_id IS NOT NULL
      OR (original.kind, original.due_id, original.payment_id, original.credit_due_id, original.amount, original.reason_code, original.note)
        IS DISTINCT FROM (NEW.kind, NEW.due_id, NEW.payment_id, NEW.credit_due_id, NEW.amount, NEW.reason_code, NEW.note) THEN
      RAISE EXCEPTION '푼 기록이 원래 기록(%)과 맞지 않습니다.', NEW.reverses_id;
    END IF;
    RETURN NEW;
  END IF;

  -- 원래 줄이 아니면 due_balance 가 NULL 이다.
  IF NEW.amount > coalesce(due_balance(NEW.due_id), 0) THEN
    RAISE EXCEPTION '받을 돈(%)의 남은 금액을 넘습니다.', NEW.due_id;
  END IF;
  SELECT partner_id INTO partner FROM dues WHERE id = NEW.due_id;
  IF NEW.kind = 'payment' THEN
    IF NEW.amount > coalesce(payment_left(NEW.payment_id), 0) THEN
      RAISE EXCEPTION '입금(%)의 안 이은 돈을 넘습니다.', NEW.payment_id;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM payments_in WHERE id = NEW.payment_id AND partner_id = partner) THEN
      RAISE EXCEPTION '입금(%)과 받을 돈(%)의 거래처가 다릅니다.', NEW.payment_id, NEW.due_id;
    END IF;
  ELSIF NEW.kind = 'credit' THEN
    IF NEW.amount > coalesce(-due_balance(NEW.credit_due_id), 0) THEN
      RAISE EXCEPTION '돌려줄 돈(%)을 넘습니다.', NEW.credit_due_id;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM dues WHERE id = NEW.credit_due_id AND partner_id = partner) THEN
      RAISE EXCEPTION '돌려줄 돈(%)과 받을 돈(%)의 거래처가 다릅니다.', NEW.credit_due_id, NEW.due_id;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER due_settlements_check BEFORE INSERT ON due_settlements
  FOR EACH ROW EXECUTE FUNCTION due_settlement_check();
