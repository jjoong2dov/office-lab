-- 38편: 줄 돈과 지급. 공급처의 명세서(vendor_bills), 차이를 본 기록(vendor_bill_notes), 나가는 돈(payments_out).
-- 줄 돈과 남은 금액은 저장하지 않는다. 언제나 함수 bill_payable, bill_left 로 센다.
-- 얼마부터 다른 사람이 승인하는지(PAY_APPROVAL_MIN)는 DB 가 보지 않는다. src/payables.js 가 판단한다.

-- 역할에 payer(지급 담당)와 pay_approver(지급 승인자)를 더한다.
ALTER TABLE user_roles DROP CONSTRAINT user_roles_role_check;
ALTER TABLE user_roles ADD CONSTRAINT user_roles_role_check
  CHECK (role IN ('system_admin', 'auditor', 'form_admin', 'leave_admin', 'card_admin', 'stock_admin', 'count_approver', 'cost_viewer', 'closer', 'payer', 'pay_approver'));

-- ── 명세서 ────────────────────────────────────
-- 번호를 견줄 때 쓰는 모양: 빈칸과 - 를 빼고 대문자로. 이 규칙은 여기에만 둔다. 앱도 이 함수로 찾는다.
CREATE FUNCTION bill_key_of(bill_no text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT upper(regexp_replace($1, '[\s-]', '', 'g'))
$$;

-- 금액과 날짜는 종이에 적힌 그대로다. partner_name 은 적는 순간의 이름이다.
CREATE TABLE vendor_bills (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  partner_id   bigint NOT NULL REFERENCES partners(id),
  partner_name text NOT NULL CHECK (partner_name <> ''),
  bill_no      text NOT NULL CHECK (char_length(bill_no) <= 40),
  bill_key     text NOT NULL GENERATED ALWAYS AS (bill_key_of(bill_no)) STORED CHECK (bill_key <> ''),
  billed_on    date NOT NULL,
  supply       bigint NOT NULL CHECK (supply > 0),
  tax          bigint NOT NULL CHECK (tax >= 0),
  total        bigint NOT NULL GENERATED ALWAYS AS (supply + tax) STORED,
  due_on       date NOT NULL,
  memo         text NOT NULL DEFAULT '' CHECK (char_length(memo) <= 200),
  created_by   bigint NOT NULL REFERENCES users(id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  submit_key   uuid NOT NULL UNIQUE,
  UNIQUE (partner_id, bill_key),
  CONSTRAINT vendor_bills_days_check CHECK (due_on >= billed_on)
);

-- 어느 입고의 값인가. 한 입고는 명세서 하나에만 들어간다.
CREATE TABLE vendor_bill_receipts (
  receipt_id bigint PRIMARY KEY REFERENCES receipts(id),
  bill_id    bigint NOT NULL REFERENCES vendor_bills(id)
);
CREATE INDEX vendor_bill_receipts_bill_idx ON vendor_bill_receipts(bill_id);

-- 차이를 본 기록. reduce 는 공급처와 합의한 감액(세금을 넣은 금액), accept 는 차이가 있는 채로 맞다고 본 것이다.
CREATE TABLE vendor_bill_notes (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  bill_id    bigint NOT NULL REFERENCES vendor_bills(id),
  kind       text NOT NULL CHECK (kind IN ('reduce', 'accept')),
  amount     bigint NULL CHECK (amount > 0),
  note       text NOT NULL CHECK (char_length(note) <= 200 AND note ~ '\S'),
  created_by bigint NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT vendor_bill_notes_columns_check CHECK ((kind = 'reduce') = (amount IS NOT NULL))
);
CREATE INDEX vendor_bill_notes_bill_idx ON vendor_bill_notes(bill_id);

-- ── 나가는 돈 ───────────────────────────────────
-- approved 는 보내도 된다는 뜻이고, 보낸 것은 done 이다. approved_at 만 있고 approved_by 가 없으면 금액이 작아 요청과 함께 승인된 것이다.
-- sent_on 은 은행에서 실제로 보낸 날, booked_on 은 여기에 적은 날이다.
CREATE TABLE payments_out (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  bill_id      bigint NOT NULL REFERENCES vendor_bills(id),
  amount       bigint NOT NULL CHECK (amount > 0),
  status       text NOT NULL CHECK (status IN ('requested', 'approved', 'done', 'stopped')),
  requested_by bigint NOT NULL REFERENCES users(id),
  requested_at timestamptz NOT NULL DEFAULT now(),
  approved_by  bigint NULL REFERENCES users(id),
  approved_at  timestamptz NULL,
  sent_on      date NULL,
  bank_ref     text NULL CHECK (char_length(bank_ref) <= 40 AND bank_ref ~ '\S'),
  booked_on    date NULL,
  done_by      bigint NULL REFERENCES users(id),
  stop_reason  text NULL CHECK (char_length(stop_reason) <= 200 AND stop_reason ~ '\S'),
  submit_key   uuid NOT NULL UNIQUE,
  CONSTRAINT payments_out_other_person_check CHECK (approved_by <> requested_by),
  CONSTRAINT payments_out_approved_check CHECK (
    CASE status WHEN 'requested' THEN num_nonnulls(approved_by, approved_at) = 0
                WHEN 'stopped' THEN approved_by IS NULL OR approved_at IS NOT NULL
                ELSE approved_at IS NOT NULL END),
  CONSTRAINT payments_out_done_check CHECK (num_nonnulls(sent_on, bank_ref, booked_on, done_by) = CASE status WHEN 'done' THEN 4 ELSE 0 END),
  CONSTRAINT payments_out_stop_check CHECK ((status = 'stopped') = (stop_reason IS NOT NULL)),
  CONSTRAINT payments_out_days_check CHECK (sent_on <= booked_on)
);
CREATE INDEX payments_out_bill_idx ON payments_out(bill_id);

-- ── 셈 ──────────────────────────────────────
-- 우리가 센 금액(세금 전): 받은 수량 × 발주 단가. receipts.qty 에는 상해서 돌려보낸 것이 들어 있지 않다. 이어진 입고가 없으면 0 이다.
CREATE FUNCTION bill_expected(bill_id bigint) RETURNS bigint LANGUAGE sql STABLE AS $$
  SELECT coalesce(sum(r.qty * p.unit_price), 0)::bigint
    FROM vendor_bill_receipts b JOIN receipts r ON r.id = b.receipt_id JOIN purchase_orders p ON p.id = r.purchase_order_id
   WHERE b.bill_id = $1
$$;

-- 줄 돈: 명세서 합계 - 감액. 없는 번호면 NULL 이다.
CREATE FUNCTION bill_payable(bill_id bigint) RETURNS bigint LANGUAGE sql STABLE AS $$
  SELECT (b.total - coalesce((SELECT sum(n.amount) FROM vendor_bill_notes n WHERE n.bill_id = b.id), 0))::bigint
    FROM vendor_bills b WHERE b.id = $1
$$;

-- 남은 금액: 줄 돈 - 살아 있는 지급(요청·승인·완료). 이 셈은 여기에만 둔다.
CREATE FUNCTION bill_left(bill_id bigint) RETURNS bigint LANGUAGE sql STABLE AS $$
  SELECT (bill_payable($1) - coalesce((SELECT sum(p.amount) FROM payments_out p WHERE p.bill_id = $1 AND p.status <> 'stopped'), 0))::bigint
$$;

-- ── 지키는 것 ───────────────────────────────────
CREATE TRIGGER vendor_bills_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON vendor_bills
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();
CREATE TRIGGER vendor_bill_receipts_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON vendor_bill_receipts
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();
CREATE TRIGGER vendor_bill_notes_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON vendor_bill_notes
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();
CREATE TRIGGER payments_out_no_delete BEFORE DELETE OR TRUNCATE ON payments_out
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();

-- 같은 공급처의, 취소하지 않은 입고만. 발주 줄을 잠가 입고 취소와 차례를 세운다.
CREATE FUNCTION vendor_bill_receipt_check() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM 1 FROM purchase_orders p JOIN receipts r ON r.purchase_order_id = p.id WHERE r.id = NEW.receipt_id FOR SHARE OF p;
  IF NOT EXISTS (
    SELECT 1 FROM receipts r JOIN purchase_orders p ON p.id = r.purchase_order_id JOIN vendor_bills b ON b.partner_id = p.partner_id
     WHERE r.id = NEW.receipt_id AND b.id = NEW.bill_id) THEN
    RAISE EXCEPTION '입고(%)는 이 명세서의 공급처 것이 아닙니다.', NEW.receipt_id;
  END IF;
  IF EXISTS (SELECT 1 FROM receipt_cancels WHERE receipt_id = NEW.receipt_id) THEN
    RAISE EXCEPTION '취소한 입고(%)는 명세서에 넣을 수 없습니다.', NEW.receipt_id;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER vendor_bill_receipts_check BEFORE INSERT ON vendor_bill_receipts
  FOR EACH ROW EXECUTE FUNCTION vendor_bill_receipt_check();

-- 명세서에 넣은 입고는 취소하지 못한다. 위와 같은 발주 줄을 잠그고 본다.
CREATE FUNCTION receipt_cancel_not_billed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM 1 FROM purchase_orders p JOIN receipts r ON r.purchase_order_id = p.id WHERE r.id = NEW.receipt_id FOR UPDATE OF p;
  IF EXISTS (SELECT 1 FROM vendor_bill_receipts WHERE receipt_id = NEW.receipt_id) THEN
    RAISE EXCEPTION '입고(%)는 명세서에 들어 있습니다.', NEW.receipt_id;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER receipt_cancels_not_billed BEFORE INSERT ON receipt_cancels
  FOR EACH ROW EXECUTE FUNCTION receipt_cancel_not_billed();

-- 감액은 남은 금액까지만. 그러면 줄 돈이 0 보다도, 살아 있는 지급보다도 작아지지 않는다. 명세서를 잠근 다음의 문장이 새로 읽는다.
CREATE FUNCTION vendor_bill_note_check() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM 1 FROM vendor_bills WHERE id = NEW.bill_id FOR UPDATE;
  IF NEW.amount > coalesce(bill_left(NEW.bill_id), 0) THEN
    RAISE EXCEPTION '명세서(%)의 남은 금액보다 많이 줄일 수 없습니다.', NEW.bill_id;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER vendor_bill_notes_check BEFORE INSERT ON vendor_bill_notes
  FOR EACH ROW EXECUTE FUNCTION vendor_bill_note_check();

-- 새 지급: 요청이나 승인에서만 시작하고, 안 본 차이가 없어야 하고, 남은 금액까지만.
CREATE FUNCTION payment_out_insert_check() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM 1 FROM vendor_bills WHERE id = NEW.bill_id FOR UPDATE;
  IF NEW.status NOT IN ('requested', 'approved') OR NEW.approved_by IS NOT NULL THEN
    RAISE EXCEPTION '지급은 요청부터 시작합니다.';
  END IF;
  IF EXISTS (SELECT 1 FROM vendor_bills b WHERE b.id = NEW.bill_id AND b.supply <> bill_expected(b.id))
     AND NOT EXISTS (SELECT 1 FROM vendor_bill_notes WHERE bill_id = NEW.bill_id) THEN
    RAISE EXCEPTION '받은 것과 차이가 있는 명세서(%)입니다.', NEW.bill_id;
  END IF;
  IF NEW.amount > coalesce(bill_left(NEW.bill_id), 0) THEN
    RAISE EXCEPTION '명세서(%)의 남은 금액을 넘습니다.', NEW.bill_id;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER payments_out_insert_check BEFORE INSERT ON payments_out
  FOR EACH ROW EXECUTE FUNCTION payment_out_insert_check();

-- 상태는 앞으로만 간다. 상태에 딸린 칸 말고는 바뀌지 않고, 한 번 적은 승인도 바뀌지 않는다.
CREATE FUNCTION payment_out_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  moving text[] := '{status,approved_by,approved_at,sent_on,bank_ref,booked_on,done_by,stop_reason}';
BEGIN
  IF to_jsonb(NEW) - moving IS DISTINCT FROM to_jsonb(OLD) - moving THEN
    RAISE EXCEPTION '지급(%)의 금액과 명세서는 바꿀 수 없습니다.', OLD.id;
  END IF;
  IF (OLD.status, NEW.status) NOT IN (('requested', 'approved'), ('requested', 'stopped'), ('approved', 'done'), ('approved', 'stopped')) THEN
    RAISE EXCEPTION '지급(%)의 상태를 % 에서 % 로 바꿀 수 없습니다.', OLD.id, OLD.status, NEW.status;
  END IF;
  IF NEW.status = 'approved' AND NEW.approved_by IS NULL THEN
    RAISE EXCEPTION '지급(%)을 승인한 사람이 없습니다.', OLD.id;
  END IF;
  IF NEW.status <> 'approved' AND (NEW.approved_by, NEW.approved_at) IS DISTINCT FROM (OLD.approved_by, OLD.approved_at) THEN
    RAISE EXCEPTION '지급(%)의 승인 기록은 바꿀 수 없습니다.', OLD.id;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER payments_out_guard BEFORE UPDATE ON payments_out
  FOR EACH ROW EXECUTE FUNCTION payment_out_guard();

-- 장부에 넣은 날은 마감한 달일 수 없다. 실제로 보낸 날(sent_on)은 보지 않는다.
CREATE TRIGGER payments_out_month_open BEFORE UPDATE ON payments_out
  FOR EACH ROW WHEN (NEW.status = 'done') EXECUTE FUNCTION refuse_closed_month('booked_on');
