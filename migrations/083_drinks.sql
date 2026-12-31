-- 83편: 커피 주문 모으기. 쓰는 일은 src/drinks.js 가 한다.
-- 주문표와 각자 낼 돈은 저장하지 않는다. 볼 때마다 고른 것과 연 때의 메뉴 값으로 센다.

CREATE TABLE drink_rounds (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  title         text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 40),
  closes_at     timestamptz NOT NULL,   -- 이때부터 고를 수 없다. status 가 아직 open 이어도 그렇다
  large_extra   int NOT NULL CHECK (large_extra BETWEEN 0 AND 5000),
  status        text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed', 'ordered', 'cancelled')),
  version       int NOT NULL DEFAULT 0 CHECK (version >= 0),   -- 주문표의 차수. 마감 전에는 0
  cancel_reason text NULL CHECK (char_length(cancel_reason) BETWEEN 1 AND 100),
  rev           int NOT NULL DEFAULT 1 CHECK (rev > 0),
  created_by    bigint NOT NULL REFERENCES users(id),   -- 모으는 사람
  created_at    timestamptz NOT NULL DEFAULT now(),
  submit_key    uuid NOT NULL UNIQUE,
  CONSTRAINT drink_rounds_status_version_check CHECK (CASE status WHEN 'open' THEN version = 0 WHEN 'cancelled' THEN true ELSE version >= 1 END),
  CONSTRAINT drink_rounds_cancel_check CHECK ((status = 'cancelled') = (cancel_reason IS NOT NULL))
);

-- 연 때의 메뉴와 값
CREATE TABLE drink_menu (
  id       bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  round_id bigint NOT NULL REFERENCES drink_rounds(id),
  line_no  int NOT NULL CHECK (line_no BETWEEN 1 AND 20),
  name     text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 20),
  price    int NOT NULL CHECK (price BETWEEN 100 AND 50000),
  UNIQUE (round_id, line_no),
  UNIQUE (round_id, name),
  UNIQUE (round_id, id)
);
CREATE TRIGGER drink_menu_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON drink_menu
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();

-- 답할 사람과 고른 것. choice 가 없으면 아직 안 고른 것이고, 'none'(안 마심)과 다르다.
CREATE TABLE drink_people (
  round_id       bigint NOT NULL REFERENCES drink_rounds(id),
  user_id        bigint NOT NULL REFERENCES users(id),
  choice         text NULL CHECK (choice IN ('none', 'drink')),
  menu_id        bigint NULL,
  temp           text NULL CHECK (temp IN ('hot', 'ice')),
  size           text NULL CHECK (size IN ('regular', 'large')),
  chosen_at      timestamptz NULL,   -- 지금 것이 정해진 때. 모으는 사람이 바꾸면 바꾼 때
  changed_reason text NULL CHECK (char_length(changed_reason) BETWEEN 1 AND 100),
  notice         boolean NOT NULL DEFAULT false,   -- 마감 뒤에 바뀐 것을 아직 안 봤다
  PRIMARY KEY (round_id, user_id),
  FOREIGN KEY (round_id, menu_id) REFERENCES drink_menu(round_id, id),   -- 다른 모음의 메뉴는 고를 수 없다
  CONSTRAINT drink_people_drink_check CHECK (num_nonnulls(menu_id, temp, size) = CASE WHEN choice = 'drink' THEN 3 ELSE 0 END),
  CONSTRAINT drink_people_chosen_check CHECK ((choice IS NULL) = (chosen_at IS NULL)),
  CONSTRAINT drink_people_notice_check CHECK (NOT notice OR changed_reason IS NOT NULL)
);
CREATE INDEX drink_people_user_idx ON drink_people(user_id);

-- 연 뒤에 제목과 더하는 값은 바뀌지 않는다. 주문했거나 취소한 것은 다시 열리지 않고, 차수는 줄지 않는다.
CREATE FUNCTION drink_round_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.id, NEW.title, NEW.large_extra, NEW.created_by, NEW.created_at, NEW.submit_key)
     IS DISTINCT FROM (OLD.id, OLD.title, OLD.large_extra, OLD.created_by, OLD.created_at, OLD.submit_key) THEN
    RAISE EXCEPTION '커피 주문(%)의 제목, 더하는 값, 모으는 사람은 바꿀 수 없습니다.', OLD.id;
  END IF;
  IF NEW.status <> OLD.status AND (OLD.status IN ('ordered', 'cancelled') OR NEW.status = 'open') THEN
    RAISE EXCEPTION '커피 주문(%)은 % 에서 % (으)로 갈 수 없습니다.', OLD.id, OLD.status, NEW.status;
  END IF;
  IF NEW.version < OLD.version THEN
    RAISE EXCEPTION '커피 주문(%)의 차수는 줄지 않습니다.', OLD.id;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER drink_rounds_guard BEFORE UPDATE ON drink_rounds FOR EACH ROW EXECUTE FUNCTION drink_round_guard();
CREATE TRIGGER drink_rounds_no_delete BEFORE DELETE OR TRUNCATE ON drink_rounds
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();

-- 주문했거나 취소한 뒤에는 고른 것이 바뀌지 않는다. '봤음'(notice)만 된다.
CREATE FUNCTION drink_person_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.round_id, NEW.user_id) IS DISTINCT FROM (OLD.round_id, OLD.user_id) THEN
    RAISE EXCEPTION '커피 주문(%)의 답할 사람은 바꿀 수 없습니다.', OLD.round_id;
  END IF;
  IF (NEW.choice, NEW.menu_id, NEW.temp, NEW.size, NEW.chosen_at, NEW.changed_reason)
     IS DISTINCT FROM (OLD.choice, OLD.menu_id, OLD.temp, OLD.size, OLD.chosen_at, OLD.changed_reason)
     AND (SELECT status FROM drink_rounds WHERE id = OLD.round_id) IN ('ordered', 'cancelled') THEN
    RAISE EXCEPTION '커피 주문(%)은 이미 주문했거나 취소했습니다.', OLD.round_id;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER drink_people_guard BEFORE UPDATE ON drink_people FOR EACH ROW EXECUTE FUNCTION drink_person_guard();
