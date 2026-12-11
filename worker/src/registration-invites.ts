import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { isIP } from 'node:net';
import { auditLog, type AdminAuthResult } from './admin-auth';
import type { Env } from './types';

export const REGISTER_EMAIL_RE = /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)*$/;
export const INVITE_INVALID = '邀请码不可用，或与当前邮箱／网络不匹配。请核对后重试。';
const SHORT_CODE_RE = /^(?=[A-Za-z0-9]*[A-Z])(?=[A-Za-z0-9]*[a-z])(?=[A-Za-z0-9]*[0-9])[A-Za-z0-9]{6}$/;
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
const CREATE_ATTEMPTS = 8;
const TRY_LIMIT = 12;
const TRY_WINDOW_SECONDS = 600;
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
  // 只认 6 位短码。旧版 S2A-… 长码已随旧数据一起下线(2026-12-11 老板确认不再需要)。
  return SHORT_CODE_RE.test(code) ? code : null;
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
  return key ? shortHash(key, code) : null;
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
const inviteFields = `${codeFields}, i.id, n.number AS display_number, i.email, i.ip_address, i.note, i.used_at, i.revoked_at, i.created_at, i.updated_at,
  CASE WHEN i.wechat_owner IS NULL THEN 'manual' ELSE 'wechat' END AS source,
  CASE WHEN i.revoked_at IS NOT NULL THEN 'revoked' WHEN i.used_at IS NOT NULL THEN 'used' ELSE 'ready' END AS status`;
const inviteRows = `registration_invites AS i LEFT JOIN registration_invite_short_codes AS s ON s.code_hash = i.code_hash`;
const inviteNumberJoin = `JOIN registration_invite_numbers AS n ON n.invite_id = i.id`;
const visibleInvite = `NOT EXISTS (SELECT 1 FROM registration_invite_deletions AS d WHERE d.invite_id = i.id)`;

/**
 * 用密钥把短码还原出来(库里只存 hash/seed, 不存明文)。
 * 返回 null = 密钥换过或种子缺失, 前端显示「不可恢复」, 不会去猜旧长码。
 */
function recoverCode(row: InviteCodeRow, key: string | null): string | null {
  if (!row.short_seed || !key || shortKeyId(key) !== row.short_key_id) return null;
  const code = deriveShortCode(key, row.short_seed);
  return shortHash(key, code) === row.code_hash ? code : null;
}

