-- 23편: 알림함. 알림은 사본이고, 할 일의 기준은 결재 문서다. 제목은 저장하지 않는다.
-- 이미 있는 문서의 알림은 만들지 않는다.
CREATE TABLE notifications (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id    bigint NOT NULL REFERENCES users(id),
  kind       text NOT NULL CHECK (kind IN ('turn','approved','rejected','handed')),
  doc_id     bigint NOT NULL REFERENCES approval_docs(id),
  step_no    int NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  read_at    timestamptz NULL,
  -- 같은 일을 두 번 알리지 않는다.
  CONSTRAINT notifications_once_key UNIQUE (user_id, doc_id, kind, step_no),
  -- turn·handed 는 그 단계, 나머지는 0.
  CONSTRAINT notifications_step_check CHECK (CASE WHEN kind IN ('turn','handed') THEN step_no > 0 ELSE step_no = 0 END)
);
CREATE INDEX notifications_user_idx ON notifications(user_id, id DESC);
-- 위쪽의 숫자는 모든 화면에서 센다.
CREATE INDEX notifications_unread_idx ON notifications(user_id) WHERE read_at IS NULL;
