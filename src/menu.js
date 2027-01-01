// 왼쪽 메뉴. 앱을 추가하면 여기에 한 줄을 넣는다.
// visible(user) 가 있으면 그 사용자에게 보일 때만 그린다. (메뉴를 숨기는 것은 편의일 뿐, 권한 검사는 각 경로가 따로 한다.)
// 꺼진 업무(98편)의 줄은 아래의 menuOf 가 뺀다. 무엇을 끌 수 있는지는 features.js 의 목록에 있다.
// count 가 있으면 req.counts 의 그 숫자를 이름 옆에 붙인다 (0 이면 붙이지 않는다. 세지 못했으면 ? 를 붙인다).
import { hiddenBy } from './features.js';
import { canSeeOverview } from './overview.js';
import { canManageUsers, canManageForms, canReadAudit, canManageLeave, canReadSales, canReadDues, canReadCounts, canSeePrice, canSeeCost, canReadClosing, canReadPayables, canManagePersonnel, canReadPayroll, canSeeOps, canSeeHandbook, canExport, canUsePartnerLogs, canReadQuotes, canSeeContracts, canUseInquiries, canUseRepairs, canSeeReorder, canManageServices, hasOwnSeats, canManageTaxRecords, canSeeLotChecks, canSeeAccountChanges } from './policy.js';

