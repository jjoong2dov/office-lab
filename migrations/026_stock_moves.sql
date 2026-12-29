-- 26편: 들어옴·나감·되돌리기와 부족 기준. 지금 수량은 여전히 저장하지 않는다.
-- 0 아래로 내려가지 않는지는 여러 줄을 더해야 알 수 있어 CHECK 로 막지 못한다. src/stock.js 가 품목 줄을 잠그고 센다.

ALTER TABLE items ADD COLUMN low_at integer NULL CHECK (low_at >= 0);   -- NULL 이면 알리지 않는다

-- reverses_id 가 있으면 되돌리는 줄이고, 값은 원래 줄이다. UNIQUE 라 한 줄은 한 번만 되돌린다.
ALTER TABLE stock_entries ADD COLUMN reverses_id bigint NULL UNIQUE REFERENCES stock_entries(id);

ALTER TABLE stock_entries DROP CONSTRAINT stock_entries_kind_check;
ALTER TABLE stock_entries ADD CONSTRAINT stock_entries_kind_check CHECK (kind IN ('opening', 'in', 'out'));

-- 들어옴은 +, 나감은 -. 되돌리는 줄은 kind 가 같고 부호가 반대다. 처음 재고는 되돌릴 수 없다.
ALTER TABLE stock_entries ADD CONSTRAINT stock_entries_sign_check CHECK (
  CASE kind
    WHEN 'opening' THEN reverses_id IS NULL
    WHEN 'in'  THEN CASE WHEN reverses_id IS NULL THEN qty > 0 ELSE qty < 0 END
    WHEN 'out' THEN CASE WHEN reverses_id IS NULL THEN qty < 0 ELSE qty > 0 END
  END);
ALTER TABLE stock_entries ADD CONSTRAINT stock_entries_note_check
  CHECK (char_length(note) <= 200 AND (kind = 'opening' OR note ~ '\S'));

-- 되돌리는 줄은 원래 줄과 품목·창고·종류가 같고 수량은 부호만 반대다. 되돌리는 줄을 다시 되돌릴 수는 없다.
CREATE FUNCTION stock_entry_check_reversal() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM stock_entries o
     WHERE o.id = NEW.reverses_id AND o.reverses_id IS NULL AND o.kind = NEW.kind AND o.qty = -NEW.qty
       AND o.item_id = NEW.item_id AND o.warehouse_id = NEW.warehouse_id) THEN
    RAISE EXCEPTION '되돌리는 줄이 원래 줄(%)과 맞지 않습니다.', NEW.reverses_id;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER stock_entries_check_reversal BEFORE INSERT ON stock_entries
  FOR EACH ROW WHEN (NEW.reverses_id IS NOT NULL) EXECUTE FUNCTION stock_entry_check_reversal();
