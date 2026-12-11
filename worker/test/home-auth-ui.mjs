// Run with npm run test:home. Exercise the actual rendered homepage script without live accounts or email.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { Script, createContext } from 'node:vm';
import ts from 'typescript';

const compile = (file) => ts.transpileModule(readFileSync(new URL('../src/' + file, import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
}).outputText;
const asModule = (text) => 'data:text/javascript;base64,' + Buffer.from(text).toString('base64');
const { renderHomePage } = await import(asModule(compile('home-ui.ts').replace("'./home-auth'", JSON.stringify(asModule(compile('home-auth.ts'))))));
const response = renderHomePage(false);
const html = await response.text();
const inline = html.match(/<script nonce="([a-f0-9]{32})">([\s\S]*?)<\/script>/);
assert.ok(inline, 'Missing homepage script or nonce');
const script = new Script(inline[2], { filename: 'home-page.inline.js' });

const routes = { config: '/api/admin/register', login: '/api/admin/login' };
const settings = { enabled: true, auto_approve: false, min_password_length: 8, invite_required: true, wechat_invite_configured: false };
const fixtureInvite = 'aB3cD7';
const legacyInvite = 'S2A-' + 'A'.repeat(32); // 旧长码: 已下线, 现在必须被前端拒收
const denied = (message, status = 400) => Response.json({ error: { message } }, { status });
const success = (data = {}) => Response.json({ ...data, ok: true });

async function mount({ config = () => Response.json(settings), submit = () => success(), me = () => denied('unauthenticated', 401), loginTarget = '' } = {}) {
  const elements = new Map(), requests = [], navigations = [], resources = [];
  const document = { activeElement: null };
  const location = { origin: 'https://fixtures.invalid', pathname: '/home', assign(path) { navigations.push(path); this.pathname = path; } };
  const page = loginTarget
    ? await renderHomePage(false, loginTarget).text()
    : html;
  const pageScript = page === html ? script : new Script(page.match(/<script nonce="([a-f0-9]{32})">([\s\S]*?)<\/script>/)[2], { filename: 'home-login-target.inline.js' });
  const at = (id) => elements.get(id);
  class Element {
    constructor(attrs = '') {
      this.listeners = new Map();
      this.dataset = Object.fromEntries(Array.from(attrs.matchAll(/\bdata-([\w-]+)="([^"]*)"/g), ([, key, val]) => [key.replace(/-([a-z])/g, (_, ch) => ch.toUpperCase()), val]));
      this.type = attrs.match(/\btype="([^"]*)"/)?.[1] ?? 'text';
      this.hidden = /(?:^|\s)hidden(?:\s|$)/.test(attrs);
      this.disabled = /(?:^|\s)disabled(?:\s|$)/.test(attrs);
      this.open = false;
      this.value = '';
      this.textContent = '';
      this.clientWidth = 290;
    }
    addEventListener(type, handler) { this.listeners.set(type, handler); }
    fire(type, props = {}) {
      const event = { target: this, button: 0, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, ...props };
      return Promise.resolve(this.listeners.get(type)?.(event)).then(() => event);
    }
    querySelector() { return this.label ??= new Element(); }
    querySelectorAll(selector) { return document.querySelectorAll(selector); }
    focus() { if (!this.disabled) document.activeElement = this; }
    setAttribute(name, value) { this[name] = value; }
    showModal() { this.open = true; }
    close() { this.open = false; void this.fire('close'); }
    scrollIntoView() {}
    append() {}
    replaceChildren() {}
    remove() {}
  }
  const list = Array.from(page.matchAll(/<(a|button|input|dialog|form|fieldset|div|p|span|time|code|ul|h2|img)\b([^<>]*)>/g), ([, tag, attrs]) => {
    const e = new Element(attrs);
    const id = attrs.match(/\bid="([^"]+)"/)?.[1];
    if (id) elements.set(id, e);
    e.tag = tag;
    e.className = attrs.match(/\bclass="([^"]*)"/)?.[1] ?? '';
    return e;
  });
  Object.assign(document, {
    getElementById: at,
    createElement: () => new Element(),
    head: { append(el) { resources.push(el); } },
    querySelectorAll(selector) { return list.filter((el) => Object.hasOwn(el.dataset, { '[data-example]': 'example', '[data-auth-switch]': 'authSwitch', '[data-auth-password]': 'authPassword', '[data-home-auth]': 'homeAuth', '[data-home-console]': 'homeConsole' }[selector])); },
    querySelector(selector) { return selector === '.head-login' ? list.find((el) => el.className === 'head-login') : this.querySelectorAll(selector)[0]; },
  });
  const ctx = createContext({
    window: { location }, document, navigator: {}, AbortSignal, URL, Intl,
    fetch(path, options) {
      const body = options.body == null ? null : JSON.parse(options.body);
      requests.push({ path, method: options.method ?? 'GET', credentials: options.credentials, body });
      if (options.method === 'POST') return Promise.resolve().then(() => submit(path, body));
      if (path === routes.config) return Promise.resolve().then(config);
      if (path === '/api/admin/me') return Promise.resolve().then(me);
      if (path === '/health') return Promise.resolve(Response.json({ status: 'ok', time: '2026-12-04T00:00:00Z' }));
      if (path === '/api/info') return Promise.resolve(Response.json({ endpoints: ['GET /v1/models'] }));
      throw new Error('Unexpected request: ' + path);
    },
    // Timers are not needed to inspect the initial cooldown state, and must not keep tests alive.
    setTimeout: () => 0, clearTimeout: () => {},
  });
  pageScript.runInContext(ctx);
  const wait = () => new Promise((done) => setImmediate(done));
  const click = (id) => at(id).fire('click');
  const sw = (mode) => document.querySelectorAll('[data-auth-switch]').find((el) => el.dataset.authSwitch === mode);
  const enter = (mode) => at('home-' + mode + '-form').fire('submit');
  const write = (id, value) => { at(id).value = value; };
  const open = (mode) => (mode === 'login' ? document.querySelector('.head-login') : at('register-link')).fire('click');
  return { at, document, location, resources, requests, navigations, wait, click, sw, enter, write, open };
}

