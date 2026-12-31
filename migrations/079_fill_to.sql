-- 79편: 채울 수량. 다시 주문할 때 여기까지 채운다. NULL 이면 몇 개 주문할지 사람이 정한다.
-- 부족 기준(low_at)이 있어야 하고 그보다 커야 한다. 가장 큰 수(9,999,999)는 다른 수량처럼 src/items.js 가 본다.
-- 오는 중인 수량과 주문할 수량은 저장하지 않는다. 볼 때마다 src/reorder.js 가 센다.
ALTER TABLE items ADD COLUMN fill_to integer NULL;
ALTER TABLE items ADD CONSTRAINT items_fill_to_check CHECK (fill_to IS NULL OR (low_at IS NOT NULL AND fill_to > low_at));
