-- 33편: 월 마감과 정정. 마감은 풀지 않는다. 마감한 달에 빠진 것은 오늘 날짜의 정정으로 넣는다.
-- 마감 전의 확인 목록(안 적은 출하 등)은 DB 가 보지 않는다. src/closing.js 가 본다.

-- 역할에 closer(마감 담당)를 더한다.
ALTER TABLE user_roles DROP CONSTRAINT user_roles_role_check;
ALTER TABLE user_roles ADD CONSTRAINT user_roles_role_check
  CHECK (role IN ('system_admin', 'auditor', 'form_admin', 'leave_admin', 'card_admin', 'stock_admin', 'count_approver', 'cost_viewer', 'closer'));

-- ── 마감 ─────────────────────────────────────
-- 마감하는 순간의 숫자다. month 는 그 달 1일.
CREATE TABLE month_closes (
  month       date PRIMARY KEY CHECK (extract(day FROM month) = 1),
  closed_by   bigint NOT NULL REFERENCES users(id),
  closed_at   timestamptz NOT NULL DEFAULT now(),
  sales_total bigint NOT NULL,
  sales_count integer NOT NULL CHECK (sales_count >= 0)
);

-- 그 달 마지막 날의 수량. item_id 에 외래 키를 걸지 않는다. 걸면 마감이 품목 줄을 잡으려 하고, 품목을 잠근 채 마감을 기다리는
-- 재고 기록과 서로 멈춰 선다. 여기에는 재고 기록이 있는 품목만 들어오고, 그런 품목은 stock_entries 의 외래 키가 지우지 못하게 한다.
CREATE TABLE month_close_stocks (
  month        date NOT NULL REFERENCES month_closes(month),
  item_id      bigint NOT NULL,
  warehouse_id bigint NOT NULL REFERENCES warehouses(id),
  qty          bigint NOT NULL,
  PRIMARY KEY (month, item_id, warehouse_id)
);

CREATE TRIGGER month_closes_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON month_closes
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();
CREATE TRIGGER month_close_stocks_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON month_close_stocks
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();

-- 마감(배타)과 날짜가 있는 기록(공유)이 같이 쓰는 잠금 번호. 앱도 이 함수로 얻는다.
CREATE FUNCTION month_close_key() RETURNS bigint LANGUAGE sql IMMUTABLE AS $$
  SELECT hashtextextended('month-close', 0)
$$;

-- 이 날짜로는 더 적을 수 없는가. 공유 잠금을 먼저 잡으므로, 진행 중인 마감이 있으면 끝난 다음에 본다.
-- 답을 들은 트랜잭션이 끝날 때까지 새 마감은 기다린다. 잠금 다음의 문장이 새로 읽어야 하므로 VOLATILE 이어야 한다.
-- 마감한 달보다 앞의 달도 닫힌 것으로 본다. 거기에 적으면 마감한 달의 마지막 날 수량이 바뀐다.
CREATE FUNCTION month_closed(day date) RETURNS boolean LANGUAGE plpgsql VOLATILE AS $$
BEGIN
  PERFORM pg_advisory_xact_lock_shared(month_close_key());
  RETURN EXISTS (SELECT 1 FROM month_closes WHERE month >= date_trunc('month', day)::date);
END;
$$;

-- 앞 달부터 차례로만, 지난달까지만 마감한다.
CREATE FUNCTION month_close_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  last_month date;
BEGIN
  PERFORM pg_advisory_xact_lock(month_close_key());
  SELECT max(month) INTO last_month FROM month_closes;
  IF NEW.month <> last_month + interval '1 month' THEN
    RAISE EXCEPTION '마감은 차례로만 할 수 있습니다 (마지막 마감 %).', last_month;
  END IF;
  IF NEW.month >= date_trunc('month', clock_timestamp() AT TIME ZONE 'Asia/Seoul') THEN
    RAISE EXCEPTION '끝나지 않은 달(%)은 마감할 수 없습니다.', NEW.month;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER month_closes_guard BEFORE INSERT ON month_closes
  FOR EACH ROW EXECUTE FUNCTION month_close_guard();

