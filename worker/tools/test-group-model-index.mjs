#!/usr/bin/env node
/**
 * 分组「模型关联」保存后写回账号 model_index(网关自动路由) 的单元级验证。
 * 2026-12-14 老板需求: 设置分组模型之后要「重新写入, 并自动判重」。
 *
 * 做法: esbuild 把 src/group-model-index.ts 转 CJS, vm 里跑真代码;
 *       syncGroupModelIndex 用假 D1 记录 prepare/bind/batch 实参。
 *
 * 覆盖:
 *   [1] parseModelIndex: JSON 串 / 数组 / 脏值
 *   [2] 两个同平台账号都写回, 且与已有模型取并集(不覆盖)
 *   [3] 大小写判重(保留首次原始大小写)
 *   [4] 只认「平台::模型」; 纯模型名/反写/空段都不写
 *   [5] 跨平台账号不写; 空 allowlist(清空关联)不删已有索引
 *   [6] 无变化不产出更新(不刷 updated_at)
 *   [7] syncGroupModelIndex: 跳过已软删账号, batch 写回, 返回计数
 *   [8] 静态守卫: admin-api.ts 已 import 并在 PUT /groups/:id 保存后调用
 *
 * 用法: node tools/test-group-model-index.mjs
 */
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { transformSync } from 'esbuild';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');

let fail = 0;
let passed = 0;
const check = (name, cond, extra = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  [' + extra + ']' : ''}`);
  if (cond) passed++; else fail++;
};

// ---------------------------------------------------------------- 加载被测模块
const source = readFileSync(join(root, 'src', 'group-model-index.ts'), 'utf8');
const { code } = transformSync(source, { loader: 'ts', format: 'cjs', target: 'node20' });
const moduleStub = { exports: {} };
const context = vm.createContext({
  module: moduleStub,
  exports: moduleStub.exports,
  console, Date, Math, Number, String, Array, Object, JSON, Map, Set, Error, Promise,
  require: (id) => {
    if (id.endsWith('types')) return {}; // import type, 运行时已被抹掉
    throw new Error('unexpected require: ' + id);
  },
});
vm.runInContext(code, context, { filename: 'group-model-index.cjs' });
const mod = moduleStub.exports;

check('[0] 模块导出三个入口',
  typeof mod.parseModelIndex === 'function' &&
  typeof mod.planGroupIndexUpdates === 'function' &&
  typeof mod.syncGroupModelIndex === 'function');

// ---------------------------------------------------------------- [1] parseModelIndex
{
  check('[1] parseModelIndex JSON 串', JSON.stringify(mod.parseModelIndex('["gpt-4o","claude"]')) === '["gpt-4o","claude"]');
  check('[1] parseModelIndex 数组去空', JSON.stringify(mod.parseModelIndex([' gpt-4o ', '', null, '  '])) === '["gpt-4o"]');
  check('[1] parseModelIndex 坏 JSON -> []', mod.parseModelIndex('{not json').length === 0);
  check('[1] parseModelIndex 非数组 -> []', mod.parseModelIndex(123).length === 0);
}

// ---------------------------------------------------------------- [2] 同平台并集
{
  const rows = [
    { id: 1, platform: 'openai', model_index: JSON.stringify(['gpt-4o']) },
    { id: 2, platform: 'openai', model_index: JSON.stringify(['gpt-4o-mini']) },
  ];
  const updates = mod.planGroupIndexUpdates(rows, ['openai::gpt-4o', 'openai::gpt-4.1']);
  check('[2] 两个同平台账号都写回', updates.length === 2, 'got=' + updates.length);
  check('[2] 账号1 并集(不覆盖旧模型)', JSON.stringify(updates[0].models) === '["gpt-4o","gpt-4.1"]', JSON.stringify(updates[0].models));
  check('[2] 账号2 并集(不覆盖旧模型, 全量写入所选)', JSON.stringify(updates[1].models) === '["gpt-4o-mini","gpt-4o","gpt-4.1"]', JSON.stringify(updates[1].models));
}

// ---------------------------------------------------------------- [3] 大小写判重
{
  const rows = [{ id: 1, platform: 'OpenAI', model_index: JSON.stringify(['GPT-4o']) }];
  const updates = mod.planGroupIndexUpdates(rows, ['openai::gpt-4o', 'OPENAI::GPT-4.1', 'OpenAI::gpt-4.1']);
  check('[3] 大小写不同视为重复, 平台名归一', updates.length === 1);
  check('[3] 保留首次出现的原始大小写', JSON.stringify(updates[0].models) === '["GPT-4o","GPT-4.1"]', JSON.stringify(updates[0].models));
}

