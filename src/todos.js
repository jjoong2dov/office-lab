// 홈의 할 일 (57편): 지금 내가 해야 끝나는 일을 원래 있던 곳에서 읽어 한 줄로 세운다. 저장하지 않으므로, 끝난 일은 저절로 빠진다.
// 무엇이 내 할 일인지는 여기서 정하지 않는다. 각 화면의 목록과 메뉴의 숫자가 쓰는 함수를 그대로 부른다.
import { CAME_BY, listAccountTodos } from './account-changes.js';
import { listBox } from './approval-boxes.js';
import { seoulToday } from './approval-delegation.js';
import { listMyArrivals } from './arrivals.js';
import { listToReturn } from './assets.js';
import { addDays } from './attendance.js';
import { listToIssue } from './certificates.js';
import { STATES, listContracts } from './contracts.js';
import { listMyNews } from './courses.js';
import { listMyPolls } from './date-polls.js';
import { readWithin } from './db.js';
import { listMyDrinks } from './drinks.js';
import { listMyFaqs } from './faqs.js';
import { SYMPTOMS, listMyFaults, machineText } from './faults.js';
import { hiddenBy } from './features.js';
import { listToSort, screenLabel } from './feedback.js';
import { listMyInquiries } from './inquiries.js';
import { listMyLotChecks } from './lot-checks.js';
import { listMyActions } from './meetings.js';
import { waitingNotices } from './notices.js';
import { KINDS as PARCEL_KINDS, listMyParcels } from './parcels.js';
import { listMyFollows } from './partner-logs.js';
import { listMyCalls } from './phone-memos.js';
import { canManageCertificates, canManageFeedback, canManageTaxRecords, canSeeAccountChanges, canSeeContracts, canSeeLotChecks, canUseInquiries, canUsePartnerLogs, canUseRepairs, displayTitle } from './policy.js';
import { listMyRepairs } from './repairs.js';
import { HOME_DAYS, listMyRuns, makeRuns } from './routines.js';
import { listMySeatTodos } from './services.js';
import { listMyStamps } from './stamps.js';
import { BOXES, listTasks } from './tasks.js';
import { listTaxTodos } from './tax-records.js';
import { SEND_DAYS, listMyTripTodos } from './trips.js';
import { listMyLateTrips } from './vehicles.js';
import { listMyVisits } from './visits.js';

// load 는 [{ id, title, action, due, since, waiting, href }] 를 돌려준다.
//   due 'YYYY-MM-DD' 나 null, since 나를 기다리기 시작한 때, waiting 기다리는 사람의 이름이나 null
async function loadApprovals(db, user) {
  return (await listBox(db, user, 'todo')).map((d) => {
    const before = d.steps.find((s) => s.step_no === d.current_step - 1);
    const behalf = Number(d.assignee_id) === Number(user.id) ? '' : ` (${d.assignee_name} 대신)`;
    return {
      id: d.id, title: displayTitle(user, d), action: `읽고 결재하기${behalf}`, due: null,
      since: before?.acted_at ?? d.created_at,   // 앞 단계가 끝난 때. 첫 단계면 올린 때
      waiting: d.requester_name, href: `/approvals/${d.id}`,
    };
  });
}

const TASK_ACTIONS = { waiting: '받기', doing: '하기', asking: '답하기' };
async function loadTasks(db, user) {
  return (await listTasks(db, user.id)).filter((t) => BOXES.turn.has(t, user.id)).map((t) => ({
    id: t.id, title: t.title, action: TASK_ACTIONS[t.status], due: t.due, since: t.turn_since,
    waiting: t.status === 'asking' ? t.assignee_name : t.requester_name, href: `/tasks/${t.id}`,
  }));
}

async function loadNotices(db, user) {
  return (await waitingNotices(db, user.id)).map((n) => ({
    id: n.post_id, title: n.title, action: '읽고 확인하기', due: null, since: n.since, waiting: null, href: `/posts/${n.post_id}`,
  }));
}

