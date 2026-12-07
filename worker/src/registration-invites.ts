import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { isIP } from 'node:net';
import { auditLog, type AdminAuthResult } from './admin-auth';
import type { Env } from './types';

export const REGISTER_EMAIL_RE = /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)*$/;
export const INVITE_INVALID = '邀请码不可用，或与当前邮箱／网络不匹配。请核对后重试。';
const LEGACY_CODE_RE = /^S2A-[0-9A-F]{32}$/i;
const SHORT_CODE_RE = /^(?=[A-Za-z0-9]*[A-Z])(?=[A-Za-z0-9]*[a-z])(?=[A-Za-z0-9]*[0-9])[A-Za-z0-9]{6}$/;
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
const CREATE_ATTEMPTS = 8;
const TRY_LIMIT = 12;
const TRY_WINDOW_SECONDS = 600;
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const sign = (key: string | Uint8Array, purpose: string, value: string) =>
  createHmac('sha256', key).update('sub2api-registration-invite:' + purpose + '\0' + value);
const shortHash = (key: string, code: string) => sign(key, 'lookup:v2', code).digest('hex');
const shortKeyId = (key: string) => sign(key, 'key-id:v2', '').digest('hex');
const openCheck = `NOT EXISTS (SELECT 1 FROM settings WHERE key = 'registration_enabled'
  AND lower(trim(value, char(9,10,11,12,13,32))) = 'false')`;

function readKey(value: unknown): string | null {
  const key = typeof value === 'string' ? value.trim() : '';
  return key.length >= 32 ? key : null;
}

export function registrationInviteKey(env: Env): string | null {
  return readKey(env.REGISTRATION_INVITE_SECRET);
}

export function wechatInviteSigningKey(env: Env): string | null {
  return readKey(env.WECHAT_INVITE_SIGNING_KEY);
}

function deriveShortCode(key: string, seed: string): string {
  let code = '';
  for (let block = 0; ; block++) {
    for (const byte of sign(key, 'code:v2', seed + ':' + block).digest() as Uint8Array) {
      // 248 is an exact multiple of 62; reject the remaining bytes to avoid modulo bias.
      if (byte >= 248) continue;
      code += ALPHABET[byte % ALPHABET.length];
      if (code.length === 6) {
        if (SHORT_CODE_RE.test(code)) return code;
        code = '';
      }
    }
  }
}

function newShortCode(key: string) {
  const seed = randomBytes(16).toString('hex');
  const code = deriveShortCode(key, seed);
  return { seed, code, hash: shortHash(key, code), keyId: shortKeyId(key) };
}

function legacyWechatCode(key: string | Uint8Array, owner: string, seed: string): string {
  return 'S2A-' + createHmac('sha256', key).update('sub2api-wechat-invite-code:v1\0' + owner + '\0' + seed).digest('hex').slice(0, 32).toUpperCase();
}

function isCodeCollision(error: unknown): boolean {
  return /UNIQUE constraint failed: registration_invites\.code_hash\b/.test(String(error));
}

export function normalizeInviteIp(value: string): string | null {
  const ip = value.trim();
  if (ip.includes('%')) return null;
  const version = isIP(ip);
  if (version === 4) return ip;
  if (version !== 6) return null;
  // WHATWG serializes equivalent IPv6 addresses identically. IPv4-mapped IPv6 is the same IP.
  const canonical = new URL('http://[' + ip + ']/').hostname.slice(1, -1);
  if (!canonical.startsWith('::ffff:')) return canonical;
  const pair = canonical.slice(7).split(':');
  if (pair.length !== 2) return canonical;
  const [high, low] = pair.map((part) => parseInt(part, 16));
  return [high >> 8, high & 255, low >> 8, low & 255].join('.');
}

export function registrationClientIp(req: Request): string | null {
  // Pages forwards this edge-set header via its Service Binding. Do not trust XFF or request JSON.
  const ip = normalizeInviteIp(req.headers.get('CF-Connecting-IP') ?? '');
  // A cross-zone Worker sentinel is not a real visitor address.
  return ip === '2a06:98c0:3600::103' ? null : ip;
}

