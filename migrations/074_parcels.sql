-- 74편: 회사로 온 택배. 쓰는 일은 src/parcels.js 가 한다.
-- 보낸 사람, 내용물, 송장은 개인의 것일 수 있어 칸을 만들지 않는다.
-- 오래 있었는지는 저장하지 않는다. 볼 때마다 arrived_on 으로 정한다.

CREATE TABLE parcels (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  owner_id   bigint NOT NULL REFERENCES users(id),   -- 받을 사람
  kind       text NOT NULL CHECK (kind IN ('parcel', 'mail', 'registered')),
  place      text NOT NULL CHECK (char_length(place) BETWEEN 1 AND 60),   -- 마지막으로 둔 곳. here 일 때만 지금 있는 곳이다
  arrived_on date NOT NULL,
  status     text NOT NULL DEFAULT 'here' CHECK (status IN ('here', 'held', 'done', 'back')),
  holder_id  bigint NULL REFERENCES users(id),       -- 대신 가지고 있는 사람
  rev        int NOT NULL DEFAULT 1 CHECK (rev > 0),
  created_by bigint NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  submit_key uuid NOT NULL UNIQUE,
  CONSTRAINT parcels_holder_check CHECK ((status = 'held') = (holder_id IS NOT NULL)),
  CONSTRAINT parcels_other_holds_check CHECK (holder_id <> owner_id)   -- 본인이 가져가면 held 가 아니라 done 이다
);
CREATE INDEX parcels_owner_idx ON parcels(owner_id) WHERE status IN ('here', 'held');
CREATE INDEX parcels_open_idx ON parcels(arrived_on, id) WHERE status IN ('here', 'held');
CREATE TRIGGER parcels_no_delete BEFORE DELETE OR TRUNCATE ON parcels
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();

-- 이력. 추가만 된다. 처음 적은 것도 arrive 로 들어간다.
-- take 는 본인이 가져간 것과 대신 가져간 것 둘 다다. actor_id 가 받을 사람이면 본인이다. got 은 대신 가져간 사람에게서 본인이 받은 것이다.
CREATE TABLE parcel_events (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  parcel_id  bigint NOT NULL REFERENCES parcels(id),
  kind       text NOT NULL CHECK (kind IN ('arrive', 'take', 'got', 'putback', 'move', 'back')),
  place      text NULL CHECK (char_length(place) BETWEEN 1 AND 60),
  reason     text NULL CHECK (char_length(reason) BETWEEN 1 AND 200),
  actor_id   bigint NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT parcel_events_has_place_check CHECK ((kind IN ('arrive', 'putback', 'move')) = (place IS NOT NULL)),
  CONSTRAINT parcel_events_has_reason_check CHECK ((kind = 'back') = (reason IS NOT NULL))
);
CREATE INDEX parcel_events_parcel_idx ON parcel_events(parcel_id, id);
CREATE TRIGGER parcel_events_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON parcel_events
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();
