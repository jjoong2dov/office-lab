-- 85편: 방문 손님. 쓰는 일은 src/visits.js 가 한다.
-- 신분증 번호, 전화번호, 얼굴 사진, 방문 목적은 적는 칸이 없다.
-- 나간 확인이 빠졌는지와 지울 때가 됐는지는 저장하지 않는다. 볼 때마다 정한다. 며칠인지도 여기에 적지 않는다.

CREATE TABLE visits (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  visitor      text NOT NULL CHECK (char_length(visitor) BETWEEN 1 AND 30 AND visitor ~ '\S'),
  company      text NOT NULL DEFAULT '' CHECK (char_length(company) <= 30),
  host_id      bigint NOT NULL REFERENCES users(id),   -- 만날 사람
  planned_on   date NOT NULL,
  planned_time time NULL,
  status       text NOT NULL DEFAULT 'planned' CHECK (status IN ('planned', 'in', 'out', 'cancel')),
  arrived_at   timestamptz NULL,
  left_at      timestamptz NULL,                -- 나간 때. 모르면 비우고 left_unknown 이 true 다. 지어낸 때를 넣지 않는다
  left_unknown boolean NOT NULL DEFAULT false,
  closed_at    timestamptz NULL,                -- 나간 것을 확인하거나 취소한 때. 나간 때와 다르다
  arrived_by   bigint NULL REFERENCES users(id),
  closed_by    bigint NULL REFERENCES users(id),
  rev          int NOT NULL DEFAULT 1 CHECK (rev > 0),
  created_by   bigint NOT NULL REFERENCES users(id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  submit_key   uuid NOT NULL UNIQUE,
  CONSTRAINT visits_arrived_check CHECK (num_nonnulls(arrived_at, arrived_by) = CASE WHEN status IN ('in', 'out') THEN 2 ELSE 0 END),
  CONSTRAINT visits_closed_check CHECK (num_nonnulls(closed_at, closed_by) = CASE WHEN status IN ('out', 'cancel') THEN 2 ELSE 0 END),
  CONSTRAINT visits_left_check CHECK ((left_at IS NOT NULL)::int + left_unknown::int = (status = 'out')::int),
  CONSTRAINT visits_left_order_check CHECK (left_at >= arrived_at)
);
CREATE INDEX visits_host_idx ON visits(host_id);
CREATE INDEX visits_writer_idx ON visits(created_by);
CREATE INDEX visits_in_idx ON visits(arrived_at) WHERE status = 'in';
CREATE INDEX visits_planned_idx ON visits(planned_on);

-- 누가 누구를 만나러 온 것인지는 바뀌지 않고, 상태는 정한 길로만 간다. 끝난 것은 다시 열리지 않는다.
CREATE FUNCTION visit_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.id, NEW.visitor, NEW.company, NEW.host_id, NEW.created_by, NEW.created_at, NEW.submit_key)
     IS DISTINCT FROM (OLD.id, OLD.visitor, OLD.company, OLD.host_id, OLD.created_by, OLD.created_at, OLD.submit_key) THEN
    RAISE EXCEPTION '방문(%)의 손님, 만날 사람, 적은 사람은 바꿀 수 없습니다.', OLD.id;
  END IF;
  IF NEW.status <> OLD.status AND (OLD.status, NEW.status) NOT IN (('planned', 'in'), ('planned', 'cancel'), ('in', 'out')) THEN
    RAISE EXCEPTION '방문(%)은 % 에서 % 로 바꿀 수 없습니다.', OLD.id, OLD.status, NEW.status;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER visits_guard BEFORE UPDATE ON visits FOR EACH ROW EXECUTE FUNCTION visit_guard();

-- 줄을 정말 지우는 표다. 다만 나간 확인을 안 한 것은 지울 수 없다. 먼저 확인해야 한다.
CREATE FUNCTION visit_delete_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status = 'in' THEN
    RAISE EXCEPTION '방문(%)은 나간 확인을 하기 전에는 지울 수 없습니다.', OLD.id;
  END IF;
  RETURN OLD;
END;
$$;
CREATE TRIGGER visits_delete_guard BEFORE DELETE ON visits FOR EACH ROW EXECUTE FUNCTION visit_delete_guard();
CREATE TRIGGER visits_no_truncate BEFORE TRUNCATE ON visits FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();

-- 몇 건을 언제 누가 지웠는지. 추가만 된다. 누구의 기록이었는지는 적지 않는다.
CREATE TABLE visit_purges (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  count      int NOT NULL CHECK (count > 0),
  before_day date NOT NULL,   -- 기준이 되는 날이 이날보다 앞인 것을 지웠다
  actor_id   bigint NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER visit_purges_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON visit_purges
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();
