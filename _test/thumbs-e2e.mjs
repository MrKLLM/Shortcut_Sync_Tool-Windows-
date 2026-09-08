/**
 * _test/thumbs-e2e.mjs —— 缩略图服务端到端验证
 * 链路：collect（新鲜度跳过）→ PS 批量生成 → 落盘 dev-ino.jpg → 按需单张兜底
 * 断言：批量生成 3 张 / 复跑零重做 / 源图变新后重做 1 张 / ensureThumb 兜底与拒绝 /
 *       getMetaByPath 带宽高（/api/images 的数据源）
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

process.chdir(path.resolve(import.meta.dirname, '..'));
const { buildThumbsAsync, thumbStats, ensureThumb, isThumbable } = await import('../server/lib/thumbs.js');
const { buildIndex, getMetaByPath } = await import('../server/lib/imgidx.js');

let failed = 0;
const check = (label, ok, extra = '') => {
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${extra ? '：' + extra : ''}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const THUMB_DIR = path.resolve('server/data/thumbs');
const listDir = () => new Set(fs.existsSync(THUMB_DIR) ? fs.readdirSync(THUMB_DIR) : []);

/** 等一轮建库结束 */
async function waitDone() {
  let s = thumbStats();
  for (let i = 0; i < 300 && s.building; i++) { await sleep(100); s = thumbStats(); }
  return s;
}

/* ---------- 造 3 张 1x1 PNG + 一个假 webp（System.Drawing 解不了，应拒绝） ---------- */
const LIB = path.join(os.tmpdir(), 'flat-thumbs-test', 'lib');
fs.rmSync(path.dirname(LIB), { recursive: true, force: true });
fs.mkdirSync(LIB, { recursive: true });
const PNG1x1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
for (const n of ['a.png', 'b.png', 'c.png']) fs.writeFileSync(path.join(LIB, n), PNG1x1);
fs.writeFileSync(path.join(LIB, 'fake.webp'), Buffer.from('RIFF0000WEBPVP8 '));
check('造 3 张 PNG + 1 个假 webp', fs.readdirSync(LIB).length === 4);
check('isThumbable 判定', isThumbable('a.png') && isThumbable('b.JPG') && !isThumbable('fake.webp'));

buildIndex([LIB]);   // 供 getMetaByPath 用
check('getMetaByPath 带宽高', (() => {
  const m = getMetaByPath(path.join(LIB, 'a.png'));
  return m && m.w === 1 && m.h === 1 && Array.isArray(m.t);
})());

/* ---------- 首轮批量建库 ---------- */
const before = listDir();
check('启动建库', buildThumbsAsync([LIB]).started === true);
let s = await waitDone();
const after = listDir();
const added = [...after].filter((f) => !before.has(f));
check('3 张全部生成', s.done === 3 && s.total === 3 && !s.lastError && added.length === 3,
  `done=${s.done} total=${s.total} added=${added.length} err=${s.lastError || '无'}`);
check('缩略图都是 jpg 且非空', added.every((f) => f.endsWith('.jpg') && fs.statSync(path.join(THUMB_DIR, f)).size > 0));

/* ---------- 复跑：全部新鲜，零重做 ---------- */
check('启动复跑', buildThumbsAsync([LIB]).started === true);
s = await waitDone();
check('复跑零重做', s.total === 0 && s.done === 0, `total=${s.total} done=${s.done}`);

/* ---------- 源图变新 → 只重做那张 ---------- */
const future = new Date(Date.now() + 10_000);
fs.utimesSync(path.join(LIB, 'b.png'), future, future);
check('启动过期重建', buildThumbsAsync([LIB]).started === true);
s = await waitDone();
check('只重做变新的 1 张', s.total === 1 && s.done === 1, `total=${s.total} done=${s.done}`);

/* ---------- ensureThumb 按需兜底 ---------- */
const tp = await ensureThumb(path.join(LIB, 'a.png'));
check('ensureThumb 命中已有缩略图', tp && fs.existsSync(tp) && after.has(path.basename(tp)));
check('ensureThumb 拒绝 webp', (await ensureThumb(path.join(LIB, 'fake.webp'))) === null);
check('ensureThumb 拒绝不存在的文件', (await ensureThumb(path.join(LIB, 'nope.png'))) === null);

/* ---------- 清理：临时目录、测试期间新增的缩略图、索引元数据 ---------- */
fs.rmSync(path.dirname(LIB), { recursive: true, force: true });
for (const f of added) { try { fs.unlinkSync(path.join(THUMB_DIR, f)); } catch { /* 无所谓 */ } }
buildIndex([]);
const REAL = 'D:\\美图\\鸣潮\\官图和二创(扁平视图)';
if (fs.existsSync(REAL)) buildIndex([REAL]);

console.log(`\n${failed === 0 ? '全部通过' : failed + ' 项失败'}`);
if (failed) process.exitCode = 1;
