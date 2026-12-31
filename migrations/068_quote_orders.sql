-- 68편: 거래처가 고른 견적의 차수 하나가 그대로 주문 하나가 된다. 쓰는 일은 src/quotes.js 의 orderQuote 가 한다.
-- 견적 없이 넣은 주문은 네 칸이 모두 비어 있다. agreed_on 은 거래처가 고른 날, agreed_how 는 직원이 어떻게 알았는지다.
ALTER TABLE sales_orders
  ADD COLUMN quote_version_id bigint NULL REFERENCES quote_versions(id),
  ADD COLUMN agreed_on   date NULL,
  ADD COLUMN agreed_how  text NULL CHECK (agreed_how IN ('phone', 'mail', 'visit', 'paper')),
  ADD COLUMN agreed_note text NULL CHECK (char_length(agreed_note) BETWEEN 1 AND 200),
  ADD CONSTRAINT sales_orders_agreed_check CHECK (
    num_nonnulls(quote_version_id, agreed_on, agreed_how) IN (0, 3)
    AND (agreed_note IS NULL OR quote_version_id IS NOT NULL)),
  ADD CONSTRAINT sales_orders_agreed_on_check CHECK (agreed_on <= ordered_on);

-- 같은 차수로 살아 있는(취소하지 않은) 주문은 하나뿐이다. 취소하면 다시 옮길 수 있다.
CREATE UNIQUE INDEX sales_orders_one_per_quote_version ON sales_orders(quote_version_id) WHERE status <> 'cancelled';

-- 29편의 것에 새 네 칸을 더했다. 비어 있던 칸을 나중에 채우는 것도 막는다.
CREATE OR REPLACE FUNCTION sales_order_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status <> 'open' AND NOT (
    OLD.status = 'done' AND NEW.status = 'open'
    AND EXISTS (SELECT 1 FROM sales_order_lines l WHERE l.order_id = OLD.id AND shipped_qty(l.id) < l.qty)) THEN
    RAISE EXCEPTION '끝난 주문(%)은 바꿀 수 없습니다.', OLD.id;
  END IF;
  IF (NEW.id, NEW.order_no, NEW.partner_id, NEW.partner_name, NEW.ordered_on, NEW.created_by, NEW.submit_key, NEW.created_at,
      NEW.quote_version_id, NEW.agreed_on, NEW.agreed_how, NEW.agreed_note)
     IS DISTINCT FROM
     (OLD.id, OLD.order_no, OLD.partner_id, OLD.partner_name, OLD.ordered_on, OLD.created_by, OLD.submit_key, OLD.created_at,
      OLD.quote_version_id, OLD.agreed_on, OLD.agreed_how, OLD.agreed_note) THEN
    RAISE EXCEPTION '주문(%)의 내용은 바꿀 수 없습니다.', OLD.id;
  END IF;
  RETURN NEW;
END;
$$;
