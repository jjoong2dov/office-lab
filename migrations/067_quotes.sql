-- 67편: 견적과 차수. 쓰는 일은 src/quotes.js 가 한다.
-- 보낸 차수(sent, replaced)는 앱이 아니라 여기의 트리거가 굳힌다. 고치면 다음 차수가 생긴다.

-- 연도마다 마지막으로 쓴 견적 순번. 주문번호(27편)와 같은 방법이다.
CREATE TABLE quote_counters (
  year    int PRIMARY KEY,
  last_no int NOT NULL CHECK (last_no >= 1)
);

CREATE TABLE quotes (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  quote_no   text NOT NULL UNIQUE,
  partner_id bigint NOT NULL REFERENCES partners(id),
  created_by bigint NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  submit_key uuid NOT NULL UNIQUE
);
CREATE INDEX quotes_partner_idx ON quotes(partner_id);

-- written_by 는 이 차수의 내용을 마지막으로 적은 사람이다. 자기가 적은 할인을 스스로 확인하지 못하게 하는 데 쓴다.
-- 금액의 셈(버리는 순서, 세율)은 앱이 바뀌면 바뀔 수 있어 여기서 다시 계산하지 않는다. 더한 값이 맞는지만 본다.
CREATE TABLE quote_versions (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  quote_id     bigint NOT NULL REFERENCES quotes(id),
  ver          int NOT NULL CHECK (ver >= 1),
  status       text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'asking', 'approved', 'sent', 'replaced')),
  partner_name text NOT NULL CHECK (partner_name <> ''),
  valid_until  date NOT NULL,
  discount     int NOT NULL CHECK (discount BETWEEN 0 AND 30),
  words        text NULL CHECK (char_length(words) BETWEEN 1 AND 300),
  supply       bigint NOT NULL CHECK (supply > 0),
  tax          bigint NOT NULL CHECK (tax >= 0),
  total        bigint NOT NULL,
  written_by   bigint NOT NULL REFERENCES users(id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  sent_on      date NULL,
  sent_by      bigint NULL REFERENCES users(id),
  approved_by  bigint NULL REFERENCES users(id),
  approved_at  timestamptz NULL,
  back_reason  text NULL CHECK (char_length(back_reason) BETWEEN 1 AND 200),
  rev          int NOT NULL DEFAULT 1 CHECK (rev > 0),
  UNIQUE (quote_id, ver),
  CONSTRAINT quote_versions_total_check CHECK (total = supply + tax),
  CONSTRAINT quote_versions_sent_check CHECK (num_nonnulls(sent_on, sent_by) = CASE WHEN status IN ('sent', 'replaced') THEN 2 ELSE 0 END),
  CONSTRAINT quote_versions_approved_check CHECK (
    num_nonnulls(approved_by, approved_at) IN (0, 2)
    AND (status <> 'approved' OR approved_by IS NOT NULL)
    AND (status NOT IN ('draft', 'asking') OR approved_by IS NULL)),
  CONSTRAINT quote_versions_not_self_check CHECK (approved_by <> written_by)
);
-- 견적 하나에 보내기 전인 차수는 하나까지, 지금 견적(sent)도 하나까지
CREATE UNIQUE INDEX quote_versions_one_open ON quote_versions(quote_id) WHERE status IN ('draft', 'asking', 'approved');
CREATE UNIQUE INDEX quote_versions_one_sent ON quote_versions(quote_id) WHERE status = 'sent';

-- list_price 는 적은 단가, unit_price 는 할인한 단가
CREATE TABLE quote_lines (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  version_id bigint NOT NULL REFERENCES quote_versions(id),
  line_no    int NOT NULL CHECK (line_no BETWEEN 1 AND 5),
  item_id    bigint NOT NULL REFERENCES items(id),
  item_name  text NOT NULL CHECK (item_name <> ''),
  unit       text NOT NULL CHECK (unit <> ''),
  qty        int NOT NULL CHECK (qty > 0),
  list_price bigint NOT NULL CHECK (list_price > 0),
  unit_price bigint NOT NULL CHECK (unit_price BETWEEN 1 AND list_price),
  amount     bigint NOT NULL,
  UNIQUE (version_id, line_no),
  UNIQUE (version_id, item_id),
  CONSTRAINT quote_lines_amount_check CHECK (amount = unit_price * qty)
);
CREATE INDEX quote_lines_item_idx ON quote_lines(item_id);

-- 견적에서 바뀔 수 있는 것은 거래처뿐이고, 한 번이라도 보냈으면 그것도 바뀌지 않는다.
CREATE FUNCTION quote_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (to_jsonb(NEW) - 'partner_id') IS DISTINCT FROM (to_jsonb(OLD) - 'partner_id') THEN
    RAISE EXCEPTION '견적(%)의 번호와 만든 사람은 바꿀 수 없습니다.', OLD.id;
  END IF;
  IF NEW.partner_id <> OLD.partner_id AND EXISTS (SELECT 1 FROM quote_versions WHERE quote_id = OLD.id AND status IN ('sent', 'replaced')) THEN
    RAISE EXCEPTION '보낸 견적(%)의 거래처는 바꿀 수 없습니다.', OLD.id;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER quotes_guard BEFORE UPDATE ON quotes FOR EACH ROW EXECUTE FUNCTION quote_guard();
CREATE TRIGGER quotes_no_delete BEFORE DELETE OR TRUNCATE ON quotes FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();

