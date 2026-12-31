// 가상 회사 '예제상사'의 가상 데이터. 실제 회사·인물과 관계없다.
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { loadEnv, createPool, withTransaction } from '../src/db.js';
import { hashPassword } from '../src/auth.js';
import { checkFields, checkValues } from '../src/approval-form.js';
import { assignNumber } from '../src/approval-number.js';
import { leaveDays } from '../src/leave-days.js';
import { addCost, addPrice } from '../src/costs.js';
import { addOpeningDue } from '../src/dues.js';
import { OrderError, addOrder, addShipment } from '../src/orders.js';
import { addPayment } from '../src/payments.js';
import { addPurchaseOrder } from '../src/purchase.js';
import { StockError, addEntry, addOpeningEntry } from '../src/stock.js';

export const PASSWORD = 'pass1234';   // 예제 전용. 모든 가상 계정이 같은 비밀번호를 쓴다.

export const DEPARTMENTS = ['영업팀', '개발팀', '경영지원팀'];
export const USERS = [
  // username, 이름, 직급, 부서
  ['kim', '김하늘', '대리', '영업팀'],
  ['lee', '이도윤', '사원', '영업팀'],
  ['park', '박서준', '팀장', '개발팀'],
  ['jung', '정유나', '사원', '개발팀'],
  ['choi', '최지우', '과장', '경영지원팀'],
  ['han', '한지민', '사원', '경영지원팀'],   // 감사 담당
  // 9편에서 더한 사람. 앞 사람들의 번호가 바뀌지 않게 늘 맨 뒤에 더한다.
  ['seo', '서민재', '팀장', '영업팀'],
  ['yoon', '윤소희', '팀장', '경영지원팀'],
  ['moon', '문가영', '사원', '경영지원팀'],   // 11편
];

// 역할: username, 역할 이름. 시스템 관리자는 계정·조직만 관리한다 (다른 부서 글은 못 본다).
// 감사 담당(auditor)은 기록 화면만 더 본다. 시스템 관리자와 따로다 — 시스템 관리자라고 기록을 볼 수 없다.
// 양식 관리자(form_admin)는 결재 양식의 칸만 관리한다. 결재 문서를 더 읽지는 못한다.
export const ROLES = [
  ['choi', 'system_admin'],
  ['han', 'auditor'],
  ['moon', 'form_admin'],
  ['yoon', 'leave_admin'],   // 17편. 모두의 연차를 보고 조정한다. 자기 연차는 조정하지 못한다.
  ['moon', 'card_admin'],   // 21편. 카드 파일을 가져온다. 다른 사람의 카드 내역을 보지는 못한다.
  ['moon', 'stock_admin'],   // 25편. 품목·거래처·재고 기록을 넣고 바꾼다.
  ['yoon', 'count_approver'],   // 31편. 재고 조사를 승인한다. 자기가 센 조사는 승인하지 못한다.
  ['yoon', 'cost_viewer'],   // 32편. 원가와 그것을 짐작할 수 있는 값을 보고, 원가를 넣는다.
  ['yoon', 'closer'],   // 33편. 달을 마감한다.
  ['choi', 'payer'],   // 38편. 공급처의 명세서와 지급을 적는다. 다른 화면의 원가는 보지 못한다.
  ['yoon', 'pay_approver'],   // 38편. 지급을 승인한다. 자기가 요청한 지급은 승인하지 못한다.
  ['yoon', 'hr_manager'],   // 42편. 입사 예정자를 넣고 계정을 만든다. 시스템 관리자(choi)와 다른 사람이다.
  ['choi', 'payroll_manager'],   // 47편. 월급을 계산하고 금액을 적는다. 시스템 관리자라서가 아니라 이 역할이 있어서 본다.
  ['yoon', 'payroll_approver'],   // 47편. 월급 화면을 본다. 확정은 48편에서 한다.
  ['moon', 'asset_admin'],   // 55편. 비품을 넣고, 내주고, 받는다. 자기가 빌린 것은 받지 못한다.
  ['jung', 'operator'],   // 62편. 매일 도는 백업의 상태를 본다. 시스템 관리자(choi)에게는 보이지 않는다.
  ['yoon', 'exporter'],   // 65편. 자료를 한 묶음으로 꺼낸다. 시스템 관리자(choi)는 하지 못한다.
];

// 입사일 (17편)
export const HIRED_ON = {
  kim: '2022-06-01', lee: '2025-03-03', park: '2019-09-16', jung: '2024-02-29', choi: '2020-01-31',
  han: '2025-12-01', seo: '2018-04-02', yoon: '2017-10-10', moon: '2026-08-31',
};

// 직원 연락처 (43편): 회사 안 번호, 휴대전화, 개인 이메일, 주소. i 는 USERS 의 순서다. 모두 지어낸 것이다.
export const contactOf = (username, i) => [String(101 + i), `010-0000-${String(i + 1).padStart(4, '0')}`, `${username}@example.com`, `가온시 나래로 ${i + 1}`];

// 급여 조건과 요율 (47편). 모두 지어낸 숫자다. 이 숫자로 월급을 주면 안 된다. 기본급은 직급마다, 고정 수당은 모두 같다.
export const PAY_TERMS = { from: '2026-01-01', base: { 사원: 2400000, 대리: 2800000, 과장: 3400000, 팀장: 4200000 }, allowance: 200000 };
export const PAY_RATES = [['a', '2026-01-01', '0.0400'], ['b', '2026-01-01', '0.0100']];

// 연차 발생 규칙: 적용 시작일, 몇 년부터, 일수. 적용 시작일이 같은 줄들이 규칙 한 벌이다. 계산을 보여 주려고 지어낸 가상 규칙이다.
export const LEAVE_RULES = [
  ['2000-01-01', 0, 12],
  ['2000-01-01', 3, 14],
];

// 회사 쉬는 날 (18편). 보기로 둘만 넣는다. 나머지 공휴일은 회사가 채운다.
export const HOLIDAYS = [
  ['2027-03-01', '삼일절'],
  ['2027-05-10', '창립 기념일(가상)'],
];

// 아래 APPROVALS 의 승인된 휴가 신청: 누구, 시작하는 날, 마지막 날. 이 기간에 든 사용 기록이 이 신청에 이어진다.
export const APPROVED_LEAVE = ['lee', '2026-11-19', '2026-11-20'];

