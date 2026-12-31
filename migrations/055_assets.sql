-- 55편: 비품 빌려 쓰기. 번호가 붙은 비품 한 대마다 지금 누가 쓰고 언제 돌려주는지.
-- 돌려줬다는 말(returning)과 받은 것(returned)은 다른 상태다. 쓰는 일은 src/assets.js 가 한다.
-- 겹치는 기간을 견주는 btree_gist 는 11편과 22편이 이미 넣었다.

-- 비품 담당(넣고, 내주고, 받는다). 재고 담당(stock_admin)과는 따로다.
ALTER TABLE user_roles DROP CONSTRAINT user_roles_role_check;
ALTER TABLE user_roles ADD CONSTRAINT user_roles_role_check
  CHECK (role IN ('system_admin', 'auditor', 'form_admin', 'leave_admin', 'card_admin', 'stock_admin', 'count_approver', 'cost_viewer', 'closer', 'payer', 'pay_approver', 'hr_manager',
                  'payroll_manager', 'payroll_approver', 'asset_admin'));

CREATE TABLE assets (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  code       text NOT NULL UNIQUE CHECK (code ~ '^[A-Z0-9][A-Z0-9-]{0,19}$'),
  name       text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 60 AND name ~ '\S'),
  note       text NOT NULL DEFAULT '' CHECK (char_length(note) <= 200),
  active     boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- from_on 과 due_on 은 둘 다 빌리는 날에 들어간다('[]'). 앞 사람이 돌려주는 날에 다음 사람이 시작할 수 없다.
CREATE TABLE asset_loans (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  asset_id       bigint NOT NULL REFERENCES assets(id),
  user_id        bigint NOT NULL REFERENCES users(id),
  from_on        date NOT NULL,
  due_on         date NOT NULL,
  status         text NOT NULL DEFAULT 'booked' CHECK (status IN ('booked', 'out', 'returning', 'returned', 'cancelled')),
  handed_by      bigint NULL REFERENCES users(id),
  handed_at      timestamptz NULL,
  returned_place text NULL CHECK (char_length(returned_place) BETWEEN 1 AND 200 AND returned_place ~ '\S'),
  returned_at    timestamptz NULL,
  received_by    bigint NULL REFERENCES users(id),
  received_at    timestamptz NULL,
  condition_note text NULL CHECK (char_length(condition_note) BETWEEN 1 AND 200 AND condition_note ~ '\S'),
  created_at     timestamptz NOT NULL DEFAULT now(),
  cancelled_at   timestamptz NULL,
  CONSTRAINT asset_loans_days_check CHECK (due_on BETWEEN from_on AND from_on + 29),
  CONSTRAINT asset_loans_handed_check CHECK (
    CASE WHEN status IN ('out', 'returning', 'returned') THEN handed_by IS NOT NULL AND handed_at IS NOT NULL
         ELSE handed_by IS NULL AND handed_at IS NULL END),
  -- 담당이 바로 받은 것은 returned 여도 둔 곳이 비어 있다.
  CONSTRAINT asset_loans_place_check CHECK (
    (returned_place IS NULL) = (returned_at IS NULL)
    AND CASE status WHEN 'returning' THEN returned_place IS NOT NULL WHEN 'returned' THEN true ELSE returned_place IS NULL END),
  CONSTRAINT asset_loans_received_check CHECK (
    CASE WHEN status = 'returned' THEN received_by IS NOT NULL AND received_at IS NOT NULL AND condition_note IS NOT NULL
         ELSE received_by IS NULL AND received_at IS NULL AND condition_note IS NULL END),
  CONSTRAINT asset_loans_not_own_check CHECK (received_by <> user_id),   -- 자기가 빌린 것은 받지 못한다
  CONSTRAINT asset_loans_cancelled_check CHECK ((status = 'cancelled') = (cancelled_at IS NOT NULL)),
  CONSTRAINT asset_loans_no_overlap
    EXCLUDE USING gist (asset_id WITH =, daterange(from_on, due_on, '[]') WITH &&) WHERE (status IN ('booked', 'out', 'returning'))
);
-- 한 대를 두 사람이 함께 들고 있을 수 없다. 늦은 것은 기간이 지나 위의 배제 제약에 걸리지 않으므로 따로 막는다.
CREATE UNIQUE INDEX asset_loans_one_holder_key ON asset_loans(asset_id) WHERE status IN ('out', 'returning');
CREATE INDEX asset_loans_asset_idx ON asset_loans(asset_id, from_on);

-- 새 줄은 예약뿐이다. 상태마다 바꿀 수 있는 칸이 정해져 있고, 끝난 줄은 바뀌지 않는다.
-- 상태를 그대로 두고 바꿀 수 있는 것은 날짜뿐이다. 앱에는 날짜를 바꾸는 길이 없다.
CREATE FUNCTION asset_loan_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  may text[];
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'booked' THEN RAISE EXCEPTION '비품 대여는 예약으로 시작해야 합니다.'; END IF;
    RETURN NEW;
  END IF;
  IF OLD.status IN ('returned', 'cancelled') THEN
    RAISE EXCEPTION '끝난 비품 대여(%)는 바꿀 수 없습니다.', OLD.id;
  END IF;
  may := CASE
    WHEN NEW.status = OLD.status THEN ARRAY['from_on', 'due_on']
    WHEN OLD.status = 'booked' AND NEW.status = 'out' THEN ARRAY['status', 'handed_by', 'handed_at']
    WHEN OLD.status = 'booked' AND NEW.status = 'cancelled' THEN ARRAY['status', 'cancelled_at']
    WHEN OLD.status = 'out' AND NEW.status = 'returning' THEN ARRAY['status', 'returned_place', 'returned_at']
    WHEN OLD.status IN ('out', 'returning') AND NEW.status = 'returned' THEN ARRAY['status', 'received_by', 'received_at', 'condition_note']
  END;
  IF may IS NULL THEN
    RAISE EXCEPTION '비품 대여(%)를 % 에서 % 로 바꿀 수 없습니다.', OLD.id, OLD.status, NEW.status;
  END IF;
  IF to_jsonb(NEW) - may IS DISTINCT FROM to_jsonb(OLD) - may THEN
    RAISE EXCEPTION '비품 대여(%)에서 지금 바꿀 수 없는 칸입니다.', OLD.id;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER asset_loans_guard BEFORE INSERT OR UPDATE ON asset_loans FOR EACH ROW EXECUTE FUNCTION asset_loan_guard();

CREATE FUNCTION asset_loan_no_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '비품 대여 기록은 지울 수 없습니다.';
END;
$$;
CREATE TRIGGER asset_loans_no_delete BEFORE DELETE OR TRUNCATE ON asset_loans
  FOR EACH STATEMENT EXECUTE FUNCTION asset_loan_no_delete();
