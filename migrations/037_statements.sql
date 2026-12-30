-- 37편: 잔액표와 연락 기록. 확정한 잔액표는 그때의 숫자를 그대로 두고, 다시 확정하면 새 버전이 생긴다.
-- 약속을 지켰는지와 알림은 저장하지 않는다. src/contacts.js 가 볼 때마다 센다.

-- lines 는 [{ on, kind, label, amount, running }]. 금액은 글자로 적는다 (JSON 의 숫자로 읽으면 큰 값이 달라질 수 있다).
CREATE TABLE partner_statements (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  partner_id   bigint NOT NULL REFERENCES partners(id),
  partner_name text NOT NULL CHECK (partner_name <> ''),
  from_on      date NOT NULL,
  as_of        date NOT NULL,
  version      int NOT NULL CHECK (version > 0),
  opening      bigint NOT NULL,
  closing      bigint NOT NULL,
  lines        jsonb NOT NULL CHECK (jsonb_typeof(lines) = 'array'),
  created_by   bigint NOT NULL REFERENCES users(id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (partner_id, from_on, as_of, version),
  CONSTRAINT partner_statements_days_check CHECK (from_on <= as_of)
);

CREATE TABLE partner_contacts (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  partner_id     bigint NOT NULL REFERENCES partners(id),
  contacted_on   date NOT NULL,
  method         text NOT NULL CHECK (method IN ('phone', 'mail', 'visit')),
  note           text NOT NULL CHECK (char_length(note) <= 200 AND note ~ '\S'),
  promise_on     date NULL,
  promise_amount bigint NULL CHECK (promise_amount > 0),
  created_by     bigint NOT NULL REFERENCES users(id),
  created_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT partner_contacts_promise_check CHECK (num_nonnulls(promise_on, promise_amount) IN (0, 2)),
  CONSTRAINT partner_contacts_days_check CHECK (promise_on >= contacted_on)
);
CREATE INDEX partner_contacts_partner_idx ON partner_contacts(partner_id, id DESC);

CREATE TRIGGER partner_statements_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON partner_statements
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();
CREATE TRIGGER partner_contacts_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON partner_contacts
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();