// 연차 기록: 누구, 구분, 날짜, 일수, 이유, 넣은 사람(null = 화면을 거치지 않음)
export const LEAVE_ENTRIES = [
  ['lee', 'use', '2026-11-19', -1, '', null],
  ['lee', 'use', '2026-11-20', -1, '', null],
  ['lee', 'use', '2027-01-15', -0.5, '오후 반차', null],
  ['lee', 'adjust', '2026-12-21', 1, '휴일 행사 근무', 'yoon'],
  ['kim', 'use', '2026-08-03', -1, '', null],
  ['kim', 'use', '2026-08-04', -1, '', null],
  ['kim', 'use', '2026-08-05', -1, '', null],
];

// 찍힌 출퇴근 기록 (19편): 누구, 앞선 평일 5일의 [출근, 퇴근]. 맨 앞이 오늘에서 가장 가까운 평일이고, null 은 찍지 않은 것이다.
export const PUNCHES = [
  ['lee', [['08:52', null], ['08:55', '18:03'], ['08:51', '18:07'], ['08:58', '18:01'], ['08:54', '18:05']]],
  ['kim', [['08:47', '18:12'], ['08:56', '18:04'], ['08:50', '18:20'], ['08:53', '18:02'], ['08:49', '18:09']]],
];

// 회사 카드 (21편): 끝 네 자리, 쓰는 사람
export const CARDS = [['1111', 'lee'], ['2222', 'kim'], ['3333', 'jung']];

// 카드 결제 (21편): 카드, 승인번호, 오늘(한국 날짜)에서 며칠 전, 가게, 금액. 가게 이름은 모두 지어낸 것이다.
export const CARD_PAYMENTS = [
  ['1111', '30000001', 3, '가온식당', 48000],
  ['1111', '30000002', 5, '다온문구', 32000],
  ['1111', '30000003', 5, '다온문구', 32000],   // 같은 날 같은 가게 같은 금액이지만 승인번호가 다른 결제다
  ['1111', '30000004', 12, '나루주유소', 70000],
  ['1111', '30000005', 40, '한들서점', 25000],
  ['2222', '30000006', 4, '누리숙박', 120000],
];

// 회의실 (22편): 이름, 몇 명
export const ROOMS = [['큰 회의실', 12], ['작은 회의실', 4], ['상담실', 2]];

// 예약 (22편): 회의실, 예약한 사람, 시작, 끝, 제목. 날짜는 오늘(한국 날짜) 다음에 오는 첫 평일이다.
export const ROOM_BOOKINGS = [
  ['큰 회의실', 'seo', '10:00', '11:00', '주간 회의'],
  ['큰 회의실', 'park', '14:00', '16:00', '신제품 자료 검토'],
  ['작은 회의실', 'yoon', '11:00', '12:00', '면담'],
];

// 창고 (25편)
export const WAREHOUSES = ['본사 창고', '안양 창고'];

// 품목 (25편): 코드, 이름, 단위
export const ITEMS = [
  ['PAPER-A4', '복사용지 A4', '상자'],
  ['PEN-BK', '검정 볼펜', '자루'],
  ['FILE-CL', '클리어 파일', '개'],
  ['TONER-01', '토너 카트리지', '개'],
  ['STAPLER', '스테이플러', '개'],   // 재고 기록이 없어 지울 수 있는 품목이다
];

// 처음 재고 (25편): 품목 코드, 창고, 수량. 날짜는 지지난달(한국 날짜) 1일이다 (33편에서 옮겼다. 두 달을 차례로 마감해 볼 수 있다).
export const OPENING_STOCK = [
  ['PAPER-A4', '본사 창고', 40],
  ['PEN-BK', '본사 창고', 300],
  ['FILE-CL', '본사 창고', 120],
  ['TONER-01', '본사 창고', 8],
  ['PAPER-A4', '안양 창고', 25],
];

// 들어오고 나간 것 (26편): 품목 코드, 창고, 며칠 전, 종류, 수량, 이유. 적은 사람은 모두 moon. 날짜 순서로 적는다.
export const STOCK_MOVES = [
  ['TONER-01', '본사 창고', 12, 'out', 3, '영업팀 프린터 교체'],
  ['PAPER-A4', '본사 창고', 9, 'out', 12, '1분기 사용분'],
  ['TONER-01', '본사 창고', 6, 'in', 5, '다온종이에서 들어옴'],
  ['TONER-01', '본사 창고', 2, 'out', 4, '2층 복합기 두 대'],
];

// 지난달의 거래 (33편): 품목 코드, 창고, 종류, 수량, 이유. 날짜는 지난달(한국 날짜) 10일이다.
export const LAST_MONTH_MOVE = ['PEN-BK', '본사 창고', 'in', 20, '다온종이에서 들어옴'];

// 부족 기준 (26편): 품목 코드, 수량
export const LOW_AT = [['TONER-01', 6], ['PAPER-A4', 20]];

// 거래처 (25편): 이름, 종류. 모두 지어낸 이름이다.
export const PARTNERS = [['가람문구', 'customer'], ['나래디자인', 'customer'], ['다온종이', 'supplier']];

// 거래처의 담당 (66편). 다온종이는 담당이 없다.
export const PARTNER_OWNERS = [['가람문구', 'lee'], ['나래디자인', 'kim']];

// 주문 (27편): 거래처, 며칠 전, 만든 사람, [품목 코드, 수량, 단가]. 보낸 것은 아래 FIRST_SHIPMENT 에 있다.
export const ORDERS = [['가람문구', 5, 'lee', [['PAPER-A4', 100, 21000], ['PEN-BK', 50, 700]]]];

// 주문이 나갈 수 있게 더 들어온 것 (27편). 모양은 STOCK_MOVES 와 같다. 앞 편의 DB 에도 들어가게 주문과 같이 넣는다.
export const ORDER_STOCK = [['PAPER-A4', '본사 창고', 4, 'in', 40, '다온종이에서 들어옴']];

// 처음 주문에서 보낸 것 (28편): 거래처, 며칠 전, 창고, 보낸 사람, [품목 코드, 수량]. 판매 기록은 일부러 넣지 않는다.
export const FIRST_SHIPMENT = ['가람문구', 3, '본사 창고', 'moon', [['PAPER-A4', 60], ['PEN-BK', 50]]];

