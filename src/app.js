import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadUser, requireLogin, checkCsrf, isMultipart, CSRF_MESSAGE } from './auth.js';
import { lastErrorHandler } from './error-page.js';
import { notFound } from './views.js';
import { requestId } from './audit.js';
import { withCounts } from './notifications.js';
import { withUnrecorded } from './sales.js';
import { withOnboarding } from './onboarding.js';
import { withPeople } from './people.js';
import { applyBeforeRequest, withPersonnel } from './personnel.js';
import { withWorkChecks } from './work-checks.js';
import { withPayslips } from './payslips.js';
import { withNotices } from './notices.js';
import { withTasks } from './tasks.js';
import { withAssets } from './assets.js';
import { withContracts } from './contracts.js';
import { withInquiries } from './inquiries.js';
import { makeAtStart } from './routines.js';
import { withParcels } from './parcels.js';
import { withDrinks } from './drinks.js';
import { withFaults } from './faults.js';
import { withVisits } from './visits.js';
import { withPolls } from './date-polls.js';
import { withStamps } from './stamps.js';
import { withServices } from './services.js';
import { withTaxRecords } from './tax-records.js';
import { withAccountChanges } from './account-changes.js';
import { withFaqs } from './faqs.js';
import { withFeedback } from './feedback.js';
import { withTrips } from './trips.js';
import { withArrivals } from './arrivals.js';
import { tryDropOldTries } from './certificates.js';
import { tryForgetMemos, withMemos } from './phone-memos.js';
import { tryForget, withRepairs } from './repairs.js';
import { withReorder } from './reorder.js';
import { withExpiry } from './expiry.js';
import { withRoleReviews } from './role-reviews.js';
import { resolveBackupDir, withBackups } from './backup-status.js';
import { prepareExportDir, tidyAtStart } from './exports.js';
import { holdWrites } from './pause.js';
import { healthz } from './version.js';
import { homeRoutes } from './routes/home.js';
import { searchRoutes } from './routes/search.js';
import { overviewRoutes } from './routes/overview.js';
import { boardRoutes } from './routes/boards.js';
import { noticeRoutes } from './routes/notices.js';
import { adminRoutes } from './routes/admin.js';
import { closedError, closedGate, featureRoutes, readFeatures, unlessClosed } from './routes/features.js';
import { roleReviewRoutes } from './routes/role-reviews.js';
import { fileRoutes, UPLOAD_PATH } from './routes/files.js';
import { auditRoutes } from './routes/audit.js';
import { requestRoutes } from './routes/requests.js';
import { taskRoutes } from './routes/tasks.js';
import { routineRoutes } from './routes/routines.js';
import { meetingRoutes } from './routes/meetings.js';
import { courseRoutes } from './routes/courses.js';
import { parcelRoutes } from './routes/parcels.js';
import { phoneMemoRoutes } from './routes/phone-memos.js';
import { drinkRoutes } from './routes/drinks.js';
import { faultRoutes } from './routes/faults.js';
import { visitRoutes } from './routes/visits.js';
import { certificateRoutes } from './routes/certificates.js';
import { datePollRoutes } from './routes/date-polls.js';
import { stampRoutes } from './routes/stamps.js';
import { serviceRoutes } from './routes/services.js';
import { taxRecordRoutes } from './routes/tax-records.js';
import { tripRoutes } from './routes/trips.js';
import { priceCheckRoutes } from './routes/price-checks.js';
import { arrivalRoutes } from './routes/arrivals.js';
import { lotCheckRoutes } from './routes/lot-checks.js';
import { accountChangeRoutes } from './routes/account-changes.js';
import { passRoutes } from './routes/passes.js';
import { faqRoutes } from './routes/faqs.js';
import { feedbackRoutes } from './routes/feedback.js';
import { vehicleRoutes } from './routes/vehicles.js';
import { handoverRoutes } from './routes/handover.js';
import { libraryRoutes } from './routes/library.js';
import { delegationRoutes } from './routes/delegations.js';
import { formRoutes } from './routes/forms.js';
import { approvalRoutes } from './routes/approvals.js';
import { leaveRoutes } from './routes/leave.js';
import { attendanceRoutes } from './routes/attendance.js';
import { expenseRoutes } from './routes/expenses.js';
import { budgetRoutes } from './routes/budgets.js';
import { cardRoutes } from './routes/cards.js';
import { roomRoutes } from './routes/rooms.js';
import { assetRoutes } from './routes/assets.js';
import { contractRoutes } from './routes/contracts.js';
import { calendarRoutes } from './routes/calendar.js';
import { itemRoutes } from './routes/items.js';
import { stockRoutes } from './routes/stock.js';
import { bundleRoutes } from './routes/bundles.js';
import { expiryRoutes } from './routes/expiry.js';
import { reorderRoutes } from './routes/reorder.js';
import { quoteRoutes } from './routes/quotes.js';
import { orderRoutes } from './routes/orders.js';
import { returnRoutes } from './routes/returns.js';
import { saleRoutes } from './routes/sales.js';
import { dueRoutes } from './routes/dues.js';
import { statementRoutes } from './routes/statements.js';
import { contactRoutes } from './routes/contacts.js';
import { partnerLogRoutes } from './routes/partner-logs.js';
import { inquiryRoutes } from './routes/inquiries.js';
import { repairRoutes } from './routes/repairs.js';
import { bankFileRoutes } from './routes/bank-files.js';
import { paymentRoutes } from './routes/payments.js';
import { purchaseRoutes } from './routes/purchases.js';
import { payableRoutes } from './routes/payables.js';
import { priceRoutes } from './routes/prices.js';
import { dealRoutes } from './routes/deals.js';
import { lotRoutes } from './routes/lots.js';
import { marginRoutes } from './routes/margins.js';
import { countRoutes } from './routes/counts.js';
import { closingRoutes } from './routes/closing.js';
import { onboardingRoutes } from './routes/onboarding.js';
import { passwordRoutes } from './routes/passwords.js';
import { sessionRoutes } from './routes/sessions.js';
import { peopleRoutes } from './routes/people.js';
import { peopleImportRoutes } from './routes/people-import.js';
import { personnelRoutes } from './routes/personnel.js';
import { workCheckRoutes } from './routes/work-checks.js';
import { workMonthRoutes } from './routes/work-months.js';
import { payrollRoutes } from './routes/payroll.js';
import { payslipRoutes } from './routes/payslips.js';
import { opsRoutes } from './routes/ops.js';
import { handbookRoutes } from './routes/handbook.js';
import { exportRoutes } from './routes/exports.js';
import { notificationRoutes } from './routes/notifications.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

