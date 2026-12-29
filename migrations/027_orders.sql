-- 27편: 주문과 출하. 재고는 출하를 확정하는 순간에만 줄어든다.
-- 보낸 수량과 남은 수량은 저장하지 않는다. 언제나 shipment_lines 의 합으로 센다.

-- 연도마다 마지막으로 쓴 주문 순번. 15편의 문서번호와 같은 방법이다 (시퀀스는 되돌려져도 값을 써 버려 빈 번호가 생긴다).
CREATE TABLE sales_order_counters (
  year    int PRIMARY KEY,
  last_no int NOT NULL CHECK (last_no >= 1)
);

-- partner_name 은 주문할 때의 거래처 이름이다.
CREATE TABLE sales_orders (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  order_no     text NOT NULL UNIQUE,
  partner_id   bigint NOT NULL REFERENCES partners(id),
  partner_name text NOT NULL CHECK (partner_name <> ''),
  ordered_on   date NOT NULL,
  status       text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done', 'closed', 'cancelled')),
  close_reason text NULL CHECK (char_length(close_reason) <= 200 AND close_reason ~ '\S'),
  created_by   bigint NOT NULL REFERENCES users(id),
  closed_at    timestamptz NULL,
  submit_key   uuid NOT NULL UNIQUE,
  created_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT sales_orders_closed_at_check CHECK ((status = 'open') = (closed_at IS NULL)),
  CONSTRAINT sales_orders_reason_check CHECK ((status IN ('closed', 'cancelled')) = (close_reason IS NOT NULL))
);
CREATE INDEX sales_orders_partner_idx ON sales_orders(partner_id);

-- 주문에서 바뀌는 것은 상태와 그에 딸린 두 칸뿐이고, 진행 중에서 한 번만 바뀐다.
CREATE FUNCTION sales_order_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status <> 'open' THEN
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
CREATE TRIGGER sales_orders_guard BEFORE UPDATE ON sales_orders
  FOR EACH ROW EXECUTE FUNCTION sales_order_guard();

-- item_name 과 unit 은 주문할 때의 값이다.
CREATE TABLE sales_order_lines (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  order_id   bigint NOT NULL REFERENCES sales_orders(id),
  line_no    integer NOT NULL CHECK (line_no >= 1),
  item_id    bigint NOT NULL REFERENCES items(id),
  item_name  text NOT NULL CHECK (item_name <> ''),
  unit       text NOT NULL CHECK (unit <> ''),
  qty        integer NOT NULL CHECK (qty > 0),
  unit_price bigint NOT NULL CHECK (unit_price > 0),
  UNIQUE (order_id, line_no),
  UNIQUE (order_id, item_id)
);
CREATE INDEX sales_order_lines_item_idx ON sales_order_lines(item_id);

