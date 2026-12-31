-- 65편: 자료 전부 꺼내기. 쓰는 일은 src/exports.js 가 한다. 묶음은 디스크의 반출 폴더(EXPORT_DIR)에 있고 여기에는 결과만 둔다.
-- 이 표의 행은 백업에 넣지 않는다 (scripts/backup-common.js). 되살린 곳에는 묶음 파일이 없다.

-- 반출 담당(자료를 한 묶음으로 꺼낸다). 시스템 관리자와는 따로다.
ALTER TABLE user_roles DROP CONSTRAINT user_roles_role_check;
ALTER TABLE user_roles ADD CONSTRAINT user_roles_role_check
  CHECK (role IN ('system_admin', 'auditor', 'form_admin', 'leave_admin', 'card_admin', 'stock_admin', 'count_approver', 'cost_viewer', 'closer', 'payer', 'pay_approver', 'hr_manager',
                  'payroll_manager', 'payroll_approver', 'asset_admin', 'operator', 'exporter'));

-- storage_key 는 서버가 만든 UUID 이고, 디스크의 이름은 <storage_key>.tar.gz 다. 만들기 시작할 때 정해, 멈춘 뒤 남은 파일이 어느 줄의 것인지 알게 한다.
CREATE TABLE exports (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  requested_by bigint NOT NULL REFERENCES users(id),
  reason       text NOT NULL CHECK (char_length(reason) BETWEEN 1 AND 200 AND reason ~ '\S'),
  started_at   timestamptz NOT NULL,
  ended_at     timestamptz NULL CHECK (ended_at >= started_at),
  status       text NOT NULL CHECK (status IN ('running', 'ready', 'failed', 'expired')),
  fail_reason  text NULL,
  storage_key  uuid NULL UNIQUE,
  size_bytes   bigint NULL CHECK (size_bytes >= 0),
  sha256       text NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  tables       int NULL CHECK (tables >= 0),
  files        int NULL CHECK (files >= 0),
  expires_at   timestamptz NULL,
  CONSTRAINT exports_running_check CHECK ((status = 'running') = (ended_at IS NULL)),
  CONSTRAINT exports_failed_check CHECK ((status = 'failed') = (fail_reason IS NOT NULL)),
  CONSTRAINT exports_made_check CHECK (status NOT IN ('ready', 'expired')
    OR num_nulls(storage_key, size_bytes, sha256, tables, files, expires_at) = 0)
);
-- 한 번에 하나만 만든다. 앱은 자물쇠(advisory lock)로 먼저 막고, 이것은 마지막 벽이다.
CREATE UNIQUE INDEX exports_one_running_idx ON exports ((true)) WHERE status = 'running';
