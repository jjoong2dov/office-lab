-- 32편: 원가와 판매가. 고치지 않고 적용 시작일과 함께 한 줄씩 더한다. 지금 값은 오늘까지 시작한 줄 가운데 가장 늦은 것이다.
-- 누가 볼 수 있는지와 지난 날짜로 넣지 못하는 것은 DB 가 보지 않는다. src/policy.js 와 src/costs.js 가 판단한다.

-- 역할에 cost_viewer(원가 담당)를 더한다.
ALTER TABLE user_roles DROP CONSTRAINT user_roles_role_check;
ALTER TABLE user_roles ADD CONSTRAINT user_roles_role_check
  CHECK (role IN ('system_admin', 'auditor', 'form_admin', 'leave_admin', 'card_admin', 'stock_admin', 'count_approver', 'cost_viewer'));

-- created_by 가 NULL 이면 화면을 거치지 않고 넣은 처음 자료다.
CREATE TABLE item_costs (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  item_id    bigint NOT NULL REFERENCES items(id),
  starts_on  date NOT NULL,
  cost       bigint NOT NULL CHECK (cost >= 0),
  source     text NOT NULL CHECK (source IN ('quote', 'purchase', 'manual')),
  created_by bigint NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (item_id, starts_on)
);

CREATE TABLE item_prices (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  item_id    bigint NOT NULL REFERENCES items(id),
  starts_on  date NOT NULL,
  price      bigint NOT NULL CHECK (price > 0),
  created_by bigint NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (item_id, starts_on)
);

CREATE TRIGGER item_costs_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON item_costs
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();
CREATE TRIGGER item_prices_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON item_prices
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();

-- 금액은 단위 하나의 값이다. 금액이 있는 품목의 단위가 바뀌면 적어 둔 금액의 뜻이 달라지므로, 재고 기록과 같은 방법으로 막는다.
CREATE TRIGGER item_costs_lock_item BEFORE INSERT ON item_costs
  FOR EACH ROW EXECUTE FUNCTION stock_entry_lock_item();
CREATE TRIGGER item_prices_lock_item BEFORE INSERT ON item_prices
  FOR EACH ROW EXECUTE FUNCTION stock_entry_lock_item();
CREATE OR REPLACE FUNCTION item_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM stock_entries WHERE item_id = OLD.id)
     OR EXISTS (SELECT 1 FROM sales_order_lines WHERE item_id = OLD.id)
     OR EXISTS (SELECT 1 FROM purchase_orders WHERE item_id = OLD.id)
     OR EXISTS (SELECT 1 FROM stock_count_lines WHERE item_id = OLD.id)
     OR EXISTS (SELECT 1 FROM item_costs WHERE item_id = OLD.id)
     OR EXISTS (SELECT 1 FROM item_prices WHERE item_id = OLD.id) THEN
    RAISE EXCEPTION '거래가 있는 품목(%)의 코드와 단위는 바꿀 수 없습니다.', OLD.id;
  END IF;
  RETURN NEW;
END;
$$;