export function normalizeInviteCode(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length > 80) return null;
  const code = raw.trim();
  if (SHORT_CODE_RE.test(code)) return code;
  return LEGACY_CODE_RE.test(code) ? code.toUpperCase() : null;
}

/** Limit six-character code checks across Worker and Pages, without recording raw IPs here. */
function inviteAttemptNetwork(ip: string): string {
  if (!ip.includes(':')) return ip;
  const [left, right] = ip.split('::');
  const head = left ? left.split(':') : [];
  if (right === undefined || head.length >= 4) return head.slice(0, 4).join(':') + '::/64';
  const tail = right ? right.split(':') : [];
  return [...head, ...Array(8 - head.length - tail.length).fill('0'), ...tail].slice(0, 4).join(':') + '::/64';
}

export async function shortInviteRetryAfter(db: D1Database, key: string, ip: string): Promise<number> {
  const now = Math.floor(Date.now() / 1000);
  const windowId = Math.floor(now / TRY_WINDOW_SECONDS);
  const client = sign(key, 'attempt:v2', inviteAttemptNetwork(ip)).digest('hex');
  const [, counted] = await db.batch<{ attempts: number }>([
    db.prepare(`DELETE FROM registration_invite_attempts WHERE client_key IN (
      SELECT client_key FROM registration_invite_attempts WHERE window_id < ?1 ORDER BY window_id LIMIT 24
    )`).bind(windowId),
    db.prepare(`INSERT INTO registration_invite_attempts (client_key, window_id, attempts) VALUES (?1, ?2, 1)
      ON CONFLICT(client_key) DO UPDATE SET window_id = excluded.window_id,
        attempts = CASE WHEN window_id = excluded.window_id THEN attempts + 1 ELSE 1 END
      WHERE excluded.window_id > window_id OR (excluded.window_id = window_id AND attempts < ?3)
      RETURNING attempts`).bind(client, windowId, TRY_LIMIT),
  ]);
  return counted.results?.length ? 0 : (windowId + 1) * TRY_WINDOW_SECONDS - now;
}

const ELIGIBLE = `i.code_hash = ?1 AND i.used_at IS NULL AND i.revoked_at IS NULL
  AND (i.email IS NULL OR i.email = ?2) AND (i.ip_address IS NULL OR i.ip_address = ?3)
  AND NOT EXISTS (SELECT 1 FROM registration_invites AS other WHERE other.id <> i.id
    AND other.revoked_at IS NULL AND (other.email = ?2 OR other.ip_address = ?3))`;

export interface InviteClaim { hash: string; email: string; ip: string; claimId: string }

function lookupHash(code: string, key: string | null): string | null {
  return code.length === 6 ? (key ? shortHash(key, code) : null) : digest(code);
}

export async function findRegistrationInvite(db: D1Database, code: string, email: string, ip: string, key: string | null): Promise<InviteClaim | null> {
  const hash = lookupHash(code, key);
  if (!hash) return null;
  const row = await db.prepare(`SELECT i.id FROM registration_invites AS i WHERE ${ELIGIBLE}`)
    .bind(hash, email, ip).first<{ id: number }>();
  return row ? { hash, email, ip, claimId: randomUUID() } : null;
}

// This statement and the INSERT into users must execute as one D1 batch. If INSERT fails,
// D1 rolls back the claim. A competing request cannot insert a user for a claim it did not win.
export function claimRegistrationInvite(db: D1Database, claim: InviteClaim): D1PreparedStatement {
  return db.prepare(`UPDATE registration_invites AS i SET email = ?2, ip_address = ?3,
    claim_id = ?4, used_at = ?5, updated_at = ?5 WHERE ${ELIGIBLE} AND ${openCheck}
    AND NOT EXISTS (SELECT 1 FROM users WHERE deleted_at IS NULL AND email = ?2 COLLATE NOCASE)`)
    .bind(claim.hash, claim.email, claim.ip, claim.claimId, new Date().toISOString());
}

