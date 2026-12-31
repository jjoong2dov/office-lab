-- 44편: 인사 발령. 미리 넣어 두고, 날짜가 되면 src/personnel.js 의 applyDueOrders 가 소속과 부서장을 함께 바꾼다.
-- to_department_id 와 to_title 은 둘 다 그날부터의 값이다. 하나만 바꾸는 발령이면 바꾸지 않는 쪽에는 지금 값이 들어 있다.
-- 날짜가 내일부터인지는 DB 가 보지 않는다 (넣을 때 personnel.js 가 본다. 늦게 반영하면 지난 날짜인 채로 남기 때문이다).
CREATE TABLE personnel_orders (
  id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id          bigint NOT NULL REFERENCES users(id),
  to_department_id bigint NOT NULL REFERENCES departments(id),
  to_title         text NOT NULL CHECK (char_length(to_title) <= 50 AND to_title ~ '\S'),
  effective_on     date NOT NULL,
  -- none: 부서장 자리를 비우는 발령이 아니다. vacant: 옛 부서의 부서장을 비워 둔다. person: successor_id 가 잇는다.
  successor_mode   text NOT NULL DEFAULT 'none' CHECK (successor_mode IN ('none', 'vacant', 'person')),
  successor_id     bigint NULL REFERENCES users(id),
  becomes_head     boolean NOT NULL DEFAULT false,
  reason           text NOT NULL CHECK (char_length(reason) <= 200 AND reason ~ '\S'),
  status           text NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled', 'applied', 'cancelled', 'failed')),
  fail_reason      text NULL CHECK (fail_reason ~ '\S'),
  created_by       bigint NOT NULL REFERENCES users(id),
  created_at       timestamptz NOT NULL DEFAULT now(),
  applied_at       timestamptz NULL,
  cancelled_by     bigint NULL REFERENCES users(id),
  cancelled_at     timestamptz NULL,
  CONSTRAINT personnel_orders_successor_check CHECK ((successor_mode = 'person') = (successor_id IS NOT NULL) AND successor_id IS DISTINCT FROM user_id),
  CONSTRAINT personnel_orders_applied_check CHECK ((status = 'applied') = (applied_at IS NOT NULL)),
  CONSTRAINT personnel_orders_cancelled_check CHECK (num_nonnulls(cancelled_by, cancelled_at) = CASE status WHEN 'cancelled' THEN 2 ELSE 0 END),
  -- 실패한 것을 취소하면 까닭은 그대로 남는다.
  CONSTRAINT personnel_orders_failed_check CHECK (CASE status WHEN 'failed' THEN fail_reason IS NOT NULL WHEN 'cancelled' THEN true ELSE fail_reason IS NULL END)
);
-- 취소한 것만 빼고, 한 사람에게 같은 날 하나.
CREATE UNIQUE INDEX personnel_orders_one_a_day_idx ON personnel_orders(user_id, effective_on) WHERE status <> 'cancelled';
-- 요청마다 "날짜가 된 것이 있나" 를 본다.
CREATE INDEX personnel_orders_scheduled_idx ON personnel_orders(effective_on, id) WHERE status = 'scheduled';

-- 바뀌는 길: 예정 → 반영됨·취소·실패, 실패 → 예정(다시 시도)·취소. 반영됨과 취소는 그대로 남는다.
-- 날짜는 예정인 동안에만 바뀔 수 있다 (연습용 sample:order-today 가 쓴다. 화면에는 이 길이 없다).
CREATE FUNCTION personnel_order_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  open_columns text[] := ARRAY['status', 'fail_reason', 'applied_at', 'cancelled_by', 'cancelled_at'];
BEGIN
  IF OLD.status = 'scheduled' AND NEW.status = 'scheduled' THEN
    open_columns := ARRAY['effective_on'];
  ELSIF NOT ((OLD.status = 'scheduled' AND NEW.status IN ('applied', 'cancelled', 'failed'))
          OR (OLD.status = 'failed' AND NEW.status IN ('scheduled', 'cancelled'))) THEN
    RAISE EXCEPTION '인사 발령(%)은 이렇게 바꿀 수 없습니다 (% → %).', OLD.id, OLD.status, NEW.status;
  END IF;
  IF to_jsonb(NEW) - open_columns IS DISTINCT FROM to_jsonb(OLD) - open_columns THEN
    RAISE EXCEPTION '인사 발령(%)의 내용은 바꿀 수 없습니다. 취소하고 다시 넣으세요.', OLD.id;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER personnel_orders_guard BEFORE UPDATE ON personnel_orders
  FOR EACH ROW EXECUTE FUNCTION personnel_order_guard();
CREATE TRIGGER personnel_orders_no_delete BEFORE DELETE OR TRUNCATE ON personnel_orders
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();
