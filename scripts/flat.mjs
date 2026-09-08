#!/usr/bin/env node
/**
 * flat.mjs —— 扁平化看图工具的命令行入口（零第三方依赖）
 *
 * 用途：把多层目录里的图片汇总到一个平铺目录，只建链接、不复制原图。
 *      已存在的条目会自动跳过，所以重复执行就是「增量补齐新图」。
 *
 * 用法示例：
 *   node scripts/flat.mjs                         增量生成（默认硬链接 + 父目录命名）
 *   node scripts/flat.mjs --mode shortcut          改用快捷方式 .lnk
 *   node scripts/flat.mjs --clean                  先清空输出目录里的旧 .lnk
 *   node scripts/flat.mjs --naming parent-index    命名改成「角色_文件名_001」
 *   node scripts/flat.mjs --source "D:\其它目录"    指定源（可重复传，默认鸣潮图库）
 *   node scripts/flat.mjs --output "D:\某处"        指定输出目录
 *   node scripts/flat.mjs --ext png,jpg            只处理指定扩展名
 *   node scripts/flat.mjs --open                   完成后自动打开输出目录
 *
 * 参数：
 *   --source <dir>     源目录，可重复传多个（默认 D:\美图\鸣潮\官图和二创）
 *   --output <dir>     输出目录（默认在第一个源目录同级建 "xxx(扁平视图)"）
 *   --mode <mode>      hardlink | shortcut | symlink | copy（默认 hardlink）
 *   --naming <rule>    flat | parent | fullpath | parent-index（默认 parent）
 *   --separator <s>    目录与文件名之间的分隔符（默认 _）
 *   --ext <list>       扩展名，逗号分隔（默认 jpg,jpeg,png,gif,webp,bmp）
 *   --min-size <KB>    小于该体积的文件跳过（默认 0 不过滤）
 *   --filter <kw>      文件名包含该关键字才处理（默认空）
 *   --max-depth <n>    最大递归层级，0 不限（默认 0）
 *   --sort <by>        name | mtime-desc | size-desc（默认 name）
 *   --clean            生成前清空输出目录里的旧 .lnk
 *   --overwrite        覆盖已存在的同名条目（默认跳过）
 *   --open             完成后在资源管理器打开输出目录
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';

// 关键：server/lib/fsutils.js 用 process.cwd() 定位清单目录与 PowerShell 脚本，
// 因此无论从哪里调用本脚本，都先切回项目根目录，避免路径错乱。
const __dirname = path.dirname(fileURLToPath(import.meta.url));
process.chdir(path.resolve(__dirname, '..'));

const { createLinks, clearShortcuts, scanSources, openInExplorer } = await import('../server/lib/fsutils.js');

/* ---------------- 参数解析 ---------------- */

/**
 * 解析命令行参数
 * @param {string[]} argv 参数数组（不含 node 与脚本路径）
 * @returns {Object} 解析结果
 */
function parseArgs(argv) {
  const opt = { sources: [], flags: {} };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const key = a.slice(2);
    const next = argv[i + 1];
    const hasNext = next !== undefined && !next.startsWith('--');

    if (key === 'source') { if (hasNext) { opt.sources.push(next); i++; } continue; }
    if (key === 'clean' || key === 'overwrite' || key === 'open') { opt.flags[key] = true; continue; }
    if (hasNext) { opt.flags[key] = next; i++; }
  }
  return opt;
}

const argv = process.argv.slice(2);
const { sources, flags } = parseArgs(argv);

const cfgSources = sources.length ? sources : ['D:\\美图\\鸣潮\\官图和二创'];
const mode = flags.mode || 'hardlink';
const output = flags.output || `${cfgSources[0].replace(/[\\/]+$/, '')}(扁平视图)`;

/** 生成配置 */
const cfg = {
  sources: cfgSources,
  output,
  mode,
  naming: flags.naming || 'parent',
  separator: flags.separator || '_',
  extensions: (flags.ext || 'jpg,jpeg,png,gif,webp,bmp').split(',').map((s) => s.trim()).filter(Boolean),
  minSizeKB: Number(flags['min-size']) || 0,
  keyword: flags.filter || '',
  maxDepth: Number(flags['max-depth']) || 0,
  sort: flags.sort || 'name',
  includeTopLevel: true,
  overwrite: Boolean(flags.overwrite),
};

/* ---------------- 执行 ---------------- */

console.log('');
console.log('  扁平化看图工具 — 命令行模式');
console.log('  ──────────────────────────────');
console.log(`  源目录   ${cfg.sources.join('\n            ')}`);
console.log(`  输出目录 ${cfg.output}`);
console.log(`  模式     ${mode}${mode === 'hardlink' ? '（硬链接，缩略图正常、不占额外空间）' : ''}`);
console.log(`  命名     ${cfg.naming}`);
console.log('');

// 换模式前需要清掉另一模式的产物，否则两种链接会混在一个目录里
if (flags.clean) {
  const cleared = clearShortcuts(cfg.output);
  console.log(`  已清空旧快捷方式 ${cleared.removed} 个`);
}

const { stats } = scanSources(cfg);
console.log(`  扫描到 ${stats.total} 个文件，来源分组 ${stats.dirCount} 个`);

if (stats.total === 0) {
  console.log('\n  没有匹配的文件，检查一下源目录或过滤条件。\n');
  process.exit(0);
}

let last = 0;
const result = await createLinks(cfg, (done, total) => {
  if (done - last >= 200 || done === total) {
    last = done;
    process.stdout.write(`\r  进度 ${done}/${total}   `);
  }
});

console.log('\n  ──────────────────────────────');
console.log(`  新建 ${result.created} 个，跳过 ${result.skipped} 个，失败 ${result.failed} 个`);
console.log(`  清单 ${result.manifestId}（可用 GUI 的「撤销」一键清除本次生成的链接）`);
if (result.errors?.length) {
  console.log(`  错误 ${result.errors.length} 条：`);
  result.errors.slice(0, 8).forEach((e) => console.log('    ' + e));
}
console.log('');

if (flags.open) openInExplorer(cfg.output);