export const MENU = [
  { key: 'home', label: '홈', href: '/' },
  { key: 'overview', label: '한눈에 보기', href: '/overview', visible: canSeeOverview },
  { key: 'boards', label: '게시판', href: '/boards', count: 'notices' },   // 숫자는 내가 확인할 공지
  { key: 'tasks', label: '업무 요청', href: '/tasks', count: 'tasks' },   // 숫자는 지금 내 차례인 일
  { key: 'routines', label: '매달 하는 일', href: '/routines' },
  { key: 'meetings', label: '회의', href: '/meetings' },
  { key: 'polls', label: '날짜 모으기', href: '/polls', count: 'polls' },   // 숫자는 내가 아직 답 안 한 것
  { key: 'courses', label: '교육', href: '/courses' },
  { key: 'parcels', label: '택배', href: '/parcels', count: 'parcels' },   // 숫자는 내가 받을 것 (둔 곳에 있는 것과 다른 사람이 가지고 있는 것)
  { key: 'memos', label: '전화 메모', href: '/memos', count: 'memos' },   // 숫자는 내가 다시 걸 것 (대신 챙길 차례가 된 것 포함)
  { key: 'drinks', label: '커피 주문', href: '/drinks', count: 'drinks' },   // 숫자는 내가 아직 안 고른 것
  { key: 'faults', label: '고장 신고', href: '/faults', count: 'faults' },   // 숫자는 고쳤다는 것을 내가 확인할 것. 경영지원팀에게는 안 끝난 것
  { key: 'visits', label: '방문 손님', href: '/visits', count: 'visits' },   // 숫자는 내가 볼 수 있는 것 가운데 나간 확인이 빠진 것
  { key: 'certificates', label: '증명서', href: '/certificates' },
  { key: 'stamps', label: '도장', href: '/stamps', count: 'stamps' },   // 숫자는 홈에 나오는 내 것 (확인할 것, 살펴볼 것, 찍고 적을 것)
  { key: 'services', label: '유료 프로그램', href: '/services', visible: canManageServices, count: 'services' },   // 숫자는 퇴사한 사람의 자리
  { key: 'my-seats', label: '내 자리', href: '/my-seats', visible: hasOwnSeats },
  { key: 'vehicles', label: '회사 차', href: '/vehicles' },
  { key: 'library', label: '자료실', href: '/library' },
  { key: 'faqs', label: '자주 묻는 답', href: '/faqs', count: 'faqs' },   // 숫자는 내가 다시 확인할 것
  { key: 'feedback', label: '불편 모음', href: '/feedback', count: 'feedback' },   // 숫자는 시스템 관리자에게만, 아직 안 묶은 글
  { key: 'requests', label: '승인 요청', href: '/requests' },
  { key: 'approvals', label: '결재', href: '/approvals' },
  { key: 'attendance', label: '출퇴근', href: '/attendance' },
  { key: 'work-checks', label: '근무 확인', href: '/work-checks', count: 'work_checks' },   // 숫자는 내가 답할 것과 내가 정할 것
  { key: 'work-months', label: '월 근무', href: '/work-months' },
  { key: 'payroll', label: '월급', href: '/payroll', visible: canReadPayroll },
  { key: 'payslips', label: '내 명세서', href: '/payslips', count: 'payslips' },   // 숫자는 제공됐는데 아직 안 연 것
  { key: 'leave', label: '연차', href: '/leave' },
  { key: 'expenses', label: '경비', href: '/expenses' },
  { key: 'trips', label: '출장비', href: '/trips', count: 'trips' },   // 숫자는 경영지원팀에게만, 정산할 것 (자기 것은 빼고)
  { key: 'budgets', label: '부서 경비', href: '/budgets' },
  { key: 'cards', label: '카드 내역', href: '/cards' },
  { key: 'rooms', label: '회의실', href: '/rooms' },
  { key: 'assets', label: '비품', href: '/assets', count: 'assets' },   // 숫자는 비품 담당에게만, 반납 확인 중인 것
  { key: 'contracts', label: '계약', href: '/contracts', visible: canSeeContracts },
  { key: 'calendar', label: '달력', href: '/calendar' },
  { key: 'people', label: '직원', href: '/people', count: 'people' },   // 숫자는 인사 담당에게만, 처리할 요청
  { key: 'onboarding', label: '입사 준비', href: '/onboarding', count: 'onboarding' },   // 숫자는 내 부서가 맡았고 끝낼 날이 됐거나 지난 일
  { key: 'personnel', label: '인사 발령', href: '/personnel', visible: canManagePersonnel, count: 'personnel' },   // 숫자는 실패한 채 남아 있는 발령
  { key: 'quotes', label: '견적', href: '/quotes', visible: canReadQuotes },
  { key: 'orders', label: '주문', href: '/orders' },
  { key: 'returns', label: '반품', href: '/returns' },
  { key: 'sales', label: '판매', href: '/sales', visible: canReadSales, count: 'unrecorded' },   // 숫자는 아직 판매로 적지 않은 출하
  { key: 'margins', label: '판매차익', href: '/margins', visible: canSeeCost },
  { key: 'dues', label: '받을 돈', href: '/dues', visible: canReadDues },
  { key: 'payments', label: '입금', href: '/payments', visible: canReadDues },
  { key: 'tax-records', label: '세금계산서 기록', href: '/tax-records', visible: canManageTaxRecords, count: 'tax' },   // 숫자는 끊었는지 확인할 것과 금액이 다른 것
  { key: 'price-checks', label: '값 비교', href: '/price-checks' },
  { key: 'purchases', label: '발주', href: '/purchases' },
  { key: 'arrivals', label: '들어올 물건', href: '/arrivals', count: 'arrivals' },   // 숫자는 볼 것 가운데 아직 연락하지 않은 것
  { key: 'bills', label: '줄 돈', href: '/bills', visible: canReadPayables },
  { key: 'account-changes', label: '계좌 변경 확인', href: '/account-changes', visible: canSeeAccountChanges, count: 'account' },   // 숫자는 안 끝났고 확인 안 된 것 (그런 적 없다고 한 것 포함)
  { key: 'prices', label: '가격표', href: '/prices', visible: canSeePrice },
  { key: 'deals', label: '약속한 값', href: '/deals', visible: canSeePrice },
  { key: 'items', label: '품목', href: '/items' },
  { key: 'stock', label: '재고', href: '/stock' },
  { key: 'bundles', label: '세트', href: '/bundles' },
  { key: 'expiry', label: '곧 만료', href: '/expiry', count: 'expiry' },   // 숫자는 만료일이 지난 것과 30일 안의 묶음
  { key: 'lot-checks', label: '묶음 찾기', href: '/lot-checks', visible: canSeeLotChecks },
  { key: 'reorder', label: '다시 주문할 것', href: '/reorder', visible: canSeeReorder, count: 'reorder' },   // 숫자는 오는 중을 더해도 모자란 품목
  { key: 'counts', label: '재고 조사', href: '/counts', visible: canReadCounts },
  { key: 'closing', label: '마감', href: '/closing', visible: canReadClosing },
  { key: 'partners',label: '거래처', href: '/partners' },
  { key: 'follow-ups', label: '연락할 곳', href: '/follow-ups', visible: canUsePartnerLogs },
  { key: 'inquiries', label: '고객 문의', href: '/inquiries', visible: canUseInquiries, count: 'inquiries' },   // 숫자는 영업팀 전체의 넘긴 것
  { key: 'repairs', label: '수리 접수', href: '/repairs', visible: canUseRepairs, count: 'repairs' },   // 숫자는 영업팀 전체의 고객에게 물어볼 것과 돌아온 것
  { key: 'passes', label: '횟수권', href: '/passes' },
  { key: 'leave-admin', label: '연차 관리', href: '/leave/users', visible: canManageLeave },
  { key: 'forms', label: '양식 관리', href: '/forms', visible: canManageForms },
  { key: 'admin', label: '관리', href: '/admin/users', visible: canManageUsers, count: 'roles' },   // 숫자는 살펴볼 역할
  { key: 'audit', label: '기록', href: '/audit', visible: canReadAudit },
  { key: 'ops', label: '운영', href: '/ops/backups', visible: canSeeOps, count: 'backups' },   // 숫자는 마지막 백업 성공이 늦었으면 1, 더하기 새 오류의 수
  { key: 'handbook', label: '맡길 때 볼 한 장', href: '/handbook', visible: canSeeHandbook },
  { key: 'exports', label: '자료 꺼내기', href: '/exports', visible: canExport },
];

// 이 사람에게 보이는 줄. off 는 꺼진 업무다 (req.featuresOff). 왼쪽 메뉴와, 불편을 적을 때 고를 수 있는 화면(99편)이 같이 쓴다.
export const menuOf = (user, off = null) => MENU.filter((m) => !hiddenBy(off, 'menu', m.key) && (!m.visible || m.visible(user)));
