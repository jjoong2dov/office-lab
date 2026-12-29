-- 29편: 출하 취소와 반품. 지난 기록은 고치지 않고 반대 기록을 더한다.
-- 며칠 안인지(3일, 14일)는 DB 가 보지 않는다. src/return-rules.js 가 판단한다.

-- 출하 전체의 취소. 출하마다 하나다.
CREATE TABLE shipment_cancels (
  shipment_id  bigint PRIMARY KEY REFERENCES shipments(id),
  reason       text NOT NULL CHECK (char_length(reason) <= 200 AND reason ~ '\S'),
  cancelled_by bigint NOT NULL REFERENCES users(id),
  cancelled_on date NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE returns (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  shipment_id bigint NOT NULL REFERENCES shipments(id),
  returned_on date NOT NULL,
  reason      text NOT NULL CHECK (char_length(reason) <= 200 AND reason ~ '\S'),
  received_by bigint NOT NULL REFERENCES users(id),
  submit_key  uuid NOT NULL UNIQUE,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX returns_shipment_idx ON returns(shipment_id);

CREATE TABLE return_lines (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  return_id     bigint NOT NULL REFERENCES returns(id),
  order_line_id bigint NOT NULL REFERENCES sales_order_lines(id),
  qty           integer NOT NULL CHECK (qty > 0),
  UNIQUE (return_id, order_line_id)
);
CREATE INDEX return_lines_order_line_idx ON return_lines(order_line_id);

-- 살펴본 결과. 줄이 없으면 아직 검수 대기다. 반품 줄마다 한 번만 정한다.
CREATE TABLE return_checks (
  return_line_id bigint PRIMARY KEY REFERENCES return_lines(id),
  restock_qty    integer NOT NULL CHECK (restock_qty >= 0),
  discard_qty    integer NOT NULL CHECK (discard_qty >= 0),
  checked_by     bigint NOT NULL REFERENCES users(id),
  checked_on     date NOT NULL,
  note           text NOT NULL DEFAULT '' CHECK (char_length(note) <= 200),
  CONSTRAINT return_checks_discard_note_check CHECK (discard_qty = 0 OR note ~ '\S')
);

-- 모두 추가만 한다 (27편의 함수를 같이 쓴다).
CREATE TRIGGER shipment_cancels_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON shipment_cancels
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();
CREATE TRIGGER returns_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON returns
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();
CREATE TRIGGER return_lines_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON return_lines
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();
CREATE TRIGGER return_checks_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON return_checks
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();

-- ── 보낸 수량 ──────────────────────────────────
-- 주문 줄의 보낸 수량. 취소된 출하는 빼고, 반품은 빼지 않는다. 앱도 DB 의 트리거도 이 함수로만 센다.
CREATE FUNCTION shipped_qty(line_id bigint) RETURNS bigint LANGUAGE sql STABLE AS $$
  SELECT coalesce(sum(sl.qty), 0)
    FROM shipment_lines sl
   WHERE sl.order_line_id = line_id
     AND NOT EXISTS (SELECT 1 FROM shipment_cancels c WHERE c.shipment_id = sl.shipment_id)
$$;

-- 27편의 확인에서 보낸 수량을 세는 곳만 바뀐다.
CREATE OR REPLACE FUNCTION shipment_line_check() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  ordered integer;
BEGIN
  PERFORM 1 FROM sales_orders o JOIN shipments s ON s.order_id = o.id WHERE s.id = NEW.shipment_id FOR UPDATE OF o;
  SELECT l.qty INTO ordered
    FROM sales_order_lines l JOIN shipments s ON s.order_id = l.order_id
   WHERE l.id = NEW.order_line_id AND s.id = NEW.shipment_id;
  IF ordered IS NULL THEN
    RAISE EXCEPTION '출하(%)의 주문에 없는 줄(%)입니다.', NEW.shipment_id, NEW.order_line_id;
  END IF;
  IF shipped_qty(NEW.order_line_id) + NEW.qty > ordered THEN
    RAISE EXCEPTION '주문 줄(%)의 남은 수량보다 많이 보낼 수 없습니다.', NEW.order_line_id;
  END IF;
  RETURN NEW;
END;
$$;

-- 완료된 주문은 출하가 취소되어 남은 수량이 다시 생겼을 때만 진행 중으로 돌아간다. 마무리·취소한 주문은 그대로 끝이다.
CREATE OR REPLACE FUNCTION sales_order_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status <> 'open' AND NOT (
    OLD.status = 'done' AND NEW.status = 'open'
    AND EXISTS (SELECT 1 FROM sales_order_lines l WHERE l.order_id = OLD.id AND shipped_qty(l.id) < l.qty)) THEN
    RAISE EXCEPTION '끝난 주문(%)은 바꿀 수 없습니다.', OLD.id;
  END IF;
  IF (NEW.id, NEW.order_no, NEW.partner_id, NEW.partner_name, NEW.ordered_on, NEW.created_by, NEW.submit_key, NEW.created_at)
     IS DISTINCT FROM
     (OLD.id, OLD.order_no, OLD.partner_id, OLD.partner_name, OLD.ordered_on, OLD.created_by, OLD.submit_key, OLD.created_at) THEN
    RAISE EXCEPTION '주문(%)의 내용은 바꿀 수 없습니다.', OLD.id;
  END IF;
  RETURN NEW;
END;
$$;

-- ── 취소와 반품은 한 출하에 같이 있을 수 없다 ───────────────
-- 둘 다 주문 줄을 잠그고 본다. 앱은 이미 잠그고 들어오므로 기다리지 않는다.
CREATE FUNCTION shipment_cancel_check() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM 1 FROM sales_orders o JOIN shipments s ON s.order_id = o.id WHERE s.id = NEW.shipment_id FOR UPDATE OF o;
  IF EXISTS (SELECT 1 FROM returns WHERE shipment_id = NEW.shipment_id) THEN
    RAISE EXCEPTION '반품이 있는 출하(%)는 취소할 수 없습니다.', NEW.shipment_id;
  END IF;
  IF NEW.cancelled_on < (SELECT shipped_on FROM shipments WHERE id = NEW.shipment_id) THEN
    RAISE EXCEPTION '출하(%)를 보낸 날보다 이르게 취소할 수 없습니다.', NEW.shipment_id;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER shipment_cancels_check BEFORE INSERT ON shipment_cancels
  FOR EACH ROW EXECUTE FUNCTION shipment_cancel_check();

CREATE FUNCTION return_check() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM 1 FROM sales_orders o JOIN shipments s ON s.order_id = o.id WHERE s.id = NEW.shipment_id FOR UPDATE OF o;
  IF EXISTS (SELECT 1 FROM shipment_cancels WHERE shipment_id = NEW.shipment_id) THEN
    RAISE EXCEPTION '취소된 출하(%)는 반품을 받을 수 없습니다.', NEW.shipment_id;
  END IF;
  IF NEW.returned_on < (SELECT shipped_on FROM shipments WHERE id = NEW.shipment_id) THEN
    RAISE EXCEPTION '출하(%)를 보낸 날보다 이르게 반품받을 수 없습니다.', NEW.shipment_id;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER returns_check BEFORE INSERT ON returns
  FOR EACH ROW EXECUTE FUNCTION return_check();

-- 반품 줄은 그 출하에 있는 줄이어야 하고, 반품의 합은 그 출하에서 보낸 수량을 넘을 수 없다.
CREATE FUNCTION return_line_check() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  sid  bigint;
  sent integer;
  back bigint;
BEGIN
  SELECT shipment_id INTO sid FROM returns WHERE id = NEW.return_id;
  PERFORM 1 FROM sales_orders o JOIN shipments s ON s.order_id = o.id WHERE s.id = sid FOR UPDATE OF o;
  SELECT qty INTO sent FROM shipment_lines WHERE shipment_id = sid AND order_line_id = NEW.order_line_id;
  IF sent IS NULL THEN
    RAISE EXCEPTION '출하(%)에 없는 줄(%)입니다.', sid, NEW.order_line_id;
  END IF;
  SELECT coalesce(sum(l.qty), 0) INTO back
    FROM return_lines l JOIN returns r ON r.id = l.return_id WHERE r.shipment_id = sid AND l.order_line_id = NEW.order_line_id;
  IF back + NEW.qty > sent THEN
    RAISE EXCEPTION '출하(%)에서 보낸 수량보다 많이 반품받을 수 없습니다.', sid;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER return_lines_check BEFORE INSERT ON return_lines
  FOR EACH ROW EXECUTE FUNCTION return_line_check();

-- 줄이 하나도 없는 반품은 저장되지 않는다.
CREATE FUNCTION return_has_lines() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM return_lines WHERE return_id = NEW.id) THEN
    RAISE EXCEPTION '반품(%)에 줄이 없습니다.', NEW.id;
  END IF;
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER returns_has_lines AFTER INSERT ON returns
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION return_has_lines();

-- 재고로와 폐기의 합은 반품 수량과 같다.
CREATE FUNCTION return_check_total() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM return_lines l JOIN returns r ON r.id = l.return_id
     WHERE l.id = NEW.return_line_id AND l.qty = NEW.restock_qty + NEW.discard_qty AND r.returned_on <= NEW.checked_on) THEN
    RAISE EXCEPTION '반품 줄(%)의 수량이나 날짜가 검수와 맞지 않습니다.', NEW.return_line_id;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER return_checks_total BEFORE INSERT ON return_checks
  FOR EACH ROW EXECUTE FUNCTION return_check_total();

