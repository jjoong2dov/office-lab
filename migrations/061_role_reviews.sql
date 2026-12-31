-- 61편: 따로 준 역할을 다시 살펴보기. 쓰는 일은 src/role-reviews.js 가 한다.
-- checked_department_id 는 받은 때, 그 뒤로는 마지막으로 살펴본 때의 부서다. 지금 부서와 다르면 살펴볼 것이다.
-- rev 는 화면과 견주는 번호다. 계속 쓰기로 하거나 그 사람의 부서가 바뀌면(org.js) 하나 오른다.
ALTER TABLE user_roles
  ADD COLUMN granted_at            timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN checked_department_id bigint NULL REFERENCES departments(id),
  ADD COLUMN review_on             date NULL,
  ADD COLUMN rev                   int NOT NULL DEFAULT 1;

-- 이미 있는 역할은 지금 부서와 오늘로 채운다. 그래서 이 migration 전에 옮긴 것은 찾지 못한다.
UPDATE user_roles r
   SET checked_department_id = u.department_id, review_on = (now() AT TIME ZONE 'Asia/Seoul')::date + 90
  FROM users u WHERE u.id = r.user_id;

ALTER TABLE user_roles
  ALTER COLUMN checked_department_id SET NOT NULL,
  ALTER COLUMN review_on SET NOT NULL;

-- 역할을 주는 화면이 없어 SQL 로 넣는다. 부서나 다시 볼 날을 적지 않아도 비지 않게 여기서 채운다. 처음 자료(scripts/seed.js)도 이것이 채운다.
CREATE FUNCTION user_role_fill() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.checked_department_id IS NULL THEN
    SELECT department_id INTO NEW.checked_department_id FROM users WHERE id = NEW.user_id;
  END IF;
  IF NEW.review_on IS NULL THEN
    NEW.review_on := (now() AT TIME ZONE 'Asia/Seoul')::date + 90;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER user_roles_fill BEFORE INSERT ON user_roles
  FOR EACH ROW EXECUTE FUNCTION user_role_fill();

-- 누가 언제 무엇으로 정했는지. 역할을 거두면 user_roles 의 줄은 없어지므로 그 표를 가리키지 않는다.
CREATE TABLE role_reviews (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id    bigint NOT NULL REFERENCES users(id),
  role       text NOT NULL,
  decided    text NOT NULL CHECK (decided IN ('keep', 'revoke')),
  reason     text NULL CHECK (char_length(reason) BETWEEN 1 AND 200 AND reason ~ '\S'),
  decided_by bigint NOT NULL REFERENCES users(id),
  decided_at timestamptz NOT NULL DEFAULT now(),
  review_on  date NULL,
  -- 계속 쓰기는 다른 사람이, 까닭과 다시 볼 날을 적어야 한다. 거둔 것에는 다시 볼 날이 없다.
  CONSTRAINT role_reviews_keep_check CHECK (
    CASE decided WHEN 'keep' THEN decided_by <> user_id AND reason IS NOT NULL AND review_on IS NOT NULL
                 ELSE review_on IS NULL END)
);
CREATE INDEX role_reviews_role_idx ON role_reviews(user_id, role, id DESC);
CREATE TRIGGER role_reviews_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON role_reviews
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();
