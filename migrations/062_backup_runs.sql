-- 62편: 매일 도는 백업의 결과. 쓰는 일은 scripts/backup-daily.js 와 scripts/restore.js, 읽는 일은 src/backup-status.js 가 한다.
-- 두 표의 행은 백업에 넣지 않는다 (scripts/backup-common.js). 되살리면 옛 상태가 지금 것처럼 보인다.

-- 운영 담당(백업의 상태를 본다). 시스템 관리자와는 따로다.
ALTER TABLE user_roles DROP CONSTRAINT user_roles_role_check;
ALTER TABLE user_roles ADD CONSTRAINT user_roles_role_check
  CHECK (role IN ('system_admin', 'auditor', 'form_admin', 'leave_admin', 'card_admin', 'stock_admin', 'count_approver', 'cost_viewer', 'closer', 'payer', 'pay_approver', 'hr_manager',
                  'payroll_manager', 'payroll_approver', 'asset_admin', 'operator'));

-- ended_at 은 끝난 때를 모르면 비어 있다: 도는 중, 중간에 멈춤, last-run.json 에서 옮겨 적은 실패.
-- folder 는 백업 폴더 안의 이름만이다. 이 이름으로 폴더를 지우므로 경로가 될 수 있는 글자를 막는다.
CREATE TABLE backup_runs (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  started_at timestamptz NOT NULL,
  ended_at   timestamptz NULL CHECK (ended_at >= started_at),
  status     text NOT NULL CHECK (status IN ('running', 'ok', 'failed', 'skipped', 'cut')),
  reason     text NULL,
  folder     text NULL CHECK (folder !~ '/' AND folder NOT IN ('', '.', '..')),
  size_bytes bigint NULL CHECK (size_bytes >= 0),
  removed_at timestamptz NULL,
  CONSTRAINT backup_runs_ok_check CHECK (status <> 'ok' OR (ended_at IS NOT NULL AND folder IS NOT NULL AND size_bytes IS NOT NULL)),
  -- 정해 둔 까닭만. 성공에는 뒷정리가 막혔다는 말만 붙을 수 있다.
  CONSTRAINT backup_runs_reason_check CHECK (
    CASE status WHEN 'failed' THEN reason IS NOT NULL AND reason IN ('공간 부족', 'DB 에 연결하지 못함', '첨부 파일이 없음', '확인에서 다름', '그 밖')
                WHEN 'ok' THEN reason IS NULL OR reason = '오래된 것을 지우지 못했습니다'
                ELSE reason IS NULL END),
  CONSTRAINT backup_runs_removed_check CHECK (removed_at IS NULL OR status = 'ok')
);
CREATE INDEX backup_runs_started_idx ON backup_runs(started_at DESC, id DESC);

-- 사람이 다른 DB 에 되살려 대조까지 통과한 때.
CREATE TABLE restore_checks (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  folder     text NOT NULL,
  checked_at timestamptz NOT NULL DEFAULT now()
);
