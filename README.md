# office-lab — 가상 회사 '예제상사'의 사내 시스템

영상 시리즈 **AI로 ERP 만들기**(사내 시스템 만들기)의 실습 코드다. 매 편 이 시스템으로 할 수 있는 업무가 하나씩 늘어난다.

> ▶ **영상으로 보기: [YouTube 재생목록 「AI로 사내 시스템 만들기」](https://www.youtube.com/playlist?list=PLXDapDlSOTC8)** — 편마다 무엇을 정해야 하는지, AI에게 준 지시문, 확인 과정을 4~5분에 보여 준다. 2026-11-23부터 공개 중.

회사 이름·직원·글은 모두 지어낸 것이고, 코드는 이 시리즈를 위해 새로 썼다.

## 이 저장소로 할 수 있는 것

- 편마다 **시작 코드**에서 출발해, **지시문**을 AI 코딩 도구에 주고, **확인 스크립트**로 적어 둔 조건을 만족하는지 본다.
- 확인 스크립트는 되는 것만이 아니라 **안 되어야 하는 것**(다른 부서 직원이 주소를 직접 칠 때, 권한 없는 저장 요청 등)을 본다. 내 시스템의 시험을 짤 때 참고할 수 있다.
- [`docs/ai-runs.md`](docs/ai-runs.md): AI 가 지시문에 없어서 스스로 정한 것과, 스스로 밝힌 남은 약점. 예제를 그대로 운영에 쓰면 안 되는 이유도 여기에 있다.

이 코드는 설계를 보여 주는 **예제**다. 운영에 쓰려면 HTTPS, 비밀번호 정책, 속도 제한, 백업 보관, 기록 표의 계정 분리 같은 것이 더 필요하다. 실제 자료를 넣기 전에 [확인할 것 여섯 가지](docs/before-real-use.md)를 먼저 채운다.

## 준비

**처음이라면 [`docs/start.md`](docs/start.md) 부터 본다.** 빈 우분투에서 로그인 화면까지 가는 명령이 순서대로 있다.

- Node.js 22 또는 24, PostgreSQL 16 (직접 돌려 확인한 조합이다. 지원이 끝난 버전은 쓰지 않는다)
- 연습 전용 DB 를 하나 만든다. 실제 회사 자료가 든 DB 를 연결하지 않는다.

```sh
createdb office_lab
cp .env.example .env        # DATABASE_URL 을 내 환경에 맞게 고친다
npm install
npm run db:reset            # 주의: 연결된 DB 의 내용을 모두 지우고 가상 데이터로 다시 만든다
npm start                   # http://127.0.0.1:3000
```

가상 계정: `kim` `lee` `seo` (영업팀) · `park` `jung` (개발팀) · `choi` `han` `yoon` `moon` (경영지원팀). 비밀번호는 모두 `pass1234` (연습 전용. 다른 곳에 올릴 때는 계정과 비밀번호를 모두 바꾼다).
`choi` 는 시스템 관리자(`system_admin`)이자 지급 담당(`payer`), 급여 담당(`payroll_manager`), `jung` 은 운영 담당(`operator`), `han` 은 감사 담당(`auditor`), `moon` 은 양식 관리자(`form_admin`)이면서 카드 담당(`card_admin`)이자 재고 담당(`stock_admin`), 비품 담당(`asset_admin`), `yoon` 은 연차 담당(`leave_admin`)이자 재고 조사 승인자(`count_approver`), 원가 담당(`cost_viewer`), 마감 담당(`closer`), 지급 승인자(`pay_approver`), 인사 담당(`hr_manager`), 급여 확정(`payroll_approver`), 반출 담당(`exporter`)이다.

## 편마다 따라 하기

편마다 태그가 둘 있다. `epNN-start` 에서 시작해 직접 만들고, 막히면 `epNN-done` 과 비교한다.
앞 편을 하지 않았어도 그 편의 `start` 태그에서 바로 시작할 수 있다.

```sh
git checkout ep01-start
npm install && npm run db:reset   # 연습용 DB 를 지우고 다시 만든다
# prompts/ep01.md 를 AI 코딩 도구에 그대로 준다
npm run check               # 확인 스크립트. 통과는 "적어 둔 확인 항목을 만족했다"는 뜻이다
```

`npm run check` 는 앞 편의 확인까지 모두 차례로 돌려서 뒤로 갈수록 오래 걸린다(100편은 GitHub 의 자동 확인에서 33분). 이번 편 것만 먼저 보려면 그 파일만 돌린다. 이것도 `.env` 에 적힌 연습용 DB 를 지우고 다시 만든다.

```sh
node --test checks/ep100-*.test.js   # 100편 것만
```

다 만든 뒤에는 `npm run check` 로 앞 편의 기능이 그대로인지까지 본다.

9편부터는 편마다 `exercises/epNN.md` 가 있다. **규칙 하나를 내 상황에 맞게 바꾸고 다시 확인하는 연습**이다.

| 편 | 만드는 것 | 지시문 | 확인 | 영상 |
|---|---|---|---|---|
| 1 | 부서 게시판: 다른 부서 글은 목록에도, 직접 주소로도 안 보인다 | `prompts/ep01.md` | `checks/ep01-board.test.js` | [보기](https://youtu.be/3ZjtOAxnpKI) (11/23) |
| 2 | 부서 이동: 지난 글에는 쓴 당시의 소속이 남는다 | `prompts/ep02.md` | `checks/ep02-transfer.test.js` | [보기](https://youtu.be/zNabsI4rkmY) (11/27) |
| 3 | 퇴사 처리: 열린 로그인까지 끊고, 작성 기록은 남긴다 | `prompts/ep03.md` | `checks/ep03-offboard.test.js` | [보기](https://youtu.be/UtDUzJLFAmw) (12/03) |
| 4 | 관리 화면: 시스템 관리자와 문서 열람 권한을 나눈다 | `prompts/ep04.md` | `checks/ep04-admin.test.js` | [보기](https://youtu.be/PeOUA8QGLjw) (12/09) |
| 5 | 첨부와 내보내기: 글을 볼 수 없으면 파일도 받을 수 없다 | `prompts/ep05.md` | `checks/ep05-files.test.js` | [보기](https://youtu.be/aTrjnf06WLo) (12/15) |
| 6 | 열람·변경 기록: 거부된 시도까지 남기고, 내용은 남기지 않는다 | `prompts/ep06.md` | `checks/ep06-audit.test.js` | [보기](https://youtu.be/BvPBZ5By-vw) (12/21) |
| 7 | 백업과 복원: 다른 DB 에 복원하고 원본과 대조한다 | `prompts/ep07.md` | `checks/ep07-backup.test.js` | [보기](https://youtu.be/z_oJB6PgvfQ) (12/25) |
| 8 | 승인 요청: 요청부터 승인·반려까지, 동시에 와도 하나만 | `prompts/ep08.md` | `checks/ep08-requests.test.js` | 12/31 공개 |
| 9 | 결재선: 앞 사람이 승인해야 다음 사람 차례가 된다 | `prompts/ep09.md` | `checks/ep09-approval-steps.test.js` | 공개 예정 |
| 10 | 자동 결재선: 양식만 고르면 결재자가 채워진다 | `prompts/ep10.md` | `checks/ep10-line-rules.test.js` | 공개 예정 |
| 11 | 대신 결재: 휴가에는 맡기고, 퇴사자에게 멈춘 결재는 넘긴다 | `prompts/ep11.md` | `checks/ep11-delegation.test.js` | 공개 예정 |
| 12 | 결재 양식: 칸을 더해도 지난 문서는 그대로 | `prompts/ep12.md` | `checks/ep12-form-versions.test.js` | 공개 예정 |
| 13 | 반려·회수한 문서를 고쳐 다시 올리기, 두 번 눌러도 한 건 | `prompts/ep13.md` | `checks/ep13-resubmit.test.js` | 공개 예정 |
| 14 | 문서함 네 개와 참조자 | `prompts/ep14.md` | `checks/ep14-cc-boxes.test.js` | 공개 예정 |
| 15 | 완료될 때 붙는 문서번호와 찾기 | `prompts/ep15.md` | `checks/ep15-doc-numbers.test.js` | 공개 예정 |
| 16 | 보안 문서와 첨부 | `prompts/ep16.md` | `checks/ep16-security.test.js` | 공개 예정 |
| 17 | 연차 계산: 남은 숫자의 근거가 보인다 | `prompts/ep17.md` | `checks/ep17-leave-balance.test.js` | 공개 예정 |
| 18 | 휴가 신청과 취소: 결재가 끝나면 연차가 바뀐다 | `prompts/ep18.md` | `checks/ep18-leave-request.test.js` | 공개 예정 |
| 19 | 출퇴근 기록과 정정: 원래 기록은 남기고 승인된 값을 옆에 | `prompts/ep19.md` | `checks/ep19-attendance.test.js` | 공개 예정 |
| 20 | 경비 청구: 영수증을 붙이고 금액에 따라 결재선이 달라진다 | `prompts/ep20.md` | `checks/ep20-expenses.test.js` | 공개 예정 |
| 21 | 카드 내역 연결: 같은 결제를 두 번 청구하지 못하게 | `prompts/ep21.md` | `checks/ep21-cards.test.js` | 공개 예정 |
| 22 | 회의실 예약: 동시에 눌러도 하나만 | `prompts/ep22.md` | `checks/ep22-rooms.test.js` | 공개 예정 |
| 23 | 알림함: 내 차례와 결과를 그 사람에게만 | `prompts/ep23.md` | `checks/ep23-notifications.test.js` | 공개 예정 |
| 24 | 휴대폰에서 결재: 다 읽고, 무엇을 승인하는지 보고 누르게 | `prompts/ep24.md` | `checks/ep24-mobile.test.js` | 공개 예정 |
| 25 | 품목·창고·거래처: 거래가 있으면 지우지 않고 사용 중지 | `prompts/ep25.md` | `checks/ep25-items.test.js` | 공개 예정 |
| 26 | 재고 기록: 수량을 고치지 않고 들어오고 나간 줄로 센다 | `prompts/ep26.md` | `checks/ep26-stock.test.js` | 공개 예정 |
| 27 | 주문과 나눠 보내기: 보낸 만큼만 재고가 줄어든다 | `prompts/ep27.md` | `checks/ep27-orders.test.js` | 공개 예정 |
| 28 | 판매 기록: 보낸 것에서 가져오고, 안 적은 출하를 찾는다 | `prompts/ep28.md` | `checks/ep28-sales.test.js` | 공개 예정 |
| 29 | 출하 취소와 반품: 돌아온 물건은 살펴본 다음에 재고로 | `prompts/ep29.md` | `checks/ep29-returns.test.js` | 공개 예정 |
| 30 | 발주와 입고: 시킨 것과 온 것을 나눠 적는다 | `prompts/ep30.md` | `checks/ep30-purchase.test.js` | 공개 예정 |
| 31 | 재고 조사: 센 수량과 화면의 차이를 기록으로 맞춘다 | `prompts/ep31.md` | `checks/ep31-counts.test.js` | 공개 예정 |
| 32 | 원가와 권한: 볼 수 없는 값은 어디에도 넣지 않는다 | `prompts/ep32.md` | `checks/ep32-costs.test.js` | 공개 예정 |
| 33 | 월 마감: 지난달을 잠그고 정정은 이번 달에 남긴다 | `prompts/ep33.md` | `checks/ep33-closing.test.js` | 공개 예정 |
| 34 | 받을 돈: 누구에게 얼마를 언제까지 받아야 하나 | `prompts/ep34.md` | `checks/ep34-dues.test.js` | 공개 예정 |
| 35 | 입금 잇기: 한 번에 들어온 돈을 나눠 잇고, 모르는 돈은 남겨 둔다 | `prompts/ep35.md` | `checks/ep35-payments.test.js` | 공개 예정 |
| 36 | 통장 입금 파일 맞추기: 후보는 앱이, 확정은 사람이 | `prompts/ep36.md` | `checks/ep36-bank-file.test.js` | 공개 예정 |
| 37 | 거래처와 잔액 맞추기: 다른 줄을 찾고, 약속을 남긴다 | `prompts/ep37.md` | `checks/ep37-statement.test.js` | 공개 예정 |
| 38 | 줄 돈과 지급: 받은 것과 명세서를 견주고, 남은 만큼만 보낸다 | `prompts/ep38.md` | `checks/ep38-payables.test.js` | 공개 예정 |
| 39 | 나간 물건의 원가: 먼저 들어온 것부터 나간다 | `prompts/ep39.md` | `checks/ep39-lots.test.js` | 공개 예정 |
| 40 | 판매차익: 같은 값에 팔았는데 왜 덜 남았나 | `prompts/ep40.md` | `checks/ep40-margins.test.js` | 공개 예정 |
| 41 | 한눈에 보기: 숫자를 누르면 근거가 나온다 | `prompts/ep41.md` | `checks/ep41-overview.test.js` | 공개 예정 |
| 42 | 입사 준비: 첫날 전에 안 끝난 일이 보인다 | `prompts/ep42.md` | `checks/ep42-onboarding.test.js` | 공개 예정 |
| 43 | 직원 정보: 연락처는 본인이, 인사 사실은 확인받고 | `prompts/ep43.md` | `checks/ep43-people.test.js` | 공개 예정 |
| 44 | 인사 발령: 다음 달 이동을 미리 넣어 두고 그날부터 | `prompts/ep44.md` | `checks/ep44-personnel.test.js` | 공개 예정 |
| 45 | 확인할 근무 기록: 전 직원 말고 물어볼 것만 | `prompts/ep45.md` | `checks/ep45-work-checks.test.js` | 공개 예정 |
| 46 | 한 달 근무 마감: 일한 시간과 휴가를 나누고, 정정은 옆에 | `prompts/ep46.md` | `checks/ep46-work-months.test.js` | 공개 예정 |
| 47 | 월급 계산 초안: 줄마다 무엇에 무엇을 곱했는지(학습용) | `prompts/ep47.md` | `checks/ep47-payroll.test.js` | 공개 예정 |
| 48 | 월급 확정 전 점검: 지난달과 달라진 항목만 | `prompts/ep48.md` | `checks/ep48-pay-review.test.js` | 공개 예정 |
| 49 | 월급 명세서: 모두에게 전달됐는지까지 | `prompts/ep49.md` | `checks/ep49-payslips.test.js` | 공개 예정 |
| 50 | 공지 확인: 내용이 바뀌면 다시 확인받는다 | `prompts/ep50.md` | `checks/ep50-notices.test.js` | 공개 예정 |
| 51 | 부서 달력: 이번 주 누가 없고 언제 회의인지 | `prompts/ep51.md` | `checks/ep51-calendar.test.js` | 공개 예정 |
| 52 | 업무 요청: 지금 누구 차례인지 보이게 | `prompts/ep52.md` | `checks/ep52-tasks.test.js` | 공개 예정 |
| 53 | 자료실: 지금 쓰는 파일은 하나 | `prompts/ep53.md` | `checks/ep53-library.test.js` | 공개 예정 |
| 54 | 한 번에 찾기: 볼 수 없는 것은 건수에도 없다 | `prompts/ep54.md` | `checks/ep54-search.test.js` | 공개 예정 |
| 55 | 비품 빌려 쓰기: 돌려줬다는 말과 받은 것은 다르다 | `prompts/ep55.md` | `checks/ep55-assets.test.js` | 공개 예정 |
| 56 | 남은 업무 넘기기: 담당자가 옮겨도 부탁은 남는다 | `prompts/ep56.md` | `checks/ep56-handover.test.js` | 공개 예정 |
| 57 | 출근하면 첫 화면: 오늘 내가 할 일부터 | `prompts/ep57.md` | `checks/ep57-home.test.js` | 공개 예정 |
| 58 | 직원 명단 옮기기: 저장하기 전에 틀린 줄부터 | `prompts/ep58.md` | `checks/ep58-people-import.test.js` | 공개 예정 |
| 59 | 비밀번호를 잊었을 때: 새 비밀번호는 본인만 적는다 | `prompts/ep59.md` | `checks/ep59-password-reset.test.js` | 공개 예정 |
| 60 | 두고 온 로그인: 내 자리에서 끊는다 | `prompts/ep60.md` | `checks/ep60-sessions.test.js` | 공개 예정 |
| 61 | 옮긴 뒤 남은 권한: 살펴볼 것부터 | `prompts/ep61.md` | `checks/ep61-role-reviews.test.js` | 공개 예정 |
| 62 | 매일 도는 백업: 마지막으로 성공한 때가 보인다 | `prompts/ep62.md` | `checks/ep62-daily-backup.test.js` | 공개 예정 |
| 63 | 새 버전 올리기: 이상하면 코드만 앞 버전으로 | `prompts/ep63.md` | `checks/ep63-release.test.js` | 공개 예정 |
| 64 | 오류 번호로 찾기: 어느 화면이었는지 몰라도 | `prompts/ep64.md` | `checks/ep64-errors.test.js` | 공개 예정 |
| 65 | 자료 전부 꺼내기: 표와 첨부를 한 묶음으로 | `prompts/ep65.md` | `checks/ep65-export.test.js` | 공개 예정 |
| 66 | 거래처 연락 기록: 다시 연락하기로 한 날과 그때 메모 | `prompts/ep66.md` | `checks/ep66-partner-logs.test.js` | 공개 예정 |
| 67 | 견적서와 차수: 고쳐 보내도 먼저 보낸 것이 남는다 | `prompts/ep67.md` | `checks/ep67-quotes.test.js` | 공개 예정 |
| 68 | 견적 그대로 주문: 값을 다시 치지 않는다 | `prompts/ep68.md` | `checks/ep68-quote-order.test.js` | 공개 예정 |
| 69 | 해지 통지기한 챙기기: 끝나는 날보다 먼저 | `prompts/ep69.md` | `checks/ep69-contracts.test.js` | 공개 예정 |
| 70 | 답할 날을 넘긴 문의: 넘긴 것만 모아 본다 | `prompts/ep70.md` | `checks/ep70-inquiries.test.js` | 공개 예정 |
| 71 | 매달 하는 일: 안 한 달이 보인다 | `prompts/ep71.md` | `checks/ep71-routines.test.js` | 공개 예정 |
| 72 | 회의의 남은 일: 다음 회의로 이어진다 | `prompts/ep72.md` | `checks/ep72-meetings.test.js` | 공개 예정 |
| 73 | 취소된 자리 넘기기: 대기 1번에게 | `prompts/ep73.md` | `checks/ep73-courses.test.js` | 공개 예정 |
| 74 | 회사로 온 택배: 누가 가져갔는지까지 남는다 | `prompts/ep74.md` | `checks/ep74-parcels.test.js` | 공개 예정 |
| 75 | 회사 차 운행일지: 앞사람 기록과 이어지는지 본다 | `prompts/ep75.md` | `checks/ep75-vehicles.test.js` | 공개 예정 |
| 76 | 수리 접수번호: 번호 하나로 지금 있는 곳 | `prompts/ep76.md` | `checks/ep76-repairs.test.js` | 공개 예정 |
| 77 | 거래처에 약속한 값: 견적에 저절로 들어온다 | `prompts/ep77.md` | `checks/ep77-deals.test.js` | 공개 예정 |
| 78 | 부서 경비 예산: 결재 중인 돈까지 빼고 남은 돈 | `prompts/ep78.md` | `checks/ep78-budgets.test.js` | 공개 예정 |
| 79 | 다시 주문할 것: 오는 중인 것부터 확인한다 | `prompts/ep79.md` | `checks/ep79-reorder.test.js` | 공개 예정 |
| 80 | 세트 만들기: 낱개 재고도 같이 준다 | `prompts/ep80.md` | `checks/ep80-bundles.test.js` | 공개 예정 |
| 81 | 만료일이 빠른 것부터: 늦게 들어왔어도 먼저 나간다 | `prompts/ep81.md` | `checks/ep81-expiry.test.js` | 공개 예정 |
| 82 | 대신 받은 전화: 다시 걸었는지까지 남는다 | `prompts/ep82.md` | `checks/ep82-phone-memos.test.js` | 공개 예정 |
| 83 | 커피 주문 모으기: 같은 것끼리 묶인 주문표 | `prompts/ep83.md` | `checks/ep83-drinks.test.js` | 공개 예정 |
| 84 | 고장 신고: 여러 명의 신고가 한 건으로 | `prompts/ep84.md` | `checks/ep84-faults.test.js` | 공개 예정 |
| 85 | 방문 손님: 나간 확인이 빠진 것만 | `prompts/ep85.md` | `checks/ep85-visits.test.js` | 공개 예정 |
| 86 | 재직증명서: 번호로 낸 기록을 확인한다 | `prompts/ep86.md` | `checks/ep86-certificates.test.js` | 공개 예정 |
| 87 | 날짜 모으기: 안 되는 날부터 빠진다 | `prompts/ep87.md` | `checks/ep87-date-polls.test.js` | 공개 예정 |
| 88 | 도장 쓴 기록: 허락한 것과 찍은 것을 맞춘다 | `prompts/ep88.md` | `checks/ep88-stamps.test.js` | 공개 예정 |
| 89 | 유료 계정 자리: 다시 볼 자리와 까닭 | `prompts/ep89.md` | `checks/ep89-seats.test.js` | 공개 예정 |
| 90 | 세금계산서 기록 맞추기: 보낸 것과 적은 금액을 나란히 | `prompts/ep90.md` | `checks/ep90-tax-records.test.js` | 공개 예정 |
| 91 | 출장비 정산: 쓴 돈과 인정한 돈을 나눠 센다 | `prompts/ep91.md` | `checks/ep91-trips.test.js` | 공개 예정 |
| 92 | 견적 비교: 배송비와 도착일까지 같은 줄에 | `prompts/ep92.md` | `checks/ep92-price-checks.test.js` | 공개 예정 |
| 93 | 들어올 물건: 약속한 날을 넘길 주문부터 | `prompts/ep93.md` | `checks/ep93-arrivals.test.js` | 공개 예정 |
| 94 | 같은 묶음 찾기: 나간 출하와 거래처 | `prompts/ep94.md` | `checks/ep94-lot-checks.test.js` | 공개 예정 |
| 95 | 계좌 변경 확인: 알던 번호로 물은 것만 | `prompts/ep95.md` | `checks/ep95-account-changes.test.js` | 공개 예정 |
| 96 | 횟수권: 쓴 기록으로 남은 횟수를 센다 | `prompts/ep96.md` | `checks/ep96-passes.test.js` | 공개 예정 |
| 97 | 자주 묻는 답: 오래된 것부터 다시 확인 | `prompts/ep97.md` | `checks/ep97-faqs.test.js` | 공개 예정 |
| 98 | 쓰는 업무만 켜기: 메뉴와 주소를 함께 닫는다 | `prompts/ep98.md` | `checks/ep98-features.test.js` | 공개 예정 |
| 99 | 불편 모음: 사람이 묶고, 적은 사람에게 답한다 | `prompts/ep99.md` | `checks/ep99-feedback.test.js` | 공개 예정 |
| 100 | 맡길 때 볼 한 장: 다른 사람이 해 본 것까지 | `prompts/ep100.md` | `checks/ep100-handbook.test.js` | 공개 예정 |

## 구조

```
migrations/   번호 붙은 SQL. 한 번씩만 적용된다
scripts/      migrate, seed(가상 데이터), reset, transfer(부서 이동), offboard(퇴사 처리), set-head(부서장 지정), sample-card(연습용 카드 파일), sample-bank(연습용 통장 파일), sample-partner(연습용 상대 표), apply-orders(날짜가 된 인사 발령 반영), sample-order-today(연습용으로 발령 날짜 당기기), sample-month(연습용 한 달 출퇴근 기록), sample-pay(연습용으로 한 달을 마감까지, 앞 달의 월급 확정본), sample-payslips(연습용으로 월급 확정·지급 확인과 한 명의 퇴사까지), sample-assets(연습용으로 비품을 빌려 간 두 사람), sample-contracts(연습용 계약 여섯 건), sample-inquiries(연습용 고객 문의 네 건), sample-routines(연습용 매달 하는 일 둘과 지난 석 달의 회차), sample-parcels(연습용 택배 세 건), sample-vehicles(연습용 회사 차 둘과 운행 여섯 건), sample-repairs(연습용 수리 접수 다섯 건), sample-deals(연습용 약속한 값 둘), sample-budget(연습용 부서 예산 두 달과 경비 셋), sample-reorder(연습용 부족한 품목 셋과 오는 중인 발주 둘), sample-bundles(연습용 선물세트와 구성품 셋), sample-expiry(연습용 커피 믹스 세 묶음과 주문 하나), sample-memos(연습용 전화 메모 세 건), sample-drinks(연습용 커피 주문 하나), sample-faults(연습용 기계 둘과 고장 신고 두 건), sample-visits(연습용 방문 여섯 건), sample-certs(연습용 재직증명서 세 장), sample-polls(연습용 날짜 모으기 하나), sample-stamps(연습용 도장 신청 세 건), sample-services(연습용 유료 프로그램 하나와 자리 여덟), sample-tax(연습용 볼펜 출하 넷과 세금계산서 기록 둘), sample-trips(연습용 부산 출장 하나), sample-prices(연습용 복사용지 값 비교 하나), sample-arrivals(연습용 늦어진 머그컵 발주 하나와 기다리는 주문 둘), sample-lots(연습용 핸드크림 세 묶음과 출하 셋, 살펴볼 묶음 하나), sample-accounts(연습용 계좌가 바뀌었다는 연락 셋), sample-passes(연습용 횟수권 하나와 쓴 기록), sample-faqs(연습용 자주 묻는 답 셋), sample-features(연습용 회의실 예약 둘과 회사 차), sample-feedback(연습용 불편 묶음 둘과 안 묶은 글 하나), sample-handbook(연습용으로 맡길 때 볼 글 다섯과 해 본 것 셋), sample-error(연습용 오류 기록 세 건),
              backup, backup-daily(매일 도는 백업), restore, verify-restore(백업·복원·대조), pause(입력 멈추기와 열기), release(새 버전 올리기와 코드만 되돌리기), export-verify(꺼낸 묶음 확인)
src/          app.js, auth.js(로그인·세션), policy.js(권한 판단), employed.js(재직 중의 조건 하나), org.js(소속 이력·부서 이동·퇴사 처리·부서장·새 직원의 계정), onboarding.js(입사 준비), people-import.js(직원 명단 옮기기. 파일 읽기와 줄 확인은 DB 도 시계도 쓰지 않는다), people-fields.js(직원 정보의 칸을 누가 보는지의 표), people.js(직원 정보·요청), personnel.js(인사 발령), passwords.js(비밀번호 번호 주기·새 비밀번호 정하기·바꾸기), common-passwords.js(받지 않는 흔한 비밀번호), login-pauses.js(여러 번 틀리면 멈춤), user-agent.js(브라우저의 짧은 이름), role-reviews.js(따로 준 역할 살펴보기. 까닭을 정하는 whyReview 는 DB 도 시계도 쓰지 않는다), backup-status.js(매일 도는 백업의 마지막 것 넷과 늦었는지), pause.js(입력 멈춤과 저장 요청의 잠금), version.js(지금 버전, migration 목록 견주기, /healthz), release-steps.js(올리기 단계의 이름과 마지막 결과), handbook.js(맡길 때 볼 한 장. 준비됐는지 정하는 isReady 는 DB 도 시계도 쓰지 않는다), errors.js(오류 번호·화면의 모양·기록), error-page.js(마지막 오류 처리와 오류 화면), exports.js(자료 꺼내기의 시작·끝·뒷정리), export-bundle.js(묶음 만들기와 확인, 빼는 표와 칸), export-tables.js(표마다 한 줄 설명), tar.js(tar 쓰기와 읽기. DB 도 디스크도 쓰지 않는다), approval-line.js(결재선 규칙 풀기),
              approval-boxes.js(문서함 네 개와 찾기), approval-number.js(문서번호), approval-delegation.js(결재 맡기기), approval-reassign.js(멈춘 결재 넘기기),
              approval-form.js(양식의 칸 정의·입력값 규칙·버전), file-store.js(첨부 파일 받기·보내기),
              leave-calc.js(연차 계산. DB 도 시계도 쓰지 않는다), leave.js(연차 규칙·기록), leave-days.js(휴가 날수 세기),
              leave-requests.js(휴가 신청·취소), approval-effects.js(결재가 바뀔 때 양식마다 같이 할 일),
              attendance.js(출퇴근 기록·정정), work-rules.js(정한 근무 시각), work-checks.js(확인할 근무 기록 찾기·답·결론. 찾는 함수 findChecks 는 DB 도 시계도 쓰지 않는다), work-months.js(월 근무 세기·마감·정정. 하루를 세는 countDay 는 DB 도 시계도 쓰지 않는다), pay-calc.js(월급 초안의 계산. DB 도 시계도 쓰지 않는다), payroll.js(급여 조건·요율·수당·기타 줄), pay-compare.js(두 달의 월급을 줄마다 견주기. DB 도 시계도 쓰지 않는다), pay-runs.js(월급의 올림·확정·지급 확인·정정), payslips.js(명세서의 제공·전달과 연 기록), expenses.js(경비 청구), budgets.js(부서의 달 예산. 어느 달에서 빼는지 정하는 budgetMonth 와 세는 budgetNumbers 는 DB 도 시계도 쓰지 않는다), file-sniff.js(영수증 파일의 종류 확인), cards.js(카드 내역·청구와 잇기·가져오기),
              csv-read.js, csv-write.js(CSV 읽기와 쓰기. DB 를 쓰지 않는다), rooms.js(회의실 예약), assets.js(비품의 예약·내주기·반납·받기), contracts.js(계약의 통지기한. 무엇을 챙길지 정하는 contractState 와 needsLook 은 DB 도 시계도 쓰지 않는다),
              room-times.js(회의실 시간 계산. DB 도 시계도 쓰지 않는다), notifications.js(알림 만들기·읽음·위쪽 숫자), notices.js(공지 확인. 유효한 확인의 뜻은 여기 하나다), calendar.js(부서 달력. 무엇이 누구에게 보이는지 정한다), tasks.js(업무 요청. 누구 차례이고 상태가 어떻게 바뀌는지의 표), routines.js(매달 하는 일과 회차 만들기), routine-days.js(매달 하는 일의 날짜 계산. DB 도 시계도 쓰지 않는다), meetings.js(회의록과 다음 회의로 이어지는 할 일), courses.js(교육 신청과 대기. 누가 올라가는지 정하는 whoMovesUp 은 DB 도 시계도 쓰지 않는다), parcels.js(회사로 온 택배. 누가 가져갈 수 있는지는 policy.js 의 canTakeParcel 하나가 정한다), phone-memos.js(대신 받은 전화. 대신 챙길 사람 차례인지 정하는 backupTurn 은 DB 도 시계도 쓰지 않는다), drinks.js(커피 주문 모으기. 같은 것끼리 묶는 orderSheet 는 DB 도 시계도 쓰지 않는다), faults.js(고장 신고. 앞의 건을 다시 여는지 정하는 reopensPrevious 는 DB 도 시계도 쓰지 않는다), visits.js(방문 손님. 지울 때가 됐는지 정하는 isExpired 는 DB 도 시계도 쓰지 않는다), certificates.js(재직증명서와 확인 화면의 답. 확인되는 기간을 정하는 lookupOpen 과 이름을 가리는 maskName 은 DB 도 시계도 쓰지 않는다), date-polls.js(날짜 모으기. 어느 날짜가 남는지 정하는 dayStates 는 DB 도 시계도 쓰지 않는다), stamps.js(회사 도장. 찍어도 되는지 정하는 mayStamp 와 허락과 다른지 보는 isMismatch 는 DB 도 시계도 쓰지 않는다), services.js(유료 프로그램의 자리. 왜 다시 볼 자리인지 정하는 seatReason 은 DB 도 시계도 쓰지 않는다), tax-records.js(세금계산서를 끊었다는 기록. 맞는지 정하는 recordState 는 DB 도 시계도 쓰지 않는다), trips.js(출장비 정산. 돌려줄 돈인지 더 받을 돈인지 세는 settle 은 DB 도 시계도 쓰지 않는다), price-checks.js(받은 값 비교. 총액을 세는 quoteTotal 과 순서를 정하는 rankQuotes 는 DB 도 시계도 쓰지 않는다), arrivals.js(들어올 날과 기다리는 주문. 약속한 날을 넘길 것 같은지 정하는 waitState 와 볼 것인지 정하는 needsLook 은 DB 도 시계도 쓰지 않는다), lot-checks.js(살펴볼 묶음과 거기서 나간 출하. 어느 묶음까지 볼지 정하는 lotsToCheck 는 DB 도 시계도 쓰지 않는다), account-changes.js(계좌가 바뀌었다는 연락과 물어본 기록. 확인됐는지 정하는 checkState 는 DB 도 시계도 쓰지 않는다), passes.js(횟수권과 쓴 기록. 남은 횟수를 세는 passLeft 와 다시 볼 취소를 정하는 cancelsToCheck 는 DB 도 시계도 쓰지 않는다), faqs.js(자주 묻는 답과 차수. 다시 확인할 때가 됐는지 정하는 needsRecheck 와 달을 더하는 addMonths 는 DB 도 시계도 쓰지 않는다), features.js(쓰는 업무만 켜기. 끌 수 있는 업무의 목록은 여기 하나이고, 끌 수 있는지 정하는 canTurnOff 는 DB 도 시계도 쓰지 않는다), feedback.js(불편 모음. 먼저 볼 순서를 정하는 rankTopics 는 DB 도 시계도 쓰지 않는다), vehicles.js(회사 차 운행일지. 확인할 것인지 정하는 gapToCheck 는 DB 도 시계도 쓰지 않는다), handover.js(남은 업무 넘기기), library.js(자료실의 문서와 버전), search.js(한 번에 찾기와 자른 글), todos.js(홈의 할 일. 종류마다 어디서 읽는지의 배열과 순서), menu-counts.js(메뉴의 숫자를 읽는 틀),
              items.js(품목·창고·거래처), stock.js(재고 기록), stock-balance.js(남은 수량의 흐름. DB 도 시계도 쓰지 않는다), quote-calc.js(견적의 금액. DB 도 시계도 쓰지 않는다), quotes.js(견적과 차수, 주문으로 옮기기), orders.js(주문·출하), returns.js(출하 취소·반품·검수),
              return-rules.js(취소와 반품의 기한. DB 도 시계도 쓰지 않는다), sales.js(판매 기록), dues.js(받을 돈), payments.js(입금·잇기·충당·차액 정리), bank-files.js(통장 파일 가져오기·확인 필요한 줄 정하기), payment-suggest.js(입금의 거래처 후보와 이름 견주기), statements.js(거래처 잔액표), statement-match.js(상대의 표 읽기와 짝짓기. DB 도 시계도 쓰지 않는다), contacts.js(돈의 약속을 적는 연락 기록), partner-logs.js(거래처의 담당, 연락 기록과 다음 연락), inquiries.js(고객 문의. 넘겼는지 정하는 isOver 는 DB 도 시계도 쓰지 않는다), repairs.js(고객이 맡긴 물건의 수리 접수. 고객에게 물어봐야 하는지 정하는 mustAsk 는 DB 도 시계도 쓰지 않는다), purchase.js(발주·입고), reorder.js(다시 주문할 것. 오는 중을 세는 countIncoming 과 나누는 reorderState 는 DB 도 시계도 쓰지 않는다), bundles.js(세트의 구성과 만들기·풀기. 몇 세트까지인지 세는 makeable 은 DB 도 시계도 쓰지 않는다), expiry.js(묶음의 만료일. 어디에 드는지 정하는 expiryState 는 DB 도 시계도 쓰지 않는다), payables.js(공급처의 명세서와 지급), counts.js(재고 조사), costs.js(원가·판매가), partner-prices.js(거래처에 약속한 값. 단가를 고르는 choosePrice 는 DB 도 시계도 쓰지 않는다), lots.js(묶음과 나간 물건의 원가), margins.js(판매차익과 폐기 손실), overview.js(한눈에 보기의 칸), closing.js(월 마감·정정), audit.js(기록), views.js(화면 틀),
              login-page.js(로그인 화면), safe-next.js(로그인한 뒤 돌아갈 주소 검사),
              routes/(home, overview, boards, files, admin, features, role-reviews, audit, requests, tasks, routines, meetings, courses, parcels, phone-memos, drinks, faults, visits, certificates, date-polls, stamps, services, tax-records, trips, price-checks, arrivals, lot-checks, account-changes, passes, faqs, vehicles, handover, library, search, approvals, delegations, forms, leave, attendance, expenses, budgets, cards, rooms, assets, contracts, calendar, items, stock, quotes, orders, returns, sales, dues, payments, bank-files, statements, contacts, partner-logs, inquiries, repairs, purchases, bundles, expiry, reorder, payables, counts, prices, deals, lots, margins, closing, onboarding, people, passwords, sessions, personnel, work-checks, work-months, payroll, payslips, ops, errors, handbook, exports, notifications, notices), routes/pay-run-views.js(올린 월급의 화면 조각), routes/notice-views.js(공지 확인의 화면 조각)
checks/       확인 스크립트 (node:test)
prompts/      편마다 AI 에게 주는 지시문
exercises/    편마다 규칙 하나를 바꿔 보는 연습 (9편부터)
```

## 승인 요청

직원이 요청을 올리고, 지정한 승인자 한 명이 승인하거나 반려한다 (`/requests`). 여러 명이 순서대로 처리하는 것은 아래 결재다.

- 요청은 올린 사람과 승인자 두 사람만 본다. 같은 부서도, 시스템 관리자도, 감사 담당도 못 본다. 볼 수 없는 요청은 없는 요청과 같은 404 다.
- 올린 뒤에는 제목·본문을 고칠 수 없다. 고치려면 취소하고 새로 올린다. 올린 사람의 소속·직급은 올린 당시 값이 남는다.
- 상태는 `pending` → `approved` / `rejected` / `cancelled` 로 한 번만 바뀐다. 승인·반려는 승인자만(반려는 의견 필수), 취소는 올린 사람만 한다.
  볼 수는 있지만 그 행동을 할 사람이 아니면 403, 이미 끝난 요청이면 409.
- 상태 변경은 `UPDATE ... WHERE id = $1 AND status = 'pending'` 한 문장이다. 동시에 두 처리가 와도 하나만 바뀌고 나머지는 409 다.
  DB 의 트리거도 끝난 요청의 변경과 제목·본문·당사자의 변경을 막는다.
- 승인자가 퇴사하면 상세에 `퇴사` 딱지가 붙고, 올린 사람은 그 대기 요청을 취소할 수 있다. 다른 승인자로 넘기는 기능은 없다.
- 기록: `request.create`, `request.read`, `request.approve`, `request.reject`, `request.cancel`. 404·403 은 `denied`, 409 와 없는 요청은 기록하지 않는다. 제목·본문·의견은 넣지 않는다.

## 결재

직원이 양식을 골라 문서를 올리고(결재자는 1~5명, 순서대로), 앞 단계가 승인해야 다음 단계 차례가 된다 (`/approvals`).

- 문서는 올린 사람과 결재선의 모든 사람(차례가 오기 전에도), 지금 단계를 맡은 사람, 그리고 참조자만 본다(등급마다 다른 것은 아래 보안 문서와 첨부). 같은 부서도, 시스템 관리자도, 감사 담당도 못 본다. 볼 수 없는 문서는 없는 문서와 같은 404 다.
- 문서는 `in_progress` → `approved` / `rejected` / `withdrawn`, 단계는 `waiting` → `approved` / `rejected` / `skipped` 로 바뀐다. 끝난 뒤에는 다시 바뀌지 않는다.
  어느 단계든 반려하거나(의견 필수) 올린 사람이 회수하면 문서가 끝나고, 남은 단계는 `skipped` 가 된다.
- 올린 뒤에는 제목·본문·결재선·참조자를 고칠 수 없다. 고치려면 회수한 뒤 고쳐서 다시 올린다(아래 다시 올리기). 올린 사람과 결재자의 부서·직급은 올린 당시 값이 남는다.
- 응답 순서는 404 → 409(끝났거나 내 단계가 이미 처리됨) → 403(그 행동을 할 사람이 아님) → 400 이다. 승인 요청(`/requests`)과 달리 409 가 403 보다 먼저다.
- 문서와 단계는 조건 붙은 `UPDATE` 로 한 트랜잭션에서 바꾼다. 동시에 와도 하나만 반영되고 나머지는 409 다.
  DB 의 트리거도 끝난 문서·처리된 단계의 변경, 내용·결재선의 변경, `DELETE` 를 막는다.
- 결재자가 퇴사하면 그 단계에서 멈춘다. 시스템 관리자가 다른 사람에게 넘기거나(아래 대신 결재), 올린 사람이 회수하고 새로 올린다.
- 기록: `approval.create`, `approval.read`, `approval.approve`, `approval.reject`, `approval.withdraw`. 승인·반려에는 단계 번호를, 대신 처리했으면 담당의 번호도 덧붙인다.

### 양식과 자동 결재선

| 양식 | 결재선 |
|---|---|
| `GEN` 일반 결재 | 올린 사람이 고른다 (`manual`) |
| `PUR` 구매 요청 | 올린 사람의 부서장 → 경영지원팀 부서장 (`rule`) |
| `TRIP` 출장 신청 | 올린 사람의 부서장. 영업팀만 뒤에 경영지원팀 부서장이 더 붙는다 (`rule`) |
| `LEAVE` 휴가 신청 | 올린 사람의 부서장 (`rule`) |
| `LEAVE_CANCEL` 휴가 취소 | 올린 사람의 부서장 (`rule`) |
| `ATT_FIX` 출퇴근 정정 | 올린 사람의 부서장 (`rule`) |
| `EXPENSE` 경비 청구 | 올린 사람의 부서장. 100,000원부터 경영지원팀 부서장이 더 붙는다 (`rule`) |
| `PO_REQ` 발주 요청 | 올린 사람의 부서장 → 경영지원팀 부서장 (`rule`) |

- 규칙(`approval_line_rules`)에는 사람이 아니라 자리(어느 부서의 부서장)를 적는다. 올린 사람 부서의 전용 규칙이 있으면 그것만, 없으면 모든 부서 규칙을 쓴다. 규칙은 `scripts/seed.js` 의 `LINE_RULES` 에 있다.
- 부서장은 직급이 아니라 `department_heads` 의 지금 줄로 찾는다. 바꿀 때는 `node scripts/set-head.js 영업팀 kim`, 공석으로 둘 때는 아이디 자리에 `-` 를 적는다.
- 올린 사람 본인의 단계는 빠지고, 같은 사람은 처음 단계 하나만 남는다. 부서장이 공석이거나 퇴사했거나 다른 부서에 있거나, 규칙이 없거나, 결재선이 비면 올릴 수 없다(400).
- 결재선은 올리는 순간 다시 계산해 사람으로 고정한다. 그 뒤 부서장이 바뀌어도 그 문서는 적힌 사람이 처리한다.
- 앞 편의 DB 를 이어 쓸 때는 `npm run db:migrate` 다음에 `npm run db:seed` 로 부서장·양식·규칙을 넣는다.

### 양식의 칸과 버전

- 양식마다 입력 칸(글 `text`, 정수 `number`, 날짜 `date`, 금액 `amount`)을 0~20개 둔다. 양식을 고치면 `approval_form_versions` 에 **새 버전이 더해진다.** 만든 버전은 바꾸거나 지울 수 없다(DB 트리거).
- 문서는 올린 순간의 버전(`form_version_id`)과 입력값(`field_values`)을 갖는다. 검증도 상세 화면도 그 버전의 정의로 한다. 양식을 고쳐도 지난 문서는 그대로다.
- 새 문서는 지금 버전(번호가 가장 큰 것)으로만 올린다. 쓰는 동안 양식이 바뀌었으면 409 로 거절하고, 바뀐 칸과 방금 쓴 내용을 보여 준다. 저장하는 트랜잭션에서 양식 줄을 잠그고 다시 확인한다.
- **양식 관리** (`/forms`)는 `form_admin` 만 연다. 시스템 관리자도 404 다. 양식 관리자라고 결재 문서를 더 읽지는 못한다. 결재선 규칙은 버전에 들어가지 않는다.
- 기록: `form.version_create`. 버전 번호만 남기고, 칸 이름과 문서의 입력값은 남기지 않는다.
- 11편까지의 DB 를 이어 쓰면(`db:migrate` → `db:seed`) 이미 있던 `PUR`, `TRIP` 의 1버전은 칸이 없는 버전이다. 칸은 양식 관리에서 새 버전으로 더한다.

### 다시 올리기와 올리기 키

- 반려·회수된 문서는 올린 사람이 **새 문서로** 다시 올린다 (`/approvals/new?from=<문서 번호>`). 원래 문서는 그대로 남고, 새 문서의 `previous_doc_id` 가 원래 문서를 가리킨다. 결재는 1단계부터 다시 한다.
- 양식은 원래 문서와 같고, 입력값은 지금 버전의 칸에 있는 것만 옮긴다. 한 문서를 이어서 올린 문서는 하나뿐이다(DB 의 UNIQUE).
- 읽는 권한은 문서마다 따로다. 이전 문서를 읽을 수 없는 사람에게는 고쳐 올린 문서라는 것만 보이고, 다시 올린 문서를 읽을 수 없는 사람에게는 아무것도 보이지 않는다.
- 쓰기 화면마다 서버가 `submit_key` 를 새로 만든다. 같은 사람이 같은 키로 또 보내면 내용이 같을 때는 처음 문서로 302, 다르면 409 다. `UNIQUE (requester_id, submit_key)` 와 `ON CONFLICT DO NOTHING` 이 판단하므로 동시에 와도 하나만 생긴다.
- 다시 올리기의 응답 순서는 404 → 403 → 409 다. 기록: `approval.create` 에 `previous_doc_id` 를 덧붙인다. 쓰기 화면에 원래 문서를 불러오면 그 문서의 `approval.read` 로, 거부되면 그 문서의 `approval.create` `denied` 로 남는다. 다시 보낸 요청은 기록하지 않는다.

### 참조자와 문서함

- 올린 사람이 올릴 때 참조자를 0~10명 지정한다(`cc_ids`). 참조자는 올린 순간부터 끝난 뒤까지 문서를 읽기만 한다.
- 올린 사람 자신, 결재선에 든 사람, 퇴사했거나 없는 사람은 참조자가 될 수 없다(400). 결재선과는 저장하는 트랜잭션에서 결재선이 정해진 뒤 비교한다.
- 지정 당시의 부서·직급이 `approval_cc` 에 남고, 올린 뒤에는 바꾸거나 지울 수 없다(DB 트리거). 부서를 옮겨도 계속 읽는다.
- 문서함은 네 개다 (`/approvals?box=`). 같은 문서에 대한 조회일 뿐이고, 한 문서가 두 문서함에 나올 수 있다.
  `todo` 지금 내가 처리할 수 있는 문서(맡은 것 포함), `line` 결재선에 들었거나 넘겨받았거나 대신 처리한 문서, `mine` 내가 올린 문서, `cc` 내가 참조자인 문서.
- **문서함에 나오는 문서와 열 수 있는 문서는 정확히 같다.** 목록은 `src/approval-boxes.js` 의 SQL 조건, 상세는 `canReadApproval` 이 정하고, 둘이 같은지는 `checks/ep14-cc-boxes.test.js` 가 모든 사람 × 모든 문서로 본다. 읽는 규칙을 바꾸면 두 곳을 같이 고친다.
- 부서 문서함은 없다. 같은 부서나 역할(시스템 관리자, 감사 담당)을 이유로 읽게 되지 않는다.
- 다시 올리면 원래 참조자를 미리 골라 둔다. 지정할 수 없게 된 사람은 빼고 알려 준다.
- 기록: 참조자의 열람도 `approval.read` 로 남고, `approval.create` 에 참조자 수(`cc`)를 덧붙인다. 이름은 넣지 않는다.
- 한계: 문서함은 쪽 나누기를 하지 않고 모두 보여 준다. 문서가 많아지면 쪽 나누기가 필요하다.

### 문서번호와 찾기

- 마지막 단계가 승인되어 완료되는 순간 `PUR-2027-0001` 같은 번호가 붙는다. 진행 중·반려·회수된 문서에는 번호가 없다(DB 의 CHECK).
- 순번은 양식마다, 해마다(완료 시각의 서울 연도) 1부터 이어진다. `approval_doc_counters` 의 줄을 완료 처리와 **같은 트랜잭션**에서 올리므로, 완료가 되돌려지면 번호도 되돌려져 빈 번호가 없다. 대가로 같은 양식의 완료는 그 줄에서 차례를 기다린다.
- 번호 모양은 `src/approval-number.js` 의 `formatDocNo` 에서 정한다. 이미 완료돼 있던 문서는 `migrations/015_doc_numbers.sql` 이 완료 시각 순으로 한 번 채운다(SQL 이라 그때의 모양이 따로 적혀 있다). 붙은 번호는 바뀌지 않는다(9편의 트리거).
- 찾기 (`/approvals?q=`): 내가 열 수 있는 문서 안에서만 문서번호의 앞부분이나 제목에 든 글자로 찾는다. 못 여는 문서는 번호가 맞아도 없는 번호와 똑같이 답한다. 찾은 글자는 `audit_events` 에 기록하지 않는다.
- 한계: 순번은 카운터를 잡은 순서다. 거의 동시에 완료되면 완료 시각의 순서와 다를 수 있다. DB 를 직접 고치는 사람이 카운터를 바꾸는 것은 막지 않는다.

### 보안 문서와 첨부

올릴 때 등급(`security_level`)을 고른다. 고르지 않으면 일반(`normal`)이고, 올린 뒤에는 바꿀 수 없다(DB 트리거). 잘못 골랐으면 회수하고 다시 올린다.

| | 일반 문서 | 보안 문서 (`confidential`) |
|---|---|---|
| 목록·찾기·이어진 문서 링크의 제목 | 문서를 열 수 있는 사람 | 아무에게도 안 보인다. 그 자리에 `보안 문서` |
| 문서 열기(제목·본문·입력값) | 올린 사람, 결재선, 참조자, 맡은 사람 | 올린 사람, 결재선, 맡은 사람 |
| 첨부 받기 | 문서를 열 수 있는 사람 모두 | 올린 사람과, 자기 차례가 온 적이 있는 결재자(맡은 사람·넘겨받은 사람 포함) |

- 이 표는 `src/policy.js` 의 `APPROVAL_RULES` 에 그대로 있고, `canDoApproval(user, doc, action)` 하나로 묻는다. 목록과 링크의 제목은 `displayTitle` 만 거친다.
- 보안 문서에는 참조자를 넣을 수 없다(400, DB 트리거). 반려·회수한 일반 문서를 보안으로 바꿔 다시 올리면 원래 참조자는 빠진다.
- 보안 문서는 제목으로 찾아지지 않는다. 열 수 있는 사람이 문서번호로 찾는다.
- 첨부는 올린 사람이, 진행 중일 때만, 한 번에 하나, 5MB 까지 붙인다. 붙인 뒤에는 바꾸거나 지울 수 없다(DB 트리거). 다시 올릴 때 첨부는 옮기지 않는다.
- 문서를 열 수 없으면 첨부도 없는 것과 같은 404 다. 열 수는 있지만 차례가 온 적이 없으면 403 이고, 상세에는 개수만 보인다.
- 기록: `approval.create` 에 보안 문서면 `security_level` 을 덧붙인다. `approval.attachment_create`, `approval.attachment_download`. 제목과 파일 이름은 넣지 않는다.

알아 둘 한계:

- **이미 내려받은 파일은 되돌릴 수 없다.** 화면을 찍는 것도 막지 못한다.
- DB 관리자와 백업 파일에는 보안 문서의 제목·본문·첨부가 그대로 있다. 등급은 이 앱의 화면에서만 가린다.
- 앞 단계가 승인한 뒤에도 올린 사람은 첨부를 더할 수 있다(경비 청구만 막는다). 앞 결재자는 그 파일을 보지 않고 승인한 것이 된다. 상세에 붙인 시각이 보인다.
- 파일의 종류와 내용은 검사하지 않는다(경비 청구만 파일 앞부분으로 종류를 확인한다). 첨부 개수에 제한이 없다.

### 대신 결재

- 단계에는 원래 결재자(`approver_id`, 바뀌지 않음), 지금 담당(`assignee_id`), 실제 처리한 사람(`acted_by`)이 따로 남는다.
- **맡기기** (`/approvals/delegations`): 기간(마지막 날 포함, 서울 날짜)을 정해 자기 결재를 맡긴다. 맡은 사람은 그 기간에 그 결재자의 지금 차례인 문서만 읽고 처리한다. 원래 결재자도 그대로 처리할 수 있고, 먼저 처리한 쪽만 반영된다.
  맡은 것을 또 맡길 수 없고, 자기가 올린 문서는 맡은 사람이어도 처리할 수 없다. 맡긴 사람은 언제든 거둘 수 있고, 거두면 맡았던 사람은 바로 읽지 못한다(직접 처리한 문서 등은 계속 읽는다).
- **넘기기** (`/admin/approvals/stuck`): 지금 단계의 담당이 퇴사한 문서만 시스템 관리자가 다른 사람에게 넘긴다. 관리자에게는 문서 번호, 양식, 단계, 담당이던 사람, 기다린 시간만 보이고, 문서는 여전히 열 수 없다(404).
- 기록: `delegation.create`, `delegation.revoke`, `approval.reassign`. 사람과 단계의 번호만 남긴다.

## 연차

> **가상 규칙이다.** 발생 일수와 규칙은 계산을 보여 주려고 지어냈다. 실제 연차는 법과 회사 규정을 확인해야 한다.

직원마다 남은 연차와 그 근거를 보여 준다 (`/leave`). 휴가는 결재로 신청하고 취소한다(아래 휴가 신청과 취소).

- **남은 연차는 저장하지 않는다.** 볼 때마다 `발생 + 사용(음수) + 조정 + 취소(양수)` 를 더하고, 숫자를 누르면 한 줄씩 근거가 나온다. 계산은 `src/leave-calc.js` 의 `leaveBalance` 하나가 한다.
- 연차의 한 해는 입사 기념일부터 다음 기념일 전날까지다. 2월 29일 입사자의 기념일은 2월 29일이 없는 해에는 2월 28일이다. 남은 연차는 넘어가지 않는다.
- 그 해 안의 기록은 기준일(`?on=`)보다 뒤의 것도 모두 뺀다.
- 발생 일수는 `leave_rules` 에서 찾는다(처음 규칙: 0년부터 12일, 3년부터 14일). 적용 시작일이 같은 줄들이 규칙 한 벌이고, 기념일 당시에 적용되던 한 벌만 본다. 새 규칙은 `addLeaveRules` 가 내일 이후 날짜로만 더하므로 지난 발생은 바뀌지 않는다. 화면은 없다.
- 규칙(`leave_rules`)과 사용·조정 기록(`leave_entries`)은 추가만 한다(DB 트리거). 잘못 넣은 기록은 반대 부호의 조정으로 되돌린다.
- 본인은 자기 것만 본다. 연차 담당(`leave_admin`)은 모두를 보고 조정하지만(`/leave/users`) 자기 연차는 조정할 수 없다(403). 부서장도 시스템 관리자도 다른 사람의 연차는 404 다.
- 기록: `leave.adjust`(일수만, 이유는 넣지 않는다), `leave.rules_add`. 연차를 본 것은 기록하지 않는다.
- 앞 편의 DB 를 이어 쓸 때는 `npm run db:migrate` 다음에 `npm run db:seed` 로 입사일과 규칙을 넣는다.
- 한계: 입사일을 넣거나 고치는 화면이 없다. 입사일을 고치면 지난 해의 기간과 발생도 다시 계산된다.

### 휴가 신청과 취소

- 숫자는 셋이다. `남은 연차`(승인된 것까지 뺀 값), `신청 중`(결재가 안 끝난 일수), `더 신청할 수 있음`(남은 연차 - 신청 중). 새 신청은 `더 신청할 수 있음` 안에서만 올라간다.
- 휴가 신청(`LEAVE`)을 올리면 `신청 중` 으로 잡히고, 마지막 단계가 승인되면 쉬는 날마다 사용 기록이 한 줄씩 생긴다. 반려·회수되면 잡아 둔 것이 풀린다.
- 하루 단위만 신청한다. 토·일과 회사 쉬는 날은 세지 않는다. 입사 기념일을 넘는 기간은 둘로 나눠 올린다. 신청 중이거나 승인된 내 휴가와 겹치면 올릴 수 없다. 지난 날짜는 된다.
- 승인된 휴가는 **취소 요청**(`LEAVE_CANCEL`)을 올려 승인받는다. 시작하는 날 전날까지(서울 날짜) 올릴 수 있고, 승인될 때까지는 사용한 것이다. 승인되면 같은 날마다 반대 기록(`cancel`)이 생기고, 원래 기록은 남는다.
- **회사 쉬는 날은 `company_holidays` 표에 회사가 채운다.** 처음 자료에는 2027-03-01 `삼일절` 과 2027-05-10 `창립 기념일(가상)` 둘뿐이다. 나머지 공휴일(설·추석, 대체 공휴일 등)을 넣지 않으면 그날도 휴가로 센다. 화면은 없다.

  ```sql
  INSERT INTO company_holidays(on_day, name) VALUES ('2027-05-05', '어린이날');
  ```

  올린 뒤에 쉬는 날이 바뀌어 일수가 달라진 신청은 승인할 수 없다(409). 회수하거나 반려하고 다시 올린다. 이미 승인된 휴가의 기록은 바뀌지 않는다.
- 결재 코드는 휴가를 모른다. `src/approval-effects.js` 에 양식 코드마다 할 일(`submitted`, `approved`, `released`)을 등록하고, 결재를 바꾸는 **같은 트랜잭션**에서 부른다. 연차 쪽이 실패하면 결재도 되돌려진다.
- 한 사람의 신청이 동시에 와도 합이 넘지 않게, 그 사람의 연차를 `pg_advisory_xact_lock` 으로 잠근 뒤에 센다.
- 결재자는 며칠인지와 쉬는 날짜만 본다. 남은 연차는 본인과 연차 담당만 본다.
- 앞 편의 DB 를 이어 쓸 때는 `npm run db:migrate` 다음에 `npm run db:seed` 로 쉬는 날과 취소 양식을 넣는다. 그 전에 올려 결재 중이던 휴가 신청은 연차와 이어져 있지 않아 승인할 수 없다. 회수하고 다시 올린다.
- 한계: 연차 담당이 조정으로 연차를 줄이면 이미 올라간 신청이 승인되면서 남은 연차가 음수가 될 수 있다. 신청에 이어지지 않은 옛 사용 기록과 같은 날도 신청할 수 있다. 반차는 신청할 수 없다.

## 출퇴근 기록과 정정

출근과 퇴근을 찍고(`/attendance`), 빠뜨렸거나 틀린 기록은 정정 요청(`ATT_FIX`)을 올려 부서장의 승인을 받는다.

- 찍는 시각은 **서버(DB) 시각**이다. 요청에 든 시각은 읽지 않는다. 하루에 출근 한 번, 퇴근 한 번이고, 두 번 누르면 처음 것이 남는다. 날짜는 한국 시간으로 정한다.
- **찍힌 기록(`attendance_punches`)은 고치거나 지울 수 없다**(DB 트리거). 승인된 정정(`attendance_corrections`)을 옆에 붙이고, 화면에는 `원래` 와 정정된 시각이 같이 보인다. 인정되는 값은 가장 나중에 승인된 정정, 없으면 찍힌 기록이다. 저장하지 않고 볼 때마다 정한다.
- 정정은 그날부터 7일 안에 올린다(`src/attendance.js` 의 `CORRECTION_DAYS`). 승인에는 기한이 없다. 아직 오지 않은 시각은 안 된다. 같은 날 같은 종류의 처리 중인 요청은 하나뿐이다.
- 퇴근은 출근보다 늦어야 한다(분 단위). 올릴 때와 승인할 때 모두 본다. 승인할 때 어긋나면 409 이고, 반려나 회수는 된다.
- 자기 기록은 자기만 본다. 부서장은 정정 요청 문서에서 그 칸의 원래 시각과 정정할 시각만 본다.
- 기록: 새로 찍힌 것만 `attendance.punch`. 정정은 결재 기록으로 남는다.
- 앞 편의 DB 를 이어 쓸 때는 `npm run db:migrate` 다음에 `npm run db:seed` 로 정정 양식을 넣는다.
- **일한 시간을 계산하거나 지각을 판정하지 않는다.** 근무 시간과 수당은 법과 회사 규정을 확인해야 한다.
- 한계: 자정을 넘기는 근무는 다루지 않는다. 휴가와 회사 쉬는 날을 몰라서 그런 날도 `기록 없음` 으로 보인다. 어디에서 찍었는지는 확인하지 않는다. 부서장은 자기 단계가 빠져 결재선이 비므로 자기 기록의 정정을 올릴 수 없다(휴가 신청과 같다).

## 경비 청구

쓴 돈을 결재로 청구하고(`EXPENSE`) 영수증을 붙인다. 승인이 끝나면 **지급 대기**가 되고, `/expenses` 에 내 청구와 지급 대기 합계가 나온다.

- **지급 대기는 돈을 보냈다는 뜻이 아니다.** 지급은 이 시스템 밖의 일이라 `지급 완료` 상태가 없다.
- 금액은 1원부터 1,000만 원까지의 정수, 항목은 `교통` `식비` `숙박` `물품` `기타`, 쓴 날은 오늘(서울 날짜)까지다. 아니면 400.
- 몇 원부터 결재자가 더 붙는지는 `approval_line_rules.min_amount` 에 있다(처음 값은 `scripts/seed.js` 의 `LINE_RULES`). 청구 금액이 그 값 이상일 때 그 단계가 붙는다. 다른 양식은 금액이 결재선을 바꾸지 않는다.
- 결재선은 올리는 순간의 금액과 기준으로 고정된다. 금액은 올린 뒤 고칠 수 없다(DB 트리거). 틀렸으면 회수하고 다시 올린다. 영수증은 옮겨지지 않으므로 다시 붙인다.
- 영수증이 없으면 승인할 수 없다(409). 반려는 된다. 첫 결재자가 승인한 뒤에는 더 붙일 수 없다(409).
- 영수증은 JPG, PNG, PDF 만 받고 **파일 앞부분**으로 확인한다(`src/file-sniff.js`). 이름과 브라우저가 보낸 종류는 보지 않는다. 아니면 400 이고 디스크와 DB 에 남지 않는다.
- **앞부분이 맞다고 안전한 파일이라는 뜻은 아니다.** 뒤쪽의 내용, 악성 코드, 정말 영수증인지, 금액이 맞는지는 확인하지 않는다.
- 같은 사람이 같은 날 쓴 청구가 더 있으면 결재자에게 건수와 합계(이 청구 포함, 반려·회수 제외)를 알린다. 막지는 않는다. 참조자에게는 보이지 않는다.
- 영수증을 얼마나 보관해야 하는지, 회사 돈으로 처리할 수 있는 항목인지는 세무·회계 담당자가 정한다.
- 결재 코드는 경비를 모른다. `src/approval-effects.js` 에 등록한 것으로만 이어진다. 기록도 결재와 첨부의 것뿐이다.
- 앞 편의 DB 를 이어 쓸 때는 `npm run db:migrate` 다음에 `npm run db:seed` 로 양식과 규칙을 넣는다.
- 한계: 본인의 단계와 겹치는 사람은 빠진다. 그래서 경영지원팀 직원의 청구는 금액이 커도 부서장 한 명만 결재하고, 다른 팀의 부서장은 기준 금액부터만 올릴 수 있고, 경영지원팀 부서장은 아예 올릴 수 없다. 결재자가 화면을 연 뒤 승인하기 전에 붙은 영수증은 보지 못하고 승인할 수 있다. 같은 영수증을 두 번 청구해도 알아채지 못한다(카드 결제로 한 청구는 아래처럼 한 번만 된다).

## 부서 경비

부서마다 달 예산을 적어 두고(`/budgets`), 결재 난 돈과 결재 중인 돈을 모두 뺀 남은 돈을 보인다. 결재가 난 것만 세면 남은 줄 알고 올린 경비가 옆자리 사람의 것과 겹친다.

- 남은 돈 = 예산 − 결재 난 돈(`payable`, `confirmed`) − 결재 중인 돈(`pending`). 모자라면 음수다. **결재 난 돈은 돈을 보냈다는 뜻이 아니다.**
- 세는 것은 경비 청구뿐이다. 발주와 월급은 넣지 않는다. 합계를 저장하지 않고 볼 때마다 다시 세므로, 반려되거나 회수되면 남은 돈이 저절로 돌아온다.
- **결재를 올린 날(한국 날짜)의 달, 올린 때의 부서**에서 뺀다. 쓴 날이 지난달이어도 이번 달에 올렸으면 이번 달이고, 부서를 옮겨도 이미 올린 것은 옛 부서에 남는다. 달은 `src/budgets.js` 의 `budgetMonth`, 계산은 `budgetNumbers` 하나가 정하고 세 화면이 같이 쓴다.
- 예산을 넘어도 막지 않는다. 경비를 쓰는 화면에는 이번 달 남은 경비가, 지금 차례인 결재자의 결재 칸에는 그 문서까지 뺀 남은 돈이나 `예산보다 50,000원 많습니다` 가 나온다. 예산을 정하지 않았으면 나오지 않는다.
- 부서원은 자기 부서의 숫자와 자기 줄만 보고, 다른 사람의 결재 중인 것은 건수와 합계로만 본다. 부서장은 자기 부서의 모든 줄, 경영지원팀 부서장은 모든 부서의 숫자와 자기 부서의 줄을 본다. 다른 부서는 없는 주소와 같은 404 다.
- 예산은 경영지원팀 부서장만 정한다(아니면 403). 0원부터 10억 원까지다. 바꿀 때는 까닭이 있어야 하고, 지난달과 그 앞은 정하거나 바꿀 수 없다(409). 정하지 않은 달은 0원이 아니라 `정하지 않음` 이다.
- 거절하는 순서: 403 → 부서·달·금액이 틀리면 400 → 지난달이면 409 → 옛 화면(`rev`)이면 409 → 까닭이 틀리면 400.
- 바뀐 이력(`dept_budget_log`)은 고치거나 지울 수 없고(DB 트리거), 화면에서는 경영지원팀 부서장만 본다.
- 기록: `budget.set`(`{ department_id, month }`). 금액과 까닭은 넣지 않는다. 정할 수 없는 사람의 저장은 `budget.write` 의 `denied` 다.
- 앞 편의 DB 를 이어 쓸 때는 `npm run db:migrate` 만 하면 된다.
- 해 보기: `npm run sample:budget` 뒤에 `seo` 로 `부서 경비` 를 연다. 예산 500,000원에서 결재 난 120,000원과 결재 중인 310,000원을 빼고 70,000원이 남는다. 지난달 마지막 날에 쓴 80,000원도 이번 달에서 빠졌다. 이 명령은 화면과 같은 길로 올리고 승인하므로 결재 기록과 알림도 남는다.
- 한계: 쓰기 화면의 남은 돈은 그 화면을 연 때의 것이다. 두 사람이 같은 숫자를 보고 함께 올리면 둘 다 올라간다. 올리지 않고 쓴 돈은 모른다. 두 명뿐인 부서에서는 합친 숫자로도 누구 것인지 알 수 있다. 한 달을 볼 때도 그 부서의 경비를 처음부터 모두 읽어 세므로, 몇 년치가 쌓이면 느려진다. 예산이 모자라거나 바뀌어도 알림은 가지 않는다. 지난달 예산은 틀렸어도 바로잡을 수 없고, 지난달에 결재 중이던 것이 이번 달에 승인되거나 반려되면 지난달 숫자도 바뀐다.

## 카드 내역

> **실제 카드사에 연결하지 않는다.** 가상 카드 파일(CSV)을 올려서 가져온다. 카드·가게·승인번호는 모두 지어낸 것이다.

회사 카드로 결제한 내역을 가져와(`/cards/import`) 경비 청구와 잇는다. 자기 카드의 결제는 `/cards` 에서 보고 `청구하기` 로 올린다.

- **카드 결제 한 건은 진행 중이거나 승인된 청구 하나에만 이어진다.** `card_claim_links` 의 부분 UNIQUE(`active` 인 줄은 결제마다 하나)가 막으므로 동시에 올려도 하나만 된다. 반려·회수되면 `active` 만 false 가 되어 다시 청구할 수 있고, 지난 연결은 남는다.
- 금액과 쓴 날은 카드 내역에서 가져온다. 요청에 든 값은 읽지 않는다. 일부만 청구할 수 없다.
- 승인되면 `지급 대기` 가 아니라 **`확인 완료`**(`confirmed`)다. 회사가 이미 낸 돈이라 지급 대기 합계에 들어가지 않는다. 카드에 이어진 청구가 `payable` 이 되는 것은 DB 트리거도 막는다.
- 결제한 날부터 30일 뒤 당일까지 청구한다(`src/cards.js` 의 `CLAIM_DAYS`). 이미 올린 청구는 기한이 지나도 처리한다. 내 돈으로 쓴 청구에는 기한이 없다.
- 카드로 한 청구를 고쳐서 다시 올리면 늘 같은 결제로 올라간다. 그사이 취소됐거나 기한이 지났으면 올릴 수 없다.
- 결제의 상태는 저장하지 않고 볼 때마다 정한다: 청구 안 함, 청구함, 취소됨, 승인 취소된 결제(청구 있음), 청구 기한 지남, 확인 필요.
- **승인 취소**(음수 금액)는 같은 카드에서 `원승인번호` 가 같은 결제에 붙는다. 같은 승인번호가 여러 날에 있으면 취소한 날까지의 결제 가운데 가장 나중 것이다. 금액이 같으면 전체 취소, 다르면 `확인 필요` 다. 이미 청구한 결제가 취소되면 청구는 저절로 바뀌지 않고, 진행 중이면 승인할 수 없다(409). 일부만 취소됐을 때도 같다.
- 내 카드의 내역만 본다. 가져오기는 카드 담당(`card_admin`)만 하고, 결과에는 건수와 줄 번호, 이유만 보인다. 다른 사람에게 `/cards/import` 는 404 다. 결재자는 청구된 결제의 카드 끝 네 자리와 가게를 보고, 참조자는 카드로 냈다는 것만 본다.
- 카드번호는 끝 네 자리만 저장한다. 카드와 쓰는 사람을 잇는 화면은 없다(`cards` 표, 처음 값은 `scripts/seed.js` 의 `CARDS`).

파일은 UTF-8 CSV, 1MB, 첫 줄을 빼고 2,000줄까지다. 첫 줄은 `카드끝4자리,승인번호,승인일,가맹점,금액,원승인번호` 다.

- 한 줄이라도 모양이 틀리면 아무것도 넣지 않고 400 과 줄 번호를 보여 준다. 칸의 값은 되돌려 보여 주지 않는다.
- 카드, 승인번호, 승인일이 모두 같으면 같은 결제다. 다시 가져와도 늘지 않는다. 같은 결제인데 금액이나 가맹점이 다르면 바꾸지 않고 그 줄을 알린다. 모르는 카드와 원래 결제를 못 찾은 취소도 그 줄만 빼고 알린다.
- 올린 파일은 읽은 뒤 바로 지운다. 기록은 `card.import` 이고 건수만 남긴다.
- 연습: `npm run sample:card` 가 `samples/card.csv` 를 만든다. `moon` 으로 올리고 `lee` 로 카드 내역을 본다.
- 앞 편의 DB 를 이어 쓸 때는 `npm run db:migrate` 다음에 `npm run db:seed` 로 역할과 카드를 넣는다.
- 한계: 같은 결제를 카드가 아니라 **내 돈으로 쓴 청구로 또 올리는 것**은 막지 못한다(결재자에게 같은 날 청구가 더 있다는 안내만 보인다). `확인 필요` 를 풀거나, 승인된 뒤 취소된 청구를 되돌리는 기능이 없다. 카드의 주인을 바꾸면 지난 결제도 새 주인에게 보인다. 끝 네 자리가 같은 카드 두 장은 등록할 수 없다. 카드사가 취소에 원래 결제와 같은 승인번호를 같은 날 주면 같은 결제로 보아 넣지 않고 그 줄을 알린다. 1,000만 원이 넘는 결제는 목록에 `청구하기` 가 보이지만 올릴 수 없다.

## 회의실

회의실을 시간으로 예약하고 취소한다 (`/rooms`). 결재나 연차와 이어지지 않는다.

- **같은 회의실의 겹치는 예약은 DB 의 배제 제약이 받지 않는다**(`room_bookings_no_overlap`, 취소되지 않은 예약끼리). 동시에 눌러도 하나만 되고 나머지는 409 다. 시작은 포함하고 끝은 포함하지 않으므로 바로 이어서 잡을 수 있다.
- 예약을 넣을 때 회의실 줄을 잠가 차례를 세운다. 동시에 들어온 겹치는 줄끼리 서로 기다리다 교착 오류가 나는 것을 막으려는 것이다. 겹침 자체는 제약이 막는다.
- 08:00~20:00, 30분 단위, 한 번에 4시간까지(`src/room-times.js` 의 `MAX_MINUTES`. DB 의 CHECK 는 따로다), 오늘부터 30일 뒤까지. 이미 시작한 시각은 안 된다. 한국 시간, DB 시계다.
- 예약은 고치지 않는다. 취소는 예약한 사람만 끝나기 전까지 하고, 줄은 남는다. 관리자도 남의 예약을 취소하지 못한다.
- 제목과 예약한 사람은 모두에게 보인다. 기록(`room.book`, `room.cancel`)에는 제목을 넣지 않는다.
- 겹치면 같은 길이로 비어 있는 시간을 원하던 시각에서 가까운 것으로 세 개까지 알려 준다. 잡아 두지는 않는다.
- `btree_gist` 확장을 쓴다. migration 을 돌리는 계정에 그 DB 의 `CREATE` 권한이 있어야 한다. 앞 편의 DB 를 이어 쓸 때는 `npm run db:migrate` 다음에 `npm run db:seed` 로 회의실을 넣는다.
- 한계: 퇴사한 사람의 남은 예약은 화면에서 취소할 사람이 없다. 이어서 여러 번 예약하면 4시간을 넘겨 쓸 수 있다. 회의실을 더하거나 쓰지 않게 하는 화면이 없다. 공휴일을 가리지 않는다.

## 입사 준비

입사 예정자를 넣으면 할 일이 부서마다 생기고, 첫날 전에 안 끝난 일이 보인다 (`/onboarding`). 보는 것은 직원 모두, 넣기·계정·입사·취소는 인사 담당(`hr_manager`)만 한다. 시스템 관리자도 하지 못한다.

- 할 일의 목록과 맡은 부서, 며칠 전까지인지는 `src/onboarding.js` 의 `TASKS` 한 곳에 있다. 끝낼 날이 이미 지났으면 오늘이 된다. 목록을 고쳐도 이미 만든 할 일은 그대로다.
- 할 일은 맡은 부서 사람이 끝냈다고 누르고, 되돌리려면 이유를 적는다. 둘 다 `onboarding_task_log` 에 남는다. `계정 만들기` 는 손으로 끝내지 못하고, 인사 담당이 계정을 만들면 같은 트랜잭션에서 끝난다.
- **재직 중의 뜻은 `src/employed.js` 하나다**: 퇴사하지 않았고, `users.starts_on` 이 있으면 그날(한국 날짜, DB 시계)이 됐다. 로그인과 세션, 결재자·승인자·참조자·맡을 사람·넘겨받을 사람을 고르는 목록과 저장 전 확인, 부서장, 연차 목록이 모두 이 조건을 쓴다. 회의실은 로그인한 사람이 자기 이름으로만 예약하므로 로그인에서 막힌다.
- 첫날 전에는 맞는 비밀번호도 틀린 비밀번호와 같은 응답이다. 처음 비밀번호는 계정을 만든 응답에서 한 번만 보이고, DB 에는 해시만 있다.
- 준비가 안 끝나도 `입사함` 으로 바꿀 수 있고, 안 끝난 일은 계속 보인다. 취소하면 계정은 `left` 가 되고 소속 이력에는 길이 0 의 줄이 남으며, 이미 끝낸 일이 상세에 `거둬들일 것` 으로 나온다.
- 기록: `onboarding.create`, `onboarding.account`, `onboarding.join`, `onboarding.cancel`. 인사 담당이 아닌 사람의 시도는 `denied` 로 남는다. 이름·아이디·비밀번호·이유는 넣지 않는다. 할 일의 끝냄과 되돌림은 여기가 아니라 `onboarding_task_log` 에 있다.
- 앞 편의 DB 를 이어 쓸 때는 `npm run db:migrate` 다음에 `npm run db:seed` 로 인사 담당 역할을 넣는다.
- 한계: 첫날을 바꾸는 길이 없다. 취소했거나 다 끝내고 입사한 사람은 목록에 없어, 상세 주소를 알아야 다시 볼 수 있다. 거둬들였는지는 적지 못한다. 처음 비밀번호를 꼭 바꾸게 하지는 않는다(잃어버리면 첫날부터 아래 `비밀번호를 잊었을 때` 의 번호로 다시 정한다). 오지 않은 사람도 취소하기 전까지는 첫날부터 로그인할 수 있다. 이름과 이유 칸에 주민등록번호를 적어도 앱이 알아채지 못한다. 할 일이 생기거나 늦어도 알림함에는 나오지 않는다.

## 직원 정보

직원 정보를 한 곳에 두고(`/people`), 연락처는 본인이 바로 고치고, 이름과 입사일은 요청해서 인사 담당(`hr_manager`)이 받아들이면 바뀐다.

- **어느 칸을 누가 보는지는 `src/people-fields.js` 의 표 하나다.** 목록·상세·찾기·CSV 가 모두 이 표로 만든 SQL 을 쓴다. 볼 수 없는 칸은 DB 가 값을 돌려주지 않고, 이름표도 나오지 않는다. 찾기도 볼 수 있는 칸에서만 한다. 시스템 관리자는 공개 칸만 본다. 급여 담당(47편)은 업무 칸(사번, 입사일)까지 모두의 것을 본다.
- 휴대전화·개인 이메일·주소·회사 안 번호는 본인만 고친다. 바뀐 때와 칸 이름만 `people_changes` 에 남고 값은 남지 않는다.
- 이름·입사일 요청은 `people_requests` 에 있고, 같은 칸에 처리 안 된 요청은 하나다. 처리 화면(`/people/requests`)에 지금 값과 요청한 값, 오늘 기준의 남은 연차가 나란히 나온다. 그사이 지금 값이 달라졌으면 받아들이지 못한다. 자기 요청은 자기가 처리하지 못한다.
- 사번은 계정이 들어갈 때 DB 트리거가 붙이고 바뀌지 않는다. 목록에는 재직 중인 사람만 나오고, 퇴사했거나 첫날 전인 사람의 상세는 인사 담당만 연다.
- 기록: `people.view_personal`(인사 담당이 남의 상세를 열거나 남의 개인 칸이 든 CSV 를 받을 때), `people.update`(칸 이름만), `people.request`, `people.accept`, `people.reject`. 값은 넣지 않는다.
- 앞 편의 DB 를 이어 쓸 때는 `npm run db:migrate` 다음에 `npm run db:seed` 로 가상 연락처를 넣는다.
- 한계: 인사 담당이 한 명뿐이면 그 사람의 요청은 처리할 사람이 없다. 인사 담당의 직원 목록에도 모두의 개인 칸이 나오는데, 목록을 연 것은 기록하지 않는다. 사번은 계정 순서대로 붙어 주소의 번호로 짐작할 수 있다. `people_requests` 에는 옛 이름과 옛 입사일이 남는다. 요청이 오거나 처리돼도 알림함에는 나오지 않는다. 퇴사한 사람의 정보를 지우는 길이 없다.

## 직원 명단 옮기기

엑셀의 직원 명단을 CSV 로 올리면(`/people/import`) **저장하기 전에** 어느 줄이 왜 틀렸는지 보이고, 틀린 줄이 없을 때만 한 번에 넣는다. 인사 담당(`hr_manager`)만 하고, 다른 사람에게는 404 다. **연습에는 지어낸 명단만 쓴다.**

- 파일: 엑셀의 `CSV UTF-8` 과 그냥 `CSV`(EUC-KR), 500줄, 1MB 까지. 첫 줄은 `아이디,이름,직함,부서,첫날` 이고 순서는 바뀌어도 된다. 빠진 칸, 두 번 있는 칸, 모르는 칸(비밀번호·역할·월급 등)이 있으면 파일 전체를 받지 않는다.
- 줄 확인은 `src/people-import.js` 의 `checkRoster` 하나다. 미리 보기와 넣기가 같은 함수를 쓴다. 파일 안에서 아이디가 겹치면 겹친 줄이 모두 틀린 줄이다. 줄 번호는 엑셀에서 보이는 번호다(칸 안의 줄바꿈은 세지 않는다).
- `넣기` 는 부서를 잠그고 다시 확인한다. 그사이 달라졌으면 아무도 넣지 않고 409 이며, 어느 줄이 왜 틀렸는지 미리 보기에 다시 나온다. 두 번 눌러도 한 번만 들어간다.
- **넣은 사람은 비밀번호가 없어 로그인할 수 없다**(`password_hash` 가 `auth.js` 의 `NO_PASSWORD`). 처음 비밀번호는 아래 `비밀번호를 잊었을 때` 의 번호로 본인이 정한다. 입사 준비의 할 일은 만들지 않는다.
- 올린 파일은 메모리에서만 읽는다. 줄 내용은 넣거나 그만두면 DB 트리거가 바로 지우고, 30분이 지난 것은 인사 담당이 이 화면을 열 때 지운다. 백업에도 넣지 않는다.
- 기록: `people.import`(몇 명인지만), `people.import_drop`. 인사 담당이 아닌 사람이 이 주소를 열거나 누르면 `denied` 로 남는다. 이름·아이디·파일 이름은 넣지 않는다.
- 한계: 30분이 지나도 인사 담당이 이 화면을 열지 않으면 줄 내용이 DB 에 남아 있다. 넣은 것을 한꺼번에 되돌리는 길이 없다. 사번·연락처·이미 쓴 연차는 옮기지 않는다. 첫날이 지난 사람은 넣자마자 재직 중이라, 로그인하지 못하는데도 결재자나 맡을 사람을 고르는 목록에 나오고, 지난 근무일이 근무 확인에 기록 없는 날로 나올 수 있다. 첫날의 연도를 옛날로 잘못 적어도(2024 를 1024 로) 틀린 줄이 되지 않는다.

## 비밀번호를 잊었을 때

인사 담당(`hr_manager`)은 새 비밀번호를 정해 주지 않고 **한 번만 쓰는 번호**를 준다(직원 상세의 `비밀번호 번호 주기`). 새 비밀번호는 본인이 `/password` 에서 적는다. 명단으로 옮겨 아직 비밀번호가 없는 사람의 첫 비밀번호도 이 길로 정한다.

- 재직 중인 사람에게만 주고, 자기 것은 스스로 못 준다. 본인인지 어떻게 확인했는지(`얼굴을 보고`, `알고 있던 번호로 전화해서`)를 골라야 한다. 앱이 확인한 것이 아니라 담당이 그렇게 적은 것이다.
- 번호는 15분, 한 번이다(DB 시계). 다섯 번 틀리거나 새 번호를 주면 버려진다. 만든 응답에서 한 번만 보이고 `password_resets` 에는 해시만 있으며, 쓰거나 버려지면 해시도 비운다. 화면의 `issue_key` 때문에 새로 고쳐도 새 번호가 생기지 않는다.
- 없는 아이디, 틀린 번호, 지난 번호, 다 쓴 번호는 모두 같은 말로 답한다. 새 비밀번호가 규칙에 안 맞는 것은 번호가 맞을 때만 알려 주고, 번호는 그대로 남는다. 견주는 동안 번호의 줄을 잠그므로 한꺼번에 보내도 다섯 번을 넘기지 못한다.
- 새 비밀번호의 규칙: 10자에서 100자, 아이디가 들어 있지 않을 것, `src/common-passwords.js` 에 없을 것. 새로 정할 때만 본다. 연습 계정의 `pass1234` 는 그대로 로그인된다.
- 정하면 같은 트랜잭션에서 그 사람의 로그인을 모두 끊는다. `내 비밀번호 바꾸기`(`/me/password`)는 지금 쓰는 로그인만 남긴다. 로그인도 세션을 만들기 전에 비밀번호가 그사이 바뀌지 않았는지 다시 본다.
- `/password` 에는 세션 CSRF 토큰이 없다. 대신 `Origin` 이나 `Sec-Fetch-Site` 가 와 있는데 다른 사이트면 403 이다.
- 기록: `password.code`(확인 방법), `password.reset`, `password.change`, `password.wrong`(살아 있는 번호를 틀림. 누구인지 모르므로 `actor_id` 는 비어 있다). 인사 담당이 아닌 사람의 시도와 자기 것을 주려 한 것은 `denied` 다. 번호와 비밀번호는 기록에도 서버 로그에도 없다.
- 한계: **번호를 준 담당이 본인보다 먼저 그 번호를 쓸 수 있다.** 앱은 막지 못하고 `password.code` 기록만 남는다. `password.reset` 의 `actor_id` 도 번호를 쓴 사람이 정말 본인인지는 말해 주지 않는다. 인사 담당이 한 사람뿐이면 그 사람은 번호를 받을 길이 없다. 아이디를 아는 사람이 일부러 다섯 번 틀려 남의 번호를 버리게 할 수 있다. 보내는 횟수를 막는 속도 제한이 없다. 비밀번호가 바뀌어도 본인에게 알리지 않는다. 지난 번호의 해시는 새 번호를 주거나 누가 그 번호를 써 볼 때까지 남는다. 프록시가 `Host` 를 바꿔 보내면 제대로 보낸 요청도 403 이 된다.

## 내 로그인과 잠깐 멈춤

`내 정보` 의 `내 로그인`(`/me/sessions`)에서 내가 로그인해 있는 곳을 보고 끊는다. 자기 것만 보인다. 담당도 남의 것은 못 본다.

- 브라우저와 운영체제는 `크롬 · 윈도우` 처럼 큰 이름만 `sessions.agent` 에 둔다(`src/user-agent.js`). 브라우저가 스스로 알려 준 이름이라 틀릴 수 있고 장소를 뜻하지 않는다. IP 주소는 저장하지 않는다(재직증명서 확인 화면에서 틀린 것만 하루 동안 둔다).
- 주소에는 따로 만든 번호(`sessions.id`)만 쓴다. 남의 번호는 404, 이미 끊긴 번호는 302 다. 끊긴 로그인은 줄이 없어 누구 것이었는지 모르므로, 없는 번호도 302 다.
- 끊으면 그 컴퓨터에서 다음에 무엇을 누를 때 로그인 화면이 나온다. 이미 떠 있는 화면과 이미 받은 파일은 거둘 수 없다.
- 로그인한 지 12시간, 또는 마지막으로 쓴 지 하루가 지나면 끊긴다(지금은 12시간이 먼저 온다). 마지막으로 쓴 때는 1분에 한 번까지만 고친다. 화면이 저절로 보내는 요청에는 `X-Background: 1` 을 붙이며, 쓴 것으로 치지 않는다.
- 같은 아이디로 첫 번째 틀린 때부터 10분 안에 5번 틀리면 5분 동안 그 아이디의 로그인을 받지 않는다(429). 맞는 비밀번호도 받지 않는다. 5번째 틀린 응답부터 429 다. 멈춘 동안의 시도는 시간을 늘리지 않는다. 맞게 로그인해도 그때까지 센 것은 지우지 않는다. 이미 로그인해 있는 사람은 계속 쓴다. 59편의 번호로 비밀번호를 새로 정하면 풀린다.
- 없는 아이디도 똑같이 세고 멈추며, 비밀번호 확인과 같은 계산을 한 번 한다. `login_pauses` 에는 아이디 대신 HMAC 만 있고, 열쇠는 `app_secrets` 에 앱이 한 번 만들어 둔다. 비어 있으면 새로 만든다.
- 시간과 횟수는 `src/auth.js` 위쪽의 `IDLE_MINUTES`, `WRONG_LIMIT`, `WRONG_WINDOW_MINUTES`, `PAUSE_MINUTES` 에 있다.
- 기록: `session.end`(몇 개인지만. 남의 번호를 끊으려 한 것은 `denied`), `login.pause`(누구인지 남기지 않는다). 멈춘 동안의 시도도 `login.fail` 로 남는다.
- 한계: **남이 일부러 틀려서 못 들어오게 만들 수 있다.** 5분 뒤 풀리지만, 풀릴 때마다 또 틀려서 되풀이하는 것은 이 규칙만으로 막지 못한다. **아이디 하나하나는 5번을 안 넘기며 이 사람 저 사람 넣어 보는 것도 막지 못한다.** DB 를 통째로 읽은 사람은 열쇠도 같이 얻으므로, 아이디를 넣어 보며 HMAC 을 맞춰 볼 수 있다. 번호를 차례로 넣어 보면 404 와 302 의 차이로 남의 로그인이 몇 개 있는지 짐작할 수 있다(누구인지는 모른다). 시간이 지나 끊긴 로그인은 목록에 안 나오지만 줄은 DB 에 남는다. 새 로그인이 생겨도 본인에게 알리지 않는다.

## 역할 살펴보기

`관리` 의 `역할 살펴보기`(`/admin/roles`)에 따로 준 역할(`user_roles`)을 모으고, 다시 볼 것을 앞에 둔다. 시스템 관리자가 거두거나, 까닭을 적고 계속 쓰게 한다.

- 살펴볼 것이 되는 때는 셋이다: 마지막으로 살펴본 때와 지금의 부서가 다르다(`moved`), 다시 볼 날이 오늘이거나 지났다(`due`), 퇴사했는데 역할이 남아 있다(`left`). 화면과 메뉴의 숫자가 `whyReview` 하나를 쓴다. 잘못된 권한이라는 뜻이 아니고, 저절로 거두지 않는다.
- `계속 쓰기` 는 까닭(200자까지)이 있어야 한다. 견줄 부서를 지금 부서로 고치고 90일(`REVIEW_DAYS`) 뒤에 다시 본다. 자기 역할은 스스로 계속 쓰기로 할 수 없다(403). 퇴사한 사람의 역할은 거두기만 된다(409).
- `거두기` 는 바로 되고, 그 사람이 다음에 누를 때부터 안 된다. 맡고 있던, 끝나지 않은 일은 옮기지 않는다. 자기 것도 거둘 수 있다.
- 재직 중인 마지막 시스템 관리자는 거둘 수 없다(409). 서로를 동시에 거두어도 한 명은 남는다. 화면의 퇴사 처리도 같은 자물쇠를 쓴다.
- 화면의 `rev` 가 지금과 다르면 409 다. `rev` 는 계속 쓰기로 할 때와 부서가 바뀔 때 오른다. 그래서 보고 있는 사이에 옮긴 것을 모르고 계속 쓰기로 정하지 못한다.
- 정한 것은 `role_reviews` 에 남고, 고치거나 지울 수 없다. 계속 쓰기로 한 까닭은 이 화면의 그 줄에 나온다.
- 기록: `role.revoke`, `role.keep`. `detail` 에는 역할만 있다. 관리자가 아닌 사람의 시도와 자기 것을 계속 쓰려 한 것은 `denied` 다.
- 한계: 이 기능을 넣기 전에 옮긴 것은 찾지 못한다. 역할을 새로 주는 화면이 없어 SQL 로 넣어야 하고(받은 때의 부서와 다시 볼 날은 DB 트리거가 채운다), 거둔 것을 되돌리는 화면도 없다. 마지막 한 명을 지키는 것은 시스템 관리자뿐이라, 하나뿐인 급여 담당이나 지급 승인자를 거두면 그 일을 할 사람이 없어진다. 관리자가 한 사람이면 그 사람의 역할은 날이 돼도 계속 쓰기로 정할 사람이 없어 살펴볼 것에 남는다. `scripts/offboard.js` 는 마지막 시스템 관리자의 퇴사를 막지 않는다. 다시 볼 날이 돼도 메뉴의 숫자 말고는 알리지 않는다.

## 인사 발령

인사 담당(`hr_manager`)이 내일부터 1년 안의 날짜로 부서·직급 이동을 미리 넣고(`/personnel`), 그날이 되면 소속과 부서장이 함께 바뀐다.

- **밤에 도는 작업이 없다.** 요청마다 사용자를 읽기 전에 날짜가 된 발령을 찾아 날짜 순서대로 반영한다(`src/personnel.js` 의 `applyDueOrders`). `npm run orders:apply` 로도 된다. 늦게 반영해도 소속 이력과 부서장 이력의 날짜는 발령 날짜다.
- 한 발령이 한 트랜잭션이고, 줄을 잠근 뒤 상태를 다시 본다. 두 요청이 동시에 와도 한 번만 반영된다. 안 되는 것은 그것만 `실패` 와 까닭으로 남고, 인사 담당의 메뉴에 건수가 나온다. 취소하거나 다시 시도한다. 연결이 끊긴 것처럼 잠깐의 DB 오류는 실패로 적지 않고 다음 요청이 다시 한다.
- 부서장이 다른 부서로 옮기면 후임(그 부서 사람이나 `비워 두기`)을 반드시 고른다. 직급만 바뀌면 부서장은 그대로다. 그사이 다른 사람이 부서장이 됐으면 후임이 그 사람을 밀어내지 않는다.
- 예정이 여럿이면 뒤의 발령은 앞의 발령 다음의 소속에서 이어진다. 나갔다 돌아오는 것을 미리 넣을 수 있다.
- 이미 올린 결재는 옮긴 사람에게 남고, 반영 뒤에 올린 문서는 후임에게 간다. 예정된 발령은 본인과 인사 담당에게만 직원 상세에 보인다. 이유와 후임은 본인에게도 보이지 않는다.
- 부서장인지를 보는 날짜와, 날짜를 주지 않은 이동·퇴사·부서장 변경의 오늘은 이 편부터 한국 날짜다. DB 의 시간대가 달라도 발령 날짜와 어긋나지 않는다.
- 기록: `personnel.create`, `personnel.cancel`, `personnel.retry`, `personnel.apply`, `personnel.fail`. 반영과 실패, 그때 함께 남는 `user.transfer`·`department.head_change` 는 `actor_id` 가 비어 있다. 이유는 넣지 않는다.
- 해 보기: 발령을 넣고 `npm run sample:order-today` 로 날짜를 오늘로 당긴 다음 아무 화면이나 연다. 한 사람에게 예정이 여럿이면 가장 가까운 것만 당긴다.
- 한계: 지난 날짜로 고치는 길이 없다. 인사 담당이 자기 발령도 넣을 수 있고, 다른 사람이 확인하는 단계가 없다. 발령이 반영되거나 실패해도 알림함에는 나오지 않는다. 옮겨도 역할(`user_roles`)은 그대로다. 관리 화면의 부서 이동은 예정된 발령과 후임을 보지 않는다. 실패한 발령은 내용을 고칠 수 없어, 까닭을 없애고 다시 시도하거나 취소하고 내일 이후로 다시 넣는다.

## 근무 확인

한 달 출퇴근 기록에서 물어볼 날만 골라(`/work-checks`), 본인이 답하고 부서장이 근거와 함께 결론을 적는다.

- **출퇴근 기록이 곧 근로시간은 아니다.** 앱은 확인할 것을 찾기만 한다. 늦게 찍혔다고 일했다고 정하지 않고, 신청하지 않았다고 빼지도 않는다. 저절로 끝나는 길이 없고, 수당은 말하지 않는다.
- 정한 근무 시각은 `src/work-rules.js`, 찾는 일은 `src/work-checks.js` 의 `findChecks({ days, rules })` 에 있다. 찾은 것은 저장하지 않는다. 출퇴근은 인정되는 값(승인된 정정이 있으면 그것)을 쓴다. 어제까지만, 입사일부터 퇴사 전날까지만 본다.
- 묻는 것: 출근이나 퇴근 하나만 없음, 둘 다 없음, 하루 휴가인데 기록 있음, 쉬는 날인데 기록 있음, 퇴근이 30분 이상 늦음. 쉬는 날과 하루 휴가에는 그 까닭 하나만 묻는다. 기록에 안 나타나는 것은 본인이 더한다(하루에 하나).
- 보는 사람은 본인, 지금 속한 부서의 부서장, 인사 담당, 결론을 적어야 하는 사람이다. 볼 수 없는 것은 404 이고 건수에도 없다. 답은 본인만 적는다.
- 결론은 부서장이, 부서장의 것은 인사 담당이, 인사 담당인 부서장의 것은 번호가 가장 작은 다른 부서의 부서장이 적는다(`canDecideWorkCheck`). 부서장이 비어 있으면 부서장의 것과 같은 길로 간다. 누구도 자기 것은 못 정한다.
- 답과 결론은 추가만 된다(DB 트리거). 가장 나중 결론이 쓰이고, 답이 없었으면 `답 없이 정함` 이 남는다. 찍힌 기록은 바뀌지 않는다.
- 기록: `work_check.answer`, `work_check.verdict`. 대상은 누구의 것인지이고, 적은 글과 날짜는 넣지 않는다. 거부된 시도도 남는다.
- 해 보기: `npm run sample:month`(지난달) 뒤에 `yoon` 으로 연다. 다른 달은 `npm run sample:month -- 2026-11`. 기록이나 휴가가 하나라도 있는 날은 건드리지 않는다.
- 한계: 자정을 넘긴 일은 적을 수 없다. 일찍 찍힌 출근, 늦은 출근, 이른 퇴근은 묻지 않는다. 반차인 날은 기록이 하나도 없어도, 오후 반차인데 18시까지 찍혀 있어도 묻지 않는다. 반차를 화면에서 신청하는 길은 아직 없다. 답이나 결론이 생겨도 알림함에는 나오지 않는다. 결론 뒤에 답이 더 와도 표시만 되고 메뉴 숫자는 늘지 않는다. 메뉴 숫자 때문에 화면을 열 때마다 두 달치 자기 기록을 다시 찾는다.

## 월 근무

확인이 끝난 기록으로 사람마다 날마다의 시간을 세고(`/work-months`), 인사 담당이 그달을 마감한다. 마감한 뒤에 고칠 일은 정정으로 옆에 붙인다.

- 정한 시간 안(`regular`), 정한 시간 밖(`extra`), 유급휴가(`leave`)를 **서로 더하지 않는다.** 정한 시간 밖은 `일한 시간이 있었다` 는 결론만 센다. 점심은 예정된 휴게라 빼고, 실제로 쉬었는지는 앱이 모른다. 이 숫자로 수당을 계산하지 않는다.
- 하루는 `src/work-months.js` 의 `countDay` 가 센다. 분마다 한 번만 세어 겹친 결론이 두 번 더해지지 않는다. 쉬는 날과 하루 휴가의 기록은 결론이 있어야 센다. 앱이 정하지 못하는 날은 근거에 `확인` 딱지가 붙는다.
- 보는 사람은 본인, 지금 속한 부서의 부서장, 인사 담당이다(`canReadWorkMonth`). 아니면 404 이고 목록에도 없다.
- 지난달까지만 마감한다. 결론 없는 확인거리나 처리되지 않은 출퇴근 정정·휴가 신청·휴가 취소가 하나라도 있으면 409 이고 남은 것을 보여 준다. 푸는 길은 없다.
- 마감한 달의 답과 결론은 DB 트리거가 막는다. 마감과 결론은 달마다의 잠금으로 차례를 선다. 마감 뒤에 승인된 정정과 휴가는 막지 않고 `마감 뒤에 달라진 것` 에 나온다.
- 정정은 인사 담당이 적고 자기 것은 못 적는다. 칸마다 하루 0~1,440분을 벗어나면 400. 마감본의 줄은 그대로다.
- 기록: `work_month.close`, `work_month.adjust`. 이유와 날짜는 넣지 않는다. 거부된 시도도 남는다.
- 해 보기: `npm run sample:month` 뒤에 `yoon` 으로 연다.
- 한계: 한 명만 남아도 모두 마감하지 못한다. 인사 담당이 한 명이면 그 사람의 마감본은 아무도 정정하지 못한다. 마감본에 없는 날(입사일을 나중에 고친 때 등)에는 정정을 붙일 수 없다. 마감 뒤에 회사 쉬는 날이나 입사일이 바뀐 것은 `마감 뒤에 달라진 것` 에 나오지 않는다. 쉬는 날에 `기록이 틀렸다` 로 정하면 0분이라, 일했다면 `일한 시간이 있었다` 로 정해야 한다.

## 월급 초안

**모두 학습용이다. 이 숫자로 월급을 주면 안 된다.** 마감한 달을 받아 사람마다 초안을 계산하고(`/payroll`), 줄마다 무엇에 무엇을 곱하고 무엇으로 나눴는지 보인다. 실제 보험 요율, 소득세, 최저임금, 연장·야간·휴일 수당은 계산하지 않는다.

- 보는 사람은 급여 담당(`payroll_manager`)과 급여 확정(`payroll_approver`)뿐이고, 적는 사람은 급여 담당뿐이다. 아니면 403. 시스템 관리자나 인사 담당이라는 이유로, 자기 것이라는 이유로 보지 못한다.
- 계산은 `src/pay-calc.js` 의 `calcPay` 가 한다. 저장하지 않고 볼 때마다 계산한다. 원 미만은 줄마다 한 번, `wonOf` 에서만 버린다. 공제 줄은 음수라 모든 줄을 더하면 공제를 뺀 금액이다.
- **없는 값을 0원으로 보지 않는다.** 그달에 맞는 급여 조건이나 요율, 마감본의 근무, 입사일이 없거나, 정한 시간 밖의 시간이 있는데 수당을 적지 않았거나, 총액이 0원보다 작으면 총액을 내지 않고 까닭을 보여 준다.
- 급여 조건(`/payroll/terms`)과 요율(`/payroll/rates`)은 시작하는 달이 있고, 그달이나 그보다 앞선 것 가운데 가장 나중 것이 쓰인다. 고치지 못하고 새 달로 더한다.
- 달 중간에 입사했거나 퇴사하면 `금액 × 재직한 날 ÷ 그달 날수`(달력 날짜). 결근은 보여 주기만 하고, 뺄지는 사람이 기타 줄로 적는다. 기타 줄은 공제 전의 총액에 들어가고 취소만 된다.
- 기록: `payroll.view`(목록과 급여 조건 화면은 몇 명의 것인지만), `payroll.terms`, `payroll.rates`, `payroll.extra`, `payroll.other`. 금액과 적은 글은 넣지 않는다. 거부된 시도도 남는다.
- 해 보기: `npm run sample:pay`(지난달. 16일에 입사한 서다인을 더하고 근무를 마감까지 한다) 뒤에 `choi` 로 연다. 다른 달은 `npm run sample:pay -- 2026-11`.
- 앞 편의 DB 를 이어 쓸 때는 `npm run db:migrate` 다음에 `npm run db:seed` 로 역할과 급여 조건, 요율을 넣는다.
- 한계: 급여 담당이 자기 급여 조건과 금액도 적을 수 있다(확인은 다음의 점검에서 한다). 시작하는 달을 지난달로 적으면 지난달의 초안이 바뀐다. 급여 조건이나 요율을 틀리게 적으면 같은 달로는 바로잡지 못한다. 수당을 적은 뒤 근무 정정으로 시간이 달라져도 적은 금액이 그대로 쓰인다. 마감 뒤에 승인된 휴가와 출퇴근 정정은 월 근무 화면에서만 보인다. 급여 담당은 퇴사한 사람의 직원 상세를 열지 못한다.

## 월급 확정 전 점검

초안을 급여 담당이 올리면(`/payroll/<달>/submit`) 급여 확정 담당이 **달라진 사람만** 보고(`/payroll/<달>/review`) 확정하거나 돌려보낸다. 확정은 송금이 아니다.

- 올리는 순간의 이름·부서·직급·사번과 줄·근거를 `pay_slips`, `pay_slip_lines` 에 저장한다. 그 뒤의 `/payroll` 은 저장한 것을 보여 주고, 수당과 기타 줄은 409 다. 돌려보내면 다시 초안이고, 다시 올리면 새 버전이다. 앞 버전은 점검 화면 아래에서 연다.
- **올린 사람은 확정하지 못한다.** 두 역할을 다 가졌어도 그렇다(DB 의 CHECK 도 막는다). 혼자 일하는 회사는 이 절차를 그대로 쓸 수 없다.
- 견주는 상대는 앞선 달 가운데 가장 가까운 확정본이고, 실수령액이 아니라 줄마다 견준다(`src/pay-compare.js` 의 `comparePay`). 까닭은 줄마다 찾고, 까닭을 못 찾은 줄이 하나라도 있으면 `까닭 모름` 도 붙어 맨 위로 간다. 총액을 따라 움직인 공제에는 까닭을 따로 붙이지 않는다.
- 달라진 사람을 모두 `봤음` 으로 누르기 전에는 확정되지 않는다. 누구도 자기 것은 누르지 못한다. 급여 확정 담당의 것은 급여 담당이 누른다. 보는 사이 앞 달이 새로 확정돼 견줄 상대가 바뀌면 그 전의 `봤음` 은 치지 않는다.
- 확정한 뒤 틀린 것은 그 사람의 화면에서 정정(`pay_corrections`)으로 붙인다. 다음 달 월급에는 들어가지 않는다. 처리한 날과 방법을 적기 전까지 어느 달의 `/payroll` 을 열어도 맨 위에 보인다.
- 기록: `payroll.submit`, `payroll.return`, `payroll.confirm`, `payroll.paid`, `payroll.correct`, `payroll.settle`. 금액과 적은 글은 넣지 않는다.
- 해 보기: `npm run sample:pay` 뒤에 `choi` 로 정유나의 수당을 적고 올린 다음 `yoon` 으로 점검한다. 견줄 앞 달 확정본도 같이 만들어진다(근무 마감이 없어 근무 시간은 `모름`).
- 한계: `봤음` 은 눌렀다는 것뿐이고 제대로 봤는지는 모른다. 지난달과 똑같이 틀린 금액은 나오지 않는다. 확정은 되돌릴 수 없고, 지급 확인도 한 번 적으면 고치지 못한다. 정정은 급여 담당이 혼자 적고 처리하며(자기 것도) 다른 사람이 확인하지 않는다. 올린 뒤에 근무 정정이나 새 급여 조건이 생겨도 알려 주지 않는다. 올라왔다거나 돌려보냈다는 알림이 없다.

## 월급 명세서

**학습용이다. 실제 임금명세서로 쓸 수 없다.** 확정한 달의 명세서를 본인에게 주고(`/payslips`), 로그인할 수 없는 사람에게도 전달됐는지 담당자가 챙긴다(`/payroll/<달>/delivery`).

- 내용은 확정본(`pay_slips`, `pay_slip_lines`)에서 그대로 나온다. 다시 계산하지 않는다. 정정은 아래에 따로 나오고 위의 금액에 들어 있지 않다.
- 급여 담당이 `명세서 제공` 을 누르면 지금 로그인할 수 있는 사람은 `제공`, 아니면 `다른 방법으로 전달해야 함` 이 된다. 두 번 눌러도 한 번이다. 전달과 실패는 `pay_slip_deliveries` 에 덧붙이고 가장 나중 줄이 지금 상태다. 앱은 메일을 보내지 않는다.
- **제공한 때와 처음 연 때는 다르다.** 본인이 처음 연 때는 `pay_slip_views` 에 한 번만 남는다. 안 열었다고 제공하지 않은 것도, 열었다고 확인한 것도 아니다.
- 본인은 제공된 자기 것만 본다. 남의 번호와 없는 번호, 아직 제공하지 않은 번호는 같은 404 다. 급여 담당과 급여 확정 담당은 까닭을 적어야 남의 것을 한 번 열고, 새로 고치면 또 적는다. 본인은 자기 명세서 아래에서 누가 언제 왜 열었는지 본다.
- 목록, 전달 화면, 까닭 적는 화면에는 금액이 없다. 인쇄하면 메뉴와 버튼, 담당자가 연 기록이 빠진다.
- 기록: `payslip.provide`, `payslip.open`(남이 연 것), `payslip.delivery`. 까닭과 메모, 금액은 넣지 않는다. 거부된 시도도 남는다.
- 해 보기: `npm run sample:pay`, `npm run sample:payslips` 뒤에 `choi` 로 `/payroll/<달>/delivery` 에서 제공하고 `lee` 로 연다. 한지민은 퇴사해서 챙길 것으로 남는다.
- 한계: 급여 담당과 급여 확정 담당은 `/payroll` 에서 까닭 없이 같은 금액을 본다. 제공한 뒤 열지 않고 퇴사한 사람은 전달 화면에 표시만 되고 챙길 것의 건수에는 들어가지 않는다. 제공한 뒤에 정정이 붙어도 본인에게 새로 알리지 않는다. 퇴사한 사람은 담당자가 연 기록을 볼 길이 없다. 전달은 담당자가 적은 것뿐이라 정말 받았는지는 앱이 모른다. 줄이나 정정이 아주 많으면 인쇄가 한 장을 넘는다.

## 품목·창고·거래처

사고파는 화면에서 고를 품목(`/items`)과 거래처(`/partners`)를 둔다. 보는 것은 직원 모두, 넣고 바꾸는 것은 재고 담당(`stock_admin`)만 한다(아니면 403).

- **거래가 있는 품목은 지울 수 없고(409) 사용 중지만 된다.** 마지막에 막는 것은 `stock_entries` 의 외래 키다. 거래가 없으면 지울 수 있다.
- 사용 중지한 품목은 새 거래의 고르는 칸(`selectableItems`)에서 빠지고, 직접 보내도 409 다. 목록과 지난 기록에는 남고, 다시 쓸 수 있다.
- 거래가 있으면 코드와 단위는 바꿀 수 없다(409, DB 트리거). 이름은 바꿀 수 있고, 기록에는 그때 이름(`item_name`)이 남는다.
- **지금 수량은 저장하지 않는다.** 언제나 `stock_entries` 의 합이다. 이 표는 추가만 한다(DB 트리거).
- 처음 재고(`/items/opening`)는 품목·창고마다 한 번이다. 부분 UNIQUE 가 막으므로 동시에 와도 하나만 들어간다. 넣은 뒤에는 고칠 수 없다.
- 기록: `item.*`, `partner.*` 의 `create` `update` `stop` `resume` `delete` 와 `stock.opening`. 번호와 바뀐 칸 이름만 남긴다. 403 은 `denied` 로 남는다.
- 앞 편의 DB 를 이어 쓸 때는 `npm run db:migrate` 다음에 `npm run db:seed` 로 역할과 처음 자료를 넣는다.
- 거래처의 거래는 주문과 발주, 받을 돈, 입금이다. 주문이 있는 거래처는 취소한 것뿐이어도 지울 수 없다(409). 품목은 재고 기록이나 주문, 발주, 재고 조사의 줄, 원가나 판매가가 있으면 거래가 있는 것이다.
- 한계: 재고가 남은 품목도 알림 없이 사용 중지된다. 이름을 전혀 다른 물건으로 바꾸는 것은 막지 않는다. 창고를 더하는 화면과 쪽 나누기가 없다.

## 재고 기록

들어오고 나갈 때마다 한 줄씩 적고, 지금 수량은 그 줄을 더해서 보여 준다(`/stock`). 숫자를 누르면 언제 누가 왜 넣고 뺐는지와 그 줄까지의 남은 수량이 나온다. 보는 것은 직원 모두, 적는 것은 재고 담당만 한다(아니면 403).

- `stock_entries` 에 쓰는 일은 `src/stock.js` 에만 있다. 쓰기 전에 품목 줄을 `FOR UPDATE` 로 잠그고 모든 날짜의 남은 수량을 다시 세므로, 동시에 빼도 0 아래로 내려가지 않는다(409).
- 지난 날짜로도 적을 수 있다. 그날 이후 어느 날에도 0 아래가 되지 않을 때만 받는다. 앞으로 올 날은 400.
- 잘못 적은 줄은 고치지 않는다. 되돌리면 **원래 줄과 같은 날짜로** 반대 줄이 하나 생기고 서로를 가리킨다. 한 줄은 한 번만 되돌린다. 되돌리는 줄과 처음 재고는 되돌릴 수 없다(409).
- 부호, 이유, 되돌리는 줄의 짝은 DB(CHECK, UNIQUE, 트리거)도 지킨다. 0 아래인지는 DB 가 보지 않는다.
- 사용 중지한 품목은 들어옴만 막는다. 남은 것을 빼는 것과 되돌리기는 된다.
- 부족 기준(`items.low_at`)은 품목 화면에서 정한다. 모든 창고를 합한 수량이 기준 이하이면 `부족` 이 붙는다.
- 기록: `stock.in`, `stock.out`, `stock.reverse`. 이유는 남기지 않는다.
- 앞 편의 DB 를 이어 쓸 때는 `npm run db:migrate` 다음에 `npm run db:seed` 로 들어옴·나감의 처음 자료를 넣는다.
- 한계: 같은 내용을 두 번 보내면 두 줄이 된다. 창고 사이를 옮기려면 나감과 들어옴을 따로 적어야 한다. 부족은 목록에만 보이고 알림은 가지 않는다. 기록이 쌓이면 목록과 적기가 느려진다(쪽 나누기도 없다). DB 에 직접 넣으면 0 아래가 될 수 있다.

## 견적과 차수

견적을 고쳐서 다시 보내도 먼저 보낸 것이 남는다(`/quotes`). 견적 하나에 번호 하나(`QT-연도-0001`), 그 안에 1차, 2차…가 있다. **보낸 차수는 굳고, 고치면 다음 차수가 된다.**

**앱은 견적을 보내지 않는다.** 인쇄용 화면을 사람이 직접 보내고, `보낸 것으로 기록` 에 보낸 날을 적는다. **견적이 법적으로 어떤 뜻인지(언제까지 지켜야 하는지, 계약이 되는지)는 이 앱이 정하지 않는다.** 회사의 담당자나 전문가에게 확인한다.

- 보는 것은 영업팀과 경영지원팀, 만들고 고치고 보내는 것은 영업팀이다. 다른 부서는 모두 404, 경영지원팀이 고치려 하면 403.
- 금액은 `src/quote-calc.js` 의 `quoteTotals` 로만 센다: 할인한 단가(원 아래 버림) → 줄 금액 → 공급가 → 세금 10%(원 아래 버림) → 합계. 화면과 인쇄는 저장된 그 값을 그린다. 품목은 모두 세금이 붙는 것으로 친다(연습용).
- 상태는 차수마다 `draft` → (`asking` → `approved` →) `sent` → `replaced`. `고쳐서 다시` 는 보낸 차수를 옮겨 다음 차수를 만들고, 그것을 **보낼 때까지는** 앞의 차수가 지금 견적이다. 보내기 전인 차수는 견적마다 하나뿐이다(부분 UNIQUE).
- 할인이 `DISCOUNT_FREE`(10%)를 넘으면 영업팀 부서장이 확인해야 보낼 수 있다(아니면 409). 보내는 때의 숫자로 다시 본다. 자기가 만든 견적과 자기가 마지막으로 고친 차수(`written_by`)는 스스로 확인할 수 없다(403). 고치면 확인은 없어진다.
- 보낸 차수의 이름, 단위, 단가, 할인, 금액은 DB 트리거가 굳힌다. 적는 중에는 품목과 거래처의 지금 이름이 보이고, 확인을 요청하거나 보낼 때 그 이름으로 굳는다.
- 유효 날짜가 지났는지는 저장하지 않고 볼 때 센다. 보낸 날은 그 차수를 만든 날부터 오늘까지이고, 유효 날짜보다 뒤일 수 없다.
- 견적이 있는 품목은 코드와 단위를 바꿀 수 없고, 품목도 거래처도 지울 수 없다(409).
- 기록: `quote.create` `quote.edit` `quote.ask` `quote.approve` `quote.back` `quote.send` `quote.revise`. 견적 번호와 차수만 남기고 금액, 할인, 까닭은 남기지 않는다. 다른 부서의 거부된 저장은 `quote.write` 로 남는다.
- 앞 편의 DB 를 이어 쓸 때는 `npm run db:migrate` 만 하면 된다. 새로 넣는 처음 자료는 없다.
- 한계: 영업팀 부서장이 만든 견적은 확인할 다른 사람이 없어 할인 10% 를 넘겨 보낼 수 없다. 확인을 요청해도 부서장에게 알림이 가지 않는다. 실제로 보냈는지, 보낸 파일이 이 차수인지는 앱이 모른다. 보낸 것으로 잘못 기록해도 되돌릴 수 없고 다음 차수로만 바로잡는다. 적는 중인 차수를 지우거나 그만둘 수 없다. 돌려보낸 까닭은 마지막 것만 남는다. 목록에 찾기와 쪽 나누기가 없다.

## 견적 그대로 주문

거래처가 고른 견적의 차수 하나를 **전부 그대로** 주문으로 만든다(견적 화면의 `주문 만들기`). 거래처가 누르는 것이 아니라 직원이 듣고 적는다. 값은 다시 치지 않는다.

- 만드는 것은 영업팀이다. 경영지원팀은 403, 견적을 못 보는 사람은 404.
- `sent` 이고 주문을 적는 오늘이 유효 날짜를 넘지 않은 차수만 된다(`src/quotes.js` 의 `canOrder`. 아니면 409). 유효 날짜 당일은 된다. 법으로 어떤지가 아니라 이 회사가 다시 확인하기로 한 규칙이다.
- 거래처·품목·수량·**할인한 단가**는 견적의 것, 주문 날짜는 오늘이다. 견적에 적은 할인 전 단가가 지금 판매가와 다르면 `지금 가격표와 다릅니다` 라고 알리기만 한다. 합계가 견적의 공급가와 다르거나, 사용 중지한 거래처·품목이 있으면 만들지 않는다(409).
- 거래처가 고른 날(보낸 날부터 오늘까지), 어떻게 알았는지, 메모(200자까지)를 주문에 남긴다(`sales_orders` 의 `agreed_*`). 한번 적으면 바꾸지 못한다(DB 트리거).
- 한 차수로 살아 있는 주문은 하나다(부분 UNIQUE). 두 번 누르거나 둘이 동시에 눌러도 모두 그 주문으로 간다. 취소하면 다시 옮길 수 있다.
- 살아 있는 주문이 있으면 `고쳐서 다시` 도, 적던 다음 차수를 보내는 것도 안 된다(409). 세 가지 일 모두 견적 줄(`quotes`)을 먼저 잠근다.
- 재고, 판매, 받을 돈은 그대로다. 출하와 판매 기록이 한다.
- 기록: `order.create` 에 `quote_version_id` 를 더한다. 메모와 금액은 남기지 않는다.
- 앞 편의 DB 를 이어 쓸 때는 `npm run db:migrate` 만 하면 된다.
- 한계: 이미 출하한 주문은 취소할 수 없으므로 그 견적은 더 고칠 수 없고 새 견적을 만들어야 한다. 거래처가 유효 날짜 안에 골랐어도 늦게 적으면 막힌다. 잘못 적은 고른 날·방법·메모는 주문을 취소하고 다시 만들어야 바로잡힌다. 둘이 동시에 만들면 늦은 사람이 적은 메모는 남지 않는다. 정말 거래처가 골랐는지는 앱이 모른다.

## 주문과 출하

거래처 주문을 받고(`/orders`), 있는 만큼 먼저 보내고, 남은 수량을 이어서 보낸다. **재고는 출하를 확정하는 순간에만 줄어든다.** 주문을 받았다고 미리 잡아 두지 않으므로, 먼저 보내는 주문이 재고를 가져간다.

- 보는 것은 직원 모두, 주문 넣기·나머지 마무리·취소는 영업팀, 출하 확정은 재고 담당(`stock_admin`)이다(아니면 403). 단가와 금액은 영업팀과 경영지원팀에게만 보인다.
- 단가의 처음 값은 거래처에 약속한 값, 없으면 가격표의 지금 판매가다(아래 `거래처에 약속한 값`). 브라우저 스크립트를 쓰지 않으므로, 거래처와 품목을 고르고 `지금 판매가 넣기` 를 누르면 서버가 빈 단가 칸을 채워 돌려준다. 고칠 수 있다.
- 남은 수량은 저장하지 않는다. 주문 수량에서 보낸 수량(DB 함수 `shipped_qty`. 취소된 출하는 뺀다)을 뺀 값이다. 남은 것보다, 고른 창고에 있는 것보다 많이 보낼 수 없다(409). 한 품목이라도 모자라면 그 출하 전체가 나가지 않는다.
- 다 보내면 `완료` 가 된다. 일부만 보내고 끝내면 `나머지 마무리`, 하나도 안 보냈으면(출하가 모두 취소된 것도) `취소` 이고 둘 다 이유가 있어야 한다. 끝난 주문은 다시 열지 않는다. 출하를 취소해 남은 수량이 생긴 `완료` 주문만 `진행 중` 으로 돌아간다.
- 주문 줄과 확정한 출하는 바뀌지 않는다(DB 트리거). 주문보다 많이 나가지 않는지, 출하 줄과 재고 줄의 짝이 맞는지도 DB 가 한 번 더 본다.
- 잠그는 순서는 주문 줄 → 출하 줄 → 품목 줄(번호순)이다. 같은 화면에서 두 번 누르면 `submit_key` 로 하나만 저장한다. 같은 키로 다른 내용이 오면 409 로 알린다.
- 주문 번호는 `SO-연도-0001`, 연도는 주문 날짜의 것이다. 연도마다 카운터 줄(`sales_order_counters`)로 세어 빈 번호가 없다.
- 견적에서 만든 주문은 어느 견적의 몇 차인지와 거래처가 고른 날이 주문 화면에 보인다. 견적 링크와 메모는 견적을 볼 수 있는 사람에게만 보인다.
- 기록: `order.create`, `order.close`, `order.cancel`, `shipment.confirm`. 거래처 이름·단가·이유는 남기지 않는다.
- 앞 편의 DB 를 이어 쓸 때는 `npm run db:migrate` 다음에 `npm run db:seed` 로 처음 주문을 넣는다.
- 한계: 출하 한 건은 창고 하나에서만 나간다. 주문 하나에 품목은 다섯 줄까지다. 영업팀·경영지원팀은 부서 이름으로 가리므로 부서 이름을 바꾸면 `src/policy.js` 도 바꿔야 한다. 목록에 쪽 나누기와 찾기가 없다.

## 출하 취소와 반품

지난 기록은 고치지 않고 반대 기록을 더한다. **출하 취소**는 물건이 실제로는 나가지 않았을 때(주문 화면의 출하 기록), **반품**은 나갔다가 돌아왔을 때(`/shipments/<번호>/return`, 목록은 `/returns`)다. 보는 것은 직원 모두, 하는 것은 재고 담당이다(아니면 403).

- 출하 취소는 출하 전체만, 보낸 날부터 3일 안에 한다. 재고는 같은 창고에 **보낸 날 날짜로**(보낸 달을 마감했으면 오늘 날짜로) 돌아오고 주문의 남은 수량이 는다. 반품이 하나라도 있으면 못 한다(409).
- 반품은 보낸 날부터 14일째까지 돌아온 것을, 보낸 수량에서 이미 반품한 수량을 뺀 만큼까지 받는다. 기한은 적는 날이 아니라 돌아온 날로 센다. 남은 수량은 늘지 않는다.
- **돌아온 물건은 `검수 대기` 이고 재고가 아니다.** 재고 화면에도 수량과 따로 보인다. 살펴보고 `재고로` 정한 수량만 그날 날짜로 보낸 창고에 더한다. 한 줄에 한 번만 정하고, 폐기가 있으면 메모가 있어야 한다.
- 판매로 적은 출하면 오늘 날짜의 반대 판매(음수)가 같은 트랜잭션에서 생긴다. 판매보다 반품이 먼저면 판매로 적을 때 생긴다. 지난달 판매는 바뀌지 않는다.
- 기한은 `src/return-rules.js` 만 판단한다. 수량, 취소와 반품이 같이 있지 않은 것, 재고 줄과 반대 판매의 짝은 DB 의 트리거도 본다.
- 잠그는 순서는 주문 줄 → 출하 줄 → 품목 줄이다. 판매로 적는 것도 주문 줄부터 잠근다.
- 기록: `shipment.cancel`, `return.receive`, `return.check`. 이유와 메모는 남기지 않는다.
- 앞 편의 DB 를 이어 쓸 때는 `npm run db:migrate` 만 하면 된다. 새로 넣는 처음 자료는 없다.
- **돈을 돌려주는 일은 다루지 않는다.** 3일과 14일은 지어낸 규칙이다. 소비자에게 판 것의 반품 기간은 법으로 정한 것이 있을 수 있으니 담당자에게 확인한다.
- 한계: 잘못한 출하 취소·반품·검수를 되돌리는 기능이 없다. 돌아온 날은 적는 사람의 말을 믿는다. 돌아온 물건을 보낸 창고가 아닌 곳에 넣을 수 없다. 기한은 DB 가 보지 않는다. 오래된 검수 대기를 알리지 않고, 목록에 쪽 나누기가 없다.

## 판매 기록

확정한 출하를 판매로 적는다(`/sales`). **값은 출하 줄과 주문의 단가에서만 온다.** 품목·수량·단가를 손으로 적는 칸은 없다. 아직 적지 않은 출하는 화면 위쪽 목록과 메뉴의 숫자에 남는다.

- 보는 것은 영업팀과 경영지원팀, 적는 것은 경영지원팀이다(아니면 403).
- 출하 하나에 판매 하나다(DB 의 부분 UNIQUE). 출하 취소와 반품은 원래 판매와 서로 이어진 음수 줄로 따로 들어간다. 취소된 출하는 판매로 적을 수 없다(409). 여러 개를 골라도 출하마다 한 줄씩 생기고, 하나라도 이미 적혀 있으면 하나도 만들지 않고 어느 것인지 알린다(409).
- 판매 날짜는 보낸 날이다. 늦게 적어도 보낸 달의 합계에 들어가므로, 마감하기 전에는 이미 본 지난달 합계가 바뀔 수 있다. 재고는 줄이지 않는다.
- 판매와 그 줄은 추가만 한다(DB 트리거). 줄의 금액이 수량 × 단가인지, 판매가 출하·주문의 값과 같은지, 합이 맞는지도 DB 가 한 번 더 본다.
- 안 적은 출하는 `unrecordedShipments` 한 곳에서 센다. 잠그는 순서는 주문 줄 → 출하 줄(각각 번호순)이다.
- 기록: `sale.record`. `detail` 에는 출하 번호만 남긴다. 적으려다 거부된 것은 `denied` 로 남고, 화면을 보려다 거부된 것은 남기지 않는다.
- 앞 편의 DB 를 이어 쓸 때는 `npm run db:migrate` 다음에 `npm run db:seed` 로 처음 출하를 넣는다. 이미 보낸 것이 있거나 재고가 모자라면 넣지 않는다.
- **여기의 판매는 회사 안에서 세는 숫자다.** 회계의 매출을 언제 잡는지, 세금계산서를 언제 끊는지는 회계 담당자에게 확인해야 한다.
- 한계: 보낸 사람과 적는 사람이 같은 것은 막지 않는다(재고 담당도 경영지원팀이면 적을 수 있다). 오래 안 적은 출하가 있어도 알림은 가지 않는다. 두 목록에 쪽 나누기가 없다.

## 발주와 입고

거래처에 시킨 물건을 온 만큼만 받아 적고, 덜 온 수량을 끝까지 따라간다(`/purchases`). **재고는 입고를 확정할 때만 늘어난다.**

- 발주는 결재(`PO_REQ`)의 마지막 승인이 끝날 때 같은 트랜잭션에서 생긴다. 품목·거래처·수량은 올릴 때(400)와 마지막 승인 때(409) 모두 본다. 품목 이름·단위·거래처 이름은 승인하는 순간의 것이다.
- 올릴 때 찾은 품목과 거래처의 번호를 `purchase_requests` 에 적어 둔다. 결재 중에 이름이 바뀌어도 같은 것으로 발주된다.
- 보는 것과 올리는 것은 직원 모두, 입고·입고 취소·나머지 마무리는 재고 담당이다(아니면 403). 단가와 금액은 원가라서 원가 담당에게만 보인다(`canSeeCost`). 결재 문서에서는 올린 사람과 결재선의 사람도 보고, 참조자는 못 본다(`canSeeDocCost`). 결재 문서 링크는 그 문서를 읽을 수 있는 사람에게만 있다.
- 받은 수량은 저장하지 않고 DB 함수 `received_qty` 로 센다(취소한 입고는 뺀다). 남은 수량보다 많이 적을 수 없다(409). 상해서 돌려보낸 수량은 따로 적고, 재고에도 받은 수량에도 넣지 않는다.
- 다 받으면 `완료`, 더 안 오면 `나머지 마무리`(이유 필수, 다시 열 수 없다)다.
- 공급처의 명세서에 넣은 입고는 취소할 수 없다(409).
- 입고 취소는 입고 전체만, 받은 날부터 3일 안에(`src/return-rules.js`) 한다. 재고는 **받은 날 날짜로**(받은 달을 마감했으면 오늘 날짜로) 빠지고, 어느 날이든 0 아래가 되면 못 한다(409). `완료` 였던 발주는 `진행 중` 으로 돌아가고, 마무리한 발주는 그대로 끝이다.
- 잠그는 순서는 발주 줄 → 품목 줄이다. 받은 합이 발주를 넘지 않는 것, 입고와 재고 줄의 짝, 추가만 하는 것은 DB 의 트리거도 본다. 3일은 DB 가 보지 않는다.
- 발주 번호는 `PO-연도-0001`, 연도는 발주 날짜(마지막 승인을 한 날)의 것이다. 결재 문서의 번호(`PO_REQ-연도-0001`)와 다르다.
- 기록: `purchase.create`, `receipt.confirm`, `receipt.cancel`, `purchase.close`. 이름·단가·이유는 남기지 않는다.
- 앞 편의 DB 를 이어 쓸 때는 `npm run db:migrate` 다음에 `npm run db:seed` 로 양식과 처음 발주를 넣는다.
- 한계: 승인된 발주의 수량·단가는 고칠 수 없다. 경영지원팀 부서장은 결재선이 비어 발주를 올릴 수 없다. 올린 사람과 받는 사람이 같은 것은 막지 않는다. 받은 날은 적는 사람의 말을 믿는다. 품목 코드와 거래처 이름을 손으로 적는다. 오래 안 온 발주를 알리지 않고, 목록에 쪽 나누기와 찾기가 없다. 물건값을 내는 일은 아래 줄 돈과 지급에서 다룬다.

## 다시 주문할 것

지금 재고만 보면 이미 주문해 둔 것을 또 주문한다. **지금 재고에 오는 중인 수량을 더하고도 부족 기준 이하인 것**만 다시 주문할 것으로 보인다(`/reorder`).

- 부족 기준은 재고의 것(`items.low_at`)이다. 모든 창고의 합이 기준 이하인 품목만 나온다. 기준이 없거나 사용 중지한 품목은 나오지 않는다.
- 오는 중은 `진행 중` 인 발주의 안 온 수량이다. 언제 주문했든 모두 더한다. 세는 것은 `src/reorder.js` 의 `countIncoming`, 나누는 것은 `reorderState` 하나다. 화면과 메뉴의 숫자가 같이 쓰고, 재고 화면의 `오는 중` 도 `countIncoming` 으로 센다.
- `다시 주문할 것` 은 더해도 기준 이하, `기다리면 되는 것` 은 더하면 기준을 넘는 것이다. 발주 번호, 며칠 전에 주문했는지, 안 온 수량이 보인다.
- 채울 수량(`items.fill_to`)은 품목 화면에서 정한다. 주문할 수량 = 채울 수량 − (지금 재고 + 오는 중). 부족 기준보다 커야 하고 부족 기준 없이는 적을 수 없다(400, DB CHECK). 비워 두면 `수량은 직접 정하세요` 다.
- 품목 화면을 연 뒤 다른 사람이 부족 기준이나 채울 수량을 바꿨으면 저장은 409 다.
- 결재 중인 발주 요청은 더하지 않고 건수와 수량만 보인다. 반려될 수 있어서다.
- 저절로 주문하지 않는다. `발주 요청 쓰기` 는 품목과 수량을 채운 쓰기 화면(`?item=<번호>&qty=<수량>`)을 열 뿐이다. 하나라도 틀리면 두 칸 모두 빈칸이다. 발주 하나는 100,000까지라 넘으면 그만큼만 채운다.
- 재고 담당과 경영지원팀만 본다. 다른 사람에게는 없는 주소와 같은 404 다. 매입 단가는 원가 담당에게도 보이지 않는다.
- 기록: 채울 수량을 바꾼 것은 `item.update` 의 바뀐 칸 이름으로 남는다. 보기만 하는 화면은 기록하지 않는다.
- 앞 편의 DB 를 이어 쓸 때는 `npm run db:migrate` 만 하면 된다.
- 해 보기: `npm run sample:reorder` 뒤에 `moon` 으로 `다시 주문할 것` 을 연다. 연습용 셋 가운데 테이프만 다시 주문할 것이고, 토너와 종이컵은 기다리면 되는 것이다.
- 한계: 오래전에 주문하고 잊은 발주도 오는 중으로 믿는다. 결재 중인 요청이 있어도 단추는 그대로 있어 두 번 올릴 수 있다. 창고마다의 부족은 보지 않고, 받은 주문 때문에 곧 나갈 수량도 빼지 않는다. 알림은 가지 않는다.

## 세트 만들기

세트를 만들 때 낱개를 꺼내 쓰고도 재고에서 빼지 않으면, 있는 줄 알았던 낱개가 없다. 한 세트에 무엇이 몇 개 드는지 한 번 적어 두고, **세트를 만들면 낱개 재고가 같이 준다**(`/bundles`). 보는 것은 직원 모두, 구성을 정하고 만들고 푸는 것은 재고 담당만 한다(아니면 403).

- 세트도 품목 하나다. 주문, 출하, 반품은 다른 품목과 똑같다. 구성은 2~10가지, 한 세트에 1~1,000개다. 세트 안의 세트, 자기 자신, 사용 중지한 품목은 400 이다.
- 구성은 한 번에 정하고 바꾸지 않는다(DB 트리거. `INSERT` 문장 하나로 모두 들어온 것만 받는다). 속이 달라지면 새 품목으로 새 세트를 만든다.
- 몇 세트까지인지는 `src/bundles.js` 의 `makeable` 하나로 센다. 화면과 저장이 같이 쓴다. 창고마다 따로다. 사용 중지한 것이 있으면 재고가 있어도 화면에는 0 이다.
- 만들면 구성품마다 나감 한 줄, 세트의 들어옴 한 줄이 한 트랜잭션에서 생긴다. 하나라도 모자라면 아무것도 적지 않고 모자란 것을 모두 알린다(409). 지난 날짜면 그날 이후 어느 날에도 0 아래가 되지 않을 때만 받는다(재고 기록과 같다).
- 푸는 것은 묶음 전체만, 오늘 날짜로 한다. 그 창고에 세트가 모자라면 409. 사용 중지한 품목이 있어도 풀 수 있다. 같은 창고의 세트는 서로 구별하지 않으므로, 이 묶음의 세트가 나갔어도 다른 묶음의 것이 남아 있으면 풀린다.
- 세트로 생긴 줄은 재고 화면에서 따로 되돌릴 수 없다(409). 만든 것과 재고 줄이 맞는지는 DB 트리거도 트랜잭션이 끝날 때 본다.
- **세트의 원가는 낱개를 더해 셈하지 않는다.** 그날의 품목 원가를 쓰고, 없으면 `원가 모름` 이다. 풀면 낱개는 나갈 때의 원가로 돌아온다.
- 번호(`B-2027-0001`)의 연도는 적은 날짜의 것이다. 같은 화면에서 두 번 눌러도 한 번만 만든다.
- 기록: `bundle.create`, `bundle.build`(품목 번호와 세트 수), `bundle.undo`. 이름과 까닭은 남기지 않는다. 거부된 저장은 `denied` 로 남는다.
- 앞 편의 DB 를 이어 쓸 때는 `npm run db:migrate` 만 하면 된다.
- 해 보기: `npm run sample:bundles` 뒤에 `lee` 로 `세트` 를 연다. 새해 선물세트는 고급 볼펜 때문에 17세트까지다. `moon` 으로 만든다.
- 한계: 있는 낱개를 모두 써서 만들 수 있다. 낱개로 받은 주문에 나갈 수량은 빼지 않는다. 같은 낱개를 쓰는 세트끼리는 저마다 센 수라, 둘 다 그만큼 만들 수는 없다. 잘못 정한 구성은 고칠 수 없어 새 품목으로 다시 만들어야 한다. 만든 기록에 쪽 나누기가 없다. 세트의 원가를 안 적으면 그 판매는 판매차익에서 빠진다.

## 만료일이 빠른 것부터

만료일이 있는 품목은 **늦게 들어왔어도 먼저 만료되는 것부터** 나간다(`/expiry`). 품목 고치기에서 `만료일을 챙김` 을 켠 것만 그렇고, 나머지는 먼저 들어온 것부터 그대로다. 묶음의 수량과 만료일은 직원 모두 보고, 켜고 끄고 적는 것은 재고 담당만 한다.

- 남은 재고가 있으면 끌 수 없다(409). 켜기 전에 들어온 묶음은 만료일을 모르는 것이 되어 출하에서 빠진다. 세트와 그 구성품은 켤 수 없고, 켠 품목은 세트에 넣을 수 없다(400).
- 만료일은 처음 들어온 묶음에 하나다(`lot_expiry`). 입고할 때 꼭 적고(400), 들어옴·처음 재고는 `곧 만료` 화면에서 한 번 적는다. 고칠 수 없다(409, DB 트리거). 이미 지난 날짜도 적을 수 있다.
- 차례는 만료일이 이른 것, 같으면 들어온 날, 같으면 묶음 번호다(DB 함수 `lots_left`). 되돌아온 묶음은 처음 묶음의 만료일을 따른다. 나중에 적어도 같다.
- 출하는 만료일이 있고 출하 날짜에 지나지 않은 것만 쓴다(`lots_shippable`). 당일까지다. 며칠 남아야 하는지는 `ship_days_left()` 한 곳에 있다(지금은 0). 모자라면 모르는 것과 지난 것의 수량을 따로 알리고 아무것도 적지 않는다(409).
- 버림, 재고 조사, 정정은 지난 것부터 빠지고 모르는 것이 맨 뒤다. 들어옴 되돌리기와 입고 취소는 그 묶음에서 먼저 뺀다.
- 이미 나간 기록의 묶음은 바뀌지 않고, 원가는 나간 묶음의 것이다. 주문 화면의 출하 기록에 나간 묶음의 만료일과 수량이 나온다.
- **써도 되는지, 먹어도 되는지는 앱이 정하지 않는다.** 상자에 적힌 날짜를 사람이 보고 적는다.
- 기록: `lot.expiry`(품목 번호). 날짜는 남기지 않는다. 거부된 저장은 `denied` 로 남는다.
- 앞 편의 DB 를 이어 쓸 때는 `npm run db:migrate` 만 하면 된다.
- 해 보기: `npm run sample:expiry` 뒤에 `moon` 으로 가람문구의 커피 믹스 주문을 연다. 5일 뒤 만료되는 10상자가 60일 뒤 만료되는 20상자보다 먼저다.
- 한계: 잘못 적은 만료일의 묶음을 나감으로 빼려 해도, 만료일이 더 이른 묶음이 있으면 그것부터 빠진다(들어옴 되돌리기나 입고 취소를 쓴다). 재고가 0 이면 검수를 기다리는 반품이 있어도 끌 수 있고, 그 뒤에 돌아온 것은 만료일을 보지 않고 나간다. 창고에서 실제로 집은 상자가 화면의 묶음과 같은지는 모른다. 창고를 옮기면 만료일을 다시 적어야 한다. 알림은 가지 않는다.

## 재고 조사

창고에서 직접 센 수량을 적으면 화면의 수량과 다른 것을 골라내고, 다른 사람이 승인한 다음에 **차이만큼** 재고에 반영한다(`/counts`). 재고 담당과 재고 조사 승인자만 본다(아니면 403).

- 한 창고에 끝나지 않은 조사는 하나다(부분 UNIQUE, 409). 상태는 `세는 중` → `승인 요청` → `승인됨` 이고, 반려하면 `세는 중` 으로 돌아간다. `그만하기` 는 세는 중에만 된다.
- 들어가는 품목은 그 창고에 재고 기록이 한 번이라도 있는 것이다(사용 중지한 것도). 나머지는 `품목 더하기` 로 넣는다.
- 안 센 줄에는 화면 수량을 보여 주지 않고, 이 표에도 적어 두지 않는다. 줄을 적는 순간에 세어 `book_qty` 에 남긴다. 다시 적으면 그 순간의 것으로 바뀐다.
- 승인하면 `센 수량 - book_qty` 가 승인한 날의 줄(`count`)로 들어간다. 센 뒤에 나간 물건은 되살아나지 않는다. 안 센 품목과 차이가 0 인 품목에는 줄이 없다.
- 한 품목이라도 0 아래가 되면 승인 전체가 막히고(409) 그 품목을 모두 알려 준다.
- 승인과 반려는 재고 조사 승인자만 한다. 자기가 시작했거나 한 줄이라도 센 조사는 못 한다(403).
- 반려해도 적은 줄은 남는다. 다시 센 것만 고쳐 적는다.
- 잠그는 순서는 조사 → 품목 번호 순서다. 상태가 바뀌는 길, 세는 중이 아닌 조사의 줄이 바뀌지 않는 것, 자기 조사를 승인하지 않는 것, 차이와 재고 줄의 짝은 DB 도 본다. 0 아래인지는 DB 가 보지 않는다.
- 기록: `count.start`, `count.submit`, `count.approve`, `count.reject`, `count.cancel`. 이유는 남기지 않고, 줄을 적은 것도 기록하지 않는다. 거부된 시도는 `count.read`(보기)와 `count.write`(줄 적기)로도 남는다.
- 앞 편의 DB 를 이어 쓸 때는 `npm run db:migrate` 다음에 `npm run db:seed` 로 역할을 넣는다.
- 한계: 세는 사람도 `/stock` 에서 화면 수량을 볼 수 있다. 차이를 본 뒤 화면 수량에 맞춰 다시 적어도 처음 센 수량은 남지 않는다. 세고 나서 적기 전에 들어오고 나간 것은 거짓 차이가 된다. 조사 중에 같은 차이를 들어옴·나감으로도 바로잡으면 두 번 반영된다. 승인을 요청해도 승인자에게 알림이 가지 않는다. 목록에 쪽 나누기가 없다.

## 원가와 판매가

품목마다 판매가와 원가를 두고(`/prices`), **원가와 그것을 거꾸로 계산할 수 있는 값**을 원가 담당(`cost_viewer`)에게만 보인다. 시스템 관리자, 부서장, 재고 담당이라고 저절로 보이지 않는다.

- 같이 가리는 것: 이익(판매가 - 원가), 이익률(이익 ÷ 판매가), 재고 금액(수량 × 원가)과 그 합계, 원가의 출처, 발주의 단가와 금액.
- 가격표를 보는 것은 영업팀과 경영지원팀이다(아니면 403). 판매가는 영업팀이, 원가는 원가 담당이 넣는다. 넣는 칸과 지난 값은 `/items/<번호>/prices` 에 있다.
- **볼 수 없는 사람의 요청에서는 원가를 DB 에서 읽지 않는다.** 화면과 CSV 는 `src/costs.js` 의 `priceList` 하나를 쓰고, 이 함수가 보는 사람에 맞는 열만 준다.
- 볼 수 없는 열로 정렬하면(`?sort=margin`) 없는 이름과 똑같이 400 이다. 순서만으로도 어느 것이 많이 남는지 알 수 있다. `margin` 은 이익률이고, 코드 말고는 큰 것부터, 값이 없는 것은 맨 뒤다.
- 고치지 않고 적용 시작일과 함께 한 줄씩 더한다(DB 트리거). 지금 값은 오늘까지 시작한 줄 가운데 가장 늦은 것이다. 지난 날짜는 400, 같은 날짜가 있으면 409 다. 지난 날짜인지는 DB 가 보지 않는다.
- 원가가 판매가보다 커도 막지 않는다. 원가 담당에게만 `판매가보다 높음` 을 보인다.
- CSV 의 글자 칸은 수식으로 읽힐 수 있으면 앞에 `'` 를 붙인다. 앱이 계산한 숫자는 음수여도 그대로 둔다(붙이면 엑셀이 글자로 읽어 더할 수 없다).
- 기록: `cost.set`, `price.set`, `price.export`. 금액은 남기지 않고, 내려받기는 원가가 든 파일이었는지만 남긴다. 가격표를 보려다 거부된 것은 `price.read` 로 남는다.
- 앞 편의 DB 를 이어 쓸 때는 `npm run db:migrate` 다음에 `npm run db:seed` 로 역할과 처음 원가·판매가를 넣는다.
- **회계의 원가 계산(이동평균 등)은 하지 않는다.** 사람이 넣은 값을 그대로 쓰고, 입고해도 원가는 바뀌지 않는다. 가격표의 재고 금액도 지금 원가를 곱한 값이라, 아래 묶음의 원가를 더한 것과 다를 수 있다.
- 한계: 오늘 날짜로 잘못 넣은 값은 고칠 수 없고 내일 날짜의 줄로만 바로잡는다. 결재 문서의 제목·본문·이유·의견과 첨부(견적서)에 적힌 단가는 가리지 못하므로 참조자도 읽는다. 지난 결재 문서의 단가는 결재선에 있던 사람에게 계속 보인다. 이미 내려받은 파일은 역할을 거둬도 남는다. DB 를 직접 여는 사람과 백업 파일을 가진 사람은 모두 볼 수 있다. 역할을 주고 거두는 화면이 없다. 넣은 사람 말고 다른 사람이 원가를 확인하는 단계가 없다.

## 거래처에 약속한 값

거래처 하나와 품목 하나에 약속한 단가를 기간과 함께 적어 두고(`/deals`), 견적과 주문의 빈 단가 칸에 그 값이 먼저 들어오게 한다. 거래처를 가리지 않는 가격표는 그대로다.

- 보는 것은 판매가를 볼 수 있는 영업팀과 경영지원팀(아니면 404), 넣고 그만 쓰는 것은 영업팀이다(아니면 403).
- 단가를 정하는 순서는 **사람이 적은 값 → 오늘 쓸 수 있는 약속한 값 → 가격표**다. 뒤의 둘은 `src/partner-prices.js` 의 `choosePrice` 하나가 고르고, 견적과 주문이 같이 쓴다.
- `단가 넣기`(주문은 `지금 판매가 넣기`)는 빈 칸에만 채우고 저장하지 않는다. 채운 칸 옆에 어디서 온 값인지 적는다. 거래처를 고르지 않았으면 채우지 않는다. 견적의 단가를 비운 채 저장하면 400 이다.
- 약속한 값과 다르게 적으면 적는 중인 차수에 `약속한 값과 다름` 이, 약속한 값에 할인(%)을 또 하면 보내기 전의 차수에 `약속한 값에서 또 할인됩니다` 가 나온다. 둘 다 막지 않는다. 보낸 차수와 주문은 약속이 바뀌어도 그대로다.
- 끝나는 날은 꼭 적고, 그날까지 쓴다. 시작하는 날에서 366일 뒤까지다. 시작하는 날은 지난날도 된다. 같은 거래처의 같은 품목은 기간이 겹칠 수 없다(409, EXCLUDE). 거래처 줄을 잠그고 넣으므로 동시에 넣어도 하나만 된다.
- 넣은 약속은 고치거나 지울 수 없다(DB 트리거). 틀렸으면 까닭을 적어 `그만 씀` 을 하고 새로 넣는다. 끝난 약속도 그만 쓸 수 있다. 그만 쓰는 것을 거절하는 순서는 404 → 409 → 403 → 400 이다.
- 약속한 값이 있는 품목과 거래처는 지울 수 없고, 그 품목의 코드와 단위도 바꿀 수 없다(409).
- 기록: `deal.create`, `deal.stop`(`{ partner_id, item_id }`). 값, 메모, 까닭은 넣지 않는다. 볼 수 없는 사람의 저장은 `deal.write` 의 `denied` 다.
- 앞 편의 DB 를 이어 쓸 때는 `npm run db:migrate` 만 하면 된다.
- 해 보기: `npm run sample:deals` 뒤에 `lee` 로 견적을 새로 연다. `가람문구` 와 복사용지 A4 를 고르고 `단가 넣기` 를 누르면 19,500원이 들어온다. 검정 볼펜은 약속이 어제 끝나 가격표 값이 들어온다.
- 한계: 채운 뒤에 거래처를 바꾸면 앞 거래처의 값이 적힌 값으로 남는다. 단가를 지우고 다시 눌러야 한다. 약속이 끝나면 말없이 가격표 값이 들어오고, 끝나 간다는 알림은 없다(목록의 `N일 남음` 뿐이다). `단가 넣기` 를 누르지 않고 가격표 값을 손으로 적으면 저장한 뒤에야 다르다고 나온다. 주문 화면에는 `다름` 이 나오지 않는다. 약속한 값으로 보낸 견적을 주문으로 옮길 때 나오는 `지금 가격표와 다릅니다` 는 약속한 값인지 가리지 않는다. 정말 약속했는지는 앱이 모르고, 다른 사람이 확인하는 단계도 없다. 수량에 따라 다른 값은 적을 수 없다. 목록에 찾기와 쪽 나누기가 없다.

## 나간 물건의 원가

들어온 재고마다 **묶음**(`stock_lots`)을 만들고, 나갈 때 **먼저 들어온 묶음부터** 덜어 내(`lot_uses`) 출하마다 얼마짜리가 나갔는지 남긴다(`/shipments/<번호>/cost`). 남은 묶음은 `/items/<번호>/lots` 에 있다. 둘 다 원가 담당(`cost_viewer`)만 본다(아니면 403).

**이 예제의 규칙이다. 실제로 집은 물건과 다를 수 있고, 평균을 내는 회사도 있다. 회계에서 쓰는 방법은 회계 담당자에게 확인한다.**

- 품목과 창고마다 따로 센다. 순서는 들어온 날, 같으면 적은 순서다(DB 함수 `lots_left`). 만료일을 챙기는 품목만 만료일이 먼저다(위의 만료일이 빠른 것부터). 되돌아온 묶음은 처음 묶음의 자리에 선다.
- 한 개의 원가: 입고는 발주 단가, 나머지(처음 재고, 들어옴, 조사·정정으로 는 것)는 그 기록 날짜의 품목 원가다. 그날보다 늦게 시작한 원가만 있으면 가장 이른 것을 쓴다. 운임과 그 밖의 비용은 넣지 않는다.
- 품목 원가도 없으면 0원이 아니라 `원가 모름` 이고, 섞여 있으면 합계를 내지 않는다. 원가 담당이 한 번만 채울 수 있다(이미 있으면 409). 같은 묶음에서 나갔다가 돌아온 것도 같이 채워진다.
- 한 번 정한 것은 다시 계산하지 않는다. 품목 원가를 바꿔도, 지난 날짜의 입고를 늦게 적어도 이미 나간 출하의 묶음은 그대로다.
- 출하 취소, 나감 되돌리기, 재고로 돌린 반품은 **나갈 때의 원가와 처음 들어온 날 그대로** 새 묶음이 된다. 반품은 받을 때 어느 묶음의 몇 개인지 정하고(`lot_backs`), 검수할 때 앞에서부터 재고로, 나머지를 폐기로 나눈다(`lot_back_checks`).
- 입고 취소와 들어옴 취소는 그 묶음(거기서 나갔다가 돌아온 것까지)에서 먼저 빼고, 모자란 만큼은 먼저 들어온 묶음에서 뺀다.
- 묶음은 앱이 아니라 **DB 트리거**가 만든다. 재고 기록마다 묶음의 합이 그 수량과 같은지 트랜잭션이 끝날 때 본다. 이미 있던 기록은 `migrations/039_stock_lots.sql` 이 적은 순서대로 되풀이한다.
- 기록: `lot.fill_cost`. 원가는 남기지 않는다. 보려다 거부된 것은 `lot.read` 로 남는다.
- 앞 편의 DB 를 이어 쓸 때는 `npm run db:migrate` 만 하면 된다. 그때 품목 원가가 없던 재고는 `원가 모름` 이 된다.
- 한계: 잘못 채운 원가는 고칠 수 없다. 지난 날짜로 적은 출하는 그보다 늦게 들어온 묶음에서 나갈 수도 있다(적은 순서로 정한다). 입고를 취소해도 그 묶음에서 이미 나간 출하의 원가는 그대로다. 창고 사이의 이동은 나감과 들어옴으로 적으므로, 옮긴 쪽에서는 그날의 품목 원가와 옮긴 날로 새로 시작한다.

## 판매차익과 폐기 손실

세금을 뺀 판매 금액에서 나간 묶음의 원가를 뺀 것이 **판매차익**이다(`/margins`). **회사의 이익이 아니다.** 임대료, 월급, 운임, 카드 수수료는 들어 있지 않고, 부가세와 차액 정리도 넣지 않는다. 원가 담당(`cost_viewer`)만 본다(아니면 403).

- 차익과 손실은 저장하지 않고 `src/margins.js` 가 센다. `marginRows` 가 판매 기록의 품목마다 한 줄을 만들고, 합계·판매마다·거래처별·품목별은 모두 그 줄을 더한 것이다.
- 원가는 그 출하에서 덜어 낸 묶음의 것이다. 품목 원가를 바꿔도 지난 차익은 그대로다.
- 출하 취소와 반품은 판매 금액과 원가를 둘 다 되돌리고, 그 반대 기록의 날짜에 들어간다. `밑지고 판 것` 은 판매에만 붙는다(되돌린 줄은 원래 음수다).
- 금액 정정은 원가 없이 금액만 더하고 `물건 없는 정정` 이라고 붙인다. 품목별에서는 번호가 0 이다.
- 원가를 모르는 묶음이 하나라도 섞인 판매는 그 반대 기록까지 통째로 합계에서 뺀다. 빠진 건수는 기록의 수다(판매와 그 반품이 있으면 2건). 원가를 채우면 들어온다.
- 판매 하나의 화면(`/margins/<번호>`)은 품목마다 덜어 낸 묶음을 보여 주고, 같은 품목을 가장 최근에 판 다른 판매(취소한 것은 뺀다)와 한 개의 단가·원가·차익을 견준다.
- **폐기 손실**(`/margins/losses`)은 반품을 살펴보고 버린 것의 원가다. 검수한 날짜의 달에 들어간다. 검수 대기는 차익에서 이미 빠졌고 아직 손실이 아니라서 따로 보인다.
- 반품 한 줄에서 버린 원가가 10만 원(`LOSS_REVIEW_MIN`) 이상이면 원가 담당이 확인한다(`loss_reviews`, 추가만 된다). 확인해도 숫자는 바뀌지 않는다. 자기가 버린 것은 확인할 수 없다(403. DB 의 트리거도 막는다). 재고 담당의 반품 화면에는 금액 없이 `확인이 필요한 폐기` 라고만 보인다.
- 기록: `loss.review`. 금액과 메모는 남기지 않는다. 원가 담당이 아닌 사람의 시도는 보기든 확인이든 `margin.read` 의 거부로 남는다.
- 앞 편의 DB 를 이어 쓸 때는 `npm run db:migrate` 만 하면 된다.
- 한계: 마감한 달의 차익은 저장해 두지 않아서, 그 달에 나간 묶음의 빈 원가를 나중에 채우면 숫자가 바뀐다. 창고에서 상해 나감으로 적은 것과 재고 조사에서 모자란 것은 손실에 없다. 나눠서 버리면 확인 기준에 걸리지 않는다. 원가를 모르는 폐기는 채우기 전에는 기준에 걸리지 않을 수 있다. 재고 담당은 `확인이 필요한 폐기` 라는 말에서 원가가 10만 원 이상인 것을 짐작할 수 있다. 원가 담당이 한 사람뿐이고 그 사람이 버렸으면 확인할 사람이 없다. 목록에 쪽 나누기가 없다.

## 한눈에 보기

시즌 5의 숫자를 한 화면에 모은다(`/overview`). 칸 → 거래처 → 한 건 → 그 편의 화면으로 내려간다. 표를 새로 만들지 않고 합계도 저장하지 않는다.

- 칸은 `src/overview.js` 의 `CARDS` 한 곳에 있다. 칸의 숫자도, 거래처 목록도, 한 건 목록도 그 칸의 `rows` 를 더한 것이다. `rows` 는 앞 편들의 함수를 부르고 고르기만 한다.
- **이번 달 1일부터 오늘까지 일어난 것**(판매 금액, 판매차익, 폐기 손실, 들어온 돈, 보낸 돈)과 **오늘 남아 있는 것**(받을 돈, 받을 날이 지난 것, 돌려줄 금액, 아직 잇지 않은 입금, 줄 돈)을 나눠 적고, 서로 더하거나 빼지 않는다. 통장 잔액은 모른다.
- 볼 수 없는 칸은 화면에 없고 DB 에서도 읽지 않는다. 주소로 열면 403 이고 `overview.read` 의 거부로 남는다. 없는 칸은 404.
- 한 화면은 읽기 전용 `REPEATABLE READ` 트랜잭션 하나(`src/db.js` 의 `readTx`)에서 읽고, 읽은 때를 적는다. 오늘이 며칠인지도 그 트랜잭션이 시작한 때로 정한다.
- 숫자에 들어 있지 않은 것은 칸에 붙인다: 이번 달에 보냈는데 판매로 적지 않은 출하, 원가를 몰라 빠진 판매와 폐기, 요청했지만 아직 보내지 않은 지급(줄 돈에서도 보낸 돈에서도 빠져 있다).
- 한계: 화면마다 따로 읽으므로, 칸을 본 다음 누르는 사이에 누가 저장하면 목록의 합이 방금 본 칸과 다를 수 있다. 메뉴와 위쪽 줄의 건수는 이 트랜잭션 밖에서 읽는다. 같은 함수를 칸마다 다시 부르고 목록에 쪽 나누기가 없어, 기록이 많이 쌓이면 느려진다. 지난달은 볼 수 없다.

## 월 마감과 정정

한 달이 끝나면 그 달을 마감한다(`/closing`). **마감은 풀지 않는다.** 나중에 찾은 빠진 거래는 지난달을 열지 않고 오늘 날짜의 정정(`/corrections`)으로 넣는다.

- 보는 것은 경영지원팀과 마감 담당(`closer`), 마감은 마감 담당, 정정은 경영지원팀이다(아니면 403). 정정에 승인은 없다.
- 기록이 있는 첫 달부터 차례로, 지난달까지만 마감한다. 판매로 적지 않은 출하가 있으면 못 한다(409). 검수 대기인 반품과 끝나지 않은 재고 조사는 알려만 준다.
- 마감한 달의 날짜로는 재고 기록·출하·입고·반품·판매가 들어가지 않는다(DB 트리거, 오류 코드 `MC001`, 화면에서는 409). 첫 마감보다 앞의 달도 막는다. 거기에 적으면 마감한 달의 수량이 바뀐다. 주문 날짜는 막지 않는다.
- 마감하는 순간의 품목·창고별 수량과 판매 합계를 저장하고, 화면을 열 때마다 같은 함수(`stockAsOf`, `salesOf`)로 다시 세어 견준다. `다름` 이면 잠금이 새고 있다는 뜻이다.
- 마감은 배타 잠금, 날짜가 있는 기록은 같은 번호의 공유 잠금(`month_close_key`)을 잡는다. 마감하는 동안 온 기록은 기다렸다가 막힌다.
- 보낸 달이나 받은 달을 마감한 뒤의 출하 취소·입고 취소는 반대 재고 줄이 오늘 날짜로 들어간다. 들어옴·나감 되돌리기는 원래 날짜로 들어가는 일이라 막힌다(정정으로 적는다).
- 정정에는 원래 날짜(마감한 달), 이유, 근거 번호가 있어야 한다. 같은 종류에 같은 근거 번호는 하나뿐이다(409). 정정과 재고·판매 줄의 짝은 DB 도 본다.
- 기록: `month.close`(달만), `correction.create`(종류만). 거부된 시도도 남는다.
- 앞 편의 DB 를 이어 쓸 때는 `npm run db:migrate` 다음에 `npm run db:seed` 로 역할을 넣는다.
- **여기의 마감은 이 예제 안의 약속이다.** 회계 결산과 세금 신고의 마감은 회계 담당자에게 확인해야 한다.
- 한계: 혼자 정정을 끝낼 수 있다. 근거 번호는 글자가 똑같을 때만 겹친 것으로 보고(`D-1` 과 `d-1` 은 다르다), 이미 정상으로 적은 거래를 또 정정하는 것도 막지 못한다. `정정까지 넣으면` 에는 그 달을 바로잡은 정정만 더하므로, 마감 뒤의 취소·반품은 빠지고 그 달에 적은 앞 달의 정정은 저장한 합계에 그대로 있다. 지난달에 돌아온 반품과 지난달에 받은 입고를 늦게 적으려면 날짜를 이번 달로 적어야 하고, 반품은 14일 기한에 걸릴 수 있다. DB 의 주인은 트리거를 끌 수 있다. 마감한 달이 늘수록 마감 화면이 느려진다.

## 받을 돈

판매가 생기면 거래처에서 받을 돈도 같은 트랜잭션에서 생긴다(`/dues`). 거래처마다 남은 금액과 받을 날이 지난 것을 보여 준다. 들어온 돈은 아래의 입금에서 이어야 남은 금액이 줄어든다.

- 보는 것은 영업팀과 경영지원팀, `처음 받을 돈`(이 화면을 쓰기 전의 외상값)을 넣는 것은 경영지원팀이다(아니면 403).
- 받을 돈 = 판매 한 건의 금액 + 부가세 10%(원 아래 버림). 세금은 `src/dues.js` 의 `taxOf` 에서만 계산한다. 이미 있던 판매를 채우는 migration 에만 같은 셈이 SQL 로 한 번 더 있다.
- 받을 날은 보낸 날부터 30일째이고 바뀌지 않는다. 당일은 지난 것이 아니다. 정정은 적은 날이 아니라 원래 날짜부터 센다.
- 출하 취소와 반품은 새 줄로 줄인다. 줄인 세금은 `남은 금액의 세금 - 지금까지 적은 세금` 이라, 나눠서 반품해도 모두 돌아오면 정확히 0원이다.
- **남은 금액은 저장하지 않는다.** 원래 줄과 줄인 줄(`root_id`)을 더하고 이은 금액을 뺀다. 이 셈은 DB 함수 `due_balance` 한 곳에만 있다. 음수인 줄은 `돌려줄 돈` 으로 따로 보이고, 받을 돈의 합계에서 빼지 않는다.
- 추가만 한다(DB 트리거). 받을 돈이 없는 판매가 저장되지 않는 것, 판매와 값이 같은 것, 합이 0보다 작아지지 않는 것도 DB 가 본다. 세금의 비율과 30일은 DB 가 보지 않는다.
- 기록: `due.opening`. 금액과 메모는 남기지 않는다. 거부된 시도도 남는다.
- 앞 편의 DB 를 이어 쓸 때는 `npm run db:migrate` 가 이미 있던 판매의 받을 돈을 만들고, `npm run db:seed` 가 처음 받을 돈의 가상 자료를 넣는다.
- **사내 확인용이고 회계 장부가 아니다.** 여기의 반품과 감액은 세금계산서나 세금 신고에 반영되지 않는다. 실제로는 증빙에 적힌 금액이 기준이다. 면세·영세율은 다루지 않는다.
- 한계: 잘못 넣은 처음 받을 돈을 고치거나 취소할 방법이 없고(줄이려면 차액 정리로 적어야 한다), 같은 것을 두 번 넣어도 막지 않는다. 아직 판매로 적지 않은 출하는 받을 돈에도 없다. 줄이는 정정은 어느 판매의 것인지 이어지지 않아 원래 받을 돈은 줄지 않는다. 받을 날이 지나도 알림은 가지 않고, 목록에 쪽 나누기가 없다.

## 입금 잇기

통장에 들어온 돈(`/payments`)과 그 돈을 어느 받을 돈에 이었는지를 따로 적는다. 입금 하나를 여러 받을 돈에, 받을 돈 하나를 여러 입금에 이을 수 있고, 다 잇지 않아도 된다.

- 보는 것은 받을 돈을 보는 사람, 적는 것은 경영지원팀이다(아니면 403).
- 입금액은 통장에 들어온 그대로이고 바꿀 수 없다. 거래처는 모르면 비워 두고, 이은 것이 하나도 없을 때만 바꾼다(다시 비울 수도 있다).
- 받을 날이 이른 것부터 채운 금액을 화면이 제안만 한다. 한 번의 저장에서 하나라도 막히면 아무것도 저장하지 않는다.
- `충당`: 같은 거래처의 돌려줄 돈을 다른 받을 돈으로 옮긴다. 입금이 아니다. `차액 정리`: 더 받지 않기로 한 금액을 사유와 메모와 함께 적는다. 한 번에 500원(`WRITEOFF_FREE_MAX`)까지는 경영지원팀 누구나, 그보다 크면 마감 담당만 한다. 판매 금액은 바뀌지 않는다.
- 지우지 않는다. `풀기` 는 반대 기록을 넣고, 한 번만 된다. 잘못 적은 입금은 모두 푼 다음 이유를 적고 취소한다. 취소는 되돌릴 수 없다.
- 들어온 날과 장부에 넣은 날(오늘)을 따로 둔다. 마감한 달에 들어온 돈도 들어온 날은 그대로 적는다.
- 넘치는 것, 다른 거래처, 짝이 틀린 풀기는 DB 트리거도 막는다. 잠그는 순서는 입금 → 받을 돈(번호순)이다. 500원 한도는 DB 가 보지 않는다.
- 잇기·충당·차액 정리의 화면은 열었을 때의 남은 금액(`seen`)을 같이 보낸다. 그사이 바뀌었으면 409 라서 두 번 눌러도 한 번만 들어간다.
- 기록: `payment.create` `payment.partner` `payment.allocate` `payment.cancel` `due.writeoff` `due.credit` `settlement.undo`. 금액·이름·메모는 남기지 않는다. 거부된 시도도 남는다.
- 한계: 500원씩 여러 번 정리하면 한도를 피할 수 있다(`exercises/ep35.md` 에서 다룬다). 마감 담당이 정리한 큰 차액도 경영지원팀 누구나 풀 수 있다. 같은 입금을 두 사람이 따로 적으면 알려 주지 않는다. 실제로 돈을 돌려준 것은 적을 수 없다. 손으로 적은 입금이 통장과 맞는지는 아래의 통장 파일을 올려야 알 수 있다. 목록에 쪽 나누기가 없다.

## 통장 입금 파일

은행에서 내려받은 거래 내역을 올리면(`/payments/import`) 입금으로 들어가고, 누구의 돈인지 후보와 근거가 나온다. 거래처를 정하고 받을 돈에 잇는 것은 언제나 사람이 한다.

**실제 은행에 연결하지 않는다. 가상 파일(CSV)을 올려서 가져온다. 은행마다 파일 모양이 다르므로 실제 파일은 아래 모양으로 바꿔야 한다.**

- 경영지원팀만 올리고 결과를 본다(아니면 403). 입금 화면의 후보와 거래번호는 영업팀도 본다.
- 파일의 입금 줄은 `새로 넣음`, `이미 있음`, `확인 필요` 가운데 하나다. 파일의 입금 합계와 세 가지의 합계를 화면에 보이고, DB 도 커밋할 때 한 번 더 센다. 출금 줄은 건수만 센다.
- 거래번호와 거래일이 같으면 같은 거래라 한 번만 넣는다. 금액이나 이름이 다르면 바꾸지 않고 줄 번호를 알린다.
- `확인 필요`: 거래번호가 없는 줄은 날짜·이름·금액이 같은 입금이 있을 때, 거래번호가 있는 줄은 그런 입금이 **손으로 적은 것**일 때다. `같은 돈` 은 있던 입금에 잇고, `다른 돈` 은 새 입금을 만든다. 한 번만 정한다. 정하면 결과 화면의 건수도 옮겨 간다.
- 한 입금은 통장 줄 하나에만 이어진다(`payment_id` 의 UNIQUE). 거래번호가 없는 줄이 이미 다른 줄에 이어진 입금과 같은 돈이면 `payment_id` 대신 그 줄의 번호(`same_row_id`)를 적는다.
- 후보의 근거는 `name`(거래처 이름과 같음), `remembered`(같은 이름을 가장 최근에 정한 거래처), `amount`(남은 금액이 똑같은 받을 돈)이다. 이름을 견주는 규칙은 `src/payment-suggest.js` 의 `payerKey` 하나뿐이고, 빈칸과 `(주)` `㈜` `주식회사` 를 뺀다. 거래처를 정한 때는 `payments_in.partner_set_at` 에 트리거가 적는다.
- 파일은 UTF-8 CSV, 1MB, 첫 줄을 빼고 2,000줄까지. 첫 줄은 `거래일,거래번호,보낸이름,입금액,출금액,적요` 다. 한 줄이라도 틀리면 아무것도 넣지 않고 400 과 줄 번호를 보인다. 똑같은 파일은 409.
- 올린 파일은 읽은 뒤 바로 지운다. 계좌번호 칸은 없고, 이름과 적요에 숫자가 10개 이상 이어지면 끝 네 자리만 남긴다.
- 기록: `bank.import`(건수만), `bank.decide`. 이름·금액·적요는 남기지 않는다. 거부된 시도도 남는다.
- 연습: `npm run db:reset` 을 한 날에 `npm run sample:bank` 로 `samples/bank.csv` 를 만들고 `choi` 로 올린다. 다른 날에 만들면 첫 줄이 처음 입금과 날짜가 달라 `새로 넣음` 이 된다.
- 한계: 파일을 먼저 올린 다음 같은 돈을 손으로 적으면 알려 주지 않는다. 손으로 적은 날짜나 금액이 통장과 다르면 다른 돈으로 보고 새로 넣는다. 같은 거래가 한 파일에는 거래번호 없이, 다른 파일에는 거래번호와 함께 있으면 두 번 들어갈 수 있다. `같은 돈`·`다른 돈` 을 잘못 누르면 되돌릴 수 없다(잘못 만든 입금은 취소할 수 있다). 취소한 입금의 거래는 파일을 다시 올려도 `이미 있음` 이라 손으로 적어야 한다. 이름이 같은 두 사람은 구별하지 못한다(`exercises/ep36.md` 에서 다룬다).

## 거래처와 잔액 맞추기

거래처가 "우리 쪽 숫자랑 다른데요"라고 할 때 그 거래처의 잔액표(`/partners/<번호>/statement`)를 뽑고, 상대가 보낸 표와 견주어 다른 줄을 찾는다. 들은 약속은 연락 기록(`/partners/<번호>/contacts`)에 남긴다. 둘 다 받을 돈 화면의 거래처 줄에서 연다.

**법적인 확인서가 아니다. 앱은 보내지 않고, 내려받아서 사람이 보낸다.**

- 보고 적는 것은 영업팀과 경영지원팀, 확정은 경영지원팀이다(아니면 403).
- 잔액표는 `src/statements.js` 의 `buildStatement` 에서만 센다. 받을 돈이 늘고 준 것, 입금, 차액 정리를 날짜순으로 더한다. 아직 안 이은 입금도 넣고, 충당·취소한 입금·푼 차액 정리는 넣지 않는다. 그래서 받을 돈 화면의 합계와 다를 수 있다.
- 날짜는 실제 일어난 날이다. 입금은 통장에 들어온 날, 정정은 넣은 날이다.
- `확정` 하면 그때 다시 센 숫자가 그대로 남는다. 같은 기간을 다시 확정하면 새 버전이다. 나중에 날짜·종류·금액이 달라지면 옛 버전의 화면에 `지금 다시 세면 다릅니다` 가 나온다.
- 상대의 표는 UTF-8 CSV, 1MB, 2,000줄까지, 첫 줄은 `날짜,내용,금액` 이다. 금액이 부호까지 같고 날짜가 3일 안인 줄끼리 짝짓고(`src/statement-match.js`), 남은 것을 `우리만 있음`·`상대만 있음` 으로 보인다. 파일도 결과도 저장하지 않는다. 누가 맞는지 정하지 않는다.
- 약속은 가장 나중에 적은 것 하나만 살아 있다. 연락한 날부터 들어온 돈이 약속한 금액 이상이면 `지킴`, 아니고 약속한 날이 지났으면 `지남`, 아직이면 `기다림` 이다. 저장하지 않고 센다. **약속해도 받을 날은 바뀌지 않는다.**
- 약속한 날에서 3일이 넘게 지나면(`PROMISE_ALERT_DAYS`) 영업팀장과 경영지원팀장의 알림함 맨 위에 보인다. 열 때마다 세므로 돈이 들어오거나 새로 약속하면 빠진다. 위쪽의 알림 숫자에는 들어가지 않는다.
- 기록: `statement.create` `contact.create`. 금액과 메모는 남기지 않는다. 거부된 시도도 남는다. 내려받기와 견주기는 기록하지 않는다.
- 연습: `npm run sample:partner` 로 `samples/partner.csv` 를 만든다. 지금 DB 의 `가람문구` 기록 60일에서 한 줄을 빼고 날짜를 하루씩 늦춘 것이다. 잔액표의 시작을 60일 전으로 두고 올려 빠진 줄을 찾는다.
- 한계: 확정한 버전은 화면으로만 볼 수 있고 CSV 내려받기는 늘 지금 센 것이다. 두 줄을 한 번에 보낸 것처럼 묶인 금액은 짝짓지 못한다. 시작 전 잔액은 견주지 않는다. 기간의 처음과 끝에 걸친 줄은 상대의 날짜가 조금만 달라도 한쪽에만 남을 수 있다. 약속과 관계없는 돈이 들어와도 금액이 차면 `지킴` 이 된다. 연락 기록은 두 번 누르면 두 줄이 된다.

## 거래처 연락 기록과 다음 연락

"금요일에 다시 전화드릴게요" 를 잊지 않게 한다. 거래처(`/partners`)의 `연락 기록`(`/partners/<번호>/logs`)에 통화 메모와 다음에 연락할 날을 같이 적으면, 그날 담당의 `연락할 곳`(`/follow-ups`)과 홈에 나온다. 누르면 그때 적은 메모로 간다. 돈을 언제 준다는 약속(위의 `/partners/<번호>/contacts`)과는 따로다.

**앱은 전화를 걸거나 메일을 보내지 않고, 녹음하지도 알리지도 않는다. 앱을 열지 않으면 오늘 연락할 곳을 모른다.**

- 영업팀만 쓴다. 다른 부서는 모두 404 이고, 거래처 목록에 담당도 보이지 않는다.
- 거래처마다 담당이 한 명이고 영업팀의 재직자만 된다. 바꾸는 것은 지금 담당과 영업팀 부서장, 담당이 없으면 부서장만 한다. 담당이 퇴사하거나 부서를 옮기면 그때부터 담당이 아니고, 목록에 `담당을 정해 주세요` 가 나온다. 저장하지 않고 볼 때마다 정한다(`policy.js` 의 `partnerOwnerOk`).
- **기록은 적은 사람과 지금 담당만 본다**(`canReadPartnerLog`, 목록에서는 같은 규칙의 SQL 인 `readablePartnerLog`). 부서장도 못 보고, 못 보는 기록이 있다는 말도 나오지 않는다. 담당이 바뀌면 새 담당이 지난 것까지 본다.
- 기록은 고치거나 지울 수 없다(DB 트리거). 같은 화면에서 두 번 눌러도 한 건이다(`submit_key`).
- 다음 연락은 적은 사람이 아니라 지금 담당의 할 일이다. 담당이 없는 거래처에는 적을 수 없다(400).
- 끝나는 길은 둘이다. 새 기록을 적으면서 `이 연락으로 끝냄` 을 고르거나, 까닭을 적고 `연락하지 않기로 함` 을 누른다. 미루면 언제에서 언제로인지와 까닭이 남는다. 셋 다 지금 담당만 한다(아니면 403).
- 날짜가 지나도 저절로 끝나거나 옮겨지지 않고 `늦음` 으로 남는다.
- 기록: `partner_log.create` `partner_follow.move` `partner_follow.close` `partner.owner`. 메모, 할 일, 까닭은 넣지 않는다. 거부된 저장은 `denied` 로 남고, 화면을 여는 것은 남지 않는다.
- 앞 편의 DB 를 이어 쓸 때는 `npm run db:migrate` 다음에 `npm run db:seed` 로 연습용 담당을 넣는다.
- 한계: 담당이 없어진 거래처의 열린 다음 연락은 새 담당을 정할 때까지 누구의 할 일에도 나오지 않는다. 옮겼던 사람이 영업팀으로 돌아오면, 그사이 담당을 새로 정하지 않은 거래처에서는 다시 담당이 된다. 메모에 전화번호나 주민등록번호를 적어도 막지 못하고, 적은 뒤에는 지울 수 없다. 화면에서는 두 사람만 보지만 `자료 꺼내기` 의 묶음과 백업에는 메모가 모두 들어간다. 기록을 나눠 보여 주는 쪽 나누기가 없다.

## 고객 문의와 답하기로 한 날

"오늘 안으로 답드릴게요" 가 메신저 사이에 묻히지 않게 한다 (`/inquiries`). 문의를 접수할 때 답하기로 한 날을 적고, 우리가 답할 차례인데 그날을 넘긴 것만 처음 화면에 모은다.

**앱은 고객에게 아무것도 보내지 않는다.** `답한 것으로 기록` 은 직원이 전화나 메일로 답한 뒤에 적는 것이다. 답할 날이 지나도 알려 주지 않아 앱을 열어야 보인다.

- 차례는 셋이다: `ours` 우리가 답할 차례, `theirs` 고객을 기다림, `closed` 끝남. 고객이 말하면 `ours`, 답을 적으면 `theirs` 다. 끝내는 것은 `theirs` 일 때만 되고, 고객이 다시 말하면 앞의 답이 남은 채 다시 열린다.
- `넘김` 은 `ours` 이고 오늘이 답하기로 한 날보다 뒤인 것이다. 당일은 아니다. `src/inquiries.js` 의 `isOver` 하나로 정한다.
- **답하기로 한 날은 저절로 늘지 않는다.** 바꾸려면 `답할 날 바꾸기` 에 까닭을 적고, 언제에서 언제로인지 남는다. 우리 차례일 때만 된다(아니면 409). 고객을 기다리거나 끝난 뒤에 고객이 다시 말하면 새로 답할 날(오늘부터)을 같이 적을 수 있고, 이때도 앞뒤 날짜가 남는다. 이미 우리 차례일 때 고객이 더 한 말에는 새 날을 적을 수 없다(409).
- 답한 날은 적은 날과 따로 적는다. 답한 날이 답하기로 한 날보다 뒤면 `N일 늦게 답함` 이 남는다. 고객을 기다리는 동안 덧붙인 답은 늦었는지 세지 않는다.
- 영업팀만 보고 다른 부서는 404 다. 접수, 고객이 한 말, 메모는 영업팀 누구나, 답한 기록·답할 날·맡은 사람·끝냄은 맡은 사람과 부서장만 한다(아니면 403).
- 맡은 사람이 퇴사하거나 부서를 옮기면 목록과 문의에 `맡은 사람을 정해 주세요` 가 나온다. 저절로 바꾸지 않는다.
- `고객에게 읽어 줄 내용`(`/inquiries/<번호>/plain`)에는 고객이 한 말과 우리가 답한 것만 날짜순으로 나온다. 메모, 까닭, 끝낸 한 줄은 읽지도 않는다. 제목은 우리가 붙인 말이라 넣지 않는다.
- 적은 것은 고치거나 지울 수 없다(DB 트리거). 접수는 두 번 눌러도 한 건이고(`submit_key`), 옛 화면에서 적으면 409 와 함께 적던 글을 돌려준다(`rev`).
- 기록: `inquiry.create`, `inquiry.event`(`{ kind }`). 제목과 글은 넣지 않는다. 거부된 저장은 `denied` 다.
- 해 보기: `npm run sample:inquiries` 뒤에 `lee` 나 `kim` 으로 연다. 넘긴 것 둘, 오늘까지인 것 하나, 고객을 기다리는 것 하나가 들어간다. 이미 있으면 날짜도 바꾸지 않으므로, 다른 날 다시 쓰려면 `npm run db:reset` 부터 한다(연습 DB 를 지운다).
- 앞 편의 DB 를 이어 쓸 때는 `npm run db:migrate` 만 하면 된다.
- 한계: 답을 늦게 적는 사이에 고객이 더 한 말이 먼저 적히면, 그 뒤에 옛 답을 적어도 `고객을 기다림` 이 되어 새 말이 넘긴 것에서 빠진다. 고객이 더 말한 날은 따로 적지 않아 적은 날로 나온다. 고객의 답이 없는 채 오래된 것은 모으지 않는다. 맡은 사람이 없어진 문의는 부서장의 홈에 나오지 않는다. 메모에 전화번호를 적어도 막지 못하고, `자료 꺼내기` 의 묶음과 백업에는 글이 모두 들어간다. 사용 중지한 거래처의 문의는 새로 적을 수 없다. 찾기와 쪽 나누기가 없고, 끝난 것은 나중 100건만 보인다.

## 줄 돈과 지급

공급처의 거래명세서를 적고 **실제로 받은 것**과 견준 다음, 지급을 요청·승인하고, 사람이 은행에서 보낸 결과를 적는다(`/bills`).

**이 앱은 돈을 보내지 않는다. 승인은 이체했다는 뜻이 아니다. 사내 확인용이고 세금 신고에 쓰는 값이 아니다.**

- 적는 것은 지급 담당(`payer`), 승인은 지급 승인자(`pay_approver`), 보는 것은 이 둘과 원가 담당(`cost_viewer`)이다(아니면 403). 지급 담당에게 발주 단가는 보이지 않고, 받은 것을 합한 금액만 보인다.
- 명세서는 종이에 적힌 그대로 적고 고치지 못한다. 한 입고는 명세서 하나에만 들어가고, 넣은 입고는 취소할 수 없다.
- 같은 공급처의 같은 번호는 한 번만 적는다(409, 이미 적은 것과 지급 이력을 보여 준다). 빈칸과 `-`, 대소문자는 무시한다(DB 함수 `bill_key_of`). 번호가 달라도 공급처·날짜·합계가 같으면 `비슷한 명세서` 라고 알린다.
- 견준 값은 `받은 수량 × 발주 단가` 의 합(`bill_expected`)이다. 공급가액과 1원이라도 다르면 `차이 있음` 이고, `감액 합의` 나 `그대로 인정` 을 적기 전에는 지급을 요청할 수 없다(409). 입고 없이 적으면 전액이 차이다.
- 줄 돈은 명세서 합계 - 감액(`bill_payable`), 남은 금액은 거기서 살아 있는 지급(요청·승인·완료)을 뺀 것(`bill_left`)이다. 저장하지 않고 센다. 감액도 요청도 남은 금액을 넘지 못한다.
- 줄 날이 지났는지는 남은 금액이 아니라 **아직 안 보낸 돈**으로 본다. 승인만 받고 보내지 않은 것도 늦은 것으로 나온다.
- 지급은 `요청 → 승인 → 완료` 이고 보내기 전에는 그만둘 수 있다(이유 필수, 지급 담당과 지급 승인자). 한 명세서의 살아 있는 지급을 합쳐 100만 원(`PAY_APPROVAL_MIN`) 이상이 되는 요청은 요청하지 않은 승인자가 승인한다. 그보다 작으면 요청과 함께 승인되고 `approved_by` 는 비어 있다.
- 완료에는 보낸 날과 은행의 확인 번호가 필요하다. 보낸 날은 마감한 달이어도 그대로, 장부에 넣은 날은 오늘이다. 승인한 날보다 먼저 보냈으면 막지 않고 `승인보다 먼저 보냄` 이라고 보인다.
- 기록: `bill.create` `bill.reduce` `bill.accept` `payout.request` `payout.approve` `payout.done` `payout.stop`. 금액·번호·메모는 남기지 않는다. 거부된 시도도 남는다.
- 앞 편의 DB 를 이어 쓸 때는 `npm run db:migrate` 다음에 `npm run db:seed` 로 역할을 넣는다.
- 한계: 잘못 적은 명세서와 감액은 취소할 수 없고, 거기에 넣은 입고도 풀리지 않는다. 명세서를 둘로 나눠 적으면 100만 원 기준을 피할 수 있다. 100만 원을 넘기 전에 승인된 앞의 지급은 그대로 나간다. 실제로 이체했는지, 확인 번호가 맞는지는 보지 않고, 같은 확인 번호를 두 번 적어도 알려 주지 않는다. 합한 금액을 수량으로 나누면 단가를 짐작할 수 있다. 승인할 것이 생겨도 알림은 가지 않는다. 공급처의 계좌는 다루지 않는다.

## 알림함

결재 차례가 되면 그 사람에게, 결재가 끝나면 올린 사람에게 앱 안에서 알린다 (`/notifications`). 휴대폰이나 메일로 보내지 않는다. 화면을 열거나 새로 고칠 때 숫자가 바뀐다.

- 결재의 알림은 넷이다. `turn` 내 차례가 됐다(담당과 그때 그 결재를 맡고 있는 사람), `approved` 마지막 승인이 끝났다(올린 사람), `rejected` 반려됐다(올린 사람), `handed` 멈춘 단계가 넘어왔다(새 담당). 중간 승인과 회수는 알리지 않고, 내가 한 일은 나에게 알리지 않는다.
- **알림은 사본이고, 할 일의 기준은 결재 문서다.** 모든 화면 위쪽에 읽지 않은 `알림` 과 `결재할 문서`(문서함의 `todo` 와 같은 조건)를 따로 센다. 알림을 읽어도 결재할 문서는 줄지 않는다.
- 97편부터 `faq` 가 더 있다. 자주 묻는 답을 맡게 된 사람에게 간다. 결재 문서(`doc_id`) 대신 질문(`faq_id`)을 가리키고, 그 질문을 열면 읽음이 된다.
- 99편부터 `feedback` 이 더 있다. 내가 적은 불편의 묶음이 끝나면 온다. 묶음(`topic_id`)을 가리키고, 그 묶음을 열면 읽음이 된다. 이것만은 끝낸 사람이 스스로 적은 것이어도 온다.
- 제목은 저장하지 않는다. 볼 때 문서에서 읽고, 지금 읽을 수 없는 문서는 `지금은 볼 수 없는 문서` 라고만 보인다. 보안 문서는 읽을 수 있어도 다른 목록처럼 `보안 문서` 로 보인다.
- 이미 처리됐거나 회수된 `turn`·`handed` 는 지우지 않고 `지금은 할 일이 아닙니다` 를 붙인다.
- 결재를 바꾸는 트랜잭션에서 같이 저장한다(`src/notifications.js`). 같은 문서·단계·받는 사람·종류의 알림은 하나뿐이다(DB 의 UNIQUE).
- 문서를 열면 그 문서의 내 알림이 읽음이 된다. `모두 읽음` 은 화면에 보인 가장 큰 번호까지만 바꾼다. 읽음은 되돌리지 않고, `audit_events` 에 기록하지 않는다.
- **이미 있던 문서의 알림은 만들지 않는다.** 앞 편의 DB 를 이어 쓸 때(`npm run db:migrate`)도, `scripts/seed.js` 가 넣는 처음 자료도 그렇다. 그런 문서는 `결재할 문서` 에서 본다.
- 한계: 차례가 온 뒤에 결재를 맡은 사람에게는 알림이 가지 않는다(`결재할 문서` 에는 나온다). 앞 단계를 처리한 사람이 다음 단계도 처리할 사람이면 자기가 한 일이라 알리지 않는다. 최근 50개보다 오래된 알림을 보는 화면이 없고, `모두 읽음` 은 그것까지 읽음으로 바꾼다. 알림을 지우는 기능이 없어 계속 쌓인다.

## 공지 확인

게시판의 글에 글쓴이가 `확인받기` 를 켜면 그 글이 공지가 되고, 글쓴이가 담당자가 된다. 끄지 못한다.

- 대상은 켜는 순간 그 게시판을 볼 수 있는 재직자다(담당자 빼고). 나중에 입사하거나 옮겨 온 사람은 저절로 들어오지 않는다.
- `확인했음` 은 버튼을 누른 기록이고, 보고 있던 버전에 남는다. 그사이 새 버전이 올라왔으면 409 와 바뀐 점을 보여 준다. 열어 본 것은 확인이 아니다.
- 담당자가 본문을 고치면 새 버전이 된다. `다시 확인받기` 를 고르면 모두 처음부터고, 고르지 않으면 앞선 확인이 그대로 유효하다. 유효한 확인의 뜻은 `src/notices.js` 의 `validAck` 하나뿐이다.
- 누가 아직인지(`/posts/<번호>/notice/people`)는 담당자만 본다. 퇴사했거나 그 게시판을 볼 수 없게 된 사람은 전에 확인했어도 `대상에서 빠짐` 이고, 기다리는 수에 넣지 않는다.
- `posts` 의 본문은 켤 때 그대로 두고, 글 상세는 가장 최근 버전을 보여 준다. 공지의 표 네 개는 추가만 된다(DB 트리거).
- 기록: `notice.open`, `notice.ack`, `notice.revise`. 404·403 은 `denied` 다. 다만 확인 현황을 열려다 받은 403 은 기록하지 않는다. 본문과 바뀐 점의 글은 넣지 않는다.
- 한계: 담당자가 퇴사하거나 그 게시판을 볼 수 없게 되면 고치거나 현황을 볼 사람이 없다. 첨부는 버전에 들어가지 않아, 파일을 더 붙여도 다시 확인받지 않는다. 부서를 옮겼다가 돌아온 대상은 다시 대상으로 센다. 알림을 보내지 않고, 기한도 재촉도 없다.

## 부서 달력

한 부서의 한 주(월~금)를 한 장에 보여 준다 (`/calendar`). 재직자는 누구나 모든 부서를 본다.

- 달력에 적는 것은 `외근` 과 `바쁨` 뿐이다(`calendar_entries`). **휴가는 연차 기록에서, 회의는 회의실 예약에서 볼 때마다 읽는다.** 취소하면 달력에서도 바로 사라진다.
- 무엇이 누구에게 보이는지는 `src/calendar.js` 의 `weekBoard` 가 정한다. 외근의 제목은 적은 본인에게만 있고, 남에게는 키 자체가 없다. 휴가의 까닭과 회의 제목은 읽지 않는다.
- `바쁨` 에는 이유를 적는 칸이 없다. 요청에 글을 넣어 보내면 400 이고, DB 의 CHECK 도 받지 않는다.
- 외근·바쁨은 본인만 넣고 지운다. 08:00~20:00, 30분 단위, 오늘부터 60일 뒤까지. 주말과 이미 끝난 시간은 넣을 수 없다. 끝난 것은 지울 수 없고, 지워도 줄은 남는다.
- 지금 재직 중이고 지금 그 부서인 사람만 나온다. 지난 주를 열어도 같다.
- 회의실 예약 화면 아래에 내 부서의 `그날 쉬는 사람` 이 나온다. 스크립트가 없으므로 날짜를 바꾼 뒤에는 `그날 쉬는 사람 보기` 를 누른다.
- 기록: `calendar.create`, `calendar.cancel`. 남의 것을 지우려던 404 는 `denied` 다. 종류와 제목은 넣지 않는다.
- 한계: 회의는 예약한 사람의 줄에만 나온다. 참석자는 모른다. `쉼` 과 `바쁨` 의 시간만으로도 사정을 짐작할 수 있다. 외근과 휴가가 겹쳐도 알려 주지 않는다. 고치는 화면이 없어 지우고 다시 넣는다. 반복 일정과 휴대폰 달력 연결이 없다.

## 업무 요청

다른 사람에게 일을 부탁하고, 부탁마다 지금 누구 차례인지와 끝날 날을 보여 준다 (`/tasks`). 부탁한 사람과 맡은 사람 두 사람만 보고, 나머지는 시스템 관리자도 404 다. 전에 맡았던 사람은 넘긴 때까지만 본다(아래 남은 업무 넘기기).

- 누구 차례인지는 상태 하나로 정해진다(`src/tasks.js` 의 `TURN`, `turnOf`). 상태가 바뀌는 길은 같은 파일의 표 `MOVES` 하나이고, 버튼과 처리와 메뉴의 숫자가 모두 이것을 본다.
- **물어볼 말을 적어야 차례가 넘어간다.** 부탁한 사람이 답을 적으면 저절로 맡은 사람 차례로 돌아온다. 글이 비면 400 이고 DB 의 CHECK 도 받지 않는다.
- 끝날 날은 맡은 사람이 까닭을 적고 바꾼다. 허락 없이 바로 바뀌고, 부탁한 사람에게 `기한이 바뀜` 이 보인다. 하는 중과 답 기다림일 때만 된다.
- 끝낼 때 무엇을 어디에 두었는지 한 줄을 적는다. 부탁한 사람은 7일(168시간) 안에 다시 부탁할 수 있다. 맡은 사람이 퇴사했으면 안 된다.
- 돌려보내기는 받기 전에만, 취소는 부탁한 사람이 끝나기 전에만 한다. 둘 다 `cancelled` 이고 이력으로 구별한다.
- `새 소식` 은 내가 상세를 마지막으로 연 뒤에 상대가 한 일이다. 상대가 읽었는지는 어디에도 보여 주지 않는다.
- 이력(`task_events`)은 추가만 된다. 제목·본문은 바뀌지 않고, 두 사람은 넘긴 이력과 함께만 바뀌고, 부탁은 지울 수 없다(DB 트리거).
- 기록: `task.<종류>`(`create` `accept` `ask` `answer` `due` `done` `reopen` `return` `cancel`). 404·403 은 `denied` 이고, 볼 수 없는 상세를 열려던 것은 `task.read` 다. 제목과 글은 넣지 않는다.
- 한계: 답 기다림일 때 부탁한 사람이 퇴사하면, 동료에게 넘겨질 때까지 맡은 사람은 끝낼 수도 거둘 수도 없다. 답이 오지 않아도 재촉하는 기능이 없다. 받기 전에는 물어볼 수 없고, 받은 뒤에는 돌려보낼 수 없다. 메일이나 메신저로 알리지 않아 들어와 보지 않으면 모른다. 끝난 일은 나누지 않고 모두 보여 준다.

## 매달 하는 일

매달 하던 일이 이번 달만 빠지지 않게 한다(`/routines`). 한 번 적어 두면 달마다 할 일(회차)이 하나씩 생기고, 안 한 달은 비지 않고 `안 함` 으로 남는다.

- **29·30·31일이 없는 달은 그달의 마지막 날**이다. `31` 은 늘 말일이다. 달마다 처음 정한 날에서 다시 계산한다(`src/routine-days.js` 의 `plannedDays`).
- 회차에는 원래 날짜(`planned_on`)와 할 날짜(`due_on`)가 있다. 지금은 둘이 같고, `dueOf` 하나가 정한다. 쉬는 날이어도 옮기지 않는다.
- **예약된 프로그램이 없다.** 앱을 켤 때, 홈과 `매달 하는 일` 을 열 때 `makeRuns` 가 14일 뒤까지의 없는 회차를 만든다. 꺼져 있던 동안의 것도 12달 앞까지 만들어 `늦음` 으로 보인다. 같은 일의 같은 달에는 하나뿐이다(DB 의 UNIQUE). 만들지 못해도 홈은 뜨고 그 종류만 못 불러왔다고 적는다. 입력을 멈춘 동안에는 만들지 않는다.
- 자기 부서의 것만 보고 다른 부서는 404 다. 한 것으로 적는 것은 부서 사람 누구나(맡은 사람이 아니면 `대신 함`), 되돌리기는 7일 안에 한 사람·맡은 사람·부서장, 건너뛰기는 까닭과 함께 맡은 사람·부서장이 한다.
- 규칙을 고치면 아직 안 생긴 회차부터 바뀐다. 이달 회차가 이미 있으면 새 날짜는 다음 달부터다. 고치거나 그만두기 전에, 오늘까지 생겼어야 하는데 아직 없는 회차는 옛 규칙으로 먼저 만든다.
- 그만두면 내일부터의 회차는 `그만둠` 이 되고, 오늘 것과 지난 것은 남는다.
- 맡은 사람이 퇴사하거나 옮겨도 회차는 계속 생기고 부서장의 홈에 나온다. 이미 생긴 회차의 맡은 사람은 부서장이 그 회차에서 바꾼다.
- 기록: `routine.create`, `routine.edit`, `routine.stop`, `routine.run`(`{ kind }`). 이름과 글은 넣지 않는다. 회차가 저절로 생긴 것은 적지 않는다. 거부된 저장은 `denied` 다.
- 해 보기: `npm run sample:routines` 뒤에 `moon` 으로 연다. 지난달의 `비품 수량 세기` 가 `안 함` 이다. 경영지원팀에 같은 이름의 일이 있으면 넣지 않는다.
- 앞 편의 DB 를 이어 쓸 때는 `npm run db:migrate` 만 하면 된다.
- 한계: 날짜가 지나도 알려 주지 않는다. 이달 회차가 아직 없을 때 이미 지난 날로 고치면 이달 것이 바로 `늦음` 으로 생긴다. 건너뛴 것은 되돌릴 수 없고, 그만둔 일을 다시 시작할 수 없다. 적기를 두 번 누르면 같은 일이 둘 생긴다. 규칙을 언제 누가 고쳤는지는 기록에 남지만 앞의 내용은 남지 않는다. 회차의 날짜를 DB 에서 직접 고치는 것은 막지 않는다. 한꺼번에 만드는 데 2초가 넘으면 매번 되돌려져 생기지 않는다.

## 회의의 남은 일

지난 회의에서 하기로 한 일을 다음 회의의 맨 위에 다시 보여 준다(`/meetings`). 회의록에서 할 일을 따로 떼어 적고, 같은 회의 묶음에 새 회의를 적으면 그때 안 끝난 것이 모두 이어진다.

- **복사하지 않는다.** 할 일은 `meeting_actions` 에 한 줄이고 `meeting_carried` 가 가리킨다. 그래서 지난 회의를 열어도 지금 상태가 보인다. 날짜도 저절로 바꾸지 않는다.
- 묶음은 번호로 잇는다. **이름이 같아도 합치지 않는다.** 내가 참석한 적이 있는 묶음만 고를 수 있다.
- 할 일에는 무엇·누가·언제까지가 다 있어야 한다. 하나라도 빠지면 회의도 저장되지 않는다.
- 회의록은 참석자만 본다. 부서장이어도 404 다(`policy.js` 의 `canReadMeeting`). 새로 온 참석자는 이어진 일의 무엇·누가·언제까지·상태만 보고, 앞 회의로 가는 링크도 자기가 오기 전의 이력도 보이지 않는다.
- 끝내기, 안 하기로 하기, 날짜 바꾸기는 맡은 사람과 그 일이 있는 회의의 회의록을 적은 사람이 한다. 맡은 사람이 퇴사하면 `맡은 사람 없음` 으로 남아 이어지고, 회의록을 적은 사람이 자기가 적은 회의의 다른 참석자로 바꾼다.
- 늦음은 오늘이 아니라 그 회의의 날짜로 보고, 안 끝난 것에만 붙는다. 맨 위에 무엇을 보일지는 `src/meetings.js` 의 `carriedToShow` 하나가 정한다. 지금은 모두 나온다.
- 기록: `meeting.create`(`{ people, actions, carried }` 의 수), `meeting.edit`, `meeting.action`(`{ kind }`). 글과 이름은 넣지 않는다. 거부된 저장은 `denied` 다.
- 앞 편의 DB 를 이어 쓸 때는 `npm run db:migrate` 만 하면 된다.
- 한계: 묶음을 고르지 않고 같은 이름을 새로 적으면 이어지지 않고, 나중에 합칠 수 없다. 잘못 넣은 참석자를 빼거나 끝낸 일을 되돌릴 수 없다. 회의록을 고치면 앞의 글은 남지 않는다. 날짜가 지나도 알려 주지 않는다. 자료 전부 꺼내기의 묶음에는 회의록이 들어간다.

## 교육 신청과 대기

교육 신청을 앱에서 받는다(`/courses`). 확정된 사람이 취소하면 **같은 트랜잭션 안에서** 대기 1번이 확정된다.

- 경영지원팀이 만들고, 만든 사람이 담당이다. 재직자는 누구나 보고 자기 이름으로만 신청한다.
- 순서는 서버에 저장된 순서(신청의 `id`)다. 순번은 저장하지 않고 볼 때마다 센다. 다시 신청하면 새 줄이라 맨 뒤다.
- 누가 올라가는지는 `src/courses.js` 의 `whoMovesUp` 하나가 정한다. 취소, 정원 늘리기, 퇴사 처리가 모두 이것을 쓴다. 신청 마감 뒤에 난 자리도 대기자에게 간다.
- 취소는 교육 전날까지 된다. 대기자가 취소하면 뒤의 순번만 당겨진다. 두 번 눌러도 한 명만 올라간다.
- **잠그는 순서**: 사람의 신청 자물쇠 → 교육 줄(번호 순서) → 사용자 줄. 퇴사 처리도 사용자 줄보다 교육 줄을 먼저 잠근다.
- 퇴사 처리와, 오지 않은 새 직원의 계정 막기에서 앞으로의 신청이 취소되고 대기자가 올라간다.
- **알려 주는 것은 앱의 홈뿐이다.** 그 교육 화면을 열면 빠지고 `seen_at` 이 남는다. 담당의 화면에는 아직 안 본 사람이 따로 보인다. 그 사람에게는 담당이 직접 연락한다.
- 본인에게는 `확정` 이나 `대기 N번` 만, 명단과 이력은 담당에게만 보인다. 신청 이유도 취소한 까닭도 묻지 않는다.
- 담당은 정원을 늘리거나 까닭을 적고 교육을 취소한다. 이름·날짜·장소·마감일·대기 인원을 고치는 화면은 없다.
- 이력(`course_events`)은 추가만 된다. 저절로 올라간 것은 `actor_id` 가 비어 있고 `cause_id` 가 까닭이 된 취소나 정원 늘리기를 가리킨다.
- 기록: `course.create`, `course.signup`, `course.cancel`, `course.promote`(누가는 비어 있다), `course.seats`, `course.off`. 이름과 글은 넣지 않는다. 403 은 `denied` 다.
- 앞 편의 DB 를 이어 쓸 때는 `npm run db:migrate` 만 하면 된다.
- 한계: 앱을 안 열면 확정된 것을 모른다. 전날 저녁에 난 자리도 바로 넘어가므로 모르고 못 올 수 있다. 담당이 퇴사하면 명단을 보거나 정원을 늘리거나 교육을 취소할 사람이 없다. 잘못 적은 교육은 취소하고 다시 만들어야 하고, 만들기를 두 번 누르면 둘 생긴다. DB 에서 정원이나 날짜를 직접 고치는 것은 막지 않고, 그렇게 난 자리는 다음 취소나 정원 늘리기 때 채워진다. 기록 화면을 보는 감사 담당은 누가 신청하고 취소했는지 안다.

## 회사로 온 택배

도착한 것을 적어 두면 받을 사람의 홈에 나오고, 다른 사람이 가져가면 누가 언제 가져갔는지 받을 사람에게 보인다(`/parcels`).

- 적는 것은 받을 사람, 종류(택배·우편·등기), 둔 곳, 도착한 날뿐이다. **보낸 사람, 내용물, 송장 사진은 적는 칸이 없다.** 개인 물건일 수 있어서다. 적는 것은 재직자 누구나 한다.
- 상태는 넷이다: `here`(둔 곳에 있음), `held`(다른 사람이 대신 가지고 있음), `done`(본인이 받음), `back`(돌려보냄). **대신 가져간 사람은 끝낼 수 없다.** 받을 사람이 `받았음` 을 눌러야 끝난다.
- 가져갈 수 있는 사람은 받을 사람과, 지금 같은 부서인 재직자다. `policy.js` 의 `canTakeParcel` 하나가 정하고 화면의 단추와 저장이 같이 쓴다. 상태와 퇴사는 `src/parcels.js` 가 본다.
- 받을 사람이 퇴사하면 아무도 가져갈 수 없고(409), 경영지원팀이 까닭을 적고 돌려보낸다. 저절로 돌려보내지 않는다.
- 잘못 가져갔으면 가져간 사람이 `여기 다시 둠` 으로 되돌린다. 두 기록이 모두 남는다. 본인이 받은 것은 되돌리지 않는다.
- 보는 사람: 받을 사람, 적은 사람, 지금 가지고 있는 사람, 경영지원팀. 같은 부서 사람은 안 끝난 것과 자기가 가져간 적이 있는 것만 본다. 나머지는 404 다(`canSeeParcel`).
- 거절하는 순서: 볼 수 없으면 404 → 지금 상태에서 아무도 못 하면 409 → 이 사람이 못 하면 403 → 옛 화면이면 409 → 틀린 값이면 400. 동시에 눌러 늦은 사람은 409 와 함께 누가 가져갔는지 본다.
- 도착한 지 7일을 넘기면(8일째부터) `오래 있음` 이 붙는다. 알릴 뿐이다.
- 이력(`parcel_events`)은 추가만 된다. 기록: `parcel.create`, `parcel.event`(`{ kind }`). 이름, 둔 곳, 까닭은 넣지 않는다. 거부된 저장은 `denied` 다.
- 앞 편의 DB 를 이어 쓸 때는 `npm run db:migrate` 만 하면 된다.
- 해 보기: `npm run sample:parcels` 뒤에 `lee` 로 `우리 부서에 온 것` 을 연다. `kim` 의 등기와 택배가 있다. `lee` 의 것은 9일 전에 와서 `오래 있음` 이다.
- 한계: 앱은 물건이 실제로 거기 있는지, 누른 사람이 정말 가져갔는지 모른다. 메일이나 문자는 가지 않는다. 내가 대신 가지고 있는 것, 내가 적은 것, 끝난 것을 모아 보는 목록은 없다. 받을 사람을 잘못 적으면 고칠 수 없어 경영지원팀이 돌려보냄으로 끝내고 새로 적어야 한다. 받을 사람과 대신 가져간 사람이 모두 퇴사하면 끝낼 방법이 없다. 같은 부서 사람이 옛 화면에서 이미 본인이 받은 것을 누르면, 동시에 누른 것이 아닌 한 409 가 아니라 404 를 본다. 둔 곳과 까닭에 보낸 사람이나 내용물을 적는 것은 막지 못한다.

## 전화 메모

대신 받은 전화를 적으면 받을 사람의 홈에 나오고, 본 것과 다시 건 것과 마친 것이 따로 남는다(`/memos`). 적는 것은 재직자 누구나 한다.

- 상태는 넷이다: `wait`(아직 안 걸었음), `tried`(걸었는데 안 받음. 몇 번째인지 센다), `done`(마쳤음), `drop`(적은 사람이 거둠). **`봤음` 은 상태가 아니다.** 받을 사람이 단추를 눌러야 적히고, 눌러도 홈에 남는다. 받을 사람이 걸었다고 적으면 본 것으로 함께 적히고, 이력에 `봤음` 줄을 따로 만들지는 않는다.
- **받을 사람이 2시간(`BACKUP_AFTER_MIN`) 동안 안 보면 대신 챙길 사람에게도 보인다.** 딱 2시간부터다. 그 전과, 받을 사람이 본 뒤에는 404 다. 이미 걸었다고 적은 대신 챙길 사람에게는 계속 보인다. 받을 사람이 퇴사했으면 바로 보인다. `src/phone-memos.js` 의 `backupTurn` 하나가 정하고 목록, 홈, 메뉴의 숫자, 저장이 같이 쓴다.
- 끝난 메모는 지금이 아니라 끝난 때를 기준으로 본다. 차례가 오기 전에 거둔 메모가 2시간 뒤에 대신 챙길 사람에게 나타나지 않는다.
- 보는 사람: 받을 사람, 적은 사람, 차례가 된 대신 챙길 사람. 부서장도 경영지원팀도 아니다. 나머지는 404 다.
- 받을 사람과 대신 챙길 사람이 모두 퇴사하면 적은 사람에게 `챙길 사람이 없음` 이 보이고, 거둘 수 있다.
- 거절하는 순서: 볼 수 없으면 404 → 지금 상태에서 안 되면 409 → 이 사람이 못 하면 403 → 옛 화면이면 409. 보이던 메모를 대신 챙길 사람이 옛 화면에서 눌렀는데 그 사이에 받을 사람이 봤으면 404 가 아니라 409 와 까닭이다.
- 마치거나 거둔 지 30일(24시간씩)이 지나면 전화한 사람, 번호, 용건을 지운다. 목록을 열 때와 앱을 켤 때 한다. 입력을 멈춘 동안에는 지우지 않는다. 아직 못 지웠어도 화면에는 나오지 않는다. 누가 언제 마쳤는지는 남는다. 30일은 이 예제의 숫자이고 회사가 정한다.
- 이력(`phone_memo_events`)은 추가만 된다. 기록: `memo.create`, `memo.event`(`{ kind }`), `memo.forget`(`{ count }`). 이름, 번호, 용건은 넣지 않는다. 거부된 저장은 `denied` 다.
- 앞 편의 DB 를 이어 쓸 때는 `npm run db:migrate` 만 하면 된다.
- 해 보기: `npm run sample:memos` 뒤에 `lee` 로 `전화 메모` 의 `내가 대신 챙길 것` 을 연다. 3시간 전에 적은 한 건만 있다. `kim` 의 홈에는 세 건이 모두 있다.
- 한계: **앱은 전화를 걸지 않고, 정말 걸었는지도 모른다.** 메일이나 문자는 가지 않는다. 받을 사람이 `봤음` 만 누르고 안 걸면 대신 챙길 사람에게 다시 보이지 않는다. 2시간은 밤과 휴일에도 흐르고, 받을 사람이 휴가인지 보지 않는다. 언제까지 다시 걸지가 2시간보다 이르면 늦은 뒤에야 대신 챙길 사람에게 보인다. 홈은 날짜만 보므로 오늘 안에서 시각이 지난 것은 전화 메모 화면에서만 `늦음` 이다. 잘못 적은 것과 잘못 누른 `마쳤음` 은 고치거나 되돌릴 수 없다. 대신 챙길 사람만 퇴사하면 바꿔 줄 방법이 없다. 용건에 주민번호나 카드 번호를 적는 것은 막지 못한다. 지운 글은 그 전에 만든 백업과 꺼낸 자료에는 남아 있다. 목록에 쪽 나누기가 없다.

## 커피 주문

각자 메뉴와 온도와 크기를 고르고, 마감하면 같은 것끼리 묶인 주문표와 각자 낼 돈이 나온다(`/drinks`). 여는 것은 재직자 누구나 하고, 연 사람이 모으는 사람이다.

- 고르는 것은 음료 하나거나 `안 마심` 이다. **`안 마심` 과 `아직 안 고름` 은 다르다.** 둘 다 주문표에 없고, 안 고른 사람은 이름이 보인다. 온도는 미리 골라 두지 않는다.
- 묶는 것은 `src/drinks.js` 의 `orderSheet` 하나다. 메뉴와 온도가 같으면 한 줄이고, 크게가 섞여 있으면 옆에 적는다. 화면과 복사할 글이 같이 쓴다. 주문표와 낼 돈은 저장하지 않고 볼 때마다 센다.
- **마감하는 때가 되면 누르지 않아도 마감이다.** 딱 그때부터다. 그 뒤 처음 열거나 저장할 때 `closed`, 1차로 한 번만 적는다. 입력을 멈춘 동안에는 적지 않지만 화면에는 마감으로 보인다.
- 마감 뒤에는 모으는 사람만, 이미 음료를 고른 사람의 것을 까닭과 함께 바꾼다. 바꿀 때마다 차수가 하나 오르고, 바뀐 사람의 홈에 `봤음` 을 누를 때까지 나온다. 모으는 사람이 자기 것을 바꾼 것은 알리지 않는다.
- 보는 사람은 답할 사람뿐이다. 나머지는 404 다. 거절하는 순서: 볼 수 없으면 404 → 지금 상태에서 안 되면 409 → 모으는 사람이 아니면 403 → 옛 화면이면 409 → 적은 것이 틀리면 400.
- 마감 전에 퇴사한 사람은 빠지고, 마감 뒤에 퇴사한 사람의 것은 남는다. 마감하는 때가 지났는데 아직 아무도 안 연 모음은 퇴사 처리(`src/org.js`)가 먼저 마감으로 적는다.
- 여럿이 함께 고르면 모두 저장된다. `rev` 는 모으는 사람의 일에만 쓴다. 메뉴와 값, 주문했거나 취소한 뒤에 고른 것이 바뀌지 않는 것은 DB 트리거도 막는다.
- 기록: `drink.create`, `drink.event`(`{ kind }`: `choose`, `close`, `change`, `ordered`, `cancel`, `seen`). 저절로 된 마감은 누구라고 적지 않는다. 이름과 고른 것은 넣지 않는다. 거부된 저장은 `denied` 다.
- 앞 편의 DB 를 이어 쓸 때는 `npm run db:migrate` 만 하면 된다.
- 해 보기: `npm run sample:drinks` 뒤에 `lee` 로 `커피 주문` 의 `오후 커피` 를 연다. 주문표가 세 줄, 모두 6잔 21,000원이고, `yoon` 은 아직 안 골랐다.
- 한계: **앱은 주문도 결제도 하지 않는다.** 복사할 글에는 크기가 없어 크게 고른 잔은 따로 말해야 한다. 마감 뒤에 바뀐 사람은 앱을 열어야 알고, 바뀌기 전에 무엇이었는지는 남지 않는다. 본인에게 물어봤는지는 앱이 모른다. 모으는 사람이 퇴사하면 때가 되어 마감은 되지만 주문했음이나 취소를 누를 사람이 없다. 답할 사람을 나중에 더하거나 뺄 수 없다. 마감과 `주문했음` 은 되돌릴 수 없다. 목록에 쪽 나누기가 없다.

## 고장 신고

같은 기계의 같은 증상은 여러 명이 신고해도 한 건으로 모이고, 고쳤다고 적으면 겪은 사람 모두의 홈에 나온다(`/faults`). 신고는 재직자 누구나, 기계 넣기(`/machines`)와 `고쳤음`, `떼어 냄` 은 경영지원팀만 한다.

- **묶는 기준은 기계와 증상이다.** 안 끝난 건이 있으면 늘 거기로 들어간다. 신고, 고쳤음, 떼어 냄은 기계 줄부터 잠그고, 안 끝난 건이 하나뿐인 것은 DB 의 부분 UNIQUE 도 막는다. `etc`(그 밖)는 묶지 않는다. 같은 사람이 같은 글로 60초 안에 또 보내면 처음 것으로 간다.
- 한 사람은 한 건에 한 번만 센다. 또 신고하면 한 줄만 새것으로 바뀐다. 비워 보내면 앞의 한 줄이 지워진다.
- 고쳤다고 한 때부터 `REOPEN_DAYS`(1일, 24시간) 안에 또 신고하면 앞의 건을 다시 연다. 딱 24시간부터는 새 건이다. 정하는 것은 `src/faults.js` 의 `reopensPrevious` 하나다. 앞의 `고쳤음` 과 적은 글은 이력에 남고, 다음에 고치면 모두에게 다시 나온다.
- `고쳤습니다` 는 본인이 `확인했음` 을 눌러야 홈에서 사라진다. 여는 것만으로는 그대로다.
- 떼어 냄은 한 사람을 다른 증상의 건으로 옮긴다. 앞의 건 이력에는 처리한 사람의 `split`, 옮겨 간 건에는 옮겨진 사람의 `report` 나 `join` 이 남는다. 고친 건을 다시 열지는 않는다.
- 이름과 한 줄은 본인과 경영지원팀에게만 보인다. 나머지에게는 이름을 화면을 그리는 쪽에 넘기지도 않는다. 이력에서 남은 `한 사람`, 처리한 사람은 `경영지원팀` 으로 나온다.
- 거절하는 순서: 없으면 404 → 지금 상태에서 안 되면 409 → 할 수 없는 사람이면 403 → 옛 화면이면 409 → 적은 것이 틀리면 400. 기계 화면은 경영지원팀이 아니면 언제나 403 이다.
- 기록: `fault.report`(`{ joined }`. 이미 있는 건으로 갔으면 true), `fault.event`(`{ kind }`: `fix`, `split`, `told`), `machine.create`, `machine.active`. 이름과 글은 넣지 않는다. 거부된 저장은 `denied` 다.
- 앞 편의 DB 를 이어 쓸 때는 `npm run db:migrate` 만 하면 된다.
- 해 보기: `npm run sample:faults` 뒤에 `lee` 로 `고장 신고` 를 연다. 2층 프린터의 종이 걸림이 다섯 명이다. `moon` 으로 `고쳤음` 을 적으면 다섯 명의 홈에 `고쳤습니다` 가 나온다.
- 한계: **앱은 정말 고쳐졌는지 모른다.** 메일이나 문자는 가지 않아 앱을 열어야 안다. 증상을 다르게 고르면 같은 고장도 두 건이 된다. `그 밖` 은 내용이 남에게 보이지 않아 같은 일이 여러 건 쌓일 수 있고, 늘 한 명이라 다른 증상으로 옮길 수도 없다. 화면을 열어 둔 사이에 다시 열리고 또 고쳐졌으면, 옛 화면에서 누른 `확인했음` 이 새로 고친 것의 확인이 된다. 잘못 누른 `고쳤음` 은 되돌릴 수 없고, 기계의 번호, 이름, 있는 곳은 고칠 수 없다. 퇴사한 사람도 몇 명에 남는다. 고친 글에 이름을 적는 것은 막지 못한다. 목록에 쪽 나누기가 없다.

## 방문 손님

오늘 올 손님과 온 손님이 보이고, 온 날이 지났는데 나간 것을 적지 않은 기록만 따로 나온다(`/visits`). 예정은 재직자 누구나, 예정 없이 온 사람(`지금 옴`)은 경영지원팀만 적는다.

- 적는 것은 손님 이름, 소속, 만날 사람, 오기로 한 날(오늘부터 60일 안)과 때뿐이다. **신분증 번호, 전화번호, 얼굴 사진, 방문 목적은 적는 칸이 없다.** 손님이 직접 쓰는 화면도 없다.
- 보는 사람은 만날 사람, 적은 사람, 경영지원팀이다. 다른 사람에게는 404 다. `왔음` 과 `나감` 은 만날 사람과 경영지원팀, `취소` 는 볼 수 있는 사람 모두가 누른다.
- **나간 확인이 빠짐**(`isMissing`): 온 날(한국 날짜)이 지났는데 아직 `in` 인 것. 오늘 온 것은 아니다. 메뉴의 숫자와 홈이 같은 함수를 쓴다. 나간 때를 적거나 `모름` 을 눌러야 끝나고, 비워 보내면 400 이다. 누가 언제 확인했는지는 나간 때와 따로 남는다.
- `왔음` 은 오기로 한 그날에만 된다(아니면 409). 지난 예정은 `안 온 것으로 보임` 이라고 나오고 저절로 취소되지 않는다.
- **지울 때가 된 기록**(`/visits/expired`, 경영지원팀만): 나간 날(모르면 확인한 날), 취소한 날, 오지 않았으면 오기로 한 날부터 90일(`KEEP_DAYS`)이 지난 것. 정하는 것은 `src/visits.js` 의 `isExpired` 하나다. 나간 확인이 빠진 것은 넣지 않고, DB 의 트리거도 지우지 못하게 막는다.
- 지우는 것은 사람이 누른다. 누르기 전에 본 것과 지금 지울 것이 하나라도 다르면 아무것도 지우지 않고 다시 보여 준다(409). 지우면 줄이 없어지고, `visit_purges` 에 몇 건을 언제 누가 지웠는지만 남는다.
- **90일은 이 예제의 숫자이고 법으로 정한 기간이 아니다.** 왜 모으는지, 얼마나 두는지 회사가 정해 손님에게 알려야 한다. 이미 만든 백업에는 그 백업을 지울 때까지 남는다. 자료 전부 꺼내기에도 방문 기록이 들어가고, 꺼내 둔 파일에는 그 파일을 지울 때까지 남는다.
- 거절하는 순서: 볼 수 없으면 404 → 지금 상태에서 안 되면 409 → 할 수 없는 사람이면 403 → 옛 화면이면 409 → 적은 것이 틀리면 400.
- 기록: `visit.create`, `visit.event`(`{ kind }`: `in`, `out`, `cancel`), `visit.purge`(`{ count }`). 이름과 소속은 넣지 않는다. 거부된 저장은 `denied` 다.
- 앞 편의 DB 를 이어 쓸 때는 `npm run db:migrate` 만 하면 된다.
- 해 보기: `npm run sample:visits` 뒤에 `moon` 으로 `방문 손님` 의 `나간 확인 필요` 를 연다. 어제 온 한 건만 있다. `지울 때가 된 기록` 에는 100일 전에 나간 한 건만 있다.
- 한계: **앱은 손님이 어디 있는지 모른다.** 불이 났을 때 건물에 누가 있는지 세는 명단으로 쓸 수 없다. `나감` 을 안 누르면 다음 날에야 빠진 것으로 나온다. 메일이나 문자는 가지 않는다. 적은 것은 고칠 수 없고, 잘못 누른 `왔음`, `나감`, `취소` 는 되돌릴 수 없다. 이름이나 소속 칸에 전화번호나 방문 목적을 적는 것은 막지 못한다. 아무도 `지우기` 를 누르지 않으면 90일이 지나도 남는다. 지운 뒤에도 감사 기록에는 그 방문의 번호와 누가 무엇을 눌렀는지가 남는다(이름은 없다). 목록에 쪽 나누기가 없다.

## 재직증명서

직원이 고른 항목으로 재직증명서를 내주고(`/certificates`), 받은 곳에서 번호와 확인 글자를 넣으면 우리가 낸 기록이 있는지 보인다(`/verify`). **연습용이다. 실제로 쓸 수 없다.**

- 신청은 본인만, 한 번에 하나. 부서, 직책, 입사일 가운데 고른 것만 증명서에 적는다. 이름과 낸 날은 늘 들어간다. 어디에 내는지는 묻지 않는다.
- 내주기, 돌려보내기, 취소는 경영지원팀이 한다. 본인 것은 다른 경영지원팀 사람이 한다. 보는 사람은 본인과 경영지원팀이고, 다른 사람에게는 404 다.
- **내준 때의 이름, 부서, 직책, 입사일이 굳는다**(`snapshot`). 나중에 부서를 옮겨도 이미 낸 것은 그대로다. 낸 것은 취소한 뒤에도 고치거나 지울 수 없고, DB 의 트리거도 막는다. 틀렸으면 취소하고 다시 낸다. 내주기 전에 퇴사했거나 고른 입사일이 없어졌으면 409 다.
- 번호(`C-2027-0001`)는 낸 해마다 1부터다. 순서대로라 짐작할 수 있어서, `crypto` 로 만든 확인 글자 8자가 같이 붙는다(`0 O 1 I L` 은 쓰지 않는다).
- **확인 화면**은 로그인 없이 열린다. 둘 다 맞을 때만 `낸 기록이 있음`(낸 날과 가린 이름), `회사가 취소함`, `확인되는 기간이 지남` 가운데 하나로 답한다. 틀리면 무엇이 틀렸는지 알려 주지 않고, 답의 번호도 200 으로 같다. 로그인한 사람이 열어도 메뉴와 이름이 나오지 않는다. `noindex` 를 붙인다.
- 확인되는 기간은 낸 날부터 90일(`LOOKUP_DAYS`)이고, 정하는 것은 `src/certificates.js` 의 `lookupOpen` 하나다. **증명서가 유효한 기간이 아니다.** 취소가 기간보다 먼저다.
- 한 인터넷 주소(IP)에서 10분 동안 10번 틀리면 429 다. 맞는 것을 넣어도 429 이고, 막힌 동안의 것은 세지 않는다. 앱에 직접 이어진 상대의 주소만 보고 `X-Forwarded-For` 는 믿지 않는다. 틀린 때와 주소만 `certificate_tries` 에 두고, 하루가 지난 것은 앱을 켤 때와 누가 확인할 때 지운다. 백업과 자료 꺼내기에는 넣지 않는다.
- 자료 꺼내기에 확인 글자(`code`)는 넣지 않는다. 백업에는 들어 있다.
- 거절하는 순서: 볼 수 없으면 404 → 지금 상태에서 안 되면 409 → 할 수 없는 사람이면 403 → 옛 화면이면 409 → 적은 것이 틀리면 400.
- 기록: `cert.ask`, `cert.event`(`{ kind }`: `open`, `print`, `issue`, `refuse`, `withdraw`, `revoke`), `cert.verify`(`{ result }`, 누구인지와 무엇을 확인했는지는 없다). 이름, 번호, 확인 글자는 넣지 않는다. 막혀서 429 로 답한 것은 기록하지 않는다. 누구나 보낼 수 있어 끝없이 쌓이기 때문이다.
- 앞 편의 DB 를 이어 쓸 때는 `npm run db:migrate` 만 하면 된다.
- 해 보기: `npm run sample:certs` 가 번호와 확인 글자 셋을 찍는다. 로그아웃하고 `/verify` 에 넣는다. 오늘 낸 것과 45일 전에 낸 것은 기록이 있다고 나오고, 100일 전에 낸 것은 기간이 지났다고 나온다.
- 한계: **확인된다는 것은 그날 우리가 냈다는 기록이 있다는 뜻뿐이다.** 지금도 다니는지, 종이의 다른 글자가 안 바뀌었는지는 모른다. 종이를 본 사람은 누구나 번호와 글자로 확인할 수 있다. 앞에 프록시를 두면 모두 프록시의 주소 하나로 보여, 한 사람이 10번 틀리면 모두 막힌다. 그때는 믿을 프록시를 정해 코드를 바꿔야 한다. 주소를 바꿔 가며 하는 것은 막지 못한다. 입력을 멈춘 동안(백업, 새 버전 올리기)에는 확인도 503 이고, 그 화면에 멈춘 까닭이 나온다. 돌려보내거나 취소한 사람은 화면에 안 나오고 감사 기록에만 있다. 증명서에 적히는 확인 주소는 그 화면을 연 주소를 따른다. `localhost` 로 열어 뽑으면 밖에서 열 수 없는 주소가 적힌다. 퇴사한 사람에게 내주는 기능이 없다. 메일이나 문자는 가지 않는다. 목록에 쪽 나누기가 없다.

## 날짜 모으기

날짜 후보를 올리면 각자 되는 날을 누르고, **모두 되는 날만** 남는다(`/polls`). 여는 것은 재직자 누구나 한다.

- 적는 것은 제목, 날짜 후보(2~10개, 오늘부터 60일 안), 답할 사람(나까지 30명), 꼭 와야 하는 사람(한 명부터), 언제까지 답할지뿐이다. 연 뒤에는 꼭 와야 하는 사람만 바꿀 수 있다.
- 남는 날짜를 정하는 것은 `src/date-polls.js` 의 `dayStates` 하나다: `ok`(모두 됨), `wait`(안 된다는 사람은 없고 기다리는 중), `out`(안 된다는 사람이 있음). 화면, 홈, 정하는 저장이 같이 쓴다. **답 안 한 사람은 되는 것으로 치지 않고**, 누구인지 이름으로 보인다.
- **꼭 와야 하는 사람은 표시일 뿐이다.** 남는 날짜는 답할 사람 모두로 센다.
- 이름이 보이는 투표다. 누가 어느 날짜에 안 되는지 답할 사람 모두에게 보인다. 안 되는 까닭은 묻지 않고 적는 칸도 없다.
- 답하는 날이 지나면 누르지 않아도 끝난 것으로 읽는다. 저장된 `status` 는 `open` 그대로이고 이력에도 남지 않는다. 여는 사람이 먼저 끝낼 수도 있다. 다시 열지는 못한다.
- 정하는 것은 끝나기 전에도 된다. `out` 인 날짜는 까닭을 적어야 하고, 저장하는 순간의 답으로 다시 본다. 남는 날짜면 적은 까닭은 저장하지 않는다. **날짜만 정한 것이고 회의실이나 일정은 잡히지 않는다.**
- 퇴사한 사람은 답도 기다리는 것도 세지 않는다. 정한 뒤에도 날짜마다의 표는 지금 재직자로 세지만, 정한 날과 까닭은 그대로다. 꼭 와야 하는 사람이 모두 퇴사했으면 다시 정하기 전에는 날짜를 정할 수 없다(409).
- **여는 사람이 퇴사하면 끝내거나 정할 사람이 없다. 새로 여는 수밖에 없다.**
- 보는 사람은 답할 사람뿐이다. 나머지는 404 다. 거절하는 순서: 볼 수 없으면 404 → 지금 상태에서 안 되면 409 → 여는 사람이 아니면 403 → 옛 화면이면 409 → 적은 것이 틀리면 400.
- 답하는 것과 정하는 것은 같은 줄(`date_polls`)을 먼저 잠근다. `rev` 는 여는 사람의 일에만 쓰고, 답하는 것으로는 오르지 않는다. 후보가 바뀌지 않는 것, 정한 뒤에 답이 바뀌지 않는 것, 이력을 고치지 못하는 것은 DB 트리거도 막는다.
- 기록: `poll.create`, `poll.event`(`{ kind }`: `answer`, `must`, `close`, `decide`, `cancel`). 제목과 이름, 누가 언제 안 되는지는 넣지 않는다. 거부된 저장은 `denied` 다.
- 앞 편의 DB 를 이어 쓸 때는 `npm run db:migrate` 만 하면 된다.
- 해 보기: `npm run sample:polls` 뒤에 `lee` 로 `날짜 모으기` 의 `봄 전시회 준비 회의` 를 연다. 여덟 명이 모두 답했는데 닷새 모두 안 되는 사람이 있어 `모두 되는 날이 없습니다` 라고 나온다.
- 한계: **앱은 그날 정말 올 수 있는지 모른다.** 연차나 부서 달력과 맞춰 보지 않는다. 답 안 한 사람이 있는 날(`wait`)은 까닭 없이도 정할 수 있다. 이미 지난 날짜도 표시만 하고 정하는 것을 막지 않는다. 꼭 와야 하는 사람을 누구에서 누구로 바꿨는지는 이력에 없고, 누가 언제 바꿨는지만 있다. 회의실은 30일 뒤까지만 예약되므로 그보다 먼 날로 정하면 바로 잡을 수 없다. 까닭 칸에 남의 사정을 적는 것은 막지 못한다. 메일이나 문자는 가지 않아 정한 것도 앱을 열어야 안다. 목록에 쪽 나누기가 없다.

## 도장 쓴 기록

어느 서류에 몇 부 찍겠다고 먼저 확인받고, 실제로 찍은 것을 따로 적어 **허락과 다른 것**이 보이게 한다(`/stamps`). 신청은 재직자 누구나 한다.

- 연습용 업무 도장 하나만 다룬다. 법인인감과 은행에 낸 도장은 다루지 않는다. 도장 그림과 서류 파일은 앱에 없다. 도장을 가져가고 돌려놓는 것은 비품 빌려 쓰기를 쓴다.
- 상태는 `asked`(확인 기다림) → `ready`(찍어도 됨) → `used`(찍었다고 적음)이고, `refused` 와 `cancelled` 로 끝날 수 있다. **`ready` 는 찍었다는 뜻이 아니다.**
- 찍어도 되는지는 `src/stamps.js` 의 `mayStamp` 하나가 정한다. 지금은 도장 담당(경영지원팀)의 확인만 본다. 화면과 저장이 같이 쓰고, 상태가 `ready` 인지도 함께 본다(`canStampNow`). 자기 신청은 자기가 확인하거나 돌려보내지 못한다.
- 허락과 다른지는 `isMismatch` 하나다. 부수만 견준다. 다르면 까닭을 적어야 하고, 도장 담당이 `봤음` 을 누를 때까지 `허락과 다름` 에 모인다. 마지막으로 부수를 적은 사람은 누르지 못한다. 부수가 같으면 적은 까닭은 저장하지 않는다.
- 서류 이름, 몇 번째 것인지, 받는 곳, 부수를 고치면 앞의 확인을 쓰지 못하고 `asked` 로 돌아간다. 찍을 날만 고치면 그대로다. 그때마다의 네 가지는 이력에 남는다.
- 잘못 적은 부수는 지우지 않고 도장 담당이 `바로잡음` 으로 고친다. 앞의 수는 이력에 남고 `봤음` 은 풀린다. 찍은 날은 고칠 수 없다.
- 찍기로 한 날이 지난 `ready` 는 `찍었는지 확인 필요` 라고 나온다. 저절로 그만두지 않는다.
- 보는 사람은 신청한 사람, 신청한 때 부서의 지금 부서장, 경영지원팀이다. 나머지는 404 다. 거절하는 순서: 볼 수 없으면 404 → 지금 상태에서 안 되면 409 → 할 수 없는 사람이면 403 → 옛 화면이면 409 → 적은 것이 틀리면 400.
- 상태가 정한 길로만 가는 것, 서류가 바뀌면 확인이 풀리는 것, 신청을 지우지 못하는 것, 이력을 고치지 못하는 것은 DB 트리거도 막는다.
- 기록: `stamp.create`, `stamp.event`(`{ kind }`). 서류 이름, 받는 곳, 까닭은 넣지 않는다. 거부된 저장은 `denied` 다.
- 앞 편의 DB 를 이어 쓸 때는 `npm run db:migrate` 만 하면 된다.
- 해 보기: `npm run sample:stamps` 뒤에 `lee` 로 `도장` 을 연다. 셋 가운데 `전시회 참가 신청서` 만 허락은 2부, 찍은 것은 3부다. `yoon` 이나 `moon` 의 홈에 살펴볼 것으로 나온다.
- 한계: **찍은 부수와 날은 사람이 적은 것이다.** 적지 않고 찍은 것, 다른 서류에 찍은 것은 앱이 모른다. 이 기록은 계약의 효력이나 찍을 권한을 보증하지 않는다. `적음` 에 나오는 사람은 적은 사람이지 찍은 사람이 아닐 수 있다. 부수가 같으면 찍은 날이 예정과 달라도 모이지 않는다. 신청한 사람이 퇴사하면 그만둘 사람이 없다. 찍지 않은 `ready` 는 남아 있고, 홈에는 누구에게도 나오지 않는다. 경영지원팀에 한 사람뿐이면 그 사람의 신청을 확인할 사람이 없다. 메일이나 문자는 가지 않는다. 목록에 쪽 나누기가 없다.

## 유료 프로그램의 자리

자리마다 값을 내는 프로그램에서 **다시 볼 자리**가 왜 다시 볼 자리인지와 함께 나온다(`/services`, 경영지원팀만). 자리를 가진 사람은 `내 자리`(`/my-seats`)에서 마지막으로 쓴 날을 답한다.

- 원화이고, 달마다 내고, 자리마다 값이 같은 것만 다룬다. 비밀번호와 결제 카드를 적는 칸은 없다.
- **앱에 적어도 그 프로그램의 계정이 막히거나 돈이 줄지 않는다.** 사람이 그 프로그램에서 한 다음에 적는다.
- 까닭은 셋이다: `left`(퇴사한 사람), `idle`(본인이 답한 마지막으로 쓴 날부터 90일을 넘음. `받은 뒤로 안 씀` 이면 받은 날부터), `empty`(빈자리). 앞의 둘은 `src/services.js` 의 `seatReason` 하나가 정하고 기준은 `IDLE_DAYS` 다. 퇴사가 먼저라 한 자리는 한 번만 센다.
- **답이 없는 것은 안 쓴다는 뜻이 아니다.** `아직 답 없음` 으로 따로 센다. 돈은 `다시 볼 자리의 한 달 값` 이라고만 적는다.
- `물어보기` 는 그때 자리를 가진 재직자의 홈에 나온다. 그 뒤에 적은 자리는 받은 날이 앞이어도 다음에 물어볼 때부터다(이력의 `assign` 시각으로 본다). 새로 답할 때까지 앞의 답을 쓴다.
- `그대로 둠` 은 적은 날을 넣어 30일 동안 아래로 내려간다. 수와 돈에서는 빼지 않는다. `kept_until` 은 아래에 있는 마지막 날이다. `오래 안 씀` 을 보고 적은 것은 그 사람이 퇴사하면 쓰지 않는다(`kept_why`).
- 저절로 거두지 않는다. 퇴사 처리 화면에는 가진 자리의 수가 보인다(경영지원팀인 시스템 관리자에게만). 맡은 사람이 퇴사했거나 부서를 옮겼으면 그 사람 홈에 갈 것이 경영지원팀 모두에게 나온다.
- 거절하는 순서: 볼 수 없으면 404 → 지금 상태에서 안 되면 409 → 옛 화면이면 409 → 적은 것이 틀리면 400. 준 자리보다 적게 고치는 것과 이미 가진 사람에게 또 주는 것은 적은 것을 읽은 다음의 409 다. 답하기는 `rev` 를 올리지 않는다.
- 거둔 자리를 바꾸지 못하는 것, 프로그램과 자리를 지우지 못하는 것, 이력을 고치지 못하는 것은 DB 트리거도 막는다. 준 자리가 산 자리를 넘지 않는 것은 앱이 프로그램 줄을 잠그고 센다.
- 기록: `service.create`, `service.event`(`{ kind }`). 이름, 값, 까닭은 넣지 않는다. 거부된 저장은 `denied` 다.
- 앞 편의 DB 를 이어 쓸 때는 `npm run db:migrate` 만 하면 된다.
- 해 보기: `npm run sample:services` 뒤에 `moon` 으로 `가온 그림판` 을 연다. 다시 볼 자리가 다섯(퇴사 1, 오래 안 씀 2, 빈자리 2), 110,000원이다. `jung` 의 홈에는 답할 것이 나온다.
- 한계: **앱은 실제로 썼는지, 그 프로그램에 계정이 몇 개인지 모른다.** 답을 안 하면 오래 안 쓴 자리도 나오지 않는다. 계속 쓰고 있어도 다시 답하지 않으면 91일째에 `오래 안 씀` 이 된다. 저절로 물어보지 않는다. 프로그램의 이름은 고칠 수 없고, 그만 쓰는 프로그램을 끝내거나 지우는 길이 없다. 잘못 누른 `거두기` 는 되돌릴 수 없다. 메일이나 문자는 가지 않는다. 목록에 쪽 나누기가 없다.

## 세금계산서 기록

보낸 것으로 셈한 금액과 세금계산서를 끊었다고 적은 금액을 나란히 놓고, 기록이 없는 것과 금액이 다른 것을 찾는다(`/tax-records`, 경영지원팀만. 다른 사람은 403).

- **앱은 세금계산서를 발행하지 않는다.** 다른 곳에서 끊은 것을 사람이 적는다. 국세청의 자료와 맞춰 보지 않는다.
- 출하 한 건에 기록 하나다. 모아 끊기, 나눠 끊기, 수정해서 다시 끊기, 세금이 붙지 않는 물건은 다루지 않는다.
- 공급가는 보낸 수량 × 주문 단가의 합, 세액은 그 10%에서 원 아래를 버린 것이다(`src/dues.js` 의 `taxOf`). **공급가와 세액을 따로 맞춘다.**
- 상태는 `src/tax-records.js` 의 `recordState` 하나가 정한다: `apart`(반품이 있음. 먼저 본다), `ok`, `diff`, `check`(기록이 없고 보낸 날과 오늘의 차이가 11일부터), `wait`. 기준은 `CHECK_AFTER_DAYS` 다. **10일은 회사 안에서 확인하는 때이고 법으로 정한 기한이 아니다.**
- **기록이 없다는 것이 끊지 않았다는 뜻은 아니다.** 그래서 `check` 는 `끊었는지 확인 필요` 라고 적는다.
- 목록은 오늘까지 90일 동안(`LIST_DAYS`, 90일 전 포함) 보낸 것이다. 홈과 메뉴의 숫자도 같은 범위에서 `check` 와 `diff` 를 센다.
- 잘못 적은 것은 까닭을 적어 무르고 새로 적는다. 적은 사람이 아니어도 된다. 무른 것은 그 출하의 화면에 남는다.
- 취소한 출하는 목록에 없고 새로 적을 수 없다. 적은 다음에 취소됐으면 기록은 남고, 목록 맨 아래에 그 수와 주소가 나온다(보낸 날을 가리지 않는다).
- 거절하는 순서: 경영지원팀이 아니면 403 → 없는 출하면 404 → 이미 저장한 `submit_key` 면 처음 저장한 것의 화면으로 → 지금 상태에서 안 되거나 옛 화면이면 409 → 적은 것이 틀리면 400.
- 무르지 않은 기록이 출하마다 하나인 것은 부분 UNIQUE 가, 기록을 고치거나 지우지 못하는 것은 DB 트리거가 막는다. 취소한 출하에 적지 못하는 것은 앱이 주문과 출하 줄을 잠그고 본다.
- 기록: `tax.create`, `tax.void`(`{ shipment_id }`). 거래처 이름, 금액, 까닭은 넣지 않는다. 거부된 저장은 `denied` 다.
- 앞 편의 DB 를 이어 쓸 때는 `npm run db:migrate` 만 하면 된다.
- 해 보기: `npm run sample:tax` 뒤에 `moon` 으로 `세금계산서 기록` 을 연다. 볼 것은 하나(세액이 100원 다름)이고, 아래에 맞는 것과 기다리는 것이 있다. 처음 자료의 출하도 함께 나온다. 지난달을 이미 마감했는데 20일 안에 걸리면 넣지 않고 멈춘다.
- 한계: **적은 금액이 실제 세금계산서와 같은지 앱은 모른다.** 셈한 금액을 그대로 옮겨 적으면 언제나 맞다고 나온다. 90일이 지나면 확인이 안 끝난 것도 목록과 홈에서 빠진다. 반품이 있으면 얼마가 맞는지 알려 주지 않는다. 같은 세금계산서를 두 출하에 적어도 막지 않는다. 메일이나 문자는 가지 않는다. 목록에 쪽 나누기가 없다.

## 출장비

미리 받은 돈, 쓴 돈, 회사가 인정한 돈을 나란히 놓고 돌려줄 돈이나 더 받을 돈을 보인다(`/trips`, 본인과 경영지원팀만. 부서장을 포함한 다른 사람은 404).

- **쓴 돈, 증빙, 회사가 인정한 돈은 서로 다르다.** 증빙이 없다고 저절로 `인정 안 함` 이 되지 않는다. 줄마다 경영지원팀이 정한다.
- 셈은 `src/trips.js` 의 `settle` 하나가 한다. 셈에 넣는 돈은 `인정 안 함` 이 아닌 줄의 합이다. **아직 안 정한 줄은 증빙이 없어도 들어간다.** 그래서 확정하기 전에는 늘 `지금까지` 라고 적는다.
- 상태는 `open`(쓰는 중) → `sent`(냄) → `settled`(정산 확정)이고, 경영지원팀이 까닭을 적어 `sent` 에서 `open` 으로 되돌릴 수 있다. 이미 정한 줄은 정한 대로 남고, 본인은 안 정한 줄만 뺀다. 안 정한 줄이 있으면 확정할 수 없다.
- 미리 준 돈을 적고, 줄을 정하고, 되돌리고, 확정하는 것은 경영지원팀이 하고, 자기 출장에는 못 한다(403).
- 확정하면 그때의 숫자를 `trips.settled` 에 굳히고, 화면은 다시 세지 않고 그것을 보인다. 확정한 출장과 그 줄은 DB 트리거도 바꾸거나 지우지 못하게 막는다. 틀린 것을 찾으면 앱 밖에서 바로잡는다.
- 적은 줄은 고치지 않는다. 빼고 다시 적는다. 뺀 줄은 이력에 날과 금액이 남는다.
- 거절하는 순서: 이미 저장한 `submit_key` 면 302 → 없거나 볼 수 없으면 404 → 지금 상태에서 안 되면 409 → 할 수 없는 사람이면 403 → 옛 화면이면 409 → 적은 것이 틀리면 400.
- `rev` 는 이력이 한 줄 늘 때마다 1 씩 는다. 화면을 연 뒤에 쓴 돈을 더하기만 했으면 옛 `rev` 로도 줄을 더할 수 있다(`onlyAdded`). 다른 일은 모두 409 다.
- 기록: `trip.create`, `trip.event`(`{ kind }`)이고 대상은 `business_trip` 이다. `trip.start` 같은 회사 차의 기록은 대상이 `trip` 이다. 어디, 까닭, 금액은 넣지 않는다. 거부된 것은 `denied` 다.
- 홈의 종류는 회사 차와 같은 `trip` 이라 `data-todo="trip-3"` 이 두 줄일 수 있다. 이름과 건수, 못 불러온 것은 `SOURCES` 의 `key`(`trip-cost`)로 나눈다.
- 앞 편의 DB 를 이어 쓸 때는 `npm run db:migrate` 만 하면 된다.
- 해 보기: `npm run sample:trips` 뒤에 `lee` 로 `출장비` 의 `부산` 을 열면 돌려줄 돈이 20,000원이다. `moon` 으로 택시 20,000원을 `인정 안 함` 으로 정하면 40,000원이 된다.
- 한계: 증빙이 정말 있는지, 돈이 실제로 오갔는지 앱은 모른다. 같은 돈을 `경비` 로 또 올리거나 쓴 돈을 두 번 적어도 막지 않는다. 적은 출장은 고치거나 지울 수 없어, 잘못 적은 것은 오는 날부터 쓴 돈 0원으로 내고 확정해 끝낸다. 본인이 내지 않고 퇴사하면 아무도 대신 낼 수 없다. 경영지원팀에 한 사람만 있으면 그 사람의 출장은 확정할 수 없다. 목록에 쪽 나누기가 없다.

## 값 비교

여러 곳에서 받은 값을 배송비와 부가세까지 더한 총액과 도착하는 날로 같은 줄에 놓고 견준다(`/price-checks`, 만든 사람과 경영지원팀만. 다른 사람은 404).

- **같은 물건, 같은 규격, 같은 수량만 비교한다.** 원화만. 할인 쿠폰과 묶음 상품은 다루지 않는다. 영업팀이 고객에게 보내는 `견적`(`/quotes`)과는 다른 것이다.
- 총액은 `src/price-checks.js` 의 `quoteTotal` 이 센다: 단가 × 수량 + 배송비 + 따로 붙는 부가세. **배송비를 비우면 무료가 아니라 모름이고, 총액도 모름이다.** 부가세는 앱이 짐작해서 더하지 않는다. 따로 붙는다면서 세액을 비우면 저장되지 않는다(400).
- 순서는 `rankQuotes` 하나가 정한다: 총액이 작은 것 → 도착이 빠른 것 → 먼저 넣은 것. 모르는 것은 아는 것 뒤다. 늦게 오는 것도 빼지 않고 며칠 늦는지 적는다.
- `단가가 제일 쌈` 과 `총액이 제일 작음` 은 둘 다 총액을 아는 것 가운데서만 붙인다.
- 상태는 `open` 에서 `picked`(고름)나 `cancelled`(그만둠)로 가고 되돌아가지 않는다. 고르는 것은 사람이고 까닭을 적는다. 총액을 모르는 것은 고를 수 없다(409). 끝난 비교와 그 견적은 DB 트리거도 바꾸지 못하게 막는다. 앱은 주문하지 않는다.
- 값을 넣고, 고치고, 빼고, 고르고, 그만두는 것은 만든 사람만 한다. 경영지원팀도 남의 것은 보기만 한다(403). 견적은 비교 하나에 10개까지고, 넘으면 409 다.
- 거절하는 순서: 없거나 볼 수 없으면 404 → 지금 상태에서 안 되면 409 → 만든 사람이 아니면 403 → 옛 화면이면 409 → 적은 것이 틀리면 400.
- `rev` 는 이력이 한 줄 늘 때마다 1 씩 는다. 화면을 연 뒤에 값을 더하기만 했으면 옛 `rev` 로도 더할 수 있다(`onlyAdded`). 다른 일은 모두 409 다.
- 이력은 `price_check_events` 에 추가만 된다. 고치거나 뺀 견적은 그 전의 값이 남는다.
- 기록: `price_check.create`, `price_check.event`(`{ kind }`). 파는 곳과 금액은 넣지 않는다. 거부된 것은 `denied` 다. 홈의 할 일에는 나오지 않는다.
- 앞 편의 DB 를 이어 쓸 때는 `npm run db:migrate` 만 하면 된다.
- 해 보기: `npm run sample:prices` 뒤에 `moon` 으로 `값 비교` 의 `복사용지` 를 연다. 단가가 더 싼 `가온상회`(115,500원)보다 `나래상사`(110,000원)가 위에 있고, 배송비를 모르는 `라온유통` 은 맨 아래다.
- 한계: 규격이 정말 같은지, 적은 값이 견적과 같은지, 지금도 그 값인지 앱은 모른다. 오래된 값과 어제 받은 값을 똑같이 견준다. 단가에는 부가세가 든 것과 안 든 것이 섞일 수 있다. 이름을 조금 다르게 적으면 같은 곳을 두 번 넣을 수 있다. 만든 사람이 퇴사하면 열린 비교를 아무도 끝낼 수 없다. 목록에 쪽 나누기가 없다.

## 들어올 물건

발주에 들어올 날을 적고 그 물건을 기다리는 주문을 이어 두면, 고객에게 약속한 날을 넘길 것 같은 주문이 보인다(`/arrivals`, 재직자 누구나. 발주의 단가는 보이지 않는다).

- 상태는 `src/arrivals.js` 의 `waitState` 하나가 정한다. 들어오는 날의 다음 날(`READY_DAYS = 1`) 보낼 수 있는 것으로 세어, 약속한 날보다 늦으면 `late`, 아니면 `ok` 다. 들어올 날을 모르거나, 지났는데 발주가 안 끝났으면 `unknown` 이다. 저장하지 않고 볼 때마다 센다.
- 목록, 홈, 메뉴의 숫자는 모두 `listLooks` 를 읽고, 무엇을 넣을지는 `needsLook` 하나가 정한다. 지금은 이어 둔 것을 모두 보인다. 메뉴의 숫자는 누가 만든 주문이든 연락하지 않은 것이고, 홈에는 내가 만든 주문만 나온다.
- 들어올 날은 재고 담당만 적는다. 오늘부터 180일 안이고, 비우면 `미정` 이다. 바뀔 때마다 `po_dates` 에 한 줄이 늘고 앞의 것은 남는다. 두 번째부터는 까닭이 있어야 한다.
- 주문을 잇고, 약속한 날을 고치고, `연락함` 을 적는 것은 재고 담당과 그 주문을 만든 사람이 한다. 끊는 것은 재고 담당과 이은 사람이다.
- 들어올 날이나 약속한 날이 바뀌면 `연락함` 이 풀린다. 적은 것은 `po_wait_events` 에 남고 발주 화면의 이력에 보인다.
- 거절하는 순서: 없거나 볼 수 없으면 404 → 끊었거나 끝난 것이면 409 → 할 수 없는 사람이면 403 → 옛 화면(`rev`, `last_id`)이면 409 → 적은 것이 틀리면 400. 이을 때는 404 다음에 `submit_key` 부터 본다.
- 잠그는 순서는 발주 → 주문 → 이어 둔 줄이다. 들어올 날과 연락을 동시에 저장해도 새 날을 못 본 `연락함` 은 남지 않는다.
- 기록: `arrival.date`, `arrival.link`, `arrival.event`(`{ kind }`). 거래처 이름과 까닭은 넣지 않는다. 거부된 것은 `denied` 다.
- 앞 편의 DB 를 이어 쓸 때는 `npm run db:migrate` 만 하면 된다.
- 해 보기: `npm run sample:arrivals` 뒤에 `lee` 로 `들어올 물건` 을 연다. `가람문구` 는 2일 넘길 것 같고 `나래디자인` 은 약속한 날까지 보낼 수 있을 것 같다.
- 한계: 모두 사람이 적은 날로 셈한 예상이다. 들어올 날이 맞는지, 정말 연락했는지 앱은 모른다. 창고에 이미 있는 재고와 일부만 먼저 들어온 것은 셈에 넣지 않는다. 수량을 나누지 않으므로 `ok` 인 주문도 물건이 모자랄 수 있다. 잇지 않은 주문은 알려 주지 않는다. 약속한 날은 발주마다 따로라서, 한 주문을 발주 둘에 이으면 두 번 고쳐야 한다. 목록에 쪽 나누기가 없다.

## 묶음 찾기

불량이 나온 묶음(39편의 `stock_lots`)을 올리면 그 묶음에서 나간 출하와 거래처를 찾는다(`/lot-checks`, 재고 담당과 경영지원팀만. 원가는 보이지 않는다).

- 39편이 적어 둔 `lot_uses` 와 `lot_backs` 만 읽는다. 어느 묶음까지 볼지는 `src/lot-checks.js` 의 `lotsToCheck` 하나가 정하고, 지금은 고른 묶음 하나뿐이다. 나갔다가 돌아온 묶음은 처음 묶음과 같은 묶음이라, 다시 나간 것도 찾는다.
- 결과는 저장하지 않고 볼 때마다 센다. 끝낸 것도 지금 기록으로 센다.
- `확인해 볼 곳` 은 남아 있을 수량(나간 것 − 돌아온 것)이 있는 거래처를 겹치지 않게 센 것이다.
- 맨 아래의 셈: 나간 것 − 돌아온 것 + 출하가 아닌 나감 + 창고에 있는 것 = 들어온 수량. 검수를 기다리는 반품은 `창고에`, 검수에서 버린 반품은 `출하가 아닌 나감` 으로 센다.
- 묶음 하나에 안 끝난 것은 하나다(409). 연락은 쌓이기만 하고, 끝내면 더 적을 수 없다(409). 다시 열 수는 없고 새로 올린다.
- 남은 것이 나가는 것을 막지 않는다. 따로 치워 두라고만 적는다.
- 기록: `lot_check.create`(묶음 번호), `lot_check.contact`(출하 번호), `lot_check.close`. 거래처 이름과 적은 글은 넣지 않는다. 거부된 것은 `denied` 다(화면을 못 본 것은 `lot_check.read`).
- 앞 편의 DB 를 이어 쓸 때는 `npm run db:migrate` 만 하면 된다.
- 해 보기: `npm run sample:lots` 뒤에 `moon` 으로 `묶음 찾기` 의 `핸드크림` 을 연다. 둘째 묶음에서 `나래디자인` 6개, `가온전시` 4개가 나갔고 확인해 볼 곳은 두 곳이다.
- 한계: 먼저 들어온 것부터 나간 것으로 센 기록이라 실제로 꺼낸 상자와 다를 수 있다. 창고끼리 옮기는 기능이 없어 나감과 들어옴으로 따로 적으므로, 옮긴 것은 출하가 아닌 나감으로 세고 옮긴 창고에서 나간 곳은 찾지 못한다. 세트에 들어간 것은 그 세트를 받은 곳까지 따라가지 않는다. 둘 다 그런 나감이 있으면 화면에 알린다. 연락함을 두 번 누르면 두 줄이 된다. 목록에 쪽 나누기가 없다.

## 계좌 변경 확인

거래처 계좌가 바뀌었다는 연락을 적고, 전부터 알던 연락처로 물어봤는지를 남긴다(`/account-changes`, 경영지원팀만). 확인 안 된 것만 모아 본다.

- 확인됐는지는 `src/account-changes.js` 의 `checkState` 하나가 정한다. `known`(전부터 알던 연락처)으로 물어 `yes` 를 들은 것만 `verified` 다. `given`(연락에 적혀 있던 연락처)으로 물은 것은 남지만 확인이 아니다. `known` 에서 한 번이라도 `no` 가 나오면 `denied` 이고 뒤에 `yes` 가 와도 풀리지 않는다.
- 계좌는 뒤 네 자리만 적는다. 글에 숫자가 8개 넘게 이어지면(붙임표와 빈칸은 빼고) 400 이다. DB 의 CHECK 로도 막는다.
- `끝냄` 은 `verified` 일 때만 된다(아니면 409). 닫을 때의 값은 `closed_state` 에 남고 다시 정하지 않는다. 물어본 기록은 고치거나 지울 수 없다.
- 물어본 기록은 `rev` 를 올리지 않는다. 그래서 두 사람이 동시에 적으면 둘 다 남는다.
- 줄 돈의 명세서 화면(`/bills/<번호>`) 맨 위에, 그 거래처에 안 끝났고 확인되지 않은 요청이나 그런 적 없다고 적은 지 180일이 안 지난 요청이 있으면 알린다. 지급을 막지는 않는다. 경영지원팀이 아닌 지급 담당에게도 알리되 요청으로 가는 주소는 잇지 않는다.
- 메뉴의 숫자와 홈은 안 끝난 것 가운데 `unverified` 와 `denied` 를 함께 센다.
- 기록: `account_change.create`, `account_change.check`(`via`, `result`), `account_change.close`(`status`). 거래처 이름, 뒷자리, 적은 글은 넣지 않는다. 거부된 것은 `denied` 다(화면을 못 본 것은 `account_change.read`).
- 앞 편의 DB 를 이어 쓸 때는 `npm run db:migrate` 만 하면 된다.
- 해 보기: `npm run sample:accounts` 뒤에 `moon` 으로 `계좌 변경 확인` 을 연다. 확인 안 된 것은 `다온종이` 한 건이고, `모두` 에는 세 건이 있다.
- 한계: 정말 전부터 알던 연락처로 물었는지, 들은 답이 맞는지 앱은 모른다. 확인했다고 안전하다는 보증은 아니다. 적은 사람이 스스로 확인해도 된다. 번호를 말로 풀어 쓰거나 글자를 끼워 쓰면 막지 못한다. 물어본 기록을 두 번 누르면 두 줄이 된다. 목록에 쪽 나누기가 없다.

## 횟수권

손님이 산 횟수권에 쓴 날, 취소한 날, 돌려준 날을 한 줄씩 적고, 그것으로 남은 횟수를 센다(`/passes`). 만들기는 재직자 누구나, 보고 적는 것은 만든 때의 부서에 지금 있는 사람과 경영지원팀이다.

- 남은 횟수는 저장하지 않는다. `src/passes.js` 의 `passLeft` 가 산 횟수에 줄의 `delta` 를 더한다. 0보다 작거나 산 횟수보다 많아지는 줄은 409 다. DB 트리거로도 막는다.
- `cancel` 만으로는 횟수가 바뀌지 않는다. `giveback`(돌려줌)이나 `keep`(돌려주지 않기로 함)을 사람이 따로 적는다. 한 `use` 에 `cancel` 하나, 한 `cancel` 에 둘 가운데 하나뿐이다.
- 줄은 고치거나 지울 수 없다. 안 온 날을 적었으면 취소하고 돌려주고, 그 밖에는 `fix` 로 바로잡는다.
- 같은 날의 `use` 가 이미 있으면(취소한 것도) 한 번 멈추고, `again=1` 로 다시 보내야 저장한다.
- `다시 볼 취소`(`/passes?box=cancels`)는 `cancelsToCheck` 가 정한다. 지금은 취소한 줄 모두다. 아직 안 정한 것이 먼저 나온다.
- 손님에게 보여 줄 화면(`/passes/<번호>/print`)에는 직원 이름, 까닭, 전화번호 뒤 네 자리가 없다.
- 번호(`P-2027-0001`)의 연도는 산 날이 아니라 만든 날의 연도다.
- 기록: `pass.create`, `pass.entry`(`kind`). 손님 이름, 뒤 네 자리, 까닭은 넣지 않는다. 볼 수 없는 것을 열면 `pass.entry` 의 `denied` 이고 `kind` 는 `open` 이나 `print` 다.
- 앞 편의 DB 를 이어 쓸 때는 `npm run db:migrate` 만 하면 된다.
- 해 보기: `npm run sample:passes` 뒤에 `lee` 로 `횟수권` 을 연다. `연습: 박 손님` 은 3번 남았고, `다시 볼 취소` 에는 두 건이 있다.
- 한계: 적은 것이 사실인지, 손님이 동의했는지 앱은 모른다. 손님, 산 횟수, 산 날을 잘못 적은 횟수권은 고치거나 닫을 수 없다. 만든 사람도 부서를 옮기면 못 본다. 목록에 찾기와 쪽 나누기가 없다.

## 자주 묻는 답

질문마다 지금 쓰는 답 하나, 맡은 사람, 마지막으로 확인한 날을 붙이고, 오래된 것은 다시 확인받는다(`/faqs`). 적는 것도 보는 것도 재직자 모두다. 묻고 댓글을 다는 게시판이 아니고, AI 가 답을 지어 주지 않는다.

- 다시 확인할 때가 됐는지는 `src/faqs.js` 의 `needsRecheck` 하나가 정한다. 마지막으로 확인한 날부터 12달(`RECHECK_MONTHS`) 뒤 같은 날까지는 괜찮고 그다음 날부터다. 그달에 그 날이 없으면 그달의 마지막 날이다(`addMonths`). 화면의 안내 글도 이 숫자를 읽는다.
- **오래됐다는 것은 틀렸다는 뜻이 아니다.** `다시 확인할 때가 됨` 이라고 적고 답은 그대로 보인다.
- 마지막으로 확인한 날은 지금 답을 적은 날과 그 차수를 확인한 날 가운데 늦은 날이다. 확인에는 무엇을 봤는지를 꼭 적는다.
- 고치면 차수가 오르고 앞 답은 남는다. `from_on` 이 앞으로 올 날이면 그날 전까지 앞 답이 지금 답이다. 밤에 도는 작업은 없고 볼 때마다 정한다. 아직 안 온 답은 하나뿐이고, 까닭을 적고 거둘 수 있다. 적은 답은 거두는 것 말고는 DB 트리거도 고치지 못하게 막는다.
- 고치기, 확인, 거두기는 맡은 사람만, 내리기는 맡은 사람과 경영지원팀이 한다. 맡은 사람은 다른 재직자에게 넘기고, 퇴사했으면 경영지원팀이 정한다. 새로 맡은 사람에게 알림이 간다. 처음 적을 때 다른 사람을 맡은 사람으로 골라도 간다.
- `다른 것 같아요` 로 남긴 말은 남긴 사람, 맡은 사람, 경영지원팀만 본다. 나머지는 건수만 안다. 맡은 사람이 확인하거나 지금 답을 고치면 사라지고, 앞으로 바뀔 답을 적은 것으로는 안 사라진다.
- 말을 남길 때도 `rev` 가 오른다. 맡은 사람이 못 본 말이 확인 한 번에 사라지지 않고, 409 로 그 말을 먼저 보여 준다.
- 메뉴의 숫자는 내가 다시 확인할 것만 센다. 홈에는 확인해 달라는 말이 있는 것과, 경영지원팀에게 맡은 사람이 퇴사한 것도 나온다.
- 거절하는 순서: 내가 이미 저장한 `submit_key` 면 302 → 없으면 404 → 지금 상태에서 안 되면 409 → 이 사람이 못 하면 403 → 옛 화면이면 409 → 틀린 값이면 400.
- 기록: `faq.create`, `faq.event`(`kind`). 질문, 답, 남긴 말, 까닭은 넣지 않는다. 거부된 저장(403)은 `denied` 다.
- 앞 편의 DB 를 이어 쓸 때는 `npm run db:migrate` 만 하면 된다. 알림 표에 `faq_id` 칸이 는다.
- 해 보기: `npm run sample:faqs` 뒤에 `moon` 으로 `자주 묻는 답` 을 연다. 셋 가운데 `회의실 예약` 하나가 `다시 확인할 것` 이다.
- 한계: 답이 맞는지, 적은 근거를 정말 봤는지 앱은 모른다. 질문은 고칠 수 없고 내린 것은 되돌릴 수 없어, 잘못 적었으면 내리고 새로 적는다. 비슷한 질문이 이미 있어도 알려 주지 않는다. 비밀번호나 연락처를 적는 것은 글로 말릴 뿐 막지 못한다. 기한은 모든 질문에 하나다. 맡은 사람이 오래 쉬어도 재직 중이면 경영지원팀이 바꿀 수 없다. 누가 언제 내렸는지와 누가 누구에게 넘겼는지는 화면에 없다. 목록에 쪽 나누기가 없다.

## 회사 차

떠날 때와 돌아왔을 때 계기판을 적고, 앞 운행의 끝과 이번 시작이 다르면 두 숫자를 그대로 남기고 보이게 한다(`/vehicles`).

- 차는 부르는 이름과 처음 계기판뿐이다. **차 번호는 적는 칸이 없다.** 넣기와 사용 중지는 경영지원팀만 한다. 지우지 않는다.
- 차 하나에 열린 운행은 하나다. 떠남, 돌아옴, 고침, 확인, 사용 중지가 모두 차의 줄을 잠그고 차례로 한다. 부분 UNIQUE 도 막는다.
- **앞 기록과 달라도 숫자를 맞추지 않는다.** 처음에는 400 으로 멈춰 두 숫자와 차이를 보여 주고, 까닭을 적으면 저장한다. 떠날 때 적은 것은 DB 트리거도 고치지 못하게 막는다. 까닭을 적는 사이에 앞 기록이 바뀌었으면 409 로 새 숫자를 보여 준다.
- `확인할 것` 은 `src/vehicles.js` 의 `gapToCheck` 가 볼 때마다 두 숫자로 정한다. 작으면 언제나, 크면 `GAP_KM`(0)을 넘을 때다. 경영지원팀이 `확인함` 과 한 줄을 적으면 빠진다. 까닭을 묻는 것은 이 기준과 상관없이 두 숫자가 다른지로 정한다.
- 돌아왔을 때 계기판은 떠날 때보다 작을 수 없고 한 번에 2,000km(`TRIP_KM_MAX`. DB 의 CHECK 는 따로다)까지다. 잘못 적었으면 돌아온 것을 적은 날 안에, 그 뒤 운행이 없을 때만 고치고 앞의 숫자는 `vehicle_trip_fixes` 에 남는다.
- 보는 것: 차, 타고 있는지, 숫자는 재직자 모두. 탄 사람, 날짜, 가는 곳, 까닭, 고친 이력은 탄 사람과 경영지원팀만(`canReadTrip`). `확인함` 에 적은 한 줄은 경영지원팀만 본다. 볼 수 없는 것은 화면을 그리는 쪽에 넘기지도 않는다.
- 거절하는 순서: 이미 저장한 `submit_key` 면 302 → 없으면 404 → 지금 상태에서 안 되면 409 → 이 사람이 못 하면 403 → 옛 화면이면 409 → 틀린 값이면 400.
- 기록: `vehicle.create`, `vehicle.stop`, `trip.start`, `trip.end`, `trip.fix`, `trip.check`. 가는 곳과 까닭은 넣지 않는다. 거부된 저장(403)은 `denied` 다.
- 앞 편의 DB 를 이어 쓸 때는 `npm run db:migrate` 만 하면 된다.
- 해 보기: `npm run sample:vehicles` 뒤에 `moon` 으로 `회사 차` 를 연다. 확인할 것이 네 줄이다. `lee` 로 `업무용 1호` 를 열면 남의 운행은 숫자만 보인다.
- 한계: 계기판을 정말 보고 적었는지, 틈에 누가 탔는지는 앱이 모른다. 다음 사람이 앞 기록의 숫자를 그대로 적으면 틈은 드러나지 않는다. 경영지원팀 사람은 자기 운행도 스스로 확인할 수 있다. 확인한 것, 사용 중지, 차의 이름과 처음 계기판, 떠날 때 숫자는 되돌리거나 고칠 수 없다. 잘못 눌러 떠난 것은 같은 숫자로 돌아옴을 적어 끝낸다. 돌아온 숫자를 너무 크게 적은 채 날이 지나면 고칠 수 없고, 다음 사람의 시작이 `앞 기록보다 작습니다` 로 나온다. 30건보다 앞의 운행은 화면에서 볼 수 없다. 기록 화면을 보는 감사 담당은 누가 언제 탔는지 안다. 이름 칸에 차 번호를 적는 것은 막지 못한다.

## 수리 접수

고객이 맡긴 물건마다 접수번호(`R-2027-0001`)를 붙이고, 지금 어디에 있는지와 다음에 할 일을 번호 하나로 본다(`/repairs`). 영업팀은 모두 보고 적는다. 다른 부서에는 없는 주소와 같은 404 다.

- 있는 곳: `here`(우리가 받아 둠) → `quoting`(수리점, 금액을 기다림) → `fixing`(고치는 중) → `ready`(돌아옴) → `returned`(고객이 가져감). `here` 에서 바로 돌려줄 수도 있다.
- **100,000원(`ASK_OVER`)을 넘으면 고객이 하자고 한 것을 적기 전에는 고치게 할 수 없다(409).** 딱 100,000원은 묻지 않는다. 물어봐야 하는지는 저장하지 않고 `src/repairs.js` 의 `mustAsk` 하나가 볼 때마다 정한다. 화면에 적힌 기준 금액도 모두 `ASK_OVER` 에서 온다.
- `하자고 함` 은 직원이 듣고 적은 것이다. 고치는 중에 금액이 하자고 한 금액보다 커지고 기준을 넘으면 `quoting` 으로 돌아가 다시 묻는다. 앞의 금액과 앞의 답은 `repair_events` 에 남는다. 묻지 않고 고치게 했으면 이력에 `고객에게 묻지 않음` 이라고 남는다.
- `안 고침` 으로 적으면 물어볼 것에서 빠지고, 금액을 적거나 고치게 할 수 없다. 고객이 마음을 바꿨으면 `하자고 함` 을 새로 적어 푼다.
- 며칠째인지는 그 상태가 된 날을 0 으로 센다. 받아 둔 것은 적은 날이 아니라 받은 날부터다. 수리점에서 한 상태로 7일을 넘으면(8일째부터) `수리점에 물어보기` 다. 고치는 중에서 `quoting` 으로 돌아가면 다시 센다.
- 돌려줄 때 가져가는 사람을 확인했다는 표시를 해야 한다. 어떻게 확인할지는 회사가 정한다.
- 돌려준 날부터 90일이 지나면(91일째부터) 이름과 전화번호 뒤 네 자리를 지운다. 목록을 열 때와 앱을 켤 때 한다. 입력을 멈춘 동안에는 지우지 않는다. 아직 못 지웠어도 화면과 찾기에는 나오지 않는다. 90일은 이 예제의 숫자이고 회사가 정한다.
- 찾기: 접수번호 전체나 뒤 숫자 네 자리, 전화번호 뒤 네 자리. 하나뿐이면 바로 그 화면으로 간다.
- 거절하는 순서: 내가 이미 저장한 `submit_key` 면 302 → 볼 수 없거나 없으면 404 → 지금 상태에서 안 되면 409 → 옛 화면이면 409 → 틀린 값이면 400. 볼 수 있는 사람은 모두 할 수 있어 403 은 없다.
- 기록: `repair.create`, `repair.event`(`{ kind }`), `repair.forget`(`{ count }`. 저절로 하는 일이라 누구라고 적지 않는다). 이름, 뒤 네 자리, 물건, 금액은 넣지 않는다. 볼 수 없는 사람의 저장은 `denied` 다.
- 앞 편의 DB 를 이어 쓸 때는 `npm run db:migrate` 만 하면 된다.
- 해 보기: `npm run sample:repairs` 뒤에 `lee` 로 `수리 접수` 를 연다. 150,000원짜리 하나가 `고객에게 물어볼 것` 에 있고, 60,000원짜리는 9일째 고치는 중이라 `수리점에 물어보기` 다.
- 한계: 앱은 적은 것만 안다. 물건이 정말 거기 있는지, 고객이 정말 하자고 했는지, 가져간 사람이 본인인지 모른다. 고객에게도 수리점에도 아무것도 보내지 않는다. 이름, 뒤 네 자리, 물건, 받은 날을 잘못 적으면 고칠 수 없다. 잘못 누른 단계도 되돌릴 수 없다. 돌아온 물건이 덜 고쳐졌으면 다시 보낼 수 없어, 돌려줌으로 끝내고 새로 접수해야 한다. 금액을 듣기 전에는 수리점에서 되찾은 것을 적을 수 없다. 맡은 사람이 퇴사하거나 부서를 옮기면 새로 정할 때까지 누구의 홈에도 나오지 않는다. 지운 이름과 뒤 네 자리는 그 전에 만든 백업과 꺼낸 자료에는 남아 있고, 아무도 목록을 열지 않고 앱도 다시 켜지 않으면 DB 에도 남아 있다. 물건과 이상한 점에 이름이나 전화번호를 적는 것은 막지 못한다. 목록에 쪽 나누기가 없다.

## 남은 업무 넘기기

옮기거나 나가는 사람의 안 끝난 업무 요청을 새 담당자에게 넘긴다 (`/handover`). 업무 요청 화면과 인사 발령 화면에서 들어간다. 결재, 게시판 글, 자료실의 담당자, 회의실 예약은 넘기지 않는다.

- 본인은 언제나 넘긴다. 퇴사했거나 다른 부서로 가는 발령이 예정됐으면 지금 부서장이, 발령이 반영된 지 30일 안이면 옛 부서의 부서장이, 그 두 때에는 인사 담당도 넘긴다. 나머지는 시스템 관리자도 404 다(`policy.js` 의 `canHandOverFor`).
- 부서장과 인사 담당에게는 제목·상대·끝날 날·상태만 보인다. 상세는 열리지 않는다.
- 맡은 일은 재직자 누구에게나, 부탁한 일은 같은 부서(30일 안에 발령으로 옮겼으면 옛 부서) 동료에게만 넘긴다. 요청의 상대에게는 넘길 수 없다. 전할 말은 필수이고, 상태와 끝날 날은 그대로다.
- 새 담당자는 처음부터의 이력을 본다. 전에 맡았던 사람은 넘긴 때까지의 이력만 보고 처리하지 못한다. 전에 부탁했던 사람은 더 볼 수 없다(`policy.js` 의 `taskReach`).
- 여러 건 가운데 하나라도 안 되면 모두 그대로다. 번호순으로 잠그고 다시 보므로 동시에 넘겨도 하나만 된다.
- 두 사람은 같은 트랜잭션에서 넣은 `handover` 이력이 있어야만 바뀐다(DB 트리거).
- 아직 돌려주지 않은 비품(반납 확인 중 포함)도 보여 준다. 관리 화면에는 안 넘긴 업무와 안 돌려준 비품의 수만 나온다. 남아 있어도 퇴사 처리와 발령을 막지 않는다.
- 기록: `task.handover`(요청마다 한 줄, 누구에게서 누구에게). 볼 수 없는 사람의 시도는 `handover.read` 의 `denied` 다. 제목과 전할 말은 넣지 않는다.
- 한계: 새 담당자는 받을지 고를 수 없고, 메뉴의 숫자와 새 소식 말고는 알리지 않는다. 시스템 관리자가 관리 화면에서 바로 옮긴 사람은 발령이 없으므로 본인만 넘길 수 있다. 부서장이 비어 있으면 인사 담당만 대신 넘긴다. 넘긴 것을 되돌리는 기능은 없고 새 담당자가 다시 넘긴다. 부서장과 인사 담당이 남의 목록을 연 것은 기록하지 않는다.

## 자료실

계속 고쳐 쓰는 문서를 한 곳에 두고, 문서마다 지금 쓰는 파일을 하나만 보여 준다 (`/library`). 그 부서 사람(또는 전 직원)만 보고, 나머지는 시스템 관리자도 404 다.

- 지금 쓰는 파일은 가장 큰 버전이다. 따로 저장하지 않는다. 앞 버전은 `지난 파일` 로 남고 내려받을 수 있다.
- 볼 수 있는 사람은 누구나 새 파일로 바꾼다. 무엇을 고쳤는지 한 줄을 적어야 한다.
- **올리는 사람이 어느 버전을 보고 고쳤는지 직접 고른다.** 지금 버전이 아니면 409 이고, 그 뒤에 누가 언제 무엇을 고쳤는지 보여 준다. 문서 줄을 잠그고 견주므로 동시에 올려도 하나만 된다. 거절된 파일은 디스크에 남지 않는다.
- 지금 쓰는 파일과 SHA-256 이 같으면 받지 않는다(409). 지난 파일과 같은 것은 받는다(되돌리기).
- 내려받는 이름은 앱이 `제목_v3.xlsx` 처럼 만든다. `/library/<번호>/files/current` 는 언제나 지금 쓰는 파일이다.
- 그만 쓰기와 다시 쓰기는 담당자만 한다. 쓰이는 문서끼리는 같은 곳에 같은 제목이 없다(부분 UNIQUE). 부서 문서와 전 직원 문서는 다른 곳이다.
- 파일의 이력은 추가만 되고 문서는 지울 수 없다(DB 트리거). 제목·쓰임·볼 수 있는 곳은 만든 뒤 바뀌지 않는다.
- 기록: `library.create` `library.replace` `library.conflict` `library.download` `library.stop` `library.resume`. 볼 수 없는 문서나 그 파일을 열려던 것은 `library.read` 의 `denied` 다. 제목·파일 이름·적은 글은 넣지 않는다.
- 한계: 고른 버전이 사실인지는 모른다. 파일을 잠그지 않으므로 내려받은 것을 각자 고치는 것은 막지 못한다. 담당자를 바꾸는 화면이 없어, 담당자가 퇴사하거나 부서를 옮기면 그만 쓰거나 다시 쓸 사람이 없다. 다시 쓰면 그만 쓴 까닭이 지워진다. 새 파일이 올라와도 알리지 않는다. 파일의 종류와 내용은 검사하지 않고, 버전이 계속 쌓여도 지우는 기능이 없다.

## 한 번에 찾기

모든 화면의 위쪽 칸에 적으면 게시판 글(제목과 본문. 공지면 가장 최근 버전의 본문)과 자료실 문서(제목·쓰임·지금 쓰는 파일의 원래 이름), 자주 묻는 답(질문과 지금 답. 97편)을 함께 찾는다 (`/search`). 결재 문서와 파일 안의 글은 찾지 않는다.

- **볼 수 있는지는 찾는 SQL 안에서 본다.** 그래서 건수와 `더 있습니다` 에도 볼 수 없는 것이 들어가지 않는다. 조건은 `policy.js` 의 `readableDept` 하나이고 자료실 목록도 같이 쓴다. 결과를 누르면 원래 화면이 권한을 다시 본다.
- 띄어쓰기를 빼고 두 글자부터, 말은 5개·전체 50자까지. 띄어 쓴 말은 모두 들어 있어야 한다. 큰 글자·작은 글자는 가리지 않고, `%` `_` `\` 는 그 글자 그대로 찾는다.
- 제목에 모두 들어 있는 것이 먼저, 그다음 최근 것(글은 쓴 날, 파일은 올린 날)이다. 종류마다 20건까지 보여 준다.
- `지난 파일까지 찾기` 를 켜면 자료실은 파일 하나(버전)가 한 줄이고, `지난 파일` / `그만 쓴 문서` 딱지가 붙는다.
- 기록: `search.run`. `detail` 에는 `history` 여부만 있다. 찾은 말과 건수는 남기지 않는다. 다만 찾은 말은 주소에 들어가므로 브라우저의 방문 기록에는 남는다. 앱은 주소를 로그에 적지 않는다. 앞에 웹 서버(프록시)를 두면 그 서버의 접속 기록에는 남을 수 있다.
- 한계: 색인이 없어 찾을 때마다 글과 문서를 모두 훑는다. 느려지면 색인(`pg_trgm`)을 더해야 한다. 21번째부터는 볼 수 없다. 결과에 본문 일부가 보이지만 `post.read` 로는 남지 않는다. 비슷한 말이나 틀린 글자는 찾아 주지 않는다.

## 비품 빌려 쓰기

번호가 붙은 비품 한 대마다 지금 누가 쓰고 언제 돌려주는지 보인다 (`/assets`). `반납했어요`(두었다는 말)와 `받았음`(담당이 손에 받음)은 다른 상태다.

- 흐름: `예약 → 쓰는 중 → 반납 확인 중 → 돌아옴`, 또는 `예약 → 취소`. 내주기와 받기는 비품 담당(`asset_admin`)만, `반납했어요` 는 빌린 본인만, 취소는 본인과 담당이 한다. 담당은 `반납했어요` 가 없어도 받을 수 있지만, 자기가 빌린 것은 받지 못한다.
- 시작하는 날과 돌려줄 날은 둘 다 오늘부터 60일 뒤까지, 한 번에 30일까지다(두 날을 모두 센다). 같은 비품의 기간이 하루라도 겹치면 DB 의 배제 제약이 막고 409 로 답한다.
- 늦은 것은 기간이 이미 지나 새 예약을 막지 않는다. 대신 앞 사람 것이 돌아오기 전에는 내주지 못한다. 한 비품을 들고 있는 사람은 하나뿐이다(부분 UNIQUE).
- `반납 확인 중` 이면 날짜가 지나도 `늦음` 이 아니라 `담당이 확인할 것` 이다. 늦은 날수는 보여 주지도 줄 세우지도 않는다.
- 누가 쓰는지는 재직자 모두가, 둔 곳과 상태 메모는 담당과 빌린 본인만 본다. 이 기록으로 분실·파손의 책임을 정하지 않는다.
- 쓰는 중이거나 앞으로의 예약이 있으면 `쓰지 않음` 으로 바꿀 수 없다. 대여 기록은 지울 수 없고, 끝난 것은 바뀌지 않는다(DB 트리거).
- 기록: `asset.create` `asset.book` `asset.hand` `asset.return` `asset.receive` `asset.cancel` `asset.active`. 할 수 없는 사람의 시도는 `denied` 다. 둔 곳과 상태 메모는 넣지 않는다.
- 해 보기: `npm run sample:assets` 뒤에 `lee` 로 `NB-02` 에 `반납했어요` 를 누르고 `moon` 으로 받는다.
- 한계: 돌려줄 날이 다가오거나 지나도 알리지 않는다. 퇴사 처리는 아직 돌려주지 않은 비품이 있어도 막지 않는다(관리 화면에 수가 나오고, 비품 화면에 `퇴사` 딱지가 붙는다). 담당이 한 사람이면 그 사람이 빌린 것은 받을 사람이 없다. 비품의 이름과 비고를 고치는 화면이 없다. 대여 날짜는 앱에서 바꿀 수 없지만, DB 는 끝나지 않은 대여의 날짜 변경을 막지 않는다. `sample:assets` 로 넣은 것은 기록에 남지 않는다.

## 계약의 통지기한

렌털이나 구독이 저절로 연장되기 전에 챙긴다 (`/contracts`). 계약마다 끝나는 날과 **통지기한**(이날까지 상대에게 알려야 하는 날)을 따로 적고, 목록도 홈도 통지기한으로 센다.

**앱은 계약을 해석하지 않는다.** 통지기한을 계산하지 않고, 상대에게 알리지 않고, 저절로 연장으로 바꾸지 않는다. 사람이 계약서를 보고 날짜와 근거(어느 조항인지)를 적고, 모르면 비워 둔다.

- 셋을 따로 적는다. `봤음`(맡은 사람이 봤다), `정함`(회사 안에서 `계속 씀` / `그만 씀` 과 까닭), `통지함`(상대에게 언제 어떻게 알렸는지. `그만 씀` 일 때만). 하나를 적어도 다른 것은 채워지지 않는다.
- 챙길 것의 표시는 다섯이고 위에서부터 먼저 맞는 하나다(`src/contracts.js` 의 `contractState`): `통지기한 지남`(정하지 않았거나, 그만 쓰기로 하고 통지를 안 적음) → `확인 필요`(두 날짜 가운데 빈 것이 있음) → `정할 것`(통지기한 30일 앞부터) → `통지할 것` → `끝난 뒤 정리`.
- `봤음` 은 `정할 것` 만 7일 숨긴다(`LOOK_AGAIN_DAYS`, 7일째 되는 날 다시 나온다). 통지기한이 7일 안으로 남으면(`NEAR_DAYS`) 숨기지 않는다. 목록의 표시는 그대로다. 날짜나 맡은 사람을 고치면 `봤음` 은 비워진다.
- `계속 씀` 과 `그만 씀` 이 바뀌면 적어 둔 통지는 비워지고 이력에만 남는다. 까닭만 고치면 그대로다. 통지기한보다 늦게 알린 것도 적을 수 있고 `기한 뒤에 통지함` 으로 남는다.
- `연장됨` 은 새 날짜로 다시 시작한다. 앞의 날짜, 정함, 통지함은 이력에 남는다. `끝냄` 뒤에는 바꿀 수 없다(409).
- 보는 것은 경영지원팀, 맡은 사람, 그 사람의 지금 부서장이다. 다른 사람은 404. 넣기·고치기·연장·끝냄은 경영지원팀, `봤음`·`통지함` 은 맡은 사람과 경영지원팀, `정함` 은 맡은 사람과 그 부서장만 한다(아니면 403).
- 홈에는 맡은 사람에게, 그리고 통지기한이 14일 안으로 남았거나 지났는데 정하지 않았으면 부서장에게도 나온다. 맡은 사람도 부서장도 아닌 경영지원팀은 목록의 `챙길 것` 에서 본다.
- 맡은 사람이 퇴사하면 경영지원팀의 `챙길 것` 에 `맡은 사람을 정해 주세요` 로 나온다. 저절로 바꾸지 않는다.
- 이력(`contract_events`)은 바뀐 칸의 앞뒤이고, 고치거나 지울 수 없다(DB 트리거).
- 기록: `contract.create` `contract.edit` `contract.seen` `contract.decide` `contract.told` `contract.renew` `contract.close`. 이름, 상대, 근거, 까닭은 넣지 않는다. 거부된 저장은 `denied` 다.
- 해 보기: `npm run sample:contracts` 뒤에 `moon` 으로 연다. 표시마다 하나씩과, 사흘 전에 `봤음` 을 누른 것 하나가 들어간다. 다른 날 다시 쓸 때는 `npm run sample:contracts -- --refresh` 로 날짜만 오늘을 기준으로 맞춘다.
- 앞 편의 DB 를 이어 쓸 때는 `npm run db:migrate` 만 하면 된다.
- 한계: 메일이나 문자로 알리지 않아 앱을 열어야 보인다. 적은 날짜가 계약서와 맞는지, 통지가 정말 상대에게 닿았는지는 앱이 모른다. 맡은 사람이 `봤음` 을 누르면 부서장에게도 같이 숨는다(통지기한이 7일 안으로 남을 때까지). 맡은 사람이 퇴사한 것은 경영지원팀의 홈에는 나오지 않는다. 잘못 누른 `끝냄` 은 되돌릴 수 없다. 넣기를 두 번 누르면 두 건이 된다. 공휴일은 보지 않는다. 찾기와 쪽 나누기가 없다.

## 쓰는 업무만 켜기

안 쓰는 업무를 한 번에 닫고, 필요해지면 그대로 다시 켠다(`/admin/features`). `관리` 화면에서 들어가고 시스템 관리자만 본다.

- 끌 수 있는 것은 회의실, 회사 차, 교육, 택배 넷이다. 목록은 `src/features.js` 의 `FEATURES` 하나이고 메뉴, 주소, 홈, 숫자, 달력이 모두 이것을 읽는다.
- **끄기는 지우기가 아니다.** 자료는 하나도 바꾸지 않는다. 자료 꺼내기와 백업에도 그대로 들어간다.
- 끄면 메뉴, 그 업무의 모든 주소(보기와 저장), 홈의 할 일, 메뉴의 숫자, 달력의 회의, 날짜 모으기의 `회의실 예약하러 가기` 가 함께 닫힌다. 시스템 관리자에게도 닫힌다. 켜져 있는지는 요청마다 DB 에서 읽는다.
- 닫힌 주소는 404 이고 `지금 쓰지 않는 업무입니다` 라고 적는다. 까닭과 누가 껐는지는 켜고 끄는 화면에만 있다. 로그인만 보고 바로 답하므로 CSRF 토큰이 틀려도 404 다. 로그인하지 않았으면 다른 주소처럼 로그인 화면으로 간다.
- **남은 일이 있으면 끌 수 없다**(409). 회의실은 안 끝난 예약, 회사 차는 돌아온 것을 안 적은 운행, 교육은 오늘이나 그 뒤에 여는 것, 택배는 받을 사람이 아직 못 받은 것이다.
- 새로 적는 저장은 트랜잭션의 맨 앞에서 `mustBeOn` 으로 그 업무의 `features` 줄을 `FOR SHARE` 로 잠그고, 끄는 쪽은 `FOR UPDATE` 로 잠근 다음 남은 일을 센다. 그래서 동시에 와도 꺼진 업무에 남은 일이 생기지 않는다.
- 거절하는 순서: 관리자가 아니거나 없는 이름이면 404 → 모르는 상태면 400 → 이미 그 상태이거나, 옛 화면이거나, 남은 일이 있으면 409 → 까닭이 틀리면 400.
- 기록: `feature.on`, `feature.off`(`{ key }`). 까닭은 넣지 않는다. 관리자가 아닌 사람이 바꾸려 한 것은 `denied` 다.
- 앞 편의 DB 를 이어 쓸 때는 `npm run db:migrate` 만 하면 된다. 네 업무가 켜진 채로 들어간다.
- 98편부터 `npm run db:reset` 은 회의실 예약을 넣지 않는다. 앞 편에서는 다음 평일에 세 건이 있었다.
- 해 보기: `npm run sample:features` 뒤에 `choi` 로 `쓰는 업무` 를 연다. 회의실은 `남은 일 2건` 이라 끌 수 없고, 회사 차는 끌 수 있다.
- 한계: 누가 자꾸 새로 예약하면 회의실은 계속 끌 수 없다. 퇴사한 사람의 남은 예약은 취소할 사람이 없어, 끝나는 시각이 지나야 끌 수 있다. 교육의 확정이나 취소를 아직 안 본 사람이 있어도 끌 수 있고, 그동안 홈에서 사라진다. 끄고 켠 것을 직원에게 알리지 않는다. 글이나 자주 묻는 답에 적힌 옛 링크는 그대로 있고 누르면 404 다. 다른 연습 자료(`sample:parcels` 등)와 SQL 로 직접 넣는 것은 막지 않는다.

## 불편 모음

쓰던 화면의 맨 아래 `이 화면이 불편해요` 에서 바로 적고, 같은 말끼리 사람이 묶고, 고쳤는지 미뤘는지를 적은 사람에게 답한다(`/feedback`).

- 메뉴에 있는 화면에만 링크가 있다. 알림함, 찾기, 404 화면에는 없다. 링크에는 메뉴의 `key` 만 있고, 보던 주소의 번호나 찾던 말은 넘기지 않는다.
- 자기 메뉴에 보이는 화면만 고를 수 있고 저장할 때 다시 본다. 꺼 둔 업무의 화면은 400 이다. 켜져 있는지는 98편의 `mustBeOn` 으로 잠그고 본다.
- **묶는 것은 시스템 관리자가 한다.** `안 묶은 글` 에서 같은 화면의 열린 묶음을 눌러 넣는다. 글 하나는 묶음 하나에만 들어가고, 다른 화면의 묶음에는 DB 도 못 넣게 한다.
- **먼저 볼 순서는 글이 많은 묶음부터**, 같으면 번호가 작은 것부터다. `src/feedback.js` 의 `rankTopics` 하나가 정하고, 목록 위의 안내 글(`RANK_TEXT`)이 바로 옆에 있다. 글 수와 사람 수는 저장하지 않고 볼 때마다 센다.
- 묶음은 `고쳤음` 이나 `미룸` 으로 끝내고 답을 꼭 적는다. 글을 적은 사람마다 알림이 하나 간다. 끝낸 묶음은 아무것도 바꿀 수 없다.
- 묶음의 제목, 글 수, 사람 수, 답은 재직자 모두가 본다. **적은 글과 적은 사람은 본인과 시스템 관리자만** 본다(`policy.js` 의 `canReadFeedback`).
- 적은 글은 고치거나 지울 수 없다. 고객 이름이나 비밀번호가 잘못 적혔을 때만 시스템 관리자가 까닭을 적고 두 칸을 `(지움)` 으로 바꾼다. 까닭은 적은 사람에게도 보인다. 끝낸 묶음의 글도 지울 수 있다.
- 거절하는 순서: 볼 수 없으면 404 → 내가 이미 저장한 `submit_key` 면 302 → 끝난 묶음이면 409 → 옛 화면이면 409 → 글이 없으면 400, 이미 묶였거나 이 묶음에 없으면 409 → 틀린 값이면 400.
- 기록: `feedback.create`, `feedback.topic`, `feedback.sort`(`kind`), `feedback.close`(`status`), `feedback.blank`. 글, 제목, 답, 까닭은 넣지 않는다. 시스템 관리자가 아닌 사람이 바꾸려 한 것은 `denied` 다.
- 앞 편의 DB 를 이어 쓸 때는 `npm run db:migrate` 만 하면 된다. 알림 표에 `topic_id` 칸이 는다.
- 해 보기: `npm run sample:feedback` 뒤에 `lee` 로 `불편 모음` 을 연다. 첫째는 `moon` 혼자 다섯 번 적은 재고 묶음이고, 둘째는 세 사람이 한 번씩 적은 결재 묶음이다. `choi` 의 홈에는 안 묶은 `달력` 글이 나온다.
- 한계: 한 사람이 여러 번 적으면 여러 사람이 겪는 일보다 앞에 온다. 제목과 답은 고치거나 지울 수 없어, 거기에 이름을 잘못 적으면 모두에게 계속 보인다. 묶음에 사람이 하나면 누가 적었는지 짐작할 수 있다. 지운 글도 그 전에 만든 백업과 꺼낸 자료에는 남는다. 적은 사람은 잘못 적은 것을 스스로 지울 수 없고, 시스템 관리자에게 말해야 한다. 답이 정말 고친 것인지 앱은 모른다. 목록에 쪽 나누기와 찾기가 없다.

## 홈: 지금 내가 할 일

홈(`/`)은 지금 내가 해야 끝나는 일을 한 줄씩 모은다. 누르면 그 일을 하는 화면으로 간다. 끝냄 버튼은 없고, 원래 화면에서 끝내면 저절로 빠진다.

- 99편부터 시스템 관리자에게는 아직 안 묶은 불편이 화면마다 한 줄로 나온다. 기다리기 시작한 때는 그 화면에서 가장 오래된 글을 적은 때다.
- 98편까지 모으던 것은 이렇다: 결재할 문서(대신 맡은 것 포함), 내 차례인 업무 요청, 확인할 공지, 돌려줄 날이 오늘이거나 지난 비품, 연락할 날이 오늘이거나 지난 거래처(영업팀에게만), 통지기한 앞에 챙길 계약(볼 계약이 있는 사람과 경영지원팀에게만), 내가 맡았고 우리가 답할 차례인 고객 문의(영업팀에게만), 내가 맡았고 할 날짜가 3일 안이거나 지난 매달 하는 일(맡은 사람이 없어진 것은 부서장에게), 회의에서 내가 맡은 안 끝난 일, 대기에서 확정됐거나 취소됐는데 아직 안 열어 본 교육, 내가 받을 택배(다른 사람이 대신 가져간 것 포함), 내가 다시 걸 전화(대신 챙길 차례가 된 것 포함), 내가 아직 안 골랐거나 모아서 주문할 커피와 마감 뒤에 바뀐 내 커피, 고쳤다는 것을 내가 아직 확인하지 않은 고장(경영지원팀에게는 안 끝난 고장도), 오늘 나를 만나러 올 손님과 나간 확인이 빠진 방문(경영지원팀에게는 빠진 것 모두), 내줄 재직증명서(경영지원팀에게만, 본인 것은 빼고), 내가 아직 답 안 했거나 내가 열어서 이제 정할 회의 날짜, 확인받아서 이제 찍고 적을 내 도장 신청(경영지원팀에게는 확인할 신청과 허락과 달라 살펴볼 것도), 물어본 뒤로 아직 답 안 한 내 유료 프로그램 자리(프로그램을 맡은 사람에게는 퇴사한 사람의 자리도), 보낸 지 10일이 지났는데 기록이 없거나 적은 금액이 다른 세금계산서 기록(경영지원팀에게만), 내가 어제나 그 앞에 타고 떠났는데 돌아온 것을 안 적은 회사 차, 오는 날이 지났는데 아직 안 낸 내 출장비(경영지원팀에게는 정산할 출장비도, 자기 것은 빼고), 내가 맡은 수리 접수 가운데 고객에게 금액을 물어볼 것과 돌아온 것(영업팀에게만). 저장하지 않고 볼 때마다 각 화면의 목록이 쓰는 함수로 읽는다. 종류를 더하는 일은 `src/todos.js` 의 `SOURCES` 에 한 줄을 더하는 것이다.
- 순서: 기한이 지난 것 → 오늘까지 → 그 뒤 기한이 이른 것 → 기한 없는 것. 기한이 같거나 없으면 오래 기다린 것부터(`sortTodos`). 20줄까지 보이고 나머지는 건수만 적는다.
- 기다리기 시작한 때: 결재는 앞 단계가 끝난 때(첫 단계면 올린 때), 업무 요청은 차례가 나에게 온 때(받기와 날짜 바꾸기는 차례를 옮기지 않는다), 공지는 확인을 요청받은 때, 비품은 내준 때, 연락할 거래처는 그 기록을 적은 때, 계약은 넣은 때, 고객 문의는 마지막 답 뒤에 고객이 처음 말한 것을 적은 때, 매달 하는 일은 원래 날짜, 회의의 할 일은 처음 적힌 때, 교육은 확정되거나 취소된 때, 택배는 도착을 적은 때(다른 사람이 가지고 있으면 가져간 때), 전화 메모는 적은 때, 커피 주문은 연 때(주문할 것은 마감하는 때, 바뀐 것은 바꾼 때), 고장 신고는 고쳤다고 한 때(안 끝난 것은 처음 신고한 때), 방문 손님은 예정을 적은 때(나간 확인이 빠진 것은 온 때), 재직증명서는 신청한 때, 날짜 모으기는 연 때(정할 것은 마지막 사람이 답한 때나 답하기가 끝난 때), 도장은 확인받은 때(확인할 것은 마지막으로 신청하거나 고친 때, 살펴볼 것은 마지막으로 부수를 적은 때), 유료 프로그램의 자리는 물어본 때(퇴사한 사람의 자리는 퇴사한 날), 세금계산서 기록은 확인할 것이 된 날(금액이 다른 것은 적은 때), 회사 차는 떠남을 적은 때, 출장비는 오는 날(정산할 것은 낸 때), 수리 접수는 지금 금액을 적은 때(돌아온 것은 돌아옴을 적은 때)다.
- **하나를 불러오지 못해도 나머지는 보인다.** 못 불러온 것은 0건이 아니라 불러오지 못했다고 적는다. 종류마다 연결과 트랜잭션이 따로이고 한꺼번에 네 개까지만 읽는다(`AT_ONCE`). 그 종류를 읽기 시작한 때부터 2초가 넘으면 `statement_timeout` 으로 DB 의 작업까지 멈춘다(`db.js` 의 `readWithin`). 까닭은 서버 로그에만 남는다.
- 메뉴와 위쪽 줄의 숫자도 같은 방법으로 하나씩 읽는다. 1초 안에 못 세면 그 숫자만 `?` 다.
- 남의 할 일을 보는 화면은 없다. 부서장에게도 없다. 홈을 연 것은 기록하지 않는다.
- 한계: 연차, 경비, 근무 확인, 판매 기록 등은 모으지 않는다. 결재에는 기한이 없어 급한 것도 기한 있는 일 아래에 놓인다. 21번째부터는 각 화면에서 봐야 한다. 홈 한 번에 연결을 네 개까지 쓰므로(연결 모음은 다섯 개) 느린 종류가 있을 때 여러 사람이 함께 열면 다른 화면도 잠깐 기다릴 수 있다. 앞의 넷이 모두 느리면 나머지는 그 뒤에 시작하므로 홈이 뜨는 데 4초까지 걸릴 수 있다.

## 휴대폰에서 결재

같은 주소의 같은 화면이 너비 640px 이하에서 모양만 바뀐다. 기능과 권한은 컴퓨터와 같다. 브라우저 스크립트 없이 HTML 과 CSS 만 쓴다.

- 목록에는 승인 단추가 없다. 문서는 올린 사람·지금 차례 → 입력한 값과 본문 → 결재선 → 첨부 순서이고, 승인·반려는 그 뒤에 있다. 승인 단추 위에 무엇을 승인하는지(올린 사람 · 양식 · 금액) 한 줄이 있고, 반려는 `반려하기` 를 펼쳐야 나온다.
- 로그인하지 않고 연 화면은 `/login?next=` 로 보내고, 로그인하면 돌아간다. 돌아갈 주소는 `src/safe-next.js` 의 `safeNext` 만 정한다. 우리 사이트의 경로가 아니면 홈이다. 그 문서를 볼 수 있는지는 원래 경로가 다시 본다.
- 로그인이 끊긴 채 누른 결재의 승인·반려는 처리하지도 기록하지도 않고, 401 로 로그인 화면과 적던 글을 보여 준다. 다시 로그인해도 저절로 보내지지 않는다.
- 표의 칸에는 `data-label` 로 머리 글자를 넣고, CSS(`table.cards`)가 줄마다 카드로 바꾼다. 카드로 바꾸지 않은 표는 표 안에서만 옆으로 민다.
- 한계: 문서를 끝까지 읽었는지는 서버가 확인하지 않는다. 적던 글은 다시 로그인한 뒤의 문서에 채워지지 않으므로 복사해 두어야 한다. 이 예제는 127.0.0.1 에서만 열리므로 실제 휴대폰으로 열려면 회사 망 연결과 https 가 먼저 필요하다.

## 기록(감사 기록)과 그 한계

누가 언제 무엇을 했는지 `audit_events` 표에 남긴다. 허용된 일뿐 아니라 거부된 시도도 남긴다. 기록 화면(`/audit`)은 `auditor` 역할만 볼 수 있다.

- 남기는 것: 누가, 무엇을(`action`), 어떤 대상에(종류와 번호), 결과(`ok`/`denied`), 언제, 어느 요청에서.
- 남기지 않는 것: 글 제목·본문, 파일 이름·내용, 비밀번호, 로그인에 실패한 아이디.
- 변경(글 저장, 첨부 올리기, 부서 이동, 퇴사 처리, 부서장 변경, 승인 요청과 결재 올리기·처리, 맡기기·거두기·넘기기, 양식의 새 버전, 연차 조정과 새 규칙, 출퇴근 찍기, 근무 확인의 답과 결론, 월 근무의 마감과 정정, 급여 조건·요율·수당·기타 줄 적기, 월급의 올림·돌려보냄·확정·지급 확인과 정정, 명세서의 제공·전달과 담당자의 열람, 카드 파일 가져오기, 부서 예산 정하기·바꾸기, 회의실 예약·취소, 달력의 외근·바쁨 넣기·지우기, 업무 요청의 부탁하기와 처리와 넘기기, 자료실의 새 문서·새 파일·그만 쓰기·다시 쓰기, 비품의 넣기·예약·내주기·반납·받기·취소·쓰지 않음, 품목·거래처·재고 기록, 견적의 만들기·고치기·확인 요청·확인·돌려보내기·보낸 것으로 기록·고쳐서 다시, 주문·출하, 출하 취소·반품·검수, 판매 기록, 발주·입고·입고 취소, 재고 조사의 시작·승인 요청·승인·반려·그만두기, 원가·판매가 넣기, 약속한 값의 넣기·그만 쓰기, 묶음의 빈 원가 채우기, 큰 폐기의 확인, 월 마감과 정정, 처음 받을 돈, 입금 적기·잇기·취소, 통장 파일 올리기와 확인 필요한 줄 정하기, 충당·차액 정리·풀기, 잔액표 확정, 연락 기록, 거래처의 담당 바꾸기와 다음 연락의 미루기·끝내기, 명세서 적기·감액·인정, 지급 요청·승인·완료·그만두기, 공지의 켜기·확인·고치기, 직원 명단 넣기·그만두기, 비밀번호 번호 주기·정하기·바꾸기, 내 로그인 끊기, 역할의 거두기·계속 쓰기, 오류의 표시 바꾸기, 자료 꺼내기의 시작과 끝)의 `ok` 기록은 그 변경과 같은 트랜잭션에 넣는다. 변경이 되돌려지면 기록도 남지 않는다.
- `scripts/transfer.js`, `scripts/offboard.js`, `scripts/set-head.js` 로 한 변경도 기록된다. 로그인한 사람이 없으므로 `actor_id` 는 비어 있다.

기록은 추가만 한다. `UPDATE`, `DELETE`, `TRUNCATE` 는 DB 의 트리거가 막는다. 다만 알아 둘 한계가 있다.

- **DB 관리자 계정까지 막는 것은 아니다.** 표의 주인이나 슈퍼유저는 트리거를 끄거나 지울 수 있고, 표를 통째로 지울 수도 있다 (`npm run db:reset` 이 바로 그렇게 한다).
  그것까지 막으려면 기록을 다른 곳(별도 서버나 한 번만 쓸 수 있는 저장소)에 따로 보관해야 하고, 그건 이 예제의 범위 밖이다.
- 이 예제는 migration 을 돌리는 계정과 앱이 쓰는 계정이 같다. 그래서 앱 계정이 곧 표의 주인이다.
  실제로 쓸 때는 앱 계정을 따로 만들어 `audit_events` 에 `INSERT`, `SELECT` 만 주어야 "앱 계정으로는 고칠 수 없다"가 성립한다.
- 기록하는 일은 지시문의 표에 있는 것뿐이다. 로그아웃, 관리 화면·글쓰기 화면을 여는 것, CSRF 토큰이 틀린 요청, 로그인하지 않은 사람의 요청은 기록하지 않는다.
- 없는 대상(없는 글·게시판·첨부·직원·요청·결재 문서)을 향한 요청은 거부로 기록하지 않는다. 응답은 볼 수 없는 것과 똑같은 404 다.

## 백업과 복원

백업 파일이 있다는 것과 복원이 된다는 것은 다르다. 그래서 복원하면 곧바로 원본(백업 당시)과 대조하고, 하나라도 다르면 실패로 끝난다.

```sh
npm run backup                                   # .data/backups/<시각>/ 에 한 벌을 만들고 그 경로를 찍는다
npm run backup -- /mnt/backup/office-lab         # 다른 폴더에 둘 때
createdb office_lab_restore                      # 복원할 빈 DB 를 새로 만든다
npm run restore -- <백업 폴더> postgres://.../office_lab_restore /srv/office-lab/files-restore
npm run verify-restore -- <백업 폴더> postgres://.../office_lab_restore /srv/office-lab/files-restore   # 대조만 다시
```

백업 한 벌은 폴더 하나다.

- `db.dump` — `pg_dump -Fc`. 로그인 세션(`sessions`), 명단 미리 보기의 줄(`people_import_rows`), 비밀번호 번호(`password_resets`), 틀린 로그인의 수와 비밀 값(`login_pauses`, `app_secrets`), 증명서 확인 화면에서 틀린 것(`certificate_tries`), 매일 도는 백업의 결과(`backup_runs`, `restore_checks`), 멈춤과 올리기의 결과(`app_pause`, `releases`), 오류 번호의 기록(`error_reports`), 꺼낸 묶음의 기록(`exports`)은 표 구조만 있고 내용은 넣지 않는다.
- `files.tar.gz` — 첨부 파일 묶음. 그 시점의 `attachments`(글), `approval_attachments`(결재), `library_files`(자료실의 모든 버전) 행이 가리키는 파일만 넣는다.
- `manifest.json` — 만든 시각, 원본 DB, 적용된 migration 목록, 표마다 행 수와 내용 지문(md5), 첨부 파일마다 저장 이름·크기·sha256, 두 묶음의 sha256.

DB 와 파일은 같은 시점의 것을 한 벌로 다룬다. DB 스냅숏 하나를 열어 두고 `pg_dump --snapshot` 과 목록표의 숫자를 모두 그 스냅숏에서 읽으며,
파일은 그 스냅숏에 있는 첨부 행의 것만 묶는다. 원본에서 이미 첨부 행과 파일이 어긋나 있으면(파일이 없거나 크기가 다르면, 자료실은 DB 에 적힌 sha256 과 달라도) 백업하지 않고 오류를 낸다.
도중에 실패하면 `<시각>.partial` 폴더를 지우므로, `<시각>` 폴더가 있으면 다 만들어진 백업이다.

**복원은 빈 DB 와 빈 폴더에만 한다.** 아래 중 하나라도 걸리면 아무것도 쓰지 않고 종료 코드 1 로 끝난다.

- 대상 DB 가 백업한 원본 DB 다 (서버 고유 번호·DB 이름·oid 로 알아본다).
- 대상 DB 에 표·뷰·시퀀스가 하나라도 있다. 운영 DB 위에 덮어쓰는 복원은 하지 않는다. 늘 새 DB 를 만들어 복원하고, 대조가 통과한 뒤에 앱이 그쪽을 보게 바꾼다.
- 대상 파일 폴더가 비어 있지 않다 (없으면 만든다).
- 백업이 온전하지 않다 (목록표가 없거나, 묶음의 sha256 이 목록표와 다르거나, 묶음 안 파일이 목록표와 다르다).

확인이 끝나면 `pg_restore --single-transaction --no-owner --no-acl` 로 DB 를 넣고(실패하면 대상 DB 는 빈 채로 남는다), 세션 표를 비우고, 파일 묶음을 푼 뒤 대조한다.
복원한 시스템에서는 **모두 다시 로그인한다.** 기록(`audit_events`)은 복원한 DB 에서도 그대로 추가만 할 수 있다.

대조(`verify-restore`)가 보는 것: migration 목록, 표마다 행 수와 내용 지문, 빠지거나 더 생긴 표, 남은 세션, 목록표의 파일마다 있는지·크기·sha256,
그리고 세 첨부 표(글, 결재, 자료실)의 행과 폴더의 파일이 서로 빠짐없이 짝이 맞는지(행만 있거나 파일만 있으면 실패). 다른 곳을 한 줄씩 찍고, 하나라도 있으면 종료 코드 1.

알아 둘 한계:

- 백업 폴더에는 비밀번호 해시와 글·첨부가 그대로 들어 있다. 운영 DB 만큼 조심해서 보관한다 (이 예제는 백업을 암호화하지 않는다).
- 백업은 같은 서버 안의 폴더에 만든다. 서버가 통째로 없어져도 남게 하려면 백업 폴더를 다른 곳으로 옮겨 두어야 한다 (이 예제의 범위 밖).
- 원본 폴더에 있지만 DB 에 행이 없는 파일(고아 파일)은 백업에 넣지 않는다.
- 파일을 푸는 단계에서 실패하면 DB 는 이미 들어가 있다. 그 대상 DB 를 지우고 새로 만들어 다시 복원한다.
- 내용 지문은 같은 PostgreSQL 판끼리 비교하는 것을 전제로 한다. 판이 다른 서버로 옮기면 값 표기가 달라 "내용이 다릅니다" 가 나올 수 있다.

### 매일 도는 백업

`npm run backup:daily` 한 번이 하루치 일이다. 앱은 시간을 재지 않는다. `crontab -e` 로 아래 한 줄을 넣으면 매일 02:00(그 컴퓨터의 시간대)에 돈다.

```
0 2 * * * cd /home/me/office-lab && /usr/bin/node scripts/backup-daily.js >> backup-daily.log 2>&1
```

`/home/me/office-lab` 과 `/usr/bin/node` 는 각자 것으로 바꾼다(`command -v node`). cron 은 `PATH` 가 짧으니 `pg_dump` 가 `/usr/bin` 에 없으면 crontab 위쪽에 `PATH=` 도 적는다. 출력은 `backup-daily.log` 에 쌓인다. 백업을 둘 폴더는 `BACKUP_DIR`(기본 `.data/backups`)이고, 앱도 같은 값을 읽어야 한다.

- 한 벌을 만들고 → 다시 읽어 확인하고(목록표, 두 묶음의 sha256, 파일 묶음 안의 이름) → 성공으로 적고 → 성공한 것 가운데 새것 7벌(`KEEP`)만 남긴다. **실패한 날은 아무것도 지우지 않는다.** `backup_runs` 에 성공으로 적힌 폴더만 지우고, 손으로 만든 백업과 모르는 폴더는 그대로 둔다.
- 백업은 됐는데 오래된 것을 지우다 막히면 성공으로 두고 `오래된 것을 지우지 못했습니다` 를 따로 적는다. 종료 코드는 실패했을 때와 이때 1 이다.
- 한 번에 하나만 돈다. 앞의 것이 돌고 있으면 `건너뜀`(종료 코드 0)이다. 도는 중에 꺼진 것은 `중간에 멈춤` 으로 보이고, 다음에 돌 때 표도 그렇게 고친다.
- 실패한 까닭은 `공간 부족`, `DB 에 연결하지 못함`, `첨부 파일이 없음`, `확인에서 다름`, `그 밖` 중 하나다. 자세한 글은 명령의 출력에만 있고, 거기서도 비밀번호와 접속 주소는 가린다.
- 마지막 결과는 백업 폴더의 `last-run.json` 에도 적는다. DB 에 연결하지 못한 날은 여기에만 남고, 다음에 연결되면 표로 옮긴다.
- 운영 담당(`operator`)이 `운영`(`/ops/backups`)에서 `마지막 시도`, `마지막 성공`, `마지막 실패`, `마지막 복원 확인` 을 따로 본다. 마지막 성공이 24시간(`LATE_HOURS`)보다 오래됐거나 없으면 `어젯밤 백업이 없습니다` 가 나오고 메뉴에 1 이 붙는다. 다른 사람은 시스템 관리자도 404 다.
- `마지막 복원 확인` 은 `npm run restore` 가 대조까지 마친 때다. `backup:daily` 가 만든 백업이고 `DATABASE_URL` 이 그 원본 DB 일 때만 적는다. **백업이 성공했다는 것과 되살릴 수 있다는 것은 다르다.**
- 한계: **컴퓨터가 꺼져 있으면 백업도 이 화면의 알림도 없다. 같은 컴퓨터에 둔 백업은 그 컴퓨터가 고장 나면 같이 없어진다.** 다른 곳에 옮기는 것은 이 예제에 없다. 화면을 열지 않으면 늦은 것을 모른다(메일이나 문자를 보내지 않는다). DB 에 며칠 내리 연결하지 못하면 파일에는 마지막 하나만 남는다. 확인에서 걸린 폴더와 도는 중에 꺼져 남은 `.partial` 폴더는 저절로 지우지 않는다. DB 를 되살리거나 새로 만들면 표가 비므로, 그 전에 만든 백업은 모르는 폴더가 되어 사람이 지워야 한다. `backup-daily.log` 는 저절로 줄지 않는다.

## 새 버전 올리기와 되돌리기

돌아가는 것은 두 가지다. **코드만** 앞 버전으로 바꾸면 방금 입력한 것이 그대로 있고, **자료를** 백업한 때로 돌리면 그 뒤에 입력한 것이 없어진다. `npm run rollback` 은 코드만 바꾼다.

버전마다 폴더를 따로 두고, 서버는 `current` 링크의 코드로 켠다.

```
/srv/office-lab/
  v1/  v2/              버전 폴더. 저마다 npm ci 까지 해 둔다
  current -> v1         지금 것. 처음 한 번만 손으로 만든다: ln -s v1 current
  previous -> …         바로 앞의 것. release 가 만든다
  files/  backups/      첨부와 백업. 버전 폴더 밖에 둔다
```

`.env` 는 버전 폴더마다 있어야 한다(또는 환경 변수로 준다). `FILES_DIR` 과 `BACKUP_DIR` 은 **버전 폴더 밖의 전체 경로**로 적는다. 기본값은 버전 폴더 안이라 새 버전에서 첨부가 안 보이게 되므로, `release` 가 받지 않는다. `EXPORT_DIR` 도 밖에 둔다. 이것은 `release` 가 보지 않으며, 안에 두면 앞 버전에서 꺼낸 묶음을 새 버전이 지우지 못한다. 버전 폴더들이 있는 곳은 `APPS_DIR` 이고, 없으면 지금 코드 폴더의 바로 위다.

```sh
cd /srv/office-lab/current
npm run pause -- "새 버전을 올립니다"      # '이제 멈췄습니다' 가 나와야 멈춘 것이다
npm run release -- /srv/office-lab/v2
# 서버를 다시 켠다. 켜고 끄는 방법은 회사마다 달라 이 명령이 하지 않는다
cd /srv/office-lab/current && npm run resume
```

이상하면 `npm run rollback` 을 하고 서버를 다시 켠다.

- **멈춤**: 저장 요청(GET·HEAD·OPTIONS 가 아닌 모든 요청)은 503 이고 저절로 다시 보내지 않는다. 로그인과 로그아웃, 보는 것은 된다. 모든 화면의 맨 위에 까닭과 멈춘 때가 나온다. 날짜가 된 인사 발령도 멈춘 동안 반영하지 않는다(`orders:apply` 도).
- 저장 요청은 DB 의 공유 잠금을 얻은 뒤에 멈췄는지 보고, 응답이 끝날 때까지 쥔다. 브라우저가 도중에 끊겨도 저장이 끝날 때까지 쥔다. `pause` 는 멈춤을 켜고 하던 저장이 모두 끝나기를 30초까지 기다린다. 못 기다리면 도로 연다(앞서 멈춰 있었으면 그대로 둔다).
- **`release`**: 멈췄는지 → 하루치 백업 → 새 코드의 migration 적용 → 새 코드를 다른 포트에 띄워 `/healthz` → `current` 바꾸기. 안 되면 그 단계에서 끝나고 `current` 는 그대로다. 성공해도 실패해도 입력은 멈춘 채로 있다. **이미 적용한 migration 은 되돌리지 않는다.**
- **앞 코드가 쓰는 표나 칸을 지우거나 뜻을 바꾸는 migration 은 이 방법으로 올릴 수 없다.** migration 을 적용한 때부터 서버를 다시 켤 때까지 앞 코드가 새 표를 보고 돈다. 더하기만 하는 것이어야 한다.
- **`rollback`**: `current` 를 바로 앞 폴더로 바꾼다. 앞 버전의 `migrations/` 목록과 DB 에 적용된 목록이 똑같지 않으면 되돌리지 않고 다른 것을 적는다. 그래서 새 버전이 migration 을 하나라도 더했으면 되돌리지 못한다. 고친 새 버전을 다시 올리거나, 백업으로 자료까지 되돌릴지는 사람이 정한다. 한 단계만 되돌린다. 멈추지 않아도 된다.
- **`GET /healthz`**: 로그인 없이 `{"ok":true,"version":"…"}`. DB 에 연결되고 migration 목록이 코드와 같으면 200, 아니면 503 과 `"ok":false`. 버전은 `package.json` 의 것이므로 올릴 때마다 바꾼다. migration 이 있는 버전을 올리면, 서버를 다시 켤 때까지 앞 코드의 `/healthz` 는 503 이다. 이것으로 서버를 저절로 끄고 켜게 해 두었으면 알아 둔다.
- `npm run db:migrate` 도 멈춘 동안에만 된다. 빈 DB 와 `db:reset` 은 그대로 된다. 이 편 앞의 DB(`app_pause` 가 없다)는 멈출 방법이 없어 멈췄는지 보지 않고 하므로, **서버를 끄고** 한다. 이 README 의 다른 곳에 있는 `db:migrate` 도 같다.
- 운영 담당은 `운영` 의 `버전과 멈춤`(`/ops/releases`)에서 떠 있는 서버의 버전, 입력 상태, 최근 10번의 결과를 본다. `app_pause` 와 `releases` 의 내용은 백업에 넣지 않는다.
- 한계: 멈춘 동안에도 화면을 여는 것에 딸린 기록(열람 기록, 마지막으로 쓴 때, 명세서를 처음 연 때 등)과 로그인은 DB 에 남는다. `db:seed`, `transfer`, `offboard`, `set-head`, `sample:*` 와 직접 치는 SQL 은 멈춤을 보지 않는다. `/healthz` 가 된다고 저장이 되는 것은 아니다. migration 은 이름만 견주므로 적용한 뒤 파일을 고친 것은 모른다. 저장은 한 번에 다섯까지 돌고(`HOLD_MAX`) 나머지는 기다린다. 느리게 올라오는 파일 다섯 개가 그 자리를 다 쓸 수 있고, 그동안 `pause` 도 못 끝난다. 누가 멈추고 열었는지, 올리기가 실패한 자세한 까닭은 표에 남지 않는다(까닭은 명령의 출력에만). `pause` 를 기다리다 명령을 억지로 끄면 멈춘 채로 남을 수 있으니 `resume` 으로 연다. DB 에 연결하지 못하면 `rollback` 도 하지 않는다.

## 오류 번호로 찾기

앱이 예상하지 못한 오류(500)가 나면 화면에 `E-7K3M-Q9TX` 같은 번호가 나온다. 직원은 그 번호를 말하고, 운영 담당(`operator`)은 `운영` 의 `오류`(`/ops/errors`)에서 번호로 찾는다. 소문자여도, `E-` 와 줄표가 없어도 된다. 다른 사람은 시스템 관리자도, 오류를 겪은 본인도 404 다.

- 빈칸, 권한 없음, 없는 주소, 먼저 고침처럼 앱이 알고 답한 것에는 번호가 없다. 읽을 수 없는 주소(400)와 너무 큰 본문(413), 보내다 브라우저가 끊은 요청도 번호를 만들지 않는다.
- 남기는 것: 번호, 때, 방식, 화면의 모양(`/tasks/:id`), 종류(`DB`/`파일`/`앱`), 누구, 앱 버전, 요청 번호. **주소에 든 값, `?` 뒤, 적은 글, 파일 이름, 쿠키, 오류의 원문은 표에도 화면에도 없다.**
- **원문과 스택은 서버 출력에만 있다.** 줄 앞의 번호로 찾는다. DB 오류의 원문에는 사용자가 적은 글이 섞일 수 있으니, 이 출력을 파일로 모은다면 아무나 못 보게 둔다(예: `chmod 600`).
- 저장하다 난 오류의 화면은 `저장됐는지 확실하지 않습니다` 라고 한다. 저장이 끝난 뒤에 난 오류일 수도 있어서다.
- 표에 적는 일은 2초(`SAVE_MS`)까지만 기다린다. 못 적으면 화면이 그렇게 알리고, 번호와 원문은 서버 출력에만 남는다. 앱과 따로 연결을 두 개까지 쓴다.
- 파일을 내려받는 중에 난 오류는 화면을 바꿀 수 없어, 기록하고 연결을 끊는다. 그 사람은 번호를 보지 못한다.
- 표시는 `새 오류`, `보는 중`, `끝남` 이고 어느 쪽으로든 바꿀 수 있다. 메모는 200자까지 한 줄이다. 메뉴의 `운영` 옆 숫자는 `새 오류` 의 수에, 백업이 늦었으면 1 을 더한 것이다.
- 30일(`KEEP_DAYS`)이 지난 것은 운영 담당이 오류 화면을 열 때와 `npm run backup:daily` 때 지운다. 백업이 실패한 날에도 지운다. 입력을 멈춘 동안 화면을 연 것으로는 지우지 않는다.

연습: `npm run sample:error` 는 `/tasks/:id` 에서 난 것으로 적은 기록 세 건을 더한다. 앱을 고장 내지는 않는다. 오류 화면을 직접 보려면 **연습 DB 에서만** 표 이름을 잠깐 바꾼다.

```sh
psql postgres://postgres:postgres@127.0.0.1:5432/office_lab -c 'ALTER TABLE tasks RENAME TO tasks_x'   # 주소는 .env 의 DATABASE_URL
# 업무 요청(/tasks)을 연다. 번호가 나온다
psql postgres://postgres:postgres@127.0.0.1:5432/office_lab -c 'ALTER TABLE tasks_x RENAME TO tasks'   # 꼭 되돌린다
```

- 한계: 같은 오류도 한 건씩 쌓여 50건 밖으로 밀려난 것은 번호로만 찾는다. 새 오류를 메일이나 문자로 알리지 않는다. 메뉴의 숫자나 홈의 한 칸만 못 읽은 것은 화면이 떠서 번호가 없고 서버 출력에만 남는다. 지울 때를 앱이 재지 않으므로, 오류 화면도 열지 않고 하루치 일도 돌지 않으면 30일이 지나도 표에 남는다. 서버 출력은 저절로 지우지 않는다.

## 맡길 때 볼 한 장

켜고 끄기(`start`), 입력 멈추기와 열기(`pause`), 백업 보기(`backup`), 오류 번호로 찾기(`error`), 되돌리기(`rollback`). 이 다섯 가지를 어디서 하는지, 지금 어떤지, 사람이 적어 둔 글, 그 글로 해 본 기록을 한 화면에서 본다(`/handbook`).

- 운영 담당(`operator`)과 시스템 관리자(`system_admin`)가 보고, 글을 쓰고, 해 봄을 적는다(`policy.js` 의 `canSeeHandbook`). 다른 사람은 404 다. 시스템 관리자에게 열리는 것은 이 한 장뿐이고 `/ops/…` 는 그대로 404 다.
- 다섯 가지와 어디서 하는지는 `src/handbook.js` 의 `ITEMS` 에 있다. 명령이나 주소가 바뀌면 여기도 고친다.
- **지금 상태는 저장하지 않고 볼 때마다 읽는다.** 하나가 2초 안에 안 읽히면 그것만 `읽지 못함` 이고 까닭은 서버 출력에 남는다. 이 화면에서 멈추기, 백업, 되돌리기를 실행하지는 않는다.
- **준비된 일은 적어 둔 글이 있는 것이다**(`isReady`). 막힌 기록만 있어도 준비된 것으로 센다. 이 다섯 가지에 대한 표시이지, 시스템 전체를 문제없이 맡을 수 있다는 뜻이 아니다.
- 글을 고치면 차수가 오르고 앞 글은 접혀서 남는다. 해 본 것은 그때의 글에 딸려 있어, 새 글에서는 0 부터 다시 센다. 글도 해 본 것도 고치거나 지울 수 없다.
- 해 봄에는 떠 있던 버전이 함께 남는다. 막혔으면 어디서 막혔는지를 꼭 적는다. 멈추기와 되돌리기는 연습용으로 따로 둔 곳에서 해 본다.
- 거절하는 순서: 볼 수 없거나 없는 이름이면 404 → 내가 이미 저장한 `submit_key` 면 302 → 글이 없거나 그사이 바뀌었으면 409 → 틀린 값이면 400.
- 기록: `handbook.note`(`item`, `version`), `handbook.try`(`item`, `result`). 글과 막힌 까닭은 넣지 않는다. 볼 수 없는 사람이 적으려 한 것은 `denied` 다.
- 앞 편의 DB 를 이어 쓸 때는 `npm run db:migrate` 만 하면 된다.
- 해 보기: `npm run sample:handbook` 뒤에 `jung` 으로 `맡길 때 볼 한 장` 을 연다. 다섯 가지가 모두 준비된 것으로 나오지만, `오류 번호로 찾기` 는 `choi` 가 막혔고 둘은 아무도 해 보지 않았다.
- 한계: 글이 맞는지, 정말 해 봤는지 앱은 모른다. 비밀번호를 적어도 막지 못하고, 적으면 앞 글로 계속 남는다. 버전이 올라가도 해 본 것을 다시 하라고 알리지 않는다. 서버나 DB 가 꺼지면 이 화면도 안 열리므로, 켜는 법은 다른 곳에도 적어 둔다.

## 자료 전부 꺼내기

반출 담당(`exporter`)이 `자료 꺼내기`(`/exports`)에서 업무 자료와 첨부를 한 묶음(`.tar.gz`)으로 꺼낸다. 까닭과 지금 비밀번호를 적어야 한다. 다른 사람은 시스템 관리자도 404 다.

**백업이 아니다.** 사람이 엑셀로 열어 보는 것이다. 이 묶음으로 이 프로그램을 되살릴 수 없고, 다른 프로그램에 바로 들어간다는 뜻도 아니다.

- 들어가는 것: `자료/<표>.csv`(표마다 하나), `첨부/<저장 이름>` 과 `첨부/목록.csv`, `설명서.md`(표마다 한 줄 설명과 이어지는 칸), `건수.csv`(표마다 몇 줄, 뺀 표와 까닭), `확인.txt`(파일마다 sha256).
- 빼는 표와 칸은 `src/export-bundle.js` 의 `LEFT_OUT` 한 곳에 까닭과 함께 있다. **새 표는 저절로 들어간다.** 아래 때에는 꺼내지 않고 실패한다. 사람이 정해 코드에 적는다.
  - 칸 이름에 `hash`, `secret`, `token`, `password` 가 있는데 넣을지 뺄지 적어 두지 않았다.
  - `LEFT_OUT` 에 적은 표나 칸이 DB 에 없다(이름이 바뀌어 빠져나갈 수 있다).
  - 새 표에 `storage_key` 칸이 있는데 첨부를 어떻게 꺼낼지 적어 두지 않았다.
- 모든 표를 한 시점에서 읽는다. 첨부가 디스크에 없거나 크기가 다르면(자료실은 적힌 sha256 과 달라도) 실패한다. 다 만든 뒤 묶음을 다시 읽어 맞을 때만 내준다.
- 엑셀이 계산식으로 읽을 수 있는 글자(`=`, `+`, `-`, `@`, 탭, 줄바꿈으로 시작) 앞에 `'` 를 붙인다. 화면마다 있는 CSV 내려받기도 같은 규칙이다(`src/csv-write.js`).
- 한 번에 하나만 만든다. 만드는 중에 앱이 꺼지면 다음에 앱을 켜거나 화면을 열 때 `실패` 로 적는다.
- 만든 사람만 받고, 24시간(`KEEP_HOURS`)이 지나면 화면을 열 때와 앱이 켜질 때 지운다. **받은 뒤의 파일은 앱이 지울 수 없다.**
- 묶음은 `EXPORT_DIR`(기본 `.data/exports`)에 있고 폴더는 700, 파일은 600 이다. `public/` 이나 첨부 폴더 안이거나, 이미 있는 폴더를 다른 계정도 볼 수 있으면 앱이 켜지지 않는다.

받은 묶음은 이 코드가 있는 다른 컴퓨터에서도 확인할 수 있다. DB 는 필요 없다(`npm install` 은 해 둔다). 나온 sha256 을 화면의 것과 견준다.

```sh
npm run export:verify -- "받은 묶음.tar.gz"
```

- 한계: 묶음은 **암호화하지 않는다.** `확인.txt` 는 빠지거나 상한 것을 찾는 것이고, 누가 일부러 고치고 `확인.txt` 까지 고친 것은 화면의 sha256 과 견주어야 안다. 비밀일 수 있는 칸은 이름으로만 찾으므로, 이름이 평범한 칸이나 본문에 적은 비밀번호는 걸러지지 않는다. CSV 에서는 값이 없는 것과 빈 글자가 똑같이 빈칸이다. 만드는 동안 표를 읽는 트랜잭션이 열려 있어 그때 migration 을 하면 기다릴 수 있고, `pause` 는 만드는 중인 것을 기다리지 않는다. 화면도 안 열고 앱도 다시 켜지 않으면 24시간이 지나도 파일이 남는다(받을 수는 없다). 디스크에는 풀린 CSV 와 묶음이 함께 들어갈 자리가 있어야 한다.

MIT License.
