import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { Buffer } from 'node:buffer';
import { issueWechatInvite, registrationInviteKey, wechatInviteSigningKey } from './registration-invites';
import type { Env } from './types';

const MAX_XML_BYTES = 64 * 1024;
const SIGNATURE_WINDOW_SECONDS = 300;

function config(env: Env) {
  const token = String(env.WECHAT_INVITE_TOKEN ?? '').trim();
  const aes = String(env.WECHAT_INVITE_AES_KEY ?? '').trim();
  const appId = String(env.WECHAT_INVITE_APP_ID ?? '').trim();
  const signingKey = wechatInviteSigningKey(env);
  if (!/^[A-Za-z0-9]{16,32}$/.test(token) || !/^[A-Za-z0-9+/]{43}$/.test(aes) ||
      !/^wx[A-Za-z0-9]{16}$/.test(appId) || !signingKey) return null;
  const key = Buffer.from(aes + '=', 'base64');
  if (key.length !== 32 || key.toString('base64') !== aes + '=') return null;
  return { token, key, appId, signingKey };
}

export function wechatInviteConfigured(env: Env): boolean {
  return registrationInviteKey(env) !== null && config(env) !== null;
}

function signature(...parts: string[]): string {
  // SHA-1 is the provider's message envelope format. It is not used for password storage.
  return createHash('sha1').update(parts.sort().join('')).digest('hex');
}

function matchesSignature(expected: string, actual: string): boolean {
  return /^[0-9a-f]{40}$/.test(actual) && timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(actual, 'hex'));
}

function openEnvelope(key: Buffer, appId: string, encrypted: string): string {
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(encrypted)) throw new Error('Invalid envelope');
  const cipherText = Buffer.from(encrypted, 'base64');
  if (!cipherText.length || cipherText.length % 32 !== 0) throw new Error('Invalid envelope');
  const decipher = createDecipheriv('aes-256-cbc', key, key.subarray(0, 16));
  decipher.setAutoPadding(false);
  const plain = Buffer.concat([decipher.update(cipherText), decipher.final()]);
  const pad = plain[plain.length - 1];
  if (pad < 1 || pad > 32 || !plain.subarray(plain.length - pad).every((byte: number) => byte === pad)) {
    throw new Error('Invalid envelope');
  }
  const payload = plain.subarray(0, plain.length - pad);
  if (payload.length < 20) throw new Error('Invalid envelope');
  const size = payload.readUInt32BE(16);
  if (size > payload.length - 20 || payload.subarray(20 + size).toString('utf8') !== appId) throw new Error('Invalid recipient');
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(payload.subarray(20, 20 + size));
}

function sealEnvelope(key: Buffer, appId: string, xml: string): string {
  const message = Buffer.from(xml, 'utf8');
  const size = Buffer.alloc(4);
  size.writeUInt32BE(message.length);
  const plain = Buffer.concat([randomBytes(16), size, message, Buffer.from(appId)]);
  const pad = 32 - plain.length % 32;
  const cipher = createCipheriv('aes-256-cbc', key, key.subarray(0, 16));
  cipher.setAutoPadding(false);
  return Buffer.concat([cipher.update(Buffer.concat([plain, Buffer.alloc(pad, pad)])), cipher.final()]).toString('base64');
}

function xmlField(xml: string, name: string): string {
  // Read text/CDATA only. No XML entity expansion, DTD, URL resolution or XML attributes.
  const matches = [...xml.matchAll(new RegExp('<' + name + '>\\s*(?:<!\\[CDATA\\[([\\s\\S]*?)\\]\\]>|([^<]*))\\s*</' + name + '>', 'g'))];
  return matches.length === 1 ? (matches[0][1] ?? matches[0][2]).trim() : '';
}

function isXml(body: string): boolean {
  return /^(?:<\?xml[^>]*\?>\s*)?<xml>[\s\S]*<\/xml>$/.test(body) && !/<!\s*(?:DOCTYPE|ENTITY)/i.test(body);
}

async function readEnvelope(req: Request): Promise<string | null> {
  if (!req.body || Number(req.headers.get('content-length')) > MAX_XML_BYTES) return null;
  const reader = req.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false });
  let size = 0;
  let body = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return (body + decoder.decode()).trim();
      size += value.byteLength;
      if (size > MAX_XML_BYTES) { await reader.cancel(); return null; }
      body += decoder.decode(value, { stream: true });
    }
  } finally { reader.releaseLock(); }
}