-- ── 재고 기록 ──────────────────────────────────
-- ship_cancel 은 취소된 출하의 줄, return 은 살펴보고 재고로 돌린 반품의 줄이다. 이유는 저쪽 표에 있다.
ALTER TABLE stock_entries ADD COLUMN return_line_id bigint NULL UNIQUE REFERENCES return_lines(id);
ALTER TABLE stock_entries DROP CONSTRAINT stock_entries_kind_check;
ALTER TABLE stock_entries ADD CONSTRAINT stock_entries_kind_check
  CHECK (kind IN ('opening', 'in', 'out', 'ship', 'ship_cancel', 'return'));
ALTER TABLE stock_entries DROP CONSTRAINT stock_entries_shipment_check;
ALTER TABLE stock_entries ADD CONSTRAINT stock_entries_shipment_check CHECK ((kind IN ('ship', 'ship_cancel')) = (shipment_id IS NOT NULL));
ALTER TABLE stock_entries ADD CONSTRAINT stock_entries_return_check CHECK ((kind = 'return') = (return_line_id IS NOT NULL));
ALTER TABLE stock_entries DROP CONSTRAINT stock_entries_sign_check;
ALTER TABLE stock_entries ADD CONSTRAINT stock_entries_sign_check CHECK (
  CASE kind
    WHEN 'opening' THEN reverses_id IS NULL
    WHEN 'in'   THEN CASE WHEN reverses_id IS NULL THEN qty > 0 ELSE qty < 0 END
    WHEN 'out'  THEN CASE WHEN reverses_id IS NULL THEN qty < 0 ELSE qty > 0 END
    WHEN 'ship' THEN reverses_id IS NULL AND qty < 0
    WHEN 'ship_cancel' THEN reverses_id IS NULL AND qty > 0
    WHEN 'return' THEN reverses_id IS NULL AND qty > 0
  END);