-- 마감한 달의 날짜로는 넣지 못한다. 날짜가 든 칸의 이름을 TG_ARGV 로 받는다. 앱은 오류 코드 MC001 을 409 로 바꾼다.
CREATE FUNCTION refuse_closed_month() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF month_closed((to_jsonb(NEW) ->> TG_ARGV[0])::date) THEN
    RAISE EXCEPTION '마감한 달입니다. 정정으로 적어 주세요' USING ERRCODE = 'MC001';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER stock_entries_month_open BEFORE INSERT ON stock_entries
  FOR EACH ROW EXECUTE FUNCTION refuse_closed_month('on_day');
CREATE TRIGGER sales_month_open BEFORE INSERT ON sales
  FOR EACH ROW EXECUTE FUNCTION refuse_closed_month('sold_on');
CREATE TRIGGER shipments_month_open BEFORE INSERT ON shipments
  FOR EACH ROW EXECUTE FUNCTION refuse_closed_month('shipped_on');
CREATE TRIGGER receipts_month_open BEFORE INSERT ON receipts
  FOR EACH ROW EXECUTE FUNCTION refuse_closed_month('received_on');
CREATE TRIGGER returns_month_open BEFORE INSERT ON returns
  FOR EACH ROW EXECUTE FUNCTION refuse_closed_month('returned_on');

-- ── 정정 ─────────────────────────────────────
-- original_on 은 원래 적었어야 할 날(마감한 달), created_on 은 실제로 넣은 날이다. qty 는 언제나 양수이고 방향은 kind 가 정한다.
CREATE TABLE corrections (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  kind         text NOT NULL CHECK (kind IN ('stock_in', 'stock_out', 'sale_missing', 'sale_wrong')),
  original_on  date NOT NULL,
  item_id      bigint NULL REFERENCES items(id),
  warehouse_id bigint NULL REFERENCES warehouses(id),
  qty          integer NULL CHECK (qty > 0),
  partner_id   bigint NULL REFERENCES partners(id),
  amount       bigint NULL,
  reason       text NOT NULL CHECK (char_length(reason) <= 200 AND reason ~ '\S'),
  evidence_no  text NOT NULL CHECK (char_length(evidence_no) <= 40 AND evidence_no ~ '\S'),
  created_by   bigint NOT NULL REFERENCES users(id),
  created_on   date NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (kind, evidence_no),
  CONSTRAINT corrections_columns_check CHECK (
    CASE WHEN kind IN ('stock_in', 'stock_out')
      THEN num_nulls(item_id, warehouse_id, qty) = 0 AND num_nonnulls(partner_id, amount) = 0
      ELSE num_nulls(partner_id, amount) = 0 AND num_nonnulls(item_id, warehouse_id, qty) = 0 END),
  CONSTRAINT corrections_amount_check CHECK (CASE kind WHEN 'sale_missing' THEN amount > 0 WHEN 'sale_wrong' THEN amount <> 0 ELSE true END)
);
CREATE INDEX corrections_original_idx ON corrections(original_on);
CREATE TRIGGER corrections_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON corrections
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();

CREATE FUNCTION correction_check() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT month_closed(NEW.original_on) THEN
    RAISE EXCEPTION '마감하지 않은 달(%)은 정정하지 않습니다.', NEW.original_on;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER corrections_check BEFORE INSERT ON corrections
  FOR EACH ROW EXECUTE FUNCTION correction_check();

-- 재고 기록의 정정 줄
ALTER TABLE stock_entries ADD COLUMN correction_id bigint NULL UNIQUE REFERENCES corrections(id);
ALTER TABLE stock_entries DROP CONSTRAINT stock_entries_kind_check;
ALTER TABLE stock_entries ADD CONSTRAINT stock_entries_kind_check
  CHECK (kind IN ('opening', 'in', 'out', 'ship', 'ship_cancel', 'return', 'receive', 'receive_cancel', 'count', 'correction'));
