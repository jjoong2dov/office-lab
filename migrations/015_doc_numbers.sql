-- 15편: 문서번호. 마지막 단계가 승인되어 완료되는 순간, 완료로 바꾸는 그 UPDATE 에서 같이 붙는다.
-- 양식·연도(서울 시간)마다 1부터 이어지고 빈 번호가 없다. 번호를 정하는 일은 src/approval-number.js 가 한다.

-- 양식·연도마다 마지막으로 쓴 순번. 시퀀스는 되돌려진 트랜잭션도 값을 써 버리므로 쓰지 않는다.
CREATE TABLE approval_doc_counters (
  form_id bigint NOT NULL REFERENCES approval_forms(id),
  year    int NOT NULL,
  last_no int NOT NULL CHECK (last_no >= 1),
  PRIMARY KEY (form_id, year)
);

ALTER TABLE approval_docs
  ADD COLUMN doc_year int NULL,
  ADD COLUMN doc_seq  int NULL,
  ADD COLUMN doc_no   text NULL;

-- 이미 완료된 문서에 완료 시각, 같으면 id 순으로 번호를 채운다.
-- 번호 모양은 formatDocNo 의 것이지만 SQL 에서는 부를 수 없어, 이 migration 을 만든 때의 모양을 여기 한 번만 적는다.
-- lpad 는 길이를 넘는 글자를 잘라 내므로, 9999 를 넘는 순번은 자기 길이를 그대로 쓴다.
-- 끝난 문서는 트리거가 고치지 못하게 막으므로, 채우는 동안만 끈다.
ALTER TABLE approval_docs DISABLE TRIGGER approval_docs_guard;
UPDATE approval_docs d
   SET doc_year = n.year, doc_seq = n.seq,
       doc_no = n.code || '-' || n.year || '-' || lpad(n.seq::text, greatest(4, length(n.seq::text)), '0')
  FROM (SELECT y.id, y.code, y.year, row_number() OVER (PARTITION BY y.form_id, y.year ORDER BY y.closed_at, y.id)::int AS seq
          FROM (SELECT a.id, a.form_id, a.closed_at, f.code,
                       extract(year FROM a.closed_at AT TIME ZONE 'Asia/Seoul')::int AS year
                  FROM approval_docs a JOIN approval_forms f ON f.id = a.form_id
                 WHERE a.status = 'approved') y) n
 WHERE n.id = d.id;
ALTER TABLE approval_docs ENABLE TRIGGER approval_docs_guard;

INSERT INTO approval_doc_counters(form_id, year, last_no)
SELECT form_id, doc_year, max(doc_seq) FROM approval_docs WHERE doc_no IS NOT NULL GROUP BY form_id, doc_year;

-- 번호는 완료된 문서에만, 완료된 문서에는 반드시 있다. 끝난 문서의 변경은 9편의 트리거가 막으므로 붙은 번호도 바뀌지 않는다.
ALTER TABLE approval_docs
  ADD CONSTRAINT approval_docs_doc_no_key  UNIQUE (doc_no),
  ADD CONSTRAINT approval_docs_doc_seq_key UNIQUE (form_id, doc_year, doc_seq),
  ADD CONSTRAINT approval_docs_numbered_check CHECK ((status = 'approved') = (doc_no IS NOT NULL)),
  ADD CONSTRAINT approval_docs_number_parts_check CHECK (num_nulls(doc_year, doc_seq, doc_no) IN (0, 3));
