-- 95편: 거래처 계좌가 바뀌었다는 연락과, 원래 알던 연락처로 물어본 기록. 쓰는 일은 src/account-changes.js 가 한다.
-- 계좌는 뒤 네 자리만 적는다. 번호 전체와 통장 사진의 칸은 없다. 확인됐는지는 저장하지 않고 checkState 가 정한다 (닫을 때의 값만 closed_state 에 남는다).

CREATE TABLE account_changes (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  partner_id    bigint NOT NULL REFERENCES partners(id),
  came_by       text NOT NULL CHECK (came_by IN ('mail', 'phone', 'message', 'paper')),
  came_on       date NOT NULL,
  tail          text NOT NULL CHECK (tail ~ '^[0-9]{4}$'),   -- 새 계좌의 뒤 네 자리
  note          text NOT NULL DEFAULT '' CHECK (char_length(note) <= 100),
  status        text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done', 'cancelled')),
  cancel_reason text NULL CHECK (char_length(cancel_reason) BETWEEN 1 AND 200),
  closed_state  text NULL CHECK (closed_state IN ('verified', 'unverified', 'denied')),
  closed_by     bigint NULL REFERENCES users(id),
  closed_at     timestamptz NULL,
  rev           int NOT NULL DEFAULT 1 CHECK (rev > 0),
  created_by    bigint NOT NULL REFERENCES users(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  submit_key    uuid NOT NULL UNIQUE,
  -- 숫자가 8개 넘게 이어지는 글은 앱이 먼저 막고(다른 모양의 숫자까지), 여기서 한 번 더 막는다
  CONSTRAINT account_changes_no_numbers CHECK (regexp_replace(note, '[-[:space:]]', '', 'g') !~ '[0-9]{9}'
    AND regexp_replace(coalesce(cancel_reason, ''), '[-[:space:]]', '', 'g') !~ '[0-9]{9}'),
  CONSTRAINT account_changes_closed_check CHECK (
    num_nonnulls(closed_state, closed_by, closed_at) = CASE WHEN status = 'open' THEN 0 ELSE 3 END
    AND (cancel_reason IS NOT NULL) = (status = 'cancelled')
    AND (status <> 'done' OR closed_state = 'verified'))
);
CREATE INDEX account_changes_partner_idx ON account_changes(partner_id);
CREATE INDEX account_changes_open_idx ON account_changes(id) WHERE status = 'open';

-- 바뀌는 것은 닫는 것뿐이고 한 번만이다.
CREATE FUNCTION account_change_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status <> 'open' THEN
    RAISE EXCEPTION '닫은 계좌 변경 확인(%)은 바꿀 수 없습니다.', OLD.id;
  END IF;
  IF (NEW.id, NEW.partner_id, NEW.came_by, NEW.came_on, NEW.tail, NEW.note, NEW.created_by, NEW.created_at, NEW.submit_key)
     IS DISTINCT FROM (OLD.id, OLD.partner_id, OLD.came_by, OLD.came_on, OLD.tail, OLD.note, OLD.created_by, OLD.created_at, OLD.submit_key) THEN
    RAISE EXCEPTION '계좌 변경 확인(%)에 적은 것은 고칠 수 없습니다.', OLD.id;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER account_changes_guard BEFORE UPDATE ON account_changes FOR EACH ROW EXECUTE FUNCTION account_change_guard();
CREATE TRIGGER account_changes_no_delete BEFORE DELETE OR TRUNCATE ON account_changes
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();

-- 물어본 기록. 추가만 된다. 틀렸으면 하나 더 적는다.
CREATE TABLE account_change_checks (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  change_id  bigint NOT NULL REFERENCES account_changes(id),
  via        text NOT NULL CHECK (via IN ('known', 'given')),   -- given 은 바뀌었다는 연락에 적혀 있던 연락처. 확인으로 치지 않는다
  result     text NOT NULL CHECK (result IN ('yes', 'no', 'none')),
  note       text NOT NULL CHECK (char_length(note) BETWEEN 1 AND 100),
  checked_by bigint NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT account_change_checks_no_numbers CHECK (regexp_replace(note, '[-[:space:]]', '', 'g') !~ '[0-9]{9}')
);
CREATE INDEX account_change_checks_change_idx ON account_change_checks(change_id, id);
CREATE TRIGGER account_change_checks_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON account_change_checks
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();

-- 닫은 것에는 더 적을 수 없다. 줄을 잠그고 보므로 막 닫는 중에 끼어들지 못하고, 적는 것끼리는 서로 막지 않는다.
CREATE FUNCTION account_change_check_open() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  now_status text;
BEGIN
  SELECT status INTO now_status FROM account_changes WHERE id = NEW.change_id FOR SHARE;
  IF now_status <> 'open' THEN
    RAISE EXCEPTION '닫은 계좌 변경 확인(%)에는 더 적을 수 없습니다.', NEW.change_id;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER account_change_checks_open BEFORE INSERT ON account_change_checks FOR EACH ROW EXECUTE FUNCTION account_change_check_open();