async function loadAssets(db, user) {
  return (await listToReturn(db, user.id)).map((l) => ({
    id: l.asset_id, title: `${l.code} ${l.name}`, action: '돌려주기', due: l.due_on, since: l.handed_at, waiting: null, href: `/assets/${l.asset_id}`,
  }));
}

// 내가 담당인 거래처의 다음 연락 가운데 오늘이거나 지난 것 (66편)
async function loadFollows(db, user) {
  return (await listMyFollows(db, user)).filter((f) => f.is_due).map((f) => ({
    id: f.id, title: `${f.partner}: ${f.what}`, action: '연락하기', due: f.due, since: f.created_at, waiting: null, href: `/partners/${f.partner_id}/logs#log-${f.log_id}`,
  }));
}

// 내가 맡았거나 부서장으로서 챙길 계약 (69편). 기한은 끝나는 날이 아니라 통지기한이고, 모르면 기한이 없다.
async function loadContracts(db, user) {
  return (await listContracts(db, user)).contracts.filter((c) => c.my_look).map((c) => ({
    id: c.id, title: c.name, action: STATES[c.state], due: c.notice_on, since: c.created_at, waiting: null, href: `/contracts/${c.id}`,
  }));
}

// 내가 맡았고 우리가 답할 차례인 고객 문의 (70편). 아직 넘기지 않은 것도 나온다.
async function loadInquiries(db, user) {
  return (await listMyInquiries(db, user)).map((i) => ({
    id: i.id, title: i.title, action: '고객에게 답하기', due: i.answer_by, since: i.ours_since, waiting: i.partner, href: `/inquiries/${i.id}`,
  }));
}

// 매달 하는 일의 회차 (71편): 내가 맡았고 할 날짜가 가깝거나 지난 것. 맡은 사람이 없어진 것은 부서장에게 나온다.
async function loadRoutines(db, user) {
  return (await listMyRuns(db, user)).map((x) => ({
    id: x.id, title: x.name, action: '하고 적기', due: x.due_on, since: x.planned_on, waiting: null, href: `/routines/${x.routine_id}#run-${x.id}`,
  }));
}

// 회의에서 내가 맡은 안 끝난 할 일 (72편). 내가 볼 수 있는, 그 일이 있는 가장 최근 회의로 간다.
async function loadActions(db, user) {
  return (await listMyActions(db, user)).map((a) => ({
    id: a.id, title: a.body, action: '하고 적기', due: a.due_on, since: a.created_at, waiting: null, href: `/meetings/${a.seen_in}#action-${a.id}`,
  }));
}

// 대기하다 확정됐거나 취소된 교육 (73편). 그 교육 화면을 열면 빠진다. 알려 주는 것은 여기뿐이다.
async function loadCourses(db, user) {
  return (await listMyNews(db, user)).map((c) => ({
    id: c.id, title: `${c.is_off ? '교육이 취소됐습니다' : '대기하던 교육이 확정됐습니다'}: ${c.name}`,
    action: '확인하기', due: c.held_on, since: c.since, waiting: null, href: `/courses/${c.id}`,
  }));
}

// 회사로 온 내 택배 (74편). 다른 사람이 대신 가져갔으면 그 사람에게 받을 때까지 남는다.
async function loadParcels(db, user) {
  return (await listMyParcels(db, user)).map((p) => {
    const held = p.status === 'held';
    return {
      id: p.id, title: held ? PARCEL_KINDS[p.kind] : `${PARCEL_KINDS[p.kind]}: ${p.place}`, action: held ? `${p.holder_name}에게 받기` : '가져가기',
      due: null, since: held ? p.taken_at : p.created_at, waiting: null, href: `/parcels/${p.id}`,
    };
  });
}

