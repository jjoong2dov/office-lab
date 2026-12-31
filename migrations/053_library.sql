-- 53편: 자료실. 문서 한 건에 지금 쓰는 파일은 하나다. 지금 쓰는 파일은 가장 큰 버전이고, 따로 적어 두지 않는다.
-- 쓰는 일은 src/library.js 가 한다. 파일은 5편의 파일 폴더에 storage_key(UUID)를 이름으로 둔다.
CREATE TABLE library_docs (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  title         text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 80 AND title ~ '\S'),
  purpose       text NOT NULL CHECK (char_length(purpose) BETWEEN 1 AND 200 AND purpose ~ '\S'),
  department_id bigint NULL REFERENCES departments(id),   -- NULL 이면 전 직원
  owner_id      bigint NOT NULL REFERENCES users(id),
  created_by    bigint NOT NULL REFERENCES users(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  stopped_at    timestamptz NULL,
  stop_note     text NULL CHECK (char_length(stop_note) BETWEEN 1 AND 200 AND stop_note ~ '\S'),
  CONSTRAINT library_docs_stop_check CHECK ((stopped_at IS NULL) = (stop_note IS NULL))
);
-- 쓰이고 있는 문서끼리는 같은 곳에 같은 제목이 없다. NULL 끼리는 UNIQUE 에 걸리지 않으므로 전 직원을 0 으로 바꿔 견준다.
CREATE UNIQUE INDEX library_docs_title_key ON library_docs (coalesce(department_id, 0), title) WHERE stopped_at IS NULL;

-- 제목·쓰임·볼 수 있는 곳·만든 사람은 바뀌지 않는다. 바뀌는 것은 그만 쓰기와 담당자뿐이다.
CREATE FUNCTION library_docs_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.id, NEW.title, NEW.purpose, NEW.department_id, NEW.created_by, NEW.created_at)
     IS DISTINCT FROM (OLD.id, OLD.title, OLD.purpose, OLD.department_id, OLD.created_by, OLD.created_at) THEN
    RAISE EXCEPTION '자료실 문서(%)의 제목·쓰임·볼 수 있는 곳은 바꿀 수 없습니다.', OLD.id;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER library_docs_guard BEFORE UPDATE ON library_docs FOR EACH ROW EXECUTE FUNCTION library_docs_guard();

CREATE TABLE library_files (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  doc_id        bigint NOT NULL REFERENCES library_docs(id),
  version       int NOT NULL CHECK (version >= 1),
  storage_key   uuid NOT NULL UNIQUE,
  original_name text NOT NULL CHECK (char_length(original_name) BETWEEN 1 AND 255),
  size_bytes    bigint NOT NULL CHECK (size_bytes >= 0),
  content_type  text NOT NULL,
  sha256        text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  change_note   text NOT NULL CHECK (char_length(change_note) BETWEEN 1 AND 200 AND change_note ~ '\S'),
  uploaded_by   bigint NOT NULL REFERENCES users(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (doc_id, version)
);

-- 새 버전은 바로 다음 번호여야 하고, 그만 쓴 문서에는 넣을 수 없다. 동시에 온 같은 번호는 UNIQUE 가 막는다.
CREATE FUNCTION library_files_next() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.version <> (SELECT coalesce(max(version), 0) + 1 FROM library_files WHERE doc_id = NEW.doc_id) THEN
    RAISE EXCEPTION '자료실 문서(%)의 버전은 빈 번호 없이 하나씩 늘어야 합니다.', NEW.doc_id;
  END IF;
  IF EXISTS (SELECT 1 FROM library_docs WHERE id = NEW.doc_id AND stopped_at IS NOT NULL) THEN
    RAISE EXCEPTION '그만 쓴 문서(%)에는 새 파일을 올릴 수 없습니다.', NEW.doc_id;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER library_files_next BEFORE INSERT ON library_files FOR EACH ROW EXECUTE FUNCTION library_files_next();

-- 파일의 이력은 추가만 된다. 문서도 지울 수 없다.
CREATE FUNCTION library_keep() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '자료실의 문서와 지난 파일은 고치거나 지울 수 없습니다.';
END;
$$;
CREATE TRIGGER library_files_keep BEFORE UPDATE OR DELETE OR TRUNCATE ON library_files
  FOR EACH STATEMENT EXECUTE FUNCTION library_keep();
CREATE TRIGGER library_docs_keep BEFORE DELETE OR TRUNCATE ON library_docs
  FOR EACH STATEMENT EXECUTE FUNCTION library_keep();
