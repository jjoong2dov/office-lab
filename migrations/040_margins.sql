-- 40편: 판매차익과 폐기 손실. 차익과 손실은 저장하지 않고 센다 (src/margins.js). 여기에 남는 것은 큰 폐기를 누가 보았는지뿐이다.
-- 기준 금액은 DB 가 보지 않는다. src/margins.js 의 LOSS_REVIEW_MIN 한 곳에 있다.

CREATE TABLE loss_reviews (
  return_line_id bigint PRIMARY KEY REFERENCES return_checks(return_line_id),
  note           text NOT NULL CHECK (char_length(note) <= 200 AND note ~ '\S'),
  reviewed_by    bigint NOT NULL REFERENCES users(id),
  reviewed_at    timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER loss_reviews_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON loss_reviews
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();

-- 버린 것이 있는 검수만, 그것을 적지 않은 사람이 확인한다.
CREATE FUNCTION loss_review_check() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM return_checks WHERE return_line_id = NEW.return_line_id AND discard_qty > 0 AND checked_by <> NEW.reviewed_by) THEN
    RAISE EXCEPTION '폐기(%)를 확인할 수 없습니다. 버린 것이 없거나 자기가 적은 것입니다.', NEW.return_line_id;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER loss_reviews_check BEFORE INSERT ON loss_reviews
  FOR EACH ROW EXECUTE FUNCTION loss_review_check();
