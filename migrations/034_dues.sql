-- 34편: 받을 돈. 판매 한 건에 하나씩 생기고, 취소와 반품은 새 줄로 줄인다. 남은 금액은 저장하지 않는다.
-- 세금의 비율과 받을 날의 날수는 DB 가 보지 않는다. src/dues.js 가 정한다.

-- on_day 는 보낸 날(정정이면 원래 날짜, 줄인 줄이면 줄인 날), total 이 거래처가 보낼 금액이다. root_id 는 이 줄이 줄인 원래 줄이다.
CREATE TABLE dues (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  kind         text NOT NULL CHECK (kind IN ('opening', 'sale', 'cancel', 'return', 'correction')),
  partner_id   bigint NOT NULL REFERENCES partners(id),
  partner_name text NOT NULL CHECK (partner_name <> ''),
  sale_id      bigint NULL UNIQUE REFERENCES sales(id),
  root_id      bigint NULL REFERENCES dues(id),
  on_day       date NOT NULL,
  amount       bigint NULL,
  tax          bigint NULL,
  total        bigint NOT NULL,
  due_on       date NOT NULL,
  note         text NOT NULL DEFAULT '',
  created_by   bigint NOT NULL REFERENCES users(id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT dues_columns_check CHECK (
    CASE WHEN kind = 'opening' THEN num_nonnulls(sale_id, amount, tax) = 0
      ELSE num_nulls(sale_id, amount, tax) = 0 AND total = amount + tax END),
  CONSTRAINT dues_sign_check CHECK (
    CASE WHEN kind IN ('opening', 'sale') THEN total > 0 WHEN kind = 'correction' THEN total <> 0 ELSE total < 0 END),
  CONSTRAINT dues_tax_sign_check CHECK (tax = 0 OR sign(tax) = sign(amount)),
  CONSTRAINT dues_note_check CHECK (CASE WHEN kind = 'opening' THEN char_length(note) <= 200 AND note ~ '\S' ELSE note = '' END),
  CONSTRAINT dues_root_check CHECK ((kind IN ('cancel', 'return')) = (root_id IS NOT NULL)),
  CONSTRAINT dues_due_on_check CHECK (root_id IS NOT NULL OR due_on >= on_day)
);
CREATE INDEX dues_root_idx ON dues(root_id);
CREATE INDEX dues_partner_idx ON dues(partner_id);

CREATE TRIGGER dues_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON dues
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();

-- 판매에서 온 줄은 그 판매의 값 그대로여야 한다. 줄인 줄은 원래 판매의 줄을 가리키고, 원래 줄과 줄인 줄의 합은 0보다 작아지지 않는다.
-- 금액이 모두 줄었는데 세금만 남는 것도 막는다. 합을 세는 동안 원래 줄을 잠근다.
CREATE FUNCTION due_check() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  root        dues;
  left_amount numeric;
  left_total  numeric;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM sales s LEFT JOIN corrections c ON c.id = s.correction_id
     WHERE s.id = NEW.sale_id AND (s.kind, s.partner_id, s.partner_name, s.amount, coalesce(c.original_on, s.sold_on))
       = (NEW.kind, NEW.partner_id, NEW.partner_name, NEW.amount, NEW.on_day)) THEN
    RAISE EXCEPTION '받을 돈이 판매(%)와 맞지 않습니다.', NEW.sale_id;
  END IF;
  IF NEW.root_id IS NULL THEN RETURN NEW; END IF;
  SELECT * INTO root FROM dues WHERE id = NEW.root_id FOR UPDATE;
  IF NOT EXISTS (SELECT 1 FROM sales s WHERE s.id = NEW.sale_id AND s.reverses_sale_id = root.sale_id) OR root.due_on <> NEW.due_on THEN
    RAISE EXCEPTION '줄인 받을 돈이 원래 줄(%)과 맞지 않습니다.', NEW.root_id;
  END IF;
  SELECT sum(amount) + NEW.amount, sum(total) + NEW.total INTO left_amount, left_total FROM dues WHERE id = NEW.root_id OR root_id = NEW.root_id;
  IF left_amount < 0 OR left_total < 0 OR (left_amount = 0 AND left_total <> 0) THEN
    RAISE EXCEPTION '받을 돈(%)의 남은 금액이 맞지 않습니다.', NEW.root_id;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER dues_check BEFORE INSERT ON dues
  FOR EACH ROW WHEN (NEW.kind <> 'opening') EXECUTE FUNCTION due_check();

-- 이미 있던 판매. 세금은 앱의 taxOf 와 같은 셈이다 (SQL 이라 지금의 10% 와 30일이 따로 적혀 있다). bigint 의 나눗셈은 0 쪽으로 버린다.
INSERT INTO dues(kind, partner_id, partner_name, sale_id, on_day, amount, tax, total, due_on, created_by)
SELECT s.kind, s.partner_id, s.partner_name, s.id, d.on_day, s.amount, s.amount * 10 / 100, s.amount + s.amount * 10 / 100, d.on_day + 30, s.created_by
  FROM sales s LEFT JOIN corrections c ON c.id = s.correction_id, LATERAL (SELECT coalesce(c.original_on, s.sold_on) AS on_day) d
 WHERE s.reverses_sale_id IS NULL ORDER BY s.id;

-- 줄인 줄의 세금은 줄인 다음 남은 금액의 세금에서 줄이기 전 금액의 세금을 뺀 값이다.
INSERT INTO dues(kind, partner_id, partner_name, sale_id, root_id, on_day, amount, tax, total, due_on, created_by)
SELECT x.kind, x.partner_id, x.partner_name, x.id, r.id, x.sold_on, x.amount, t.tax, x.amount + t.tax, r.due_on, x.created_by
  FROM (SELECT s.*, (sum(s.amount) OVER (PARTITION BY s.reverses_sale_id ORDER BY s.id))::bigint AS reduced
          FROM sales s WHERE s.reverses_sale_id IS NOT NULL) x
  JOIN dues r ON r.sale_id = x.reverses_sale_id,
  LATERAL (SELECT (r.amount + x.reduced) * 10 / 100 - (r.amount + x.reduced - x.amount) * 10 / 100 AS tax) t
 ORDER BY x.id;

-- 받을 돈이 없는 판매는 저장되지 않는다. 트랜잭션이 끝날 때 본다. 둘이 아닌 것은 sale_id 의 UNIQUE 가 지킨다.
CREATE FUNCTION sale_has_due() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM dues WHERE sale_id = NEW.id) THEN
    RAISE EXCEPTION '판매(%)에 받을 돈이 없습니다.', NEW.id;
  END IF;
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER sales_has_due AFTER INSERT ON sales
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION sale_has_due();
