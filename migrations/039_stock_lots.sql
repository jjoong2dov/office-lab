-- 39편: 나간 물건의 원가. 들어온 재고마다 묶음(stock_lots)을 만들고, 나갈 때 먼저 들어온 묶음에서 덜어 낸다(lot_uses).
-- 재고 기록을 넣는 길이 많으므로 묶음은 앱이 아니라 여기의 트리거가 만든다. 언제나 재고 기록의 합 = 묶음에 남은 수량이다.
-- 돌아온 물건은 덜어 낸 것을 지우지 않는다. 나갈 때의 원가와 들어온 날을 가진 새 묶음(source = 'back')이 된다.

-- origin_id 는 되돌아온 묶음이 처음에 어느 묶음이었는지다. 두 번 돌아와도 맨 처음 묶음을 가리킨다.
CREATE TABLE stock_lots (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  entry_id     bigint NOT NULL REFERENCES stock_entries(id),
  item_id      bigint NOT NULL REFERENCES items(id),
  warehouse_id bigint NOT NULL REFERENCES warehouses(id),
  in_on        date NOT NULL,
  qty          integer NOT NULL CHECK (qty > 0),
  unit_cost    bigint NULL CHECK (unit_cost >= 0),   -- NULL 은 0원이 아니라 모름이다
  source       text NOT NULL CHECK (source IN ('receipt', 'item_cost', 'back', 'unknown', 'filled')),
  origin_id    bigint NULL REFERENCES stock_lots(id),
  CONSTRAINT stock_lots_unknown_check CHECK (source = 'back' OR (source = 'unknown') = (unit_cost IS NULL)),
  CONSTRAINT stock_lots_origin_check CHECK ((source = 'back') = (origin_id IS NOT NULL))
);
CREATE INDEX stock_lots_place_idx ON stock_lots(item_id, warehouse_id, in_on);
CREATE INDEX stock_lots_entry_idx ON stock_lots(entry_id);
CREATE INDEX stock_lots_origin_idx ON stock_lots(origin_id);

CREATE TABLE lot_uses (
  id       bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  entry_id bigint NOT NULL REFERENCES stock_entries(id),
  lot_id   bigint NOT NULL REFERENCES stock_lots(id),
  qty      integer NOT NULL CHECK (qty > 0),
  UNIQUE (entry_id, lot_id)
);
CREATE INDEX lot_uses_lot_idx ON lot_uses(lot_id);

-- cancel 은 출하 취소(shipment_id 가 있다)와 손으로 적은 나감의 되돌리기(둘 다 없다), return 은 받은 반품이다.
CREATE TABLE lot_backs (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  lot_use_id     bigint NOT NULL REFERENCES lot_uses(id),
  qty            integer NOT NULL CHECK (qty > 0),
  why            text NOT NULL CHECK (why IN ('cancel', 'return')),
  shipment_id    bigint NULL REFERENCES shipments(id),
  return_line_id bigint NULL REFERENCES return_lines(id),
  CONSTRAINT lot_backs_return_check CHECK ((why = 'return') = (return_line_id IS NOT NULL)),
  CONSTRAINT lot_backs_shipment_check CHECK (why = 'cancel' OR shipment_id IS NULL)
);
CREATE INDEX lot_backs_use_idx ON lot_backs(lot_use_id);
CREATE INDEX lot_backs_return_line_idx ON lot_backs(return_line_id);

-- 줄이 없으면 아직 검수 대기다.
CREATE TABLE lot_back_checks (
  lot_back_id bigint PRIMARY KEY REFERENCES lot_backs(id),
  restock_qty integer NOT NULL CHECK (restock_qty >= 0),
  discard_qty integer NOT NULL CHECK (discard_qty >= 0)
);

-- ── 바뀌지 않는다 ────────────────────────────────
CREATE TRIGGER stock_lots_no_delete BEFORE DELETE OR TRUNCATE ON stock_lots
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();
CREATE TRIGGER lot_uses_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON lot_uses
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();
CREATE TRIGGER lot_backs_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON lot_backs
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();
CREATE TRIGGER lot_back_checks_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON lot_back_checks
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();

