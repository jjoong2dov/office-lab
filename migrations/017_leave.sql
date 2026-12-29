-- 17편: 연차. 남은 연차는 어디에도 저장하지 않는다. 규칙(발생)과 기록(사용·조정)만 두고 볼 때마다 더한다 (src/leave-calc.js).
-- 발생 일수와 규칙은 계산을 보여 주려고 지어낸 가상 규칙이다.

-- 입사일. 없으면 연차를 계산하지 않는다.
ALTER TABLE users ADD COLUMN hired_on date NULL;

-- 역할에 leave_admin(연차 담당)을 더한다.
ALTER TABLE user_roles DROP CONSTRAINT user_roles_role_check;
ALTER TABLE user_roles ADD CONSTRAINT user_roles_role_check CHECK (role IN ('system_admin', 'auditor', 'form_admin', 'leave_admin'));

-- 발생 규칙. effective_from 이 같은 줄들이 규칙 한 벌이다. min_years 년부터 days 일이 발생한다.
CREATE TABLE leave_rules (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  effective_from date NOT NULL,
  min_years      int NOT NULL CHECK (min_years >= 0),
  days           numeric(4,1) NOT NULL CHECK (days >= 0 AND days * 2 = trunc(days * 2)),
  UNIQUE (effective_from, min_years)
);

-- 사용·조정 기록. 사용은 음수, 조정은 0 이 아닌 수. created_by 가 NULL 이면 화면을 거치지 않고 넣은 것이다.
CREATE TABLE leave_entries (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id    bigint NOT NULL REFERENCES users(id),
  kind       text NOT NULL CHECK (kind IN ('use', 'adjust')),
  on_day     date NOT NULL,
  days       numeric(4,1) NOT NULL CHECK (days * 2 = trunc(days * 2)),
  reason     text NOT NULL DEFAULT '' CHECK (char_length(reason) <= 200),
  created_by bigint NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT leave_entries_sign_check CHECK (CASE kind WHEN 'use' THEN days < 0 ELSE days <> 0 END),
  CONSTRAINT leave_entries_adjust_reason_check CHECK (kind <> 'adjust' OR reason ~ '\S')
);
CREATE INDEX leave_entries_user_idx ON leave_entries(user_id, on_day, id);

-- 두 표는 추가만 한다. 잘못 넣은 기록은 반대 부호의 조정으로, 규칙은 새 적용 시작일의 한 벌로 바로잡는다.
CREATE FUNCTION leave_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '연차 규칙과 기록(%)은 추가만 할 수 있습니다 (% 불가).', TG_TABLE_NAME, TG_OP;
END;
$$;
CREATE TRIGGER leave_rules_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON leave_rules
  FOR EACH STATEMENT EXECUTE FUNCTION leave_append_only();
CREATE TRIGGER leave_entries_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON leave_entries
  FOR EACH STATEMENT EXECUTE FUNCTION leave_append_only();