ALTER TABLE stock_entries DROP CONSTRAINT stock_entries_note_check;
ALTER TABLE stock_entries ADD CONSTRAINT stock_entries_note_check
  CHECK (char_length(note) <= 200 AND (kind IN ('opening', 'ship', 'ship_cancel', 'return') OR note ~ '\S'));
DROP INDEX stock_entries_one_per_shipment;
CREATE UNIQUE INDEX stock_entries_one_per_shipment ON stock_entries(shipment_id, item_id, kind) WHERE shipment_id IS NOT NULL;

-- 출하의 줄과 재고 줄의 짝. 취소됐으면 같은 날짜·창고의 반대 줄도 하나씩 있어야 한다.
CREATE OR REPLACE FUNCTION shipment_stock_match() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (
    SELECT 1
      FROM (SELECT k.kind, l.item_id, s.warehouse_id, s.shipped_on AS on_day, k.sign * sl.qty AS qty
              FROM shipment_lines sl JOIN shipments s ON s.id = sl.shipment_id JOIN sales_order_lines l ON l.id = sl.order_line_id
              JOIN (VALUES ('ship', -1), ('ship_cancel', 1)) AS k(kind, sign)
                ON k.kind = 'ship' OR EXISTS (SELECT 1 FROM shipment_cancels c WHERE c.shipment_id = s.id)
             WHERE sl.shipment_id = NEW.shipment_id) a
      FULL JOIN (SELECT kind, item_id, warehouse_id, on_day, qty FROM stock_entries WHERE shipment_id = NEW.shipment_id) b
        USING (kind, item_id, warehouse_id, on_day, qty)
     WHERE a.item_id IS NULL OR b.item_id IS NULL) THEN
    RAISE EXCEPTION '출하(%)의 줄과 재고 기록이 맞지 않습니다.', NEW.shipment_id;
  END IF;
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER shipment_cancels_stock_match AFTER INSERT ON shipment_cancels
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION shipment_stock_match();

