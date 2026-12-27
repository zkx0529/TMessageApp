'use strict';
/**
 * 上传媒体校验：扩展名白名单 + MIME 一致性 + 文件头魔数校验。
 * 只允许图片/视频/音频，拒绝 html/svg/js/exe 等可执行/可渲染为页面的类型，
 * 防止把上传目录变成存储型 XSS 或恶意文件分发点。
 *
 * 注意 webm 的音视频歧义：扩展名同为 .webm，按声明的 MIME 判 kind
 * （audio/webm -> audio，其余 -> video）；魔数同为 EBML 头，无法再细分。
 */

/** 扩展名 -> { kind（webm 为 null，按 mime 定）, mimes: 允许声明的 MIME, canonical: 回报的 MIME } */
const EXT_RULES = {
  '.png':  { kind: 'image', mimes: ['image/png'], canonical: 'image/png' },
  '.jpg':  { kind: 'image', mimes: ['image/jpeg', 'image/jpg'], canonical: 'image/jpeg' },
  '.jpeg': { kind: 'image', mimes: ['image/jpeg', 'image/jpg'], canonical: 'image/jpeg' },
  '.gif':  { kind: 'image', mimes: ['image/gif'], canonical: 'image/gif' },
  '.webp': { kind: 'image', mimes: ['image/webp'], canonical: 'image/webp' },
  '.mp4':  { kind: 'video', mimes: ['video/mp4'], canonical: 'video/mp4' },
  '.mov':  { kind: 'video', mimes: ['video/quicktime'], canonical: 'video/quicktime' },
  '.webm': { kind: null,    mimes: ['video/webm', 'audio/webm'], canonical: null },
  '.mp3':  { kind: 'audio', mimes: ['audio/mpeg', 'audio/mp3'], canonical: 'audio/mpeg' },
  '.m4a':  { kind: 'audio', mimes: ['audio/mp4', 'audio/x-m4a', 'audio/m4a'], canonical: 'audio/mp4' },
  '.wav':  { kind: 'audio', mimes: ['audio/wav', 'audio/x-wav', 'audio/wave'], canonical: 'audio/wav' },
  '.ogg':  { kind: 'audio', mimes: ['audio/ogg', 'application/ogg'], canonical: 'audio/ogg' },
};

/** MIME -> 扩展名（文件名无扩展名时按 MIME 推断） */
const MIME_TO_EXT = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/gif': '.gif',
  'image/webp': '.webp',
  'video/mp4': '.mp4',
  'video/quicktime': '.mov',
  'video/webm': '.webm',
  'audio/webm': '.webm',
  'audio/mpeg': '.mp3',
  'audio/mp4': '.m4a',
  'audio/x-m4a': '.m4a',
  'audio/wav': '.wav',
  'audio/x-wav': '.wav',
  'audio/ogg': '.ogg',
};

function ascii(buf, start, len) {
  return buf.length >= start + len ? buf.toString('latin1', start, start + len) : '';
}

/** ISO-BMFF（mp4/mov/m4a）文件头：偏移 4 处 'ftyp'，偏移 8 处 major brand */
function ftypBrand(buf) {
  if (buf.length < 12 || ascii(buf, 4, 4) !== 'ftyp') return null;
  return ascii(buf, 8, 4);
}

const MP4_BRANDS = new Set([
  'isom', 'iso2', 'iso3', 'iso4', 'iso5', 'iso6', 'avc1', 'mp41', 'mp42',
  'dash', 'M4V ', 'MSNV', '3gp4', '3gp5', '3g2a', 'F4V ', 'f4v ',
]);
const M4A_BRANDS = new Set(['M4A ', 'M4B ', 'M4P ', 'mp42']);

/** 魔数是否与扩展名一致 */
function magicMatches(ext, buf) {
  if (!buf || buf.length < 4) return false;
  switch (ext) {
    case '.png':
      return buf.length >= 8 &&
        buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 &&
        buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a;
    case '.jpg':
    case '.jpeg':
      return buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
    case '.gif': {
      const head = ascii(buf, 0, 6);
      return head === 'GIF87a' || head === 'GIF89a';
    }
    case '.webp':
      return ascii(buf, 0, 4) === 'RIFF' && ascii(buf, 8, 4) === 'WEBP';
    case '.wav':
      return ascii(buf, 0, 4) === 'RIFF' && ascii(buf, 8, 4) === 'WAVE';
    case '.ogg':
      return ascii(buf, 0, 4) === 'OggS';
    case '.webm':
      // EBML 头（webm/mkv 同源；扩展名白名单已排除 .mkv）
      return buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3;
    case '.mp4': {
      const brand = ftypBrand(buf);
      return !!brand && MP4_BRANDS.has(brand);
    }
    case '.mov': {
      const brand = ftypBrand(buf);
      return brand === 'qt  ';
    }
    case '.m4a': {
      const brand = ftypBrand(buf);
      return !!brand && M4A_BRANDS.has(brand);
    }
    case '.mp3': {
      if (ascii(buf, 0, 3) === 'ID3') return true;
      // MPEG 音频帧同步：0xFFEx 且 layer 位非 0（排除 ADTS 等误判的下限校验）
      return buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0 && (buf[1] & 0x06) !== 0;
    }
    default:
      return false;
  }
}

/**
 * 校验一次上传。成功返回 { ext, kind, mime }（mime 为规范值），失败返回 { error }。
 * @param {string} rawName 客户端声明的原始文件名
 * @param {string} declaredMime Content-Type（已去参数、小写）
 * @param {Buffer} buf 文件内容
 */
function validateUpload(rawName, declaredMime, buf) {
  const name = String(rawName || '');
  const dot = name.lastIndexOf('.');
  let ext = dot >= 0 ? name.slice(dot).toLowerCase() : '';
  if (!/^\.[a-z0-9]{1,6}$/.test(ext)) ext = '';
  if (!ext) ext = MIME_TO_EXT[declaredMime] || '';

  const rule = EXT_RULES[ext];
  if (!rule) {
    return { error: '不支持的文件类型，仅允许图片（png/jpg/gif/webp）、视频（mp4/webm/mov）和音频（mp3/m4a/wav/ogg/webm）' };
  }
  // 声明了具体 MIME 时必须与扩展名相符（octet-stream 视为未声明，只看魔数）
  if (declaredMime && declaredMime !== 'application/octet-stream' &&
      !rule.mimes.includes(declaredMime)) {
    return { error: '文件类型与扩展名不一致' };
  }
  if (!magicMatches(ext, buf)) {
    return { error: '文件内容与扩展名不一致，已拒绝' };
  }
  const kind = rule.kind || (declaredMime === 'audio/webm' ? 'audio' : 'video');
  const mime = rule.canonical || (kind === 'audio' ? 'audio/webm' : 'video/webm');
  return { ext, kind, mime };
}

/** 头像 dataURL 允许的 MIME -> 扩展名（只允许位图，拒绝 svg） */
const AVATAR_MIME_EXT = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/webp': '.webp',
  'image/gif': '.gif',
};

/**
 * 校验头像图片字节与声明 MIME 是否一致（魔数）。
 * @returns {string|null} 扩展名，非法时 null
 */
function avatarExtFor(mime, buf) {
  const ext = AVATAR_MIME_EXT[String(mime || '').toLowerCase()];
  if (!ext) return null;
  return magicMatches(ext, buf) ? ext : null;
}

module.exports = { EXT_RULES, validateUpload, magicMatches, avatarExtFor };
