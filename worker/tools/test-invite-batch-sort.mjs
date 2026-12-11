#!/usr/bin/env node
/**
 * 邀请码「批量新增 + 列表排序/筛选」(2026-12-11 老板需求) 的单元级验证。
 *
 * 为什么用假 D1 而不是 e2e:
 *   1. 批量创建要依赖 REGISTRATION_INVITE_SECRET, 而本地 .dev.vars 里没有,
 *      临时塞随机密钥又会和本地库里已有的 short_codes.key_id 撞上
 *      trg_registration_invite_key_stability —— e2e 结论会被环境搞脏。
 *   2. 真正容易写错的是「拼进 ORDER BY 的字段」和「bind 参数顺序」:
 *      这两件事只要拿到 prepare/bind 的实参就能验, 不需要真库。
 *
 * 做法: 用 esbuild 把 src/registration-invites.ts 转成 CJS, 在 vm 里跑,
 *       require('./admin-auth') 换成桩, env.DB 换成记录语句的假库。
 *
 * 覆盖:
 *   [1] 默认列表仍按 i.id DESC
 *   [2] 每个可排序字段 + 两个方向都落到白名单 SQL, 空值排最后
 *   [3] 非法 sort/dir/status/source/bind 一律 400(不静默降级)
 *   [4] 排序字段注入(`number; DROP`)被白名单挡掉
 *   [5] 状态/来源/绑定三个筛选进 bind, 且 LIMIT/OFFSET 占位符编号没串位
 *   [6] count=3 → 一个 batch 里 2N+1 条语句, 返回 3 个互不相同的 6 位码
 *   [7] count 越界/非数字 → 400; 批量带邮箱 IP → 400
 *   [8] 不传 count 仍走单条创建, 响应保留 id/display_number/code
 *   [9] 前端: 新增个数输入、可排序表头、来源/绑定筛选、重置按钮、批量结果清单
 *
 * 用法: node tools/test-invite-batch-sort.mjs
 */
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { transformSync } from 'esbuild';

const nodeRequire = createRequire(import.meta.url);
const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');

let fail = 0;
const check = (name, cond, extra = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  [' + extra + ']' : ''}`);
  if (!cond) fail++;
};

// ---------------------------------------------------------------- 加载被测模块
const source = readFileSync(join(root, 'src', 'registration-invites.ts'), 'utf8');
const { code } = transformSync(source, { loader: 'ts', format: 'cjs', target: 'node20' });

const auditCalls = [];
const moduleStub = {
  exports: {},
};
const context = vm.createContext({
  module: moduleStub,
  exports: moduleStub.exports,
  console,
  URL,
  Response,
  Date,
  Math,
  Number,
  String,
  Array,
  Object,
  JSON,
  Map,
  Set,
  RegExp,
  Error,
  TypeError,
  Promise,
  parseInt,
  isNaN,
  require: (id) => {
    if (id === 'node:crypto' || id === 'crypto') return nodeRequire('node:crypto');
    if (id === 'node:net' || id === 'net') return nodeRequire('node:net');
    if (id.endsWith('admin-auth')) return { auditLog: async (...args) => { auditCalls.push(args); } };
    if (id.endsWith('types')) return {};
    throw new Error('unexpected require: ' + id);
  },
});
vm.runInContext(code, context, { filename: 'registration-invites.cjs' });
const inviteMod = moduleStub.exports;
check('模块导出 handleRegistrationInvites', typeof inviteMod.handleRegistrationInvites === 'function');

