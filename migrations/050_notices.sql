-- 50편: 공지 확인. 게시판의 글(posts)에 확인받기를 켠 것이고, 새 게시판은 없다. posts 의 본문은 고치지 않는다.
-- 네 표 모두 추가만 된다. 한 번 켠 공지는 끄지 못한다. 쓰는 일은 src/notices.js 가 한다.

CREATE TABLE post_notices (
  post_id   bigint PRIMARY KEY REFERENCES posts(id),
  owner_id  bigint NOT NULL REFERENCES users(id),
  opened_at timestamptz NOT NULL DEFAULT now()
);

-- 켤 때의 본문이 1버전이다. 2버전부터는 무엇이 바뀌었는지가 반드시 있다.
-- again 이 참이면 그 버전부터 모두 다시 확인받는다.
CREATE TABLE post_notice_versions (
  post_id      bigint NOT NULL REFERENCES post_notices(post_id),
  version      int NOT NULL CHECK (version >= 1),
  body         text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 20000),
  what_changed text NULL CHECK (char_length(what_changed) <= 200 AND what_changed ~ '\S'),
  again        boolean NOT NULL,
  created_by   bigint NOT NULL REFERENCES users(id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (post_id, version),
  CONSTRAINT post_notice_versions_first_check CHECK ((version = 1) = (what_changed IS NULL) AND (version > 1 OR again))
);

-- 켜는 순간에 그 게시판을 볼 수 있던 재직자. 담당자는 없다.
CREATE TABLE post_notice_targets (
  post_id  bigint NOT NULL REFERENCES post_notices(post_id),
  user_id  bigint NOT NULL REFERENCES users(id),
  added_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (post_id, user_id)
);
CREATE INDEX post_notice_targets_user_idx ON post_notice_targets(user_id);

-- 확인은 보고 있던 버전에 남는다. 대상이 아닌 사람과 없는 버전은 외래 키가 막는다.
CREATE TABLE post_notice_acks (
  post_id  bigint NOT NULL,
  user_id  bigint NOT NULL,
  version  int NOT NULL,
  acked_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (post_id, user_id, version),
  FOREIGN KEY (post_id, user_id) REFERENCES post_notice_targets(post_id, user_id),
  FOREIGN KEY (post_id, version) REFERENCES post_notice_versions(post_id, version)
);

CREATE TRIGGER post_notices_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON post_notices
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();
CREATE TRIGGER post_notice_versions_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON post_notice_versions
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();
CREATE TRIGGER post_notice_targets_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON post_notice_targets
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();
CREATE TRIGGER post_notice_acks_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON post_notice_acks
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();