// 내가 어제나 그 앞에 타고 떠났는데 돌아온 계기판을 안 적은 회사 차 (75편)
async function loadTrips(db, user) {
  return (await listMyLateTrips(db, user)).map((t) => ({
    id: t.id, title: `${t.vehicle_name}: ${t.purpose}`, action: '돌아온 계기판 적기', due: t.out_on, since: t.created_at, waiting: null, href: `/vehicles/${t.vehicle_id}`,
  }));
}

// 내가 맡은 수리 접수 가운데 고객에게 금액을 물어볼 것과 돌아온 것 (76편). 고객 이름은 넣지 않는다.
async function loadRepairs(db, user) {
  return (await listMyRepairs(db, user)).map((r) => {
    const ready = r.status === 'ready';
    return {
      id: r.id, title: `${r.repair_no} ${r.item}`, action: ready ? '고객에게 연락하기' : '고객에게 금액 묻기',
      due: null, since: ready ? r.status_since : r.asked_at, waiting: null, href: `/repairs/${r.id}`,
    };
  });
}

// 내가 다시 걸 전화 (82편). 내가 대신 챙길 차례가 된 것도 나온다. 전화한 사람의 이름과 번호는 넣지 않는다.
const seoulParts = (at) => new Date(at).toLocaleString('sv-SE', { timeZone: 'Asia/Seoul', dateStyle: 'short', timeStyle: 'short' }).split(' ');   // [날짜, 시각]
async function loadMemos(db, user) {
  return (await listMyCalls(db, user)).map((m) => ({
    id: m.id, title: `전화 메모 · ${seoulParts(m.created_at)[1]}에 받음`, action: m.to_id === Number(user.id) ? '다시 걸기' : `${m.to_name} 대신 다시 걸기`,
    due: m.call_by === null ? null : seoulParts(m.call_by)[0], since: m.created_at, waiting: null, href: `/memos/${m.id}`,
  }));
}

// 커피 주문 (83편): 아직 안 고른 것, 내가 모아서 주문할 것, 마감 뒤에 내 것이 바뀐 것. 한 모음은 한 줄이다. 무엇으로 바뀌었는지는 넣지 않는다.
const DRINK_TURNS = {
  pick: (r) => ({ action: '고르기', due: seoulParts(r.closes_at)[0], since: r.created_at, waiting: r.owner_name }),
  order: (r) => ({ action: '주문하기', due: null, since: r.closes_at < r.now ? r.closes_at : r.now, waiting: null }),   // 먼저 마감했으면 마감하는 때가 아직 안 왔다
  changed: (r) => ({ action: '바뀐 것 보기', due: null, since: r.chosen_at, waiting: null }),
};
async function loadDrinks(db, user) {
  return (await listMyDrinks(db, user)).map((r) => ({ id: r.id, title: r.title, href: `/drinks/${r.id}`, ...DRINK_TURNS[r.turn](r) }));
}

// 고장 신고 (84편): 고쳤다는 것을 내가 아직 확인하지 않은 것. 경영지원팀에게는 안 끝난 것도 나온다. 신고한 사람의 이름은 넣지 않는다.
async function loadFaults(db, user) {
  return (await listMyFaults(db, user)).map((f) => {
    const what = `${machineText(f)} ${SYMPTOMS[f.symptom]}`;
    return {
      id: f.id, ...(f.status === 'fixed' ? { title: `고쳤습니다: ${what}`, action: '확인하기', since: f.fixed_at } : { title: `${what} · ${f.people}명`, action: '고장 살펴보기', since: f.created_at }),
      due: null, waiting: null, href: `/faults/${f.id}`,
    };
  });
}

// 방문 손님 (85편): 오늘 올 손님과, 나간 확인이 빠진 것. 손님의 이름과 소속은 넣지 않는다.
async function loadVisits(db, user) {
  return (await listMyVisits(db, user)).map((v) => {
    const coming = v.status === 'planned';
    const time = coming ? v.planned_time : `${seoulParts(v.arrived_at)[1]}에 옴`;
    return {
      id: v.id, title: ['손님 1명', time].filter(Boolean).join(' · '), action: coming ? '오늘 손님' : '나간 확인하기',
      due: coming ? v.planned_on : v.arrived_on, since: coming ? v.created_at : v.arrived_at, waiting: null, href: `/visits/${v.id}`,
    };
  });
}

