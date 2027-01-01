-- 96편: 횟수권과 쓴 기록. 쓰는 일은 src/passes.js 가 한다.
-- 남은 횟수는 저장하지 않는다. 언제나 산 횟수(total) + 줄(delta)의 합이다. 값, 환불, 언제까지 쓸 수 있는지의 칸은 없다.

-- 연도마다 마지막으로 쓴 횟수권 순번. 27편의 주문번호와 같은 방법이다.
CREATE TABLE pass_counters (
  year    int PRIMARY KEY,
  last_no int NOT NULL CHECK (last_no >= 1)
);

CREATE TABLE passes (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  pass_no       text NOT NULL UNIQUE,
  holder        text NOT NULL CHECK (char_length(holder) BETWEEN 1 AND 20 AND holder ~ '\S'),
  tail          text NULL CHECK (tail ~ '^[0-9]{4}$'),        -- 전화번호 뒤 네 자리. 없어도 된다
  what          text NOT NULL CHECK (char_length(what) BETWEEN 1 AND 40 AND what ~ '\S'),
  total         int NOT NULL CHECK (total BETWEEN 1 AND 100),
  bought_on     date NOT NULL,
  department_id bigint NOT NULL REFERENCES departments(id),   -- 만든 때의 부서. 만든 사람이 옮겨도 그대로다
  created_by    bigint NOT NULL REFERENCES users(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  submit_key    uuid NOT NULL UNIQUE
);
CREATE INDEX passes_department_idx ON passes(department_id);
CREATE TRIGGER passes_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON passes
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();

-- 줄. 추가만 된다. ref_id 는 cancel 이면 취소한 use, giveback 과 keep 이면 그 cancel 이다.
CREATE TABLE pass_entries (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  pass_id    bigint NOT NULL REFERENCES passes(id),
  kind       text NOT NULL CHECK (kind IN ('use', 'cancel', 'giveback', 'keep', 'fix')),
  on_day     date NOT NULL,
  delta      int NOT NULL,
  ref_id     bigint NULL REFERENCES pass_entries(id),
  note       text NULL CHECK (char_length(note) BETWEEN 1 AND 200 AND note ~ '\S'),
  actor_id   bigint NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  submit_key uuid NOT NULL UNIQUE,
  CONSTRAINT pass_entries_delta_check CHECK (
    CASE kind WHEN 'use' THEN delta = -1 WHEN 'giveback' THEN delta = 1 WHEN 'fix' THEN delta BETWEEN -10 AND 10 AND delta <> 0 ELSE delta = 0 END),
  CONSTRAINT pass_entries_has_ref_check CHECK ((kind IN ('cancel', 'giveback', 'keep')) = (ref_id IS NOT NULL)),
  CONSTRAINT pass_entries_has_note_check CHECK ((kind IN ('keep', 'fix')) = (note IS NOT NULL))
);
CREATE INDEX pass_entries_pass_idx ON pass_entries(pass_id, id);
-- 한 use 에 cancel 하나, 한 cancel 에 giveback 과 keep 을 더해 하나. 가리킬 수 있는 종류는 아래 트리거가 정하므로 이것 하나로 둘 다 막힌다.
CREATE UNIQUE INDEX pass_entries_one_per_ref ON pass_entries(ref_id) WHERE ref_id IS NOT NULL;
CREATE TRIGGER pass_entries_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON pass_entries
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();

-- 가리킨 줄, 날, 남은 횟수를 한 번 더 본다. 횟수권 줄을 잠그고 센다. 앱은 이미 잠그고 들어오므로 기다리지 않는다.
CREATE FUNCTION pass_entry_check() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  p passes%ROWTYPE;
  now_left int;
BEGIN
  SELECT * INTO p FROM passes WHERE id = NEW.pass_id FOR UPDATE;
  IF NEW.ref_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM pass_entries WHERE id = NEW.ref_id AND pass_id = NEW.pass_id AND kind = CASE WHEN NEW.kind = 'cancel' THEN 'use' ELSE 'cancel' END) THEN
    RAISE EXCEPTION '횟수권(%)의 % 줄이 가리킬 수 없는 줄(%)입니다.', NEW.pass_id, NEW.kind, NEW.ref_id;
  END IF;
  IF NEW.on_day < p.bought_on OR NEW.on_day > (clock_timestamp() AT TIME ZONE 'Asia/Seoul')::date THEN
    RAISE EXCEPTION '횟수권(%)의 날은 산 날부터 오늘까지입니다.', NEW.pass_id;
  END IF;
  SELECT p.total + coalesce(sum(delta), 0) + NEW.delta INTO now_left FROM pass_entries WHERE pass_id = NEW.pass_id;
  IF now_left < 0 OR now_left > p.total THEN
    RAISE EXCEPTION '횟수권(%)의 남은 횟수는 0보다 작거나 산 횟수보다 많을 수 없습니다.', NEW.pass_id;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER pass_entries_check BEFORE INSERT ON pass_entries FOR EACH ROW EXECUTE FUNCTION pass_entry_check();