ALTER TABLE stock_entries ADD CONSTRAINT stock_entries_correction_check CHECK ((kind = 'correction') = (correction_id IS NOT NULL));
ALTER TABLE stock_entries DROP CONSTRAINT stock_entries_sign_check;
ALTER TABLE stock_entries ADD CONSTRAINT stock_entries_sign_check CHECK (
  CASE kind
    WHEN 'opening' THEN reverses_id IS NULL
    WHEN 'in'   THEN CASE WHEN reverses_id IS NULL THEN qty > 0 ELSE qty < 0 END
    WHEN 'out'  THEN CASE WHEN reverses_id IS NULL THEN qty < 0 ELSE qty > 0 END
    WHEN 'ship' THEN reverses_id IS NULL AND qty < 0
    WHEN 'ship_cancel' THEN reverses_id IS NULL AND qty > 0
    WHEN 'return' THEN reverses_id IS NULL AND qty > 0
    WHEN 'receive' THEN reverses_id IS NULL AND qty > 0
    WHEN 'receive_cancel' THEN reverses_id IS NULL AND qty < 0
    WHEN 'count' THEN reverses_id IS NULL AND qty <> 0
    WHEN 'correction' THEN reverses_id IS NULL AND qty <> 0
  END);
ALTER TABLE stock_entries DROP CONSTRAINT stock_entries_note_check;
ALTER TABLE stock_entries ADD CONSTRAINT stock_entries_note_check
  CHECK (char_length(note) <= 200 AND (kind NOT IN ('in', 'out', 'count', 'correction') OR note ~ '\S'));

-- 판매의 정정 줄. 출하도 주문도 줄(sale_lines)도 없고 금액만 있다.
ALTER TABLE sales ADD COLUMN correction_id bigint NULL UNIQUE REFERENCES corrections(id);
ALTER TABLE sales ALTER COLUMN shipment_id DROP NOT NULL;
ALTER TABLE sales ALTER COLUMN order_id DROP NOT NULL;
ALTER TABLE sales DROP CONSTRAINT sales_kind_check;
ALTER TABLE sales ADD CONSTRAINT sales_kind_check CHECK (kind IN ('sale', 'cancel', 'return', 'correction'));
ALTER TABLE sales ADD CONSTRAINT sales_correction_check CHECK (
  CASE WHEN kind = 'correction' THEN correction_id IS NOT NULL AND num_nonnulls(shipment_id, order_id) = 0
    ELSE correction_id IS NULL AND num_nulls(shipment_id, order_id) = 0 END);
ALTER TABLE sales DROP CONSTRAINT sales_amount_check;
ALTER TABLE sales ADD CONSTRAINT sales_amount_check CHECK (CASE kind WHEN 'sale' THEN amount > 0 WHEN 'correction' THEN amount <> 0 ELSE amount < 0 END);
ALTER TABLE sales DROP CONSTRAINT sales_reverses_check;
ALTER TABLE sales ADD CONSTRAINT sales_reverses_check CHECK ((kind IN ('sale', 'correction')) = (reverses_sale_id IS NULL));

-- 출하와 맞는지는 출하에서 온 판매만 본다. 정정에 줄을 넣으면 sale_lines_match 가 막는다.
DROP TRIGGER sales_match ON sales;
CREATE CONSTRAINT TRIGGER sales_match AFTER INSERT ON sales
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.kind <> 'correction') EXECUTE FUNCTION sale_matches_shipment();

-- 정정과 그 줄의 짝. 트랜잭션이 끝날 때 본다. 종류에 맞는 표에 같은 값의 줄이 정정을 넣은 날짜로 하나 있고, 다른 표에는 없어야 한다.
-- 세 표에서 같이 쓴다. 정정 번호가 든 칸의 이름을 TG_ARGV 로 받는다.
CREATE FUNCTION correction_match() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  c        corrections;
  in_stock boolean;
  in_sales boolean;
