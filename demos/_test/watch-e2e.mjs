/**
 * _test/watch-e2e.mjs —— 常驻同步（Watch 模式）端到端验证
 *
 * 验证两条最关键、也最容易出错的语义：
 *   A. 数据模式（硬链接/复制）：源图被删，扁平目录里的那份是最后一份，
 *      绝不能自动删 → 标记为「孤立」，由用户手动清理。
 *   B. 指针模式（.lnk/符号链接）：源图被删，链接只是空壳 → 自动摘除。
 * 外加：新增自动同步、手动删除记为隐藏、恢复隐藏、删除视图清链接。
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

process.chdir(path.resolve(import.meta.dirname, '..'));
const { listWatches, createWatch, startWatch, stopWatch, syncWatch, purgeOrphans, deleteWatch, getLog } =
  await import('../server/lib/watcher.js');

const TMP = path.join(os.tmpdir(), 'flat-watch-test');
fs.rmSync(TMP, { recursive: true, force: true });

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const check = (label, got, want) => {
  const ok = got === want;
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}：${got}（期望 ${want}）`);
};

/**
 * 造一套源目录 + 输出目录
 * @param {string} tag 子目录名
 * @returns {{src:string, out:string}}
 */
const mkDirs = (tag) => {
  const src = path.join(TMP, tag, 'src', '角色A');
  const out = path.join(TMP, tag, 'flat');
  fs.mkdirSync(src, { recursive: true });
  return { src, out };
};

const baseCfg = (src, out, mode) => ({
  sources: [path.dirname(src)],
  output: out,
  mode,
  naming: 'parent',
  separator: '_',
  extensions: ['png'],
  maxDepth: 0,
  minSizeKB: 0,
  keyword: '',
  includeTopLevel: true,
  sort: 'name',
  overwrite: false,
});

const shot = (dir, n) => fs.writeFileSync(path.join(dir, `${n}.png`), Buffer.alloc(2048, n.charCodeAt(0)));
const count = (out) => (fs.existsSync(out) ? fs.readdirSync(out).length : 0);
const st = (id) => listWatches().find((w) => w.id === id);

/* ============================================================
 * A. 硬链接：数据模式，源删了要保命
 * ============================================================ */
console.log('\n=== A. 硬链接模式（数据模式）===');
{
  const { src, out } = mkDirs('hard');
  shot(src, 'a'); shot(src, 'b'); shot(src, 'c');

  const w = await createWatch({ name: 'hard', cfg: baseCfg(src, out, 'hardlink') });
  await startWatch(w.id);
  check('1 首次同步', count(out), 3);

  shot(src, 'd');
  await wait(2600);
  await syncWatch(w.id, { reason: 'test' });
  check('2 源目录新增图后自动同步', count(out), 4);

  fs.unlinkSync(path.join(src, 'b.png'));
  await wait(2600);
  await syncWatch(w.id, { reason: 'test' });
  check('3 源图删除后【不】自动删（保住最后一份）', count(out), 4);
  check('3b 标记为孤立', st(w.id).orphaned, 1);

  const purged = await purgeOrphans(w.id);
  check('4 手动清理孤立项', count(out), 3);
  console.log('   清掉：', purged.removed);

  const victim = fs.readdirSync(out)[0];
  fs.unlinkSync(path.join(out, victim));
  await syncWatch(w.id, { reason: 'test' });
  check('5 扁平目录手动删除后不重建', count(out), 2);
  check('5b hidden 计数', st(w.id).hidden, 1);

  await syncWatch(w.id, { unhide: true, reason: 'test' });
  check('6 恢复隐藏', count(out), 3);

  console.log('   --- 日志 ---');
  for (const l of getLog(w.id)) console.log('   ', l.level, l.msg);

  stopWatch(w.id);
  check('7 停止后 running', st(w.id).running, false);

  const del = await deleteWatch(w.id, { removeLinks: true });
  check('8 删除视图并清链接', count(out), 0);
  console.log('   清掉链接数：', del.removedLinks);
}

/* ============================================================
 * B. 快捷方式：指针模式，源删了自动摘
 * ============================================================ */
console.log('\n=== B. 快捷方式模式（指针模式）===');
{
  const { src, out } = mkDirs('lnk');
  shot(src, 'x'); shot(src, 'y');

  const w = await createWatch({ name: 'lnk', cfg: baseCfg(src, out, 'shortcut') });
  await startWatch(w.id);
  check('1 首次同步', count(out), 2);

  fs.unlinkSync(path.join(src, 'y.png'));
  await wait(2600);
  await syncWatch(w.id, { reason: 'test' });
  check('2 源图删除后【自动】摘除空壳链接', count(out), 1);
  check('2b 无孤立项', st(w.id).orphaned, 0);

  stopWatch(w.id);
  await deleteWatch(w.id, { removeLinks: true });
}

fs.rmSync(TMP, { recursive: true, force: true });
console.log(`\n${failed === 0 ? '全部通过' : failed + ' 项失败'}，临时目录已清理`);
if (failed) process.exitCode = 1;
