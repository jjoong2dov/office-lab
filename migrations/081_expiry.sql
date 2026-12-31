-- 81편: 만료일. 챙기는 품목(items.tracks_expiry)은 늦게 들어왔어도 먼저 만료되는 묶음부터 나간다. 챙기지 않는 품목은 39편 그대로다.
-- 만료일은 처음 들어온 묶음에 하나만 적는다. 되돌아온 묶음은 origin_id 로 처음 묶음의 것을 읽으므로, 나중에 적어도 같이 정해진다.

ALTER TABLE items ADD COLUMN tracks_expiry boolean NOT NULL DEFAULT false;
ALTER TABLE receipts ADD COLUMN expires_on date NULL;

-- 줄이 없으면 만료일을 모르는 것이다. set_by 는 적은 사람이고, 입고로 들어온 것은 입고를 확정한 사람이다.
CREATE TABLE lot_expiry (
  lot_id     bigint PRIMARY KEY REFERENCES stock_lots(id),
  expires_on date NOT NULL,
  set_by     bigint NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER lot_expiry_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON lot_expiry
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();

-- 처음 들어온 묶음에만, 만료일을 챙기는 품목에만 적는다. 품목 줄을 잠그므로 나가는 일과 차례로 일어난다.
CREATE FUNCTION lot_expiry_check() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  lot    stock_lots;
  tracks boolean;
BEGIN
  SELECT * INTO lot FROM stock_lots WHERE id = NEW.lot_id;
  SELECT tracks_expiry INTO tracks FROM items WHERE id = lot.item_id FOR NO KEY UPDATE;
  IF lot.origin_id IS NOT NULL THEN
    RAISE EXCEPTION '되돌아온 묶음(%)의 만료일은 처음 묶음(%)에 적습니다.', lot.id, lot.origin_id;
  END IF;
  IF NOT tracks THEN
    RAISE EXCEPTION '만료일을 챙기지 않는 품목(%)입니다.', lot.item_id;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER lot_expiry_check BEFORE INSERT ON lot_expiry
  FOR EACH ROW EXECUTE FUNCTION lot_expiry_check();

-- 입고로 생긴 묶음에는 입고에 적은 만료일을 옮겨 적는다. 챙기는 품목인데 적지 않았거나 그 반대면 막는다.
-- 품목 줄은 재고 기록을 넣는 트리거(stock_entries_lock_item)가 이미 잠갔다.
CREATE FUNCTION receipt_lot_expiry() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  r receipts;
BEGIN
  SELECT x.* INTO r FROM stock_entries e JOIN receipts x ON x.id = e.receipt_id WHERE e.id = NEW.entry_id AND e.kind = 'receive';
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  IF (SELECT tracks_expiry FROM items WHERE id = NEW.item_id) <> (r.expires_on IS NOT NULL) THEN
    RAISE EXCEPTION '입고(%)의 만료일이 품목의 설정과 맞지 않습니다.', r.id;
  END IF;
  IF r.expires_on IS NOT NULL THEN
    INSERT INTO lot_expiry(lot_id, expires_on, set_by) VALUES (NEW.id, r.expires_on, r.received_by);
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER stock_lots_receipt_expiry AFTER INSERT ON stock_lots
  FOR EACH ROW WHEN (NEW.origin_id IS NULL) EXECUTE FUNCTION receipt_lot_expiry();

-- ── 켜고 끄기 ───────────────────────────────────
-- 남은 재고가 있으면 끌 수 없다. 세트와 그 구성품은 켤 수 없다. 이 트리거는 품목 줄이 잠긴 다음에 돈다.
CREATE FUNCTION item_expiry_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.tracks_expiry AND EXISTS (SELECT 1 FROM stock_entries WHERE item_id = OLD.id GROUP BY warehouse_id HAVING sum(qty) <> 0) THEN
    RAISE EXCEPTION '남은 재고가 있는 품목(%)은 만료일 챙기기를 끌 수 없습니다.', OLD.id;
  END IF;
  IF NEW.tracks_expiry AND EXISTS (SELECT 1 FROM bundle_parts WHERE bundle_item_id = OLD.id OR part_item_id = OLD.id) THEN
    RAISE EXCEPTION '세트와 세트의 구성품(%)은 만료일을 챙길 수 없습니다.', OLD.id;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER items_expiry_guard BEFORE UPDATE ON items
  FOR EACH ROW WHEN (OLD.tracks_expiry <> NEW.tracks_expiry) EXECUTE FUNCTION item_expiry_guard();

-- 반대쪽: 챙기는 품목으로 세트를 정하는 것. 80편의 bundle_parts_check 가 이름 순서로 먼저 돌아 품목을 이미 잠갔다.
CREATE FUNCTION bundle_parts_no_expiry() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM added a JOIN items i ON i.id IN (a.bundle_item_id, a.part_item_id) WHERE i.tracks_expiry) THEN
    RAISE EXCEPTION '만료일을 챙기는 품목은 세트나 세트의 구성품이 될 수 없습니다.';
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER bundle_parts_no_expiry AFTER INSERT ON bundle_parts REFERENCING NEW TABLE AS added
  FOR EACH STATEMENT EXECUTE FUNCTION bundle_parts_no_expiry();

