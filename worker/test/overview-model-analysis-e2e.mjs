#!/usr/bin/env node
/**
 * 数据看板「模型数据分析」后端聚合 E2E (2026-12-09)。
 *
 * 为什么要真跑:
 *   /api/admin/overview 的聚合用了 CTE + 窗口函数 + 命名参数 (?1..?4),
 *   这里一旦有问题 D1 只会回 "Wrong number of parameter bindings" 或直接 500,
 *   静态检查一条都抓不到, 只有发请求才知道。
 *
 * 覆盖:
 *   [1] 返回 model_analysis.by_day_model, 按**请求模型**分组
 *   [2] 窗口是近 30 天(北京时间), 31 天前的不算
 *   [3] 北京时间凌晨(=UTC 前一天)的记录仍算当天, 不被粗筛漏掉
 *   [4] 非管理员只看自己(另一个用户的日志不能出现)
 *   [5] 没有请求模型名的旧日志归 null(前端显示「其他模型」), 不被丢掉
 *
 * 用法: ADMIN_PASS=localtest123 node tools/run-e2e.mjs 8793 test/overview-model-analysis-e2e.mjs
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { writeFileSync, rmSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const execFileP = promisify(execFile);
const BASE = process.env.BASE_URL || 'http://127.0.0.1:8793';
const pass = process.env.ADMIN_PASS || 'localtest123';

let fail = 0;
const check = (name, cond, extra = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  [' + extra + ']' : ''}`);
  if (!cond) fail++;
};

const d1Dir = mkdtempSync(join(tmpdir(), 'd1ov-'));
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
    const start = text.indexOf('[');
    const end = text.lastIndexOf(']');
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

/** 北京时间某天 hh:mm 的 UTC ISO */
function bjIso(offsetDays, hh, mm = 0) {
  const t = new Date(Date.now() + 8 * 3600 * 1000 + offsetDays * 86400 * 1000);
  t.setUTCHours(hh - 8, mm, 0, 0);
  return t.toISOString();
}
function bjDay(offsetDays) {
  return new Date(Date.now() + 8 * 3600 * 1000 + offsetDays * 86400 * 1000).toISOString().slice(0, 10);
}
/** 取「北京某天 00:30」, 若此刻还没到就退到前一天 —— 保证永远是过去时刻 */
function bjEarlyMorning() {
  const at = bjIso(0, 0, 30);
  return Date.parse(at) < Date.now() - 60000 ? at : bjIso(-1, 0, 30);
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

const admin = await login('admin', pass);
check('管理员登录', admin.status === 200, 'status=' + admin.status);
if (!admin.cookie) process.exit(1);
const H = { 'content-type': 'application/json', cookie: admin.cookie };

const me = await (await fetch(`${BASE}/api/admin/me`, { headers: H })).json();
const meId = Number(me?.id ?? 0);
check('拿到管理员 id', meId > 0, 'id=' + meId);

// ---- 造数: 三个模型, 含 30 天边界外的、凌晨的、没请求名的 ----
// 注意: requests 由 COUNT(*) 得出, 一条日志 = 一次请求, 这里不再额外插"次数"列。
const TAG = 'ov' + Date.now().toString(36);
const A = `${TAG}-alpha`, B = `${TAG}-beta`, EARLY_MODEL = `${TAG}-early`;
const EARLY = bjEarlyMorning();
/** 这条凌晨记录应归属的**北京日期** —— 用 UTC 切天会落到前一天, 断言就靠它 */
const EARLY_DAY = new Date(Date.parse(EARLY) + 8 * 3600 * 1000).toISOString().slice(0, 10);
const rows = [
  // 今天, 同模型两条(用于验证同天同模型合并)
  [`${TAG}-1`, A, A, 5000000, bjIso(0, 9)],
  [`${TAG}-2`, A, A, 3000000, bjIso(0, 9, 30)],
  // 昨天
  [`${TAG}-3`, B, B, 1000000, bjIso(-1, 9)],
  // 北京时间凌晨 = UTC 前一天下午 —— 粗筛只按日期串会漏, 这里必须算进北京那天
  [`${TAG}-4`, EARLY_MODEL, EARLY_MODEL, 2000000, EARLY],
  // 恰好第 30 天(窗口首日)
  [`${TAG}-5`, B, B, 4000000, bjIso(-29, 12)],
  // 窗口外(第 31 天) —— 不能出现
  [`${TAG}-6`, A, A, 99000000, bjIso(-30, 12)],
  // 没有请求模型名的旧日志
  [`${TAG}-7`, A, '', 1000000, bjIso(0, 9, 45)],
];
const overview = async (cookie) => {
  const r = await fetch(`${BASE}/api/admin/overview`, { headers: { cookie } });
  return { status: r.status, json: await r.json().catch(() => ({})), text: '' };
};

// 插入前先取一次基线: 空模型名的日志全库可能本来就有, 只能看增量。
const nullCountOf = (json) => (json.model_analysis?.by_day_model || [])
  .filter((r) => r.model === null).reduce((s, r) => s + Number(r.requests), 0);
const baseOv = await overview(admin.cookie);
const nullBefore = nullCountOf(baseOv.json);
check('插入前基线可读', baseOv.status === 200, 'status=' + baseOv.status);

for (const [rid, model, requested, cost, at] of rows) {
  await d1(`INSERT INTO usage_logs (request_id, user_id, api_key_id, model, requested_model, input_tokens, output_tokens, total_cost, actual_cost, created_at)
            VALUES ('${rid}', ${meId}, 1, '${model}', '${requested}', 10, 10, ${cost}, ${cost}, '${at}');`);
}

// ---- [1] 结构 + 按请求模型聚合 ----
const ov = await overview(admin.cookie);
check('GET /overview 200', ov.status === 200, 'status=' + ov.status);
check('没有 D1 绑定错误', !/D1_ERROR|parameter bindings/i.test(JSON.stringify(ov.json)));
const ma = ov.json.model_analysis || {};
const series = ma.by_day_model || [];
check('下发 model_analysis.by_day_model', Array.isArray(series) && series.length > 0, 'rows=' + series.length);
check('带窗口起止日', ma.start_day === bjDay(-29) && ma.end_day === bjDay(0), `${ma.start_day} ~ ${ma.end_day}`);

const mine = series.filter((r) => String(r.model ?? '').startsWith(TAG));
console.log('  ---- 明细(本测试数据) ----');
for (const r of mine) console.log(`  ${r.day}  ${r.model ?? '(null)'}  req=${r.requests}  tokens=${r.tokens}  cost=${r.cost}`);
const sumOf = (model, day) => mine
  .filter((r) => r.model === model && (!day || r.day === day))
  .reduce((s, r) => s + Number(r.requests), 0);

check('同天同模型合并为一行(alpha 2 条 -> req=2)', sumOf(A) === 2, 'alpha=' + sumOf(A));
check('跨天分开统计(beta 昨天 + 第 30 天各 1 条)', sumOf(B) === 2 && mine.filter((r) => r.model === B).length === 2,
  'beta=' + sumOf(B));
check('金额按模型累加(alpha 0.05+0.03=0.08)', Math.abs(
  mine.filter((r) => r.model === A).reduce((s, r) => s + Number(r.cost), 0) - 0.08) < 1e-9);

// ---- [2] 30 天窗口 ----
check('31 天前的记录不计入(没有 99 次那条)',
  mine.every((r) => r.day >= bjDay(-29)), mine.map((r) => r.day).join(','));
check('窗口首日(第 30 天)保留', sumOf(B, bjDay(-29)) === 1, 'day=' + bjDay(-29));

// ---- [3] 北京时间凌晨 ----
// 这条是 UTC 前一天下午、北京时间当天凌晨。按 UTC 切天会落到前一天, 按北京切天才对。
const earlyRows = mine.filter((r) => r.model === EARLY_MODEL);
check('北京凌晨的记录按北京日期归天(不落到前一天)',
  earlyRows.length === 1 && earlyRows[0].day === EARLY_DAY && earlyRows[0].requests === 1,
  JSON.stringify(earlyRows) + ' expect day=' + EARLY_DAY);
check('日期按北京时间切天(不是 UTC)', mine.some((r) => r.day === bjDay(0)), mine.map((r) => r.day).join(','));

// ---- [4] 没请求名的日志 ----
// requested_model 为空 -> SQL 里 NULLIF 成 NULL -> 前端「其他模型」分组。
const unknown = nullCountOf(ov.json) - nullBefore;
check('请求模型为空的日志归 null(前端显示「其他模型」)', unknown === 1, 'delta=' + unknown);

// ---- [5] 非管理员只看自己 ----
const email = `ovbiz-${Date.now()}@test.com`;
const roleCode = 'ovr' + Date.now().toString(36);
const mkRole = await fetch(`${BASE}/api/admin/roles`, {
  method: 'POST', headers: H,
  body: JSON.stringify({ code: roleCode, name: roleCode, menus: ['overview'] }),
});
check('创建只带 overview 菜单的角色', mkRole.status === 201 || mkRole.status === 200,
  mkRole.status + ' ' + (await mkRole.clone().text()).slice(0, 120));
const bu = await fetch(`${BASE}/api/admin/users`, {
  method: 'POST', headers: H,
  body: JSON.stringify({ email, password: 'Test12345', role: roleCode }),
});
const bizId = Number((await bu.json().catch(() => ({}))).id ?? 0);
check('创建业务用户', bu.status === 201 && bizId > 0, 'status=' + bu.status);
if (bizId > 0) {
  // 给这个用户塞一条有明显特征的日志, 确认他自己看得到、且看不到管理员的
  await d1(`INSERT INTO usage_logs (request_id, user_id, api_key_id, model, requested_model, total_cost, actual_cost, created_at)
            VALUES ('${TAG}-biz', ${bizId}, 1, '${TAG}-biz', '${TAG}-biz', 7770000, 7770000, '${bjIso(0, 9, 50)}');`);
  const biz = await login(email, 'Test12345');
  check('业务用户登录', biz.status === 200, 'status=' + biz.status);
  const bOv = await overview(biz.cookie);
  check('业务用户 GET /overview 200(有 overview 菜单就放行)', bOv.status === 200, 'status=' + bOv.status);
  const bRows = bOv.json.model_analysis?.by_day_model || [];
  check('业务用户 scope=self', bOv.json.scope === 'self', String(bOv.json.scope));
  check('业务用户看不到管理员的日志', !bRows.some((r) => r.model === A || r.model === B || r.model === EARLY_MODEL),
    bRows.map((r) => r.model).join(','));
  check('业务用户能看到自己的那条', bRows.some((r) => r.model === `${TAG}-biz`), bRows.map((r) => r.model).join(','));
}

// ---- [6] 超管也只看自己(「我的」分组铁律, 2026-12-09 老板要求) ----
// 管理员登录 /overview 不能因为 is_admin 看到全站; 业务用户的特征日志不该出现。
const adminOv = await overview(admin.cookie);
check('超管 GET /overview scope=self', adminOv.json.scope === 'self', String(adminOv.json.scope));
const adminRows = adminOv.json.model_analysis?.by_day_model || [];
check('超管看不到业务用户的日志', !adminRows.some((r) => r.model === `${TAG}-biz`),
  adminRows.map((r) => r.model).filter((m) => m && m.startsWith(TAG)).join(','));
check('超管看得到自己的日志', adminRows.some((r) => r.model === A || r.model === B),
  adminRows.map((r) => r.model).filter((m) => m && m.startsWith(TAG)).join(','));
// 累计请求应只含自己的: 自己 7 条特征日志(A×3 + B×2 + EARLY×1 + null×1), 不含业务那条
check('超管累计请求不含他人请求',
  Number(adminOv.json.counts?.total_requests ?? 0) >= 7 &&
  !adminRows.some((r) => r.model === `${TAG}-biz`), String(adminOv.json.counts?.total_requests));

// ---- 清理 ----
await d1(`DELETE FROM usage_logs WHERE request_id LIKE '${TAG}%';`);
if (bizId > 0) await fetch(`${BASE}/api/admin/users/${bizId}`, { method: 'DELETE', headers: H });
const roleRow = await d1(`SELECT id FROM roles WHERE code = '${roleCode}';`);
if (roleRow[0]) await fetch(`${BASE}/api/admin/roles/${roleRow[0].id}`, { method: 'DELETE', headers: H });

rmSync(d1Dir, { recursive: true, force: true });
console.log(fail ? `\n结果: ${fail} 项失败` : '\n结果: 全部通过');
process.exit(fail ? 1 : 0);
