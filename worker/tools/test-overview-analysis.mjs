#!/usr/bin/env node
/**
 * 数据看板「模型数据分析」四页签单测 (2026-12-09 老板需求)。
 *
 * 为什么单独一个文件:
 *   四个页签全是纯前端计算(按天×模型聚合 → 分布/趋势/占比/排行), 没有独立接口可打。
 *   用截图核对只能看"有没有画出来", 看不出数值是否错位、长尾有没有漏算、空态会不会炸。
 *   这里直接执行真实前端函数, 对输出做结构 + 数值断言, 不启浏览器。
 *
 * 覆盖:
 *   [1] 四个页签都在, 默认消耗分布(aria-selected / tabindex)
 *   [2] 消耗分布: 按天堆叠, 悬停值=当天该模型金额, 合计只算一次
 *   [3] 消耗趋势: 每天一个点, 缺数据补 0(不塌成折线缺口)
 *   [4] 调用次数分布: 占比合计 100%, 每项有次数与百分比
 *   [5] 调用次数排行: 按次数降序, Top 20
 *   [6] 长尾与空值: 超出 7 个模型并入「其他模型」, 合计仍等于总量
 *   [7] 空数据: 给空态, 不抛异常
 *   [8] 模型名一律转义(防注入), 金额刻度用紧凑格式
 *
 * 用法: node tools/test-overview-analysis.mjs   (退出码 0 = 通过)
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';

const here = dirname(fileURLToPath(import.meta.url));
const source = readFileSync(resolve(here, '../src/admin-ui.ts'), 'utf8');
const expr = source.match(/const ADMIN_HTML\s*=\s*(`[\s\S]*?`);/);
if (!expr) { console.error('✗ 找不到 ADMIN_HTML 定义'); process.exit(1); }
const html = (0, eval)(expr[1]);
const inline = html.slice(html.indexOf('<script>') + 8, html.lastIndexOf('</script>'));

function slice(from, to) {
  const i = inline.indexOf(from);
  const j = inline.indexOf(to, i + 1);
  if (i === -1 || j === -1) {
    console.error('✗ 切片失败: ' + from + ' -> ' + to);
    process.exit(1);
  }
  return inline.slice(i, j);
}

// 只抠分析相关的纯函数; 不碰 PAGES.overview(它要取数、要 DOM)
const src =
  slice('const OVERVIEW_TABS =', 'function overviewAnalysisHTML') +
  '\n' + slice('function overviewAnalysisHTML', '// ======================= 运营看板');

let pass = 0;
let fail = 0;
function check(name, cond, detail = '') {
  if (cond) { pass++; console.log('  PASS  ' + name); }
  else { fail++; console.log('  FAIL  ' + name + (detail ? ' -> ' + detail : '')); }
}

/** 真实实现里的 esc: 前端对模型名必须转义, 这里给等价版本 */
const esc = (s) => String(s == null ? '' : s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const fmtNum = (v) => Number(v || 0).toLocaleString('en-US');
const fmtMoney = (v) => '$' + Number(v || 0).toFixed(4);
const fmtMoney2 = (v) => '$' + Number(v || 0).toFixed(2);

const ctx = { esc, fmtNum, fmtMoney, fmtMoney2, Math, Number, String, Array, Map, Date, JSON };
runInNewContext(src + '\nthis.API = { OVERVIEW_TABS, overviewAnalysisHTML, overviewAnalysisView, overviewSeries, overviewModelLabel };', ctx);
const { OVERVIEW_TABS, overviewAnalysisHTML, overviewAnalysisView, overviewSeries, overviewModelLabel } = ctx.API;

// ---- 桩数据: 9 天 / 2 个模型 + 一天没数据 ----
const source9 = {
  start_day: '2026-12-01',
  end_day: '2026-12-09',
  by_day_model: [
    { day: '2026-12-02', model: 'gpt-6.2-sol', requests: 96, tokens: 52000, cost: 32.5 },
    { day: '2026-12-02', model: 'gpt-6.2-astra', requests: 4, tokens: 2100, cost: 0.6 },
    { day: '2026-12-03', model: 'gpt-6.2-sol', requests: 214, tokens: 131000, cost: 88.2 },
    { day: '2026-12-04', model: 'gpt-6.2-sol', requests: 296, tokens: 186000, cost: 121.7 },
    { day: '2026-12-07', model: 'gpt-6.2-sol', requests: 172, tokens: 102000, cost: 70.9 },
    { day: '2026-12-08', model: 'gpt-6.2-sol', requests: 92, tokens: 48000, cost: 9.8 },
    { day: '2026-12-08', model: 'gpt-6.2-astra', requests: 118, tokens: 61000, cost: 11.4 },
    { day: '2026-12-09', model: 'gpt-6.2-sol', requests: 84, tokens: 39000, cost: 5.9 },
    { day: '2026-12-09', model: 'gpt-6.2-astra', requests: 54, tokens: 27000, cost: 1.4 },
  ],
};
const sumCost = source9.by_day_model.reduce((s, r) => s + r.cost, 0);
const sumReq = source9.by_day_model.reduce((s, r) => s + r.requests, 0);

console.log('\n=== 数据看板 · 模型数据分析 ===\n');

// ---------- [1] 四个页签 / 默认消耗分布 ----------
console.log('[1] 页签结构');
{
  const out = overviewAnalysisHTML(source9);
  check('面板标题是「模型数据分析」', out.includes('模型数据分析'));
  check('四个页签齐全', OVERVIEW_TABS.map((t) => t[1]).join(',') === '消耗分布,消耗趋势,调用次数分布,调用次数排行',
    OVERVIEW_TABS.map((t) => t[1]).join(','));
  check('默认第一个页签是消耗分布', OVERVIEW_TABS[0][0] === 'cost' && OVERVIEW_TABS[0][1] === '消耗分布');
  check('四个页签都渲染成按钮', (out.match(/data-ov-tab="/g) || []).length === 4,
    String((out.match(/data-ov-tab="/g) || []).length));
  check('只有默认页签是 active / aria-selected=true',
    (out.match(/page-tab active/g) || []).length === 1 &&
    (out.match(/aria-selected="true"/g) || []).length === 1);
  check('非选中页签 tabindex=-1(键盘只有一站)', (out.match(/tabindex="-1"/g) || []).length === 3);
  check('role=tablist + role=tabpanel 齐全', out.includes('role="tablist"') && out.includes('role="tabpanel"'));
  check('默认渲染的是消耗分布, 不是空态', out.includes('模型消耗分布') && out.includes('<svg'));
}

// ---------- [2] 消耗分布 ----------
console.log('\n[2] 消耗分布 (按天堆叠)');
{
  const out = overviewAnalysisView(source9, 'cost');
  check('标题「模型消耗分布」', out.includes('模型消耗分布'));
  check('合计 = 各天各模型之和(只算一次)',
    out.includes('总计：' + fmtMoney2(sumCost)), out.match(/总计：[^<]*/)?.[0]);
  check('横轴按北京时间逐日, 含没有调用的 12-06', out.includes('12-06'));
  check('9 天 9 个日期标签全显示', ['12-01', '12-02', '12-03', '12-04', '12-05', '12-06', '12-07', '12-08', '12-09']
    .every((d) => out.includes('>' + d + '<')));
  check('两个系列都有图例', out.includes('gpt-6.2-sol') && out.includes('gpt-6.2-astra'));
  check('柱子数 = 有值的天×模型数(9 条数据)', (out.match(/<rect /g) || []).length === 9,
    String((out.match(/<rect /g) || []).length));
  check('柱子的悬停提示带日期+模型+金额', out.includes('12-04 · gpt-6.2-sol · $121.7000'));
  check('金额刻度紧凑(不带 4 位小数)', !/\$1\.0000|\$50\.0000/.test(out), out.match(/\$[\d,.]+<\/text>/g)?.slice(0, 4).join(' '));
}

// ---------- [3] 消耗趋势 ----------
console.log('\n[3] 消耗趋势');
{
  const out = overviewAnalysisView(source9, 'trend');
  check('标题「模型消耗趋势」', out.includes('模型消耗趋势'));
  check('合计是调用次数(次), 不是金额', out.includes('总计：' + fmtNum(sumReq) + ' 次'), out.match(/总计：[^<]*/)?.[0]);
  check('两个模型各一条折线', (out.match(/<polyline /g) || []).length === 2,
    String((out.match(/<polyline /g) || []).length));
  check('每个非零点都画了圆点(9 个)', (out.match(/<circle /g) || []).length === 9,
    String((out.match(/<circle /g) || []).length));
  check('趋势页没有柱状图', (out.match(/<rect /g) || []).length === 0);
}

// ---------- [4] 调用次数分布 ----------
console.log('\n[4] 调用次数分布');
{
  const out = overviewAnalysisView(source9, 'share');
  check('标题「模型调用次数占比」', out.includes('模型调用次数占比'));
  check('环形两个扇区', (out.match(/stroke-dasharray/g) || []).length === 2,
    String((out.match(/stroke-dasharray/g) || []).length));
  check('中心显示总次数', out.includes('>' + fmtNum(sumReq) + '<'));
  const pcts = [...out.matchAll(/([\d.]+)%<\/span>/g)].map((m) => Number(m[1]));
  check('百分比合计约 100%', pcts.length === 2 && Math.abs(pcts.reduce((a, b) => a + b, 0) - 100) < 0.2,
    JSON.stringify(pcts));
  check('同时给出次数(不只给百分比)', out.includes(fmtNum(954)) && out.includes(fmtNum(176)),
    out.match(/<b>[\d,]+<\/b>/g)?.join(' '));
}

// ---------- [5] 调用次数排行 ----------
console.log('\n[5] 调用次数排行');
{
  const out = overviewAnalysisView(source9, 'rank');
  check('标题「模型调用次数排行」', out.includes('模型调用次数排行'));
  check('每个模型一根柱', (out.match(/<rect /g) || []).length === 2);
  const sol = sumReq - 176, astra = 176;
  check('按次数降序(sol 在前)', out.indexOf('gpt-6.2-sol') < out.indexOf('gpt-6.2-astra'));
  check('悬停值是该模型的合计次数',
    out.includes(fmtNum(sol) + ' 次') && out.includes(fmtNum(astra) + ' 次'), sol + '/' + astra);
}

// ---------- [6] 长尾合并 ----------
console.log('\n[6] 长尾与空值');
{
  const many = { start_day: '2026-12-09', end_day: '2026-12-09', by_day_model: [] };
  for (let i = 0; i < 12; i++) {
    many.by_day_model.push({ day: '2026-12-09', model: 'm' + i, requests: 100 - i, tokens: 1, cost: 10 - i / 2 });
  }
  many.by_day_model.push({ day: '2026-12-09', model: null, requests: 7, tokens: 1, cost: 0.5 });
  const cost = overviewSeries(many, 'cost', 7);
  check('消耗分布最多 7 个系列 + 其他', cost.series.length === 8, String(cost.series.length));
  check('最后一项是「其他模型」', cost.series[7].name === null && overviewModelLabel(null) === '其他模型');
  const total = many.by_day_model.reduce((s, r) => s + r.cost, 0);
  check('合并后合计仍等于全部(长尾没丢)', Math.abs(cost.total - total) < 1e-9, cost.total + ' vs ' + total);
  const rank = overviewSeries(many, 'requests', 20);
  check('排行显示全部命名模型 + 未记录模型(合计不缺口)', rank.series.length === 13 &&
    rank.series[12].name === null && overviewModelLabel(rank.series[12].name) === '其他模型',
    String(rank.series.length));
  const rankTotal = many.by_day_model.reduce((s, r) => s + r.requests, 0);
  check('排行合计 = 全部调用次数', Math.abs(rank.total - rankTotal) < 1e-9, rank.total + ' vs ' + rankTotal);
  check('排行按次数降序', rank.series.every((s, i) => i === 0 || rank.series[i - 1].sum >= s.sum));
}

// ---------- [7] 空数据 ----------
console.log('\n[7] 空数据不炸');
{
  const empty = { start_day: '2026-12-09', end_day: '2026-12-09', by_day_model: [] };
  let ok = true;
  let out = '';
  try {
    for (const t of OVERVIEW_TABS) out += overviewAnalysisView(empty, t[0]);
    out += overviewAnalysisHTML(empty) + overviewAnalysisView({}, 'cost') + overviewAnalysisView(null, 'rank');
  } catch (e) { ok = false; out = String(e && e.message); }
  check('四个页签对空数据都不抛异常', ok, out.slice(0, 120));
  check('空态给出文案而不是空图', out.includes('近 30 天暂无消耗记录') && out.includes('近 30 天暂无调用记录'));
  check('空态不渲染 SVG 坐标轴', !out.includes('<polyline') && !out.includes('stroke-dasharray'));
}

// ---------- [8] 转义与刻度 ----------
console.log('\n[8] 转义与坐标轴');
{
  const evil = { start_day: '2026-12-09', end_day: '2026-12-09',
    by_day_model: [{ day: '2026-12-09', model: '<img src=x onerror=alert(1)>', requests: 5, tokens: 1, cost: 1.5 }] };
  const out = overviewAnalysisView(evil, 'rank') + overviewAnalysisView(evil, 'share') + overviewAnalysisView(evil, 'cost');
  check('模型名被 esc 转义(不出裸标签)', !out.includes('<img src=x') && out.includes('&lt;img src=x'));
  const big = { start_day: '2026-12-09', end_day: '2026-12-09',
    by_day_model: [{ day: '2026-12-09', model: 'a', requests: 1, tokens: 1, cost: 1234.56 }] };
  const axes = [...overviewAnalysisView(big, 'cost').matchAll(/\$[\d,.]+(?=<\/text>)/g)].map((m) => m[0]);
  check('大额刻度是整数美元(如 $1,250), 不是 $1250.0000', axes.some((a) => a === '$1,250') && !axes.some((a) => /\.\d{4}/.test(a)),
    axes.join(' '));
  check('刻度至少 4 档(有中间参考线)', axes.length >= 5, String(axes.length));
}

console.log('\n=== 结果: ' + pass + ' passed, ' + fail + ' failed ===\n');
process.exit(fail ? 1 : 0);