// 처음 발주 (30편): 거래처, 품목 코드, 며칠 전, 수량, 단가. 결재가 끝난 것으로 보는 자료라 결재 문서가 없고, 아직 온 것도 없다.
export const FIRST_PURCHASE = ['다온종이', 'PAPER-A4', 6, 100, 15000];

// 원가와 판매가 (32편): 품목 코드, 원가, 판매가. 오늘(한국 날짜)에서 30일 전에 시작하고, 원가의 출처는 모두 거래처 견적이다. 모두 지어낸 값이다.
export const ITEM_AMOUNTS = [['PAPER-A4', 15200, 21000], ['PEN-BK', 310, 700], ['FILE-CL', 420, 900], ['TONER-01', 43700, 61000]];

// 처음 받을 돈 (34편): 거래처, 며칠 전에 보냄, 며칠 뒤가 받을 날인가(음수면 지났다), 세금을 더한 금액, 메모. 적은 사람은 모두 choi. 모두 지어낸 값이다.
export const OPENING_DUES = [
  ['가람문구', 45, -15, 330000, '지난달 앞의 사무용품'],
  ['나래디자인', 33, -3, 154000, '볼펜과 파일'],
  ['나래디자인', 10, 20, 88000, '복사용지'],
];

// 처음 입금 (35편): 보낸 이름, 거래처, 며칠 전에 들어왔나, 금액. 위의 330,000원보다 만 원 적고, 아직 잇지 않았다.
export const FIRST_PAYMENT = ['가람문구', '가람문구', 2, 320000];

// 비품 (55편): 코드, 이름, 비고. 한 대마다 번호가 있는 것만.
export const ASSETS = [
  ['NB-01', '노트북', '14인치'],
  ['NB-02', '노트북', '14인치'],
  ['NB-03', '노트북', '16인치'],
  ['PJ-01', '빔프로젝터', 'HDMI 케이블 포함'],
];

export const ALL_BOARD ='전사 공지';   // department_id 가 NULL 인, 전 직원이 보는 게시판
export const POSTS = [
  // 게시판, 작성자 username, 제목, 본문
  [ALL_BOARD, 'choi', '사내 시스템을 새로 엽니다', '이번 달부터 공지와 부서 소식은 이 게시판에 올립니다.\n쓰다가 불편한 점은 경영지원팀으로 알려 주세요.'],
  [ALL_BOARD, 'choi', '11월 전사 회의 안내', '11월 마지막 금요일 오후 2시, 대회의실에서 합니다.'],
  ['영업팀 게시판', 'kim', '이번 주 거래처 방문 계획', '화요일과 목요일에 외근이 있습니다. 급한 일은 전화로 부탁합니다.'],
  ['영업팀 게시판', 'lee', '견적서 양식이 바뀌었습니다', '새 양식은 공유 폴더에 있습니다. 다음 주부터 새 양식만 씁니다.'],
  ['개발팀 게시판', 'park', '코드 리뷰 규칙', '모든 변경은 한 사람 이상이 본 뒤에 합칩니다.'],
  ['개발팀 게시판', 'jung', '개발 서버 점검 일정', '수요일 저녁 7시부터 한 시간 동안 개발 서버를 멈춥니다.'],
  ['경영지원팀 게시판', 'choi', '경비 정산 마감일', '매달 25일까지 영수증을 올려 주세요.'],
];

// 승인 요청: 올린 사람, 승인자, 제목, 본문, 상태, 처리 의견
export const REQUESTS = [
  ['lee', 'kim', '거래처 방문 차량 이용', '다음 주 화요일 오전, 거래처 두 곳 방문에 회사 차량을 쓰려고 합니다.', 'pending', null],
  ['jung', 'park', '개발 서적 구입', '사내 스터디용 데이터베이스 책 두 권을 사려고 합니다.', 'approved', '좋습니다. 영수증은 경영지원팀에 내 주세요.'],
  ['han', 'choi', '사무용 의자 교체', '의자 등받이가 부러져 교체를 요청합니다.', 'pending', null],
];

// 부서장: 부서, username. 직급 글자가 아니라 이 지정이 결재선의 기준이다. 시스템 관리자(choi)는 부서장이 아니다.
export const HEADS = [
  ['영업팀', 'seo'],
  ['개발팀', 'park'],
  ['경영지원팀', 'yoon'],
];

// 결재 양식: 코드, 이름, 결재선 방식(rule = 규칙이 정한다, manual = 올린 사람이 고른다). GEN 은 migration 이 이미 만든다.
export const FORMS = [
  ['GEN', '일반 결재', 'manual'],
  ['PUR', '구매 요청', 'rule'],
  ['TRIP', '출장 신청', 'rule'],
  ['LEAVE', '휴가 신청', 'rule'],   // 12편. 양식도 늘 맨 뒤에 더한다.
  ['LEAVE_CANCEL', '휴가 취소', 'rule'],   // 18편
  ['ATT_FIX', '출퇴근 정정', 'rule'],   // 19편
  ['EXPENSE', '경비 청구', 'rule'],   // 20편
  ['PO_REQ', '발주 요청', 'rule'],   // 30편
];

// 양식마다 1버전의 칸. 앞 편의 확인이 칸 없이 올리므로 PUR, TRIP 의 칸은 모두 선택이다.
export const FORM_FIELDS = {
  GEN: [],
  PUR: [
    { key: 'item', label: '품목', type: 'text', required: false, max_length: 100 },
    { key: 'amount', label: '금액', type: 'amount', required: false },
  ],
  TRIP: [
    { key: 'place', label: '출장지', type: 'text', required: false },
    { key: 'start_on', label: '출발일', type: 'date', required: false },
  ],
  LEAVE: [
    { key: 'start_on', label: '시작하는 날', type: 'date', required: true },
    { key: 'last_on', label: '마지막 날', type: 'date', required: true },
    { key: 'reason', label: '사유', type: 'text', required: false },
  ],
  LEAVE_CANCEL: [
    { key: 'leave_no', label: '휴가 번호', type: 'number', required: true },
    { key: 'reason', label: '사유', type: 'text', required: false },
  ],
  ATT_FIX: [
    { key: 'work_on', label: '날짜', type: 'date', required: true },
    { key: 'kind', label: '출근/퇴근', type: 'text', required: true, max_length: 10 },
    { key: 'time', label: '정정할 시각', type: 'text', required: true, max_length: 5 },
    { key: 'reason', label: '이유', type: 'text', required: true },
  ],
  EXPENSE: [
    { key: 'spent_on', label: '쓴 날', type: 'date', required: true },
    { key: 'amount', label: '금액', type: 'amount', required: true },
    { key: 'category', label: '항목', type: 'text', required: true, max_length: 20 },
    { key: 'reason', label: '무엇에 썼나', type: 'text', required: true },
  ],
  PO_REQ: [
    { key: 'item_code', label: '품목 코드', type: 'text', required: true, max_length: 20 },
    { key: 'partner', label: '거래처 이름', type: 'text', required: true, max_length: 60 },
    { key: 'qty', label: '수량', type: 'text', required: true, max_length: 10 },
    { key: 'unit_price', label: '단가', type: 'amount', required: true },
    { key: 'reason', label: '이유', type: 'text', required: true },
  ],
};

