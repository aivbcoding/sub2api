#!/usr/bin/env node
/**
 * 运营看板图表单测 (2026-12-09 老板需求: 用户筛选 + 折线图 + 饼图)。
 *
 * 折线/饼图都是纯前端 SVG 拼装, 没有独立接口。这里直接抠出真实函数执行,
 * 对结构(点数/环数/图例)、数值(占比合计、长尾合并)、空态与转义做断言, 不启浏览器。
 *
 * 覆盖:
 *   [1] 折线图: 每天两个点(请求+消耗), 网格/图例齐全, 日期轴抽样
 *   [2] 折线图: 空数据给空态, 单天不除零, 悬停提示带真值并转义
 *   [3] 饼图: 环数=项数, 百分比合计≈100%, 明细带值与占比
 *   [4] 饼图: 超过 8 项并入「其他」, 合计不变; 零值过滤; 空数据给空态
 *   [5] 转义: 模型名/平台名含 <script> 不会原样进 SVG
 *
 * 用法: node tools/test-board-charts.mjs   (退出码 0 = 通过)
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

const src =
  slice('const OVERVIEW_TABS =', 'function overviewAnalysisHTML') +
  '\n' + slice('function boardLineChart(rows)', '/** 统计卡片 / 两列表格行');

let pass = 0;
let fail = 0;
function check(name, cond, detail = '') {
  if (cond) { pass++; console.log('  PASS  ' + name); }
  else { fail++; console.log('  FAIL  ' + name + (detail ? ' -> ' + detail : '')); }
}

const esc = (s) => String(s == null ? '' : s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const fmtNum = (v) => Number(v || 0).toLocaleString('en-US');
const fmtMoney = (v) => '$' + Number(v || 0).toFixed(4);

const ctx = { esc, fmtNum, fmtMoney, Math, Number, String, Array, Map, Date, JSON };
runInNewContext(src + '\nthis.API = { OV_COLORS, overviewCost, boardLineChart, boardPieChart };', ctx);
const { boardLineChart, boardPieChart } = ctx.API;

// ---- [1] 折线图: 14 天 ----
console.log('\n[1] 折线图: 按天两点 + 网格 + 图例');
{
  const rows = Array.from({ length: 14 }, (_, i) => ({
    day: '2026-12-' + String(i + 1).padStart(2, '0'),
    requests: (i + 1) * 10, cost: (i + 1) * 0.5,
  }));
  const out = boardLineChart(rows);
  check('两条折线(请求+消耗)', (out.match(/<polyline /g) || []).length === 2);
  check('点数 = 天数×2', (out.match(/<circle /g) || []).length === 28,
    String((out.match(/<circle /g) || []).length));
  check('有网格线', (out.match(/<line /g) || []).length >= 5);
  check('图例两项', out.includes('请求数') && out.includes('消耗金额'));
  check('横轴抽样但末点有标签', out.includes('12-14') && out.includes('12-01'));
  check('悬停带真值', out.includes('140 次') && out.includes('$7.0000'));
}

// ---- [2] 折线图: 空/单天/转义 ----
console.log('\n[2] 折线图: 空态 / 单天 / 转义');
{
  check('空数据给空态', boardLineChart([]).includes('没有调用记录'));
  check('null 入参不抛异常', boardLineChart(null).includes('没有调用记录'));
  const one = boardLineChart([{ day: '2026-12-09', requests: 3, cost: 1 }]);
  const xs = Array.from(one.matchAll(/<circle cx="([\d.]+)"/g)).map((m) => Number(m[1]));
  check('单天两个点 x 坐标都是有限数(不除零)', xs.length === 2 && xs.every((v) => Number.isFinite(v)), xs.join(','));
  const evil = boardLineChart([{ day: '<script>x</script>', requests: 1, cost: 1 }]);
  check('日期转义(不原样进 SVG)', !evil.includes('<script>') && evil.includes('&lt;script&gt;'));
}

// ---- [3] 饼图: 占比 ----
console.log('\n[3] 饼图(消耗): 环数 / 百分比 / 明细');
{
  const items = [
    { label: 'openai', value: 60 },
    { label: 'anthropic', value: 30 },
    { label: 'gemini', value: 10 },
  ];
  const out = boardPieChart(items, '消耗');
  check('三个环(不含底环)', (out.match(/stroke-dasharray=/g) || []).length === 3);
  check('明细三项', (out.match(/<li>/g) || []).length === 3);
  check('百分比齐全', out.includes('60.0%') && out.includes('30.0%') && out.includes('10.0%'));
  check('消耗单位用紧凑金额', out.includes('$60') && out.includes('$30'));
  check('有 aria-label', out.includes('aria-label="消耗占比"'));
}

// ---- [4] 饼图: 长尾/零值/空态 ----
console.log('\n[4] 饼图: 长尾合并 / 零值过滤 / 空态');
{
  const items = Array.from({ length: 12 }, (_, i) => ({ label: 'm' + i, value: 12 - i }));
  const out = boardPieChart(items, '调用');
  check('超过 8 项合并为「其他」', out.includes('其他') && (out.match(/stroke-dasharray=/g) || []).length === 9);
  check('合并后百分比仍≈100', (() => {
    const pcts = Array.from(out.matchAll(/(\d+\.\d)%<\/span>/g)).map((m) => Number(m[1]));
    return Math.abs(pcts.reduce((s, v) => s + v, 0) - 100) < 0.5;
  })(), out.match(/[\d.]+%<\/span>/g)?.join(' '));
  const zeros = boardPieChart([{ label: 'a', value: 0 }, { label: 'b', value: 0 }], '调用');
  check('全零给空态', zeros.includes('暂无数据'));
  check('空数组不抛异常', boardPieChart([], '消耗').includes('暂无数据'));
  check('负值与空值过滤', (() => {
    const o = boardPieChart([{ label: 'x', value: -5 }, { label: '', value: 0 }, { label: 'y', value: 4 }], '调用');
    return (o.match(/stroke-dasharray=/g) || []).length === 1 && o.includes('y');
  })());
}

// ---- [5] 转义 ----
console.log('\n[5] 平台/模型名转义');
{
  const out = boardPieChart([{ label: '<img src=x>', value: 5 }], '消耗');
  check('标签转义', !out.includes('<img') && out.includes('&lt;img'));
}

console.log('\n结果: ' + pass + ' passed, ' + fail + ' failed');
if (fail) process.exit(1);
