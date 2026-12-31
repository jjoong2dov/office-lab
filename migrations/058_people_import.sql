-- 58편: 직원 명단 옮기기. 올린 명단의 미리 보기(people_imports)와 그 줄(people_import_rows). 쓰는 일은 src/people-import.js 가 한다.
-- 줄에는 직원의 이름과 아이디가 있다. 미리 보기가 끝나면 지우고, 백업에도 내용을 넣지 않는다 (scripts/backup-common.js).
CREATE TABLE people_imports (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  uploaded_by bigint NOT NULL REFERENCES users(id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL,
  status      text NOT NULL DEFAULT 'preview' CHECK (status IN ('preview', 'done', 'dropped', 'expired')),
  total       int NOT NULL CHECK (total > 0),
  bad         int NOT NULL CHECK (bad BETWEEN 0 AND total),
  skipped     int NOT NULL CHECK (skipped >= 0),
  closed_at   timestamptz NULL,
  CONSTRAINT people_imports_closed_check CHECK ((status = 'preview') = (closed_at IS NULL)),
  CONSTRAINT people_imports_done_check CHECK (status <> 'done' OR bad = 0)
);
CREATE INDEX people_imports_preview_idx ON people_imports(expires_at) WHERE status = 'preview';

-- 칸은 파일에 적힌 글자 그대로다 (앞뒤 빈칸만 뗀다). line_no 는 엑셀에서 보이는 줄 번호다.
CREATE TABLE people_import_rows (
  import_id       bigint NOT NULL REFERENCES people_imports(id),
  line_no         int NOT NULL CHECK (line_no > 1),
  username        text NOT NULL,
  display_name    text NOT NULL,
  title           text NOT NULL,
  department_name text NOT NULL,
  starts_on_text  text NOT NULL,
  problems        text[] NOT NULL DEFAULT '{}',
  PRIMARY KEY (import_id, line_no)
);

-- preview 에서만 바뀐다. 누가 언제 몇 줄을 올렸는지는 그때도 바뀌지 않는다.
CREATE FUNCTION people_import_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status <> 'preview'
     OR (NEW.id, NEW.uploaded_by, NEW.created_at, NEW.total, NEW.skipped)
        IS DISTINCT FROM (OLD.id, OLD.uploaded_by, OLD.created_at, OLD.total, OLD.skipped) THEN
    RAISE EXCEPTION '올린 명단(%)은 이렇게 바꿀 수 없습니다.', OLD.id;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER people_imports_guard BEFORE UPDATE ON people_imports
  FOR EACH ROW EXECUTE FUNCTION people_import_guard();
CREATE TRIGGER people_imports_no_delete BEFORE DELETE OR TRUNCATE ON people_imports
  FOR EACH STATEMENT EXECUTE FUNCTION order_append_only();

-- 어떻게 끝나든(넣음, 그만둠, 지남) 줄 내용은 같은 트랜잭션에서 지워진다.
CREATE FUNCTION people_import_clear() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM people_import_rows WHERE import_id = NEW.id;
  RETURN NULL;
END;
$$;
CREATE TRIGGER people_imports_clear AFTER UPDATE ON people_imports
  FOR EACH ROW WHEN (NEW.status <> 'preview') EXECUTE FUNCTION people_import_clear();