// 결재선 규칙: 양식 코드, 올린 사람의 부서(null = 모든 부서), 단계, 자리, 자리가 dept_head 일 때 그 부서, 이 금액부터 붙는다(적지 않으면 0 = 늘).
// 올린 사람 부서의 전용 규칙이 한 줄이라도 있으면 그 양식에서는 전용 규칙만 쓴다. 그러니 전용 규칙에는 모든 단계를 적는다.
export const LINE_RULES = [
  ['PUR', null, 1, 'requester_head', null],
  ['PUR', null, 2, 'dept_head', '경영지원팀'],
  ['TRIP', null, 1, 'requester_head', null],
  ['TRIP', '영업팀', 1, 'requester_head', null],
  ['TRIP', '영업팀', 2, 'dept_head', '경영지원팀'],
  ['LEAVE', null, 1, 'requester_head', null],
  ['LEAVE_CANCEL', null, 1, 'requester_head', null],
  ['ATT_FIX', null, 1, 'requester_head', null],
  ['EXPENSE', null, 1, 'requester_head', null, 0],
  ['EXPENSE', null, 2, 'dept_head', '경영지원팀', 100000],
  ['PO_REQ', null, 1, 'requester_head', null],
  ['PO_REQ', null, 2, 'dept_head', '경영지원팀'],
];

// 결재 문서: 올린 사람, 결재선(순서대로), 제목, 본문, 상태, 양식 코드, 입력값(그 양식 1버전의 칸). in_progress 면 1단계 차례, approved 면 모든 단계가 승인된 문서다.
export const APPROVALS = [
  ['lee', ['seo', 'yoon'], '복합기 토너 구매', '영업팀 복합기의 검정 토너가 떨어져 두 개를 사려고 합니다.', 'in_progress', 'GEN', {}],
  ['jung', ['park'], '부산 고객사 기술 지원', '다음 주 수요일 부산 고객사에 가서 설치를 도우려고 합니다.', 'approved', 'GEN', {}],
  ['lee', ['seo'], '연차 휴가', '이틀 동안 연차 휴가를 쓰려고 합니다.', 'approved', 'LEAVE',
    { start_on: '2026-11-19', last_on: '2026-11-20', reason: '개인 일정' }],
];

// 사용 중인 품목과 창고의 번호, 오늘(한국 날짜)에서 며칠 전의 날짜. 그런 품목이 없으면 undefined.
async function stockPlace(client, code, warehouse, daysAgo) {
  return (await client.query(
    `SELECT i.id AS "itemId", w.id AS "warehouseId", to_char((now() AT TIME ZONE 'Asia/Seoul')::date - $3::int, 'YYYY-MM-DD') AS "onDay"
       FROM items i, warehouses w WHERE i.code = $1 AND w.name = $2 AND i.stopped_at IS NULL`, [code, warehouse, daysAgo])).rows[0];
}

// months 달 앞(한국 날짜)의 day 일이 오늘에서 며칠 전인가
async function daysSince(client, months, day) {
  return (await client.query(
    `SELECT today - ((date_trunc('month', today) - $1::int * interval '1 month')::date + $2::int - 1) AS n
       FROM (SELECT (now() AT TIME ZONE 'Asia/Seoul')::date AS today) t`, [months, day])).rows[0].n;
}

// 들어옴·나감 여러 줄. 적은 사람은 moon. 품목이 없거나 사용 중지됐으면 그 줄은 건너뛴다.
async function addMoves(client, moves) {
  const { rows: [moon] } = await client.query(`SELECT id FROM users WHERE username = 'moon'`);
  for (const [code, warehouse, daysAgo, kind, qty, note] of moves) {
    const place = await stockPlace(client, code, warehouse, daysAgo);
    if (place) await addEntry(client, { ...place, kind, qty, note, actorId: moon.id });
  }
}

// 원가와 판매가. 각각 하나도 없을 때만 넣는다. 없는 품목은 건너뛴다.
async function addAmounts(client) {
  const isEmpty = async (table) => (await client.query(`SELECT 1 FROM ${table} LIMIT 1`)).rowCount === 0;
  const [noCosts, noPrices] = [await isEmpty('item_costs'), await isEmpty('item_prices')];
  for (const [code, cost, price] of ITEM_AMOUNTS) {
    const { rows: [item] } = await client.query(
      `SELECT id AS "itemId", to_char((now() AT TIME ZONE 'Asia/Seoul')::date - 30, 'YYYY-MM-DD') AS "onDay" FROM items WHERE code = $1`, [code]);
    if (!item) continue;
    if (noCosts) await addCost(client, { ...item, cost, source: 'quote', actorId: null });
    if (noPrices) await addPrice(client, { ...item, price, actorId: null });
  }
}