// 재직증명서 (86편): 경영지원팀이 내주거나 돌려보낼 신청. 본인 것은 다른 사람이 하므로 나오지 않는다.
async function loadCertificates(db, user) {
  return (await listToIssue(db, user)).map((c) => ({
    id: c.id, title: '재직증명서 신청', action: '내주기', due: null, since: c.created_at, waiting: c.owner_name, href: `/certificates/${c.id}`,
  }));
}

// 날짜 모으기 (87편): 내가 아직 답 안 한 것과, 내가 열어서 이제 날짜를 정할 것. 누가 언제 안 되는지는 넣지 않는다.
async function loadPolls(db, user) {
  return (await listMyPolls(db, user)).map((p) => {
    const asked = p.turn === 'answer';
    return {
      id: p.id, title: p.title, action: asked ? '날짜 답하기' : '날짜 정하기', due: asked ? p.closes_on : null,
      since: p.since, waiting: asked && p.created_by !== Number(user.id) ? p.owner_name : null, href: `/polls/${p.id}`,
    };
  });
}

// 도장 (88편): 경영지원팀이 확인할 것과 허락과 달라 살펴볼 것, 내가 신청해서 이제 찍고 적을 것. 받는 곳은 넣지 않는다.
const STAMP_TURNS = {
  check: (s) => ({ action: '도장 확인하기', due: null, since: s.asked_since, waiting: s.owner_name }),
  review: (s) => ({ action: '허락과 다른 것 살펴보기', due: null, since: s.counted_at, waiting: null }),
  use: (s) => ({ action: '찍고 적기', due: s.stamp_on, since: s.checked_at, waiting: null }),
};
async function loadStamps(db, user) {
  return (await listMyStamps(db, user)).map((s) => ({ id: s.id, title: `${s.doc_title} (${s.version_label})`, href: `/stamps/${s.id}`, ...STAMP_TURNS[s.turn](s) }));
}

// 유료 프로그램의 자리 (89편): 물어본 뒤로 내가 아직 답 안 한 것과, 내가 챙길 프로그램에 남은 퇴사한 사람의 자리. 값은 넣지 않는다.
const SEAT_TURNS = {
  answer: (s) => ({ title: s.service_name, action: '마지막으로 쓴 날 답하기', since: s.asked_at, href: '/my-seats' }),
  left: (s) => ({ title: `${s.service_name}: ${s.display_name}`, action: '퇴사한 사람 자리 살펴보기', since: s.left_on, href: `/services/${s.service_id}` }),
};
async function loadSeats(db, user) {
  return (await listMySeatTodos(db, user)).map((s) => ({ id: s.id, due: null, waiting: null, ...SEAT_TURNS[s.turn](s) }));
}

// 세금계산서 기록 (90편): 보낸 지 오래됐는데 기록이 없는 것과 적은 금액이 다른 것. 번호는 출하의 것이다. 거래처 이름과 금액은 넣지 않는다.
async function loadTax(db, user) {
  return (await listTaxTodos(db, user)).map((s) => ({
    id: s.id, title: `${Number(s.shipped_on.slice(5, 7))}월 ${Number(s.shipped_on.slice(8))}일에 보낸 출하: ${s.state === 'diff' ? '금액이 다름' : '끊었는지 확인 필요'}`,
    action: '세금계산서 기록 확인', due: null, since: s.since, waiting: null, href: `/tax-records/${s.id}`,
  }));
}

