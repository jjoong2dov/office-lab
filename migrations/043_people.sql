-- 43편: 직원 정보. 연락처와 사번(people), 본인이 고친 때(people_changes), 이름·입사일을 바꿔 달라는 요청(people_requests).
-- 이름·부서·직급·입사일은 앞 편 그대로 users 에 있다. 누가 어느 칸을 보는지는 DB 가 보지 않는다. src/people-fields.js 의 표 한 곳에 있다.

-- 사번은 S 와 네 자리. 9999 를 넘으면 계정을 만들 수 없다 (번호를 다시 쓰지 않는다).
CREATE SEQUENCE people_staff_no_seq MAXVALUE 9999;

CREATE TABLE people (
  user_id    bigint PRIMARY KEY REFERENCES users(id),
  staff_no   text NOT NULL UNIQUE DEFAULT 'S' || lpad(nextval('people_staff_no_seq')::text, 4, '0') CHECK (staff_no ~ '^S[0-9]{4}$'),
  ext        text NOT NULL DEFAULT '' CHECK (char_length(ext) <= 6),
  phone      text NOT NULL DEFAULT '' CHECK (char_length(phone) <= 20),
  email      text NOT NULL DEFAULT '' CHECK (char_length(email) <= 100),
  address    text NOT NULL DEFAULT '' CHECK (char_length(address) <= 200),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER SEQUENCE people_staff_no_seq OWNED BY people.staff_no;

-- 이미 있는 사람은 계정이 만들어진 순서대로, 앞으로 만드는 사람은 계정이 들어갈 때 붙는다. 어느 길로 만들어도 빠지지 않게 DB 가 한다.
INSERT INTO people(user_id) SELECT id FROM users ORDER BY id;

CREATE FUNCTION people_for_new_user() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO people(user_id) VALUES (NEW.id);
  RETURN NULL;
END;
$$;
CREATE TRIGGER users_make_people AFTER INSERT ON users
  FOR EACH ROW EXECUTE FUNCTION people_for_new_user();

CREATE FUNCTION people_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.user_id <> OLD.user_id OR NEW.staff_no <> OLD.staff_no THEN
    RAISE EXCEPTION '사번은 바꿀 수 없습니다.';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER people_guard BEFORE UPDATE ON people
  FOR EACH ROW EXECUTE FUNCTION people_guard();
CREATE TRIGGER people_no_delete BEFORE DELETE OR TRUNCATE ON people
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();

-- 어느 칸이 언제 바뀌었는지만. 옛 값도 새 값도 넣을 칸이 없다.
CREATE TABLE people_changes (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id    bigint NOT NULL REFERENCES users(id),
  field      text NOT NULL CHECK (field IN ('ext', 'phone', 'email', 'address')),
  changed_by bigint NOT NULL REFERENCES users(id),
  at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX people_changes_user_idx ON people_changes(user_id, id);
CREATE TRIGGER people_changes_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON people_changes
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();

-- old_value 는 요청할 때의 값(입사일이 없었으면 빈 글자)이다. 처리할 때 지금 값과 견준다. 거둔 것은 decided_by 가 본인이다.
CREATE TABLE people_requests (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id    bigint NOT NULL REFERENCES users(id),
  field      text NOT NULL CHECK (field IN ('display_name', 'hired_on')),
  old_value  text NOT NULL,
  new_value  text NOT NULL CHECK (char_length(new_value) <= 50 AND new_value ~ '\S'),
  reason     text NOT NULL CHECK (char_length(reason) <= 200 AND reason ~ '\S'),
  status     text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'rejected', 'withdrawn')),
  note       text NULL CHECK (char_length(note) <= 200 AND note ~ '\S'),
  decided_by bigint NULL REFERENCES users(id),
  decided_at timestamptz NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT people_requests_changes_check CHECK (new_value <> old_value),
  CONSTRAINT people_requests_decided_check CHECK (num_nonnulls(decided_by, decided_at) = CASE status WHEN 'pending' THEN 0 ELSE 2 END),
  CONSTRAINT people_requests_rejected_note_check CHECK (status <> 'rejected' OR note IS NOT NULL),
  -- 자기 요청은 거두는 것만 할 수 있다.
  CONSTRAINT people_requests_self_check CHECK (status = 'pending' OR (decided_by = user_id) = (status = 'withdrawn'))
);
CREATE UNIQUE INDEX people_requests_one_pending_idx ON people_requests(user_id, field) WHERE status = 'pending';
CREATE INDEX people_requests_user_idx ON people_requests(user_id, id);

CREATE FUNCTION people_request_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status <> 'pending'
     OR to_jsonb(NEW) - ARRAY['status', 'note', 'decided_by', 'decided_at']
        IS DISTINCT FROM to_jsonb(OLD) - ARRAY['status', 'note', 'decided_by', 'decided_at'] THEN
    RAISE EXCEPTION '직원 정보 요청(%)은 이렇게 바꿀 수 없습니다.', OLD.id;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER people_requests_guard BEFORE UPDATE ON people_requests
  FOR EACH ROW EXECUTE FUNCTION people_request_guard();
CREATE TRIGGER people_requests_no_delete BEFORE DELETE OR TRUNCATE ON people_requests
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();