export function isInviteUniqueConflict(error: unknown): boolean {
  return /UNIQUE constraint failed/.test(String(error));
}

type ShortCode = ReturnType<typeof newShortCode>;

function rememberShortCode(db: D1Database, code: ShortCode, owner?: string): D1PreparedStatement {
  if (owner) {
    // Store a seed only if our guarded INSERT actually created this owner's invitation.
    return db.prepare(`INSERT INTO registration_invite_short_codes (code_hash, seed, key_id)
      SELECT ?1, ?2, ?3 WHERE EXISTS (
        SELECT 1 FROM registration_invites WHERE code_hash = ?1 AND wechat_owner = ?4 AND wechat_seed = ?2
      ) AND NOT EXISTS (SELECT 1 FROM registration_invite_short_codes WHERE code_hash = ?1)`)
      .bind(code.hash, code.seed, code.keyId, owner);
  }
  return db.prepare(`INSERT INTO registration_invite_short_codes (code_hash, seed, key_id) VALUES (?1, ?2, ?3)`)
    .bind(code.hash, code.seed, code.keyId);
}

interface InviteCodeRow {
  code_hash: string;
  wechat_owner: string | null;
  wechat_seed: string | null;
  short_seed: string | null;
  short_key_id: string | null;
}
interface InviteRow extends InviteCodeRow {
  id: number;
  display_number: number;
  code_hint: string;
  email: string | null;
  ip_address: string | null;
  note: string;
  used_at: string | null;
  revoked_at: string | null;
  created_at: string;
  updated_at: string;
  source: 'manual' | 'wechat';
  status: 'ready' | 'used' | 'revoked';
}
const codeFields = `i.code_hash, i.wechat_owner, i.wechat_seed, s.seed AS short_seed, s.key_id AS short_key_id`;
const inviteFields = `${codeFields}, i.id, n.number AS display_number, i.code_hint, i.email, i.ip_address, i.note, i.used_at, i.revoked_at, i.created_at, i.updated_at,
  CASE WHEN i.wechat_owner IS NULL THEN 'manual' ELSE 'wechat' END AS source,
  CASE WHEN i.revoked_at IS NOT NULL THEN 'revoked' WHEN i.used_at IS NOT NULL THEN 'used' ELSE 'ready' END AS status`;
const inviteRows = `registration_invites AS i LEFT JOIN registration_invite_short_codes AS s ON s.code_hash = i.code_hash`;
const inviteNumberJoin = `JOIN registration_invite_numbers AS n ON n.invite_id = i.id`;
const visibleInvite = `NOT EXISTS (SELECT 1 FROM registration_invite_deletions AS d WHERE d.invite_id = i.id)`;

function recoverCode(row: InviteCodeRow, key: string | null, wechatKey: string | Uint8Array | null): string | null {
  if (row.short_seed) {
    if (!key || shortKeyId(key) !== row.short_key_id) return null;
    const code = deriveShortCode(key, row.short_seed);
    return shortHash(key, code) === row.code_hash ? code : null;
  }
  if (!wechatKey || !row.wechat_owner || !row.wechat_seed) return null;
  const code = legacyWechatCode(wechatKey, row.wechat_owner, row.wechat_seed);
  return digest(code) === row.code_hash ? code : null;
}

function toInviteView(row: InviteRow, key: string | null, wechatKey: string | null) {
  const { code_hash, wechat_owner, wechat_seed, short_seed, short_key_id, ...fields } = row;
  return { ...fields, code: recoverCode({ code_hash, wechat_owner, wechat_seed, short_seed, short_key_id }, key, wechatKey) };
}
const json = (data: unknown, status = 200) => Response.json(data, { status, headers: { 'cache-control': 'no-store' } });
const problem = (message: string, status: number) => json({ error: { message } }, status);

