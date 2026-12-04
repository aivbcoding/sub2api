// Local-only integration: node sub2api/pages/test/local-e2e.mjs (Node 22+, worker dependencies installed).
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { pbkdf2Sync, randomBytes, randomUUID } from 'node:crypto';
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
  for (const [path, location] of [['/', '/login'], ['/usage', '/login?next=%2Fusage']]) {
    const r = await request(base, path);
    assert.equal(r.status, 302, label + path);
    assert.equal(r.headers.get('location'), location);
    assert.equal(r.headers.get('cache-control'), 'no-store');
    await r.text();
  }
  const loginPage = await request(base, '/login');
  assert.equal(loginPage.status, 200);
  const html = await loginPage.text();
  assert.match(html, /<title>sub2api 管理后台<\/title>/);
  assert.match((await json(base, '/pages-unknown/path', undefined, 404)).error.message, /Unknown path: \/pages-unknown\/path/);
  return html;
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
  assert.ok(markup.includes('href="/login" data-home-auth="login"'));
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
    vars: { ADMIN_JWT_SECRET: randomBytes(32).toString('hex'), CORS_ALLOWED_ORIGINS: origin, MODELS_LIST_MODE: 'local' },
  }));
  const schema = (name) => readFileSync(join(worker, 'schema', name), 'utf8');
  const base = schema('schema.sql');
  const viewAt = base.indexOf('DROP VIEW IF EXISTS v_api_key_auth;');
  assert.ok(viewAt >= 0);
  const sql = join(work, 'fixture.sql');
  writeFileSync(sql, [base.slice(0, viewAt), schema('schema-platform-routing.sql'), base.slice(viewAt),
    schema('schema-entry-path.sql'), schema('schema-roles.sql'), schema('schema-admin.sql'), `
    INSERT INTO users (id, email, username, password_hash, role, balance) VALUES
      (1, 'admin@example.invalid', 'pages-admin', '${hash}', 'admin', 10000000000),
      (2, 'user@example.invalid', 'pages-user', '${hash}', 'user', 10000000000);
    INSERT INTO groups (id, name, platform) VALUES (1, 'pages-test', 'openai');
    INSERT INTO api_keys (id, user_id, key, group_id, quota) VALUES (1, 2, '${key}', 1, 5000000000);
    INSERT INTO accounts (id, name, platform, protocol, credentials, base_url, entry_path, concurrency, model_index, priority) VALUES
      (1, 'local-mock', 'openai', 'openai-responses', '{"api_key":"sk-pages-local-mock"}',
       'http://127.0.0.1:${mockPort}', 'home', 1, '["${model}"]', 10),
      (2, 'local-cancel-worker', 'openai', 'openai-responses', '{"api_key":"sk-pages-local-mock"}',
       'http://127.0.0.1:${mockPort}', 'cancel-worker', 1, NULL, 100),
      (3, 'local-cancel-pages', 'openai', 'openai-responses', '{"api_key":"sk-pages-local-mock"}',
       'http://127.0.0.1:${mockPort}', 'cancel-pages', 1, NULL, 100);
    INSERT INTO account_groups (account_id, group_id) VALUES (1, 1), (2, 1), (3, 1);
    INSERT INTO model_pricing (account_id, model, input_price, output_price) VALUES (0, '${model}', 1000, 2000);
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
