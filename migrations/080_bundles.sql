-- 80편: 세트의 구성과 세트 만들기·풀기. 쓰는 일은 src/bundles.js 가 하고, 재고 줄은 src/stock.js 가 넣는다.
-- 몇 세트까지 만들 수 있는지는 저장하지 않는다. 볼 때마다 지금 재고로 센다. 주문·출하·반품·원가의 표와 트리거는 그대로다.

-- 한 세트에 드는 것. 한 번에 모두 넣고, 그 뒤에는 더하지도 빼지도 고치지도 않는다.
CREATE TABLE bundle_parts (
  bundle_item_id bigint NOT NULL REFERENCES items(id),
  part_item_id   bigint NOT NULL REFERENCES items(id),
  qty            integer NOT NULL CHECK (qty BETWEEN 1 AND 1000),
  PRIMARY KEY (bundle_item_id, part_item_id),
  CONSTRAINT bundle_parts_not_self_check CHECK (bundle_item_id <> part_item_id)
);
CREATE INDEX bundle_parts_part_idx ON bundle_parts(part_item_id);
CREATE TRIGGER bundle_parts_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON bundle_parts
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();

-- 한 세트의 구성은 INSERT 문장 하나로 모두 들어와야 한다. 그래서 나중에 한 줄을 더하는 것도 여기서 막힌다.
-- 품목을 번호순으로 잠근 다음에 보므로, 두 사람이 동시에 넣어도 세트 안의 세트는 생기지 않는다.
CREATE FUNCTION bundle_parts_check() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM 1 FROM items WHERE id IN (SELECT bundle_item_id FROM added UNION SELECT part_item_id FROM added) ORDER BY id FOR NO KEY UPDATE;
  IF EXISTS (SELECT 1 FROM added a JOIN bundle_parts p ON p.bundle_item_id = a.part_item_id OR p.part_item_id = a.bundle_item_id) THEN
    RAISE EXCEPTION '세트는 다른 세트의 구성품이 될 수 없습니다.';
  END IF;
  IF EXISTS (
    SELECT 1 FROM (SELECT bundle_item_id AS id, count(*) AS n FROM added GROUP BY bundle_item_id) a
     WHERE a.n NOT BETWEEN 2 AND 10 OR a.n <> (SELECT count(*) FROM bundle_parts p WHERE p.bundle_item_id = a.id)) THEN
    RAISE EXCEPTION '세트의 구성은 2가지에서 10가지를 한 번에 정하고, 나중에 더할 수 없습니다.';
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER bundle_parts_check AFTER INSERT ON bundle_parts REFERENCING NEW TABLE AS added
  FOR EACH STATEMENT EXECUTE FUNCTION bundle_parts_check();

-- 연도마다 마지막으로 쓴 순번. 주문번호(27편)와 같은 방법이다.
CREATE TABLE bundle_build_counters (
  year    int PRIMARY KEY,
  last_no int NOT NULL CHECK (last_no >= 1)
);

CREATE TABLE bundle_builds (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  build_no       text NOT NULL UNIQUE,
  bundle_item_id bigint NOT NULL REFERENCES items(id),
  warehouse_id   bigint NOT NULL REFERENCES warehouses(id),
  on_day         date NOT NULL,
  sets           integer NOT NULL CHECK (sets BETWEEN 1 AND 10000),
  built_by       bigint NOT NULL REFERENCES users(id),
  created_at     timestamptz NOT NULL DEFAULT now(),
  submit_key     uuid NOT NULL UNIQUE,
  undone_at      timestamptz NULL,
  undone_by      bigint NULL REFERENCES users(id),
  undo_reason    text NULL CHECK (char_length(undo_reason) <= 200 AND undo_reason ~ '\S'),
  CONSTRAINT bundle_builds_undone_check CHECK (num_nulls(undone_at, undone_by, undo_reason) IN (0, 3))
);
CREATE INDEX bundle_builds_item_idx ON bundle_builds(bundle_item_id, id);
CREATE TRIGGER bundle_builds_no_delete BEFORE DELETE OR TRUNCATE ON bundle_builds
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();

-- 바뀌는 것은 푼 것을 한 번 적는 일뿐이다.
CREATE FUNCTION bundle_build_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.undone_at IS NOT NULL OR NEW.undone_at IS NULL
     OR to_jsonb(NEW) - '{undone_at,undone_by,undo_reason}'::text[] IS DISTINCT FROM to_jsonb(OLD) - '{undone_at,undone_by,undo_reason}'::text[] THEN
    RAISE EXCEPTION '세트 만들기(%)는 한 번 푸는 것만 됩니다.', OLD.build_no;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER bundle_builds_guard BEFORE UPDATE ON bundle_builds
  FOR EACH ROW EXECUTE FUNCTION bundle_build_guard();

-- 만들고 풀면서 생긴 재고 줄. undo 가 true 면 풀 때 생긴 반대 줄이다.
CREATE TABLE bundle_build_entries (
  build_id bigint NOT NULL REFERENCES bundle_builds(id),
  entry_id bigint NOT NULL UNIQUE REFERENCES stock_entries(id),
  undo     boolean NOT NULL
);
CREATE INDEX bundle_build_entries_build_idx ON bundle_build_entries(build_id);
CREATE TRIGGER bundle_build_entries_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON bundle_build_entries
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();

-- 만든 것과 재고 줄의 짝. 트랜잭션이 끝날 때 본다: 세트는 만든 수만큼 들어오고 구성품은 드는 만큼 나갔으며, 풀었으면 그 반대 줄이 모두 있다.
CREATE FUNCTION bundle_build_match() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  b bundle_builds;
BEGIN
  SELECT * INTO b FROM bundle_builds WHERE id = (to_jsonb(NEW) ->> TG_ARGV[0])::bigint;
  IF EXISTS (
    SELECT 1
      FROM (SELECT k.undo, l.item_id, l.kind, b.warehouse_id AS warehouse_id, k.sign * l.qty AS qty
              FROM (SELECT b.bundle_item_id AS item_id, 'in' AS kind, b.sets AS qty
                    UNION ALL
                    SELECT p.part_item_id, 'out', -p.qty * b.sets FROM bundle_parts p WHERE p.bundle_item_id = b.bundle_item_id) l
              JOIN (VALUES (false, 1), (true, -1)) AS k(undo, sign) ON NOT k.undo OR b.undone_at IS NOT NULL) want
      FULL JOIN (SELECT x.undo, e.item_id, e.kind, e.warehouse_id, e.qty
                   FROM bundle_build_entries x JOIN stock_entries e ON e.id = x.entry_id WHERE x.build_id = b.id) have
        USING (undo, item_id, kind, warehouse_id, qty)
     WHERE want.item_id IS NULL OR have.item_id IS NULL) THEN
    RAISE EXCEPTION '세트 만들기(%)와 재고 기록이 맞지 않습니다.', b.build_no;
  END IF;
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER bundle_builds_match AFTER INSERT OR UPDATE ON bundle_builds
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION bundle_build_match('id');
CREATE CONSTRAINT TRIGGER bundle_build_entries_match AFTER INSERT ON bundle_build_entries
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION bundle_build_match('build_id');