function readBinding(body: Record<string, unknown>) {
  for (const key of ['email', 'ip_address', 'note']) if (body[key] != null && typeof body[key] !== 'string') return null;
  const email = String(body.email ?? '').trim().toLowerCase();
  const ip = String(body.ip_address ?? '').trim();
  const note = String(body.note ?? '').trim();
  const canonicalIp = ip ? normalizeInviteIp(ip) : null;
  if (note.length > 160 || !!email !== !!ip || (email && (!REGISTER_EMAIL_RE.test(email) || email.length > 190 || !canonicalIp))) return null;
  return { email: email || null, ip: canonicalIp, note };
}

const MAX_DELETE_BATCH = 50;

function readDeleteIds(body: Record<string, unknown>): number[] | null {
  const ids = body?.ids;
  if (!Array.isArray(ids) || ids.length < 1 || ids.length > MAX_DELETE_BATCH ||
      !ids.every(id => Number.isSafeInteger(id) && id > 0)) return null;
  return [...new Set<number>(ids)];
}

async function deleteInviteRecords(db: D1Database, ids: number[]): Promise<number[]> {
  const now = new Date().toISOString();
  const placeholders = ids.map((_, i) => '?' + (i + 2)).join(',');
  // Hide and invalidate in one transaction. The trigger releases only display numbers.
  // If registration committed first, leave the consumed email/IP and owner binding intact.
  const [removed] = await db.batch<{ invite_id: number }>([
    db.prepare(`INSERT INTO registration_invite_deletions (invite_id, deleted_at)
      SELECT id, ?1 FROM registration_invites WHERE id IN (${placeholders})
      ON CONFLICT(invite_id) DO NOTHING RETURNING invite_id`).bind(now, ...ids),
    db.prepare(`UPDATE registration_invites SET revoked_at = ?1, updated_at = ?1
      WHERE id IN (${placeholders}) AND used_at IS NULL AND revoked_at IS NULL
        AND EXISTS (SELECT 1 FROM registration_invite_deletions WHERE invite_id = registration_invites.id)`).bind(now, ...ids),
  ]);
  return (removed.results ?? []).map(row => row.invite_id);
}