CREATE TABLE shipments (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  order_id     bigint NOT NULL REFERENCES sales_orders(id),
  warehouse_id bigint NOT NULL REFERENCES warehouses(id),
  shipped_on   date NOT NULL,
  confirmed_by bigint NOT NULL REFERENCES users(id),
  submit_key   uuid NOT NULL UNIQUE,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX shipments_order_idx ON shipments(order_id);

CREATE TABLE shipment_lines (
  shipment_id   bigint NOT NULL REFERENCES shipments(id),
  order_line_id bigint NOT NULL REFERENCES sales_order_lines(id),
  qty           integer NOT NULL CHECK (qty > 0),
  UNIQUE (shipment_id, order_line_id)
);
CREATE INDEX shipment_lines_order_line_idx ON shipment_lines(order_line_id);

CREATE FUNCTION order_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% 은(는) 추가만 할 수 있습니다 (% 불가).', TG_TABLE_NAME, TG_OP;
END;
$$;
CREATE TRIGGER sales_orders_no_delete BEFORE DELETE OR TRUNCATE ON sales_orders
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();
CREATE TRIGGER sales_order_lines_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON sales_order_lines
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();
CREATE TRIGGER shipments_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON shipments
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();
CREATE TRIGGER shipment_lines_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON shipment_lines
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();

-- 출하 줄은 그 출하의 주문에 있는 줄이어야 하고, 보낸 수량의 합은 주문 수량을 넘을 수 없다.
-- 주문 줄(sales_orders)을 잠그고 센다. 앱은 이미 잠그고 들어오므로 기다리지 않는다.
CREATE FUNCTION shipment_line_check() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  ordered integer;
  shipped bigint;
BEGIN
  PERFORM 1 FROM sales_orders o JOIN shipments s ON s.order_id = o.id WHERE s.id = NEW.shipment_id FOR UPDATE OF o;
  SELECT l.qty INTO ordered
    FROM sales_order_lines l JOIN shipments s ON s.order_id = l.order_id
   WHERE l.id = NEW.order_line_id AND s.id = NEW.shipment_id;
  IF ordered IS NULL THEN
    RAISE EXCEPTION '출하(%)의 주문에 없는 줄(%)입니다.', NEW.shipment_id, NEW.order_line_id;
  END IF;
  SELECT coalesce(sum(qty), 0) INTO shipped FROM shipment_lines WHERE order_line_id = NEW.order_line_id;
  IF shipped + NEW.qty > ordered THEN
    RAISE EXCEPTION '주문 줄(%)의 남은 수량보다 많이 보낼 수 없습니다.', NEW.order_line_id;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER shipment_lines_check BEFORE INSERT ON shipment_lines
  FOR EACH ROW EXECUTE FUNCTION shipment_line_check();

-- 재고 기록에 출하(ship)를 더한다. 이유 대신 shipment_id 가 있고, 되돌리는 줄은 없다.
ALTER TABLE stock_entries ADD COLUMN shipment_id bigint NULL REFERENCES shipments(id);
ALTER TABLE stock_entries DROP CONSTRAINT stock_entries_kind_check;
ALTER TABLE stock_entries ADD CONSTRAINT stock_entries_kind_check CHECK (kind IN ('opening', 'in', 'out', 'ship'));
ALTER TABLE stock_entries ADD CONSTRAINT stock_entries_shipment_check CHECK ((kind = 'ship') = (shipment_id IS NOT NULL));
ALTER TABLE stock_entries DROP CONSTRAINT stock_entries_sign_check;
ALTER TABLE stock_entries ADD CONSTRAINT stock_entries_sign_check CHECK (
  CASE kind
    WHEN 'opening' THEN reverses_id IS NULL
    WHEN 'in'   THEN CASE WHEN reverses_id IS NULL THEN qty > 0 ELSE qty < 0 END
    WHEN 'out'  THEN CASE WHEN reverses_id IS NULL THEN qty < 0 ELSE qty > 0 END
    WHEN 'ship' THEN reverses_id IS NULL AND qty < 0
  END);
ALTER TABLE stock_entries DROP CONSTRAINT stock_entries_note_check;
ALTER TABLE stock_entries ADD CONSTRAINT stock_entries_note_check
  CHECK (char_length(note) <= 200 AND (kind IN ('opening', 'ship') OR note ~ '\S'));
CREATE UNIQUE INDEX stock_entries_one_per_shipment ON stock_entries(shipment_id, item_id) WHERE shipment_id IS NOT NULL;

-- 출하 줄과 재고 줄은 짝이 맞아야 한다. 트랜잭션이 끝날 때 보므로, 한쪽만 넣은 트랜잭션은 저장되지 않는다.
CREATE FUNCTION shipment_stock_match() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (
    SELECT 1
      FROM (SELECT l.item_id, s.warehouse_id, s.shipped_on AS on_day, -sl.qty AS qty
              FROM shipment_lines sl JOIN shipments s ON s.id = sl.shipment_id JOIN sales_order_lines l ON l.id = sl.order_line_id
             WHERE sl.shipment_id = NEW.shipment_id) a
      FULL JOIN (SELECT item_id, warehouse_id, on_day, qty FROM stock_entries WHERE shipment_id = NEW.shipment_id) b
        USING (item_id, warehouse_id, on_day, qty)
     WHERE a.item_id IS NULL OR b.item_id IS NULL) THEN
    RAISE EXCEPTION '출하(%)의 줄과 재고 기록이 맞지 않습니다.', NEW.shipment_id;
  END IF;
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER shipment_lines_stock_match AFTER INSERT ON shipment_lines
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION shipment_stock_match();
CREATE CONSTRAINT TRIGGER stock_entries_shipment_match AFTER INSERT ON stock_entries
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.shipment_id IS NOT NULL) EXECUTE FUNCTION shipment_stock_match();

-- 줄이 하나도 없는 출하는 저장되지 않는다.
CREATE FUNCTION shipment_has_lines() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM shipment_lines WHERE shipment_id = NEW.id) THEN
    RAISE EXCEPTION '출하(%)에 줄이 없습니다.', NEW.id;
  END IF;
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER shipments_has_lines AFTER INSERT ON shipments
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION shipment_has_lines();

-- 주문도 품목의 거래다. 재고 기록이 없어도 주문이 있으면 코드와 단위를 바꿀 수 없다 (주문 수량의 뜻이 달라진다).
CREATE OR REPLACE FUNCTION item_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM stock_entries WHERE item_id = OLD.id)
     OR EXISTS (SELECT 1 FROM sales_order_lines WHERE item_id = OLD.id) THEN
    RAISE EXCEPTION '거래가 있는 품목(%)의 코드와 단위는 바꿀 수 없습니다.', OLD.id;
  END IF;
  RETURN NEW;
END;
$$;