test('same-page dialog, standalone link fallback and confined CSP', async () => {
  assert.match(html, /href="\/home\?login=1" data-home-auth="login"/);
  assert.match(html, /href="\/register" data-home-auth="register"/);
  assert.match(html, /data-auth-switch="register">立即注册/);
  assert.match(html, /data-auth-switch="login">立即登录/);
  const csp = response.headers.get('content-security-policy');
  assert.ok(csp.includes("script-src 'nonce-" + inline[1] + "';"));
  assert.doesNotMatch(csp, /challenges\.cloudflare\.com|frame-src /);
  assert.match(csp, /form-action 'none'/);
  const env = await mount();
  await env.wait();
  const originLink = env.document.querySelector('.head-login');
  const dialog = env.at('home-auth');
  assert.equal((await originLink.fire('click', { ctrlKey: true })).defaultPrevented, false);
  assert.equal(dialog.open, false);
  assert.equal((await env.open('login')).defaultPrevented, true);
  assert.equal(dialog.open, true);
  assert.equal(env.document.activeElement, env.at('home-login-account'));
  env.write('home-login-password', 'synthetic-password');
  await env.sw('register').fire('click');
  await env.wait();
  assert.equal(env.at('home-register-form').hidden, false);
  assert.equal(env.at('home-login-password').value, '');
  assert.equal(env.document.activeElement, env.at('home-register-email'));
  await env.sw('login').fire('click');
  assert.equal(env.at('home-login-form').hidden, false);
  await env.click('home-auth-close');
  assert.equal(dialog.open, false);
  assert.equal(env.document.activeElement, originLink);
  assert.equal(env.location.pathname, '/home');
  assert.deepEqual(env.navigations, []);
  assert.equal(env.requests.filter((r) => r.method === 'POST').length, 0);
  assert.equal(env.resources.length, 0);
});