-- 묶음에서 바뀌는 것은 비어 있던 원가뿐이고, 한 번만이다. 채우면 unknown 은 filled 가 된다.
CREATE FUNCTION stock_lot_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.unit_cost IS NOT NULL OR NEW.unit_cost IS NULL
     OR to_jsonb(NEW) - '{unit_cost,source}'::text[] IS DISTINCT FROM to_jsonb(OLD) - '{unit_cost,source}'::text[] THEN
    RAISE EXCEPTION '묶음(%)은 비어 있는 원가를 한 번 채우는 것만 됩니다.', OLD.id;
  END IF;
  NEW.source := CASE OLD.source WHEN 'unknown' THEN 'filled' ELSE OLD.source END;
  RETURN NEW;
END;
$$;
CREATE TRIGGER stock_lots_guard BEFORE UPDATE ON stock_lots
  FOR EACH ROW EXECUTE FUNCTION stock_lot_guard();

-- ── 합이 맞는가 ─────────────────────────────────
-- 덜어 낸 합은 묶음의 수량을 넘지 않고, 묶음은 그 기록과 같은 품목·창고의 것이다.
CREATE FUNCTION lot_use_check() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  lot stock_lots;
BEGIN
  SELECT * INTO lot FROM stock_lots WHERE id = NEW.lot_id FOR UPDATE;
  IF NOT EXISTS (SELECT 1 FROM stock_entries e WHERE e.id = NEW.entry_id AND e.item_id = lot.item_id AND e.warehouse_id = lot.warehouse_id) THEN
    RAISE EXCEPTION '묶음(%)이 재고 기록(%)의 품목·창고와 다릅니다.', NEW.lot_id, NEW.entry_id;
  END IF;
  IF (SELECT coalesce(sum(qty), 0) FROM lot_uses WHERE lot_id = lot.id) + NEW.qty > lot.qty THEN
    RAISE EXCEPTION '묶음(%)에 남은 것보다 많이 덜 수 없습니다.', NEW.lot_id;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER lot_uses_check BEFORE INSERT ON lot_uses
  FOR EACH ROW EXECUTE FUNCTION lot_use_check();

-- 되돌린 합은 덜어 낸 수량을 넘지 않는다.
CREATE FUNCTION lot_back_check() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  used integer;
BEGIN
  SELECT qty INTO used FROM lot_uses WHERE id = NEW.lot_use_id FOR UPDATE;
  IF (SELECT coalesce(sum(qty), 0) FROM lot_backs WHERE lot_use_id = NEW.lot_use_id) + NEW.qty > used THEN
    RAISE EXCEPTION '묶음에서 나간 것(%)보다 많이 되돌릴 수 없습니다.', NEW.lot_use_id;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER lot_backs_check BEFORE INSERT ON lot_backs
  FOR EACH ROW EXECUTE FUNCTION lot_back_check();

CREATE FUNCTION lot_back_check_total() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM lot_backs WHERE id = NEW.lot_back_id AND why = 'return' AND qty = NEW.restock_qty + NEW.discard_qty) THEN
    RAISE EXCEPTION '되돌아온 것(%)의 수량이 재고로와 폐기의 합과 다릅니다.', NEW.lot_back_id;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER lot_back_checks_total BEFORE INSERT ON lot_back_checks
  FOR EACH ROW EXECUTE FUNCTION lot_back_check_total();

-- 재고 기록 하나마다: 들어온 것이면 묶음의 합이, 나간 것이면 덜어 낸 합이 그 수량과 같다. 트랜잭션이 끝날 때 본다.
-- 기록마다 맞으므로 품목·창고의 합도 맞는다. 재고 기록의 번호가 든 칸의 이름을 TG_ARGV 로 받는다.
CREATE FUNCTION stock_entry_lots_match() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  e stock_entries;
BEGIN
  SELECT * INTO e FROM stock_entries WHERE id = (to_jsonb(NEW) ->> TG_ARGV[0])::bigint;
  IF (SELECT coalesce(sum(qty), 0) FROM stock_lots WHERE entry_id = e.id) <> greatest(e.qty, 0)
     OR (SELECT coalesce(sum(qty), 0) FROM lot_uses WHERE entry_id = e.id) <> greatest(-e.qty, 0)
     OR EXISTS (SELECT 1 FROM stock_lots WHERE entry_id = e.id AND (item_id, warehouse_id) <> (e.item_id, e.warehouse_id)) THEN
    RAISE EXCEPTION '재고 기록(%)과 묶음이 맞지 않습니다.', e.id;
  END IF;
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER stock_entries_lots_match AFTER INSERT ON stock_entries
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION stock_entry_lots_match('id');
CREATE CONSTRAINT TRIGGER stock_lots_entry_match AFTER INSERT ON stock_lots
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION stock_entry_lots_match('entry_id');
CREATE CONSTRAINT TRIGGER lot_uses_entry_match AFTER INSERT ON lot_uses
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION stock_entry_lots_match('entry_id');

