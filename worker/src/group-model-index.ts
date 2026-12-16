import type { Env } from './types';

/**
 * 分组「模型关联」保存后, 把选中的模型同步回绑定账号的 `accounts.model_index`,
 * 让网关的自动发现路由(accountServesModel)立刻认得这些模型。
 *
 * 2026-12-14 老板要求: 设置分组模型之后要「重新写入, 并自动判重」。
 * 与此前「GET /accounts/:id/models 只拉不写」并不冲突 ——
 * 拉取是预览, 写只发生在这个明确点「保存关联」的时刻。
 *
 * 口径:
 *   · 只认 `平台::模型` 复合条目; 其他档(旧格式/已下架原样保留项)不写索引。
 *   · 按账号所属平台匹配, 只写同平台账号; 多个分组共用账号时**并集**, 不覆盖别人已声明的模型。
 *   · 判重按小写(网关 accountKnownModels 也是小写比对), 保留首次出现的原始大小写。
 *   · 清空关联(null/[])不删已有索引 —— 清空白名单只是「不过滤」, 不该抹掉路由依据。
 */

interface AccountIndexRow {
  id: number;
  platform: string | null;
  model_index: string | null | unknown;
}

export interface IndexUpdate {
  id: number;
  models: string[];
}

export function parseModelIndex(value: unknown): string[] {
  let list = value;
  if (typeof list === 'string') {
    try { list = JSON.parse(list); } catch { return []; }
  }
  if (!Array.isArray(list)) return [];
  return list.map((m) => String(m ?? '').trim()).filter(Boolean);
}

function uniqueByLower(values: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const value of values) {
    const key = value.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(value);
  }
  return out;
}

/**
 * 纯函数:  binding 账号行 + 分组白名单 -> 需要写回的 model_index。
 * 没变化就不产出更新, 避免白白刷 updated_at。
 */
export function planGroupIndexUpdates(rows: AccountIndexRow[], allowlist: unknown): IndexUpdate[] {
  if (!Array.isArray(allowlist) || allowlist.length === 0) return [];

  const selectedByPlatform = new Map<string, string[]>();
  for (const entry of allowlist) {
    const raw = String(entry ?? '').trim();
    const cut = raw.indexOf('::');
    if (cut <= 0) continue; // 旧格式纯模型名 / 其他档原样条目: 不参与索引同步
    const platform = raw.slice(0, cut).trim().toLowerCase();
    const model = raw.slice(cut + 2).trim();
    if (!platform || !model) continue;
    const list = selectedByPlatform.get(platform) || (selectedByPlatform.set(platform, []).get(platform)!);
    list.push(model);
  }
  if (selectedByPlatform.size === 0) return [];

  const updates: IndexUpdate[] = [];
  for (const row of rows) {
    const selected = selectedByPlatform.get(String(row.platform ?? '').trim().toLowerCase());
    if (!selected || !selected.length) continue;
    const current = parseModelIndex(row.model_index);
    const merged = uniqueByLower(current.concat(selected));
    if (merged.length === current.length && merged.every((m, i) => m === current[i])) continue;
    updates.push({ id: row.id, models: merged });
  }
  return updates;
}

/** 把分组选中的模型并集写回绑定账号的 model_index, 返回实际改动数量。 */
export async function syncGroupModelIndex(
  env: Env, groupId: number, allowlist: unknown,
): Promise<{ accounts: number; models: number }> {
  const rows = await env.DB.prepare(
    `SELECT a.id, a.platform, a.model_index FROM account_groups ag
     JOIN accounts a ON a.id = ag.account_id
     WHERE ag.group_id = ?1 AND a.deleted_at IS NULL`,
  ).bind(groupId).all<AccountIndexRow>();

  const updates = planGroupIndexUpdates(rows.results ?? [], allowlist);
  if (updates.length === 0) return { accounts: 0, models: 0 };

  const now = new Date().toISOString();
  const allModels = new Set<string>();
  await env.DB.batch(updates.map((u) => {
    for (const model of u.models) allModels.add(model.toLowerCase());
    return env.DB.prepare(
      `UPDATE accounts SET model_index = ?1, updated_at = ?2 WHERE id = ?3`,
    ).bind(JSON.stringify(u.models), now, u.id);
  }));
  return { accounts: updates.length, models: allModels.size };
}
