/**
 * imgmeta.js —— 零依赖的图片尺寸探测
 *
 * 只读文件头，不做整图解码：
 *   · JPEG   扫描 SOF0~SOF15 标记段（跳过 C4/C8/CC），尺寸在标记段偏移 5/7
 *   · PNG    IHDR 块，大端 uint32，固定偏移 16/20
 *   · GIF    小端 uint16，偏移 6/8
 *   · BMP    小端 int32，偏移 18/22（top-down 时高度为负，取绝对值）
 *   · WebP   分 VP8（有损）/ VP8L（无损）/ VP8X（扩展）三种块格式
 *
 * 策略：先读 256KB。PNG/GIF/BMP/WebP 前 32 字节就够；
 * JPEG 的 SOF 一般在 EXIF 之后（EXIF 可能大到 ~64KB），256KB 覆盖绝大多数；
 * 极端情况按 256KB 分块续读（带 4 字节重叠防标记被切断）。
 *
 * 已知取舍：不解析 EXIF 方向标记，横竖以原始像素为准。
 */

import fs from 'node:fs';

/** 单次读取块大小 */
const CHUNK = 262_144;
/** JPEG 最多扫描 4MB 头部，超出视为损坏 */
const JPEG_MAX_SCAN = 4 * 1024 * 1024;

/**
 * 探测图片尺寸
 * @param {string} file 文件路径
 * @returns {{w:number, h:number}|null} 尺寸；无法识别返回 null
 */
export function probeImage(file) {
  let fd;
  try { fd = fs.openSync(file, 'r'); } catch { return null; }
  try {
    const size = fs.fstatSync(fd).size;
    let buf = Buffer.alloc(Math.min(CHUNK, size));
    let read = fs.readSync(fd, buf, 0, buf.length, 0);
    if (read !== buf.length) buf = buf.subarray(0, read);

    if (isPng(buf)) return pngDims(buf);
    if (isGif(buf)) return gifDims(buf);
    if (isBmp(buf)) return bmpDims(buf);
    if (isWebp(buf)) return webpDims(buf);
    if (isJpeg(buf)) {
      let dims = jpegDims(buf);
      let pos = buf.length;
      while (!dims && pos < size && pos < JPEG_MAX_SCAN) {
        const next = Buffer.alloc(Math.min(CHUNK, size - pos + 4));
        const n = fs.readSync(fd, next, 0, next.length, pos - 4);
        buf = Buffer.concat([buf.subarray(buf.length - 4), next.subarray(0, n)]);
        pos += n;
        dims = jpegDims(buf);
      }
      return dims;
    }
    return null;
  } catch {
    return null;
  } finally {
    try { fs.closeSync(fd); } catch { /* 关闭失败无所谓 */ }
  }
}

/* ---------------- 各格式识别与解析 ---------------- */

function isJpeg(b) { return b.length > 3 && b[0] === 0xFF && b[1] === 0xD8; }
function isPng(b) {
  return b.length > 24 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4E && b[3] === 0x47
    && b[4] === 0x0D && b[5] === 0x0A && b[6] === 0x1A && b[7] === 0x0A;
}
function isGif(b) { return b.length > 10 && b.toString('ascii', 0, 3) === 'GIF'; }
function isBmp(b) { return b.length > 26 && b[0] === 0x42 && b[1] === 0x4D; }
function isWebp(b) { return b.length > 30 && b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP'; }

function pngDims(b) {
  const w = b.readUInt32BE(16);
  const h = b.readUInt32BE(20);
  return w && h ? { w, h } : null;
}

function gifDims(b) {
  const w = b.readUInt16LE(6);
  const h = b.readUInt16LE(8);
  return w && h ? { w, h } : null;
}

function bmpDims(b) {
  const w = b.readInt32LE(18);
  const h = Math.abs(b.readInt32LE(22));
  return w && h ? { w, h } : null;
}

function webpDims(b) {
  const fourcc = b.toString('ascii', 12, 16);
  if (fourcc === 'VP8 ') {
    // 有损：帧头 3 字节 + 同步码 9D 01 2A，随后宽高各 14 位小端
    if (b[23] === 0x9D && b[24] === 0x01 && b[25] === 0x2A) {
      const w = b.readUInt16LE(26) & 0x3FFF;
      const h = b.readUInt16LE(28) & 0x3FFF;
      return w && h ? { w, h } : null;
    }
  } else if (fourcc === 'VP8L') {
    // 无损：签名 0x2F 后 4 字节小端，低 14 位是宽-1，接着 14 位是高-1
    const bits = b.readUInt32LE(21);
    const w = (bits & 0x3FFF) + 1;
    const h = ((bits >> 14) & 0x3FFF) + 1;
    return w && h ? { w, h } : null;
  } else if (fourcc === 'VP8X') {
    // 扩展：4 字节标志后是 24 位小端的宽-1 / 高-1
    const w = b.readUIntLE(24, 3) + 1;
    const h = b.readUIntLE(27, 3) + 1;
    return w && h ? { w, h } : null;
  }
  return null;
}

function jpegDims(b) {
  let i = 2;
  while (i + 9 < b.length) {
    if (b[i] !== 0xFF) { i++; continue; }
    const m = b[i + 1];
    // 无长度段的标记：SOI/TEM/RSTn
    if (m === 0xD8 || m === 0x01 || (m >= 0xD0 && m <= 0xD7)) { i += 2; continue; }
    if (i + 4 > b.length) break;
    const len = b.readUInt16BE(i + 2);
    if (len < 2) return null;
    // SOF0~SOF15（排除 DHT/DAC/JPG/JPG 扩展），含渐进式 SOF2
    if (m >= 0xC0 && m <= 0xCF && m !== 0xC4 && m !== 0xC8 && m !== 0xCC) {
      if (i + 9 > b.length) return null;
      const h = b.readUInt16BE(i + 5);
      const w = b.readUInt16BE(i + 7);
      return w && h ? { w, h } : null;
    }
    i += 2 + len;
  }
  return null;
}
