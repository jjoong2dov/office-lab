-- 31편: 재고 조사. 센 수량으로 덮어쓰지 않고, 줄을 적은 순간의 화면 수량과의 차이만 재고 기록에 더한다.
-- 승인할 때 0 아래가 되는지는 DB 가 보지 않는다. src/stock.js 가 품목 줄을 잠그고 센다.

-- 역할에 count_approver(재고 조사 승인자)를 더한다.
ALTER TABLE user_roles DROP CONSTRAINT user_roles_role_check;
ALTER TABLE user_roles ADD CONSTRAINT user_roles_role_check
  CHECK (role IN ('system_admin', 'auditor', 'form_admin', 'leave_admin', 'card_admin', 'stock_admin', 'count_approver'));

-- 반려하면 counting 으로 돌아가고 submitted_at 은 비운다. reject_note 는 마지막 반려의 이유이고, 다시 올려도 남는다.
CREATE TABLE stock_counts (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  warehouse_id bigint NOT NULL REFERENCES warehouses(id),
  status       text NOT NULL DEFAULT 'counting' CHECK (status IN ('counting', 'submitted', 'approved', 'cancelled')),
  started_by   bigint NOT NULL REFERENCES users(id),
  started_at   timestamptz NOT NULL DEFAULT now(),
  submitted_at timestamptz NULL,
  approved_by  bigint NULL REFERENCES users(id),
  approved_at  timestamptz NULL,
  reject_note  text NULL CHECK (char_length(reject_note) <= 200 AND reject_note ~ '\S'),
  CONSTRAINT stock_counts_submitted_check CHECK ((status IN ('submitted', 'approved')) = (submitted_at IS NOT NULL)),
  CONSTRAINT stock_counts_approved_at_check CHECK ((status = 'approved') = (approved_at IS NOT NULL)),
  CONSTRAINT stock_counts_approved_by_check CHECK ((status = 'approved') = (approved_by IS NOT NULL)),
  CONSTRAINT stock_counts_not_self_check CHECK (approved_by <> started_by)
);
CREATE UNIQUE INDEX stock_counts_one_active ON stock_counts(warehouse_id) WHERE status IN ('counting', 'submitted');

-- book_qty 는 그 줄을 적은 순간의 화면 수량이다. 아직 안 센 줄에는 없다. item_name 은 조사에 넣을 때의 이름이다.
CREATE TABLE stock_count_lines (
  count_id    bigint NOT NULL REFERENCES stock_counts(id),
  item_id     bigint NOT NULL REFERENCES items(id),
  item_name   text NOT NULL CHECK (item_name <> ''),
  book_qty    integer NULL,
  counted_qty integer NULL CHECK (counted_qty >= 0),
  reason      text NOT NULL DEFAULT '' CHECK (char_length(reason) <= 200),
  counted_by  bigint NULL REFERENCES users(id),
  counted_at  timestamptz NULL,
  PRIMARY KEY (count_id, item_id),
  CONSTRAINT stock_count_lines_counted_check CHECK (num_nulls(book_qty, counted_qty, counted_by, counted_at) IN (0, 4))
);
CREATE INDEX stock_count_lines_item_idx ON stock_count_lines(item_id);

CREATE TRIGGER stock_counts_no_delete BEFORE DELETE OR TRUNCATE ON stock_counts
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();
CREATE TRIGGER stock_count_lines_no_delete BEFORE DELETE OR TRUNCATE ON stock_count_lines
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();

-- 줄은 세는 중일 때만 넣고 바꾼다. 조사 줄을 잠그고 보므로 승인 요청과 동시에 와도 섞이지 않는다.
CREATE FUNCTION stock_count_line_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  now_status text;
BEGIN
  IF TG_OP = 'UPDATE' AND (NEW.count_id, NEW.item_id, NEW.item_name) IS DISTINCT FROM (OLD.count_id, OLD.item_id, OLD.item_name) THEN
    RAISE EXCEPTION '조사(%) 줄의 품목은 바꿀 수 없습니다.', OLD.count_id;
  END IF;
  SELECT status INTO now_status FROM stock_counts WHERE id = NEW.count_id FOR SHARE;
  IF now_status IS DISTINCT FROM 'counting' THEN
    RAISE EXCEPTION '세는 중이 아닌 조사(%)의 줄은 바꿀 수 없습니다.', NEW.count_id;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER stock_count_lines_guard BEFORE INSERT OR UPDATE ON stock_count_lines
  FOR EACH ROW EXECUTE FUNCTION stock_count_line_guard();

