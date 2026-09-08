/**
 * _test/phash-e2e.mjs —— dHash 查重端到端验证
 *
 * 用 PowerShell 造 4 张测试图：
 *   a.png  蓝金渐变 400x300（对角方向 A）
 *   b.png  a 的完整副本（改名字）          → 距离应 = 0
 *   c.png  a 的缩小版 200x150              → 距离应 ≤ 5（缩放重复）
 *   d.png  金蓝渐变 400x300（颜色对调 = 方向 B，水平明暗整个反转 → 距离 ≈ 64）
 * 验证：建库 → 分组 → 移出视图的删除语义（链接可删、文件本体拒删）。
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';

process.chdir(path.resolve(import.meta.dirname, '..'));
const { buildHashIndexAsync, hashStats, findDupes, removeFromView } = await import('../server/lib/phash.js');

const TMP = path.join(os.tmpdir(), 'flat-phash-test');
fs.rmSync(TMP, { recursive: true, force: true });
fs.mkdirSync(path.join(TMP, 'lib'), { recursive: true });
fs.mkdirSync(path.join(TMP, 'view'), { recursive: true });

let failed = 0;
const check = (label, ok, extra = '') => {
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${extra ? '：' + extra : ''}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ---------- 造图（PowerShell System.Drawing，笔刷填充，秒级完成） ---------- */
const LIB = path.join(TMP, 'lib');
const VIEW = path.join(TMP, 'view');
const gen = `Add-Type -AssemblyName System.Drawing
function New-Grad([string]$p, [int]$w, [int]$h, [int]$mode) {
  $bmp = New-Object System.Drawing.Bitmap -ArgumentList $w, $h
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  # mode 0：蓝->金 45° 渐变；mode 1：金->蓝（颜色对调，明暗方向反转）
  $c1 = if ($mode -eq 0) { [System.Drawing.Color]::FromArgb(255, 30, 120, 220) } else { [System.Drawing.Color]::FromArgb(255, 255, 200, 60) }
  $c2 = if ($mode -eq 0) { [System.Drawing.Color]::FromArgb(255, 255, 200, 60) } else { [System.Drawing.Color]::FromArgb(255, 30, 120, 220) }
  $rect = New-Object System.Drawing.Rectangle -ArgumentList 0, 0, $w, $h
  $brush = New-Object System.Drawing.Drawing2D.LinearGradientBrush -ArgumentList $rect, $c1, $c2, 45
  $g.FillRectangle($brush, 0, 0, $w, $h)
  $brush.Dispose()
  $g.Dispose()
  $bmp.Save($p, [System.Drawing.Imaging.ImageFormat]::Png)
  $bmp.Dispose()
}
$lib = '${LIB.replace(/'/g, "''")}'
New-Grad (Join-Path $lib 'a.png') 400 300 0
Copy-Item (Join-Path $lib 'a.png') (Join-Path $lib 'b.png')
New-Grad (Join-Path $lib 'c.png') 200 150 0
# d = 颜色对调的同款渐变，明暗方向反转，与 a 的 dHash 距离应接近 64。
# 不再用 FromFile+RotateFlip 造镜像 —— 上一版 FromFile 返回 null，整段报错
New-Grad (Join-Path $lib 'd.png') 400 300 1
Write-Output GEN-OK`;
const genFile = path.join(TMP, 'gen.ps1');
// 必须带 UTF-8 BOM 写入：PS5.1 读无 BOM 文件时把中文注释当 GBK 解，
// 字节错位会吞掉换行符，让注释后的语句被静默跳过（零报错、退出码 0）
fs.writeFileSync(genFile, '\uFEFF' + gen, 'utf8');
const genOut = execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', genFile], { encoding: 'utf8' });
check('造图', genOut.includes('GEN-OK') && fs.existsSync(path.join(LIB, 'd.png')));

/* ---------- 建库（a/b/c 相似，d 不同） ---------- */
// 只看临时库目录：img-hash.json 里还有真实库的条目，全局计数没意义
const scoped = (t) => findDupes({ threshold: t, dirs: [LIB] });
const started = buildHashIndexAsync([LIB]);
check('建库启动', started.started);
let st = hashStats();
for (let i = 0; i < 150 && st.building; i++) { await sleep(200); st = hashStats(); }
check('建库完成且全部解码', !st.lastError && scoped(12).total === 4, `err=${st.lastError || '无'}`);

/* ---------- 分组 ---------- */
const r = scoped(8);
check('发现 1 组重复', r.groups.length === 1, `groups=${r.groups.length}`);
const names = r.groups[0] ? r.groups[0].items.map((x) => x.n).sort() : [];
check('组内是 a/b/c（副本+缩放版）', names.join(',') === 'a.png,b.png,c.png', names.join(','));
// 线性渐变缩放后哈希几乎不变，c 在阈值 0 也可能并入组里，所以只断言 a/b 在、d 不在
const g0 = scoped(0).groups[0]?.items.map((x) => x.n) || [];
check('阈值 0 组里含 a 和 b', g0.includes('a.png') && g0.includes('b.png'), g0.join(','));
check('d 不在任何组里', scoped(12).groups.every((g) => !g.items.some((x) => x.n === 'd.png')));

/* ---------- 移出视图的删除语义 ---------- */
const r1 = removeFromView(path.join(LIB, 'a.png'));
check('文件本体拒绝删除', !r1.removed && /本体/.test(r1.reason), r1.reason);

const aSrc = path.join(LIB, 'a.png');
const aView = path.join(VIEW, 'a_link.png');
fs.linkSync(aSrc, aView);
const r2 = removeFromView(aView);
check('硬链接允许移出', r2.removed === true);
check('原图仍在', fs.existsSync(aSrc));
check('链接已删', !fs.existsSync(aView));

/* ---------- 真实图库：886 张建库 + 查重冒烟 ---------- */
const REAL = 'D:\\美图\\鸣潮\\官图和二创(扁平视图)';
if (fs.existsSync(REAL)) {
  console.log('\n--- 真实图库 ---');
  buildHashIndexAsync([REAL]);
  let rs = hashStats();
  for (let i = 0; i < 600 && rs.building; i++) { await sleep(1000); rs = hashStats(); }
  check('真实库建库完成', !rs.building && rs.totalFiles > 800, `total=${rs.totalFiles} err=${rs.lastError || '无'}`);
  const t0 = Date.now();
  const dupes = findDupes({ threshold: 8 });
  console.log(`      比对 ${dupes.total} 张耗时 ${Date.now() - t0}ms，相似对 ${dupes.pairs}，重复组 ${dupes.groups.length}`);
  const g0 = dupes.groups[0];
  if (g0) console.log('      最大组：', g0.items.map((x) => `${x.n}(${x.w}x${x.h},${Math.round(x.s / 1024)}KB)`).join(' | '));
}

// 最后：先清掉临时目录再增量复跑，测试图出库，给服务端留一份只剩真实图的干净哈希库
fs.rmSync(TMP, { recursive: true, force: true });
if (fs.existsSync(REAL)) {
  buildHashIndexAsync([REAL]);
  let rf = hashStats();
  for (let i = 0; i < 120 && rf.building; i++) { await sleep(500); rf = hashStats(); }
  console.log(`      清理后复跑：库里 ${rf.totalFiles} 张（测试图已出库）`);
}

console.log(`\n${failed === 0 ? '全部通过' : failed + ' 项失败'}，临时目录已清理`);
if (failed) process.exitCode = 1;
