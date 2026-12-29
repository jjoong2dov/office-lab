// 문서번호. 번호를 정하는 일은 이 파일에만 둔다. 붙이는 때는 문서가 완료되는 순간이고, 완료 처리와 같은 트랜잭션이다.
// 번호는 양식·연도마다 카운터 줄(approval_doc_counters) 하나로 센다. 시퀀스는 되돌려진 트랜잭션도 값을 써 버려 빈 번호가 생긴다.

const SEOUL_YEAR = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Seoul', year: 'numeric' });

// 그 시각의 서울 기준 연도. 서버나 DB 의 시간대 설정과 상관없다.
export const seoulYear = (date) => Number(SEOUL_YEAR.format(date));

// 번호 모양은 여기에만 있다. 순번은 4자리로 채우고, 9999 를 넘으면 자릿수가 늘어난다.
export function formatDocNo({ code, year, seq }) {
  return `${code}-${year}-${String(seq).padStart(4, '0')}`;
}

// 다음 번호를 정한다. at 은 완료 시각이다. 문서를 완료로 바꾸는 트랜잭션의 client 로만 부른다 (pool 을 주면 되돌려지지 않아 빈 번호가 생긴다).
// 같은 양식·연도의 다른 완료는 이 트랜잭션이 끝날 때까지 카운터 줄의 잠금에서 기다린다. 되돌려지면 카운터도 되돌려진다.
export async function assignNumber(client, { formId, at }) {
  const year = seoulYear(at);
  const { rows: [{ last_no: seq, code }] } = await client.query(
    `INSERT INTO approval_doc_counters(form_id, year, last_no) VALUES ($1, $2, 1)
     ON CONFLICT (form_id, year) DO UPDATE SET last_no = approval_doc_counters.last_no + 1
     RETURNING last_no, (SELECT f.code FROM approval_forms f WHERE f.id = approval_doc_counters.form_id) AS code`, [formId, year]);
  return { year, seq, docNo: formatDocNo({ code, year, seq }) };
}
