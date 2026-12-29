-- 25편: 품목·창고·거래처와 재고 기록. 거래가 있는 품목이 지워지지 않게 마지막에 막는 것은 stock_entries 의 외래 키다.

-- 역할에 stock_admin(재고 담당)을 더한다.
ALTER TABLE user_roles DROP CONSTRAINT user_roles_role_check;
ALTER TABLE user_roles ADD CONSTRAINT user_roles_role_check
  CHECK (role IN ('system_admin', 'auditor', 'form_admin', 'leave_admin', 'card_admin', 'stock_admin'));

-- stopped_at 이 있으면 사용 중지: 새 거래에서만 빠지고 지난 거래에는 그대로 보인다.
CREATE TABLE items (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  code       text NOT NULL UNIQUE CHECK (code ~ '^[A-Z0-9-]{2,20}$'),
  name       text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 60),
  unit       text NOT NULL CHECK (char_length(unit) BETWEEN 1 AND 10),
  stopped_at timestamptz NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE warehouses (
  id   bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name text NOT NULL UNIQUE CHECK (name <> '')
);

CREATE TABLE partners (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name       text NOT NULL UNIQUE CHECK (char_length(name) BETWEEN 1 AND 60),
  kind       text NOT NULL CHECK (kind IN ('customer', 'supplier', 'both')),
  stopped_at timestamptz NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- 재고 기록. 지금 수량은 어디에도 저장하지 않고 언제나 이 표의 합으로 구한다.
-- item_name 은 기록할 때의 품목 이름이다. actor_id 가 NULL 이면 화면을 거치지 않고 넣은 것이다.
CREATE TABLE stock_entries (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  item_id      bigint NOT NULL REFERENCES items(id),
  warehouse_id bigint NOT NULL REFERENCES warehouses(id),
  kind         text NOT NULL CONSTRAINT stock_entries_kind_check CHECK (kind IN ('opening')),
  qty          integer NOT NULL,
  on_day       date NOT NULL,
  item_name    text NOT NULL CHECK (item_name <> ''),
  note         text NOT NULL DEFAULT '',
  actor_id     bigint NULL REFERENCES users(id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT stock_entries_opening_qty_check CHECK (kind <> 'opening' OR qty >= 0)
);
CREATE INDEX stock_entries_item_idx ON stock_entries(item_id, warehouse_id);
CREATE UNIQUE INDEX stock_entries_one_opening ON stock_entries(item_id, warehouse_id) WHERE kind = 'opening';

CREATE FUNCTION stock_entry_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '재고 기록은 추가만 할 수 있습니다 (% 불가).', TG_OP;
END;
$$;
CREATE TRIGGER stock_entries_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON stock_entries
  FOR EACH STATEMENT EXECUTE FUNCTION stock_entry_append_only();

-- 거래를 넣는 동안 품목 줄을 잠근다. 외래 키가 거는 잠금(KEY SHARE)은 단위를 바꾸는 UPDATE 를 기다리게 하지 못해서,
-- 이것이 없으면 첫 거래와 단위 바꾸기가 동시에 왔을 때 둘 다 될 수 있다.
CREATE FUNCTION stock_entry_lock_item() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM 1 FROM items WHERE id = NEW.item_id FOR SHARE;
  RETURN NEW;
END;
$$;
CREATE TRIGGER stock_entries_lock_item BEFORE INSERT ON stock_entries
  FOR EACH ROW EXECUTE FUNCTION stock_entry_lock_item();

-- 거래가 있는 품목의 코드와 단위는 바꿀 수 없다. 이름은 바꿀 수 있다.
CREATE FUNCTION item_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM stock_entries WHERE item_id = OLD.id) THEN
    RAISE EXCEPTION '거래가 있는 품목(%)의 코드와 단위는 바꿀 수 없습니다.', OLD.id;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER items_guard BEFORE UPDATE ON items
  FOR EACH ROW WHEN (NEW.code IS DISTINCT FROM OLD.code OR NEW.unit IS DISTINCT FROM OLD.unit)
  EXECUTE FUNCTION item_guard();
