// Local-only integration: node sub2api/pages/test/local-e2e.mjs (Node 22+, worker dependencies installed).
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createCipheriv, createDecipheriv, createHash, createHmac, pbkdf2Sync, randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const pages = fileURLToPath(new URL('../', import.meta.url));
const worker = resolve(pages, '../worker');
const wrangler = join(worker, 'node_modules/wrangler/bin/wrangler.js');
const work = mkdtempSync(join(pages, '.e2e-'));
const state = join(work, 'state');
const config = join(work, 'wrangler.json');
const key = 'sk-' + randomBytes(32).toString('hex');
const password = randomBytes(16).toString('hex');
const salt = randomBytes(16);
const hash = `pbkdf2$100000$${salt.toString('hex')}$${pbkdf2Sync(password, salt, 100_000, 32, 'sha256').toString('hex')}`;
const model = 'pages-fixture';
const entry = '/home/v1'; // An existing account with entry_path=home must not be shadowed by the new page.
const origin = 'https://client.example.invalid';
const usage = { input_tokens: 10, output_tokens: 5, total_tokens: 15 };
// Generated and used entirely inside the isolated local integration test.
const wechat = { token: randomBytes(12).toString('hex'), key: randomBytes(32), appId: 'wx0123456789abcdef', signingKey: randomBytes(32).toString('hex') };
const legacyManualCode = 'S2A-' + 'F1'.repeat(16);
const legacyDeletedCode = 'S2A-' + 'FE'.repeat(16);
const legacyWechatSeed = randomBytes(16).toString('hex');
const legacyWechatSender = 'openid_legacy_fixture';
const legacyWechatOwner = createHmac('sha256', wechat.signingKey)
  .update('sub2api-wechat-invite-owner:v1\0' + wechat.appId + '\0' + legacyWechatSender).digest('hex');
const legacyWechatCode = 'S2A-' + createHmac('sha256', wechat.signingKey)
  .update('sub2api-wechat-invite-code:v1\0' + legacyWechatOwner + '\0' + legacyWechatSeed).digest('hex').slice(0, 32).toUpperCase();
const inviteHash = (code) => createHash('sha256').update(code).digest('hex');
const shortInvitePattern = /^(?=[A-Za-z0-9]*[A-Z])(?=[A-Za-z0-9]*[a-z])(?=[A-Za-z0-9]*[0-9])[A-Za-z0-9]{6}$/;
const swapCase = (code) => code.replace(/[A-Z]/gi, ch => ch === ch.toUpperCase() ? ch.toLowerCase() : ch.toUpperCase());
const devs = [];
const hits = [];
const gates = new Map();
let pass = 0;

// Never inherit production credentials, proxies, or the machine's Wrangler service registry.
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) =>
  !/^(?:CLOUDFLARE_|CF_|WRANGLER_|MINIFLARE_|HTTPS?_PROXY$|ALL_PROXY$|NODE_OPTIONS$)/i.test(k)));
Object.assign(env, {
  CI: 'true', NO_PROXY: '127.0.0.1,localhost', WRANGLER_SEND_METRICS: 'false',
  WRANGLER_LOG_PATH: join(work, 'logs'), WRANGLER_REGISTRY_PATH: join(work, 'registry'),
  CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV: 'false', CLOUDFLARE_INCLUDE_PROCESS_ENV: 'false',
});

