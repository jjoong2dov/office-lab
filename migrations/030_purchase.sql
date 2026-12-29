-- 30편: 발주와 입고. 재고는 입고를 확정하는 순간에만 늘어난다.
-- 받은 수량과 남은 수량은 저장하지 않는다. 언제나 함수 received_qty 로 센다.
-- 며칠 안에 취소할 수 있는지(3일)는 DB 가 보지 않는다. src/return-rules.js 가 판단한다.

-- 발주 요청을 올릴 때 고른 품목과 거래처의 번호. 문서에는 글자만 있으므로, 결재 중에 이름이 바뀌어도 같은 것을 찾으려고 적어 둔다.
-- 외래 키를 걸지 않는다. 걸면 반려된 요청 때문에 거래가 없는 품목·거래처도 영영 지울 수 없다. 지워졌으면 마지막 승인이 막힌다.
CREATE TABLE purchase_requests (
  doc_id     bigint PRIMARY KEY REFERENCES approval_docs(id),
  item_id    bigint NOT NULL,
  partner_id bigint NOT NULL
);
CREATE TRIGGER purchase_requests_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON purchase_requests
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();

-- 연도마다 마지막으로 쓴 발주 순번 (27편의 주문 번호와 같은 방법)
CREATE TABLE purchase_order_counters (
  year    int PRIMARY KEY,
  last_no int NOT NULL CHECK (last_no >= 1)
);

-- 발주 하나에 품목 하나. partner_name, item_name, unit 은 승인하는 순간의 값이다. doc_id 가 NULL 이면 결재 화면을 거치지 않은 처음 자료다.
CREATE TABLE purchase_orders (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  po_no        text NOT NULL UNIQUE,
  doc_id       bigint NULL UNIQUE REFERENCES approval_docs(id),
  partner_id   bigint NOT NULL REFERENCES partners(id),
  partner_name text NOT NULL CHECK (partner_name <> ''),
  item_id      bigint NOT NULL REFERENCES items(id),
  item_name    text NOT NULL CHECK (item_name <> ''),
  unit         text NOT NULL CHECK (unit <> ''),
  qty          integer NOT NULL CHECK (qty > 0),
  unit_price   bigint NOT NULL CHECK (unit_price > 0),
  ordered_on   date NOT NULL,
  status       text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done', 'closed')),
  close_reason text NULL CHECK (char_length(close_reason) <= 200 AND close_reason ~ '\S'),
  closed_by    bigint NULL REFERENCES users(id),
  closed_at    timestamptz NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT purchase_orders_closed_at_check CHECK ((status = 'open') = (closed_at IS NULL)),
  CONSTRAINT purchase_orders_reason_check CHECK ((status = 'closed') = (close_reason IS NOT NULL)),
  CONSTRAINT purchase_orders_closed_by_check CHECK ((status = 'closed') = (closed_by IS NOT NULL))
);
CREATE INDEX purchase_orders_partner_idx ON purchase_orders(partner_id);
CREATE INDEX purchase_orders_item_idx ON purchase_orders(item_id);

-- 확정한 입고. damaged_qty 는 상해서 돌려보낸 수량이고 qty 에 들어 있지 않다.
CREATE TABLE receipts (
  id                bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  purchase_order_id bigint NOT NULL REFERENCES purchase_orders(id),
  warehouse_id      bigint NOT NULL REFERENCES warehouses(id),
  received_on       date NOT NULL,
  qty               integer NOT NULL CHECK (qty >= 0),
  damaged_qty       integer NOT NULL DEFAULT 0 CHECK (damaged_qty >= 0),
  note              text NOT NULL DEFAULT '' CHECK (char_length(note) <= 200),
  received_by       bigint NOT NULL REFERENCES users(id),
  submit_key        uuid NOT NULL UNIQUE,
  created_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT receipts_some_check CHECK (qty > 0 OR damaged_qty > 0),
  CONSTRAINT receipts_damaged_note_check CHECK (damaged_qty = 0 OR note ~ '\S')
);
CREATE INDEX receipts_purchase_order_idx ON receipts(purchase_order_id);