// 파일 폴더: createApp 에 준 값 → 환경 변수 FILES_DIR → .data/files. 없으면 만든다.
// 웹으로 바로 열리는 public/ 안에는 둘 수 없다. 받는 길은 권한 검사를 거치는 내려받기 주소 하나뿐이어야 한다.
export function prepareFilesDir(given) {
  const dir = path.resolve(root, given || process.env.FILES_DIR || '.data/files');
  const rel = path.relative(path.join(root, 'public'), dir);
  if (rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))) {
    throw new Error('파일 폴더(FILES_DIR)는 public/ 안에 둘 수 없습니다.');
  }
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

// extraRoutes: 확인 스크립트가 끼우는 경로 (64편). 처음 값은 없다.
export function createApp(pool, { filesDir, backupDir, exportDir, extraRoutes } = {}) {
  const dir = prepareFilesDir(filesDir);
  const backups = resolveBackupDir(backupDir);   // 읽기만 한다
  const bundles = prepareExportDir(exportDir, dir);
  tidyAtStart(pool, bundles);   // 꺼내다 멈춘 것과 지난 것 (65편). 기다리지 않는다
  makeAtStart(pool);   // 꺼져 있던 동안의 매달 하는 일 (71편). 기다리지 않는다
  tryForget(pool);   // 돌려준 지 오래된 수리 접수의 이름 지우기 (76편). 기다리지 않는다
  tryForgetMemos(pool);   // 끝난 지 오래된 전화 메모의 글 지우기 (82편). 기다리지 않는다
  tryDropOldTries(pool);   // 증명서 확인 화면에서 틀린 지 하루가 지난 것 지우기 (86편). 기다리지 않는다
  const app = express();
  app.disable('x-powered-by');
  app.use(requestId);   // 요청마다 번호를 붙인다. 기록(audit_events)의 request_id 가 된다.
  app.use(express.static(path.join(root, 'public')));
  app.get('/healthz', healthz(pool));   // 로그인도 멈춤도 보지 않는다
  // 결재 문서 한 건은 본문 2만 자와 입력 칸 20개 × 2천 자까지다. 한글은 주소 부호화로 한 글자가 9바이트가 된다.
  app.use(express.urlencoded({ extended: false, limit: '1mb' }));
  app.use(holdWrites(pool));   // 아래의 모든 저장보다 먼저. 본문을 받은 뒤라, 느리게 보내는 요청이 잠금을 쥐고 있지 않는다 (파일 올리기는 뒤에서 받는다)
  app.use(applyBeforeRequest(pool));   // 날짜가 된 인사 발령을 먼저 반영한다. 그래야 아래에서 읽는 사용자가 새 소속이다
  app.use(loadUser(pool));
  app.use(readFeatures(pool));   // 꺼진 업무 (98편). 요청마다 읽는다
  app.use(unlessClosed(checkCsrf));
  // checkCsrf 는 multipart POST 를 건너뛴다. 본문을 읽은 뒤 토큰을 다시 검사하는 경로(파일 올리기)만 통과시키고,
  // 나머지 경로로 온 multipart POST 는 여기서 막는다 (토큰 검사 없이 처리되는 길을 남기지 않는다).
  app.use(unlessClosed((req, res, next) => {
    if (req.method === 'POST' && req.user && isMultipart(req) && !UPLOAD_PATH.test(req.path)) {
      return res.status(403).send(CSRF_MESSAGE);
    }
    next();
  }));

  app.use(withCounts(pool));   // 위쪽 줄의 숫자 두 개
  app.use(withUnrecorded(pool));   // 메뉴의 판매 옆 숫자
  app.use(withOnboarding(pool));   // 메뉴의 입사 준비 옆 숫자
  app.use(withPeople(pool));   // 메뉴의 직원 옆 숫자
  app.use(withPersonnel(pool));   // 메뉴의 인사 발령 옆 숫자
  app.use(withWorkChecks(pool));   // 메뉴의 근무 확인 옆 숫자
  app.use(withPayslips(pool));   // 메뉴의 내 명세서 옆 숫자
  app.use(withNotices(pool));   // 메뉴의 게시판 옆 숫자
  app.use(withTasks(pool));   // 메뉴의 업무 요청 옆 숫자
  app.use(withAssets(pool));   // 메뉴의 비품 옆 숫자
  app.use(withContracts(pool));   // 메뉴에 계약을 보일지
  app.use(withInquiries(pool));   // 메뉴의 고객 문의 옆 숫자
  app.use(withParcels(pool));   // 메뉴의 택배 옆 숫자
  app.use(withMemos(pool));   // 메뉴의 전화 메모 옆 숫자
  app.use(withDrinks(pool));   // 메뉴의 커피 주문 옆 숫자
  app.use(withFaults(pool));   // 메뉴의 고장 신고 옆 숫자
  app.use(withVisits(pool));   // 메뉴의 방문 손님 옆 숫자
  app.use(withPolls(pool));   // 메뉴의 날짜 모으기 옆 숫자
  app.use(withStamps(pool));   // 메뉴의 도장 옆 숫자
  app.use(withServices(pool));   // 메뉴의 유료 프로그램 옆 숫자와, 내 자리를 보일지
  app.use(withTaxRecords(pool));   // 메뉴의 세금계산서 기록 옆 숫자
  app.use(withAccountChanges(pool));   // 메뉴의 계좌 변경 확인 옆 숫자
  app.use(withFaqs(pool));   // 메뉴의 자주 묻는 답 옆 숫자
  app.use(withFeedback(pool));   // 메뉴의 불편 모음 옆 숫자
  app.use(withTrips(pool));   // 메뉴의 출장비 옆 숫자
  app.use(withArrivals(pool));   // 메뉴의 들어올 물건 옆 숫자
  app.use(withRepairs(pool));   // 메뉴의 수리 접수 옆 숫자
  app.use(withReorder(pool));   // 메뉴의 다시 주문할 것 옆 숫자
  app.use(withExpiry(pool));   // 메뉴의 곧 만료 옆 숫자
  app.use(withRoleReviews(pool));   // 메뉴의 관리 옆 숫자
  app.use(withBackups(pool, backups));   // 메뉴의 운영 옆 숫자
  app.use(closedGate);   // 꺼진 업무의 주소는 여기서 끝난다. 모든 경로보다 먼저
  app.use(homeRoutes(pool));
  app.use(searchRoutes(pool));
  app.use(overviewRoutes(pool));
  app.use(boardRoutes(pool));
  app.use(noticeRoutes(pool));
  app.use(roleReviewRoutes(pool));   // adminRoutes 보다 먼저 와야 관리자가 아닌 사람의 시도를 여기서 기록한다
  app.use(featureRoutes(pool));   // 이것도 같은 까닭으로 adminRoutes 보다 먼저
  app.use(adminRoutes(pool));
  app.use(fileRoutes(pool, dir));
  app.use(auditRoutes(pool));
  app.use(requestRoutes(pool));
  app.use(taskRoutes(pool));
  app.use(routineRoutes(pool));
  app.use(meetingRoutes(pool));
  app.use(courseRoutes(pool));
  app.use(parcelRoutes(pool));
  app.use(phoneMemoRoutes(pool));
  app.use(drinkRoutes(pool));
  app.use(faultRoutes(pool));
  app.use(visitRoutes(pool));
  app.use(certificateRoutes(pool));   // 로그인 없이 열리는 /verify 도 여기에 있다
  app.use(datePollRoutes(pool));
  app.use(stampRoutes(pool));
  app.use(serviceRoutes(pool));   // /my-seats 도 여기에 있다
  app.use(taxRecordRoutes(pool));
  app.use(tripRoutes(pool));
  app.use(priceCheckRoutes(pool));
  app.use(arrivalRoutes(pool));
  app.use(lotCheckRoutes(pool));
  app.use(accountChangeRoutes(pool));
  app.use(passRoutes(pool));
  app.use(faqRoutes(pool));
  app.use(feedbackRoutes(pool));
  app.use(vehicleRoutes(pool));
  app.use(handoverRoutes(pool));
  app.use(libraryRoutes(pool, dir));
  app.use(delegationRoutes(pool));   // /approvals/:id 보다 먼저 와야 /approvals/delegations 를 문서 번호로 읽지 않는다
  app.use(approvalRoutes(pool, dir));
  app.use(formRoutes(pool));
  app.use(leaveRoutes(pool));
  app.use(attendanceRoutes(pool));
  app.use(expenseRoutes(pool));
  app.use(budgetRoutes(pool));
  app.use(cardRoutes(pool, dir));
  app.use(roomRoutes(pool));
  app.use(assetRoutes(pool));
  app.use(contractRoutes(pool));
  app.use(calendarRoutes(pool));
  app.use(itemRoutes(pool));
  app.use(stockRoutes(pool));
  app.use(bundleRoutes(pool));
  app.use(expiryRoutes(pool));
  app.use(reorderRoutes(pool));
  app.use(quoteRoutes(pool));
  app.use(orderRoutes(pool));
  app.use(returnRoutes(pool));
  app.use(saleRoutes(pool));
  app.use(dueRoutes(pool));
  app.use(statementRoutes(pool, dir));
  app.use(contactRoutes(pool));
  app.use(partnerLogRoutes(pool));
  app.use(inquiryRoutes(pool));
  app.use(repairRoutes(pool));
  app.use(bankFileRoutes(pool, dir));   // /payments/:id 보다 먼저 와야 /payments/import 를 입금 번호로 읽지 않는다
  app.use(paymentRoutes(pool));
  app.use(purchaseRoutes(pool));
  app.use(payableRoutes(pool));
  app.use(priceRoutes(pool));
  app.use(dealRoutes(pool));
  app.use(lotRoutes(pool));
  app.use(marginRoutes(pool));
  app.use(countRoutes(pool));
  app.use(closingRoutes(pool));
  app.use(onboardingRoutes(pool));
  app.use(peopleImportRoutes(pool));   // /people/:id 보다 먼저 와야 /people/import 를 직원 번호로 읽지 않는다
  app.use(passwordRoutes(pool));
  app.use(sessionRoutes(pool));
  app.use(peopleRoutes(pool));
  app.use(personnelRoutes(pool));
  app.use(workCheckRoutes(pool));
  app.use(workMonthRoutes(pool));
  app.use(payrollRoutes(pool));
  app.use(payslipRoutes(pool));
  app.use(opsRoutes(pool, backups));
  app.use(handbookRoutes(pool, backups));
  app.use(exportRoutes(pool, bundles, dir));
  app.use(notificationRoutes(pool));
  if (extraRoutes) app.use(extraRoutes);

  app.use(requireLogin, notFound);   // 로그인 전에는 없는 주소도 있는 주소와 똑같이 답한다
  app.use(closedError);   // 저장하기 직전에 꺼진 업무 (98편)
  app.use(lastErrorHandler(pool));   // 예상하지 못한 오류에 번호를 준다 (64편)
  return app;
}
