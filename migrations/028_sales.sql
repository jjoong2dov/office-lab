-- 28편: 판매 기록. 확정한 출하 하나에 판매 하나. 품목·수량·단가는 출하 줄과 주문 줄에서만 온다.
-- 여기서는 재고를 건드리지 않는다. 재고는 출하 때 이미 줄었다.

-- partner_name 은 주문할 때의 거래처 이름, sold_on 은 보낸 날이다.
CREATE TABLE sales (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  kind         text NOT NULL CHECK (kind IN ('sale')),
  shipment_id  bigint NOT NULL UNIQUE REFERENCES shipments(id),
  order_id     bigint NOT NULL REFERENCES sales_orders(id),
  partner_id   bigint NOT NULL REFERENCES partners(id),
  partner_name text NOT NULL CHECK (partner_name <> ''),
  sold_on      date NOT NULL,
  amount       bigint NOT NULL CHECK (amount > 0),
  created_by   bigint NOT NULL REFERENCES users(id),
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX sales_sold_on_idx ON sales(sold_on);
CREATE INDEX sales_order_idx ON sales(order_id);

CREATE TABLE sale_lines (
  sale_id       bigint NOT NULL REFERENCES sales(id),
  order_line_id bigint NOT NULL REFERENCES sales_order_lines(id),
  item_id       bigint NOT NULL REFERENCES items(id),
  item_name     text NOT NULL CHECK (item_name <> ''),
  unit          text NOT NULL CHECK (unit <> ''),
  qty           integer NOT NULL CHECK (qty > 0),
  unit_price    bigint NOT NULL CHECK (unit_price > 0),
  amount        bigint NOT NULL,
  UNIQUE (sale_id, order_line_id),
  CONSTRAINT sale_lines_amount_check CHECK (amount = qty * unit_price)
);

-- 추가만 한다.
CREATE FUNCTION sale_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% 은(는) 추가만 할 수 있습니다 (% 불가).', TG_TABLE_NAME, TG_OP;
END;
$$;
CREATE TRIGGER sales_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON sales
  FOR EACH STATEMENT EXECUTE FUNCTION sale_append_only();
CREATE TRIGGER sale_lines_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON sale_lines
  FOR EACH STATEMENT EXECUTE FUNCTION sale_append_only();

-- 판매는 그 출하와 주문의 값 그대로여야 하고, 금액은 줄의 합이어야 한다.
-- 트랜잭션이 끝날 때 보므로, 줄이 없거나 모자라거나 값이 다른 판매는 저장되지 않는다.
CREATE FUNCTION sale_matches_shipment() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  sid bigint;
BEGIN
  IF TG_TABLE_NAME = 'sales' THEN sid := NEW.id; ELSE sid := NEW.sale_id; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM sales a JOIN shipments s ON s.id = a.shipment_id JOIN sales_orders o ON o.id = s.order_id
     WHERE a.id = sid AND (a.order_id, a.partner_id, a.partner_name, a.sold_on) = (o.id, o.partner_id, o.partner_name, s.shipped_on)) THEN
    RAISE EXCEPTION '판매(%)의 주문·거래처·날짜가 출하와 맞지 않습니다.', sid;
  END IF;
  IF EXISTS (
    SELECT 1
      FROM (SELECT sl.order_line_id, l.item_id, l.item_name, l.unit, sl.qty, l.unit_price, true AS wanted
              FROM sales a JOIN shipment_lines sl ON sl.shipment_id = a.shipment_id JOIN sales_order_lines l ON l.id = sl.order_line_id
             WHERE a.id = sid) x
      FULL JOIN (SELECT order_line_id, item_id, item_name, unit, qty, unit_price, true AS written FROM sale_lines WHERE sale_id = sid) y
        USING (order_line_id, item_id, item_name, unit, qty, unit_price)
     WHERE x.wanted IS NULL OR y.written IS NULL) THEN
    RAISE EXCEPTION '판매(%)의 줄이 출하의 줄과 맞지 않습니다.', sid;
  END IF;
  IF (SELECT amount FROM sales WHERE id = sid) IS DISTINCT FROM (SELECT sum(amount) FROM sale_lines WHERE sale_id = sid) THEN
    RAISE EXCEPTION '판매(%)의 금액이 줄의 합과 다릅니다.', sid;
  END IF;
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER sales_match AFTER INSERT ON sales
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION sale_matches_shipment();
CREATE CONSTRAINT TRIGGER sale_lines_match AFTER INSERT ON sale_lines
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION sale_matches_shipment();