-- 입고 전체의 취소. 입고마다 하나다.
CREATE TABLE receipt_cancels (
  receipt_id   bigint PRIMARY KEY REFERENCES receipts(id),
  reason       text NOT NULL CHECK (char_length(reason) <= 200 AND reason ~ '\S'),
  cancelled_by bigint NOT NULL REFERENCES users(id),
  cancelled_on date NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE TRIGGER purchase_orders_no_delete BEFORE DELETE OR TRUNCATE ON purchase_orders
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();
CREATE TRIGGER receipts_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON receipts
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();
CREATE TRIGGER receipt_cancels_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON receipt_cancels
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();

-- 발주의 받은 수량. 취소한 입고는 뺀다. 상해서 돌려보낸 것은 들어 있지 않다. 앱도 아래의 트리거도 이 함수로만 센다.
CREATE FUNCTION received_qty(order_id bigint) RETURNS bigint LANGUAGE sql STABLE AS $$
  SELECT coalesce(sum(r.qty), 0)
    FROM receipts r
   WHERE r.purchase_order_id = order_id
     AND NOT EXISTS (SELECT 1 FROM receipt_cancels c WHERE c.receipt_id = r.id)
$$;

-- ── 발주 ─────────────────────────────────────
-- 결재 문서가 있으면 모두 승인된 문서여야 한다. 결재를 끝내는 그 트랜잭션에서는 문서가 먼저 approved 가 된다.
CREATE FUNCTION purchase_order_doc_check() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM approval_docs d JOIN approval_forms f ON f.id = d.form_id
     WHERE d.id = NEW.doc_id AND d.status = 'approved' AND f.code = 'PO_REQ') THEN
    RAISE EXCEPTION '결재가 끝난 발주 요청(%)이 아닙니다.', NEW.doc_id;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER purchase_orders_doc_check BEFORE INSERT ON purchase_orders
  FOR EACH ROW WHEN (NEW.doc_id IS NOT NULL) EXECUTE FUNCTION purchase_order_doc_check();

-- 바뀌는 것은 상태와 그에 딸린 세 칸뿐이다. 완료는 다 받았을 때만, 완료에서 진행 중으로는 입고가 취소되어 남은 수량이 생겼을 때만. 마무리는 끝이다.
CREATE FUNCTION purchase_order_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF to_jsonb(NEW) - '{status,close_reason,closed_by,closed_at}'::text[]
     IS DISTINCT FROM to_jsonb(OLD) - '{status,close_reason,closed_by,closed_at}'::text[] THEN
    RAISE EXCEPTION '발주(%)의 내용은 바꿀 수 없습니다.', OLD.id;
  END IF;
  IF NOT ((OLD.status = 'open' AND NEW.status = 'done' AND received_qty(OLD.id) = OLD.qty)
          OR (OLD.status = 'open' AND NEW.status = 'closed')
          OR (OLD.status = 'done' AND NEW.status = 'open' AND received_qty(OLD.id) < OLD.qty)) THEN
    RAISE EXCEPTION '발주(%)의 상태를 % 에서 % 로 바꿀 수 없습니다.', OLD.id, OLD.status, NEW.status;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER purchase_orders_guard BEFORE UPDATE ON purchase_orders
  FOR EACH ROW EXECUTE FUNCTION purchase_order_guard();

-- ── 입고와 취소 ─────────────────────────────────
-- 둘 다 발주 줄을 잠그고 본다. 앱은 이미 잠그고 들어오므로 기다리지 않는다.
CREATE FUNCTION receipt_check() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  po purchase_orders;
BEGIN
  SELECT * INTO po FROM purchase_orders WHERE id = NEW.purchase_order_id FOR UPDATE;
  IF po.status <> 'open' THEN
    RAISE EXCEPTION '끝난 발주(%)는 더 받을 수 없습니다.', po.id;
  END IF;
  IF NEW.received_on < po.ordered_on THEN
    RAISE EXCEPTION '발주(%) 날짜보다 이르게 받을 수 없습니다.', po.id;
  END IF;
  IF received_qty(po.id) + NEW.qty > po.qty THEN
    RAISE EXCEPTION '발주(%)의 남은 수량보다 많이 받을 수 없습니다.', po.id;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER receipts_check BEFORE INSERT ON receipts
  FOR EACH ROW EXECUTE FUNCTION receipt_check();

CREATE FUNCTION receipt_cancel_check() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM 1 FROM purchase_orders p JOIN receipts r ON r.purchase_order_id = p.id WHERE r.id = NEW.receipt_id FOR UPDATE OF p;
  IF NEW.cancelled_on < (SELECT received_on FROM receipts WHERE id = NEW.receipt_id) THEN
    RAISE EXCEPTION '입고(%)를 받은 날보다 이르게 취소할 수 없습니다.', NEW.receipt_id;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER receipt_cancels_check BEFORE INSERT ON receipt_cancels
  FOR EACH ROW EXECUTE FUNCTION receipt_cancel_check();

-- ── 재고 기록 ──────────────────────────────────
-- receive 는 입고, receive_cancel 은 그 취소의 줄이다. 메모와 이유는 저쪽 표에 있다.
ALTER TABLE stock_entries ADD COLUMN receipt_id bigint NULL REFERENCES receipts(id);
ALTER TABLE stock_entries DROP CONSTRAINT stock_entries_kind_check;
ALTER TABLE stock_entries ADD CONSTRAINT stock_entries_kind_check
  CHECK (kind IN ('opening', 'in', 'out', 'ship', 'ship_cancel', 'return', 'receive', 'receive_cancel'));
