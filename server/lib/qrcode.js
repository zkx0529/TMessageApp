'use strict';
/**
 * 零依赖 QR Code 编码器（Byte 模式、纠错等级 M、版本 1-10 自动选最小版本）。
 *
 * 用途：管理面板「扫码加入」二维码（内容为 tmessage://join?... URI，
 * 长度通常 < 120 字节，版本 10-M 的 Byte 容量为 213 字节，足够覆盖
 * 域名/IP:端口 + 邀请码）。超过容量时抛错，调用方回 400/500 提示。
 *
 * 实现要点（QR 规范 ISO/IEC 18004）：
 *   - GF(256) 本原多项式 0x11D，Reed-Solomon 纠错码生成
 *   - 数据分块（组1/组2）+ 数据码/EC 码交织
 *   - 8 种掩码逐一试放，按规范四条罚分规则选总分最低者
 *   - 格式信息 BCH(15,5)（M 级指示位 00），版本 >= 7 附版本信息 BCH(18,6)
 *
 * 导出：
 *   encodeQr(text) -> { version, size, modules }  modules[y][x] 为 true=黑
 *   qrSvg(text, { scale, quiet, dark, light }) -> SVG 字符串
 */

// 版本 1-10、纠错 M 的分块表：
// [每块 EC 码字数, [[组1块数, 组1每块数据码字数], [组2块数, 组2每块数据码字数]]]
const EC_TABLE_M = [
  null,
  [10, [[1, 16]]],            // V1: 数据 16,  总码字 26
  [16, [[1, 28]]],            // V2: 数据 28,  总 44
  [26, [[1, 44]]],            // V3: 数据 44,  总 70
  [18, [[2, 32]]],            // V4: 数据 64,  总 100
  [24, [[2, 43]]],            // V5: 数据 86,  总 134
  [16, [[4, 27]]],            // V6: 数据 108, 总 172
  [18, [[4, 31]]],            // V7: 数据 124, 总 196
  [22, [[2, 38], [2, 39]]],   // V8: 数据 154, 总 242
  [22, [[3, 36], [2, 37]]],   // V9: 数据 182, 总 292
  [26, [[4, 43], [1, 44]]],   // V10: 数据 216, 总 346
];
const MAX_VERSION = EC_TABLE_M.length - 1;

// 对齐图案中心坐标（版本 1 无）
const ALIGNMENT_CENTERS = [
  null,
  [],
  [6, 18],
  [6, 22],
  [6, 26],
  [6, 30],
  [6, 34],
  [6, 22, 38],
  [6, 24, 42],
  [6, 26, 46],
  [6, 28, 50],
];

// 余数位（remainder bits）
const REMAINDER_BITS = [0, 0, 7, 7, 7, 7, 7, 0, 0, 0, 0];

/* ---------------- GF(256) 与 Reed-Solomon ---------------- */

const GF_EXP = new Array(512);
const GF_LOG = new Array(256);
(function buildGfTables() {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];
})();