function toInviteView(row: InviteRow, key: string | null) {
  const { code_hash, wechat_owner, wechat_seed, short_seed, short_key_id, ...fields } = row;
  return { ...fields, code: recoverCode({ code_hash, wechat_owner, wechat_seed, short_seed, short_key_id }, key) };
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
/** 一次最多生成多少个邀请码。批量走一个 D1 batch(隐式事务), 2N+1 条语句, 20 个已足够日常发放。 */
const MAX_CREATE_BATCH = 20;

/**
 * 列表排序白名单。前端只传字段名(如 `number`), SQL 片段一律从这里取 ——
 * 绝不允许把参数原文拼进 ORDER BY(那是注入)。
 */
const INVITE_SORT_COLUMNS: Record<string, string> = {
  number: 'n.number',
  code: 'i.code_hash',
  source: 'i.wechat_owner',
  email: 'i.email',
  ip: 'i.ip_address',
  note: 'i.note',
  created: 'i.created_at',
  used: 'i.used_at',
};
const INVITE_STATUS_RANK = `CASE WHEN i.revoked_at IS NOT NULL THEN 2 WHEN i.used_at IS NOT NULL THEN 1 ELSE 0 END`;

function inviteOrderBy(sort: string, dir: string): string {
  if (!sort) return 'ORDER BY i.id DESC';
  const column = sort === 'status' ? INVITE_STATUS_RANK : INVITE_SORT_COLUMNS[sort];
  if (!column) return 'ORDER BY i.id DESC';
  const direction = dir === 'asc' ? 'ASC' : 'DESC';
  // 空值(待绑定邮箱/IP、未使用时间)永远排在最后, 不然升序时一片空白抢前排。
  return `ORDER BY (${column} IS NULL) ASC, ${column} ${direction}, i.id DESC`;
}

function readCreateCount(body: Record<string, unknown>): number | null {
  const raw = body.count;
  if (raw == null || raw === '') return 1;
  const count = typeof raw === 'number' ? raw : Number(String(raw).trim());
  if (!Number.isSafeInteger(count) || count < 1 || count > MAX_CREATE_BATCH) return null;
  return count;
}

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

/**
 * 批量创建: N 条 INSERT + N 条短码 + 1 条 SELECT 取编号, 全部塞进同一个 batch(D1 隐式事务)。
 * 编号靠 AFTER INSERT 触发器逐条分配, 所以顺序与传入顺序一致(优先补最小空缺);
 * 任一码撞 hash 就整批回滚, 由外层重试。
 */
async function createInviteBatch(
  db: D1Database, codes: ShortCode[], binding: { email: string | null; ip: string | null; note: string }, now: string,
): Promise<{ id: number; display_number: number; code_hash: string }[]> {
  const statements: D1PreparedStatement[] = [];
  for (const code of codes) {
    // code_hint 是旧版长码的摘要列, 现已不再生成/不再读取; 列是 NOT NULL 无默认值,
    // 所以照样写空串维持兼容(要删列得走迁移, 不值得为它动线上表)。
    statements.push(db.prepare(`INSERT INTO registration_invites (code_hash, code_hint, email, ip_address, note, created_at, updated_at)
      VALUES (?1, '', ?2, ?3, ?4, ?5, ?5)`).bind(code.hash, binding.email, binding.ip, binding.note, now));
    statements.push(rememberShortCode(db, code));
  }
  const placeholders = codes.map((_, index) => '?' + (index + 1)).join(',');
  statements.push(db.prepare(`SELECT i.id, n.number AS display_number, i.code_hash FROM registration_invites AS i ${inviteNumberJoin}
    WHERE i.code_hash IN (${placeholders})`).bind(...codes.map(code => code.hash)));
  const results = await db.batch<{ id: number; display_number: number; code_hash: string }>(statements);
  return results[results.length - 1]?.results ?? [];
}

export async function handleRegistrationInvites(
  env: Env, method: string, parts: string[], body: Record<string, unknown>, auth: AdminAuthResult, req: Request,
): Promise<Response> {
  const db = env.DB;
  const key = registrationInviteKey(env);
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
        (body.source != null && typeof body.source !== 'string') ||
        (body.bind != null && typeof body.bind !== 'string') ||
        (body.sort != null && typeof body.sort !== 'string') ||
        (body.dir != null && typeof body.dir !== 'string') ||
        (body.page != null && typeof body.page !== 'number' && typeof body.page !== 'string'))) {
        return problem('搜索条件格式不正确。', 400);
      }
      // GET 走 query string, POST /search 走 body —— 取参方式不同, 语义一致。
      const pick = (name: string) => String((search ? body?.[name] : query.get(name)) ?? '');
      const status = pick('status');
      const q = pick('q').trim();
      const source = pick('source');
      const bind = pick('bind');
      const sort = pick('sort');
      const dir = pick('dir') || 'desc';
      if (status && !['ready', 'used', 'revoked'].includes(status)) return problem('邀请码状态无效。', 400);
      if (source && source !== 'manual' && source !== 'wechat') return problem('邀请码来源无效。', 400);
      if (bind && bind !== 'bound' && bind !== 'unbound') return problem('邀请码绑定筛选无效。', 400);
      if (sort && sort !== 'status' && !INVITE_SORT_COLUMNS[sort]) return problem('邀请码排序字段无效。', 400);
      if (dir !== 'asc' && dir !== 'desc') return problem('邀请码排序方向无效。', 400);
      // GET 与 POST /search 都支持按完整邀请码搜(短码要算 HMAC, 所以必须走服务端)。
      const fullCode = normalizeInviteCode(q);
      const hash = fullCode ? lookupHash(fullCode, key) : null;
      const numeric = /^[1-9][0-9]*$/.test(q) && Number.isSafeInteger(Number(q));
      if (q && !fullCode && !numeric) {
        return problem('请输入邀请码编号或完整邀请码。', 400);
      }
      const page = Math.max(1, Math.min(100000, Number.parseInt(String((search ? body?.page : query.get('page')) ?? '1'), 10) || 1));
      const size = 20;
      const where = `WHERE ${visibleInvite}
        AND (?1 = '' OR (?1 = 'revoked' AND i.revoked_at IS NOT NULL)
          OR (?1 = 'used' AND i.used_at IS NOT NULL) OR (?1 = 'ready' AND i.used_at IS NULL AND i.revoked_at IS NULL))
        AND (?2 = '' OR i.code_hash = ?3 OR n.number = ?4)
        AND (?5 = '' OR (?5 = 'manual' AND i.wechat_owner IS NULL) OR (?5 = 'wechat' AND i.wechat_owner IS NOT NULL))
        AND (?6 = '' OR (?6 = 'bound' AND i.email IS NOT NULL) OR (?6 = 'unbound' AND i.email IS NULL))`;
      const filters = [status, q, hash, numeric ? Number(q) : null, source, bind];
      const [count, list] = await db.batch([
        db.prepare(`SELECT COUNT(*) AS total FROM registration_invites AS i ${inviteNumberJoin} ${where}`).bind(...filters),
        db.prepare(`SELECT ${inviteFields} FROM ${inviteRows} ${inviteNumberJoin} ${where} ${inviteOrderBy(sort, dir)} LIMIT ?7 OFFSET ?8`)
          .bind(...filters, size, (page - 1) * size),
      ]);
      return json({ invites: ((list.results ?? []) as unknown as InviteRow[]).map(row => toInviteView(row, key)),
        total: Number((count.results?.[0] as { total?: number } | undefined)?.total ?? 0), page, page_size: size,
        sort, dir, source, bind, status });
    }
    if (method === 'GET' && hasId) {
      const invite = await db.prepare(`SELECT ${inviteFields} FROM ${inviteRows} ${inviteNumberJoin}
        WHERE i.id = ?1 AND ${visibleInvite}`).bind(id).first<InviteRow>();
      return invite ? json({ invite: toInviteView(invite, key) }) : problem('找不到邀请码记录。', 404);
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
        const count = readCreateCount(body);
        if (count === null) return problem(`新增个数需为 1-${MAX_CREATE_BATCH} 的整数。`, 400);
        // 邮箱/IP 是「一码一组」的唯一绑定, 批量发就得留空, 让首次成功注册自动绑定。
        if (count > 1 && (binding.email || binding.ip)) {
          return problem('批量生成不能预绑定邮箱或 IP，请改成 1 个或清空绑定。', 400);
        }
        for (let attempt = 0; attempt < CREATE_ATTEMPTS; attempt++) {
          const codes = Array.from({ length: count }, () => newShortCode(key));
          try {
            const created = await createInviteBatch(db, codes, binding, now);
            const stamps = new Map(created.map(row => [row.code_hash, row]));
            const items = codes.map(code => {
              const row = stamps.get(code.hash);
              return row ? { id: row.id, display_number: row.display_number, code: code.code } : null;
            });
            // batch 是原子的, 能走到这里码已落库; 取不到编号 = 编号表/触发器缺, 提示跑迁移。
            if (items.some(item => item === null)) return problem('邀请码编号不可用，请检查数据库迁移。', 503);
            const made = items as { id: number; display_number: number; code: string }[];
            await auditLog(env, auth.admin, 'create', 'registration_invite',
              made.length === 1 ? made[0].id : `${made.length} codes`,
              made.length === 1 ? '' : 'batch ' + made.map(item => '#' + item.display_number).join(','), req);
            return json({
              ok: true, count: made.length, invites: made,
              id: made[0].id, display_number: made[0].display_number, code: made[0].code,
            }, 201);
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
    const code = recoverCode(row, key);
    if (!code) throw new Error('Invitation derivation mismatch');
    return { status: 'ready', code } as const;
  };

  if (!key) {
    // 旧长码分支已随旧数据下线: 没有短码密钥就没有可还原的码, 只能报未配置。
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