// ---------------------------------------------------------------- [4] 只认 平台::模型
{
  const rows = [{ id: 1, platform: 'openai', model_index: '[]' }];
  const updates = mod.planGroupIndexUpdates(rows, ['gpt-4o', '::gpt-4o', 'openai::', 'gpt::openai::x', 'openai::claude']);
  check('[4] 纯模型名/空平台/空模型不写', updates.length === 1);
  check('[4] 多 :: 按首个切分, 只写合法项', JSON.stringify(updates[0].models) === '["claude"]', JSON.stringify(updates[0].models));
  const none = mod.planGroupIndexUpdates(rows, ['gpt-4o', '::x', 'y::']);
  check('[4] 全是无效果条目 -> 无更新', none.length === 0);
}

// ---------------------------------------------------------------- [5] 跨平台 / 清空
{
  const rows = [
    { id: 1, platform: 'openai', model_index: JSON.stringify(['old-a']) },
    { id: 2, platform: 'anthropic', model_index: JSON.stringify(['old-b']) },
  ];
  const updates = mod.planGroupIndexUpdates(rows, ['openai::new-a']);
  check('[5] 只写同平台账号', updates.length === 1 && updates[0].id === 1, JSON.stringify(updates));
  check('[5] 清空关联(null)不删已有索引', mod.planGroupIndexUpdates(rows, null).length === 0);
  check('[5] 清空关联([])不删已有索引', mod.planGroupIndexUpdates(rows, []).length === 0);
}

// ---------------------------------------------------------------- [6] 无变化不写
{
  const rows = [{ id: 1, platform: 'openai', model_index: JSON.stringify(['gpt-4o', 'gpt-4.1']) }];
  const updates = mod.planGroupIndexUpdates(rows, ['openai::gpt-4o', 'openai::GPT-4.1']);
  check('[6] 模型已全部存在 -> 不产出更新', updates.length === 0);
}

// ---------------------------------------------------------------- [7] syncGroupModelIndex 假 D1
function makeDb(rows) {
  const batches = [];
  const db = {
    prepare(sql) {
      const stmt = {
        sql, args: [],
        bind(...args) { stmt.args = args; return stmt; },
        async all() { return { results: /account_groups ag/.test(sql) ? rows : [] }; },
      };
      return stmt;
    },
    async batch(statements) { batches.push(statements); return statements.map(() => ({ meta: { changes: 1 } })); },
  };
  db.batches = batches;
  return db;
}
{
  const rows = [
    { id: 1, platform: 'openai', model_index: JSON.stringify(['gpt-4o']) },
    { id: 2, platform: 'anthropic', model_index: '[]' },              // 跨平台, 跳过
    { id: 3, platform: 'openai', model_index: JSON.stringify(['gpt-4.1']) },
  ];
  const db = makeDb(rows);
  const r = await mod.syncGroupModelIndex({ DB: db }, 7, ['openai::gpt-4o', 'openai::gpt-4.1', 'anthropic::claude']);
  check('[7] 返回 accounts=3(两个平台都命中)', r.accounts === 3, JSON.stringify(r));
  check('[7] 返回 models=3(小写去重计数)', r.models === 3, JSON.stringify(r));
  check('[7] 一个 batch 写 3 条 UPDATE', db.batches.length === 1 && db.batches[0].length === 3);
  const stmt0 = db.batches[0][0];
  check('[7] UPDATE 写 accounts.model_index', /UPDATE accounts SET model_index/.test(stmt0.sql));
  check('[7] bind 顺序 = [json, now, id]', stmt0.args.length === 3 && typeof stmt0.args[1] === 'string' && stmt0.args[2] === 1, JSON.stringify(stmt0.args));
  check('[7] 写入内容与判重结果一致', JSON.parse(stmt0.args[0]).join(',') === 'gpt-4o,gpt-4.1', String(stmt0.args[0]));

  const emptyDb = makeDb([{ id: 1, platform: 'openai', model_index: '[]' }]);
  const r2 = await mod.syncGroupModelIndex({ DB: emptyDb }, 7, null);
  check('[7] 空关联不触发任何 batch', r2.accounts === 0 && emptyDb.batches.length === 0);
}

// ---------------------------------------------------------------- [8] 静态守卫: 已接入保存路径
{
  const api = readFileSync(join(root, 'src', 'admin-api.ts'), 'utf8');
  check('[8] admin-api.ts import 了 syncGroupModelIndex', /import \{ syncGroupModelIndex \} from '\.\/group-model-index'/.test(api));
  check('[8] PUT /groups/:id 分支调用 syncGroupModelIndex', /body\.model_allowlist !== undefined[\s\S]{0,120}syncGroupModelIndex\(env, id, body\.model_allowlist\)/.test(api));
  check('[8] 响应带 index_sync', /index_sync: indexSync/.test(api));
  check('[8] 审计记录同步计数', /index_sync accounts=\$\{indexSync\.accounts\}/.test(api));
}

console.log('\n结果: ' + passed + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