// 출장비 (91편): 경영지원팀이 정산할 것과, 오는 날이 지났는데 아직 안 낸 내 것. 금액은 넣지 않는다.
const TRIP_TURNS = {
  settle: (t) => ({ action: '출장비 정산하기', due: null, since: t.sent_at, waiting: t.owner_name }),
  send: (t) => ({ action: '출장비 적고 내기', due: addDays(t.to_on, SEND_DAYS), since: t.to_on, waiting: null }),
};
async function loadTripCosts(db, user) {
  return (await listMyTripTodos(db, user)).map((t) => ({ id: t.id, title: `${t.trip_no} ${t.place}`, href: `/trips/${t.id}`, ...TRIP_TURNS[t.turn](t) }));
}

// 들어올 물건 (93편): 내가 만든 주문 가운데, 고객에게 들어올 날을 아직 알리지 않은 것. 거래처 이름은 넣지 않는다.
async function loadArrivals(db, user) {
  return (await listMyArrivals(db, user)).map((w) => ({
    id: w.id, title: `${w.order_no} ${w.item_name}`, action: '고객에게 들어올 날 알리기', due: w.promised_on, since: w.since, waiting: null, href: `/arrivals#wait-${w.id}`,
  }));
}

// 묶음 찾기 (94편): 내가 올린 살펴볼 묶음 가운데 안 끝난 것. 거래처 이름은 넣지 않는다.
async function loadLotChecks(db, user) {
  return (await listMyLotChecks(db, user)).map((c) => ({
    id: c.id, title: `${c.item_name} (${c.in_on}에 들어온 묶음)`, action: '같은 묶음 받은 곳에 연락하기', due: null, since: c.created_at, waiting: null, href: `/lot-checks/${c.id}`,
  }));
}

// 계좌 변경 확인 (95편): 확인 안 된 것과 그런 적 없다고 한 것. 경영지원팀이면 모두 같은 것을 본다. 거래처 이름과 뒷자리는 넣지 않는다.
async function loadAccounts(db, user) {
  return (await listAccountTodos(db, user)).map((c) => ({
    id: c.id, title: `${Number(c.came_on.slice(5, 7))}월 ${Number(c.came_on.slice(8))}일에 온 계좌 변경 연락 (${CAME_BY[c.came_by]})${c.state === 'denied' ? ': 그런 적 없다고 함' : ''}`,
    action: '계좌 변경 확인하기', due: null, since: c.created_at, waiting: null, href: `/account-changes/${c.id}`,
  }));
}

// 자주 묻는 답 (97편): 내가 맡았고 다시 확인할 것이거나 확인해 달라는 말이 있는 것, 경영지원팀에게 맡은 사람이 퇴사한 것.
// 오래됐다고 틀린 것이 아니므로 기한으로 적지 않는다. 남긴 말과 남긴 사람은 넣지 않는다.
const FAQ_TURNS = { check: '답 다시 확인하기', assign: '맡을 사람 정하기' };
async function loadFaqs(db, user) {
  return (await listMyFaqs(db, user)).map((f) => ({
    id: f.id, title: f.question, action: FAQ_TURNS[f.turn], due: null, since: f.since, waiting: null, href: `/faqs/${f.id}`,
  }));
}

// 불편 모음 (99편): 시스템 관리자가 아직 안 묶은 글. 화면마다 한 줄이고 적은 글과 적은 사람은 넣지 않는다.
async function loadFeedback(db, user) {
  return (await listToSort(db, user)).map((f) => ({
    id: f.id, title: `${screenLabel(f.screen)} ${f.count}건`, action: '같은 말끼리 묶기', due: null, since: f.since, waiting: null, href: `/feedback/inbox#screen-${f.screen}`,
  }));
}

