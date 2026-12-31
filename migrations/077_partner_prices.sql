-- 77편: 거래처 하나와 품목 하나에 약속한 값. 거래처를 가리지 않는 가격표(item_prices)는 그대로 둔다. 쓰는 일은 src/partner-prices.js 가 한다.
-- 지금 쓰는 것인지, 끝났는지는 저장하지 않는다. 볼 때마다 날짜로 정한다. 견적과 주문은 이 표를 가리키지 않는다. 값은 적은 때의 것 그대로다.
-- 겹치는 기간을 견주는 btree_gist 는 11편과 22편이 이미 넣었다.

CREATE TABLE partner_prices (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  partner_id  bigint NOT NULL REFERENCES partners(id),
  item_id     bigint NOT NULL REFERENCES items(id),
  price       bigint NOT NULL CHECK (price BETWEEN 1 AND 100000000),   -- orders.js 의 PRICE_MAX 와 같은 숫자
  starts_on   date NOT NULL,
  ends_on     date NOT NULL,   -- 이날까지 쓴다
  note        text NOT NULL CHECK (char_length(note) BETWEEN 1 AND 200 AND note ~ '\S'),
  created_by  bigint NOT NULL REFERENCES users(id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  stopped_at  timestamptz NULL,
  stopped_by  bigint NULL REFERENCES users(id),
  stop_reason text NULL CHECK (char_length(stop_reason) BETWEEN 1 AND 200 AND stop_reason ~ '\S'),
  CONSTRAINT partner_prices_days_check CHECK (ends_on BETWEEN starts_on AND starts_on + 366),
  CONSTRAINT partner_prices_stopped_check CHECK (num_nulls(stopped_at, stopped_by, stop_reason) IN (0, 3)),
  CONSTRAINT partner_prices_no_overlap
    EXCLUDE USING gist (partner_id WITH =, item_id WITH =, daterange(starts_on, ends_on, '[]') WITH &&) WHERE (stopped_at IS NULL)
);
CREATE INDEX partner_prices_item_idx ON partner_prices(item_id);

-- 그만 쓰는 칸 셋을 한 번 채우는 것만 된다.
CREATE FUNCTION partner_price_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  may text[] := ARRAY['stopped_at', 'stopped_by', 'stop_reason'];
BEGIN
  IF OLD.stopped_at IS NOT NULL OR NEW.stopped_at IS NULL OR to_jsonb(NEW) - may IS DISTINCT FROM to_jsonb(OLD) - may THEN
    RAISE EXCEPTION '약속한 값(%)은 고칠 수 없습니다. 한 번 그만 쓰는 것만 됩니다.', OLD.id;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER partner_prices_guard BEFORE UPDATE ON partner_prices FOR EACH ROW EXECUTE FUNCTION partner_price_guard();
CREATE TRIGGER partner_prices_no_delete BEFORE DELETE OR TRUNCATE ON partner_prices
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();

-- 약속한 값도 단위 하나의 값이다. 있으면 품목의 코드와 단위를 바꿀 수 없다 (32편의 판매가와 같은 방법).
CREATE TRIGGER partner_prices_lock_item BEFORE INSERT ON partner_prices
  FOR EACH ROW EXECUTE FUNCTION stock_entry_lock_item();
CREATE OR REPLACE FUNCTION item_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM stock_entries WHERE item_id = OLD.id)
     OR EXISTS (SELECT 1 FROM sales_order_lines WHERE item_id = OLD.id)
     OR EXISTS (SELECT 1 FROM purchase_orders WHERE item_id = OLD.id)
     OR EXISTS (SELECT 1 FROM stock_count_lines WHERE item_id = OLD.id)
     OR EXISTS (SELECT 1 FROM item_costs WHERE item_id = OLD.id)
     OR EXISTS (SELECT 1 FROM item_prices WHERE item_id = OLD.id)
     OR EXISTS (SELECT 1 FROM quote_lines WHERE item_id = OLD.id)
     OR EXISTS (SELECT 1 FROM partner_prices WHERE item_id = OLD.id) THEN
    RAISE EXCEPTION '거래가 있는 품목(%)의 코드와 단위는 바꿀 수 없습니다.', OLD.id;
  END IF;
  RETURN NEW;
END;
$$;