-- 재고로 정한 수량만큼만 재고 줄이 있어야 한다. 살펴보지 않은 반품은 재고 줄을 가질 수 없다.
CREATE FUNCTION return_stock_match() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (
    SELECT 1
      FROM (SELECT o.item_id, s.warehouse_id, c.checked_on AS on_day, c.restock_qty AS qty
              FROM return_checks c JOIN return_lines l ON l.id = c.return_line_id JOIN returns r ON r.id = l.return_id
              JOIN shipments s ON s.id = r.shipment_id JOIN sales_order_lines o ON o.id = l.order_line_id
             WHERE c.return_line_id = NEW.return_line_id AND c.restock_qty > 0) a
      FULL JOIN (SELECT item_id, warehouse_id, on_day, qty FROM stock_entries WHERE return_line_id = NEW.return_line_id) b
        USING (item_id, warehouse_id, on_day, qty)
     WHERE a.item_id IS NULL OR b.item_id IS NULL) THEN
    RAISE EXCEPTION '반품 줄(%)의 검수와 재고 기록이 맞지 않습니다.', NEW.return_line_id;
  END IF;
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER return_checks_stock_match AFTER INSERT ON return_checks
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION return_stock_match();
CREATE CONSTRAINT TRIGGER stock_entries_return_match AFTER INSERT ON stock_entries
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.return_line_id IS NOT NULL) EXECUTE FUNCTION return_stock_match();

-- ── 판매의 반대 기록 ─────────────────────────────
-- sale 은 여전히 출하마다 하나. cancel 은 출하마다 하나, return 은 반품마다 하나.
ALTER TABLE sales DROP CONSTRAINT sales_kind_check;
ALTER TABLE sales ADD CONSTRAINT sales_kind_check CHECK (kind IN ('sale', 'cancel', 'return'));
ALTER TABLE sales DROP CONSTRAINT sales_shipment_id_key;
CREATE UNIQUE INDEX sales_one_sale_per_shipment ON sales(shipment_id) WHERE kind = 'sale';
CREATE UNIQUE INDEX sales_one_cancel_per_shipment ON sales(shipment_id) WHERE kind = 'cancel';
CREATE INDEX sales_shipment_idx ON sales(shipment_id);
ALTER TABLE sales ADD COLUMN reverses_sale_id bigint NULL REFERENCES sales(id);
CREATE INDEX sales_reverses_idx ON sales(reverses_sale_id);
ALTER TABLE sales ADD COLUMN return_id bigint NULL UNIQUE REFERENCES returns(id);
ALTER TABLE sales DROP CONSTRAINT sales_amount_check;
ALTER TABLE sales ADD CONSTRAINT sales_amount_check CHECK (CASE kind WHEN 'sale' THEN amount > 0 ELSE amount < 0 END);
ALTER TABLE sales ADD CONSTRAINT sales_reverses_check CHECK ((kind = 'sale') = (reverses_sale_id IS NULL));
ALTER TABLE sales ADD CONSTRAINT sales_return_check CHECK ((kind = 'return') = (return_id IS NOT NULL));
ALTER TABLE sale_lines DROP CONSTRAINT sale_lines_qty_check;
ALTER TABLE sale_lines ADD CONSTRAINT sale_lines_qty_check CHECK (qty <> 0);   -- 부호는 아래 함수가 본다

