-- 92편: 값 비교. 같은 물건을 여러 곳에서 받은 값으로 견준다. 쓰는 일은 src/price-checks.js 가 한다.
-- 총액과 순서는 저장하지 않는다. 볼 때마다 센다. 영업팀이 고객에게 보내는 견적(quotes, 67편)과는 다른 것이다.

CREATE TABLE price_checks (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  title       text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 60),
  spec        text NOT NULL CHECK (char_length(spec) BETWEEN 1 AND 60),
  qty         int NOT NULL CHECK (qty BETWEEN 1 AND 10000),
  need_on     date NOT NULL,
  status      text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'picked', 'cancelled')),
  picked_id   bigint NULL,         -- 사람이 고른 견적. 앱은 고르지 않는다
  pick_reason text NULL CHECK (char_length(pick_reason) BETWEEN 1 AND 200),
  rev         int NOT NULL DEFAULT 1 CHECK (rev > 0),   -- 이력이 한 줄 늘 때마다 1 씩 는다
  created_by  bigint NOT NULL REFERENCES users(id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  submit_key  uuid NOT NULL UNIQUE,
  CONSTRAINT price_checks_picked_check CHECK (num_nonnulls(picked_id, pick_reason) = CASE WHEN status = 'picked' THEN 2 ELSE 0 END)
);
CREATE INDEX price_checks_owner_idx ON price_checks(created_by);

CREATE TABLE price_quotes (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  check_id   bigint NOT NULL REFERENCES price_checks(id),
  vendor     text NOT NULL CHECK (char_length(vendor) BETWEEN 1 AND 40 AND vendor = btrim(vendor)),
  unit_price bigint NOT NULL CHECK (unit_price BETWEEN 1 AND 100000000),
  shipping   bigint NULL CHECK (shipping BETWEEN 0 AND 100000000),        -- 0 은 무료, NULL 은 모름
  vat_mode   text NOT NULL CHECK (vat_mode IN ('included', 'extra')),
  vat        bigint NULL CHECK (vat BETWEEN 0 AND 1000000000000),         -- 견적에 적힌 세액. 앱이 셈한 것이 아니다
  arrives_on date NULL,                                                   -- NULL 은 모름
  seen_on    date NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (check_id, vendor),
  UNIQUE (check_id, id),
  CONSTRAINT price_quotes_vat_extra_check CHECK ((vat_mode = 'extra') = (vat IS NOT NULL)),
  CONSTRAINT price_quotes_arrives_after_check CHECK (arrives_on >= seen_on)
);

-- 고른 견적은 그 비교의 것이어야 한다.
ALTER TABLE price_checks ADD CONSTRAINT price_checks_picked_fk FOREIGN KEY (id, picked_id) REFERENCES price_quotes(check_id, id);

-- 무엇을 몇 개 비교하는지는 바뀌지 않는다. 고르거나 그만둔 것은 아무것도 바뀌지 않는다. 배송비를 모르는 견적은 고를 수 없다.
CREATE FUNCTION price_check_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status <> 'open' THEN
    RAISE EXCEPTION '고르거나 그만둔 값 비교(%)는 바꿀 수 없습니다.', OLD.id;
  END IF;
  IF (NEW.id, NEW.title, NEW.spec, NEW.qty, NEW.need_on, NEW.created_by, NEW.created_at, NEW.submit_key)
     IS DISTINCT FROM (OLD.id, OLD.title, OLD.spec, OLD.qty, OLD.need_on, OLD.created_by, OLD.created_at, OLD.submit_key) THEN
    RAISE EXCEPTION '값 비교(%)의 물건, 규격, 수량, 필요한 날, 만든 사람은 바꿀 수 없습니다.', OLD.id;
  END IF;
  IF NEW.status = 'picked' AND EXISTS (SELECT 1 FROM price_quotes WHERE id = NEW.picked_id AND shipping IS NULL) THEN
    RAISE EXCEPTION '배송비를 모르는 견적(%)은 고를 수 없습니다.', NEW.picked_id;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER price_checks_guard BEFORE UPDATE ON price_checks FOR EACH ROW EXECUTE FUNCTION price_check_guard();
CREATE TRIGGER price_checks_no_delete BEFORE DELETE OR TRUNCATE ON price_checks
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();

-- 고르거나 그만둔 비교의 견적은 더하거나 고치거나 지울 수 없다. 비교의 줄을 잠그고 보므로 막 고르는 중에 끼어들지 못한다.
CREATE FUNCTION price_quote_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  now_status text;
BEGIN
  IF TG_OP = 'UPDATE' AND (NEW.id, NEW.check_id, NEW.created_at) IS DISTINCT FROM (OLD.id, OLD.check_id, OLD.created_at) THEN
    RAISE EXCEPTION '견적(%)을 다른 비교로 옮길 수 없습니다.', OLD.id;
  END IF;
  SELECT status INTO now_status FROM price_checks WHERE id = CASE WHEN TG_OP = 'INSERT' THEN NEW.check_id ELSE OLD.check_id END FOR SHARE;
  IF now_status <> 'open' THEN
    RAISE EXCEPTION '고르거나 그만둔 값 비교의 견적은 바꿀 수 없습니다.';
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER price_quotes_guard BEFORE INSERT OR UPDATE OR DELETE ON price_quotes FOR EACH ROW EXECUTE FUNCTION price_quote_guard();
CREATE TRIGGER price_quotes_no_truncate BEFORE TRUNCATE ON price_quotes
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();

-- 이력. 추가만 된다. note 는 quote 면 넣은 곳, edit 과 remove 면 바꾸거나 빼기 전의 값이다.
CREATE TABLE price_check_events (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  check_id   bigint NOT NULL REFERENCES price_checks(id),
  kind       text NOT NULL CHECK (kind IN ('create', 'quote', 'edit', 'remove', 'pick', 'cancel')),
  note       text NULL CHECK (char_length(note) BETWEEN 1 AND 300),
  actor_id   bigint NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX price_check_events_check_idx ON price_check_events(check_id, id);
CREATE TRIGGER price_check_events_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON price_check_events
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();