-- ── 묶음을 만들고 덜어 내기 ───────────────────────────
-- 한 품목·창고의 남은 묶음과 먼저 나갈 순서(turn). 나갈 때도 화면도 이 함수의 순서를 쓴다.
-- 들어온 날, 같으면 적은 순서다. 되돌아온 묶음은 처음 묶음의 자리에 선다.
CREATE FUNCTION lots_left(item bigint, warehouse bigint)
  RETURNS TABLE (lot_id bigint, first_id bigint, in_on date, left_qty integer, unit_cost bigint, source text, turn bigint)
  LANGUAGE sql STABLE AS $$
  SELECT l.id, coalesce(l.origin_id, l.id), l.in_on, (l.qty - u.used)::integer, l.unit_cost, l.source,
         row_number() OVER (ORDER BY l.in_on, coalesce(l.origin_id, l.id), l.id)
    FROM stock_lots l CROSS JOIN LATERAL (SELECT coalesce(sum(x.qty), 0) AS used FROM lot_uses x WHERE x.lot_id = l.id) u
   WHERE l.item_id = item AND l.warehouse_id = warehouse AND l.qty > u.used
$$;

-- 그날의 품목 원가. 그날보다 늦게 시작한 것만 있으면 가장 이른 것, 하나도 없으면 NULL.
CREATE FUNCTION item_cost_on(item bigint, day date) RETURNS bigint LANGUAGE sql STABLE AS $$
  SELECT coalesce(
    (SELECT cost FROM item_costs WHERE item_id = item AND starts_on <= day ORDER BY starts_on DESC LIMIT 1),
    (SELECT cost FROM item_costs WHERE item_id = item ORDER BY starts_on LIMIT 1))
$$;

-- 나간 기록(out_entry)이 덜어 낸 것 가운데 아직 되돌리지 않은 것을, 나간 순서대로 want 개 되돌린다.
CREATE FUNCTION lots_give_back(out_entry bigint, want integer, reason text, shipment bigint, return_line bigint) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  u    record;
  todo integer := want;
  n    integer;
BEGIN
  FOR u IN
    SELECT x.id, x.qty - coalesce((SELECT sum(b.qty) FROM lot_backs b WHERE b.lot_use_id = x.id), 0) AS left_qty
      FROM lot_uses x WHERE x.entry_id = out_entry ORDER BY x.id
  LOOP
    EXIT WHEN todo = 0;
    n := least(todo, u.left_qty);
    CONTINUE WHEN n = 0;
    INSERT INTO lot_backs(lot_use_id, qty, why, shipment_id, return_line_id) VALUES (u.id, n, reason, shipment, return_line);
    todo := todo - n;
  END LOOP;
  IF todo > 0 THEN
    RAISE EXCEPTION '나간 기록(%)보다 많이 되돌릴 수 없습니다.', out_entry;
  END IF;
END;
$$;

CREATE FUNCTION stock_entry_apply_lots(e stock_entries) RETURNS void LANGUAGE plpgsql AS $$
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

  -- 나간 것. 들어온 것의 취소면 그 묶음(에서 나갔다가 돌아온 것까지)을 먼저 덜고, 모자란 만큼은 먼저 들어온 묶음에서 던다.
  IF e.qty < 0 THEN
    IF other IS NOT NULL THEN
      SELECT id INTO own FROM stock_lots WHERE entry_id = other;
    END IF;
    todo := -e.qty;
    FOR l IN SELECT * FROM lots_left(e.item_id, e.warehouse_id) ORDER BY (first_id IS NOT DISTINCT FROM own) DESC, turn LOOP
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