-- sale 은 출하와 주문의 값 그대로, cancel 은 원래 판매의 반대, return 은 원래 판매의 단가로 반품 수량만큼 반대여야 한다.
CREATE OR REPLACE FUNCTION sale_matches_shipment() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  sid bigint;
BEGIN
  IF TG_TABLE_NAME = 'sales' THEN sid := NEW.id; ELSE sid := NEW.sale_id; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM sales a JOIN shipments s ON s.id = a.shipment_id JOIN sales_orders o ON o.id = s.order_id
     WHERE a.id = sid AND (a.order_id, a.partner_id, a.partner_name) = (o.id, o.partner_id, o.partner_name)
       AND (a.kind <> 'sale' OR a.sold_on = s.shipped_on)) THEN
    RAISE EXCEPTION '판매(%)의 주문·거래처·날짜가 출하와 맞지 않습니다.', sid;
  END IF;
  IF EXISTS (
    SELECT 1 FROM sales a
     WHERE a.id = sid AND a.kind <> 'sale'
       AND NOT (
         EXISTS (SELECT 1 FROM sales s WHERE s.id = a.reverses_sale_id AND s.kind = 'sale' AND s.shipment_id = a.shipment_id AND s.sold_on <= a.sold_on)
         AND CASE a.kind
           WHEN 'cancel' THEN EXISTS (SELECT 1 FROM shipment_cancels c WHERE c.shipment_id = a.shipment_id)
           ELSE EXISTS (SELECT 1 FROM returns r WHERE r.id = a.return_id AND r.shipment_id = a.shipment_id) END)) THEN
    RAISE EXCEPTION '판매의 반대 기록(%)이 원래 판매나 취소·반품과 맞지 않습니다.', sid;
  END IF;
  IF EXISTS (
    SELECT 1
      FROM (SELECT sl.order_line_id, l.item_id, l.item_name, l.unit, sl.qty, l.unit_price, true AS wanted
              FROM sales a JOIN shipment_lines sl ON sl.shipment_id = a.shipment_id JOIN sales_order_lines l ON l.id = sl.order_line_id
             WHERE a.id = sid AND a.kind = 'sale'
            UNION ALL
            SELECT l.order_line_id, l.item_id, l.item_name, l.unit, -l.qty, l.unit_price, true
              FROM sales a JOIN sale_lines l ON l.sale_id = a.reverses_sale_id
             WHERE a.id = sid AND a.kind = 'cancel'
            UNION ALL
            SELECT l.order_line_id, l.item_id, l.item_name, l.unit, -b.qty, l.unit_price, true
              FROM sales a JOIN return_lines b ON b.return_id = a.return_id
              JOIN sale_lines l ON l.sale_id = a.reverses_sale_id AND l.order_line_id = b.order_line_id
             WHERE a.id = sid AND a.kind = 'return') x
      FULL JOIN (SELECT order_line_id, item_id, item_name, unit, qty, unit_price, true AS written FROM sale_lines WHERE sale_id = sid) y
        USING (order_line_id, item_id, item_name, unit, qty, unit_price)
     WHERE x.wanted IS NULL OR y.written IS NULL) THEN
    RAISE EXCEPTION '판매(%)의 줄이 있어야 할 줄과 맞지 않습니다.', sid;
  END IF;
  IF (SELECT amount FROM sales WHERE id = sid) IS DISTINCT FROM (SELECT sum(amount) FROM sale_lines WHERE sale_id = sid) THEN
    RAISE EXCEPTION '판매(%)의 금액이 줄의 합과 다릅니다.', sid;
  END IF;
  RETURN NULL;
END;
$$;

-- 판매로 적은 출하가 취소되거나 반품되면 반대 기록이 빠질 수 없다. 어느 쪽을 나중에 넣어도 트랜잭션이 끝날 때 본다.
CREATE FUNCTION sale_reversals_complete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM sales WHERE shipment_id = NEW.shipment_id AND kind = 'sale') AND (
    (EXISTS (SELECT 1 FROM shipment_cancels WHERE shipment_id = NEW.shipment_id)
      AND NOT EXISTS (SELECT 1 FROM sales WHERE shipment_id = NEW.shipment_id AND kind = 'cancel'))
    OR EXISTS (SELECT 1 FROM returns r WHERE r.shipment_id = NEW.shipment_id
      AND NOT EXISTS (SELECT 1 FROM sales a WHERE a.return_id = r.id))) THEN
    RAISE EXCEPTION '출하(%)의 취소나 반품에 판매의 반대 기록이 없습니다.', NEW.shipment_id;
  END IF;
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER sales_reversals_complete AFTER INSERT ON sales
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.kind = 'sale') EXECUTE FUNCTION sale_reversals_complete();
CREATE CONSTRAINT TRIGGER shipment_cancels_sale_reversed AFTER INSERT ON shipment_cancels
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION sale_reversals_complete();
CREATE CONSTRAINT TRIGGER returns_sale_reversed AFTER INSERT ON returns
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION sale_reversals_complete();
