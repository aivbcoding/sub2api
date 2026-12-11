#!/usr/bin/env node
/**
 * 生成后台 UI 的**离线预览**: 把真 ADMIN_HTML 抠出来, 注入一段桩脚本
 * (伪造 /api/admin/me 等响应, 让页面直接进到已登录状态), 写成一个独立 html 供肉眼核验。
 *
 * 为什么需要它:
 *   本机没有 Playwright/Chromium, 没法截图。但改布局(顶栏/加载框/flex)这类改动的
 *   风险恰恰在"看起来对不对", 静态断言只能验 CSS 文本, 验不了实际渲染。
 *   把真 HTML 落成文件, 用系统浏览器打开就能看见。
 *
 * 用法: node tools/make-ui-preview.mjs [输出路径]
 * 默认输出: <repo>/ui-preview.html  —— **临时产物, 核验后请删除, 不要进仓库/部署**
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const srcPath = resolve(here, '../src/admin-ui.ts');
const outPath = process.argv[2] ? resolve(process.argv[2]) : resolve(here, '../ui-preview.html');

const source = readFileSync(srcPath, 'utf8');
const expr = source.match(/const ADMIN_HTML\s*=\s*(`[\s\S]*?`);/);
if (!expr) {
  console.error('✗ 找不到 ADMIN_HTML 定义');
  process.exit(1);
}
let html = (0, eval)(expr[1]);

// 桩: 在真脚本**之前**注入, 把 fetch 换成固定响应, 于是页面自动进入"已登录 + 有首页数据"。
const stub = `<script>
(function () {
  const J = (o) => Promise.resolve(new Response(JSON.stringify(o), {
    status: 200, headers: { 'content-type': 'application/json' },
  }));
  const me = { id: 1, username: 'admin', email: 'admin@local',
               role: 'admin', role_name: '超级管理员', menus: ['*'], is_admin: true };
  // 公告的桩数据: 用来核验「公告管理」页与顶栏弹窗的实际排版
  const annItems = [
    { id: 2, title: '系统维护通知', content: '本周六 02:00-04:00 进行数据库维护,\\n期间网关可能短暂 502, 请提前重试。',
      status: 'published', pinned: 1, revision: 2, created_at: '2026-09-21 09:00:00', updated_at: '2026-09-21 15:20:00' },
    { id: 1, title: '新模型上线: glm-5.2', content: '已接入 sensenova 上游, 客户端直接用 glm-5.2 即可。',
      status: 'draft', pinned: 0, revision: 1, created_at: '2026-09-20 11:00:00', updated_at: '2026-09-20 11:00:00' },
  ];
  // 邀请码列表桩: 覆盖 未使用/已使用/已撤销 × 手工/公众号、有无绑定, 用来核验
  // 「可排序表头 + 来源/绑定筛选」的实际排版。
  const invItems = [
    { id: 9, display_number: 9, code: 'Kp3aZq', source: 'manual', email: null, ip_address: null,
      note: '活动 3 个', status: 'ready', used_at: null, revoked_at: null, created_at: '2026-12-11 09:12:00', updated_at: '2026-12-11 09:12:00' },
    { id: 8, display_number: 8, code: 'UGo3Lh', source: 'manual', email: null, ip_address: null,
      note: '', status: 'ready', used_at: null, revoked_at: null, created_at: '2026-12-11 09:12:00', updated_at: '2026-12-11 09:12:00' },
    { id: 7, display_number: 7, code: '67PUQc', source: 'manual', email: null, ip_address: null,
      note: '', status: 'ready', used_at: null, revoked_at: null, created_at: '2026-12-11 09:12:00', updated_at: '2026-12-11 09:12:00' },
    { id: 5, display_number: 5, code: 'Qm7bTd', source: 'wechat', email: 'zhangsan@example.com', ip_address: '203.0.113.7',
      note: '公众号自动发码', status: 'used', used_at: '2026-12-11 03:07:54', revoked_at: null, created_at: '2026-12-11 02:40:11', updated_at: '2026-12-11 03:07:54' },
    { id: 4, display_number: 4, code: null, source: 'manual', email: 'lisi@example.com', ip_address: '198.51.100.9',
      note: '', status: 'ready', used_at: null, revoked_at: null, created_at: '2026-12-05 12:50:12', updated_at: '2026-12-05 12:50:12' },
    { id: 3, display_number: 3, code: null, source: 'manual', email: null, ip_address: null,
      note: '密钥换过, 码不可恢复', status: 'revoked', used_at: null, revoked_at: '2026-12-05 13:10:00', created_at: '2026-12-05 03:57:38', updated_at: '2026-12-05 13:10:00' },
  ];
  window.fetch = function (url, opts) {
    const u = String(url);
    if (u.indexOf('/api/admin/me') >= 0) return J(me);
    if (u.indexOf('/api/admin/announcements/all') >= 0) return J({ announcements: annItems });
    if (u.indexOf('/api/admin/announcements') >= 0) return J({
      announcements: annItems.filter((a) => a.status === 'published'), total: 1, version: '2:2',
    });
    if (u.indexOf('/api/admin/overview') >= 0) return J({
      scope: 'all',
      me: { id: 1, name: 'admin', role: 'admin', role_name: '超级管理员', balance: 42.5, frozen_balance: 0 },
      counts: { total_requests: 1770, error_requests: 12, total_tokens: 920000, total_cost: 926.89 },
      last24h: { requests: 138, errors: 2, input_tokens: 82000, output_tokens: 31000, stream_requests: 96, cost: 7.31 },
      announcement: '',
      history: [
        { day: '2026-12-08', requests: 210, tokens: 118000, cost: 12.4 },
        { day: '2026-12-09', requests: 138, tokens: 82000, cost: 7.31 },
      ],
      model_analysis: {
        start_day: '2026-12-01',
        end_day: '2026-12-09',
        by_day_model: [
          { day: '2026-12-02', model: 'gpt-6.2-sol', requests: 96, tokens: 52000, cost: 32.5 },
          { day: '2026-12-02', model: 'gpt-6.2-astra', requests: 4, tokens: 2100, cost: 0.6 },
          { day: '2026-12-03', model: 'gpt-6.2-sol', requests: 214, tokens: 131000, cost: 88.2 },
          { day: '2026-12-03', model: 'gpt-6.2-astra', requests: 3, tokens: 1500, cost: 0.4 },
          { day: '2026-12-04', model: 'gpt-6.2-sol', requests: 296, tokens: 186000, cost: 121.7 },
          { day: '2026-12-05', model: 'gpt-6.2-sol', requests: 168, tokens: 97000, cost: 64.3 },
          { day: '2026-12-07', model: 'gpt-6.2-sol', requests: 172, tokens: 102000, cost: 70.9 },
          { day: '2026-12-08', model: 'gpt-6.2-sol', requests: 92, tokens: 48000, cost: 9.8 },
          { day: '2026-12-08', model: 'gpt-6.2-astra', requests: 118, tokens: 61000, cost: 11.4 },
          { day: '2026-12-09', model: 'gpt-6.2-sol', requests: 84, tokens: 39000, cost: 5.9 },
          { day: '2026-12-09', model: 'gpt-6.2-astra', requests: 54, tokens: 27000, cost: 1.4 },
          { day: '2026-12-09', model: null, requests: 0, tokens: 0, cost: 0 },
        ],
      },
    });
    if (u.indexOf('/api/admin/dashboard') >= 0) return J({
      counts: { users: 2, keys: 3, accounts: 4, groups: 2 },
      today: { requests: 128, tokens: 45600, cost: 1.23 },
    });
    if (u.indexOf('/api/admin/board') >= 0) return J({
      scope: 'all', can_filter: true, selected_user_id: null, selected_user_label: '',
      users: [{ id: 1, label: 'admin', role: 'admin' }, { id: 2, label: 'zhangsan@example.com', role: 'user' }],
      totals: { requests: 1770, errors: 12, input_tokens: 620000, output_tokens: 300000, total_tokens: 920000,
                cache_read_tokens: 88000, cost: 926.89, avg_duration_ms: 843 },
      by_day: Array.from({ length: 14 }, (_, i) => ({
        day: '2026-12-' + String(i + 1).padStart(2, '0'),
        requests: 80 + i * 9 + (i % 3) * 17,
        cost: 4.2 + i * 0.45 + (i % 4) * 1.1,
      })),
      by_model: [
        { model: 'gpt-6.2-sol', requests: 954, input_tokens: 420000, output_tokens: 180000, cost: 612.4 },
        { model: 'gpt-6.2-astra', requests: 176, input_tokens: 82000, output_tokens: 31000, cost: 88.2 },
        { model: 'claude-4.6', requests: 142, input_tokens: 70000, output_tokens: 29000, cost: 121.7 },
        { model: 'gemini-3', requests: 61, input_tokens: 31000, output_tokens: 12000, cost: 42.6 },
      ],
      by_platform: [
        { platform: 'agentrouter', requests: 954, cost: 612.4 },
        { platform: 'air-outer', requests: 318, cost: 209.9 },
        { platform: 'justwoker', requests: 61, cost: 42.6 },
      ],
      by_key: [
        { key_id: 3, key_name: '生产环境', requests: 820, cost: 430.5 },
        { key_id: 2, key_name: '测试', requests: 310, cost: 121.3 },
      ],
    });
    if (u.indexOf('/api/admin/registration-invites') >= 0) return J({ invites: invItems, total: 6, page: 1, page_size: 20 });
    if (u.indexOf('/api/admin/registration') >= 0) return J({ enabled: true, auto_approve: true, wechat_invite_configured: true });
    return J({});
  };
})();
</script>`;

// 桩必须在真脚本前执行, 插在 <script> 之前
html = html.replace('<script>\n', stub + '\n<script>\n');
// 预览不需要 CSP
html = html.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, '');
// 预览专用: 真页面里 .main 自己滚动(内部滚动容器), 截图工具滚不动它。
// 这里放开成整页滚动, 只为能把长页面截全 —— 不影响产品代码。
html = html.replace('</head>',
  '<style>.main{overflow:visible!important;height:auto!important;max-width:none!important}</style>\n</head>');

writeFileSync(outPath, html, 'utf8');
console.log('✓ 预览已生成: ' + outPath);
console.log('  打开后应看到: 顶栏(logo+sub2api 品牌 / 右侧账号胶囊+退出) —— 顶栏**没有**菜单名;');
console.log('  再点左侧任意菜单, 加载中的转圈会出现在内容区**垂直居中**位置。');