const mock = createServer(async (req, res) => {
  try {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    hits.push({ method: req.method, url: req.url, body });
    if (req.method !== 'POST' || req.url !== '/v1/responses' || body.model !== model) {
      return res.writeHead(400).end('Unexpected mock request');
    }
    if (!body.stream) {
      return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
        id: 'resp_fixture', object: 'response', model, status: 'completed', usage,
        output: [{ id: 'msg_fixture', type: 'message', role: 'assistant', status: 'completed',
          content: [{ type: 'output_text', text: 'fixture-ok', annotations: [] }] }],
      }));
    }
    const tool = { id: 'fc_fixture', type: 'function_call', call_id: 'call_fixture', name: 'lookup_fixture' };
    const emit = (type, fields) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...fields })}\n\n`);
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
    emit('response.created', { response: { id: 'resp_fixture', model, status: 'in_progress' } });
    emit('response.output_item.added', { output_index: 0, item: { ...tool, arguments: '', status: 'in_progress' } });
    emit('response.function_call_arguments.delta', { output_index: 0, item_id: tool.id, delta: '{"id":' });
    const gate = gates.get(body.instructions);
    if (gate) {
      res.once('close', gate.closed.resolve);
      const complete = await gate.promise;
      if (res.destroyed) return;
      // Cancel fixtures must never emit usage, including during cleanup.
      if (!complete) return res.end();
    }
    if (res.destroyed) return;
    emit('response.function_call_arguments.delta', { output_index: 0, item_id: tool.id, delta: '"fixture"}' });
    const done = { ...tool, arguments: '{"id":"fixture"}', status: 'completed' };
    emit('response.output_item.done', { output_index: 0, item: done });
    emit('response.completed', { response: { id: 'resp_fixture', model, status: 'completed', output: [done], usage } });
    res.end('data: [DONE]\n\n');
  } catch {
    if (!res.headersSent) res.writeHead(400);
    res.end();
  }
});

function holdStream(id) {
  const gate = { ...Promise.withResolvers(), closed: Promise.withResolvers() };
  gates.set(id, gate);
  return gate;
}

function check(label) {
  pass++;
  console.log(`PASS ${label}`);
}

async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server.address().port;
}

async function freePort() {
  const server = createServer();
  const port = await listen(server);
  await new Promise((done) => server.close(done));
  return port;
}

function startDev(cwd, args) {
  const proc = spawn(process.execPath, [wrangler, ...args], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
  const dev = { proc, output: '', stopped: false };
  const capture = (chunk) => { dev.output = (dev.output + chunk).slice(-12000); };
  proc.stdout.on('data', capture);
  proc.stderr.on('data', capture);
  proc.once('error', (error) => { capture(error.message); dev.stopped = true; });
  proc.once('exit', () => { dev.stopped = true; });
  devs.push(dev);
  return dev;
}

async function stopDev({ proc, stopped }) {
  if (stopped || !proc.pid) return;
  const exited = once(proc, 'exit').catch(() => {});
  if (process.platform === 'win32') {
    try { execFileSync('taskkill.exe', ['/pid', String(proc.pid), '/T', '/F'], { stdio: 'ignore', timeout: 5000 }); }
    catch { proc.kill(); }
  } else {
    proc.kill('SIGTERM');
  }
  await Promise.race([exited, delay(5000, undefined, { ref: false })]);
}

async function health(base, dev) {
  for (let i = 0; i < 80 && !dev.stopped; i++) {
    try {
      const r = await fetch(base + '/health', { signal: AbortSignal.timeout(1000) });
      if (r.ok && (await r.json()).service === 'sub2api-worker') return;
    } catch { /* Wait for the local listener to finish starting. */ }
    await delay(250);
  }
  throw new Error(`Local /health did not become ready: ${base}`);
}

function request(base, path, options = {}) {
  return fetch(base + path, { redirect: 'manual', signal: AbortSignal.timeout(12000), ...options });
}

async function json(base, path, options, status = 200) {
  const r = await request(base, path, options);
  assert.equal(r.status, status, `${path}: ${(r.ok ? '' : await r.clone().text()).slice(0, 500)}`);
  return r.json();
}

function post(body, headers = {}) {
  return { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) };
}

const bearer = { authorization: `Bearer ${key}` };
const tool = { name: 'lookup_fixture', parameters: { type: 'object', properties: { id: { type: 'string' } } } };
const chat = (label) => ({ model, stream: true,
  messages: [{ role: 'system', content: label }, { role: 'user', content: 'Look up the fixture' }],
  tools: [{ type: 'function', function: tool }],
});
// With an entry prefix the Worker also uses the payload shape to detect Responses.
const native = { model, stream: false, input: [{ role: 'user', content: 'fixture' }] };

async function ui(base, label) {
  for (const [path, location] of [['/', '/home?login=1'], ['/usage', '/home?login=1&next=%2Fusage']]) {
    const r = await request(base, path);
    assert.equal(r.status, 302, label + path);
    assert.equal(r.headers.get('location'), location);
    assert.equal(r.headers.get('cache-control'), 'no-store');
    await r.text();
  }
  // 旧 /login 链接不再提供独立登录页, 重定向到首页弹窗(带 next 时保留)。
  const loginRedirect = await request(base, '/login');
  assert.equal(loginRedirect.status, 302, label + '/login');
  assert.equal(loginRedirect.headers.get('location'), '/home?login=1');
  const deepLogin = await request(base, '/login?next=%2Fprofile');
  assert.equal(deepLogin.headers.get('location'), '/home?login=1&next=%2Fprofile');
  const loginPost = await request(base, '/login', { method: 'POST' });
  assert.equal(loginPost.status, 405);
  const landing = await request(base, '/home?login=1');
  assert.equal(landing.status, 200);
  const landingHtml = await landing.text();
  assert.match(landingHtml, /<title>sub2api · 统一 AI API 网关<\/title>/);
  assert.match((await json(base, '/pages-unknown/path', undefined, 404)).error.message, /Unknown path: \/pages-unknown\/path/);
  // 首页带随机 CSP nonce, 不能逐字比对两域; 用公开服务信息验证 workers/pages 走同一上游。
  const info = await request(base, '/api/info');
  const infoJson = await info.json();
  assert.equal(infoJson.login, '/home?login=1');
  return JSON.stringify(infoJson);
}

async function home(base, label) {
  const page = await request(base, '/home?from=test');
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-type') ?? '', /text\/html/);
  assert.equal(page.headers.get('cache-control'), 'no-store');
  assert.equal(page.headers.get('set-cookie'), null);
  const nonce = page.headers.get('content-security-policy')?.match(/script-src 'nonce-([a-f0-9]{32})'/)?.[1];
  assert.ok(nonce, 'Missing homepage script nonce');
  const markup = await page.text();
  assert.match(markup, /<title>sub2api · 统一 AI API 网关<\/title>/);
  assert.ok(markup.includes('<script nonce="' + nonce + '">'));
  assert.ok(markup.includes('href="/home?login=1" data-home-auth="login"'));
  assert.ok(markup.includes('href="/register" data-home-auth="register"'));
  assert.match(markup, /<dialog[^>]+id="home-auth"/);
  assert.match(markup, /data-auth-switch="register">立即注册/);
  assert.match(markup, /data-auth-switch="login">立即登录/);
  assert.ok(!markup.includes(key) && !markup.includes('admin@example.invalid'));
  const head = await request(base, '/home/', { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(await head.text(), '');
  const method = await request(base, '/home', { method: 'POST' });
  assert.equal(method.status, 405);
  assert.equal(method.headers.get('allow'), 'GET, HEAD, OPTIONS');
  assert.match((await method.json()).error.message, /Method not allowed/);
  await json(base, '/home/not-a-page', undefined, 404);
  check(`${label}: public /home with CSP, method guard, and no wildcard page routing`);
}

async function login(base, user) {
  const r = await request(base, '/api/admin/login', post({ username: user, password }));
  assert.equal(r.status, 200, await r.clone().text());
  const header = r.headers.get('set-cookie') ?? '';
  for (const flag of ['Path=/', 'HttpOnly', 'Secure', 'SameSite=Strict']) assert.ok(header.includes(flag), flag);
  assert.ok(!/\bdomain=/i.test(header));
  assert.ok(header.startsWith('s2a_admin_token='));
  await r.json();
  return header.split(';', 1)[0];
}

async function invitationChecks(direct, viaPages, admins) {
  const invites = '/api/admin/registration-invites';
  const manage = '/api/admin/registration';
  const register = '/api/admin/register';
  const callback = '/api/auth/wechat-invite';
  const qrPath = '/api/auth/wechat-invite-qr';
  const workerHeaders = { cookie: admins.get(direct) };
  const pageHeaders = { cookie: admins.get(viaPages) };
  const create = (body = {}) => json(direct, invites, post(body, workerHeaders), 201);
  const update = (base, path, body, headers, status = 200) => json(base, path, { ...post(body, headers), method: 'PUT' }, status);
  const get = (id, status = 200) => json(viaPages, invites + '/' + id, { headers: pageHeaders }, status);
  const remove = (base, id, headers, status = 200) => json(base, invites + '/' + id + '/record', { method: 'DELETE', headers }, status);
  const removeBatch = (base, ids, headers, status = 200) => json(base, invites, { ...post({ ids }, headers), method: 'DELETE' }, status);
  const byNumber = (number, status = '') => json(viaPages, invites + '?' + new URLSearchParams({ q: String(number), status }).toString(), { headers: pageHeaders });
  const tryRegister = (base, data, ip) => request(base, register, post({ password: 'fixture-password', ...data }, ip ? { 'cf-connecting-ip': ip } : {}));
  const assertStatus = async (pending, status) => {
    const r = await pending;
    assert.equal(r.status, status, 'Registration response: ' + (r.ok ? '' : await r.clone().text()));
    return r.json();
  };

  for (const [label, base] of [['Worker', direct], ['Pages', viaPages]]) {
    const qr = await request(base, qrPath);
    assert.equal(qr.status, 200);
    assert.match(qr.headers.get('content-type') ?? '', /^image\/jpeg$/);
    assert.deepEqual(Buffer.from(await qr.arrayBuffer()), readFileSync(join(worker, 'src/wechat-invite-qr.bin')));
    const standalone = await request(base, '/register');
    assert.match(await standalone.text(), /id="reg-invite-guide"/);
    assert.equal((await request(base, '/registration')).headers.get('location'), '/home?login=1&next=%2Fregistration');
    assert.equal((await request(base, '/registration/v1/models')).status, 401);
    const guestConfig = await json(base, register);
    assert.equal(guestConfig.invite_required, true);
    assert.equal(guestConfig.wechat_invite_configured, true);
    assert.deepEqual(Object.keys(guestConfig).sort(), ['auto_approve', 'enabled', 'invite_required', 'min_password_length', 'wechat_invite_configured']);
    const retired = await request(base, '/api/auth/send-verify-code', { method: 'POST' });
    assert.equal(retired.status, 404);
    const cookie = await login(base, 'pages-settings');
    await json(base, manage, undefined, 401);
    await json(base, manage, { headers: { cookie } }, 403);
    await json(base, invites, undefined, 401);
    await json(base, invites, { headers: { cookie } }, 403);
    await json(base, invites + '/search', post({ q: 'aB3cD7' }, { cookie }), 403);
    await remove(base, 1, {}, 401);
    await remove(base, 1, { cookie }, 403);
    await removeBatch(base, [1, 2], {}, 401);
    await removeBatch(base, [1, 2], { cookie }, 403);
    assert.equal((await request(base, '/registration', { headers: { cookie: admins.get(base) } })).status, 200);
    await update(base, '/api/admin/settings', { settings: { registration_enabled: false } }, { cookie }, 403);
    assert.equal((await json(base, register)).enabled, true);
    check(`${label}: registration menu, private invite API, and same-origin QR`);
  }

  const manual = await create({ email: ' Manual@Example.Invalid ', ip_address: '2001:0DB8:0:0:0:0:0:7', note: 'fixture' });
  assert.match(manual.code, shortInvitePattern);
  assert.equal(manual.display_number, 3);
  assert.notEqual(manual.id, 3);
  assert.equal((await byNumber(3)).invites[0]?.id, manual.id);
  await get(3, 404);
  await assertStatus(tryRegister(direct, { email: 'legacy-deleted@example.invalid', invite_code: legacyDeletedCode }, '198.51.100.73'), 403);
  const detail = (await get(manual.id)).invite;
  assert.equal(detail.display_number, 3);
  assert.equal(detail.email, 'manual@example.invalid');
  assert.equal(detail.ip_address, '2001:db8::7');
  assert.equal(detail.code, manual.code);
  assert.ok(!('code_hash' in detail) && !('wechat_seed' in detail) && !('short_seed' in detail) && !('short_key_id' in detail));
  const list = await request(viaPages, invites, { headers: pageHeaders });
  assert.equal(list.status, 200);
  assert.equal(list.headers.get('cache-control'), 'no-store');
  assert.equal((await list.json()).invites.find(row => row.id === manual.id)?.code, manual.code);
  const search = q => json(viaPages, invites + '/search', post({ q, status: 'ready' }, pageHeaders));
  assert.equal((await search(manual.code)).invites[0]?.id, manual.id);
  assert.equal((await search(swapCase(manual.code))).total, 0);
  const oldManual = (await get(1)).invite;
  assert.equal(oldManual.display_number, 1);
  assert.equal(oldManual.code, null);
  assert.equal(oldManual.code_hint, legacyManualCode.slice(-8));
  assert.equal((await search(legacyManualCode.toLowerCase())).invites[0]?.id, 1);
  assert.equal((await json(viaPages, invites + '?q=' + oldManual.code_hint.toLowerCase(), { headers: pageHeaders })).invites[0]?.id, 1);
  const oldWechat = (await get(2)).invite;
  assert.equal(oldWechat.display_number, 2);
  assert.equal(oldWechat.code, legacyWechatCode);
  await json(direct, invites, post({ email: 'other@example.invalid', ip_address: '2001:db8::7' }, workerHeaders), 409);
  await json(direct, invites, post({ email: 'MANUAL@example.invalid', ip_address: '2001:db8::8' }, workerHeaders), 409);
  await update(viaPages, invites + '/' + manual.id, { email: 'manual@example.invalid', ip_address: '2001:db8::7', note: 'updated' }, pageHeaders);
  assert.equal((await get(manual.id)).invite.note, 'updated');
  await assertStatus(tryRegister(viaPages, { email: 'other@example.invalid', invite_code: manual.code }, '2001:db8::7'), 403);
  await assertStatus(tryRegister(direct, { email: 'manual@example.invalid', invite_code: manual.code }, '2001:db8::8'), 403);
  const revoked = await json(viaPages, invites + '/' + manual.id, { method: 'DELETE', headers: pageHeaders });
  assert.equal(revoked.ok, true);
  const revokedRow = (await get(manual.id)).invite;
  assert.equal(revokedRow.status, 'revoked');
  assert.equal(revokedRow.code, manual.code);
  await assertStatus(tryRegister(direct, { email: 'manual@example.invalid', invite_code: manual.code }, '2001:db8::7'), 403);
  const rebound = await create({ email: 'manual@example.invalid', ip_address: '2001:db8::7' });
  assert.notEqual(rebound.code, manual.code);
  const issued = await Promise.all(Array.from({ length: 8 }, (_, i) => i % 2 ? create() : json(viaPages, invites, post({}, pageHeaders), 201)));
  const codes = [manual.code, rebound.code, ...issued.map(row => row.code)];
  for (const code of codes) assert.match(code, shortInvitePattern);
  assert.equal(new Set(codes).size, codes.length);
  check('Invitation CRUD, exact-code search, concurrent uniqueness, and compatible legacy display');

  await update(viaPages, manage, { enabled: false, auto_approve: false }, pageHeaders);
  await assertStatus(tryRegister(direct, { email: 'closed@example.invalid' }, '198.51.100.7'), 403);
  assert.equal((await json(viaPages, register)).enabled, false);
  await update(viaPages, manage, { enabled: true, auto_approve: false }, pageHeaders);
  await assertStatus(tryRegister(direct, { email: 'missing-invite@example.invalid' }, '198.51.100.7'), 400);
  const approvedLater = await create();
  const firstIp = '198.51.100.31';
  await assertStatus(tryRegister(direct, { email: 'invite@example.invalid', invite_code: swapCase(approvedLater.code) }, firstIp), 403);
  const account = await assertStatus(tryRegister(viaPages, { email: ' Invite@Example.Invalid ', invite_code: ' ' + approvedLater.code + ' ', role: 'admin' }, firstIp), 200);
  assert.equal(account.auto_approved, false);
  const approvedRow = (await get(approvedLater.id)).invite;
  assert.equal(approvedRow.status, 'used');
  assert.equal(approvedRow.email, 'invite@example.invalid');
  assert.equal(approvedRow.ip_address, firstIp);
  await json(direct, '/api/admin/login', post({ username: 'invite@example.invalid', password: 'fixture-password' }), 403);
  await json(direct, invites + '/' + approvedLater.id, { method: 'DELETE', headers: workerHeaders }, 409);
  await update(direct, invites + '/' + approvedLater.id, {}, workerHeaders, 409);
  const newCode = await create();
  await assertStatus(tryRegister(direct, { email: 'user@example.invalid', invite_code: newCode.code }, '198.51.100.7'), 409);
  await assertStatus(tryRegister(direct, { email: 'another@example.invalid', invite_code: newCode.code }, '::ffff:198.51.100.31'), 403);
  assert.equal((await get(newCode.id)).invite.status, 'ready');
  const rollback = await create();
  await assertStatus(tryRegister(direct, { email: 'invite-rollback@example.invalid', invite_code: rollback.code }, '198.51.100.42'), 503);
  assert.equal((await get(rollback.id)).invite.status, 'ready');
  await update(direct, manage, { enabled: true, auto_approve: true }, workerHeaders);
  const race = await Promise.all([
    tryRegister(direct, { email: 'first@example.invalid', invite_code: newCode.code }, '198.51.100.32'),
    tryRegister(viaPages, { email: 'second@example.invalid', invite_code: newCode.code }, '198.51.100.33'),
  ]);
  assert.deepEqual(race.map(r => r.status).sort(), [200, 403]);
  const winner = race[0].ok ? 'first@example.invalid' : 'second@example.invalid';
  const signed = await json(direct, '/api/admin/login', post({ username: winner, password: 'fixture-password' }));
  assert.equal(signed.role, 'user');
  await assertStatus(tryRegister(direct, { email: 'third@example.invalid', invite_code: newCode.code }, '198.51.100.34'), 403);
  check('Registration gate, review, case sensitivity, unique binding, rollback, and concurrent reuse');

  await assertStatus(tryRegister(viaPages, { email: 'legacy-manual@example.invalid', invite_code: legacyManualCode.toLowerCase() }, '198.51.100.36'), 200);
  assert.equal((await get(1)).invite.status, 'used');
  assert.equal((await get(1)).invite.code, null);

  const capped = await Promise.all(Array.from({ length: 13 }, (_, i) => tryRegister(i % 2 ? direct : viaPages,
    { email: 'fixture-rate@example.invalid', invite_code: manual.code }, '2001:db8:3:4::' + (i + 1))));
  assert.ok(capped.every(r => [403, 429].includes(r.status)));
  const limited = capped.filter(r => r.status === 429);
  if (limited.length) {
    assert.equal(capped.filter(r => r.status === 403).length, 12);
  } else {
    // A run that crossed a fixed-window boundary may need one more batch on the same prefix.
    const followUp = await Promise.all(Array.from({ length: 13 }, (_, i) => tryRegister(i % 2 ? viaPages : direct,
      { email: 'fixture-rate@example.invalid', invite_code: manual.code }, '2001:db8:3:4::' + (i + 20))));
    assert.ok(followUp.every(r => [403, 429].includes(r.status)));
    limited.push(...followUp.filter(r => r.status === 429));
  }
  assert.ok(limited.length > 0);
  for (const r of limited) {
    const after = Number(r.headers.get('retry-after'));
    assert.ok(after >= 1 && after <= 600);
    assert.equal(r.headers.get('cache-control'), 'no-store');
  }
  await assertStatus(tryRegister(viaPages, { email: 'fixture-rate@example.invalid', invite_code: manual.code }, '2001:db8:3:5::1'), 403);
  check('Short-code attempts are capped across Worker/Pages and IPv6 addresses sharing a /64');

  // Synthetic provider messages for the local endpoint only; no real WeChat calls or secrets.
  const stamp = String(Math.floor(Date.now() / 1000));
  const nonce = 'local-fixture';
  const signature = (...fields) => createHash('sha1').update([wechat.token, ...fields].sort().join('')).digest('hex');
  const xmlValue = (xml, tag) => xml.match(new RegExp('<' + tag + '>\\s*(?:<!\\[CDATA\\[([\\s\\S]*?)\\]\\]>|([^<]+))</' + tag + '>'))?.slice(1).find(v => v != null);
  async function notify(base, sender, keyword, { badSignature = false, appId = wechat.appId } = {}) {
    const xml = Buffer.from(`<xml><ToUserName>gh_fixture</ToUserName><FromUserName>${sender}</FromUserName><MsgType>text</MsgType><Content><![CDATA[${keyword}]]></Content></xml>`);
    const size = Buffer.alloc(4);
    size.writeUInt32BE(xml.length);
    const plain = Buffer.concat([randomBytes(16), size, xml, Buffer.from(appId)]);
    const pad = 32 - plain.length % 32;
    const cipher = createCipheriv('aes-256-cbc', wechat.key, wechat.key.subarray(0, 16));
    cipher.setAutoPadding(false);
    const blob = Buffer.concat([cipher.update(Buffer.concat([plain, Buffer.alloc(pad, pad)])), cipher.final()]).toString('base64');
    const query = new URLSearchParams({ timestamp: stamp, nonce, msg_signature: badSignature ? '0'.repeat(40) : signature(stamp, nonce, blob) });
    const r = await request(base, callback + '?' + query, { method: 'POST', body: '<xml><Encrypt><![CDATA[' + blob + ']]></Encrypt></xml>' });
    const text = await r.text();
    if (!r.ok || text === 'success') return { status: r.status, text };
    const encrypted = xmlValue(text, 'Encrypt');
    assert.ok(encrypted, 'Expected an encrypted reply');
    assert.equal(xmlValue(text, 'MsgSignature'), signature(xmlValue(text, 'TimeStamp'), nonce, encrypted));
    const decipher = createDecipheriv('aes-256-cbc', wechat.key, wechat.key.subarray(0, 16));
    decipher.setAutoPadding(false);
    const payload = Buffer.concat([decipher.update(Buffer.from(encrypted, 'base64')), decipher.final()]);
    const length = payload.readUInt32BE(16);
    const msg = payload.subarray(20, 20 + length).toString();
    assert.equal(xmlValue(msg, 'ToUserName'), sender);
    return { status: r.status, text: xmlValue(msg, 'Content') };
  }
  const handshake = new URLSearchParams({ timestamp: stamp, nonce, echostr: 'fixture-echo', signature: signature(stamp, nonce) });
  assert.equal(await (await request(direct, callback + '?' + handshake)).text(), 'fixture-echo');
  assert.equal((await notify(direct, 'openid_fixture', '邀请码', { badSignature: true })).status, 403);
  assert.equal((await notify(viaPages, 'openid_fixture', '邀请码', { appId: 'wx1111111111111111' })).status, 403);
  assert.equal((await notify(viaPages, 'openid_fixture', '不是邀请码')).text, 'success');
  const oldReply = (await notify(viaPages, legacyWechatSender, '邀请码')).text;
  assert.equal(oldReply.split('\n')[1], legacyWechatCode);
  await assertStatus(tryRegister(direct, { email: 'legacy-wechat@example.invalid', invite_code: legacyWechatCode.toLowerCase() }, '198.51.100.37'), 200);
  assert.match((await notify(direct, legacyWechatSender, '邀请码')).text, /已使用/);
  const one = (await notify(direct, 'openid_fixture', '邀请码')).text.split('\n')[1];
  assert.match(one, shortInvitePattern);
  assert.equal((await notify(viaPages, 'openid_fixture', '邀请码')).text.split('\n')[1], one);
  const wechatInvite = (await search(one)).invites[0];
  assert.equal(wechatInvite?.source, 'wechat');
  assert.equal(wechatInvite?.code, one);
  await assertStatus(tryRegister(viaPages, { email: 'wechat-invite@example.invalid', invite_code: one }, '198.51.100.35'), 200);
  assert.match((await notify(direct, 'openid_fixture', '邀请码')).text, /已使用/);
  check('Encrypted callback issues six-character codes, repeats the same code, and preserves legacy codes');

  const readyIp = '198.51.100.55';
  const readyEmail = 'prebound-delete@example.invalid';
  const ready = await create({ email: readyEmail, ip_address: readyIp });
  const allBefore = await json(direct, invites, { headers: workerHeaders });
  assert.equal(allBefore.invites.find(row => row.id === ready.id)?.status, 'ready');
  assert.equal((await remove(viaPages, ready.id, pageHeaders)).ok, true);
  const allAfter = await json(viaPages, invites, { headers: pageHeaders });
  assert.equal(allAfter.total, allBefore.total - 1);
  assert.ok(allAfter.invites.every(row => row.id !== ready.id));
  await get(ready.id, 404);
  assert.equal((await search(ready.code)).total, 0);
  assert.equal((await byNumber(ready.display_number)).total, 0);
  await remove(direct, ready.id, workerHeaders, 404);
  await remove(viaPages, Number.MAX_SAFE_INTEGER, pageHeaders, 404);
  await update(direct, invites + '/' + ready.id, {}, workerHeaders, 409);
  await assertStatus(tryRegister(viaPages, { email: readyEmail, invite_code: ready.code }, readyIp), 403);
  const replacement = await create({ email: readyEmail, ip_address: readyIp });
  assert.notEqual(replacement.id, ready.id);
  assert.notEqual(replacement.code, ready.code);
  assert.equal(replacement.display_number, ready.display_number);
  assert.equal((await byNumber(ready.display_number)).invites[0]?.id, replacement.id);
  await assertStatus(tryRegister(direct, { email: readyEmail, invite_code: replacement.code }, readyIp), 200);
  assert.equal((await byNumber(manual.display_number, 'revoked')).total, 1);
  assert.equal((await remove(direct, manual.id, workerHeaders)).ok, true);
  assert.equal((await byNumber(manual.display_number, 'revoked')).total, 0);
  await get(manual.id, 404);
  const audit = await json(direct, '/api/admin/audit?limit=200', { headers: workerHeaders });
  const removalLogs = audit.logs.filter(l => l.resource === 'registration_invite' && l.action === 'delete' && String(l.resource_id) === String(ready.id));
  assert.equal(removalLogs.length, 1);
  assert.equal(removalLogs[0].detail, 'delete_record');
  check('Deleting ready and revoked codes removes them from list, filters, search and detail and frees unused pre-binding');

  const batchPair = { email: 'batch-prebound@example.invalid', ip_address: '198.51.100.74' };
  const batchReady = await create(batchPair);
  const batchRevoked = issued[0];
  await json(direct, invites + '/' + batchRevoked.id, { method: 'DELETE', headers: workerHeaders });
  assert.equal((await get(batchRevoked.id)).invite.status, 'revoked');
  const batchIds = [batchReady.id, batchRevoked.id, replacement.id];
  for (const ids of [[], [batchReady.id, 0], [String(batchReady.id)], [0.5], Array(51).fill(batchReady.id)]) {
    await removeBatch(direct, ids, workerHeaders, 400);
  }
  assert.equal((await get(batchReady.id)).invite.status, 'ready');
  const numbers = [batchReady, batchRevoked, replacement].map(row => row.display_number).sort((a, b) => a - b);
  const absent = Number.MAX_SAFE_INTEGER;
  const deletes = await removeBatch(viaPages, [...batchIds, batchReady.id, absent], pageHeaders);
  assert.deepEqual(deletes, { ok: true, deleted: 3, skipped: 1 });
  for (const id of batchIds) await get(id, 404);
  for (const number of numbers) assert.equal((await byNumber(number)).total, 0);
  assert.equal((await json(direct, '/api/admin/login', post({ username: readyEmail, password: 'fixture-password' }))).role, 'user');
  await json(direct, invites, post({ email: readyEmail, ip_address: '198.51.100.75' }, workerHeaders), 409);
  await json(viaPages, invites, post({ email: 'batch-old-ip@example.invalid', ip_address: readyIp }, pageHeaders), 409);
  await assertStatus(tryRegister(viaPages, { email: batchPair.email, invite_code: batchReady.code }, batchPair.ip_address), 403);
  await assertStatus(tryRegister(direct, { email: 'batch-revoked@example.invalid', invite_code: batchRevoked.code }, '198.51.100.76'), 403);
  const batchAudit = await json(direct, '/api/admin/audit?limit=200', { headers: workerHeaders });
  const batchLog = batchAudit.logs.find(l => l.resource === 'registration_invite' && l.action === 'delete' && l.detail.startsWith('delete_records '));
  assert.ok(batchLog);
  assert.equal(batchLog.resource_id, '3 ids');
  assert.deepEqual(JSON.parse(batchLog.detail.slice('delete_records '.length)).sort((a, b) => a - b), [...batchIds].sort((a, b) => a - b));
  check('Batch deletion validates input, skips stale IDs, invalidates unused codes, and preserves used accounts and bindings');

  const firstFill = await create(batchPair);
  assert.equal(firstFill.display_number, numbers[0]);
  const otherFills = await Promise.all([create(), json(viaPages, invites, post({}, pageHeaders), 201)]);
  assert.deepEqual(otherFills.map(row => row.display_number).sort((a, b) => a - b), numbers.slice(1));
  const filled = [firstFill, ...otherFills];
  assert.equal(new Set(filled.map(row => row.id)).size, filled.length);
  assert.equal(new Set(filled.map(row => row.code)).size, filled.length);
  for (const row of filled) {
    assert.ok(!batchIds.includes(row.id));
    assert.ok(![batchReady.code, batchRevoked.code, replacement.code].includes(row.code));
    assert.equal((await byNumber(row.display_number)).invites[0]?.id, row.id);
  }
  assert.deepEqual(await removeBatch(direct, batchIds, workerHeaders), { ok: true, deleted: 0, skipped: 3 });
  for (const row of filled) assert.equal((await get(row.id)).invite.code, row.code);
  check('New invitations fill the lowest vacant numbers concurrently without reviving codes or reusing internal IDs');

  const winnerIp = race[0].ok ? '198.51.100.32' : '198.51.100.33';
  assert.equal((await remove(viaPages, newCode.id, pageHeaders)).ok, true);
  await get(newCode.id, 404);
  assert.equal((await json(direct, '/api/admin/login', post({ username: winner, password: 'fixture-password' }))).role, 'user');
  await json(direct, invites, post({ email: winner, ip_address: '198.51.100.61' }, workerHeaders), 409);
  await json(viaPages, invites, post({ email: 'same-used-ip@example.invalid', ip_address: winnerIp }, pageHeaders), 409);
  await assertStatus(tryRegister(direct, { email: 'deleted-used-code@example.invalid', invite_code: newCode.code }, '198.51.100.62'), 403);
  assert.equal((await remove(direct, 1, workerHeaders)).ok, true);
  await get(1, 404);
  assert.equal((await json(viaPages, invites + '/search', post({ q: legacyManualCode, status: 'used' }, pageHeaders))).total, 0);
  assert.equal((await remove(viaPages, wechatInvite.id, pageHeaders)).ok, true);
  await get(wechatInvite.id, 404);
  assert.match((await notify(direct, 'openid_fixture', '邀请码')).text, /已使用/);
  const pendingSender = 'openid_delete_fixture';
  const wxOldCode = (await notify(direct, pendingSender, '邀请码')).text.split('\n')[1];
  assert.match(wxOldCode, shortInvitePattern);
  const wxPending = (await search(wxOldCode)).invites[0];
  assert.ok(wxPending);
  assert.equal((await remove(viaPages, wxPending.id, pageHeaders)).ok, true);
  const wxNewCode = (await notify(viaPages, pendingSender, '邀请码')).text.split('\n')[1];
  assert.match(wxNewCode, shortInvitePattern);
  assert.notEqual(wxNewCode, wxOldCode);
  await get(wxPending.id, 404);
  const wxReplacement = (await search(wxNewCode)).invites[0];
  assert.notEqual(wxReplacement?.id, wxPending.id);
  assert.equal(wxReplacement?.display_number, wxPending.display_number);
  assert.equal((await byNumber(wxPending.display_number)).invites[0]?.id, wxReplacement?.id);
  check('Deleting used codes preserves the account, email/IP and WeChat owner; unused WeChat codes may be reissued under the same number');

  const racing = await create();
  const racingEmail = 'delete-race@example.invalid', racingIp = '198.51.100.63';
  const [registration, removal] = await Promise.all([
    tryRegister(direct, { email: racingEmail, invite_code: racing.code }, racingIp), remove(viaPages, racing.id, pageHeaders),
  ]);
  assert.equal(removal.ok, true);
  assert.ok([200, 403].includes(registration.status), 'Unexpected status: ' + registration.status);
  await get(racing.id, 404);
  if (registration.ok) {
    assert.equal((await json(direct, '/api/admin/login', post({ username: racingEmail, password: 'fixture-password' }))).role, 'user');
    await json(direct, invites, post({ email: racingEmail, ip_address: racingIp }, workerHeaders), 409);
  } else {
    await create({ email: racingEmail, ip_address: racingIp });
  }
  await assertStatus(tryRegister(viaPages, { email: 'delete-race-reuse@example.invalid', invite_code: racing.code }, '198.51.100.64'), 403);
  check('Deleting and redeeming an invitation concurrently always leaves the deleted code unusable');

  const deleted = await json(viaPages, '/api/admin/users/' + account.id, { method: 'DELETE', headers: pageHeaders });
  assert.equal(deleted.ok, true);
  assert.equal((await get(approvedLater.id)).invite.status, 'used');
  await json(direct, '/api/admin/login', post({ username: 'invite@example.invalid', password: 'fixture-password' }), 401);
  check('User deletion works without the retired tables and retains the used invitation binding');
}

async function logFor(base, cookie, id) {
  for (let i = 0; i < 30; i++) {
    const result = await json(base, '/api/admin/usage?limit=1&status=success&keyword=' + encodeURIComponent(id), { headers: { cookie } });
    assert.equal(result.limit, 1);
    if (result.total > 0) {
      assert.equal(result.total, 1);
      assert.equal(result.logs[0].request_id, id);
      assert.equal(result.logs[0].account_id, 1);
      return result.logs[0];
    }
    await delay(100);
  }
  assert.fail('No settled usage log for ' + id);
}

function events(text) {
  return text.split(/\r?\n/).filter((line) => line.startsWith('data: '))
    .map((line) => line.slice(6)).filter((line) => line !== '[DONE]').map((line) => JSON.parse(line));
}

async function readToolStart(reader, decoder) {
  let text = '';
  while (!text.includes('lookup_fixture')) {
    const part = await reader.read();
    assert.ok(!part.done, 'stream ended before tool name');
    text += decoder.decode(part.value, { stream: true });
  }
  return text;
}

async function tryNative(base, prefix, id) {
  for (let tries = 0; tries < 20; tries++) {
    const r = await request(base, prefix + '/responses', post(native, { ...bearer, 'x-request-id': id }));
    const body = await r.json();
    if (r.status === 200) {
      assert.equal(body.output?.[0]?.content?.[0]?.text, 'fixture-ok');
      return true;
    }
    assert.equal(r.status, 503, JSON.stringify(body));
    assert.equal(body.error?.code, 'entry_account_unavailable');
    await delay(75);
  }
  return false;
}

async function observeCancellation(front, other, cookie, label) {
  const prefix = '/cancel-' + label.toLowerCase() + '/v1';
  const id = 'pages-cancel-' + label;
  const before = await json(other, '/user/balance', { headers: bearer });
  const gate = holdStream(id);
  const abort = new AbortController();
  try {
    const res = await request(front, prefix + '/chat/completions', {
      ...post(chat(id), { ...bearer, 'x-request-id': id }),
      signal: AbortSignal.any([abort.signal, AbortSignal.timeout(12000)]),
    });
    assert.equal(res.status, 200, res.ok ? '' : await res.text());
    await readToolStart(res.body.getReader(), new TextDecoder());
    abort.abort();

    const upstreamClosed = await Promise.race([gate.closed.promise.then(() => true), delay(1200, false)]);
    const slotReleased = await tryNative(other, prefix, 'resume-' + id);
    const { logs, total } = await json(other, '/api/admin/usage?status=success&keyword=' + encodeURIComponent(id), { headers: { cookie } });
    assert.ok(total <= 1, 'Duplicate cancellation settlement');
    assert.ok(logs.every((row) => row.actual_cost === 0), 'Canceled fixture was charged before usage arrived');
    const after = await json(other, '/user/balance', { headers: bearer });
    const expectedDebit = slotReleased ? 20_000 : 0;
    assert.equal(Math.round((before.balance - after.balance) * 1e8), expectedDebit);
    assert.equal(Math.round((after.quota_used - before.quota_used) * 1e8), expectedDebit);
    assert.equal(hits.filter((hit) => hit.body.instructions === id).length, 1);
    return { upstreamClosed, slotReleased, logCount: total };
  } finally {
    abort.abort();
    gate.resolve(false);
  }
}

async function main() {
  const mockPort = await listen(mock);
  const workerPort = await freePort();
  const pagesPort = await freePort();
  const direct = `http://127.0.0.1:${workerPort}`;
  const viaPages = `http://127.0.0.1:${pagesPort}`;
  writeFileSync(config, JSON.stringify({
    name: 'sub2api-worker-local', main: join(worker, 'src/index.ts'),
    compatibility_date: '2025-01-01', compatibility_flags: ['nodejs_compat'],
    d1_databases: [{ binding: 'DB', database_name: 'sub2api-pages-e2e', database_id: randomUUID() }],
    kv_namespaces: [{ binding: 'KV', id: randomBytes(16).toString('hex') }],
    durable_objects: { bindings: [{ name: 'ACCOUNT_COORDINATOR', class_name: 'AccountCoordinator' }] },
    migrations: [{ tag: 'v1', new_sqlite_classes: ['AccountCoordinator'] }],
    vars: {
      ADMIN_JWT_SECRET: randomBytes(32).toString('hex'), CORS_ALLOWED_ORIGINS: origin, MODELS_LIST_MODE: 'local',
      REGISTRATION_INVITE_SECRET: randomBytes(32).toString('hex'),
      WECHAT_INVITE_TOKEN: wechat.token, WECHAT_INVITE_AES_KEY: wechat.key.toString('base64').slice(0, -1),
      WECHAT_INVITE_APP_ID: wechat.appId, WECHAT_INVITE_SIGNING_KEY: wechat.signingKey,
    },
  }));
  const schema = (name) => readFileSync(join(worker, 'schema', name), 'utf8');
  const base = schema('schema.sql');
  const viewAt = base.indexOf('DROP VIEW IF EXISTS v_api_key_auth;');
  assert.ok(viewAt >= 0);
  const sql = join(work, 'fixture.sql');
  writeFileSync(sql, [base.slice(0, viewAt), schema('schema-platform-routing.sql'), base.slice(viewAt),
    schema('schema-entry-path.sql'), schema('schema-roles.sql'), schema('schema-admin.sql'),
    schema('schema-registration-invites.sql'), `
    INSERT INTO registration_invites (id, code_hash, code_hint, wechat_owner, wechat_seed, created_at, updated_at) VALUES
      (1, '${inviteHash(legacyManualCode)}', '${legacyManualCode.slice(-8)}', NULL, NULL, datetime('now'), datetime('now')),
      (2, '${inviteHash(legacyWechatCode)}', '${legacyWechatCode.slice(-8)}', '${legacyWechatOwner}', '${legacyWechatSeed}', datetime('now'), datetime('now')),
      (3, '${inviteHash(legacyDeletedCode)}', '${legacyDeletedCode.slice(-8)}', NULL, NULL, datetime('now'), datetime('now'));
    UPDATE registration_invites SET revoked_at = datetime('now') WHERE id = 3;
    `, schema('schema-registration-invite-short-codes.sql'), schema('schema-registration-invite-short-codes.sql'),
    schema('schema-registration-invite-deletions.sql'), schema('schema-registration-invite-deletions.sql'), `
    INSERT INTO registration_invite_deletions (invite_id, deleted_at) VALUES (3, datetime('now'));
    `, schema('schema-registration-invite-numbers.sql'), schema('schema-registration-invite-numbers.sql'), `
    INSERT INTO roles (code, name, menus) VALUES ('settings_probe', 'Settings fixture', '["settings"]');
    INSERT INTO users (id, email, username, password_hash, role, balance) VALUES
      (1, 'admin@example.invalid', 'pages-admin', '${hash}', 'admin', 10000000000),
      (2, 'user@example.invalid', 'pages-user', '${hash}', 'user', 10000000000),
      (3, 'settings@example.invalid', 'pages-settings', '${hash}', 'settings_probe', 0);
    INSERT INTO groups (id, name, platform) VALUES (1, 'pages-test', 'openai');
    INSERT INTO api_keys (id, user_id, key, group_id, quota) VALUES (1, 2, '${key}', 1, 5000000000);
    INSERT INTO accounts (id, name, platform, protocol, credentials, base_url, entry_path, concurrency, model_index, priority) VALUES
      (1, 'local-mock', 'openai', 'openai-responses', '{"api_key":"sk-pages-local-mock"}',
       'http://127.0.0.1:${mockPort}', 'home', 1, '["${model}"]', 10),
      (2, 'local-cancel-worker', 'openai', 'openai-responses', '{"api_key":"sk-pages-local-mock"}',
       'http://127.0.0.1:${mockPort}', 'cancel-worker', 1, NULL, 100),
      (3, 'local-cancel-pages', 'openai', 'openai-responses', '{"api_key":"sk-pages-local-mock"}',
       'http://127.0.0.1:${mockPort}', 'cancel-pages', 1, NULL, 100),
      (4, 'local-legacy-registration', 'openai', 'openai-responses', '{"api_key":"sk-pages-local-mock"}',
       'http://127.0.0.1:${mockPort}', 'registration', 1, '["${model}"]', 1);
    INSERT INTO account_groups (account_id, group_id) VALUES (1, 1), (2, 1), (3, 1), (4, 1);
    INSERT INTO model_pricing (account_id, model, input_price, output_price) VALUES (0, '${model}', 1000, 2000);
    CREATE TRIGGER fixture_reject_user BEFORE INSERT ON users
      WHEN NEW.email = 'invite-rollback@example.invalid'
      BEGIN SELECT RAISE(ABORT, 'fixture-only account insertion error'); END;
  `].join('\n'));
  execFileSync(process.execPath, [wrangler, 'd1', 'execute', 'DB', '-c', config, '--local', '--persist-to', state, '--file', sql, '-y'],
    { env, cwd: work, stdio: 'pipe', timeout: 45000 });

  const workerDev = startDev(work, ['dev', '-c', config, '--local', '--persist-to', state,
    '--ip', '127.0.0.1', '--port', String(workerPort), '--inspector-port', '0']);
  await health(direct, workerDev);
  const pagesDev = startDev(pages, ['pages', 'dev', '--ip', '127.0.0.1', '--port', String(pagesPort), '--inspector-port', '0']);
  await health(viaPages, pagesDev);
  check('Worker and Pages are both reachable through Wrangler dev');

  const admins = new Map();
  const html = [];
  for (const [label, baseUrl] of [['Worker', direct], ['Pages', viaPages]]) {
    html.push(await ui(baseUrl, label));
    await home(baseUrl, label);
    assert.equal((await request(baseUrl, '/register')).status, 200);
    assert.equal((await json(baseUrl, '/api/admin/usage', undefined, 401)).error.message.length > 0, true);
    const admin = await login(baseUrl, 'pages-admin');
    const user = await login(baseUrl, 'pages-user');
    admins.set(baseUrl, admin);
    assert.equal((await json(baseUrl, '/api/admin/me', { headers: { cookie: admin } })).is_admin, true);
    await json(baseUrl, '/api/admin/usage', { headers: { cookie: user } }, 403);
    assert.equal((await request(baseUrl, '/usage', { headers: { cookie: admin } })).status, 200);
    const logout = await request(baseUrl, '/api/admin/logout', { method: 'POST', headers: { cookie: user } });
    assert.equal(logout.status, 200);
    assert.match(logout.headers.get('set-cookie') ?? '', /Max-Age=0/);
    check(`${label}: relative redirects, login, logout and role permissions`);

    const opts = await request(baseUrl, '/v1/models', { method: 'OPTIONS', headers: { origin, 'access-control-request-method': 'GET' } });
    assert.equal(opts.status, 204);
    assert.equal(opts.headers.get('access-control-allow-origin'), origin);
    assert.equal((await request(baseUrl, '/v1/models', { method: 'OPTIONS', headers: { origin: 'https://other.example.invalid' } })).headers.get('access-control-allow-origin'), null);
    await json(baseUrl, '/v1/models', undefined, 401);
    assert.ok((await json(baseUrl, '/v1/models', { headers: bearer })).data.some((item) => item.id === model));
    const balance = await json(baseUrl, entry + '/user/balance', { headers: bearer });
    assert.equal(balance.balance, 100);
    assert.equal(balance.user_id, 2);
    check(`${label}: CORS, API key auth, model list and prefixed balance`);
  }
  assert.equal(html[0], html[1]);
  check('Pages does not serve a static copy of the console');
  await invitationChecks(direct, viaPages, admins);

  for (const [label, front, other] of [['Worker', direct, viaPages], ['Pages', viaPages, direct]]) {
    const before = await json(other, '/user/balance', { headers: bearer });
    const id = 'pages-chat-' + label;
    const gate = holdStream(id);
    const pending = await request(front, entry + '/chat/completions', post(chat(id), { ...bearer, 'x-request-id': id }));
    assert.equal(pending.status, 200, pending.ok ? '' : await pending.text());
    assert.match(pending.headers.get('content-type') ?? '', /text\/event-stream/);
    const reader = pending.body.getReader();
    const decoder = new TextDecoder();
    let text;
    try {
      text = await readToolStart(reader, decoder);
      const blocked = await json(other, entry + '/responses', post(native, { ...bearer, 'x-request-id': 'busy-' + label }), 503);
      assert.equal(blocked.error.code, 'entry_account_unavailable');
    } finally {
      gate.resolve(true);
    }
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      text += decoder.decode(part.value, { stream: true });
    }
    text += decoder.decode();
    const frames = events(text);
    const calls = frames.flatMap((f) => f.choices?.[0]?.delta?.tool_calls ?? []);
    assert.ok(calls.some((call) => call.id === 'call_fixture' && call.function?.name === 'lookup_fixture'));
    assert.deepEqual(JSON.parse(calls.map((call) => call.function?.arguments ?? '').join('')), { id: 'fixture' });
    assert.ok(frames.some((f) => f.choices?.[0]?.finish_reason === 'tool_calls'));
    assert.match(text, /data: \[DONE\]/);
    assert.equal(hits.filter((hit) => hit.body.instructions === id).length, 1);
    const hit = hits.find((item) => item.body.instructions === id);
    assert.equal(hit.url, '/v1/responses');
    assert.equal(hit.body.tools[0].name, 'lookup_fixture');
    assert.ok(hit.body.input.some((item) => item.role === 'user'));
    check(`${label}: incremental SSE, tool payload, final event, and shared concurrency limit`);

    const log = await logFor(other, admins.get(other), id);
    assert.equal(log.input_tokens, 10);
    assert.equal(log.output_tokens, 5);
    assert.equal(log.actual_cost, 0.0002);
    const after = await json(front, '/user/balance', { headers: bearer });
    assert.equal(Math.round((before.balance - after.balance) * 1e8), 20_000);
    assert.equal(Math.round((after.quota_used - before.quota_used) * 1e8), 20_000);
    // Log visibility can precede the durable slot release; wait for the same account to accept a new request.
    const nextId = 'pages-native-' + label;
    assert.ok(await tryNative(other, entry, nextId), 'Slot was not released after a completed stream');
    assert.equal((await logFor(front, admins.get(front), nextId)).actual_cost, 0.0002);
    check(`${label}: cross-entry usage log, single debit, slot release and native response`);
  }

  for (const [label, front] of [['Worker', direct], ['Pages', viaPages]]) {
    const body = { model, stream: true, max_tokens: 100, messages: [{ role: 'user', content: 'fixture' }],
      tools: [{ name: tool.name, input_schema: tool.parameters }] };
    const r = await request(front, entry + '/messages', post(body, { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'x-request-id': 'pages-messages-' + label }));
    assert.equal(r.status, 200, r.ok ? '' : await r.text());
    const frames = events(await r.text());
    assert.ok(frames.some((f) => f.content_block?.name === tool.name && f.content_block?.id === 'call_fixture'));
    assert.deepEqual(JSON.parse(frames.filter((f) => f.delta?.type === 'input_json_delta').map((f) => f.delta.partial_json).join('')), { id: 'fixture' });
    assert.ok(frames.some((f) => f.delta?.stop_reason === 'tool_use'));
    assert.ok(frames.some((f) => f.type === 'message_stop'));
    await logFor(front, admins.get(front), 'pages-messages-' + label);
    check(`${label}: Anthropic tool stream and settlement`);
  }

  const directCancel = await observeCancellation(direct, viaPages, admins.get(viaPages), 'Worker');
  const pagesCancel = await observeCancellation(viaPages, direct, admins.get(direct), 'Pages');
  console.log('Cancellation baseline (local, before upstream usage): ' + JSON.stringify({ Worker: directCancel, Pages: pagesCancel }));
  assert.deepEqual(pagesCancel, directCancel, 'Pages changed the local cancellation baseline');
  check('Canceling an in-progress stream matches the direct Worker baseline and does not debit usage');
}

try {
  await main();
  console.log(`Local dual-entry E2E: ${pass} groups passed`);
} catch (error) {
  console.error(error);
  for (const dev of devs) console.error(dev.output.slice(-3500));
  process.exitCode = 1;
} finally {
  for (const gate of gates.values()) gate.resolve(false);
  for (const dev of [...devs].reverse()) await stopDev(dev);
  if (mock.listening) {
    mock.closeAllConnections();
    await new Promise((done) => mock.close(done));
  }
  rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