-- 상태는 정한 길로만 바뀐다. 승인됐거나 그만둔 조사는 끝이다.
CREATE FUNCTION stock_count_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.id, NEW.warehouse_id, NEW.started_by, NEW.started_at) IS DISTINCT FROM (OLD.id, OLD.warehouse_id, OLD.started_by, OLD.started_at) THEN
    RAISE EXCEPTION '조사(%)의 창고와 시작한 사람은 바꿀 수 없습니다.', OLD.id;
  END IF;
  IF (OLD.status, NEW.status) NOT IN (('counting', 'submitted'), ('counting', 'cancelled'), ('submitted', 'approved'), ('submitted', 'counting')) THEN
    RAISE EXCEPTION '조사(%)의 상태를 % 에서 % 로 바꿀 수 없습니다.', OLD.id, OLD.status, NEW.status;
  END IF;
  IF NEW.status = 'counting' AND NEW.reject_note IS NULL THEN
    RAISE EXCEPTION '조사(%)를 돌려보내려면 이유가 있어야 합니다.', OLD.id;
  END IF;
  IF NEW.status <> 'counting' AND NEW.reject_note IS DISTINCT FROM OLD.reject_note THEN
    RAISE EXCEPTION '조사(%)의 반려 이유는 반려할 때만 적습니다.', OLD.id;
  END IF;
  IF NEW.status = 'submitted' AND (
       NOT EXISTS (SELECT 1 FROM stock_count_lines WHERE count_id = OLD.id AND counted_qty IS NOT NULL)
       OR EXISTS (SELECT 1 FROM stock_count_lines WHERE count_id = OLD.id AND counted_qty <> book_qty AND reason !~ '\S')) THEN
    RAISE EXCEPTION '조사(%)에 센 품목이 없거나 이유가 빠진 차이가 있습니다.', OLD.id;
  END IF;
  IF NEW.status = 'approved' AND EXISTS (SELECT 1 FROM stock_count_lines WHERE count_id = OLD.id AND counted_by = NEW.approved_by) THEN
    RAISE EXCEPTION '자기가 센 조사(%)는 승인할 수 없습니다.', OLD.id;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER stock_counts_guard BEFORE UPDATE ON stock_counts
  FOR EACH ROW EXECUTE FUNCTION stock_count_guard();

-- ── 재고 기록 ──────────────────────────────────
-- count 는 승인된 조사의 차이다. 많으면 +, 모자라면 -. 차이가 없는 품목에는 줄이 없다.
ALTER TABLE stock_entries ADD COLUMN count_id bigint NULL REFERENCES stock_counts(id);
ALTER TABLE stock_entries DROP CONSTRAINT stock_entries_kind_check;
ALTER TABLE stock_entries ADD CONSTRAINT stock_entries_kind_check
  CHECK (kind IN ('opening', 'in', 'out', 'ship', 'ship_cancel', 'return', 'receive', 'receive_cancel', 'count'));
ALTER TABLE stock_entries ADD CONSTRAINT stock_entries_count_check CHECK ((kind = 'count') = (count_id IS NOT NULL));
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
  END);
ALTER TABLE stock_entries DROP CONSTRAINT stock_entries_note_check;
ALTER TABLE stock_entries ADD CONSTRAINT stock_entries_note_check
  CHECK (char_length(note) <= 200 AND (kind NOT IN ('in', 'out', 'count') OR note ~ '\S'));
CREATE UNIQUE INDEX stock_entries_one_per_count ON stock_entries(count_id, item_id) WHERE count_id IS NOT NULL;

-- 승인된 조사의 차이와 재고 줄의 짝. 트랜잭션이 끝날 때 본다. 승인되지 않은 조사에는 재고 줄이 없어야 한다.
-- 두 표에서 같이 쓴다. 조사 번호가 든 칸의 이름을 TG_ARGV 로 받는다.
CREATE FUNCTION stock_count_match() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  target bigint := (to_jsonb(NEW) ->> TG_ARGV[0])::bigint;
BEGIN
  IF EXISTS (
    SELECT 1
      FROM (SELECT l.item_id, c.warehouse_id, l.counted_qty - l.book_qty AS qty, l.reason AS note
              FROM stock_count_lines l JOIN stock_counts c ON c.id = l.count_id
             WHERE c.id = target AND c.status = 'approved' AND l.counted_qty <> l.book_qty) a
      FULL JOIN (SELECT item_id, warehouse_id, qty, note FROM stock_entries WHERE count_id = target) b
        USING (item_id, warehouse_id, qty, note)
     WHERE a.item_id IS NULL OR b.item_id IS NULL) THEN
    RAISE EXCEPTION '재고 조사(%)와 재고 기록이 맞지 않습니다.', target;
  END IF;
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER stock_counts_stock_match AFTER UPDATE ON stock_counts
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.status = 'approved') EXECUTE FUNCTION stock_count_match('id');
CREATE CONSTRAINT TRIGGER stock_entries_count_match AFTER INSERT ON stock_entries
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.count_id IS NOT NULL) EXECUTE FUNCTION stock_count_match('count_id');

-- 조사에 들어간 품목도 단위를 바꿀 수 없다. 세는 동안 단위가 바뀌면 적어 둔 수량의 뜻이 달라진다.
CREATE OR REPLACE FUNCTION item_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM stock_entries WHERE item_id = OLD.id)
     OR EXISTS (SELECT 1 FROM sales_order_lines WHERE item_id = OLD.id)
     OR EXISTS (SELECT 1 FROM purchase_orders WHERE item_id = OLD.id)
     OR EXISTS (SELECT 1 FROM stock_count_lines WHERE item_id = OLD.id) THEN
    RAISE EXCEPTION '거래가 있는 품목(%)의 코드와 단위는 바꿀 수 없습니다.', OLD.id;
  END IF;
  RETURN NEW;
END;
$$;
