-- 70편: 고객 문의와 답하기로 한 날. 쓰는 일은 src/inquiries.js 가 한다.
-- 넘겼는지는 저장하지 않는다. 볼 때마다 turn 과 answer_by 로 정한다.

-- 연도마다 마지막으로 쓴 문의 순번. 견적번호(67편)와 같은 방법이다.
CREATE TABLE inquiry_counters (
  year    int PRIMARY KEY,
  last_no int NOT NULL CHECK (last_no >= 1)
);

CREATE TABLE inquiries (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  inquiry_no  text NOT NULL UNIQUE,
  partner_id  bigint NOT NULL REFERENCES partners(id),
  title       text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 100),
  received_on date NOT NULL,
  answer_by   date NOT NULL,
  owner_id    bigint NOT NULL REFERENCES users(id),
  turn        text NOT NULL DEFAULT 'ours' CHECK (turn IN ('ours', 'theirs', 'closed')),
  closed_at   timestamptz NULL,
  rev         int NOT NULL DEFAULT 1 CHECK (rev > 0),
  created_by  bigint NOT NULL REFERENCES users(id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  submit_key  uuid NOT NULL UNIQUE,
  CONSTRAINT inquiries_answer_after_received_check CHECK (answer_by >= received_on),
  CONSTRAINT inquiries_closed_check CHECK ((turn = 'closed') = (closed_at IS NOT NULL))
);
CREATE INDEX inquiries_partner_idx ON inquiries(partner_id);
CREATE INDEX inquiries_open_idx ON inquiries(answer_by) WHERE turn <> 'closed';

-- 번호, 거래처, 제목은 접수한 때의 것 그대로다. 바뀌는 것은 차례, 답할 날, 맡은 사람뿐이다.
CREATE FUNCTION inquiry_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.id, NEW.inquiry_no, NEW.partner_id, NEW.title, NEW.created_by, NEW.created_at, NEW.submit_key)
     IS DISTINCT FROM (OLD.id, OLD.inquiry_no, OLD.partner_id, OLD.title, OLD.created_by, OLD.created_at, OLD.submit_key) THEN
    RAISE EXCEPTION '문의(%)의 번호, 거래처, 제목은 바꿀 수 없습니다.', OLD.id;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER inquiries_guard BEFORE UPDATE ON inquiries FOR EACH ROW EXECUTE FUNCTION inquiry_guard();
CREATE TRIGGER inquiries_no_delete BEFORE DELETE OR TRUNCATE ON inquiries
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();

-- 이력. 추가만 된다. 처음 고객이 한 말도 said 로 들어간다.
-- old_by, new_by 는 답하기로 한 날이 바뀐 것이다: promise 에는 늘 있고, said 에는 새로 답할 날을 같이 적었을 때만 있다.
-- late_days 는 늦게 답했을 때만 있다. owner 의 body 는 '앞 사람 → 새 사람' 이고, 까닭을 적었으면 다음 줄에 있다.
CREATE TABLE inquiry_events (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  inquiry_id  bigint NOT NULL REFERENCES inquiries(id),
  kind        text NOT NULL CHECK (kind IN ('said', 'answer', 'note', 'promise', 'owner', 'close')),
  body        text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 2000),
  answered_on date NULL,
  late_days   int NULL CHECK (late_days > 0),
  old_by      date NULL,
  new_by      date NULL,
  actor_id    bigint NOT NULL REFERENCES users(id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT inquiry_events_answer_check CHECK ((kind = 'answer') = (answered_on IS NOT NULL) AND (late_days IS NULL OR kind = 'answer')),
  CONSTRAINT inquiry_events_by_check CHECK (
    num_nonnulls(old_by, new_by) IN (0, 2)
    AND (kind <> 'promise' OR new_by IS NOT NULL)
    AND (new_by IS NULL OR kind IN ('promise', 'said'))),
  CONSTRAINT inquiry_events_short_check CHECK (kind NOT IN ('promise', 'close') OR char_length(body) <= 200)
);
CREATE INDEX inquiry_events_inquiry_idx ON inquiry_events(inquiry_id, id);
CREATE TRIGGER inquiry_events_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON inquiry_events
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();