-- ── 나가는 차례 ──────────────────────────────────
-- 출하할 때 만료일까지 적어도 며칠이 남아 있어야 하는가. 0 이면 만료일 당일까지 보낸다. 기준은 여기 한 곳이다.
CREATE FUNCTION ship_days_left() RETURNS integer LANGUAGE sql STABLE AS $$ SELECT 0 $$;

-- 39편의 것에서 차례(turn)만 바뀐다. 챙기는 품목은 만료일이 이른 것, 같으면 들어온 날, 같으면 묶음 번호이고, 모르는 것은 맨 뒤다.
-- 챙기지 않는 품목은 첫 칸이 모두 NULL 이라 39편의 순서 그대로다.
CREATE OR REPLACE FUNCTION lots_left(item bigint, warehouse bigint)
  RETURNS TABLE (lot_id bigint, first_id bigint, in_on date, left_qty integer, unit_cost bigint, source text, turn bigint)
  LANGUAGE sql STABLE AS $$
  SELECT l.id, coalesce(l.origin_id, l.id), l.in_on, (l.qty - u.used)::integer, l.unit_cost, l.source,
         row_number() OVER (ORDER BY CASE WHEN i.tracks_expiry THEN x.expires_on END NULLS LAST, l.in_on, coalesce(l.origin_id, l.id), l.id)
    FROM stock_lots l JOIN items i ON i.id = l.item_id LEFT JOIN lot_expiry x ON x.lot_id = coalesce(l.origin_id, l.id)
    CROSS JOIN LATERAL (SELECT coalesce(sum(y.qty), 0) AS used FROM lot_uses y WHERE y.lot_id = l.id) u
   WHERE l.item_id = item AND l.warehouse_id = warehouse AND l.qty > u.used
$$;

-- day 에 출하할 수 있는 묶음. 챙기지 않는 품목은 모두이고, 챙기는 품목은 만료일이 있고 지나지 않은 것만이다.
-- 앱이 모자란지 볼 때도, 아래의 트리거가 덜어 낼 때도 이 함수를 쓴다.
CREATE FUNCTION lots_shippable(item bigint, warehouse bigint, day date)
  RETURNS TABLE (lot_id bigint, first_id bigint, in_on date, left_qty integer, unit_cost bigint, source text, turn bigint)
  LANGUAGE sql STABLE AS $$
  SELECT l.* FROM lots_left(item, warehouse) l
   WHERE NOT (SELECT i.tracks_expiry FROM items i WHERE i.id = item)
      OR EXISTS (SELECT 1 FROM lot_expiry x WHERE x.lot_id = l.first_id AND day + ship_days_left() <= x.expires_on)
$$;

-- 39편의 것에서 나갈 때 묶음을 고르는 곳(FOR l IN)만 바뀐다. 나머지는 글자 그대로다.
CREATE OR REPLACE FUNCTION stock_entry_apply_lots(e stock_entries) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  cost  bigint;
  other bigint;   -- 이 기록이 되돌리는 원래 기록
  own   bigint;   -- 들어온 것을 되돌릴 때 그 묶음
  l     record;
  todo  integer;
  n     integer;
