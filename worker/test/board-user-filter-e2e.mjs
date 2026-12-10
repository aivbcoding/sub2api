#!/usr/bin/env node
/**
 * 运营看板「用户筛选」后端 E2E (2026-12-09 老板需求)。
 *
 * 为什么要真跑:
 *   user_id 筛选直接拼进 D1 的 WHERE + bind, 权限又分管理员/非管理员两条路,
 *   静态断言抓不到"筛选没生效"或"越权看到别人数据", 必须发真请求。
 *
 * 覆盖:
 *   [1] 管理员 /board 下发 can_filter + users 名单 + selected_user_id
 *   [2] 管理员传 user_id 只统计该用户(另一个用户的特征日志不出现)
 *   [3] 非法/缺省 user_id 退回全站(看得到所有人的特征日志)
 *   [4] 非管理员即便传了别人的 user_id, 仍强制只看自己(scope=self, 忽略入参)
 *   [5] 前端折线图/饼图所需的 by_day/by_platform/by_model 在筛选后仍完整
 *
 * 用法: ADMIN_PASS=localtest123 node tools/run-e2e.mjs 8794 test/board-user-filter-e2e.mjs
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { writeFileSync, rmSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const execFileP = promisify(execFile);
const BASE = process.env.BASE_URL || 'http://127.0.0.1:8794';
const pass = process.env.ADMIN_PASS || 'localtest123';

let fail = 0;
const check = (name, cond, extra = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  [' + extra + ']' : ''}`);
  if (!cond) fail++;
};

const d1Dir = mkdtempSync(join(tmpdir(), 'd1board-'));
async function d1(sql) {
  const file = join(d1Dir, 'q.sql');
  writeFileSync(file, sql, 'utf8');
  try {
    const { stdout } = await execFileP(
      'npx.cmd',
      ['wrangler', 'd1', 'execute', 'sub2api', '--local', '--file=' + file, '--json'],
      {
        cwd: process.cwd(),
        maxBuffer: 64 * 1024 * 1024,
        shell: true,
        env: { ...process.env, NO_PROXY: '127.0.0.1,localhost', HTTP_PROXY: '', HTTPS_PROXY: '' },
      },
    );
    const text = String(stdout).replace(/\u001b\[[0-9;]*m/g, '');
    const start = text.indexOf('['), end = text.lastIndexOf(']');
    if (start === -1 || end <= start) return [];
    for (const block of JSON.parse(text.slice(start, end + 1))) {
      if (block?.results?.length) return block.results;
    }
    return [];
  } catch (e) {
    console.error('[d1-error]', String(e.message).slice(0, 300));
    return [];
  }
}

const login = async (who, pwd) => {
  const r = await fetch(`${BASE}/api/admin/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: who, password: pwd }),
  });
  const json = await r.json().catch(() => ({}));
  return { status: r.status, json, cookie: (r.headers.get('set-cookie') || '').split(';')[0] };
};
const board = async (cookie, qs = '') => {
  const r = await fetch(`${BASE}/api/admin/board${qs}`, { headers: { cookie } });
  return { status: r.status, json: await r.json().catch(() => ({})) };
};

const admin = await login('admin', pass);
check('管理员登录', admin.status === 200, 'status=' + admin.status);
if (!admin.cookie) process.exit(1);
const H = { 'content-type': 'application/json', cookie: admin.cookie };
const me = await (await fetch(`${BASE}/api/admin/me`, { headers: H })).json();
const meId = Number(me?.id ?? 0);
check('拿到管理员 id', meId > 0, 'id=' + meId);

// ---- 造一个业务用户(带 board 菜单), 并给两人各塞一条特征日志 ----
const TAG = 'bd' + Date.now().toString(36);
const ADMIN_MODEL = `${TAG}-admin`, BIZ_MODEL = `${TAG}-biz`;
const email = `${TAG}@test.com`;
const roleCode = 'bdr' + Date.now().toString(36);
const mkRole = await fetch(`${BASE}/api/admin/roles`, {
  method: 'POST', headers: H,
  body: JSON.stringify({ code: roleCode, name: roleCode, menus: ['board'] }),
});
check('创建带 board 菜单的角色', mkRole.status === 201 || mkRole.status === 200, 'status=' + mkRole.status);
const bu = await fetch(`${BASE}/api/admin/users`, {
  method: 'POST', headers: H,
  body: JSON.stringify({ email, password: 'Test12345', role: roleCode }),
});
const bizId = Number((await bu.json().catch(() => ({}))).id ?? 0);
check('创建业务用户', bu.status === 201 && bizId > 0, 'status=' + bu.status + ' id=' + bizId);

const now = new Date().toISOString();
await d1(`INSERT INTO usage_logs (request_id, user_id, api_key_id, model, requested_model, input_tokens, output_tokens, actual_cost, created_at)
          VALUES ('${TAG}-a', ${meId}, 1, '${ADMIN_MODEL}', '${ADMIN_MODEL}', 10, 10, 1000000, '${now}');`);
await d1(`INSERT INTO usage_logs (request_id, user_id, api_key_id, model, requested_model, input_tokens, output_tokens, actual_cost, created_at)
          VALUES ('${TAG}-b', ${bizId}, 1, '${BIZ_MODEL}', '${BIZ_MODEL}', 20, 20, 2000000, '${now}');`);

const modelSet = (json) => new Set((json.by_model || []).map((m) => m.model));

// ---- [1] 结构 ----
const base = await board(admin.cookie);
check('GET /board 200', base.status === 200, 'status=' + base.status);
check('没有 D1 绑定错误', !/D1_ERROR|parameter bindings/i.test(JSON.stringify(base.json)));
check('管理员 can_filter=true', base.json.can_filter === true, String(base.json.can_filter));
check('下发用户名单(含管理员自己)', Array.isArray(base.json.users) && base.json.users.some((u) => u.id === meId),
  'users=' + (base.json.users || []).length);
check('名单项有 id/label', (base.json.users || []).every((u) => u.id > 0 && u.label));
check('未筛选时 selected_user_id=null', base.json.selected_user_id === null, String(base.json.selected_user_id));
check('全站看得到两个人的特征日志', modelSet(base.json).has(ADMIN_MODEL) && modelSet(base.json).has(BIZ_MODEL),
  Array.from(modelSet(base.json)).filter((m) => m.startsWith(TAG)).join(','));

// ---- [2] 管理员按 user_id 筛选 ----
const byBiz = await board(admin.cookie, '?user_id=' + bizId);
check('筛选业务用户时 selected_user_id 回显', Number(byBiz.json.selected_user_id) === bizId, String(byBiz.json.selected_user_id));
check('筛选后 selected_user_label 有值', !!byBiz.json.selected_user_label, byBiz.json.selected_user_label);
check('筛选业务用户只看得到该用户的日志', modelSet(byBiz.json).has(BIZ_MODEL) && !modelSet(byBiz.json).has(ADMIN_MODEL),
  Array.from(modelSet(byBiz.json)).filter((m) => m.startsWith(TAG)).join(','));
check('筛选后 by_day/by_platform/by_model 仍完整',
  Array.isArray(byBiz.json.by_day) && Array.isArray(byBiz.json.by_platform) && Array.isArray(byBiz.json.by_model));

// ---- [3] 非法 user_id 退回全站 ----
const illegal = await board(admin.cookie, '?user_id=abc');
check('非法 user_id 视为不筛选', illegal.json.selected_user_id === null &&
  modelSet(illegal.json).has(ADMIN_MODEL) && modelSet(illegal.json).has(BIZ_MODEL), String(illegal.json.selected_user_id));

// ---- [4] 非管理员强制只看自己, 忽略传入的 user_id ----
if (bizId > 0) {
  const biz = await login(email, 'Test12345');
  check('业务用户登录', biz.status === 200, 'status=' + biz.status);
  const selfScope = await board(biz.cookie);
  check('业务用户 scope=self', selfScope.json.scope === 'self', String(selfScope.json.scope));
  check('业务用户 can_filter=false(拿不到用户名单)', selfScope.json.can_filter === false &&
    Array.isArray(selfScope.json.users) && selfScope.json.users.length === 0);
  // 关键越权测试: 传管理员 id, 也不能看到管理员的日志
  const attack = await board(biz.cookie, '?user_id=' + meId);
  check('业务用户传别人 user_id 仍只看自己',
    attack.json.scope === 'self' && modelSet(attack.json).has(BIZ_MODEL) && !modelSet(attack.json).has(ADMIN_MODEL),
    Array.from(modelSet(attack.json)).filter((m) => m.startsWith(TAG)).join(','));
  check('越权入参不改变 selected_user_id(仍绑自己)', Number(attack.json.selected_user_id) === bizId,
    String(attack.json.selected_user_id));
}

// ---- 清理 ----
await d1(`DELETE FROM usage_logs WHERE request_id LIKE '${TAG}%';`);
if (bizId > 0) await fetch(`${BASE}/api/admin/users/${bizId}`, { method: 'DELETE', headers: H });
const roleRow = await d1(`SELECT id FROM roles WHERE code = '${roleCode}';`);
if (roleRow[0]) await fetch(`${BASE}/api/admin/roles/${roleRow[0].id}`, { method: 'DELETE', headers: H });

rmSync(d1Dir, { recursive: true, force: true });
console.log(fail ? `\n结果: ${fail} 项失败` : '\n结果: 全部通过');
if (fail) process.exit(1);