ALTER TABLE stock_entries ADD CONSTRAINT stock_entries_receipt_check CHECK ((kind IN ('receive', 'receive_cancel')) = (receipt_id IS NOT NULL));
ALTER TABLE stock_entries DROP CONSTRAINT stock_entries_sign_check;
ALTER TABLE stock_entries ADD CONSTRAINT stock_entries_sign_check CHECK (
  CASE kind
    WHEN 'opening' THEN reverses_id IS NULL
    WHEN 'in'   THEN CASE WHEN reverses_id IS NULL THEN qty > 0 ELSE qty < 0 END
    WHEN 'out'  THEN CASE WHEN reverses_id IS NULL THEN qty < 0 ELSE qty > 0 END
    WHEN 'ship' THEN reverses_id IS NULL AND qty < 0
    WHEN 'ship_cancel' THEN reverses_id IS NULL AND qty > 0
    WHEN 'return' THEN reverses_id IS NULL AND qty > 0
    WHEN 'receive' THEN reverses_id IS NULL AND qty > 0
    WHEN 'receive_cancel' THEN reverses_id IS NULL AND qty < 0
  END);
ALTER TABLE stock_entries DROP CONSTRAINT stock_entries_note_check;
ALTER TABLE stock_entries ADD CONSTRAINT stock_entries_note_check
  CHECK (char_length(note) <= 200 AND (kind NOT IN ('in', 'out') OR note ~ '\S'));
CREATE UNIQUE INDEX stock_entries_one_per_receipt ON stock_entries(receipt_id, kind) WHERE receipt_id IS NOT NULL;

-- 입고와 재고 줄의 짝. 트랜잭션이 끝날 때 본다. 취소됐으면 같은 날짜·창고의 반대 줄도 있어야 하고, 받은 수량이 0 이면 재고 줄이 없어야 한다.
CREATE FUNCTION receipt_stock_match() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (
    SELECT 1
      FROM (SELECT k.kind, p.item_id, r.warehouse_id, r.received_on AS on_day, k.sign * r.qty AS qty
              FROM receipts r JOIN purchase_orders p ON p.id = r.purchase_order_id
              JOIN (VALUES ('receive', 1), ('receive_cancel', -1)) AS k(kind, sign)
                ON k.kind = 'receive' OR EXISTS (SELECT 1 FROM receipt_cancels c WHERE c.receipt_id = r.id)
             WHERE r.id = NEW.receipt_id AND r.qty > 0) a
      FULL JOIN (SELECT kind, item_id, warehouse_id, on_day, qty FROM stock_entries WHERE receipt_id = NEW.receipt_id) b
        USING (kind, item_id, warehouse_id, on_day, qty)
     WHERE a.item_id IS NULL OR b.item_id IS NULL) THEN
    RAISE EXCEPTION '입고(%)와 재고 기록이 맞지 않습니다.', NEW.receipt_id;
  END IF;
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER receipt_cancels_stock_match AFTER INSERT ON receipt_cancels
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION receipt_stock_match();
CREATE CONSTRAINT TRIGGER stock_entries_receipt_match AFTER INSERT ON stock_entries
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.receipt_id IS NOT NULL) EXECUTE FUNCTION receipt_stock_match();

-- 입고만 넣고 재고 줄을 빠뜨린 것. 위의 함수는 receipt_id 칸으로 보므로 receipts 에는 따로 둔다.
CREATE FUNCTION receipt_has_stock() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM stock_entries WHERE receipt_id = NEW.id AND kind = 'receive') THEN
    RAISE EXCEPTION '입고(%)의 재고 기록이 없습니다.', NEW.id;
  END IF;
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER receipts_has_stock AFTER INSERT ON receipts
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.qty > 0) EXECUTE FUNCTION receipt_has_stock();

-- 발주도 품목의 거래다. 재고 기록이 없어도 발주가 있으면 코드와 단위를 바꿀 수 없다.
CREATE OR REPLACE FUNCTION item_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM stock_entries WHERE item_id = OLD.id)
     OR EXISTS (SELECT 1 FROM sales_order_lines WHERE item_id = OLD.id)
     OR EXISTS (SELECT 1 FROM purchase_orders WHERE item_id = OLD.id) THEN
    RAISE EXCEPTION '거래가 있는 품목(%)의 코드와 단위는 바꿀 수 없습니다.', OLD.id;
  END IF;
  RETURN NEW;
END;
$$;