test('same-origin login shows errors, prevents duplicate submits, and enters the console only on success', async () => {
  let finish;
  const env = await mount({ submit: () => new Promise((done) => { finish = done; }) });
  await env.open('login');
  await env.enter('login');
  assert.match(env.at('home-auth-feedback').textContent, /请输入账号和密码/);
  env.write('home-login-account', ' test-user ');
  env.write('home-login-password', 'test-password');
  const pending = env.enter('login');
  await env.enter('login');
  assert.equal(env.at('home-login-submit').disabled, true);
  assert.equal((await env.at('home-auth').fire('cancel')).defaultPrevented, true);
  assert.deepEqual(env.requests.filter((r) => r.method === 'POST'), [{ path: routes.login, method: 'POST', credentials: 'same-origin', body: { username: 'test-user', password: 'test-password' } }]);
  finish(denied('用户名或密码错误。', 401));
  await pending;
  assert.equal(env.at('home-auth').open, true);
  assert.match(env.at('home-auth-feedback').textContent, /用户名或密码错误/);
  assert.deepEqual(env.navigations, []);
  const retry = env.enter('login');
  await env.wait();
  finish(success());
  await retry;
  assert.deepEqual(env.navigations, ['/']);
  assert.equal(env.at('home-login-password').value, '');
});

test('registration validates locally, uses the existing API, and returns to login with the review result', async () => {
  const env = await mount({ submit: () => success({ auto_approved: false, message: '注册成功，等待管理员审核。' }) });
  await env.wait();
  await env.open('register');
  await env.wait();
  assert.match(env.at('home-auth-desc').textContent, /管理员审核/);
  assert.equal(env.at('home-register-email').type, 'email');
  assert.equal(env.at('home-register-verify'), undefined);
  env.write('home-register-email', 'test@example.invalid');
  env.write('home-register-password', 'sample-pass');
  env.write('home-register-confirm', 'mismatch');
  await env.enter('register');
  assert.match(env.at('home-auth-feedback').textContent, /两次密码不一致/);
  assert.equal(env.requests.filter((r) => r.method === 'POST').length, 0);
  env.write('home-register-confirm', 'sample-pass');
  await env.enter('register');
  assert.match(env.at('home-auth-feedback').textContent, /邀请码/);
  assert.equal(env.requests.filter((r) => r.method === 'POST').length, 0);
  env.write('home-register-invite', '  ' + fixtureInvite + '  ');
  await env.enter('register');
  assert.deepEqual(env.requests.filter((r) => r.method === 'POST'), [{ path: routes.config, method: 'POST', credentials: 'same-origin', body: { email: 'test@example.invalid', username: '', password: 'sample-pass', invite_code: fixtureInvite } }]);
  assert.equal(env.at('home-register-invite').value, '');
  assert.equal(env.at('home-login-form').hidden, false);
  assert.equal(env.at('home-login-account').value, 'test@example.invalid');
  assert.equal(env.at('home-register-password').value, '');
  assert.equal(env.at('home-login-password').value, '');
  assert.match(env.at('home-auth-feedback').textContent, /等待管理员审核/);
  assert.deepEqual(env.navigations, []);
});

test('invitation guide opens over the registration form and uses the same-origin QR image', async () => {
  const env = await mount();
  await env.wait();
  await env.open('register');
  await env.wait();
  env.write('home-register-email', 'test@example.invalid');
  await env.click('home-open-invite-guide');
  assert.equal(env.at('home-invite-guide').open, true);
  assert.equal(env.at('home-invite-qr').src, '/api/auth/wechat-invite-qr');
  assert.equal(env.at('home-invite-status').hidden, false);
  assert.match(html, /私信发送 <strong>邀请码<\/strong>/);
  await env.click('home-invite-done');
  assert.equal(env.at('home-invite-guide').open, false);
  assert.equal(env.at('home-register-form').hidden, false);
  assert.equal(env.at('home-register-email').value, 'test@example.invalid');
  assert.equal(env.document.activeElement, env.at('home-register-invite'));
});