export async function handleRegistrationInvites(
  env: Env, method: string, parts: string[], body: Record<string, unknown>, auth: AdminAuthResult, req: Request,
): Promise<Response> {
  const db = env.DB;
  const key = registrationInviteKey(env);
  const wechatKey = wechatInviteSigningKey(env);
  const rawId = parts[1];
  const id = Number(rawId);
  const hasNumericId = /^[1-9][0-9]*$/.test(rawId ?? '') && Number.isSafeInteger(id);
  const hasId = parts.length === 2 && hasNumericId;
  const removeRecord = method === 'DELETE' && parts.length === 3 && hasNumericId && parts[2] === 'record';
  const search = parts.length === 2 && rawId === 'search' && method === 'POST';
  if (parts.length !== 1 && !hasId && !search && !removeRecord) return problem('找不到邀请码记录。', 404);
  try {
    if ((method === 'GET' && !hasId) || search) {
      const query = new URL(req.url).searchParams;
      if (search && (!body || typeof body !== 'object' || Array.isArray(body) ||
        (body.q != null && typeof body.q !== 'string') ||
        (body.status != null && typeof body.status !== 'string') ||
        (body.page != null && typeof body.page !== 'number' && typeof body.page !== 'string'))) {
        return problem('搜索条件格式不正确。', 400);
      }
      const status = String((search ? body?.status : query.get('status')) ?? '');
      const q = String((search ? body?.q : query.get('q')) ?? '').trim();
      if (status && !['ready', 'used', 'revoked'].includes(status)) return problem('邀请码状态无效。', 400);
      const fullCode = search ? normalizeInviteCode(q) : null;
      const hash = fullCode ? lookupHash(fullCode, key) : null;
      const numeric = /^[1-9][0-9]*$/.test(q) && Number.isSafeInteger(Number(q));
      if (q && !fullCode && !numeric && !/^[A-F0-9]{8}$/i.test(q)) {
        return problem('请输入编号、完整邀请码或旧码尾 8 位。', 400);
      }
      const page = Math.max(1, Math.min(100000, Number.parseInt(String((search ? body?.page : query.get('page')) ?? '1'), 10) || 1));
      const size = 20;
      const where = `WHERE ${visibleInvite}
        AND (?1 = '' OR (?1 = 'revoked' AND i.revoked_at IS NOT NULL)
          OR (?1 = 'used' AND i.used_at IS NOT NULL) OR (?1 = 'ready' AND i.used_at IS NULL AND i.revoked_at IS NULL))
        AND (?2 = '' OR i.code_hash = ?3 OR n.number = ?4 OR (length(?2) = 8 AND i.code_hint = upper(?2)))`;
      const filters = [status, q, hash, numeric ? Number(q) : null];
      const [count, list] = await db.batch([
        db.prepare(`SELECT COUNT(*) AS total FROM registration_invites AS i ${inviteNumberJoin} ${where}`).bind(...filters),
        db.prepare(`SELECT ${inviteFields} FROM ${inviteRows} ${inviteNumberJoin} ${where} ORDER BY i.id DESC LIMIT ?5 OFFSET ?6`)
          .bind(...filters, size, (page - 1) * size),
      ]);
      return json({ invites: ((list.results ?? []) as unknown as InviteRow[]).map(row => toInviteView(row, key, wechatKey)),
        total: Number((count.results?.[0] as { total?: number } | undefined)?.total ?? 0), page, page_size: size });
    }
    if (method === 'GET' && hasId) {
      const invite = await db.prepare(`SELECT ${inviteFields} FROM ${inviteRows} ${inviteNumberJoin}
        WHERE i.id = ?1 AND ${visibleInvite}`).bind(id).first<InviteRow>();
      return invite ? json({ invite: toInviteView(invite, key, wechatKey) }) : problem('找不到邀请码记录。', 404);
    }
    if (removeRecord || (method === 'DELETE' && parts.length === 1)) {
      const ids = removeRecord ? [id] : readDeleteIds(body);
      if (!ids) return problem(`请选择要删除的邀请码，每次最多 ${MAX_DELETE_BATCH} 条。`, 400);
      const removed = await deleteInviteRecords(db, ids);
      if (removeRecord) {
        if (!removed.length) return problem('找不到邀请码记录。', 404);
        await auditLog(env, auth.admin, 'delete', 'registration_invite', id, 'delete_record', req);
        return json({ ok: true });
      }
      if (removed.length) {
        await auditLog(env, auth.admin, 'delete', 'registration_invite', `${removed.length} ids`,
          'delete_records ' + JSON.stringify(removed), req);
      }
      return json({ ok: true, deleted: removed.length, skipped: ids.length - removed.length });
    }
    if (method === 'DELETE' && hasId) {
      const now = new Date().toISOString();
      const result = await db.prepare(`UPDATE registration_invites SET revoked_at = ?1, updated_at = ?1
        WHERE id = ?2 AND used_at IS NULL AND revoked_at IS NULL`).bind(now, id).run();
      if (result.meta.changes !== 1) return problem('邀请码不存在、已使用或已撤销。', 409);
      await auditLog(env, auth.admin, 'delete', 'registration_invite', id, 'revoke', req);
      return json({ ok: true });
    }
    if ((method === 'POST' && !hasId) || (method === 'PUT' && hasId)) {
      if (!body || typeof body !== 'object' || Array.isArray(body)) return problem('请求内容无效。', 400);
      const binding = readBinding(body);
      if (!binding) return problem('邮箱和 IP 请同时留空或填写有效值；备注最多 160 字。', 400);
      const now = new Date().toISOString();
      if (method === 'POST') {
        if (!key) return problem('六位邀请码密钥尚未配置，请联系管理员。', 503);
        for (let attempt = 0; attempt < CREATE_ATTEMPTS; attempt++) {
          const code = newShortCode(key);
          try {
            const [, , numbered] = await db.batch<{ id: number; display_number: number }>([
              db.prepare(`INSERT INTO registration_invites (code_hash, code_hint, email, ip_address, note, created_at, updated_at)
                VALUES (?1, '', ?2, ?3, ?4, ?5, ?5)`).bind(code.hash, binding.email, binding.ip, binding.note, now),
              rememberShortCode(db, code),
              db.prepare(`SELECT i.id, n.number AS display_number FROM registration_invites AS i ${inviteNumberJoin}
                WHERE i.code_hash = ?1`).bind(code.hash),
            ]);
            const created = numbered.results?.[0];
            if (!created) return problem('邀请码编号不可用，请检查数据库迁移。', 503);
            await auditLog(env, auth.admin, 'create', 'registration_invite', created.id, '', req);
            return json({ ok: true, id: created.id, display_number: created.display_number, code: code.code }, 201);
          } catch (error) {
            if (!isCodeCollision(error)) throw error;
          }
        }
        return problem('暂未生成唯一的邀请码，请重试。', 503);
      }
      const result = await db.prepare(`UPDATE registration_invites SET email = ?1, ip_address = ?2, note = ?3, updated_at = ?4
        WHERE id = ?5 AND used_at IS NULL AND revoked_at IS NULL`).bind(binding.email, binding.ip, binding.note, now, id).run();
      if (result.meta.changes !== 1) return problem('只能编辑尚未使用且未撤销的邀请码。', 409);
      await auditLog(env, auth.admin, 'update', 'registration_invite', id, '', req);
      return json({ ok: true });
    }
    return problem('不支持此操作。', 405);
  } catch (error) {
    if (isInviteUniqueConflict(error)) return problem('该邮箱或 IP 已绑定另一个邀请码。', 409);
    return problem('邀请码服务暂不可用，请检查数据库迁移。', 503);
  }
}

