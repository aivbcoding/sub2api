// Public landing page. Public status reads and account actions stay on the current origin.
import { HOME_AUTH_CSS, HOME_AUTH_HTML, HOME_AUTH_JS } from './home-auth';

export function renderHomePage(head: boolean, loginTarget = ''): Response {
  const nonce = crypto.randomUUID().replace(/-/g, '');
  // The Worker supplies a whitelisted console path. Keep the HTML attribute safe
  // even if a future caller passes an unexpected string.
  const target = /^\/(?:[a-z0-9_-]+)?$/.test(loginTarget) ? loginTarget : '';
  return new Response(head ? null : HOME_HTML.replace('__HOME_NONCE__', nonce).replace('__HOME_LOGIN_TARGET__', target), {
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'content-security-policy': `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; frame-ancestors 'none'; form-action 'none'`,
      'referrer-policy': 'no-referrer',
      'x-content-type-options': 'nosniff',
      'x-frame-options': 'DENY',
    },
  });
}

const HOME_HTML = String.raw`<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="description" content="sub2api 统一 AI API 网关。查看接口、复制当前域名的接入示例，或进入控制台管理 API Key 和用量。">
<meta name="theme-color" content="#f4fbfa">
<title>sub2api · 统一 AI API 网关</title>
<link rel="icon" href="data:image/svg+xml,%3Csvg%20xmlns='http://www.w3.org/2000/svg'%20viewBox='0%200%2032%2032'%3E%3Crect%20width='32'%20height='32'%20rx='8'%20fill='%23008775'/%3E%3Cpath%20d='M10%2010l-5%206%205%206m12-12%205%206-5%206m-4-14-4%2016'%20fill='none'%20stroke='white'%20stroke-width='2'%20stroke-linecap='round'%20stroke-linejoin='round'/%3E%3C/svg%3E">
<style>
:root{color-scheme:light;--ink:#10243b;--muted:#526478;--faint:#627589;--teal:#007c6b;--strong:#006252;--mint:#e3f6ef;--line:#dce9e8;--white:#fff;--page:#f7fbfb;--mono:ui-monospace,SFMono-Regular,Consolas,"Liberation Mono",monospace;font-family:Inter,-apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft YaHei","PingFang SC",sans-serif}
*,*::before,*::after{box-sizing:border-box}html{scroll-behavior:smooth;scroll-padding-top:88px}body{margin:0;background:var(--page);color:var(--ink);line-height:1.6;-webkit-font-smoothing:antialiased}a{color:inherit;text-decoration:none}button{font:inherit;cursor:pointer}button:focus-visible,a:focus-visible,pre:focus-visible{outline:2px solid #078c7a;outline-offset:4px}[hidden]{display:none!important}h1,h2,h3,p{margin:0}svg{display:block;flex:none}.wrap{width:min(100% - 64px,1180px);margin-inline:auto}
.header{position:relative;z-index:2;border-bottom:1px solid #e4efed;background:#fbfefd}.top{min-height:74px;display:flex;align-items:center;justify-content:space-between;gap:24px}.brand{display:inline-flex;align-items:center;gap:10px;font-size:21px;font-weight:750;letter-spacing:-.7px;white-space:nowrap}.brand-icon{display:grid;place-items:center;width:36px;height:36px;border-radius:10px;background:#008775;color:#fff;box-shadow:0 5px 12px #007c6b24}.nav{display:flex;align-items:center;gap:28px;font-size:14px;font-weight:550;color:var(--muted)}.nav a:hover,.nav [aria-current]{color:var(--teal)}.head-actions{display:flex;align-items:center;gap:18px}.head-login{font-size:14px;font-weight:650;color:var(--ink)}.head-login:hover{color:var(--teal)}
.btn{display:inline-flex;align-items:center;justify-content:center;gap:8px;min-height:46px;padding:0 18px;border:1px solid transparent;border-radius:10px;font-size:14px;font-weight:650;line-height:1.25; white-space:nowrap;transition:background-color .18s,border-color .18s}.btn--small{min-height:38px;padding:0 13px;font-size:13px}.btn--primary{color:#fff;background:var(--teal);box-shadow:0 5px 13px #007c6b28}.btn--primary:hover{background:var(--strong)}.btn--secondary{color:var(--ink);border-color:#d8e7e4;background:#ffffffde}.btn--secondary:hover{border-color:#92c4b8;background:#fafdfe}
.hero{position:relative;overflow:hidden;isolation:isolate;background:radial-gradient(ellipse at 82% 25%,#e3f6f2 0,transparent 49%),linear-gradient(180deg,#f4fbfa 0%,#f4fbfa 74%,var(--page) 100%)}.hero::before{content:"";position:absolute;z-index:-1;inset:0;background-image:linear-gradient(#3f9a8711 1px,transparent 1px),linear-gradient(90deg,#3f9a8711 1px,transparent 1px);background-size:36px 36px;mask-image:radial-gradient(ellipse at 70% 38%,#000 5%,transparent 72%);pointer-events:none}.hero::after{content:"";position:absolute;z-index:-1;width:440px;height:440px;top:70px;left:calc(50% - 120px);border:1px solid #80c9b83b;border-radius:50%;box-shadow:0 0 0 30px #8acfb517,0 0 0 60px #8acfb50b;pointer-events:none}.hero-layout{display:grid;grid-template-columns:minmax(0,1.08fr) minmax(0,1fr);gap:68px;align-items:center;padding-top:75px;padding-bottom:47px}.hero-copy{min-width:0}.eyebrow{display:inline-flex;align-items:center;gap:7px;padding:5px 11px;border:1px solid #c5e8de;border-radius:999px;background:#e9f8f2;color:#006959;font-size:12px;line-height:1.4;font-weight:700;letter-spacing:.035em}.hero h1{margin:20px 0 19px;font-size:clamp(38px,4.55vw,62px);line-height:1.12;letter-spacing:-.052em;font-weight:800}.hero h1 span{display:block;color:var(--teal);margin-top:5px}.intro{max-width:472px;font-size:16px;color:var(--muted);line-height:1.8}.hero-actions{display:flex;flex-wrap:wrap;gap:11px;margin-top:24px}.signup{display:flex;flex-wrap:wrap;column-gap:9px;row-gap:2px;align-items:baseline;min-height:23px;margin-top:15px;color:var(--faint);font-size:13px}.signup a{color:var(--teal);font-weight:650}.signup a:hover{text-decoration:underline}
.terminal{min-width:0;overflow:hidden;border:1px solid #2c4051;border-radius:16px;background:#101e30;color:#edf5fc;box-shadow:0 18px 48px #18324824,0 4px 12px #18324820}.terminal-top{display:flex;align-items:center;justify-content:space-between;gap:12px;height:49px;padding:0 16px;background:#18293c;border-bottom:1px solid #293b4d}.dots{display:flex;gap:6px}.dots i{width:8px;height:8px;border-radius:100%;background:#e48685}.dots i:nth-child(2){background:#e8b970}.dots i:nth-child(3){background:#66c6a0}.term-title{font-size:12px;font-weight:550;color:#b5c7d8;letter-spacing:.02em}.term-copy{display:inline-flex;align-items:center;gap:6px;padding:3px 8px;border:1px solid #40586b;border-radius:6px;background:transparent;color:#e3edf6;font-size:12px;white-space:nowrap}.term-copy:hover{background:#243c52}.term-copy:focus-visible{outline-color:#81dfc5}.tabs{display:flex;flex-wrap:wrap;gap:5px;padding:11px 14px 9px;border-bottom:1px solid #293b4d}.tabs button{min-height:31px;padding:2px 8px;border:1px solid transparent;border-radius:7px;background:transparent;color:#bac9d5;font-size:12px;white-space:nowrap}.tabs button:hover{background:#24384c;color:#fff}.tabs button[aria-pressed=true]{color:#9fe6d3;border-color:#335d5c;background:#1a393f}.tabs button:focus-visible{outline-color:#81dfc5;outline-offset:1px}.code{margin:0;padding:16px 16px 17px;min-height:174px;max-width:100%;overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere;color:#deecf8;font:12.5px/1.72 var(--mono);tab-size:2;scrollbar-color:#41586c #101e30}.code:focus-visible{outline-color:#81dfc5;outline-offset:-3px}.code-command{color:#84ddbf}.code-header{color:#98caff}.code-data{color:#f0cc93}.term-footer{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:9px 16px;border-top:1px solid #293b4d;font-size:11.5px;color:#a8bdcf}.term-footer span:first-child{display:flex;align-items:center;gap:6px}.term-footer span:first-child::before{content:"";width:6px;height:6px;border-radius:50%;background:#7cd8bc}
.connection{display:flex;align-items:center;gap:18px;justify-content:space-between;min-height:58px;padding:10px 13px 10px 15px;background:#ffffffeb;border:1px solid #dcece9;border-radius:12px;box-shadow:0 7px 23px #214c4510}.connection-field{display:flex;align-items:center;gap:10px;min-width:0}.base-label{font-size:12px;font-weight:700;color:var(--ink);white-space:nowrap}.base{font:12.5px/1.6 var(--mono);color:var(--strong);overflow-wrap:anywhere}.copy-base{display:inline-flex;align-items:center;gap:5px;flex:none;padding:4px 7px;border:0;border-radius:6px;color:var(--teal);background:#eaf7f3;font-size:12px;font-weight:650}.copy-base:hover{background:#d9f0e8}.status-area{display:flex;align-items:center;justify-content:flex-end;gap:9px;flex:none}.status{display:inline-flex;align-items:center;gap:6px;font-size:12px;white-space:nowrap;color:#526478;font-weight:650}.status::before{content:"";width:7px;height:7px;border-radius:50%;background:#9a7c46}.status[data-state="online"]{color:#006d52}.status[data-state="online"]::before{background:#0b9671}.status[data-state="unknown"]{color:#885727}.check-time{font-size:11px;color:var(--faint)}
.features{padding:31px 0 55px}.feature-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:17px}.feature{padding:21px 22px 22px;border-radius:14px;border:1px solid var(--line);background:#fff;box-shadow:0 5px 16px #1d524807}.feature-icon{width:42px;height:42px;display:grid;place-items:center;border-radius:11px;background:#e2f5ee;color:#007c6b;margin-bottom:13px}.feature:nth-child(2) .feature-icon{background:#e5f2fc;color:#21629c}.feature:nth-child(3) .feature-icon{background:#e9edfb;color:#4b56a1}.feature h2{font-size:16px;line-height:1.45;font-weight:700}.feature p{margin-top:6px;color:var(--muted);font-size:13px;line-height:1.75}
.protocols{text-align:center;padding:41px 0;background:linear-gradient(112deg,#f7fbfb,#eef8f6,#f8fbfc);border-block:1px solid #e3eeed}.section-kicker{display:block;color:var(--teal);font-size:11px;font-weight:750;letter-spacing:.13em;text-transform:uppercase}.section-title{color:var(--ink);font-size:clamp(23px,3vw,31px);font-weight:780;letter-spacing:-.025em;line-height:1.28;margin-top:6px}.section-caption{color:var(--muted);font-size:14px;margin-top:8px}.provider-row{display:flex;justify-content:center;align-items:center;flex-wrap:wrap;gap:10px;margin:20px 0 0;padding:0;list-style:none}.provider-row li{display:flex;align-items:center;gap:7px;min-height:36px;padding:4px 12px;border:1px solid #d9e9e6;border-radius:8px;background:#fff;color:#31455b;font-size:13px;font-weight:600}.provider-row svg{color:var(--teal)}
.resources{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1.12fr);gap:20px;padding:49px 0 60px}.panel{min-width:0;border:1px solid var(--line);border-radius:15px;background:#fff;padding:24px;box-shadow:0 5px 16px #1d524807}.panel h2{font-size:21px;line-height:1.3}.panel p{margin-top:7px;color:var(--muted);font-size:13px}.steps{list-style:none;padding:0;margin:16px 0 0;display:grid;gap:13px}.steps li{display:grid;grid-template-columns:27px minmax(0,1fr);gap:9px;align-items:start;color:var(--muted);font-size:13px}.steps b{display:grid;place-items:center;width:24px;height:24px;border-radius:7px;background:var(--mint);color:var(--strong);font:650 12px/1 var(--mono)}.steps strong{color:var(--ink)}.steps a{color:var(--teal);text-decoration:underline;text-underline-offset:3px}.api-list{list-style:none;padding:0;margin:15px 0 0;display:grid;grid-template-columns:1fr;gap:0}.api-list li{display:flex;align-items:baseline;gap:9px;padding:6px 0;border-top:1px solid #edf2f1;min-width:0;font:12px/1.55 var(--mono)}.api-list code{overflow-wrap:anywhere}.api-list .verb{min-width:36px;color:var(--strong);font-weight:750}.footer{background:#fbfefd;border-top:1px solid #e1eeeb}.foot{min-height:63px;display:flex;justify-content:space-between;align-items:center;gap:12px;color:var(--muted);font-size:12px}.foot-links{display:flex;gap:18px;flex-wrap:wrap}.foot a:hover{color:var(--teal)}
@media(max-width:960px){.wrap{width:calc(100% - 48px)}.hero-layout{gap:32px;padding-top:55px;padding-bottom:36px}.hero h1{font-size:clamp(33px,5.05vw,48px)}.nav{gap:17px}.hero::after{left:50%}.term-copy{min-height:29px}}
@media(max-width:730px){.wrap{width:calc(100% - 36px)}.top{min-height:60px;gap:10px}.nav{display:none}.brand{font-size:18px;gap:7px}.brand-icon{width:32px;height:32px}.head-actions{gap:10px}.head-login{font-size:13px}.btn--small{min-height:35px;padding:0 9px}.hero-layout{grid-template-columns:minmax(0,1fr);padding-top:39px;padding-bottom:23px;gap:25px}.hero h1{font-size:clamp(33px,8.4vw,52px);margin:15px 0 12px}.intro{font-size:14px}.hero-actions{margin-top:18px}.signup{margin-top:11px}.hero::after{width:300px;height:300px;top:68px;left:56%}.terminal{border-radius:13px}.code{min-height:153px;font-size:11.5px;padding:13px 12px}.terminal-top,.term-footer{padding-inline:12px}.tabs{padding:8px 10px}.connection{flex-wrap:wrap;gap:7px;padding:10px 11px}.connection-field{flex:1 1 100%;gap:7px;flex-wrap:wrap}.status-area{justify-content:flex-start}.features{padding-top:20px;padding-bottom:33px}.feature-grid,.resources{grid-template-columns:minmax(0,1fr);gap:10px}.feature{padding:15px;display:grid;grid-template-columns:39px minmax(0,1fr);column-gap:11px;align-items:start}.feature-icon{width:39px;height:39px;margin:0;grid-row:span 2}.feature p{margin-top:3px}.protocols{padding:29px 0}.resources{padding:29px 0 36px}.panel{padding:18px}.foot{padding:14px 0;flex-wrap:wrap}}
@media(max-width:360px){.wrap{width:calc(100% - 28px)}.hero h1{font-size:31px}.hero-actions .btn{padding-inline:12px}.term-title{font-size:11px}}
@media(prefers-reduced-motion:reduce){html{scroll-behavior:auto}.btn{transition:none}}
${HOME_AUTH_CSS}
</style>
</head>
<body>
<header class="header">
  <div class="wrap top">
    <a class="brand" href="/home" aria-label="sub2api 首页"><span class="brand-icon" aria-hidden="true"><svg width="23" height="23" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="m8 6-6 6 6 6m8-12 6 6-6 6m-2-15-4 18"/></svg></span>sub2api</a>
    <nav class="nav" aria-label="首页导航"><a href="/home" aria-current="page">首页</a><a href="#protocols">支持协议</a><a href="#quickstart">接入指南</a><a href="#api">API 接口</a></nav>
    <div class="head-actions"><a class="head-login" href="/home?login=1" data-home-auth="login" aria-haspopup="dialog">登录</a><a class="btn btn--small btn--primary" href="/" data-home-console="/">控制台 <span aria-hidden="true">→</span></a></div>
  </div>
</header>
<main>
  <section class="hero" aria-labelledby="hero-title">
    <div class="wrap hero-layout">
      <div class="hero-copy">
        <div class="eyebrow"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m13 2-8 12h6l-1 8 9-12h-6l1-8Z"/></svg>统一 AI API 网关</div>
        <h1 id="hero-title">一个接口，<span>接入多种 AI 模型</span></h1>
        <p class="intro">一个网关对接 OpenAI、Anthropic 与 Gemini 兼容接口。使用同一把 API Key，按账户权限调用模型，并在控制台查看额度和用量。</p>
        <div class="hero-actions"><a class="btn btn--primary" href="/" data-home-console="/">进入控制台 <span aria-hidden="true">→</span></a><a class="btn btn--secondary" href="#quickstart">查看接入指南</a></div>
        <div class="signup" role="status"><span id="registration-note">正在读取注册设置</span><a id="register-link" href="/register" data-home-auth="register" aria-haspopup="dialog" hidden>申请注册&nbsp; →</a></div>
      </div>
      <div class="terminal" aria-label="API 调用示例">
        <div class="terminal-top"><span class="dots" aria-hidden="true"><i></i><i></i><i></i></span><span class="term-title">API 请求示例 · cURL</span><button type="button" class="term-copy" id="copy-example" disabled><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/></svg><span>复制示例</span></button></div>
        <div class="tabs" role="group" aria-label="示例协议"><button type="button" aria-pressed="true" data-example="chat">OpenAI Chat</button><button type="button" aria-pressed="false" data-example="responses">Responses</button><button type="button" aria-pressed="false" data-example="anthropic">Anthropic</button><button type="button" aria-pressed="false" data-example="gemini">Gemini</button></div>
        <pre class="code" tabindex="0" aria-label="终端命令"><code id="example-code">正在生成当前域名的接入示例…</code></pre>
        <div class="term-footer"><span>使用当前访问域名</span><span>请替换示例中的 Key 和模型名</span></div>
      </div>
    </div>
    <div class="wrap">
      <div class="connection">
        <div class="connection-field"><span class="base-label">网关地址</span><code class="base" id="base-url">当前站点</code><button type="button" class="copy-base" id="copy-address" disabled><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/></svg><span>复制地址</span></button></div>
        <div class="status-area"><span class="status" data-state="checking" id="gateway-status" role="status">检测网关中</span><time class="check-time" id="check-time" hidden></time></div>
      </div>
    </div>
  </section>
  <section class="wrap features" aria-label="网关能力">
    <div class="feature-grid">
      <article class="feature"><div class="feature-icon" aria-hidden="true"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><circle cx="12" cy="12" r="3"/><circle cx="5" cy="5" r="2"/><circle cx="19" cy="5" r="2"/><circle cx="19" cy="19" r="2"/><path d="m6.5 6.5 3.3 3.3m4.4 0 3.3-3.3m0 11-3.3-3.3"/></svg></div><h2>多协议统一接入</h2><p>保留常用 API 路径和请求格式，同一个网关地址即可接入多种客户端。</p></article>
      <article class="feature"><div class="feature-icon" aria-hidden="true"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12h4l3-7 4 14 3-7h6"/></svg></div><h2>支持流式输出</h2><p>需要逐段读取时可使用 SSE；功能是否可用取决于所选协议、模型和上游能力。</p></article>
      <article class="feature"><div class="feature-icon" aria-hidden="true"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s7-3 7-9V6l-7-3-7 3v7c0 6 7 9 7 9Z"/><path d="m9 12 2 2 4-4"/></svg></div><h2>密钥与用量管理</h2><p>在账户控制台创建 API Key，查看属于自己的请求用量与额度，无需公开密钥。</p></article>
    </div>
  </section>
  <section class="protocols" id="protocols" aria-labelledby="protocol-title">
    <div class="wrap"><span class="section-kicker">Compatible APIs</span><h2 class="section-title" id="protocol-title">用熟悉的协议接入</h2><p class="section-caption">以下是网关支持的接口格式；可调用模型以账户实际权限为准。</p>
      <ul class="provider-row"><li><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="12" cy="12" r="8"/><path d="M5 12h14m-7-7v14"/></svg>OpenAI Chat</li><li><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="m8 5-6 7 6 7m8-14 6 7-6 7m-2-16-4 18"/></svg>OpenAI Responses</li><li><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="m4 20 7-16 7 16M7 15h8m2-9 5 14"/></svg>Anthropic</li><li><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M12 1c1 7 4 10 11 11-7 1-10 4-11 11C11 16 8 13 1 12 8 11 11 8 12 1Z"/></svg>Gemini</li></ul>
    </div>
  </section>
  <div class="wrap resources">
    <section class="panel" id="quickstart" aria-labelledby="quickstart-title"><h2 id="quickstart-title">三步开始使用</h2><p>不需要更换现有 SDK，先确认所选客户端使用的接口格式。</p>
      <ol class="steps"><li><b aria-hidden="true">01</b><span><strong>登录控制台</strong>，在 <a href="/mykeys">API 秘钥</a> 页面创建自己的 Key。</span></li><li><b aria-hidden="true">02</b><span><strong>复制网关地址</strong>，在客户端填入地址和 Key。若 OpenAI 兼容客户端要求以 <code>/v1</code> 结尾的 Base URL，在域名后加上 <code>/v1</code>。</span></li><li><b aria-hidden="true">03</b><span><strong>确认模型权限</strong>，持 Key 请求 <code>GET /v1/models</code>，或在控制台查看当前可用模型，再发起第一次调用。</span></li></ol>
    </section>
    <section class="panel" id="api" aria-labelledby="api-title"><h2 id="api-title">部署中的 API 接口</h2><p id="api-note" role="status">正在读取当前站点声明的接口…</p><ul id="endpoint-list" class="api-list" aria-label="公开接口路径"></ul></section>
  </div>
</main>
<footer class="footer"><div class="wrap foot"><span>sub2api · 统一 AI API 网关</span><div class="foot-links"><a href="/health">健康检查</a><a href="/api/info">公开服务信息</a><a href="/home?login=1" data-home-auth="login" aria-haspopup="dialog">登录</a></div></div></footer>
<noscript><div class="wrap">登录、注册及接入示例需要启用 JavaScript；也可以查看 <a href="/api/info">服务信息</a>。</div></noscript>
${HOME_AUTH_HTML}
<script nonce="__HOME_NONCE__">
(function () {
  'use strict';
  const byId = (id) => document.getElementById(id);
  const base = window.location.origin;
  const samples = {
    chat: ['/v1/chat/completions', 'Authorization: Bearer YOUR_API_KEY', '', '{"model":"YOUR_MODEL","messages":[{"role":"user","content":"你好"}]}'],
    responses: ['/v1/responses', 'Authorization: Bearer YOUR_API_KEY', '', '{"model":"YOUR_MODEL","input":"你好"}'],
    anthropic: ['/v1/messages', 'x-api-key: YOUR_API_KEY', 'anthropic-version: 2023-06-01', '{"model":"YOUR_MODEL","max_tokens":256,"messages":[{"role":"user","content":"你好"}]}'],
    gemini: ['/v1beta/models/YOUR_MODEL:generateContent', 'x-goog-api-key: YOUR_API_KEY', '', '{"contents":[{"parts":[{"text":"你好"}]}]}'],
  };
  const code = byId('example-code');
  const tabs = Array.from(document.querySelectorAll('[data-example]'));
  function showSample(kind) {
    const sample = samples[kind];
    const parts = [
      ['code-command', "curl " + "'" + base + sample[0] + "'"],
      ['code-header', "  -H '" + sample[1] + "'"],
      ['code-header', "  -H 'Content-Type: application/json'"],
    ];
    if (sample[2]) parts.push(['code-header', "  -H '" + sample[2] + "'"]);
    parts.push(['code-data', "  -d '" + sample[3] + "'"]);
    code.replaceChildren();
    parts.forEach(([className, text], i) => {
      const line = document.createElement('span');
      line.className = className;
      line.textContent = i < parts.length - 1 ? text + ' ' + String.fromCharCode(92) + '\n' : text;
      code.append(line);
    });
    tabs.forEach((button) => button.setAttribute('aria-pressed', String(button.dataset.example === kind)));
  }
  function enableCopy(id, getText) {
    const button = byId(id);
    const label = button.querySelector('span');
    const original = label.textContent;
    let timer;
    button.disabled = false;
    button.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(getText());
        label.textContent = '已复制';
      } catch {
        const range = document.createRange();
        range.selectNodeContents(id === 'copy-address' ? byId('base-url') : code);
        const selection = window.getSelection();
        if (selection) { selection.removeAllRanges(); selection.addRange(range); }
        label.textContent = '请手动复制';
      }
      clearTimeout(timer);
      timer = setTimeout(() => { label.textContent = original; }, 2100);
    });
  }
  async function readPublic(path) {
    const response = await fetch(path, { credentials: 'omit', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(6000) });
    if (!response.ok) throw new Error('Public data unavailable');
    return response.json();
  }
  byId('base-url').textContent = base;
  enableCopy('copy-address', () => base);
  enableCopy('copy-example', () => code.textContent);
  tabs.forEach((button) => button.addEventListener('click', () => showSample(button.dataset.example)));
  showSample('chat');

  const badge = byId('gateway-status');
  readPublic('/health').then((health) => {
    if (health.status !== 'ok') throw new Error('Unexpected health status');
    badge.dataset.state = 'online';
    badge.textContent = '网关在线';
    badge.title = '仅表示网关健康检查通过，不代表上游模型可用';
    const checked = new Date(health.time);
    if (!Number.isNaN(checked.getTime())) {
      const time = byId('check-time');
      time.dateTime = checked.toISOString();
      time.textContent = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(checked) + ' 检测';
      time.title = '北京时间';
      time.hidden = false;
    }
  }).catch(() => { badge.dataset.state = 'unknown'; badge.textContent = '状态暂不可用'; });

${HOME_AUTH_JS}

  const apiNote = byId('api-note');
  readPublic('/api/info').then((info) => {
    if (!Array.isArray(info.endpoints)) throw new Error('Unexpected API metadata');
    const paths = new Set(info.endpoints.filter((entry) => typeof entry === 'string').map((entry) => entry.trim()).filter((entry) => /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+\/[A-Za-z0-9_./:{}-]{1,120}$/.test(entry)).map((entry) => entry.replace(/\s+/, ' ')));
    const list = byId('endpoint-list');
    for (const entry of paths) {
      const [method, url] = entry.split(' ');
      const item = document.createElement('li');
      const verb = document.createElement('span');
      const path = document.createElement('code');
      verb.className = 'verb';
      verb.textContent = method;
      path.textContent = url;
      item.append(verb, path);
      list.append(item);
    }
    apiNote.textContent = paths.size ? '当前站点声明 ' + paths.size + ' 个接口。业务接口需要 API Key。' : '当前没有可展示的接口。';
  }).catch(() => { apiNote.textContent = '暂无法读取接口清单，仍可查看上方接入示例。'; });
}());
</script>
</body>
</html>`;