function reply(body: string, status = 200, type = 'text/plain; charset=utf-8'): Response {
  return new Response(body, { status, headers: { 'cache-control': 'no-store', 'content-type': type, 'x-content-type-options': 'nosniff' } });
}

export async function handleWechatInvite(req: Request, env: Env): Promise<Response> {
  if (req.method !== 'GET' && req.method !== 'POST') return new Response(null, { status: 405, headers: { allow: 'GET, POST' } });
  const opts = config(env);
  if (!opts) return reply('Unavailable', 503);
  const q = new URL(req.url).searchParams;
  const timestamp = q.get('timestamp') ?? '';
  const nonce = q.get('nonce') ?? '';
  const now = Math.floor(Date.now() / 1000);
  if (!/^\d{10,11}$/.test(timestamp) || Math.abs(Number(timestamp) - now) > SIGNATURE_WINDOW_SECONDS || !/^[A-Za-z0-9_-]{1,64}$/.test(nonce)) {
    return reply('Forbidden', 403);
  }
  const msgSignature = q.get('msg_signature') ?? '';
  try {
    if (req.method === 'GET') {
      const echo = q.get('echostr') ?? '';
      if (!echo || echo.length > 1024) return reply('Bad request', 400);
      if (msgSignature) {
        if (!matchesSignature(signature(opts.token, timestamp, nonce, echo), msgSignature)) return reply('Forbidden', 403);
        return reply(openEnvelope(opts.key, opts.appId, echo));
      }
      if (!matchesSignature(signature(opts.token, timestamp, nonce), q.get('signature') ?? '')) return reply('Forbidden', 403);
      return reply(echo);
    }

    // In compatibility mode accept only the encrypted part. Never trust plaintext POST messages.
    if (!/^[0-9a-f]{40}$/.test(msgSignature)) return reply('Forbidden', 403);
    const raw = await readEnvelope(req);
    if (raw === null) return reply('Bad request', 400);
    const encrypted = isXml(raw) ? xmlField(raw, 'Encrypt') : '';
    if (!encrypted || !matchesSignature(signature(opts.token, timestamp, nonce, encrypted), msgSignature)) return reply('Forbidden', 403);
    const xml = openEnvelope(opts.key, opts.appId, encrypted).trim();
    if (!isXml(xml)) return reply('Bad request', 400);
    if (xmlField(xml, 'MsgType') !== 'text' || xmlField(xml, 'Content') !== '邀请码') return reply('success');
    const from = xmlField(xml, 'FromUserName');
    const to = xmlField(xml, 'ToUserName');
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(from) || !/^[A-Za-z0-9_-]{1,128}$/.test(to)) return reply('Bad request', 400);

    let text: string;
    try {
      const invite = await issueWechatInvite(env.DB, opts.appId, from, opts.signingKey, registrationInviteKey(env));
      text = invite.status === 'closed' ? '网站暂未开放注册。' : invite.status === 'used' ? '你的邀请码已使用。如账号待审核，请等管理员启用后再登录。' :
        '你的注册邀请码：\n' + invite.code + '\n\n请回到网站填写邀请码和邮箱。' +
        (invite.code.length === 6 ? '六位邀请码区分大小写。' : '') + '邀请码仅可用一次，注册成功后绑定当次 IP 和邮箱。请勿转发。';
    } catch {
      text = '邀请码服务暂不可用，请稍后重新发送「邀请码」。';
    }
    const stamp = String(Math.floor(Date.now() / 1000));
    // from/to are restricted identifiers. Reply content is generated locally, not user XML.
    const answer = `<xml><ToUserName>${from}</ToUserName><FromUserName>${to}</FromUserName><CreateTime>${stamp}</CreateTime><MsgType>text</MsgType><Content><![CDATA[${text}]]></Content></xml>`;
    const sealed = sealEnvelope(opts.key, opts.appId, answer);
    return reply(`<xml><Encrypt><![CDATA[${sealed}]]></Encrypt><MsgSignature><![CDATA[${signature(opts.token, stamp, nonce, sealed)}]]></MsgSignature><TimeStamp>${stamp}</TimeStamp><Nonce><![CDATA[${nonce}]]></Nonce></xml>`, 200, 'application/xml; charset=utf-8');
  } catch {
    return reply('Forbidden', 403);
  }
}