test('unavailable or closed registration never enables submission and failed settings can be retried', async () => {
  let mode = 'open';
  const env = await mount({ config: () => mode === 'fail' ? denied('unavailable', 503) : Response.json({ ...settings, enabled: mode === 'open' }) });
  await env.wait();
  mode = 'fail';
  await env.open('register');
  await env.wait();
  assert.equal(env.at('home-register-submit').disabled, true);
  assert.equal(env.at('home-auth-retry').hidden, false);
  mode = 'closed';
  await env.click('home-auth-retry');
  await env.wait();
  assert.equal(env.at('home-register-submit').disabled, true);
  assert.equal(env.at('register-link').hidden, true);
  assert.equal(env.at('home-register-switch').hidden, true);
  assert.match(env.at('home-auth-feedback').textContent, /暂未开放/);
  await env.enter('register');
  assert.equal(env.requests.filter((r) => r.method === 'POST').length, 0);
});

test('registration works with an ordinary email field and no external verification', async () => {
  const env = await mount();
  await env.wait();
  await env.open('register');
  await env.wait();
  assert.equal(env.at('home-register-submit').disabled, false);
  assert.doesNotMatch(html, /邮箱验证码|turnstile|send-verify-code/);
  assert.equal(env.resources.length, 0);
  env.write('home-register-email', 'not-an-email');
  env.write('home-register-password', 'sample-pass');
  env.write('home-register-confirm', 'sample-pass');
  env.write('home-register-invite', fixtureInvite);
  await env.enter('register');
  assert.match(env.at('home-auth-feedback').textContent, /邮箱地址/);
  assert.equal(env.requests.filter((r) => r.method === 'POST').length, 0);
  env.write('home-register-email', 'test@example.invalid');
  // 旧长码已下线(2026-12-11): 只认 6 位, 长码要被前端挡下且不发请求
  env.write('home-register-invite', legacyInvite);
  await env.enter('register');
  assert.match(env.at('home-auth-feedback').textContent, /6 位邀请码/);
  assert.equal(env.requests.filter((r) => r.method === 'POST').length, 0);
  env.write('home-register-invite', fixtureInvite);
  await env.enter('register');
  const [request] = env.requests.filter((r) => r.method === 'POST');
  assert.equal(request.path, routes.config);
  assert.equal(request.body.invite_code, fixtureInvite);
  assert.deepEqual(Object.keys(request.body).sort(), ['email', 'invite_code', 'password', 'username']);
  assert.equal(env.resources.length, 0);
});

test('console links open the dialog when signed out and jump straight in when signed in', async () => {
  const env = await mount();
  await env.wait();
  const consoleLinks = env.document.querySelectorAll('[data-home-console]');
  assert.equal(consoleLinks.length, 2);
  const link = consoleLinks[0];
  const event = await link.fire('click');
  assert.equal(event.defaultPrevented, true);
  await env.wait();
  assert.equal(env.at('home-auth').open, true);
  assert.equal(env.navigations.length, 0);
  assert.ok(env.requests.some((r) => r.path === '/api/admin/me'));

  const signed = await mount({ me: () => success() });
  const event2 = await signed.document.querySelectorAll('[data-home-console]')[0].fire('click');
  assert.equal(event2.defaultPrevented, true);
  await signed.wait();
  assert.deepEqual(signed.navigations, ['/']);
  assert.equal(signed.at('home-auth').open, false);
});

test('login=1 with an allowed next auto-opens the dialog and returns to that console page', async () => {
  const env = await mount({ loginTarget: '/profile' });
  await env.wait();
  assert.equal(env.at('home-auth').open, true);
  assert.equal(env.at('home-login-form').hidden, false);
  env.write('home-login-account', 'owner');
  env.write('home-login-password', 'secret');
  await env.enter('login');
  assert.deepEqual(env.navigations, ['/profile']);
});