BEGIN
  IF e.qty = 0 THEN   -- 0 개인 처음 재고
    RETURN;
  END IF;

  other := CASE e.kind
    WHEN 'ship_cancel' THEN (SELECT id FROM stock_entries WHERE shipment_id = e.shipment_id AND item_id = e.item_id AND kind = 'ship')
    WHEN 'receive_cancel' THEN (SELECT id FROM stock_entries WHERE receipt_id = e.receipt_id AND kind = 'receive')
    ELSE e.reverses_id END;

  -- 나간 것. 들어온 것의 취소면 그 묶음(에서 나갔다가 돌아온 것까지)을 먼저 덜고, 모자란 만큼은 lots_left 의 차례대로 던다.
  -- 출하는 lots_shippable 이 준 것만 쓴다. 모자란 것은 앱이 먼저 409 로 알리므로, 여기까지 와서 막히는 것은 앱을 거치지 않은 것이다.
  IF e.qty < 0 THEN
    IF other IS NOT NULL THEN
      SELECT id INTO own FROM stock_lots WHERE entry_id = other;
    END IF;
    todo := -e.qty;
    FOR l IN
      SELECT x.* FROM lots_left(e.item_id, e.warehouse_id) x
       WHERE e.kind <> 'ship' OR x.lot_id IN (SELECT s.lot_id FROM lots_shippable(e.item_id, e.warehouse_id, e.on_day) s)
       ORDER BY (x.first_id IS NOT DISTINCT FROM own) DESC, x.turn
    LOOP
      EXIT WHEN todo = 0;
      n := least(todo, l.left_qty);
      INSERT INTO lot_uses(entry_id, lot_id, qty) VALUES (e.id, l.lot_id, n);
      todo := todo - n;
    END LOOP;
    IF todo > 0 THEN
      RAISE EXCEPTION '재고 기록(%)만큼 덜어 낼 묶음이 없습니다 (% 모자람).', e.id, todo;
    END IF;
    RETURN;
  END IF;

  -- 되돌아온 것. 나갈 때의 원가와 들어온 날 그대로 새 묶음이 된다. 반품은 받을 때 정한 것 가운데 검수에서 재고로 돌린 만큼이다.
  IF e.kind IN ('ship_cancel', 'return') OR e.reverses_id IS NOT NULL THEN
    IF e.kind <> 'return' THEN
      PERFORM lots_give_back(other, e.qty, 'cancel', e.shipment_id, NULL);
    END IF;
    INSERT INTO stock_lots(entry_id, item_id, warehouse_id, in_on, qty, unit_cost, source, origin_id)
    SELECT e.id, e.item_id, e.warehouse_id, x.in_on, coalesce(c.restock_qty, b.qty), x.unit_cost, 'back', coalesce(x.origin_id, x.id)
      FROM lot_backs b JOIN lot_uses u ON u.id = b.lot_use_id JOIN stock_lots x ON x.id = u.lot_id
      LEFT JOIN lot_back_checks c ON c.lot_back_id = b.id
     WHERE CASE WHEN e.kind = 'return' THEN b.return_line_id = e.return_line_id AND c.restock_qty > 0
                ELSE u.entry_id = other AND b.why = 'cancel' END
     ORDER BY b.id;
    RETURN;
  END IF;

  -- 새로 들어온 것. 입고는 발주의 단가, 나머지는 그날의 품목 원가다.
  IF e.kind = 'receive' THEN
    SELECT p.unit_price INTO cost FROM receipts r JOIN purchase_orders p ON p.id = r.purchase_order_id WHERE r.id = e.receipt_id;
  ELSE
    cost := item_cost_on(e.item_id, e.on_day);
  END IF;
  INSERT INTO stock_lots(entry_id, item_id, warehouse_id, in_on, qty, unit_cost, source)
  VALUES (e.id, e.item_id, e.warehouse_id, e.on_day, e.qty, cost,
          CASE WHEN cost IS NULL THEN 'unknown' WHEN e.kind = 'receive' THEN 'receipt' ELSE 'item_cost' END);
END;
$$;
