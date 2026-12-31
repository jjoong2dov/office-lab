-- 76편: 고객이 맡긴 물건의 수리 접수. 쓰는 일은 src/repairs.js 가 한다.
-- 고객에게 물어봐야 하는지는 저장하지 않는다. 볼 때마다 estimate 와 agreed_amount 로 정한다. 그 기준 금액도 여기에 적지 않는다.

-- 연도마다 마지막으로 쓴 접수 순번. 문의 번호(70편)와 같은 방법이다.
CREATE TABLE repair_counters (
  year    int PRIMARY KEY,
  last_no int NOT NULL CHECK (last_no >= 1)
);

CREATE TABLE repairs (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  repair_no     text NOT NULL UNIQUE,
  customer      text NULL CHECK (char_length(customer) BETWEEN 1 AND 30),   -- 돌려준 지 오래되면 뒤 네 자리와 함께 지운다
  phone_last4   text NULL CHECK (phone_last4 ~ '^[0-9]{4}$'),
  item          text NOT NULL CHECK (char_length(item) BETWEEN 1 AND 60),
  symptom       text NOT NULL CHECK (char_length(symptom) BETWEEN 1 AND 500),
  received_on   date NOT NULL,
  owner_id      bigint NOT NULL REFERENCES users(id),
  status        text NOT NULL DEFAULT 'here' CHECK (status IN ('here', 'quoting', 'fixing', 'ready', 'returned')),
  shop          text NULL CHECK (char_length(shop) BETWEEN 1 AND 50),
  estimate      bigint NULL CHECK (estimate BETWEEN 1 AND 10000000),
  estimate_on   date NULL,     -- 지금 금액을 적은 날
  agreed_amount bigint NULL CHECK (agreed_amount BETWEEN 1 AND 10000000),   -- 고객이 하자고 했다고 직원이 적은 금액. 지금 금액과 다를 수 있다
  agreed_on     date NULL,
  agreed_how    text NULL CHECK (agreed_how IN ('phone', 'visit', 'mail')),
  unrepaired    boolean NOT NULL DEFAULT false,
  status_since  timestamptz NOT NULL DEFAULT now(),
  returned_at   timestamptz NULL,
  rev           int NOT NULL DEFAULT 1 CHECK (rev > 0),
  created_by    bigint NOT NULL REFERENCES users(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  submit_key    uuid NOT NULL UNIQUE,
  CONSTRAINT repairs_forgotten_check CHECK (num_nulls(customer, phone_last4) IN (0, 2) AND (customer IS NOT NULL OR status = 'returned')),
  CONSTRAINT repairs_returned_check CHECK ((status = 'returned') = (returned_at IS NOT NULL)),
  CONSTRAINT repairs_shop_status_check CHECK (CASE status WHEN 'here' THEN shop IS NULL WHEN 'returned' THEN true ELSE shop IS NOT NULL END),
  CONSTRAINT repairs_estimate_day_check CHECK (num_nulls(estimate, estimate_on) IN (0, 2) AND (estimate IS NULL OR shop IS NOT NULL)),
  CONSTRAINT repairs_agreed_check CHECK (num_nulls(agreed_amount, agreed_on, agreed_how) IN (0, 3) AND (agreed_amount IS NULL OR estimate IS NOT NULL)),
  CONSTRAINT repairs_fixing_check CHECK (status <> 'fixing' OR (estimate IS NOT NULL AND NOT unrepaired))
);
CREATE INDEX repairs_open_idx ON repairs(received_on, id) WHERE status <> 'returned';
CREATE INDEX repairs_phone_idx ON repairs(phone_last4);
CREATE INDEX repairs_to_forget_idx ON repairs(returned_at) WHERE customer IS NOT NULL;

-- 접수한 때 적은 것은 바뀌지 않는다. 이름과 뒤 네 자리는 지울 수만 있다.
CREATE FUNCTION repair_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.id, NEW.repair_no, NEW.item, NEW.symptom, NEW.received_on, NEW.created_by, NEW.created_at, NEW.submit_key)
     IS DISTINCT FROM (OLD.id, OLD.repair_no, OLD.item, OLD.symptom, OLD.received_on, OLD.created_by, OLD.created_at, OLD.submit_key) THEN
    RAISE EXCEPTION '수리 접수(%)의 번호, 물건, 이상한 점, 받은 날은 바꿀 수 없습니다.', OLD.id;
  END IF;
  IF (NEW.customer IS NOT NULL AND NEW.customer IS DISTINCT FROM OLD.customer)
     OR (NEW.phone_last4 IS NOT NULL AND NEW.phone_last4 IS DISTINCT FROM OLD.phone_last4) THEN
    RAISE EXCEPTION '수리 접수(%)의 이름과 뒤 네 자리는 지울 수만 있습니다.', OLD.id;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER repairs_guard BEFORE UPDATE ON repairs FOR EACH ROW EXECUTE FUNCTION repair_guard();
CREATE TRIGGER repairs_no_delete BEFORE DELETE OR TRUNCATE ON repairs
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();

-- 이력. 추가만 된다. 고객의 이름과 전화번호는 넣지 않는다.
-- amount: estimate 는 수리점이 말한 금액, agree 는 하자고 한 금액, refuse 는 안 하겠다고 한 금액, fix 는 고치게 한 금액.
-- note: send 는 수리점, agree 는 언제와 어떻게, owner 는 '앞 사람 → 새 사람'(직원), 나머지는 덧붙일 것이 있을 때만.
CREATE TABLE repair_events (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  repair_id  bigint NOT NULL REFERENCES repairs(id),
  kind       text NOT NULL CHECK (kind IN ('receive', 'send', 'estimate', 'agree', 'refuse', 'fix', 'back', 'return', 'owner')),
  amount     bigint NULL CHECK (amount BETWEEN 1 AND 10000000),
  note       text NULL CHECK (char_length(note) BETWEEN 1 AND 200),
  actor_id   bigint NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT repair_events_amount_kind_check CHECK ((kind IN ('estimate', 'agree', 'refuse', 'fix')) = (amount IS NOT NULL))
);
CREATE INDEX repair_events_repair_idx ON repair_events(repair_id, id);
CREATE TRIGGER repair_events_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON repair_events
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();