// ---------------------------------------------------------------- 假 D1
function makeDb(opts = {}) {
  const batches = [];
  const db = {
    prepare(sql) {
      const stmt = { sql, args: [] };
      stmt.bind = (...args) => { stmt.args = args; return stmt; };
      stmt.first = async () => opts.firstRow ?? null;
      stmt.all = async () => ({ results: [] });
      stmt.run = async () => ({ meta: { changes: 1 } });
      return stmt;
    },
    async batch(statements) {
      batches.push(statements);
      return statements.map((stmt) => {
        if (/COUNT\(\*\) AS total/.test(stmt.sql)) return { results: [{ total: opts.total ?? 0 }], meta: { changes: 1 } };
        if (/AS display_number/.test(stmt.sql) && /code_hash IN \(/.test(stmt.sql)) {
          return { results: stmt.args.map((hash, i) => ({ id: 100 + i, display_number: 10 + i, code_hash: hash })), meta: { changes: 1 } };
        }
        return { results: [], meta: { changes: 1 } };
      });
    },
  };
  db.batches = batches;
  return db;
}

const env = () => ({ DB: null, REGISTRATION_INVITE_SECRET: 's'.repeat(48) });
const auth = { admin: { id: 1, name: 'admin', email: 'admin@example.com', role: 'admin', role_name: '管理员', menus: [], is_admin: true } };
const req = (qs = '') => new Request('http://127.0.0.1/api/admin/registration-invites' + qs);

const BASE = ['registration-invites'];
async function call(db, { method = 'GET', parts = BASE, body = {}, qs = '' } = {}) {
  const e = { ...env(), DB: db };
  const res = await inviteMod.handleRegistrationInvites(e, method, parts, body, auth, req(qs));
  return { status: res.status, json: await res.json().catch(() => ({})) };
}

// ---------------------------------------------------------------- [1]-[5] 列表排序/筛选
const listOf = (db) => {
  const batch = db.batches[db.batches.length - 1] || [];
  // batch = [COUNT..., SELECT...]
  return { count: batch[0], list: batch[1] };
};

{
  const db = makeDb();
  const r = await call(db, { qs: '' });
  const { count, list } = listOf(db);
  check('[1] 默认列表 200', r.status === 200, 'status=' + r.status);
  check('[1] 默认排序是 i.id DESC', /ORDER BY i\.id DESC/.test(list.sql), list.sql.slice(-40));
  check('[1] 默认筛选占位符 1-6 齐全', /\?1 = ''/.test(count.sql) && /\?5 = ''/.test(count.sql) && /\?6 = ''/.test(count.sql));
  check('[1] LIMIT ?7 OFFSET ?8', /LIMIT \?7 OFFSET \?8/.test(list.sql));
  check('[1] 默认 six 个筛选参数 + size/offset', list.args.length === 8, 'args=' + list.args.length);
  check('[1] 默认 sort/dir/status 回显', r.json.sort === '' && r.json.dir === 'desc' && r.json.status === '' && r.json.source === '' && r.json.bind === '');
  check('[1] 每页 20 条', r.json.page_size === 20 && list.args[6] === 20 && list.args[7] === 0);
}

const SORTS = [
  ['number', 'n.number'],
  ['code', 'i.code_hash'],
  ['source', 'i.wechat_owner'],
  ['email', 'i.email'],
  ['ip', 'i.ip_address'],
  ['note', 'i.note'],
  ['created', 'i.created_at'],
  ['used', 'i.used_at'],
];
for (const [key, column] of SORTS) {
  for (const dir of ['asc', 'desc']) {
    const db = makeDb();
    const r = await call(db, { qs: `?sort=${key}&dir=${dir}` });
    const sql = listOf(db).list.sql;
    const want = `ORDER BY (${column} IS NULL) ASC, ${column} ${dir.toUpperCase()}, i.id DESC`;
    check(`[2] sort=${key} dir=${dir} 落到白名单列`, sql.includes(want), sql.slice(sql.indexOf('ORDER BY')));
    check(`[2] sort=${key} dir=${dir} 请求成功且回显`, r.status === 200 && r.json.sort === key && r.json.dir === dir);
  }
}

{
  const db = makeDb();
  const r = await call(db, { qs: '?sort=status&dir=asc' });
  const sql = listOf(db).list.sql;
  check('[2] 状态排序按「撤销→已用→未用」等级', /ORDER BY \(CASE WHEN i\.revoked_at IS NOT NULL THEN 2 WHEN i\.used_at IS NOT NULL THEN 1 ELSE 0 END IS NULL\) ASC, CASE WHEN i\.revoked_at IS NOT NULL THEN 2 WHEN i\.used_at IS NOT NULL THEN 1 ELSE 0 END ASC/.test(sql));
  check('[2] 状态排序请求 200', r.status === 200, 'status=' + r.status);
}

{
  const db = makeDb();
  const r = await call(db, { qs: '?sort=i.id%3B%20DROP%20TABLE%20users' });
  check('[4] 排序字段注入被拒 400', r.status === 400, 'status=' + r.status + ' ' + (r.json.error || {}).message);
  check('[4] 注入没进 batch', db.batches.length === 0, 'batches=' + db.batches.length);
}
for (const qs of ['?dir=up', '?status=nope', '?source=api', '?bind=email']) {
  const db = makeDb();
  const r = await call(db, { qs });
  check(`[3] 非法参数 ${qs} → 400`, r.status === 400, 'status=' + r.status);
}

{
  const db = makeDb({ total: 42 });
  const r = await call(db, { qs: '?status=ready&source=wechat&bind=bound&sort=created&dir=asc&page=3' });
  const { count, list } = listOf(db);
  check('[5] 三个筛选同时进 bind', list.args[0] === 'ready' && list.args[4] === 'wechat' && list.args[5] === 'bound',
    JSON.stringify(list.args.slice(0, 6)));
  check('[5] 排序与分页占位符没串位', /LIMIT \?7 OFFSET \?8/.test(list.sql) && list.args[6] === 20 && list.args[7] === 40,
    'size=' + list.args[6] + ' offset=' + list.args[7]);
  check('[5] count 查询与列表用同一套筛选参数', count.args.length === 6 && count.args[4] === 'wechat' && count.args[5] === 'bound');
  check('[5] total 透传', r.json.total === 42, String(r.json.total));
  check('[5] 来源筛选 SQL 区分手工/公众号', /i\.wechat_owner IS NULL/.test(count.sql) && /i\.wechat_owner IS NOT NULL/.test(count.sql));
  check('[5] 绑定筛选 SQL 看 email 是否为空', /'bound' AND i\.email IS NOT NULL/.test(count.sql) && /'unbound' AND i\.email IS NULL/.test(count.sql));
}

{
  // POST /search 走同一套解析(body 而不是 query)
  const db = makeDb();
  const r = await call(db, { method: 'POST', parts: BASE.concat('search'), body: { page: 1, status: 'used', q: '', source: 'manual', bind: 'unbound', sort: 'number', dir: 'desc' } });
  const sql = listOf(db).list.sql;
  check('[5] /search 也吃 source/bind/sort', r.status === 200 && sql.includes('(n.number IS NULL) ASC, n.number DESC'),
    'status=' + r.status);
  const searchArgs = listOf(db).list.args.slice(0, 6);
  check('[5] /search 参数顺序一致(status,q,hash,num,source,bind)',
    searchArgs[0] === 'used' && searchArgs[1] === '' && searchArgs[2] === null && searchArgs[3] === null &&
    searchArgs[4] === 'manual' && searchArgs[5] === 'unbound', JSON.stringify(searchArgs));
}

// ---------------------------------------------------------------- [6]-[8] 批量创建
const createArgs = (db) => {
  const batch = db.batches[db.batches.length - 1] || [];
  return batch;
};

{
  const db = makeDb();
  const r = await call(db, { method: 'POST', parts: BASE, body: { count: 3, note: '活动 3 个' } });
  const batch = createArgs(db);
  check('[6] count=3 → 一个 batch 内 2N+1=7 条语句', batch.length === 7, 'statements=' + batch.length);
  check('[6] 前 6 条是 3×(INSERT invites + INSERT short_codes)',
    batch.slice(0, 6).every((s, i) => i % 2 === 0 ? /INSERT INTO registration_invites/.test(s.sql) : /INSERT INTO registration_invite_short_codes/.test(s.sql)));
  check('[6] 最后一条按 hash IN(...) 取编号', /code_hash IN \(\?1,\?2,\?3\)/.test(batch[6].sql), batch[6].sql.slice(-60));
  check('[6] SELECT 的 bind 就是三个码的 hash', batch[6].args.length === 3 && batch[6].args.every((h) => /^[0-9a-f]{64}$/.test(h)));
  check('[6] 响应 201 且 count=3', r.status === 201 && r.json.count === 3, 'status=' + r.status);
  check('[6] 返回 3 个码', Array.isArray(r.json.invites) && r.json.invites.length === 3);
  check('[6] 码都是 6 位且互不相同',
    new Set(r.json.invites.map((it) => it.code)).size === 3 && r.json.invites.every((it) => /^(?=[A-Za-z0-9]*[A-Z])(?=[A-Za-z0-9]*[a-z])(?=[A-Za-z0-9]*[0-9])[A-Za-z0-9]{6}$/.test(it.code)),
    r.json.invites.map((it) => it.code).join(','));
  check('[6] 每个码都带 id/display_number', r.json.invites.every((it) => it.id > 0 && it.display_number > 0));
  check('[6] 备注写进每条 INSERT', batch.filter((s) => /INSERT INTO registration_invites/.test(s.sql)).every((s) => s.args[3] === '活动 3 个'));
  check('[6] 批量创建记一条汇总审计', auditCalls.length === 1 && String(auditCalls[0][4]) === '3 codes',
    auditCalls.length ? String(auditCalls[0][4]) : 'no audit');
}

{
  const db = makeDb();
  const r = await call(db, { method: 'POST', parts: BASE, body: {} });
  const batch = createArgs(db);
  check('[8] 不传 count 走单条(3 条语句)', batch.length === 3, 'statements=' + batch.length);
  check('[8] 单条响应保留 id/display_number/code', r.status === 201 && r.json.count === 1 && r.json.id === 100 &&
    r.json.display_number === 10 && /^[A-Za-z0-9]{6}$/.test(r.json.code), JSON.stringify({ id: r.json.id, n: r.json.display_number }));
  check('[8] 单条审计用数字 id', String(auditCalls[auditCalls.length - 1][4]) === '100', String(auditCalls[auditCalls.length - 1][4]));
}

for (const bad of [0, 21, -1, 2.5, 'abc']) {
  const db = makeDb();
  const r = await call(db, { method: 'POST', parts: BASE, body: { count: bad } });
  check(`[7] count=${JSON.stringify(bad)} → 400`, r.status === 400 && db.batches.length === 0, 'status=' + r.status);
}

{
  const db = makeDb();
  const r = await call(db, { method: 'POST', parts: BASE, body: { count: 5, email: 'a@b.com', ip_address: '1.1.1.1' } });
  check('[7] 批量带邮箱/IP → 400 且不落库', r.status === 400 && db.batches.length === 0,
    'status=' + r.status + ' ' + (r.json.error || {}).message);
  check('[7] 提示明确说了不能预绑定', /预绑定/.test((r.json.error || {}).message || ''), (r.json.error || {}).message);
}

{
  const db = makeDb();
  const r = await call(db, { method: 'POST', parts: BASE, body: { count: 1, email: 'a@b.com', ip_address: '1.1.1.1' } });
  check('[7] count=1 仍允许预绑定', r.status === 201, 'status=' + r.status);
}

// ---------------------------------------------------------------- [9] 前端静态守卫
const ui = readFileSync(join(root, 'src', 'admin-ui.ts'), 'utf8');
check('[9] 新增弹窗有「新增个数」输入(1-20)', /id="invite-edit-count"[^>]*min="1" max="20"/.test(ui));
check('[9] 个数 > 1 时锁掉邮箱/IP', /emailBox\.disabled = batch/.test(ui) && /ipBox\.disabled = batch/.test(ui));
check('[9] 请求体带上 count', /if \(!edit\) body\.count = count;/.test(ui));
check('[9] 批量结果用等宽清单 + 复制全部', /class="reg-codes-out"/.test(ui) && /id="invite-created-copy-all"/.test(ui) && /复制全部/.test(ui));
check('[9] 表头可点排序(th-sort + data-inv-sort)', /class="th-sort/.test(ui) && /data-inv-sort/.test(ui));
check('[9] 未排序列有 ⇅ 提示(能看出可点)', /th-sort-mark" aria-hidden="true">⇅<\/span>/.test(ui));
check('[9] 点同列翻方向、换列回第 1 页', /btn\.dataset\.invSort/.test(ui) &&
  /if \(sort === key\) dir = dir === 'asc' \? 'desc' : 'asc';/.test(ui) && /page = 1;\s*\n\s*void load\(\);/.test(ui));
check('[9] 当前排序列带 aria-sort', /aria-sort="' \+ \(dir === 'asc'/.test(ui));
check('[9] 十条数据列都挂了排序表头', /sortTh\('number', '编号'\)/.test(ui) && /sortTh\('used', '使用时间'\)/.test(ui) && /sortTh\('code', '邀请码'\)/.test(ui));
check('[9] 排序默认「时间/编号 新的在前」', /key === 'created' \|\| key === 'used' \|\| key === 'number'/.test(ui));
check('[9] 筛选多了来源与绑定两个下拉', /id="reg-invite-filter-source"/.test(ui) && /id="reg-invite-filter-bind"/.test(ui) && /value="wechat"/.test(ui) && /value="unbound"/.test(ui));
check('[9] 有重置按钮并清空排序', /id="reg-invite-reset"/.test(ui) && /const resetFilters = \(\) => \{/.test(ui));
check('[9] 列表请求带上 sort/dir/source/bind', /page: String\(page\), status, source, bind, sort, dir,/.test(ui) &&
  /JSON\.stringify\(\{ page, status, q, source, bind, sort, dir \}\)/.test(ui));
check('[9] 表格列数仍与 colspan=11 对齐', /colspan="11">没有符合条件的邀请码/.test(ui));

// ---------------------------------------------------------------- [10] 主 schema 覆盖
// 全新环境只跑 schema/schema.sql, 少一张表就是「新增邀请码 503」(2026-12-11 线上踩过)。
const schemaSql = readFileSync(join(root, 'schema', 'schema.sql'), 'utf8');
for (const table of ['registration_invites', 'registration_invite_short_codes',
  'registration_invite_attempts', 'registration_invite_deletions', 'registration_invite_numbers']) {
  check(`[10] schema.sql 建表 ${table}`, new RegExp('CREATE TABLE IF NOT EXISTS ' + table + '\\b').test(schemaSql));
}
for (const trigger of ['trg_registration_invite_key_stability', 'trg_registration_invite_assign_number',
  'trg_registration_invite_release_number']) {
  check(`[10] schema.sql 建触发器 ${trigger}`, new RegExp('CREATE TRIGGER IF NOT EXISTS ' + trigger + '\\b').test(schemaSql));
}
check('[10] schema.sql 有编号初始化(仅空表时执行)',
  /INSERT INTO registration_invite_numbers \(number, invite_id\)/.test(schemaSql) &&
  /WHERE NOT EXISTS \(SELECT 1 FROM registration_invite_numbers\)/.test(schemaSql));
check('[10] schema.sql 有那条「活跃绑定」唯一索引',
  /idx_registration_invites_email_live/.test(schemaSql) && /idx_registration_invites_ip_live/.test(schemaSql));
check('[10] schema.sql 里邀请码段在文件末尾(不与前面的视图混排)',
  schemaSql.indexOf('CREATE TABLE IF NOT EXISTS registration_invite_numbers') > schemaSql.indexOf('CREATE VIEW'));

// ---------------------------------------------------------------- [11] 旧码彻底下线
// 老板 2026-12-11 明确: 已经是新版, 不要旧数据 —— 旧长码(S2A-…)与「旧码尾 8 位」搜索全部删除。
const inviteSrc = source;
const uiSrc = readFileSync(join(root, 'src', 'admin-ui.ts'), 'utf8');
const homeSrc = readFileSync(join(root, 'src', 'home-auth.ts'), 'utf8');
check('[11] 后端不再有长码常量/推导函数',
  !/LEGACY_CODE_RE/.test(inviteSrc) && !/legacyWechatCode/.test(inviteSrc) &&
  !/S2A-/.test(inviteSrc.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')),
  'remaining=' + (inviteSrc.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').match(/S2A-/g) || []).length);
check('[11] normalizeInviteCode 只认 6 位短码',
  /const code = raw\.trim\(\);\s*\n\s*\/\/ 只认 6 位短码[\s\S]{0,80}return SHORT_CODE_RE\.test\(code\) \? code : null;/.test(inviteSrc));
check('[11] lookupHash 只算短码(不再 digest 长码)',
  /function lookupHash\(code: string, key: string \| null\): string \| null \{\s*\n\s*return key \? shortHash\(key, code\) : null;/.test(inviteSrc));
check('[11] 列表/搜索不再读 code_hint 列',
  !/i\.code_hint/.test(inviteSrc) && !/length\(\?2\) = 8/.test(inviteSrc));
check('[11] 搜索提示不再提旧码尾',
  /请输入邀请码编号或完整邀请码。/.test(inviteSrc) && !/旧码尾/.test(inviteSrc));
check('[11] 前端邀请码列表不再显示旧码尾/提旧码',
  !/code_hint/.test(uiSrc) && !/旧码/.test(uiSrc) && !/S2A-/.test(uiSrc), (uiSrc.match(/旧码/g) || []).length + ' 处旧码');
check('[11] 注册表单只收 6 位邀请码(控制台 + 首页)',
  !/S2A-/.test(homeSrc) && /请输入 6 位邀请码（区分大小写）。/.test(uiSrc) && /请输入 6 位邀请码（区分大小写）。/.test(homeSrc));
check('[11] 搜索框提示改成编号/完整邀请码', /placeholder="邀请码编号或完整邀请码"/.test(uiSrc));

{
  const db = makeDb();
  const r = await call(db, { method: 'POST', parts: BASE.concat('search'), body: { q: 'aB3cD7', page: 1 } });
  check('[11] 按完整 6 位码搜索会算 HMAC 并比对 hash',
    r.status === 200 && /^[0-9a-f]{64}$/.test(String(listOf(db).list.args[2])), String(listOf(db).list.args[2]).slice(0, 12));
  const dbOld = makeDb();
  const rOld = await call(dbOld, { method: 'POST', parts: BASE.concat('search'), body: { q: 'ABCD1234', page: 1 } });
  check('[11] 旧码尾 8 位搜索已被拒(400)', rOld.status === 400 && dbOld.batches.length === 0, 'status=' + rOld.status);
  const dbNum = makeDb();
  const rNum = await call(dbNum, { method: 'GET', parts: BASE, qs: '?q=3' });
  check('[11] 按编号搜索仍可用', rNum.status === 200 && listOf(dbNum).list.args[3] === 3, 'args=' + JSON.stringify(listOf(dbNum).list.args.slice(0, 4)));
}

console.log(`\n=== 结果: ${fail === 0 ? '全部通过' : fail + ' 项失败'} ===`);
process.exit(fail === 0 ? 0 : 1);
