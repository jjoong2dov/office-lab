-- 47편: 월급 계산 초안. 모두 학습용이다. 초안은 저장하지 않고 볼 때마다 계산한다 (src/pay-calc.js 의 calcPay).
-- 여기에는 계산에 쓸 값만 둔다. 지우지 못하고, 기타 줄의 취소 말고는 바뀌지 않는다.

-- 급여 담당(계산하고 적는다)과 급여 확정(48편). system_admin, hr_manager 와는 따로다.
ALTER TABLE user_roles DROP CONSTRAINT user_roles_role_check;
ALTER TABLE user_roles ADD CONSTRAINT user_roles_role_check
  CHECK (role IN ('system_admin', 'auditor', 'form_admin', 'leave_admin', 'card_admin', 'stock_admin', 'count_approver', 'cost_viewer', 'closer', 'payer', 'pay_approver', 'hr_manager',
                  'payroll_manager', 'payroll_approver'));

-- 급여 조건과 요율. from_month 부터 다음 줄이 시작하기 전까지 쓰인다. created_by 가 NULL 이면 화면을 거치지 않은 처음 자료다.
CREATE TABLE pay_terms (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id    bigint NOT NULL REFERENCES users(id),
  from_month date NOT NULL CHECK (extract(day FROM from_month) = 1),
  base       integer NOT NULL CHECK (base > 0),
  allowance  integer NOT NULL CHECK (allowance >= 0),
  created_by bigint NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, from_month)
);

CREATE TABLE pay_rates (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  code       text NOT NULL CHECK (code IN ('a', 'b')),
  from_month date NOT NULL CHECK (extract(day FROM from_month) = 1),
  rate       numeric(6,4) NOT NULL CHECK (rate >= 0 AND rate < 1),
  created_by bigint NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (code, from_month)
);

-- 정한 시간 밖의 수당. 사람이 적은 금액이고 가장 나중 것(id 가 큰 것)이 쓰인다. 줄이 없는 것과 0원은 다르다.
CREATE TABLE pay_extra_inputs (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id    bigint NOT NULL REFERENCES users(id),
  month      date NOT NULL CHECK (extract(day FROM month) = 1),
  amount     integer NOT NULL CHECK (amount >= 0),
  source     text NOT NULL CHECK (char_length(source) <= 200 AND source ~ '\S'),
  created_by bigint NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX pay_extra_inputs_idx ON pay_extra_inputs(user_id, month, id);

CREATE TABLE pay_other_lines (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id      bigint NOT NULL REFERENCES users(id),
  month        date NOT NULL CHECK (extract(day FROM month) = 1),
  label        text NOT NULL CHECK (char_length(label) <= 50 AND label ~ '\S'),
  amount       integer NOT NULL CHECK (amount <> 0),
  reason       text NOT NULL CHECK (char_length(reason) <= 200 AND reason ~ '\S'),
  created_by   bigint NOT NULL REFERENCES users(id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  cancelled_by bigint NULL REFERENCES users(id),
  cancelled_at timestamptz NULL,
  CONSTRAINT pay_other_lines_cancelled_check CHECK (num_nonnulls(cancelled_by, cancelled_at) IN (0, 2))
);
CREATE INDEX pay_other_lines_idx ON pay_other_lines(user_id, month, id);

CREATE TRIGGER pay_terms_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON pay_terms
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();
CREATE TRIGGER pay_rates_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON pay_rates
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();
CREATE TRIGGER pay_extra_inputs_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON pay_extra_inputs
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();
CREATE TRIGGER pay_other_lines_no_delete BEFORE DELETE OR TRUNCATE ON pay_other_lines
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();

-- 기타 줄에서 바뀌는 것은 취소 한 번뿐이다.
CREATE FUNCTION pay_other_line_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.cancelled_at IS NOT NULL OR NEW.cancelled_at IS NULL
     OR to_jsonb(NEW) - '{cancelled_by,cancelled_at}'::text[] IS DISTINCT FROM to_jsonb(OLD) - '{cancelled_by,cancelled_at}'::text[] THEN
    RAISE EXCEPTION '기타 줄(%)은 한 번 취소하는 것만 됩니다.', OLD.id;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER pay_other_lines_guard BEFORE UPDATE ON pay_other_lines
  FOR EACH ROW EXECUTE FUNCTION pay_other_line_guard();
