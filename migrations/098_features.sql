-- 98편: 쓰는 업무만 켜기. 쓰는 일은 src/features.js 가 한다.
-- 끄기는 지우기가 아니다. 여기에는 켜져 있는지만 있고, 업무의 자료는 건드리지 않는다.

CREATE TABLE features (
  key        text PRIMARY KEY CHECK (key ~ '^[a-z]+$'),
  state      text NOT NULL DEFAULT 'on' CHECK (state IN ('on', 'off')),
  reason     text NULL CHECK (char_length(reason) BETWEEN 1 AND 200 AND reason ~ '\S'),   -- 지금 꺼져 있는 까닭
  rev        int NOT NULL DEFAULT 1 CHECK (rev > 0),
  changed_by bigint NULL REFERENCES users(id),   -- 한 번도 안 바꿨으면 비어 있다
  changed_at timestamptz NULL,
  CONSTRAINT features_off_reason_check CHECK ((state = 'off') = (reason IS NOT NULL)),
  CONSTRAINT features_changed_check CHECK ((changed_by IS NULL) = (changed_at IS NULL))
);
CREATE TRIGGER features_no_delete BEFORE DELETE OR TRUNCATE ON features
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();

INSERT INTO features(key) VALUES ('rooms'), ('vehicles'), ('courses'), ('parcels');

-- 이력. 추가만 된다. 켤 때의 까닭은 안 적어도 된다.
CREATE TABLE feature_events (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  key        text NOT NULL REFERENCES features(key),
  kind       text NOT NULL CHECK (kind IN ('on', 'off')),
  reason     text NULL CHECK (char_length(reason) BETWEEN 1 AND 200 AND reason ~ '\S'),
  actor_id   bigint NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT feature_events_off_reason_check CHECK (kind = 'on' OR reason IS NOT NULL)
);
CREATE INDEX feature_events_key_idx ON feature_events(key, id);
CREATE TRIGGER feature_events_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON feature_events
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();
