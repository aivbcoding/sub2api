#!/usr/bin/env node
/**
 * 分组「模型关联」弹窗 —— 按需拉取(切 tab 才拉该平台官方模型) + 合并自定义模型 的单测。
 *
 * 背景: 老板 2026-12-14 要求 —— 重新进入窗口能看到最新官方模型 + 自定义别名合并显示,
 * 不必先去「模型管理」页获取过。随后追加: 「有选择再获取模型, 不要弹窗就全部获取」。
 *
 * 实现口径(真实前端源码):
 *   · 打开弹窗 -> 默认选排序第一个平台 tab, 主动拉**该 tab**的官方模型(不是全部账号),
 *     与别名合并成最终候选, applySelection 重新匹配已选 -> 一次性渲染最终态
 *   · 切到其它平台 tab -> fetchPlatform(platform) -> GET /accounts/:id/models(只读!)
 *     只拉该平台账号; fetchedPlats 记住已拉过的平台, 来回切不重复请求
 *   · 「重新获取当前平台模型」按钮 -> fetchPlatform(当前平台, force=true) 强制重拉
 *   · 拉到的官方模型 + 账号 model_aliases 的键(自定义)
 *     -> buildByPlatform() 按平台合并去重 -> 一个 tab 里同时展示两来源
 *   · GET 绝不写库: 落库只发生在「保存关联」PUT /groups/:id 与别名保存 PUT
 *   · 刷新不动已勾选项(applySelection 重新匹配)
 *
 * 用迷你 DOM 桩驱动 ADMIN_HTML 里抠出的真函数体; 布局由 check-ui/nav-guard 覆盖。
 *
 * 用法: node tools/test-group-models-fetch.mjs  (或 npm run test:gmfetch)
 */
import { readFileSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');

// 1. 抠出 ADMIN_HTML 里浏览器真正执行的 <script>, 再截出 groupModelsForm
const source = readFileSync(join(root, 'src', 'admin-ui.ts'), 'utf8');
const expr = source.match(/const ADMIN_HTML\s*=\s*(`[\s\S]*?`);/);
if (!expr) { console.error('✗ 找不到 ADMIN_HTML 定义'); process.exit(1); }
const html = (0, eval)(expr[1]);
const open = html.indexOf('<script>');
const close = html.lastIndexOf('</script>');
const inline = html.slice(open + '<script>'.length, close);
const fnStart = inline.indexOf('async function groupModelsForm');
const fnEnd = inline.indexOf('function delGroup');
if (fnStart === -1 || fnEnd === -1) { console.error('✗ 找不到 groupModelsForm 函数体'); process.exit(1); }
const fnSrc = inline.slice(fnStart, fnEnd);

// 2. 迷你 DOM —— 只实现 groupModelsForm 用到的最小面
class El {
  constructor(id) {
    this.id = id;
    this._html = '';
    this.textContent = '';
    this.disabled = false;
    this.checked = false;
    this.tagName = 'DIV';
    this.dataset = {};
    this._ev = {};
    this.isConnected = true;
    this.classList = { toggle() {}, add() {}, remove() {}, contains() { return false; } };
  }
  set innerHTML(v) { this._html = String(v); }
  get innerHTML() { return this._html; }
  addEventListener(type, fn) { (this._ev[type] = this._ev[type] || []).push(fn); }
  fire(type, ev) { for (const fn of this._ev[type] || []) fn(ev); }
  insertAdjacentHTML(pos, h) { this._html = pos === 'afterbegin' ? h + this._html : this._html + h; }
  getAttribute() { return null; }
  closest() { return null; }
  querySelectorAll() { return []; }
}

let pass = 0, fail = 0;
const check = (name, cond, detail = '') => {
  if (cond) { pass++; console.log('  PASS  ' + name); }
  else { fail++; console.log('  FAIL  ' + name + (detail ? ' -> ' + detail : '')); }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function runScenario(g, opts = {}) {
  const els = {};
  const getEl = (key) => (els[key] = els[key] || new El(key));
  const doc = {
    querySelector(sel) {
      if (sel === '.modal-body') return getEl('body');
      if (sel === '.modal-foot') return getEl('foot');
      return getEl(sel.startsWith('#') ? sel.slice(1) : sel);
    },
    querySelectorAll() { return []; },
  };
  const $ = (sel) => doc.querySelector(sel);

  const state = { apiCalls: [], toasts: [], groupsReloaded: 0, puts: [], footHtml: '', modalOpts: null };
  const fixtures = {
    '/groups/1/accounts': {
      accounts: [{ id: 1, bound: true }, { id: 2, bound: true }, { id: 3, bound: false }],
    },
    '/accounts': {
      accounts: [
        { id: 1, name: 'acct-openai', platform: 'openai',
          model_index: opts.acct1Index ?? ['gpt-4o', 'gpt-4o-mini'], model_aliases: opts.acct1Alias ?? {} },
        { id: 2, name: 'acct-new', platform: 'newplat',
          model_index: opts.acct2Index ?? [], model_aliases: opts.acct2Alias ?? {} },
        { id: 3, name: 'acct-unbound', platform: 'other', model_index: ['x-model'], model_aliases: {} },
      ],
    },
    '/accounts/1/models': opts.acct1Fetch ?? { ok: true, models: ['gpt-4o', 'gpt-4o-mini'] },
    '/accounts/2/models': opts.acct2Fetch ?? { ok: true, models: ['m-new-a', 'm-new-b'] },
    '/groups/1': { ok: true },
  };
  const api = async (path, requestOpts) => {
    state.apiCalls.push({ path, opts: requestOpts || null });
    if (path === '/groups/1' && requestOpts?.method === 'PUT') state.puts.push(JSON.parse(requestOpts.body));
    const hit = fixtures[path];
    if (!hit) throw new Error('no fixture for ' + path);
    return hit;
  };
  const esc = (v) => String(v);
  const toast = (msg, kind) => state.toasts.push({ msg: String(msg), kind });
  const openModal = (title, bodyHtml, footHtml, opts) => {
    state.footHtml = String(footHtml);
    state.modalOpts = opts;
  };
  const closeModal = () => {};
  const loadingHTML = () => 'loading';
  const PAGES = { groups() { state.groupsReloaded++; } };

  const groupModelsForm = new Function(
    'api', 'esc', 'toast', 'openModal', 'closeModal', 'loadingHTML', 'PAGES', '$', 'document',
    fnSrc + '\nreturn groupModelsForm;',
  )(api, esc, toast, openModal, closeModal, loadingHTML, PAGES, $, doc);

  await groupModelsForm(g);
  return {
    state, els, getEl,
    body: getEl('body'),
    fireClick: (target) => getEl('body').fire('click', { target }),
    fireChange: (target) => getEl('body').fire('change', { target }),
  };
}
const callsOf = (s, path) => s.state.apiCalls.filter((c) => c.path === path).length;

// 切到某平台 tab 的点击桩(closest 只对 [data-gmtab] 命中)
const tabClick = (platform) => ({
  id: '', closest: (sel) => (sel === '[data-gmtab]' ? { getAttribute: () => platform } : null),
});

async function main() {
  console.log('\n=== 分组模型关联 · 打开拉默认 tab + 切 tab 按需拉 + 合并别名 ===\n');

  // ---- [1] 打开只拉默认 tab(newplat), 不动其它账号 ----
  console.log('[1] 打开弹窗默认选第一个 tab 并拉该 tab 官方模型');
  {
    const s = await runScenario({ id: 1, name: 'G1', model_allowlist: ['newplat::m-new-a'] });
    // 排序: newplat < openai, 默认 tab = newplat -> 拉 /accounts/2/models
    check('打开拉默认 tab 的 /accounts/2/models 一次', callsOf(s, '/accounts/2/models') === 1,
      JSON.stringify(s.state.apiCalls.map((c) => c.path)));
    check('打开不拉另一个平台 /accounts/1/models', callsOf(s, '/accounts/1/models') === 0);
    check('未绑定账号始终不拉取', callsOf(s, '/accounts/3/models') === 0);
    const h = s.body.innerHTML;
    check('默认 tab 激活 = newplat', /data-gmtab="newplat" class="page-tab active"/.test(h) ||
      /class="page-tab active" data-gmtab="newplat"/.test(h), h.slice(0, 600));
    check('官方+别名合并后默认 tab 数刷新 newplat (2)', h.includes('newplat (2)'), h.slice(0, 600));
    check('未绑定账号 other 不出现在 tab', !h.includes('other ('));
    check('已选初始化: 官方拉取后关联仍勾着(徽标 1)',
      s.getEl('gm-count').textContent === '1', s.getEl('gm-count').textContent);
    check('获取按钮移到底部 foot', s.state.footHtml.includes('id="gm-fetch"') &&
      s.state.footHtml.includes('重新获取当前平台模型'));
    check('提示写明点 tab 才拉取', h.includes('点平台标签时才拉取') && h.includes('打开窗口不会自动拉取'));
    check('说明区默认折叠(details 无 open)', h.includes('class="gm-help"') && !h.includes('<details class="gm-help" open'));
    check('el-tab 左右滚动箭头存在', h.includes('id="gm-tab-prev"') && h.includes('id="gm-tab-next"'));
    check('弹窗用 gm-body 隔离样式', s.state.modalOpts && s.state.modalOpts.bodyClass === 'gm-body');
  }

  // ---- [2] 切到另一个平台 tab 才拉该平台账号 ----
  console.log('\n[2] 切到 openai tab 才拉 openai 账号');
  {
    const s = await runScenario(
      { id: 1, name: 'G1', model_allowlist: ['openai::gpt-4o'] },
      { acct1Fetch: { ok: true, models: ['gpt-4o', 'gpt-4o-mini', 'gpt-5-new'] } },
    );
    s.fireClick(tabClick('openai'));
    await sleep(20);
    check('切 openai 拉 /accounts/1/models 一次', callsOf(s, '/accounts/1/models') === 1,
      JSON.stringify(s.state.apiCalls.map((c) => c.path)));
    check('默认 tab 已拉过, 不重复拉 /accounts/2/models', callsOf(s, '/accounts/2/models') === 1);
    check('拉到新官方模型后 tab 数刷新 openai (3)', s.body.innerHTML.includes('openai (3)'), s.body.innerHTML.slice(0, 600));
  }

  // ---- [3] 已拉过的平台来回切不重复请求 ----
  console.log('\n[3] 切回已拉取平台不重复请求');
  {
    const s = await runScenario({ id: 1, name: 'G1', model_allowlist: null });
    // 打开已拉默认 newplat 一次
    check('打开已拉默认 tab 一次', callsOf(s, '/accounts/2/models') === 1);
    s.fireClick(tabClick('openai'));
    await sleep(20);
    s.fireClick(tabClick('newplat'));
    await sleep(20);
    check('切回 newplat 不重复拉', callsOf(s, '/accounts/2/models') === 1,
      JSON.stringify(s.state.apiCalls.map((c) => c.path)));
    s.fireClick(tabClick('openai'));
    await sleep(20);
    check('切回 openai 不重复拉', callsOf(s, '/accounts/1/models') === 1);
  }

  // ---- [4] 手动按钮强制重拉当前平台 ----
  console.log('\n[4] 点按钮强制重拉当前平台');
  {
    const s = await runScenario({ id: 1, name: 'G1', model_allowlist: ['openai::gpt-4o'] });
    // 先切 openai 触发首次拉取
    s.fireClick(tabClick('openai'));
    await sleep(20);
    check('首次切 tab 拉一次', callsOf(s, '/accounts/1/models') === 1);
    // 按钮强制重拉
    s.fireClick({ id: 'gm-fetch', closest: () => null });
    await sleep(20);
    check('按钮强制重拉当前平台(再拉一次)', callsOf(s, '/accounts/1/models') === 2,
      JSON.stringify(s.state.apiCalls.map((c) => c.path)));
    check('按钮只拉当前平台, 默认 tab 不被重复拉', callsOf(s, '/accounts/2/models') === 1);
    check('toast 带平台名', s.state.toasts.some((t) => t.msg.includes('openai 平台') && t.msg.includes('获取完成')),
      JSON.stringify(s.state.toasts));
  }

  // ---- [5] 官方模型 + 自定义别名累加合并到同一个 tab ----
  console.log('\n[5] 同 tab 两来源累加');
  {
    const s = await runScenario(
      { id: 1, name: 'G1', model_allowlist: null },
      {
        acct1Index: ['gpt-4o'],
        acct1Alias: { 'my-gpt': 'gpt-4o', 'team-gpt': 'gpt-4o' },
        acct1Fetch: { ok: true, models: ['gpt-4o', 'gpt-5-new'] },
        acct2Fetch: { ok: false, models: [] },
      },
    );
    // 打开时只显示库里: openai = 官方1 + 自定义2 = 3
    check('打开时 openai (3) 尚未拉上游', s.body.innerHTML.includes('openai (3)'), s.body.innerHTML.slice(0, 600));
    s.fireClick(tabClick('openai'));
    await sleep(20);
    // 切 tab 拉取后: 官方2(gpt-4o,gpt-5-new) + 自定义2 = 4
    check('切 tab 拉取后 openai = 官方2+自定义2 = 4', s.body.innerHTML.includes('openai (4)'), s.body.innerHTML.slice(0, 600));
    const h = s.getEl('gm-panel').innerHTML;
    check('自定义别名 my-gpt 出现在候选', h.includes('openai::my-gpt'), h.slice(0, 600));
    check('新拉的官方模型 gpt-5-new 出现在候选', h.includes('openai::gpt-5-new'), h.slice(0, 600));
  }

  // ---- [6] 上游拉不到: 自定义别名仍在, 不炸 ----
  console.log('\n[6] 上游未实现 /v1/models, 保留自定义模型');
  {
    const s = await runScenario(
      { id: 1, name: 'G1', model_allowlist: ['newplat::custom-m'] },
      { acct2Fetch: { ok: false, models: [], message: '该上游未实现 GET /v1/models' }, acct2Alias: { 'custom-m': 'remote-m' } },
    );
    check('自定义别名仍进候选 newplat (1)', s.body.innerHTML.includes('newplat (1)'), s.body.innerHTML.slice(0, 600));
    check('原有关联仍勾着(徽标 1)', s.getEl('gm-count').textContent === '1', s.getEl('gm-count').textContent);
    s.fireClick(tabClick('newplat'));
    await sleep(20);
    check('拉取失败不中断, 提示保留自定义模型', s.state.toasts.some((t) => t.msg.includes('已保留手填的自定义模型')),
      JSON.stringify(s.state.toasts));
    check('失败后徽标仍 = 1', s.getEl('gm-count').textContent === '1', s.getEl('gm-count').textContent);
  }

  // ---- [7] 拉取 rebuilt 候选后手动勾选的项不能丢 ----
  console.log('\n[7] 切 tab 拉取后保留勾选');
  {
    const s = await runScenario({ id: 1, name: 'G1', model_allowlist: ['openai::gpt-4o'] });
    s.fireChange({
      tagName: 'INPUT', id: '', checked: true, value: 'openai::gpt-4o-mini',
      dataset: { kind: 'cand' }, classList: { contains: (c) => c === 'gm-item' },
    });
    check('勾选后徽标 = 2', s.getEl('gm-count').textContent === '2', s.getEl('gm-count').textContent);
    s.fireClick(tabClick('openai'));
    await sleep(20);
    check('拉取重建后仍 = 2', s.getEl('gm-count').textContent === '2', s.getEl('gm-count').textContent);
  }

  // ---- [8] 保存路径未被破坏 ----
  console.log('\n[8] 保存仍走 PUT /groups/:id');
  {
    const s = await runScenario({ id: 1, name: 'G1', model_allowlist: ['openai::gpt-4o'] });
    s.getEl('m-save').fire('click', {});
    await sleep(20);
    check('发出 PUT /groups/1', s.state.puts.length === 1, JSON.stringify(s.state.puts));
    check('model_allowlist 带平台::模型', Array.isArray(s.state.puts[0]?.model_allowlist) &&
      s.state.puts[0].model_allowlist.includes('openai::gpt-4o'), JSON.stringify(s.state.puts[0]));
  }

  // ---- [10] 已选初始化: 库里没有、只有官方拉取才出现的模型也要勾上 ----
  console.log('\n[10] 默认 tab 官方拉取后初始化已选');
  {
    // acct2(newplat) 库里 model_index 为空, 但官方拉取返回 m-new-a/m-new-b;
    // 保存的关联 newplat::m-new-a 初次 applySelection 会进 orphanSel,
    // 默认 tab 拉取重建候选后应被重新匹配为已选(徽标 1)。
    const s = await runScenario(
      { id: 1, name: 'G1', model_allowlist: ['newplat::m-new-a'] },
      {
        acct2Index: [],
        acct2Fetch: { ok: true, models: ['m-new-a', 'm-new-b'] },
      },
    );
    check('默认 tab 官方拉取一次', callsOf(s, '/accounts/2/models') === 1);
    check('库里没有的已选模型在官方拉取后被初始化勾上(徽标 1)',
      s.getEl('gm-count').textContent === '1', s.getEl('gm-count').textContent);
    check('候选含官方拉取的 m-new-a', s.getEl('gm-panel').innerHTML.includes('newplat::m-new-a'));
  }

  // ---- [11] 布局守卫: 不用 scrollIntoView(会滚动 window 顶飞弹窗), 换档重置 scrollTop ----
  console.log('\n[11] 列表布局守卫');
  {
    check('activateTab 不用 scrollIntoView',
      !/scrollIntoView\s*\(/.test(fnSrc), '出现 scrollIntoView');
    check('标签条用 scrollLeft 横向滚动', /strip\.scrollLeft\s*=/.test(fnSrc));
    check('renderPanel 换档时重置 panel.scrollTop', /panel\.scrollTop\s*=\s*0/.test(fnSrc));
    check('候选面板是唯一纵向滚动区',
      /\.gm-panel\s*\{[^}]*min-height:\s*0[^}]*overflow-y:\s*auto/.test(html));
    check('弹窗 body 不滚(overflow:hidden)',
      /\.modal\.wide \.modal-body\.gm-body\s*\{[^}]*overflow:\s*hidden/.test(html));
  }

  // ---- [9] 只拉不写: GET 不落库, 写只在别名保存 ----
  console.log('\n[9] GET /accounts/:id/models 只读');
  {
    const apiSrc = readFileSync(join(root, 'src', 'admin-api.ts'), 'utf8');
    const a = apiSrc.indexOf('async function fetchAccountModels');
    const b = apiSrc.indexOf('\nasync function ', a + 20);
    const fn = apiSrc.slice(a, b > 0 ? b : undefined);
    check('后端 GET 模型列表不写 model_index', fn.length > 200 && !/persistModelIndex/.test(fn), 'len=' + fn.length);
    check('后端 GET 模型列表不记审计', !/auditLog\(/.test(fn));
    check('后端 GET 响应标记 read_only', /read_only: true/.test(fn));
    check('别名保存仍是唯一的写路径(PUT model_aliases)',
      /method: 'PUT',\s*body: JSON\.stringify\(\{ model_aliases: merged \}\)/.test(inline));
  }

  console.log(`\n=== 结果: ${pass} passed, ${fail} failed ===\n`);
  process.exit(fail > 0 ? 1 : 0);
}

main().catch((e) => { console.error('运行失败:', e); process.exit(1); });
