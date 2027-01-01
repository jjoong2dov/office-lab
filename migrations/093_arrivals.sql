-- 93편: 들어올 물건. 발주에 들어올 날을 적고, 그 물건을 기다리는 주문을 이어 둔다. 쓰는 일은 src/arrivals.js 가 한다.
-- 약속한 날을 넘길 것 같은지는 저장하지 않는다. 볼 때마다 센다.

-- 적은 들어올 날. 추가만 된다. 지금 날은 마지막 줄이고, 줄이 없으면 아직 안 적은 것이다.
CREATE TABLE po_dates (
  id                bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  purchase_order_id bigint NOT NULL REFERENCES purchase_orders(id),
  due_on            date NULL,         -- NULL 은 미정
  reason            text NULL CHECK (char_length(reason) BETWEEN 1 AND 100),   -- 처음 적는 것에는 없어도 된다
  set_by            bigint NOT NULL REFERENCES users(id),
  created_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX po_dates_order_idx ON po_dates(purchase_order_id, id);
CREATE TRIGGER po_dates_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON po_dates
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();

-- 이 발주의 물건을 기다리는 주문. promised_on 은 고객에게 약속한 날이고, 사람이 고칠 때만 바뀐다.
CREATE TABLE po_waits (
  id                bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  purchase_order_id bigint NOT NULL REFERENCES purchase_orders(id),
  order_id          bigint NOT NULL REFERENCES sales_orders(id),
  promised_on       date NOT NULL,
  contacted_at      timestamptz NULL,  -- 들어올 날이나 약속한 날이 바뀌면 셋 다 비운다. 적은 것은 po_wait_events 에 남는다
  contacted_note    text NULL CHECK (char_length(contacted_note) BETWEEN 1 AND 100),
  contacted_by      bigint NULL REFERENCES users(id),
  unlinked_at       timestamptz NULL,
  rev               int NOT NULL DEFAULT 1 CHECK (rev > 0),
  created_by        bigint NOT NULL REFERENCES users(id),
  created_at        timestamptz NOT NULL DEFAULT now(),
  submit_key        uuid NOT NULL UNIQUE,
  CONSTRAINT po_waits_contacted_check CHECK (num_nonnulls(contacted_at, contacted_note, contacted_by) IN (0, 3))
);
CREATE UNIQUE INDEX po_waits_one_link ON po_waits(purchase_order_id, order_id) WHERE unlinked_at IS NULL;
CREATE INDEX po_waits_order_idx ON po_waits(order_id);

-- 어느 발주와 어느 주문인지는 바뀌지 않는다. 끊은 것은 아무것도 바뀌지 않는다.
CREATE FUNCTION po_wait_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.unlinked_at IS NOT NULL THEN
    RAISE EXCEPTION '끊은 것(%)은 바꿀 수 없습니다.', OLD.id;
  END IF;
  IF (NEW.id, NEW.purchase_order_id, NEW.order_id, NEW.created_by, NEW.created_at, NEW.submit_key)
     IS DISTINCT FROM (OLD.id, OLD.purchase_order_id, OLD.order_id, OLD.created_by, OLD.created_at, OLD.submit_key) THEN
    RAISE EXCEPTION '이어 둔 것(%)의 발주, 주문, 이은 사람은 바꿀 수 없습니다.', OLD.id;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER po_waits_guard BEFORE UPDATE ON po_waits FOR EACH ROW EXECUTE FUNCTION po_wait_guard();
CREATE TRIGGER po_waits_no_delete BEFORE DELETE OR TRUNCATE ON po_waits
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();

-- 이력. 추가만 된다. day 는 그때 약속한 날(link, promise), note 는 까닭(promise)이나 연락한 내용(contact)이다.
CREATE TABLE po_wait_events (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  wait_id    bigint NOT NULL REFERENCES po_waits(id),
  kind       text NOT NULL CHECK (kind IN ('link', 'promise', 'contact', 'unlink')),
  day        date NULL,
  note       text NULL CHECK (char_length(note) BETWEEN 1 AND 100),
  actor_id   bigint NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT po_wait_events_day_kind_check CHECK ((kind IN ('link', 'promise')) = (day IS NOT NULL)),
  CONSTRAINT po_wait_events_note_kind_check CHECK ((kind IN ('promise', 'contact')) = (note IS NOT NULL))
);
CREATE INDEX po_wait_events_wait_idx ON po_wait_events(wait_id, id);
CREATE TRIGGER po_wait_events_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON po_wait_events
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();