function gfMul(a, b) {
  if (!a || !b) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

/** RS 生成多项式系数（最高次项系数 1 省略），degree = EC 码字数 */
function rsDivisor(degree) {
  const result = new Array(degree).fill(0);
  result[degree - 1] = 1;
  let root = 1;
  for (let i = 0; i < degree; i++) {
    for (let j = 0; j < result.length; j++) {
      result[j] = gfMul(result[j], root);
      if (j + 1 < result.length) result[j] ^= result[j + 1];
    }
    root = gfMul(root, 0x02);
  }
  return result;
}

/** 计算数据块的 EC 码字 */
function rsRemainder(data, divisor) {
  const result = new Array(divisor.length).fill(0);
  for (const b of data) {
    const factor = b ^ result.shift();
    result.push(0);
    for (let i = 0; i < divisor.length; i++) {
      result[i] ^= gfMul(divisor[i], factor);
    }
  }
  return result;
}

/* ---------------- 数据编码（Byte 模式） ---------------- */

function dataCapacityCodewords(version) {
  const [, groups] = EC_TABLE_M[version];
  return groups.reduce((sum, [count, len]) => sum + count * len, 0);
}

/** Byte 模式可容纳的字节数（模式指示 4 位 + 长度位：V1-9 为 8 位，V10+ 为 16 位） */
function byteCapacity(version) {
  const lenBits = version <= 9 ? 8 : 16;
  return Math.floor((dataCapacityCodewords(version) * 8 - 4 - lenBits) / 8);
}

class BitBuffer {
  constructor() { this.bits = []; }
  append(value, length) {
    for (let i = length - 1; i >= 0; i--) this.bits.push((value >>> i) & 1);
  }
  get length() { return this.bits.length; }
}

/** 编码为交织后的全部码字（数据 + EC），返回字节数组 */
function encodeCodewords(bytes, version) {
  const capacityCw = dataCapacityCodewords(version);
  const bb = new BitBuffer();
  bb.append(0b0100, 4); // Byte 模式
  bb.append(bytes.length, version <= 9 ? 8 : 16);
  for (const b of bytes) bb.append(b, 8);

  // 终止符 + 补齐到字节边界 + 填充字节 0xEC/0x11 交替
  const capacityBits = capacityCw * 8;
  bb.append(0, Math.min(4, capacityBits - bb.length));
  bb.append(0, (8 - (bb.length % 8)) % 8);
  for (let pad = 0xec; bb.length < capacityBits; pad ^= 0xec ^ 0x11) {
    bb.append(pad, 8);
  }

  const data = new Array(capacityCw);
  for (let i = 0; i < capacityCw; i++) {
    let byte = 0;
    for (let j = 0; j < 8; j++) byte = (byte << 1) | bb.bits[i * 8 + j];
    data[i] = byte;
  }

  // 分块 + 逐块 EC + 交织
  const [ecLen, groups] = EC_TABLE_M[version];
  const divisor = rsDivisor(ecLen);
  const blocks = [];
  let offset = 0;
  for (const [count, len] of groups) {
    for (let i = 0; i < count; i++) {
      const blockData = data.slice(offset, offset + len);
      offset += len;
      blocks.push({ data: blockData, ec: rsRemainder(blockData, divisor) });
    }
  }
  const result = [];
  const maxDataLen = Math.max(...blocks.map((b) => b.data.length));
  for (let i = 0; i < maxDataLen; i++) {
    for (const block of blocks) {
      if (i < block.data.length) result.push(block.data[i]);
    }
  }
  for (let i = 0; i < ecLen; i++) {
    for (const block of blocks) result.push(block.ec[i]);
  }
  return result;
}

/* ---------------- 矩阵绘制 ---------------- */

function makeMatrix(size) {
  return {
    size,
    modules: Array.from({ length: size }, () => new Array(size).fill(false)),
    isFunction: Array.from({ length: size }, () => new Array(size).fill(false)),
  };
}

function setFunction(m, x, y, dark) {
  if (x < 0 || x >= m.size || y < 0 || y >= m.size) return;
  m.modules[y][x] = !!dark;
  m.isFunction[y][x] = true;
}

/** 定位图案 + 分隔符（中心 cx,cy） */
function drawFinder(m, cx, cy) {
  for (let dy = -4; dy <= 4; dy++) {
    for (let dx = -4; dx <= 4; dx++) {
      const dist = Math.max(Math.abs(dx), Math.abs(dy));
      setFunction(m, cx + dx, cy + dy, dist !== 2 && dist !== 4);
    }
  }
}

function drawAlignment(m, cx, cy) {
  for (let dy = -2; dy <= 2; dy++) {
    for (let dx = -2; dx <= 2; dx++) {
      const dist = Math.max(Math.abs(dx), Math.abs(dy));
      setFunction(m, cx + dx, cy + dy, dist !== 1);
    }
  }
}

/** 格式信息位（15 位）：M 级指示位 00 + 掩码号，BCH 纠错后异或掩码 0x5412 */
function formatBits(mask) {
  const data = (0b00 << 3) | mask;
  let rem = data;
  for (let i = 0; i < 10; i++) {
    rem = (rem << 1) ^ (((rem >> 9) & 1) * 0x537);
  }
  return (((data << 10) | rem) ^ 0x5412) & 0x7fff;
}

function drawFormatBits(m, mask) {
  const bits = formatBits(mask);
  const getBit = (i) => ((bits >>> i) & 1) !== 0;
  // 第一份：环绕左上定位图案
  for (let i = 0; i <= 5; i++) setFunction(m, 8, i, getBit(i));
  setFunction(m, 8, 7, getBit(6));
  setFunction(m, 8, 8, getBit(7));
  setFunction(m, 7, 8, getBit(8));
  for (let i = 9; i < 15; i++) setFunction(m, 14 - i, 8, getBit(i));
  // 第二份：右上横排 + 左下竖排
  for (let i = 0; i < 8; i++) setFunction(m, m.size - 1 - i, 8, getBit(i));
  for (let i = 8; i < 15; i++) setFunction(m, 8, m.size - 15 + i, getBit(i));
  setFunction(m, 8, m.size - 8, true); // 固定黑模块
}

/** 版本信息（版本 >= 7，18 位，左下/右上各一份 6x3） */
function drawVersionBits(m, version) {
  let rem = version;
  for (let i = 0; i < 12; i++) {
    rem = (rem << 1) ^ (((rem >> 11) & 1) * 0x1f25);
  }
  const bits = (version << 12) | rem;
  for (let i = 0; i < 18; i++) {
    const dark = ((bits >>> i) & 1) !== 0;
    setFunction(m, m.size - 11 + (i % 3), Math.floor(i / 3), dark);
    setFunction(m, Math.floor(i / 3), m.size - 11 + (i % 3), dark);
  }
}

function drawFunctionPatterns(m, version) {
  // 时序图案
  for (let i = 0; i < m.size; i++) {
    setFunction(m, 6, i, i % 2 === 0);
    setFunction(m, i, 6, i % 2 === 0);
  }
  drawFinder(m, 3, 3);
  drawFinder(m, m.size - 4, 3);
  drawFinder(m, 3, m.size - 4);

  const centers = ALIGNMENT_CENTERS[version];
  for (let i = 0; i < centers.length; i++) {
    for (let j = 0; j < centers.length; j++) {
      // 跳过与定位图案重叠的三个角
      const isCorner =
        (i === 0 && j === 0) ||
        (i === 0 && j === centers.length - 1) ||
        (i === centers.length - 1 && j === 0);
      if (!isCorner) drawAlignment(m, centers[j], centers[i]);
    }
  }

  drawFormatBits(m, 0); // 先占位（标记功能模块），选定掩码后重绘
  if (version >= 7) drawVersionBits(m, version);
}

/** 把码字位流按蛇形双列填入非功能模块，末尾补余数位（0） */
function placeDataBits(m, codewords, version) {
  const totalBits = codewords.length * 8 + REMAINDER_BITS[version];
  let i = 0;
  for (let right = m.size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5; // 跳过竖直时序列
    for (let vert = 0; vert < m.size; vert++) {
      for (let j = 0; j < 2; j++) {
        const x = right - j;
        const upward = ((right + 1) & 2) === 0;
        const y = upward ? m.size - 1 - vert : vert;
        if (!m.isFunction[y][x] && i < totalBits) {
          const bit = i < codewords.length * 8
            ? (codewords[i >> 3] >>> (7 - (i & 7))) & 1
            : 0;
          m.modules[y][x] = bit !== 0;
          i++;
        }
      }
    }
  }
}

const MASK_CONDITIONS = [
  (x, y) => (x + y) % 2 === 0,
  (x, y) => y % 2 === 0,
  (x, y) => x % 3 === 0,
  (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(y / 2) + Math.floor(x / 3)) % 2 === 0,
  (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
  (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0,
  (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
];

function applyMask(m, mask) {
  const cond = MASK_CONDITIONS[mask];
  for (let y = 0; y < m.size; y++) {
    for (let x = 0; x < m.size; x++) {
      if (!m.isFunction[y][x] && cond(x, y)) {
        m.modules[y][x] = !m.modules[y][x];
      }
    }
  }
}

/* ---------------- 罚分（掩码选择） ---------------- */

function penaltyScore(modules) {
  const size = modules.length;
  let score = 0;

  // 规则1：行/列连续同色 >= 5
  const runPenalty = (line) => {
    let s = 0;
    let runColor = line[0];
    let runLen = 1;
    for (let i = 1; i < line.length; i++) {
      if (line[i] === runColor) {
        runLen++;
      } else {
        if (runLen >= 5) s += 3 + (runLen - 5);
        runColor = line[i];
        runLen = 1;
      }
    }
    if (runLen >= 5) s += 3 + (runLen - 5);
    return s;
  };
  for (let y = 0; y < size; y++) {
    score += runPenalty(modules[y]);
    score += runPenalty(modules.map((row) => row[y]));
  }

  // 规则2：2x2 同色块
  for (let y = 0; y < size - 1; y++) {
    for (let x = 0; x < size - 1; x++) {
      const c = modules[y][x];
      if (c === modules[y][x + 1] && c === modules[y + 1][x] &&
          c === modules[y + 1][x + 1]) {
        score += 3;
      }
    }
  }

  // 规则3：类定位图案 1011101 且一侧有 4 格白边
  const patternPenalty = (line) => {
    let s = 0;
    for (let i = 0; i + 7 <= line.length; i++) {
      const seg = line.slice(i, i + 7);
      const isPattern = seg[0] && !seg[1] && seg[2] && seg[3] && seg[4] &&
        !seg[5] && seg[6];
      if (!isPattern) continue;
      const beforeWhite = i >= 4 && line.slice(i - 4, i).every((v) => !v);
      const afterWhite = i + 11 <= line.length &&
        line.slice(i + 7, i + 11).every((v) => !v);
      if (beforeWhite || afterWhite) s += 40;
    }
    return s;
  };
  for (let y = 0; y < size; y++) {
    score += patternPenalty(modules[y]);
    score += patternPenalty(modules.map((row) => row[y]));
  }

  // 规则4：黑模块占比偏离 50%
  let dark = 0;
  for (const row of modules) for (const v of row) if (v) dark++;
  const percent = (dark * 100) / (size * size);
  const lower = Math.floor(percent / 5) * 5;
  const upper = Math.ceil(percent / 5) * 5;
  score += Math.min(
    Math.abs(lower - 50) / 5, Math.abs(upper - 50) / 5) * 10;

  return score;
}

/* ---------------- 对外接口 ---------------- */

/**
 * 编码文本为 QR 矩阵（UTF-8 Byte 模式、纠错 M、自动选最小版本 1-10）。
 * @returns {{version:number, size:number, modules:boolean[][]}}
 */
function encodeQr(text) {
  const bytes = Buffer.from(String(text == null ? '' : text), 'utf8');
  let version = 0;
  for (let v = 1; v <= MAX_VERSION; v++) {
    if (bytes.length <= byteCapacity(v)) { version = v; break; }
  }
  if (!version) {
    throw new Error(
      `内容过长，无法生成二维码（${bytes.length} 字节，上限 ${byteCapacity(MAX_VERSION)} 字节）`);
  }

  const codewords = encodeCodewords(bytes, version);
  const size = version * 4 + 17;

  let best = null;
  for (let mask = 0; mask < 8; mask++) {
    const m = makeMatrix(size);
    drawFunctionPatterns(m, version);
    placeDataBits(m, codewords, version);
    applyMask(m, mask);
    drawFormatBits(m, mask);
    const score = penaltyScore(m.modules);
    if (!best || score < best.score) best = { score, modules: m.modules };
  }
  return { version, size, modules: best.modules };
}

/**
 * 生成二维码 SVG（白底黑码，含静区）。
 * opts: scale 每模块像素（默认 8）、quiet 静区模块数（默认 4）
 */
function qrSvg(text, opts = {}) {
  const scale = Math.min(Math.max(Math.floor(Number(opts.scale)) || 8, 1), 40);
  const quiet = Math.min(Math.max(
    opts.quiet === undefined ? 4 : Math.floor(Number(opts.quiet)) || 0, 0), 16);
  const { size, modules } = encodeQr(text);
  const dim = (size + quiet * 2) * scale;

  let d = '';
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (modules[y][x]) {
        d += `M${(x + quiet) * scale} ${(y + quiet) * scale}` +
          `h${scale}v${scale}h${-scale}z`;
      }
    }
  }
  return '<svg xmlns="http://www.w3.org/2000/svg" ' +
    `width="${dim}" height="${dim}" viewBox="0 0 ${dim} ${dim}" ` +
    'role="img" aria-label="QR code">' +
    `<rect width="${dim}" height="${dim}" fill="#ffffff"/>` +
    `<path d="${d}" fill="#000000"/></svg>`;
}

module.exports = { encodeQr, qrSvg, byteCapacity, MAX_VERSION };