// 종류를 더하려면 여기에 한 줄을 넣는다. label 은 화면에 적는 이름, what 은 무엇을 모으는지, href 는 그 종류의 원래 화면이다.
// visible(user) 가 있으면 그 사람에게만 읽고 보여 준다.
// key 는 이름, 건수, 못 불러온 것을 나누는 값이고 없으면 kind 다. 회사 차와 출장비는 kind 가 둘 다 trip 이라 key 로 나눈다.
// prepare(pool, timeoutMs) 가 있으면 load 앞에서 부른다. load 는 읽기 전용이라, 써야 하는 것은 여기서 한다. 실패하면 그 종류를 못 불러온 것이다.
export const SOURCES = [
  { kind: 'approval', label: '결재', what: '결재할 문서', href: '/approvals?box=todo', load: loadApprovals },
  { kind: 'task', label: '업무 요청', what: '내 차례인 업무 요청', href: '/tasks?box=turn', load: loadTasks },
  { kind: 'notice', label: '공지', what: '확인할 공지', href: '/boards', load: loadNotices },
  { kind: 'asset', label: '비품', what: '오늘까지 돌려줄 비품', href: '/assets', load: loadAssets },
  { kind: 'follow', label: '연락할 곳', what: '오늘까지 연락할 거래처', href: '/follow-ups', load: loadFollows, visible: canUsePartnerLogs },
  { kind: 'contract', label: '계약', what: '통지기한 앞에 챙길 계약', href: '/contracts?box=look', load: loadContracts, visible: canSeeContracts },
  { kind: 'inquiry', label: '고객 문의', what: '내가 답할 고객 문의', href: '/inquiries?box=ours', load: loadInquiries, visible: canUseInquiries },
  { kind: 'routine', label: '매달 하는 일', what: `${HOME_DAYS}일 안에 할 매달 하는 일`, href: '/routines', load: loadRoutines, prepare: (pool, timeoutMs) => makeRuns(pool, { timeoutMs }) },
  { kind: 'action', label: '회의의 할 일', what: '회의에서 내가 맡은 일', href: '/meetings', load: loadActions },
  { kind: 'course', label: '교육', what: '대기에서 확정됐거나 취소된 교육', href: '/courses', load: loadCourses },
  { kind: 'parcel', label: '택배', what: '내가 받을 택배', href: '/parcels', load: loadParcels },
  { kind: 'memo', label: '전화 메모', what: '내가 다시 걸 전화', href: '/memos', load: loadMemos },
  { kind: 'drink', label: '커피 주문', what: '고르거나 주문할 커피와 바뀐 내 커피', href: '/drinks', load: loadDrinks },
  { kind: 'fault', label: '고장 신고', what: '고쳤다는 것을 확인하거나 살펴볼 고장', href: '/faults', load: loadFaults },
  { kind: 'visit', label: '방문 손님', what: '오늘 올 손님과 나간 확인이 빠진 방문', href: '/visits', load: loadVisits },
  { kind: 'cert', label: '증명서', what: '내줄 재직증명서', href: '/certificates?box=all', load: loadCertificates, visible: canManageCertificates },
  { kind: 'poll', label: '날짜 모으기', what: '답하거나 정할 회의 날짜', href: '/polls', load: loadPolls },
  { kind: 'stamp', label: '도장', what: '확인하거나 살펴보거나 찍고 적을 도장', href: '/stamps', load: loadStamps },
  { kind: 'seat', label: '유료 프로그램', what: '마지막으로 쓴 날을 답하거나 살펴볼 유료 프로그램의 자리', href: '/my-seats', load: loadSeats },
  { kind: 'tax', label: '세금계산서 기록', what: '끊었는지 확인하거나 금액이 다른 세금계산서 기록', href: '/tax-records', load: loadTax, visible: canManageTaxRecords },
  { kind: 'trip', label: '회사 차', what: '돌아온 것을 안 적은 회사 차', href: '/vehicles', load: loadTrips },
  { kind: 'trip', key: 'trip-cost', label: '출장비', what: '적고 내거나 정산할 출장비', href: '/trips', load: loadTripCosts },
  { kind: 'arrival', label: '들어올 물건', what: '고객에게 들어올 날을 알릴 주문', href: '/arrivals', load: loadArrivals },
  { kind: 'lotcheck', label: '묶음 찾기', what: '내가 올린, 같은 묶음 받은 곳에 연락할 묶음', href: '/lot-checks', load: loadLotChecks, visible: canSeeLotChecks },
  { kind: 'account', label: '계좌 변경 확인', what: '확인 안 된 거래처의 계좌 변경', href: '/account-changes', load: loadAccounts, visible: canSeeAccountChanges },
  { kind: 'faq', label: '자주 묻는 답', what: '다시 확인하거나 맡을 사람을 정할 답', href: '/faqs', load: loadFaqs },
  { kind: 'feedback', label: '불편 모음', what: '아직 안 묶은 불편', href: '/feedback/inbox', load: loadFeedback, visible: canManageFeedback },
  { kind: 'repair', label: '수리 접수', what: '고객에게 금액을 묻거나 연락할 수리 접수', href: '/repairs', load: loadRepairs, visible: canUseRepairs },
];
export const sourceKey = (s) => s.key ?? s.kind;
// off 는 꺼진 업무다 (98편의 req.featuresOff). 그 업무의 종류는 읽지도 않고 화면의 설명에도 나오지 않는다.
export const sourcesFor = (user, sources = SOURCES, off = null) => sources
  .filter((s) => !hiddenBy(off, 'home', sourceKey(s)) && (!s.visible || s.visible(user)));