-- 차수의 상태가 바뀌는 길과, 언제 내용이 굳는지.
CREATE FUNCTION quote_version_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  line_sum numeric;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'draft' THEN
      RAISE EXCEPTION '새 차수는 적는 중(draft)으로만 만들 수 있습니다.';
    END IF;
    RETURN NEW;
  END IF;

  -- 보낸 차수: sent → replaced 로 상태만 바뀐다.
  IF OLD.status IN ('sent', 'replaced') THEN
    IF OLD.status = 'sent' AND NEW.status = 'replaced' AND (to_jsonb(NEW) - 'status') = (to_jsonb(OLD) - 'status') THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION '보낸 견적의 차수(%)는 바꿀 수 없습니다.', OLD.id;
  END IF;

  IF (NEW.id, NEW.quote_id, NEW.ver, NEW.created_at) IS DISTINCT FROM (OLD.id, OLD.quote_id, OLD.ver, OLD.created_at) THEN
    RAISE EXCEPTION '차수(%)의 번호는 바꿀 수 없습니다.', OLD.id;
  END IF;
  IF NOT (NEW.status = OLD.status OR (OLD.status, NEW.status) IN (
      ('draft', 'asking'), ('draft', 'sent'), ('asking', 'approved'), ('asking', 'draft'), ('asking', 'sent'), ('approved', 'draft'), ('approved', 'sent'))) THEN
    RAISE EXCEPTION '차수(%)의 상태를 % 에서 % 로 바꿀 수 없습니다.', OLD.id, OLD.status, NEW.status;
  END IF;
  -- 확인을 기다리는 때부터는 draft 로 돌아간 다음에만 내용을 고친다.
  IF OLD.status <> 'draft' AND
     (NEW.partner_name, NEW.valid_until, NEW.discount, NEW.words, NEW.supply, NEW.tax, NEW.total, NEW.written_by) IS DISTINCT FROM
     (OLD.partner_name, OLD.valid_until, OLD.discount, OLD.words, OLD.supply, OLD.tax, OLD.total, OLD.written_by) THEN
    RAISE EXCEPTION '확인을 요청한 차수(%)의 내용은 적는 중으로 돌린 다음에 고칩니다.', OLD.id;
  END IF;
  -- 확인한 사람은 확인하는 순간에만 적힌다.
  IF NEW.approved_by IS NOT NULL AND NEW.approved_by IS DISTINCT FROM OLD.approved_by THEN
    IF NOT (OLD.status = 'asking' AND NEW.status = 'approved') THEN
      RAISE EXCEPTION '차수(%)의 확인은 확인을 기다릴 때만 적을 수 있습니다.', OLD.id;
    END IF;
    IF NEW.approved_by = (SELECT created_by FROM quotes WHERE id = OLD.quote_id) THEN
      RAISE EXCEPTION '자기가 만든 견적(%)은 스스로 확인할 수 없습니다.', OLD.quote_id;
    END IF;
  END IF;
  -- draft 를 벗어나는 순간 줄과 합계가 맞아야 한다. 그 뒤로는 줄도 바뀌지 않는다.
  IF OLD.status = 'draft' AND NEW.status <> 'draft' THEN
    SELECT sum(amount) INTO line_sum FROM quote_lines WHERE version_id = OLD.id;
    IF line_sum IS DISTINCT FROM NEW.supply::numeric THEN
      RAISE EXCEPTION '차수(%)의 줄을 더한 것과 공급가가 다릅니다.', OLD.id;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER quote_versions_guard BEFORE INSERT OR UPDATE ON quote_versions FOR EACH ROW EXECUTE FUNCTION quote_version_guard();
CREATE TRIGGER quote_versions_no_delete BEFORE DELETE OR TRUNCATE ON quote_versions FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();

-- 줄은 적는 중인 차수의 것만 넣고, 고치고, 지운다. 차수를 잠그고 보므로 보내는 일과 겹치지 않는다.
CREATE FUNCTION quote_line_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  at_status text;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.version_id <> OLD.version_id THEN
    RAISE EXCEPTION '견적의 줄(%)을 다른 차수로 옮길 수 없습니다.', OLD.id;
  END IF;
  SELECT status INTO at_status FROM quote_versions
   WHERE id = CASE WHEN TG_OP = 'DELETE' THEN OLD.version_id ELSE NEW.version_id END FOR SHARE;
  IF at_status <> 'draft' THEN
    RAISE EXCEPTION '적는 중이 아닌 차수의 줄은 바꿀 수 없습니다 (% 불가).', TG_OP;
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$$;
CREATE TRIGGER quote_lines_guard BEFORE INSERT OR UPDATE OR DELETE ON quote_lines FOR EACH ROW EXECUTE FUNCTION quote_line_guard();
CREATE TRIGGER quote_lines_no_truncate BEFORE TRUNCATE ON quote_lines FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();

-- 견적도 품목의 거래다. 견적이 있으면 코드와 단위를 바꿀 수 없다 (적은 수량과 단가의 뜻이 달라진다). 이름은 바꿀 수 있다.
CREATE TRIGGER quote_lines_lock_item BEFORE INSERT ON quote_lines
  FOR EACH ROW EXECUTE FUNCTION stock_entry_lock_item();
CREATE OR REPLACE FUNCTION item_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM stock_entries WHERE item_id = OLD.id)
     OR EXISTS (SELECT 1 FROM sales_order_lines WHERE item_id = OLD.id)
     OR EXISTS (SELECT 1 FROM purchase_orders WHERE item_id = OLD.id)
     OR EXISTS (SELECT 1 FROM stock_count_lines WHERE item_id = OLD.id)
     OR EXISTS (SELECT 1 FROM item_costs WHERE item_id = OLD.id)
     OR EXISTS (SELECT 1 FROM item_prices WHERE item_id = OLD.id)
     OR EXISTS (SELECT 1 FROM quote_lines WHERE item_id = OLD.id) THEN
    RAISE EXCEPTION '거래가 있는 품목(%)의 코드와 단위는 바꿀 수 없습니다.', OLD.id;
  END IF;
  RETURN NEW;
END;
$$;