BEGIN
  SELECT * INTO c FROM corrections WHERE id = (to_jsonb(NEW) ->> TG_ARGV[0])::bigint;
  in_stock := EXISTS (SELECT 1 FROM stock_entries WHERE correction_id = c.id);
  in_sales := EXISTS (SELECT 1 FROM sales WHERE correction_id = c.id);
  IF c.kind IN ('stock_in', 'stock_out') THEN
    IF NOT in_sales AND EXISTS (
      SELECT 1 FROM stock_entries e WHERE e.correction_id = c.id AND (e.item_id, e.warehouse_id, e.on_day, e.qty)
        = (c.item_id, c.warehouse_id, c.created_on, CASE c.kind WHEN 'stock_in' THEN c.qty ELSE -c.qty END)) THEN
      RETURN NULL;
    END IF;
  ELSIF NOT in_stock AND EXISTS (
    SELECT 1 FROM sales s WHERE s.correction_id = c.id AND (s.partner_id, s.sold_on, s.amount) = (c.partner_id, c.created_on, c.amount)) THEN
    RETURN NULL;
  END IF;
  RAISE EXCEPTION '정정(%)과 재고·판매 기록이 맞지 않습니다.', c.id;
END;
$$;
CREATE CONSTRAINT TRIGGER corrections_match AFTER INSERT ON corrections
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION correction_match('id');
CREATE CONSTRAINT TRIGGER stock_entries_correction_match AFTER INSERT ON stock_entries
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.correction_id IS NOT NULL) EXECUTE FUNCTION correction_match('correction_id');
CREATE CONSTRAINT TRIGGER sales_correction_match AFTER INSERT ON sales
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.correction_id IS NOT NULL) EXECUTE FUNCTION correction_match('correction_id');

-- ── 출하 취소와 입고 취소 ─────────────────────────────
-- 반대 줄은 원래 날짜로 들어가지만(29·30편), 그 달을 마감했으면 취소한 날로 들어간다. 바뀐 것은 on_day 를 정하는 곳뿐이다.
CREATE OR REPLACE FUNCTION shipment_stock_match() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (
    SELECT 1
      FROM (SELECT k.kind, l.item_id, s.warehouse_id, k.sign * sl.qty AS qty,
                   CASE WHEN k.kind = 'ship_cancel' AND month_closed(s.shipped_on) THEN c.cancelled_on ELSE s.shipped_on END AS on_day
              FROM shipment_lines sl JOIN shipments s ON s.id = sl.shipment_id JOIN sales_order_lines l ON l.id = sl.order_line_id
              LEFT JOIN shipment_cancels c ON c.shipment_id = s.id
              JOIN (VALUES ('ship', -1), ('ship_cancel', 1)) AS k(kind, sign) ON k.kind = 'ship' OR c.shipment_id IS NOT NULL
             WHERE sl.shipment_id = NEW.shipment_id) a
      FULL JOIN (SELECT kind, item_id, warehouse_id, on_day, qty FROM stock_entries WHERE shipment_id = NEW.shipment_id) b
        USING (kind, item_id, warehouse_id, on_day, qty)
     WHERE a.item_id IS NULL OR b.item_id IS NULL) THEN
    RAISE EXCEPTION '출하(%)의 줄과 재고 기록이 맞지 않습니다.', NEW.shipment_id;
  END IF;
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION receipt_stock_match() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (
    SELECT 1
      FROM (SELECT k.kind, p.item_id, r.warehouse_id, k.sign * r.qty AS qty,
                   CASE WHEN k.kind = 'receive_cancel' AND month_closed(r.received_on) THEN c.cancelled_on ELSE r.received_on END AS on_day
              FROM receipts r JOIN purchase_orders p ON p.id = r.purchase_order_id
              LEFT JOIN receipt_cancels c ON c.receipt_id = r.id
              JOIN (VALUES ('receive', 1), ('receive_cancel', -1)) AS k(kind, sign) ON k.kind = 'receive' OR c.receipt_id IS NOT NULL
             WHERE r.id = NEW.receipt_id AND r.qty > 0) a
      FULL JOIN (SELECT kind, item_id, warehouse_id, on_day, qty FROM stock_entries WHERE receipt_id = NEW.receipt_id) b
        USING (kind, item_id, warehouse_id, on_day, qty)
     WHERE a.item_id IS NULL OR b.item_id IS NULL) THEN
    RAISE EXCEPTION '입고(%)와 재고 기록이 맞지 않습니다.', NEW.receipt_id;
  END IF;
  RETURN NULL;
END;
$$;
