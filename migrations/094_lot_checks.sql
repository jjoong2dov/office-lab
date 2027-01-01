-- 94편: 살펴볼 묶음. 한 묶음에서 나간 출하를 찾아 보고, 사람이 연락한 것을 적는다. 쓰는 일은 src/lot-checks.js 가 한다.
-- 어디로 나갔는지는 저장하지 않는다. 볼 때마다 39편의 lot_uses 와 lot_backs 를 읽는다.

CREATE TABLE lot_checks (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  lot_id     bigint NOT NULL REFERENCES stock_lots(id),   -- 언제나 처음 묶음
  reason     text NOT NULL CHECK (char_length(reason) BETWEEN 1 AND 200),
  status     text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  close_note text NULL CHECK (char_length(close_note) BETWEEN 1 AND 200),
  closed_by  bigint NULL REFERENCES users(id),
  closed_at  timestamptz NULL,
  rev        int NOT NULL DEFAULT 1 CHECK (rev > 0),
  created_by bigint NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  submit_key uuid NOT NULL UNIQUE,
  CONSTRAINT lot_checks_closed_check CHECK (num_nonnulls(close_note, closed_by, closed_at) = CASE WHEN status = 'closed' THEN 3 ELSE 0 END)
);
CREATE UNIQUE INDEX lot_checks_one_open ON lot_checks(lot_id) WHERE status = 'open';
CREATE INDEX lot_checks_creator_idx ON lot_checks(created_by);

CREATE FUNCTION lot_check_first_lot() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM stock_lots WHERE id = NEW.lot_id AND origin_id IS NOT NULL) THEN
    RAISE EXCEPTION '되돌아온 묶음(%)은 처음 묶음으로 바꿔 넣습니다.', NEW.lot_id;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER lot_checks_first_lot BEFORE INSERT ON lot_checks FOR EACH ROW EXECUTE FUNCTION lot_check_first_lot();

-- 바뀌는 것은 끝내는 것뿐이고 한 번만이다.
CREATE FUNCTION lot_check_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status <> 'open' THEN
    RAISE EXCEPTION '끝낸 것(%)은 바꿀 수 없습니다.', OLD.id;
  END IF;
  IF (NEW.id, NEW.lot_id, NEW.reason, NEW.created_by, NEW.created_at, NEW.submit_key)
     IS DISTINCT FROM (OLD.id, OLD.lot_id, OLD.reason, OLD.created_by, OLD.created_at, OLD.submit_key) THEN
    RAISE EXCEPTION '살펴볼 묶음(%)의 묶음, 까닭, 올린 사람은 바꿀 수 없습니다.', OLD.id;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER lot_checks_guard BEFORE UPDATE ON lot_checks FOR EACH ROW EXECUTE FUNCTION lot_check_guard();
CREATE TRIGGER lot_checks_no_delete BEFORE DELETE OR TRUNCATE ON lot_checks
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();

-- 사람이 연락하고 적은 것. 추가만 된다.
CREATE TABLE lot_check_contacts (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  check_id    bigint NOT NULL REFERENCES lot_checks(id),
  shipment_id bigint NOT NULL REFERENCES shipments(id),
  note        text NOT NULL CHECK (char_length(note) BETWEEN 1 AND 100),
  actor_id    bigint NOT NULL REFERENCES users(id),
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX lot_check_contacts_check_idx ON lot_check_contacts(check_id, id);
CREATE TRIGGER lot_check_contacts_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON lot_check_contacts
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();

-- 끝낸 것에는 더 적을 수 없다. 줄을 잠그고 보므로 막 끝내는 중에 끼어들지 못하고, 적는 것끼리는 서로 막지 않는다.
CREATE FUNCTION lot_check_contact_open() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  now_status text;
BEGIN
  SELECT status INTO now_status FROM lot_checks WHERE id = NEW.check_id FOR SHARE;
  IF now_status <> 'open' THEN
    RAISE EXCEPTION '끝낸 것(%)에는 연락을 더 적을 수 없습니다.', NEW.check_id;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER lot_check_contacts_open BEFORE INSERT ON lot_check_contacts FOR EACH ROW EXECUTE FUNCTION lot_check_contact_open();
