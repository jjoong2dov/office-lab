-- 49편: 월급 명세서의 제공·전달과 연 기록. 명세서의 내용은 48편의 pay_slips 와 pay_slip_lines 에 있고 여기에는 없다.
-- 두 표 모두 추가만 된다. 쓰는 일은 src/payslips.js 가 한다.

-- 가장 나중 줄(id 가 큰 것)이 지금 상태다.
--   provided 화면으로 제공, needed 다른 방법으로 전달해야 함, delivered 전달함, failed 전달 실패
-- on_day 는 제공한 날이나 전달해야 하게 된 날, 전달했거나 실패를 안 날이다.
CREATE TABLE pay_slip_deliveries (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  slip_id    bigint NOT NULL REFERENCES pay_slips(id),
  status     text NOT NULL CHECK (status IN ('provided', 'needed', 'delivered', 'failed')),
  method     text NULL CHECK (method IN ('screen', 'paper', 'post', 'mail')),
  on_day     date NOT NULL,
  note       text NULL CHECK (char_length(note) <= 200 AND note ~ '\S'),
  created_by bigint NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  -- 제공은 화면으로만, 전달은 화면이 아닌 방법으로만. 실패는 넷 다 될 수 있다(화면으로 못 봤다고 할 때).
  CONSTRAINT pay_slip_deliveries_status_method_check CHECK (CASE status
    WHEN 'provided' THEN method IS NOT DISTINCT FROM 'screen'
    WHEN 'needed' THEN method IS NULL
    WHEN 'delivered' THEN method IS NOT NULL AND method <> 'screen'
    ELSE method IS NOT NULL END)
);
CREATE INDEX pay_slip_deliveries_slip_idx ON pay_slip_deliveries(slip_id, id);
-- 제공은 명세서마다 한 번이다.
CREATE UNIQUE INDEX pay_slip_deliveries_once_idx ON pay_slip_deliveries(slip_id) WHERE status IN ('provided', 'needed');

-- 본인이 연 것은 reason 이 비고 처음 한 번만, 남이 연 것은 열 때마다 까닭과 함께.
CREATE TABLE pay_slip_views (
  id        bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  slip_id   bigint NOT NULL REFERENCES pay_slips(id),
  viewer_id bigint NOT NULL REFERENCES users(id),
  reason    text NULL CHECK (char_length(reason) <= 200 AND reason ~ '\S'),
  viewed_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX pay_slip_views_slip_idx ON pay_slip_views(slip_id, id);
CREATE UNIQUE INDEX pay_slip_views_first_idx ON pay_slip_views(slip_id) WHERE reason IS NULL;

CREATE TRIGGER pay_slip_deliveries_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON pay_slip_deliveries
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();
CREATE TRIGGER pay_slip_views_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON pay_slip_views
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();

-- 확정한 월급의 명세서만 제공하고, 전달과 실패는 제공을 누른 다음에만 적는다.
CREATE FUNCTION pay_slip_delivery_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pay_slips s JOIN pay_runs r ON r.id = s.run_id WHERE s.id = NEW.slip_id AND r.status = 'confirmed') THEN
    RAISE EXCEPTION '확정한 월급의 명세서만 제공합니다.';
  END IF;
  IF NEW.status IN ('delivered', 'failed')
     AND NOT EXISTS (SELECT 1 FROM pay_slip_deliveries d WHERE d.slip_id = NEW.slip_id AND d.status IN ('provided', 'needed')) THEN
    RAISE EXCEPTION '전달은 명세서(%)를 제공한 다음에 적습니다.', NEW.slip_id;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER pay_slip_deliveries_guard BEFORE INSERT ON pay_slip_deliveries
  FOR EACH ROW EXECUTE FUNCTION pay_slip_delivery_guard();

-- 까닭이 없는 것은 본인이 연 것뿐이고, 본인이 연 것에는 까닭이 없다.
CREATE FUNCTION pay_slip_view_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.reason IS NULL) IS DISTINCT FROM (NEW.viewer_id = (SELECT user_id FROM pay_slips WHERE id = NEW.slip_id)) THEN
    RAISE EXCEPTION '남의 명세서(%)를 열려면 까닭이 있어야 하고, 자기 것에는 적지 않습니다.', NEW.slip_id;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER pay_slip_views_guard BEFORE INSERT ON pay_slip_views
  FOR EACH ROW EXECUTE FUNCTION pay_slip_view_guard();
