// 홈의 할 일 (57편): 지금 내가 해야 끝나는 일을 원래 있던 곳에서 읽어 한 줄로 세운다. 저장하지 않으므로, 끝난 일은 저절로 빠진다.
// 무엇이 내 할 일인지는 여기서 정하지 않는다. 각 화면의 목록과 메뉴의 숫자가 쓰는 함수를 그대로 부른다.
import { listBox } from './approval-boxes.js';
import { seoulToday } from './approval-delegation.js';
import { listToReturn } from './assets.js';
import { readWithin } from './db.js';
import { waitingNotices } from './notices.js';
import { displayTitle } from './policy.js';
import { BOXES, listTasks } from './tasks.js';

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

// 종류를 더하려면 여기에 한 줄을 넣는다. label 은 화면에 적는 이름, href 는 그 종류의 원래 화면이다.
export const SOURCES = [
  { kind: 'approval', label: '결재', href: '/approvals?box=todo', load: loadApprovals },
  { kind: 'task', label: '업무 요청', href: '/tasks?box=turn', load: loadTasks },
  { kind: 'notice', label: '공지', href: '/boards', load: loadNotices },
  { kind: 'asset', label: '비품', href: '/assets', load: loadAssets },
];

// 기한이 지난 것 → 오늘까지 → 그 뒤 기한이 이른 것 → 기한 없는 것. 기한이 같거나 없으면 오래 기다린 것부터.
export function sortTodos(items, today) {
  const group = ({ due }) => (due === null ? 3 : due < today ? 0 : due === today ? 1 : 2);
  const day = ({ due }) => (due === null ? 0 : Date.parse(due));
  return [...items].sort((a, b) => group(a) - group(b) || day(a) - day(b) || new Date(a.since) - new Date(b.since));
}

// 종류마다 다른 연결로 동시에 읽는다. 하나가 실패하거나 늦어도 나머지는 그대로다.
// items 에는 kind 와 late(기한이 지났나)를 붙인다. failed 는 못 불러온 종류. 까닭은 서버 로그에만 남긴다.
export async function loadTodos(pool, user, { sources = SOURCES, timeoutMs = 2000 } = {}) {
  const failed = [];
  let today = '';
  const lists = await Promise.all(sources.map(async ({ kind, load }) => {
    try {
      return await readWithin(pool, timeoutMs, async (db) => {
        const now = await seoulToday(db);   // 오늘은 DB 시계다. 어느 종류가 실패해도 알 수 있게 종류마다 읽는다
        const list = await load(db, user);
        today = now;
        return list.map((t) => ({ ...t, kind, late: t.due !== null && t.due < now }));
      });
    } catch (e) {
      console.error(`홈의 할 일(${kind})을 불러오지 못했습니다.`, e);
      failed.push(kind);
      return [];
    }
  }));
  return { items: sortTodos(lists.flat(), today), failed: sources.map((s) => s.kind).filter((kind) => failed.includes(kind)) };
}
