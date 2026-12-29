// 부서장 지정: node scripts/set-head.js <부서 이름> <아이디|->
// 아이디 자리에 - 를 적으면 공석으로 둔다. 오늘부터 바뀐다. 이미 올린 결재 문서의 결재선은 그대로다.
import { loadEnv, createPool } from '../src/db.js';
import { setDepartmentHead } from '../src/org.js';

const [deptName, username] = process.argv.slice(2);
if (!deptName || !username) {
  console.error('사용법: node scripts/set-head.js <부서 이름> <아이디|->');
  process.exit(1);
}

loadEnv();
const pool = createPool();
try {
  const dept = (await pool.query('SELECT id FROM departments WHERE name = $1', [deptName])).rows[0];
  if (!dept) throw new Error(`없는 부서입니다: ${deptName}`);
  let userId = null;
  if (username !== '-') {
    const user = (await pool.query('SELECT id FROM users WHERE username = $1', [username])).rows[0];
    if (!user) throw new Error(`없는 아이디입니다: ${username}`);
    userId = user.id;
  }
  const done = await setDepartmentHead(pool, { departmentId: dept.id, userId });
  const who = done.displayName === null ? '공석' : `${done.displayName}(${username})`;
  console.log(`${done.departmentName} 부서장 → ${who} (${done.onDate} 부터)`);
} catch (e) {
  console.error(`부서장을 바꾸지 못했습니다: ${e.message}`);
  process.exitCode = 1;
} finally {
  await pool.end();
}
