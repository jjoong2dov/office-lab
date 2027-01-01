-- 90편: 세금계산서를 끊었다는 기록. 앱은 발행하지 않는다. 다른 곳에서 끊은 것을 사람이 적는다. 쓰는 일은 src/tax-records.js 가 한다.
-- 맞는지 다른지와 앱이 셈한 금액은 저장하지 않는다. 볼 때마다 출하와 주문에서 셈한다.

CREATE TABLE tax_records (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  shipment_id bigint NOT NULL REFERENCES shipments(id),
  issued_on   date NOT NULL,                                   -- 끊은 날. 보낸 날보다 앞일 수 있다
  supply      bigint NOT NULL CHECK (supply >= 0),             -- 적은 공급가 (원)
  vat         bigint NOT NULL CHECK (vat >= 0),                -- 적은 세액 (원)
  tail        text NULL CHECK (tail ~ '^[A-Z0-9]{4}$'),        -- 번호 뒤 네 글자
  voided_at   timestamptz NULL,
  void_reason text NULL CHECK (char_length(void_reason) BETWEEN 1 AND 200),
  voided_by   bigint NULL REFERENCES users(id),
  rev         int NOT NULL DEFAULT 1 CHECK (rev > 0),
  created_by  bigint NOT NULL REFERENCES users(id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  submit_key  uuid NOT NULL UNIQUE,
  CONSTRAINT tax_records_void_check CHECK (num_nulls(voided_at, void_reason, voided_by) IN (0, 3))
);
-- 무르지 않은 기록은 출하마다 하나다.
CREATE UNIQUE INDEX tax_records_live_key ON tax_records(shipment_id) WHERE voided_at IS NULL;
CREATE INDEX tax_records_shipment_idx ON tax_records(shipment_id, id);

-- 바뀌는 것은 무르지 않은 기록을 무를 때의 세 칸과 rev 뿐이다. 무른 기록은 더 바뀌지 않는다.
CREATE FUNCTION tax_record_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.voided_at IS NOT NULL THEN
    RAISE EXCEPTION '이미 무른 세금계산서 기록(%)은 바꿀 수 없습니다.', OLD.id;
  END IF;
  IF NEW.voided_at IS NULL OR NEW.rev <> OLD.rev + 1
     OR (NEW.id, NEW.shipment_id, NEW.issued_on, NEW.supply, NEW.vat, NEW.tail, NEW.created_by, NEW.created_at, NEW.submit_key)
        IS DISTINCT FROM (OLD.id, OLD.shipment_id, OLD.issued_on, OLD.supply, OLD.vat, OLD.tail, OLD.created_by, OLD.created_at, OLD.submit_key) THEN
    RAISE EXCEPTION '세금계산서 기록(%)은 고칠 수 없습니다. 무르고 새로 적습니다.', OLD.id;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER tax_records_guard BEFORE UPDATE ON tax_records FOR EACH ROW EXECUTE FUNCTION tax_record_guard();
CREATE TRIGGER tax_records_no_delete BEFORE DELETE OR TRUNCATE ON tax_records
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();