export async function seed(pool) {
  const hash = await hashPassword(PASSWORD);
  for (const name of DEPARTMENTS) {
    await pool.query('INSERT INTO departments(name) VALUES ($1) ON CONFLICT (name) DO NOTHING', [name]);
  }
  for (const [username, displayName, title, dept] of USERS) {
    // 사용자를 새로 넣을 때만 소속 이력도 한 줄 넣는다 (시작일 = 계정 생성일, 열린 소속)
    await pool.query(
      `WITH u AS (
         INSERT INTO users(username, display_name, title, password_hash, department_id)
         VALUES ($1, $2, $3, $4, (SELECT id FROM departments WHERE name = $5))
         ON CONFLICT (username) DO NOTHING
         RETURNING id, department_id, title, created_at)
       INSERT INTO org_assignments(user_id, department_id, title, starts_on)
       SELECT id, department_id, title, created_at::date FROM u`,
      [username, displayName, title, hash, dept],
    );
  }
  // 받은 때의 부서와 다시 볼 날은 DB 트리거(migrations/061)가 채운다
  for (const [username, role] of ROLES) {
    await pool.query(
      `INSERT INTO user_roles(user_id, role) SELECT id, $2 FROM users WHERE username = $1
       ON CONFLICT (user_id, role) DO NOTHING`,
      [username, role],
    );
  }
  // 게시판: 전사 공지 하나, 부서마다 하나
  await pool.query('INSERT INTO boards(name, department_id) VALUES ($1, NULL) ON CONFLICT (name) DO NOTHING', [ALL_BOARD]);
  for (const name of DEPARTMENTS) {
    await pool.query(
      `INSERT INTO boards(name, department_id) VALUES ($1, (SELECT id FROM departments WHERE name = $2))
       ON CONFLICT (name) DO NOTHING`,
      [`${name} 게시판`, name],
    );
  }
  // 글: 다시 돌려도 겹치지 않게, 글이 하나도 없을 때만 넣는다
  const { rows } = await pool.query('SELECT count(*) AS n FROM posts');
  if (Number(rows[0].n) === 0) {
    for (const [board, username, title, body] of POSTS) {
      // 글에는 쓴 당시(= 넣는 순간)의 소속·직급을 같이 남긴다
      await pool.query(
        `INSERT INTO posts(board_id, author_id, title, body, author_department_name, author_title)
         SELECT (SELECT id FROM boards WHERE name = $1), u.id, $3, $4, d.name, u.title
           FROM users u JOIN departments d ON d.id = u.department_id
          WHERE u.username = $2`,
        [board, username, title, body],
      );
    }
  }
  // 승인 요청: 하나도 없을 때만 넣는다. 올린 사람의 소속·직급은 넣는 순간의 값을 남긴다.
  const { rows: reqs } = await pool.query('SELECT count(*) AS n FROM requests');
  if (Number(reqs[0].n) === 0) {
    for (const [requester, approver, title, body, status, note] of REQUESTS) {
      await pool.query(
        `INSERT INTO requests(requester_id, approver_id, title, body, requester_department_name, requester_title,
                              status, decision_note, decided_at)
         SELECT u.id, (SELECT id FROM users WHERE username = $2), $3, $4, d.name, u.title,
                $5, $6, CASE WHEN $5 = 'pending' THEN NULL ELSE now() END
           FROM users u JOIN departments d ON d.id = u.department_id
          WHERE u.username = $1`,
        [requester, approver, title, body, status, note],
      );
    }
  }
  // 부서장: 그 부서에 지정 이력이 하나도 없을 때만 넣는다 (일부러 공석으로 둔 부서를 다시 채우지 않는다)
  for (const [dept, username] of HEADS) {
    await pool.query(
      `INSERT INTO department_heads(department_id, user_id, starts_on)
       SELECT d.id, u.id, current_date FROM departments d, users u
        WHERE d.name = $1 AND u.username = $2
          AND NOT EXISTS (SELECT 1 FROM department_heads h WHERE h.department_id = d.id)`,
      [dept, username],
    );
  }
  // 양식과 1버전을 한 트랜잭션에 넣는다. 이미 버전이 있는 양식은 건드리지 않는다 (앞 편의 DB 를 이어 쓰면 1버전은 칸이 없는 버전이다).
  await withTransaction(pool, async (client) => {
    for (const [code, name, lineMode] of FORMS) {
      const checked = checkFields(FORM_FIELDS[code]);
      if (!checked.ok) throw new Error(`FORM_FIELDS 의 ${code}: ${checked.error}`);
      await client.query(
        'INSERT INTO approval_forms(code, name, line_mode) VALUES ($1, $2, $3) ON CONFLICT (code) DO NOTHING', [code, name, lineMode]);
      await client.query(
        `INSERT INTO approval_form_versions(form_id, version, fields)
         SELECT f.id, 1, $2::jsonb FROM approval_forms f
          WHERE f.code = $1 AND NOT EXISTS (SELECT 1 FROM approval_form_versions v WHERE v.form_id = f.id)`,
        [code, JSON.stringify(checked.fields)]);
    }
  });
  // 결재선 규칙: 규칙이 하나도 없는 양식에만, 한 트랜잭션에 넣는다. 부서 이름을 잘못 적으면 "모든 부서" 규칙이 되지 않게 오류로 멈춘다.
  await withTransaction(pool, async (client) => {
    const { rows: ruled } = await client.query(
      'SELECT code FROM approval_forms f WHERE EXISTS (SELECT 1 FROM approval_line_rules r WHERE r.form_id = f.id)');
    const skip = new Set(ruled.map((f) => f.code));
    const idOf = async (sql, value) => {
      if (value === null) return null;
      const found = (await client.query(sql, [value])).rows[0];
      if (!found) throw new Error(`LINE_RULES 에 없는 부서나 양식이 있습니다: ${value}`);
      return found.id;
    };
    const FORM = 'SELECT id FROM approval_forms WHERE code = $1';
    const DEPT = 'SELECT id FROM departments WHERE name = $1';
    for (const [code, dept, stepNo, kind, approverDept, minAmount = 0] of LINE_RULES) {
      if (skip.has(code)) continue;
      await client.query(
        `INSERT INTO approval_line_rules(form_id, department_id, step_no, approver_kind, approver_department_id, min_amount)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [await idOf(FORM, code), await idOf(DEPT, dept), stepNo, kind, await idOf(DEPT, approverDept), minAmount]);
    }
  });
  // 결재 문서: 하나도 없을 때만 넣는다. 문서와 단계를 한 트랜잭션에 넣어 단계 없는 문서가 남지 않게 한다.
  await withTransaction(pool, async (client) => {
    const { rows: docs } = await client.query('SELECT count(*) AS n FROM approval_docs');
    if (Number(docs[0].n) > 0) return;
    for (const [requester, approvers, title, body, status, code, input] of APPROVALS) {
      const { rows: [version] } = await client.query(
        `SELECT v.id, v.form_id, v.fields FROM approval_form_versions v JOIN approval_forms f ON f.id = v.form_id
          WHERE f.code = $1 AND v.version = 1`, [code]);
      const checked = checkValues(version.fields, new Map(Object.entries(input)));
      if (!checked.ok) throw new Error(`APPROVALS 의 ${title}: ${checked.error}`);
      const open = status === 'in_progress';
      // 완료된 문서는 앱과 같은 방법으로 번호를 받는다. 완료 시각은 아래에서 closed_at 에 넣는 now() 다.
      const number = status === 'approved'
        ? await assignNumber(client, { formId: version.form_id, at: (await client.query('SELECT now() AS at')).rows[0].at }) : null;
      const { rows: made } = await client.query(
        `INSERT INTO approval_docs(requester_id, requester_department_id, requester_department_name, requester_title,
                                   title, body, status, current_step, closed_at,
                                   form_id, form_version_id, field_values, submit_key, doc_year, doc_seq, doc_no)
         SELECT u.id, d.id, d.name, u.title, $2, $3, $4, $5, CASE WHEN $6::boolean THEN NULL ELSE now() END,
                $7, $8, $9::jsonb, gen_random_uuid(), $10, $11, $12
           FROM users u JOIN departments d ON d.id = u.department_id
          WHERE u.username = $1
         RETURNING id`,
        [requester, title, body, status, open ? 1 : null, open, version.form_id, version.id, JSON.stringify(checked.values),
          number?.year ?? null, number?.seq ?? null, number?.docNo ?? null],
      );
      await client.query(
        `INSERT INTO approval_steps(doc_id, step_no, approver_id, approver_department_id, approver_department_name, approver_title,
                                    status, acted_at, assignee_id, acted_by)
         SELECT $1, l.step_no, u.id, d.id, d.name, u.title, $3, CASE WHEN $4::boolean THEN NULL ELSE now() END,
                u.id, CASE WHEN $4::boolean THEN NULL ELSE u.id END
           FROM unnest($2::text[]) WITH ORDINALITY AS l(username, step_no)
           JOIN users u ON u.username = l.username
           JOIN departments d ON d.id = u.department_id`,
        [made[0].id, approvers, open ? 'waiting' : 'approved', open],
      );
    }
  });
  // 연차: 입사일은 비어 있는 사람에게만, 규칙과 기록은 하나도 없을 때만 넣는다.
  for (const [username, day] of Object.entries(HIRED_ON)) {
    await pool.query('UPDATE users SET hired_on = $2::date WHERE username = $1 AND hired_on IS NULL', [username, day]);
  }
  // 직원 연락처: 모두 비어 있고 본인이 고친 적이 없는 사람에게만. 본인이 일부러 비운 칸을 다시 채우지 않는다.
  for (const [i, [username]] of USERS.entries()) {
    await pool.query(
      `UPDATE people p SET ext = $2, phone = $3, email = $4, address = $5 FROM users u
        WHERE u.id = p.user_id AND u.username = $1 AND p.ext || p.phone || p.email || p.address = ''
          AND NOT EXISTS (SELECT 1 FROM people_changes c WHERE c.user_id = p.user_id)`, [username, ...contactOf(username, i)]);
  }
  // 급여 조건은 하나도 없는 사람에게만, 요율은 하나도 없는 공제에만 넣는다. 적은 사람은 비워 둔다.
  for (const [username, , title] of USERS) {
    await pool.query(
      `INSERT INTO pay_terms(user_id, from_month, base, allowance) SELECT u.id, $2::date, $3, $4 FROM users u
        WHERE u.username = $1 AND NOT EXISTS (SELECT 1 FROM pay_terms t WHERE t.user_id = u.id)`,
      [username, PAY_TERMS.from, PAY_TERMS.base[title], PAY_TERMS.allowance]);
  }
  for (const row of PAY_RATES) {
    await pool.query(
      `INSERT INTO pay_rates(code, from_month, rate) SELECT $1::text, $2::date, $3::numeric
        WHERE NOT EXISTS (SELECT 1 FROM pay_rates WHERE code = $1::text)`, row);
  }
  await withTransaction(pool, async (client) => {
    const isEmpty = async (table) => (await client.query(`SELECT 1 FROM ${table} LIMIT 1`)).rowCount === 0;
    if (await isEmpty('leave_rules')) {
      for (const row of LEAVE_RULES) {
        await client.query('INSERT INTO leave_rules(effective_from, min_years, days) VALUES ($1, $2, $3)', row);
      }
    }
    if (await isEmpty('company_holidays')) {
      for (const row of HOLIDAYS) await client.query('INSERT INTO company_holidays(on_day, name) VALUES ($1, $2)', row);
    }
    if (await isEmpty('leave_entries')) {
      // 승인된 휴가 신청을 먼저 넣고, 그 기간의 사용 기록을 잇는다. 그 문서가 없는 DB 면 잇지 않고 넣는다.
      const [who, startOn, lastOn] = APPROVED_LEAVE;
      const { rows: [request] } = await client.query(
        `INSERT INTO leave_requests(doc_id, user_id, start_on, last_on, days, status)
         SELECT d.id, d.requester_id, $2::date, $3::date, $4, 'approved'
           FROM approval_docs d JOIN approval_forms f ON f.id = d.form_id JOIN users u ON u.id = d.requester_id
          WHERE f.code = 'LEAVE' AND u.username = $1 AND d.status = 'approved'
            AND (d.field_values->>'start_on')::date = $2::date AND (d.field_values->>'last_on')::date = $3::date
          ORDER BY d.id LIMIT 1
         RETURNING id`, [who, startOn, lastOn, leaveDays(startOn, lastOn, HOLIDAYS.map(([day]) => day)).length]);
      for (const row of LEAVE_ENTRIES) {
        const [username, kind, day] = row;
        const linked = username === who && kind === 'use' && day >= startOn && day <= lastOn;
        await client.query(
          `INSERT INTO leave_entries(user_id, kind, on_day, days, reason, created_by, request_id)
           VALUES ((SELECT id FROM users WHERE username = $1), $2, $3, $4, $5, (SELECT id FROM users WHERE username = $6), $7)`,
          [...row, linked ? request?.id ?? null : null]);
      }
    }
  });
  // 출퇴근: 하나도 없을 때만, 오늘(한국 날짜)보다 앞선 평일(월~금) 5일에 넣는다. 오늘 기록은 넣지 않는다.
  await withTransaction(pool, async (client) => {
    if ((await client.query('SELECT 1 FROM attendance_punches LIMIT 1')).rowCount > 0) return;
    const { rows: days } = await client.query(
      `SELECT to_char(day, 'YYYY-MM-DD') AS day
         FROM (SELECT (now() AT TIME ZONE 'Asia/Seoul')::date - n AS day FROM generate_series(1, 7) AS n) d
        WHERE extract(isodow FROM day) < 6 ORDER BY d.day DESC`);
    for (const [username, times] of PUNCHES) {
      for (const [i, pair] of times.entries()) {
        for (const [j, kind] of ['in', 'out'].entries()) {
          if (pair[j] === null) continue;
          await client.query(
            `INSERT INTO attendance_punches(user_id, work_on, kind, punched_at)
             SELECT id, $2::date, $3, ($2::date + $4::time) AT TIME ZONE 'Asia/Seoul' FROM users WHERE username = $1`,
            [username, days[i].day, kind, pair[j]]);
        }
      }
    }
  });
  // 카드와 결제. 결제는 하나도 없을 때만 넣는다.
  await withTransaction(pool, async (client) => {
    for (const row of CARDS) {
      await client.query(
        'INSERT INTO cards(last4, user_id) SELECT $1, id FROM users WHERE username = $2 ON CONFLICT (last4) DO NOTHING', row);
    }
    if ((await client.query('SELECT 1 FROM card_transactions LIMIT 1')).rowCount > 0) return;
    for (const row of CARD_PAYMENTS) {
      await client.query(
        `INSERT INTO card_transactions(card_id, approval_no, approved_on, merchant, amount)
         SELECT id, $2, (now() AT TIME ZONE 'Asia/Seoul')::date - $3::int, $4, $5 FROM cards WHERE last4 = $1`, row);
    }
  });
  // 회의실과 예약. 예약은 하나도 없을 때만 넣는다.
  await withTransaction(pool, async (client) => {
    for (const row of ROOMS) {
      await client.query('INSERT INTO rooms(name, seats) VALUES ($1, $2) ON CONFLICT (name) DO NOTHING', row);
    }
    if ((await client.query('SELECT 1 FROM room_bookings LIMIT 1')).rowCount > 0) return;
    for (const row of ROOM_BOOKINGS) {
      await client.query(
        `INSERT INTO room_bookings(room_id, user_id, title, starts_at, ends_at)
         SELECT r.id, u.id, $5, (d.day + $3::time) AT TIME ZONE 'Asia/Seoul', (d.day + $4::time) AT TIME ZONE 'Asia/Seoul'
           FROM rooms r, users u,
                (SELECT min(day) AS day FROM (SELECT (now() AT TIME ZONE 'Asia/Seoul')::date + n AS day FROM generate_series(1, 7) AS n) x
                  WHERE extract(isodow FROM day) < 6) d
          WHERE r.name = $1 AND u.username = $2`, row);
    }
  });
  // 창고, 품목, 원가와 판매가, 처음 재고, 거래처. 품목과 거래처는 하나도 없을 때만 넣는다 (지운 것이 다시 생기지 않게).
  await withTransaction(pool, async (client) => {
    for (const name of WAREHOUSES) {
      await client.query('INSERT INTO warehouses(name) VALUES ($1) ON CONFLICT (name) DO NOTHING', [name]);
    }
    const noItems = (await client.query('SELECT 1 FROM items LIMIT 1')).rowCount === 0;
    if (noItems) for (const row of ITEMS) await client.query('INSERT INTO items(code, name, unit) VALUES ($1, $2, $3)', row);
    // 재고보다 먼저 넣는다. 재고 기록이 들어가는 순간 그날의 품목 원가로 묶음이 생긴다 (39편).
    await addAmounts(client);
    if (noItems) {
      const openedAgo = await daysSince(client, 2, 1);
      for (const [code, warehouse, qty] of OPENING_STOCK) {
        await addOpeningEntry(client, { ...await stockPlace(client, code, warehouse, openedAgo), qty, actorId: null });
      }
    }
    // 들어옴·나감과 부족 기준은 들어옴·나감이 하나도 없을 때만. 앞 편의 DB 를 이어 쓰면 품목이 이미 있어서 따로 본다.
    if ((await client.query(`SELECT 1 FROM stock_entries WHERE kind <> 'opening' LIMIT 1`)).rowCount === 0) {
      await addMoves(client, STOCK_MOVES);
      for (const row of LOW_AT) await client.query('UPDATE items SET low_at = $2 WHERE code = $1 AND low_at IS NULL', row);
    }
    if ((await client.query('SELECT 1 FROM partners LIMIT 1')).rowCount === 0) {
      for (const row of PARTNERS) await client.query('INSERT INTO partners(name, kind) VALUES ($1, $2)', row);
    }
  });
  // 지난달의 거래. 그 품목에 들어옴이 하나도 없을 때만. 앞 편의 DB 를 이어 쓰다가 처음 재고가 그날보다 늦거나 이미 마감한 달이 있으면 넣지 않는다.
  await withTransaction(pool, async (client) => {
    const [code, warehouse, kind, qty, note] = LAST_MONTH_MOVE;
    const daysAgo = await daysSince(client, 1, 10);
    const { rowCount } = await client.query(
      `SELECT 1 FROM stock_entries o JOIN items i ON i.id = o.item_id JOIN warehouses w ON w.id = o.warehouse_id
        WHERE o.kind = 'opening' AND i.code = $1 AND w.name = $2 AND o.on_day <= (now() AT TIME ZONE 'Asia/Seoul')::date - $3::int
          AND NOT EXISTS (SELECT 1 FROM stock_entries e WHERE e.item_id = i.id AND e.kind = 'in')
          AND NOT EXISTS (SELECT 1 FROM month_closes)`, [code, warehouse, daysAgo]);
    if (rowCount > 0) await addMoves(client, [[code, warehouse, daysAgo, kind, qty, note]]);
  });
  // 주문과 그때 더 들어온 재고. 주문이 하나도 없을 때만. 거래처나 품목이 없거나 사용 중지됐으면 둘 다 넣지 않는다.
  await withTransaction(pool, async (client) => {
    if ((await client.query('SELECT 1 FROM sales_orders LIMIT 1')).rowCount > 0) return;
    for (const [partner, daysAgo, username, lines] of ORDERS) {
      const { rows: [head] } = await client.query(
        `SELECT p.id AS "partnerId", u.id AS "actorId", to_char((now() AT TIME ZONE 'Asia/Seoul')::date - $3::int, 'YYYY-MM-DD') AS "onDay"
           FROM partners p, users u WHERE p.name = $1 AND p.kind <> 'supplier' AND p.stopped_at IS NULL AND u.username = $2`, [partner, username, daysAgo]);
      const { rows: items } = await client.query('SELECT id, code FROM items WHERE code = ANY($1) AND stopped_at IS NULL', [lines.map(([code]) => code)]);
      if (!head || items.length !== lines.length) return;
      const idOf = new Map(items.map((i) => [i.code, i.id]));
      await addOrder(client, {
        ...head, submitKey: crypto.randomUUID(), lines: lines.map(([code, qty, unitPrice]) => ({ itemId: idOf.get(code), qty, unitPrice })),
      });
    }
    await addMoves(client, ORDER_STOCK);
  });
  // 처음 주문의 출하. 출하가 하나도 없을 때만. 앞 편의 DB 를 이어 쓰다가 주문이 끝났거나 재고가 모자라면 넣지 않고 넘어간다.
  try {
    await withTransaction(pool, async (client) => {
      if ((await client.query('SELECT 1 FROM shipments LIMIT 1')).rowCount > 0) return;
      const [partner, daysAgo, warehouse, username, lines] = FIRST_SHIPMENT;
      const { rows: [head] } = await client.query(
        `SELECT o.id AS "orderId", w.id AS "warehouseId", u.id AS "actorId",
                to_char((now() AT TIME ZONE 'Asia/Seoul')::date - $2::int, 'YYYY-MM-DD') AS "onDay"
           FROM (SELECT id, partner_name FROM sales_orders ORDER BY id LIMIT 1) o, warehouses w, users u
          WHERE o.partner_name = $1 AND w.name = $3 AND u.username = $4`, [partner, daysAgo, warehouse, username]);
      if (!head) return;
      const { rows: found } = await client.query(
        'SELECT l.line_no, i.code FROM sales_order_lines l JOIN items i ON i.id = l.item_id WHERE l.order_id = $1', [head.orderId]);
      const lineNo = new Map(found.map((l) => [l.code, l.line_no]));
      if (!lines.every(([code]) => lineNo.has(code))) return;
      await addShipment(client, {
        ...head, submitKey: crypto.randomUUID(), qtys: Object.fromEntries(lines.map(([code, qty]) => [lineNo.get(code), String(qty)])),
      });
    });
  } catch (e) {
    if (!(e instanceof OrderError || e instanceof StockError)) throw e;
  }
  // 처음 발주. 발주가 하나도 없을 때만. 거래처나 품목이 없거나 사용 중지됐으면 넣지 않는다.
  await withTransaction(pool, async (client) => {
    if ((await client.query('SELECT 1 FROM purchase_orders LIMIT 1')).rowCount > 0) return;
    const [partner, code, daysAgo, qty, unitPrice] = FIRST_PURCHASE;
    const { rows: [head] } = await client.query(
      `SELECT p.id AS "partnerId", i.id AS "itemId", to_char((now() AT TIME ZONE 'Asia/Seoul')::date - $3::int, 'YYYY-MM-DD') AS "onDay"
         FROM partners p, items i
        WHERE p.name = $1 AND p.kind <> 'customer' AND p.stopped_at IS NULL AND i.code = $2 AND i.stopped_at IS NULL`, [partner, code, daysAgo]);
    if (head) await addPurchaseOrder(client, { ...head, docId: null, qty, unitPrice });
  });
  // 처음 받을 돈. 하나도 없을 때만 넣는다. 거래처가 없거나 매입만 하면 그 줄은 건너뛴다.
  await withTransaction(pool, async (client) => {
    if ((await client.query(`SELECT 1 FROM dues WHERE kind = 'opening' LIMIT 1`)).rowCount > 0) return;
    for (const [partner, sentAgo, dueIn, total, note] of OPENING_DUES) {
      const { rows: [head] } = await client.query(
        `SELECT p.id AS "partnerId", u.id AS "actorId", to_char(t.today - $2::int, 'YYYY-MM-DD') AS "onDay", to_char(t.today + $3::int, 'YYYY-MM-DD') AS "dueOn"
           FROM partners p, users u, (SELECT (now() AT TIME ZONE 'Asia/Seoul')::date AS today) t
          WHERE p.name = $1 AND p.kind <> 'supplier' AND u.username = 'choi'`, [partner, sentAgo, dueIn]);
      if (head) await addOpeningDue(client, { ...head, total: String(total), note });
    }
  });
  // 거래처의 담당. 하나도 없을 때만 넣는다.
  await withTransaction(pool, async (client) => {
    if ((await client.query('SELECT 1 FROM partner_owners LIMIT 1')).rowCount > 0) return;
    for (const row of PARTNER_OWNERS) {
      await client.query('INSERT INTO partner_owners(partner_id, user_id) SELECT p.id, u.id FROM partners p, users u WHERE p.name = $1 AND u.username = $2', row);
    }
  });
  // 비품. 하나도 없을 때만 넣는다.
  await withTransaction(pool, async (client) => {
    if ((await client.query('SELECT 1 FROM assets LIMIT 1')).rowCount > 0) return;
    for (const row of ASSETS) await client.query('INSERT INTO assets(code, name, note) VALUES ($1, $2, $3)', row);
  });
  // 처음 입금. 하나도 없을 때만 넣는다. 거래처가 없거나 매입만 하면 넣지 않는다.
  await withTransaction(pool, async (client) => {
    if ((await client.query('SELECT 1 FROM payments_in LIMIT 1')).rowCount > 0) return;
    const [payerName, partner, daysAgo, amount] = FIRST_PAYMENT;
    const { rows: [head] } = await client.query(
      `SELECT p.id AS "partnerId", u.id AS "actorId", to_char((now() AT TIME ZONE 'Asia/Seoul')::date - $2::int, 'YYYY-MM-DD') AS "paidOn"
         FROM partners p, users u WHERE p.name = $1 AND p.kind <> 'supplier' AND u.username = 'choi'`, [partner, daysAgo]);
    if (head) await addPayment(client, { ...head, payerName, amount: String(amount), memo: '', submitKey: crypto.randomUUID() });
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  loadEnv();
  const pool = createPool();
  await seed(pool);
  console.log(`가상 데이터를 넣었습니다. 계정: ${USERS.map((u) => u[0]).join(', ')} / 비밀번호: ${PASSWORD}`);
  await pool.end();
}
