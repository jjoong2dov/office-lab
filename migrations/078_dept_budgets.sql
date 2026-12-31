-- 78편: 부서의 달 예산. 부서 하나, 달 하나에 금액 하나. 쓰는 일은 src/budgets.js 가 한다.
-- 결재 난 돈, 결재 중인 돈, 남은 돈은 저장하지 않는다. 볼 때마다 경비 청구(expense_claims)에서 다시 센다. 정하지 않은 달은 줄이 없다(0원이 아니다).

CREATE TABLE dept_budgets (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  department_id bigint NOT NULL REFERENCES departments(id),
  month         date NOT NULL CHECK (extract(day FROM month) = 1),   -- 그 달 1일
  amount        bigint NOT NULL CHECK (amount BETWEEN 0 AND 1000000000),   -- budgets.js 의 BUDGET_MAX 와 같은 숫자
  rev           int NOT NULL DEFAULT 1 CHECK (rev > 0),
  UNIQUE (department_id, month)
);

-- 금액만 바뀌고, 바뀔 때마다 rev 가 1 씩 는다.
CREATE FUNCTION dept_budget_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.id, NEW.department_id, NEW.month) IS DISTINCT FROM (OLD.id, OLD.department_id, OLD.month) OR NEW.rev <> OLD.rev + 1 THEN
    RAISE EXCEPTION '부서 예산(%)은 금액만, rev 를 1 올리면서 바꿀 수 있습니다.', OLD.id;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER dept_budgets_guard BEFORE UPDATE ON dept_budgets FOR EACH ROW EXECUTE FUNCTION dept_budget_guard();
CREATE TRIGGER dept_budgets_no_delete BEFORE DELETE OR TRUNCATE ON dept_budgets
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();

-- 누가 언제 얼마에서 얼마로 바꿨는지. 추가만 된다. 처음 정한 줄은 old_amount 가 NULL 이고, 까닭을 비워도 된다.
CREATE TABLE dept_budget_log (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  budget_id  bigint NOT NULL REFERENCES dept_budgets(id),
  old_amount bigint NULL CHECK (old_amount BETWEEN 0 AND 1000000000),
  new_amount bigint NOT NULL CHECK (new_amount BETWEEN 0 AND 1000000000),
  reason     text NULL CHECK (char_length(reason) BETWEEN 1 AND 200 AND reason ~ '\S'),
  actor_id   bigint NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT dept_budget_log_change_reason_check CHECK (old_amount IS NULL OR reason IS NOT NULL)
);
CREATE INDEX dept_budget_log_budget_idx ON dept_budget_log(budget_id, id);
CREATE UNIQUE INDEX dept_budget_log_one_first ON dept_budget_log(budget_id) WHERE old_amount IS NULL;
CREATE TRIGGER dept_budget_log_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON dept_budget_log
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();