// 기한이 지난 것 → 오늘까지 → 그 뒤 기한이 이른 것 → 기한 없는 것. 기한이 같거나 없으면 오래 기다린 것부터.
export function sortTodos(items, today) {
  const group = ({ due }) => (due === null ? 3 : due < today ? 0 : due === today ? 1 : 2);
  const day = ({ due }) => (due === null ? 0 : Date.parse(due));
  return [...items].sort((a, b) => group(a) - group(b) || day(a) - day(b) || new Date(a.since) - new Date(b.since));
}

// 홈 한 번이 함께 쓰는 연결은 이만큼까지다. 종류가 더 많으면 나머지는 앞의 것이 끝나기를 기다린다.
const AT_ONCE = 4;

// list 의 순서대로 fn 을 하되 한꺼번에 max 개까지만 돌린다. 결과는 list 의 순서다. fn 은 던지지 않아야 한다.
async function mapAtMost(list, max, fn) {
  const out = [];
  let next = 0;
  const lane = async () => {
    while (next < list.length) {
      const i = next++;
      out[i] = await fn(list[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(max, list.length) }, lane));
  return out;
}

// 종류마다 다른 연결로 AT_ONCE 개씩 함께 읽는다. 하나가 실패하거나 늦어도 나머지는 그대로다.
// timeoutMs 는 그 종류를 읽기 시작한 때부터 센다. 차례를 기다린 시간은 들어가지 않고, prepare 는 따로 센다.
// items 에는 kind, source(sourceKey), late(기한이 지났나)를 붙인다. failed 는 못 불러온 종류의 sourceKey. 까닭은 서버 로그에만 남긴다.
export async function loadTodos(pool, user, { sources: given = SOURCES, timeoutMs = 2000, off = null } = {}) {
  const sources = sourcesFor(user, given, off);
  const failed = [];
  let today = '';
  const lists = await mapAtMost(sources, AT_ONCE, async (s) => {
    const { kind, load, prepare } = s;
    const source = sourceKey(s);
    try {
      if (prepare) await prepare(pool, timeoutMs);
      return await readWithin(pool, timeoutMs, async (db) => {
        const now = await seoulToday(db);   // 오늘은 DB 시계다. 어느 종류가 실패해도 알 수 있게 종류마다 읽는다
        const list = await load(db, user);
        today = now;
        return list.map((t) => ({ ...t, kind, source, late: t.due !== null && t.due < now }));
      });
    } catch (e) {
      console.error(`홈의 할 일(${source})을 불러오지 못했습니다.`, e);
      failed.push(source);
      return [];
    }
  });
  return { items: sortTodos(lists.flat(), today), failed: sources.map(sourceKey).filter((key) => failed.includes(key)) };
}