export async function issueWechatInvite(
  db: D1Database, appId: string, sender: string, signingKey: string, key: string | null,
): Promise<{ status: 'closed' } | { status: 'used' } | { status: 'ready'; code: string }> {
  // Keep the existing owner key so previously issued invitations still work.
  const owner = createHmac('sha256', signingKey).update('sub2api-wechat-invite-owner:v1\0' + appId + '\0' + sender).digest('hex');
  type IssuedRow = InviteCodeRow & { used_at: string | null };
  const select = () => db.prepare(`SELECT ${codeFields}, i.used_at FROM ${inviteRows}
    WHERE i.wechat_owner = ?1 AND i.revoked_at IS NULL AND ${openCheck}`).bind(owner);
  const gate = () => db.prepare(`SELECT ${openCheck} AS is_open`);
  const result = (row: IssuedRow) => {
    if (row.used_at) return { status: 'used' } as const;
    const code = recoverCode(row, key, signingKey);
    if (!code) throw new Error('Invitation derivation mismatch');
    return { status: 'ready', code } as const;
  };

  if (!key) {
    const row = await select().first<IssuedRow>();
    if (row) return result(row);
    if (!(await gate().first<number>('is_open'))) return { status: 'closed' };
    throw new Error('Short registration invite key not configured');
  }

  for (let attempt = 0; attempt < CREATE_ATTEMPTS; attempt++) {
    const code = newShortCode(key);
    const now = new Date().toISOString();
    const [, , selected, allowed] = await db.batch<IssuedRow & { is_open: number }>([
      db.prepare(`INSERT INTO registration_invites (code_hash, code_hint, wechat_owner, wechat_seed, created_at, updated_at)
        SELECT ?1, '', ?2, ?3, ?4, ?4 WHERE ${openCheck}
          AND NOT EXISTS (SELECT 1 FROM registration_invites WHERE wechat_owner = ?2 AND revoked_at IS NULL)
        ON CONFLICT(code_hash) DO NOTHING`).bind(code.hash, owner, code.seed, now),
      rememberShortCode(db, code, owner),
      select(),
      gate(),
    ]);
    const row = selected.results?.[0];
    if (row) return result(row);
    if (!allowed.results?.[0]?.is_open) return { status: 'closed' };
  }
  throw new Error('Could not create a unique registration invitation');
}
