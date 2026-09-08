/**
 * _test/viewer-e2e.mjs —— 看图器接口验证
 * 用真实的扁平目录（886 张硬链接）测 /api/images 与 /api/file（含 Range 请求）。
 */

import fs from 'node:fs';

const BASE = 'http://localhost:8787';
const DIR = 'D:\\美图\\鸣潮\\官图和二创(扁平视图)';

let failed = 0;
const check = (label, ok, extra = '') => {
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${extra ? '：' + extra : ''}`);
};

// 1) 列目录
const r1 = await fetch(`${BASE}/api/images?dir=${encodeURIComponent(DIR)}`);
const j1 = await r1.json();
check('目录列表返回 200', r1.ok);
check('识别出全部图片', j1.total > 800, `total=${j1.total}`);
check('条目带 size/mtime', j1.images?.[0] && typeof j1.images[0].size === 'number' && typeof j1.images[0].mtime === 'number');

// 2) 错误处理
const r2 = await fetch(`${BASE}/api/images?dir=${encodeURIComponent('D:\\不存在的目录xyz')}`);
check('不存在的目录返回 400', r2.status === 400);

// 3) 取第一个文件，验证 Content-Type 与大小
const first = j1.images[0];
const url = `${BASE}/api/file?dir=${encodeURIComponent(DIR)}&name=${encodeURIComponent(first.name)}`;
const r3 = await fetch(url);
const buf = Buffer.from(await r3.arrayBuffer());
check('文件返回 200', r3.ok);
check('Content-Type 正确', (r3.headers.get('content-type') || '').startsWith('image/'), r3.headers.get('content-type'));
check('内容完整', buf.length === first.size, `${buf.length} / ${first.size}`);
check('支持 Range', r3.headers.get('accept-ranges') === 'bytes');

// 4) Range 请求（模拟视频拖进度条）
const r4 = await fetch(url, { headers: { Range: 'bytes=0-99' } });
const b4 = Buffer.from(await r4.arrayBuffer());
check('Range 返回 206', r4.status === 206, `status=${r4.status}`);
check('Range 长度正确', b4.length === 100, `len=${b4.length}`);
check('Content-Range 头正确', r4.headers.get('content-range') === `bytes 0-99/${first.size}`, r4.headers.get('content-range'));

// 5) 首页是新构建产物（动态对照磁盘上 dist/index.html 实际引用的 bundle，
//    不硬编码 hash —— vite 每次构建 hash 都会变，写死必挂）
const r5 = await fetch(BASE);
const html = await r5.text();
const diskHtml = fs.readFileSync('dist/index.html', 'utf8');
const bundle = (diskHtml.match(/assets\/index-[^"']+\.js/) || [])[0];
check('首页为新构建', Boolean(bundle) && html.includes(bundle), bundle || 'dist 里没找到 bundle 引用');

console.log(failed === 0 ? '\n全部通过' : `\n${failed} 项失败`);
if (failed) process.exitCode = 1;