-- 반품을 받을 때 어느 묶음의 몇 개가 돌아왔는지 정한다.
CREATE FUNCTION return_line_apply_lots(line return_lines) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  out_entry bigint;
BEGIN
  SELECT e.id INTO out_entry
    FROM returns r JOIN sales_order_lines o ON o.id = line.order_line_id
    JOIN stock_entries e ON e.shipment_id = r.shipment_id AND e.item_id = o.item_id AND e.kind = 'ship'
   WHERE r.id = line.return_id;
  PERFORM lots_give_back(out_entry, line.qty, 'return', NULL, line.id);
END;
$$;

-- 검수할 때 앞에서부터 재고로, 나머지를 폐기로 나눈다.
CREATE FUNCTION return_check_apply_lots(checked return_checks) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  b    record;
  todo integer := checked.restock_qty;
  n    integer;
BEGIN
  FOR b IN SELECT id, qty FROM lot_backs WHERE return_line_id = checked.return_line_id ORDER BY id LOOP
    n := least(todo, b.qty);
    INSERT INTO lot_back_checks(lot_back_id, restock_qty, discard_qty) VALUES (b.id, n, b.qty - n);
    todo := todo - n;
  END LOOP;
END;
$$;

CREATE FUNCTION stock_entry_lots() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN PERFORM stock_entry_apply_lots(NEW); RETURN NULL; END;
$$;
CREATE TRIGGER stock_entries_lots AFTER INSERT ON stock_entries
  FOR EACH ROW EXECUTE FUNCTION stock_entry_lots();
CREATE FUNCTION return_line_lots() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN PERFORM return_line_apply_lots(NEW); RETURN NULL; END;
$$;
CREATE TRIGGER return_lines_lots AFTER INSERT ON return_lines
  FOR EACH ROW EXECUTE FUNCTION return_line_lots();
CREATE FUNCTION return_check_lots() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN PERFORM return_check_apply_lots(NEW); RETURN NULL; END;
$$;
CREATE TRIGGER return_checks_lots AFTER INSERT ON return_checks
  FOR EACH ROW EXECUTE FUNCTION return_check_lots();

-- 같은 품목의 기록은 차례로 묶음을 던다. 앱은 품목 줄을 FOR UPDATE 로 이미 잠그고 들어온다. 앱을 거치지 않은 INSERT 도
-- 서로 기다리게, 25편의 트리거가 거는 잠금을 공유(FOR SHARE)에서 하나만 잡을 수 있는 것으로 바꾼다. 원가·판매가 표의 것은 그대로다.
CREATE FUNCTION stock_entry_lock_item_alone() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM 1 FROM items WHERE id = NEW.item_id FOR NO KEY UPDATE;
  RETURN NEW;
END;
$$;
DROP TRIGGER stock_entries_lock_item ON stock_entries;
CREATE TRIGGER stock_entries_lock_item BEFORE INSERT ON stock_entries
  FOR EACH ROW EXECUTE FUNCTION stock_entry_lock_item_alone();

-- ── 이미 있던 기록 ────────────────────────────────
-- 적은 순서대로 되풀이한다. 반품과 검수는 그 출하의 줄 바로 다음에 한다 (출하의 묶음만 있으면 되고, 재고로 돌린 줄은 그 뒤에 나온다).
DO $$
DECLARE
  e stock_entries;
  l return_lines;
  c return_checks;
BEGIN
  FOR e IN SELECT * FROM stock_entries ORDER BY id LOOP
    PERFORM stock_entry_apply_lots(e);
    CONTINUE WHEN e.kind <> 'ship';
    FOR l IN
      SELECT rl.* FROM return_lines rl JOIN returns r ON r.id = rl.return_id JOIN sales_order_lines o ON o.id = rl.order_line_id
       WHERE r.shipment_id = e.shipment_id AND o.item_id = e.item_id ORDER BY rl.id
    LOOP
      PERFORM return_line_apply_lots(l);
      FOR c IN SELECT * FROM return_checks WHERE return_line_id = l.id LOOP
        PERFORM return_check_apply_lots(c);
      END LOOP;
    END LOOP;
  END LOOP;
END;
$$;
