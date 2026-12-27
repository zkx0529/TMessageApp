'use strict';
/**
 * 数据备份 / 恢复（零依赖，手写 ustar tar 打包与解包）
 *
 * 备份内容：tmessage.db（settings 已在库内，含邀请码）+ uploads/ 全部文件。
 * 明确不打包：config.json、config/push.json 等密钥文件（按白名单收集，天然排除）。
 * 备份目录：<DATA_DIR>/backups/，文件名 tmessage-backup-YYYYMMDD-HHmmss.tar
 * （恢复前的自动快照为 tmessage-backup-pre-restore-YYYYMMDD-HHmmss.tar）。
 *
 * 恢复方案（热恢复，无需重启）：
 *   1. 解包到临时目录并校验（tar 校验和、条目白名单、sqlite integrity_check + 关键表）；
 *   2. 先给当前数据打一份 pre-restore 快照；
 *   3. WAL checkpoint 后关闭数据库连接，原子换入备份的 db 文件与 uploads 目录
 *      （旧文件先改名保留，任一步失败即回滚并重开旧库）；
 *   4. 重开连接（自动建表/迁移/无管理员时提升最老用户），登录立即可用。
 * 全程同步 IO：打包/解包期间事件循环阻塞，换来的是数据库文件复制时
 * 不会有并发写入——对家庭/小团队规模的数据量这是可靠且简单的取舍。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { DatabaseSync } = require('node:sqlite');
const store = require('./db');

const BACKUP_DIR = path.join(store.DATA_DIR, 'backups');
const BACKUP_NAME_RE = /^tmessage-backup-(pre-restore-)?\d{8}-\d{6}(-\d+)?\.tar$/;

function isValidBackupName(name) {
  return typeof name === 'string' && BACKUP_NAME_RE.test(name);
}

function ensureBackupDir() {
  fs.mkdirSync(BACKUP_DIR, { recursive: true });
}

function backupPath(name) {
  if (!isValidBackupName(name)) return null;
  return path.join(BACKUP_DIR, name);
}

function stampOf(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}` +
    `-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

/** 递归统计目录内普通文件数量与总字节（不存在返回 0） */
function dirStats(dir) {
  let count = 0;
  let bytes = 0;
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return { count, bytes };
  }
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      const sub = dirStats(full);
      count += sub.count;
      bytes += sub.bytes;
    } else if (e.isFile()) {
      try {
        bytes += fs.statSync(full).size;
        count += 1;
      } catch { /* 文件刚被删则忽略 */ }
    }
  }
  return { count, bytes };
}

/** 递归收集目录内普通文件：[{ arcname, filePath }]（跳过符号链接等非普通文件） */
function collectFiles(dir, arcPrefix, out) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  entries.sort((a, b) => (a.name < b.name ? -1 : 1));
  for (const e of entries) {
    const full = path.join(dir, e.name);
    const arc = `${arcPrefix}/${e.name}`;
    if (e.isDirectory()) collectFiles(full, arc, out);
    else if (e.isFile()) out.push({ arcname: arc, filePath: full });
  }
  return out;
}

/* ---------------- ustar 打包 ---------------- */

function tarHeader(arcname, size, mtimeSec) {
  const buf = Buffer.alloc(512, 0);
  let name = arcname;
  let prefix = '';
  if (Buffer.byteLength(name) > 100) {
    // ustar prefix 字段：按 '/' 切分，prefix <=155 字节、name <=100 字节
    // 找一个能让两段都装下的切分点
    let split = -1;
    for (let i = arcname.indexOf('/'); i !== -1; i = arcname.indexOf('/', i + 1)) {
      const pre = arcname.slice(0, i);
      const rest = arcname.slice(i + 1);
      if (Buffer.byteLength(pre) <= 155 && Buffer.byteLength(rest) <= 100) {
        split = i;
        break;
      }
    }
    if (split === -1) throw new Error(`文件名过长，无法打包：${arcname}`);
    prefix = arcname.slice(0, split);
    name = arcname.slice(split + 1);
  }
  const writeStr = (str, offset, length) => {
    buf.write(str, offset, length, 'utf8');
  };
  const writeOctal = (value, offset, length) => {
    const s = Math.floor(value).toString(8).padStart(length - 1, '0');
    buf.write(s.slice(-(length - 1)), offset, length - 1, 'ascii');
    buf[offset + length - 1] = 0;
  };
  writeStr(name, 0, 100);
  writeOctal(0o644, 100, 8);          // mode
  writeOctal(0, 108, 8);              // uid
  writeOctal(0, 116, 8);              // gid
  writeOctal(size, 124, 12);          // size
  writeOctal(mtimeSec, 136, 12);      // mtime
  buf.fill(0x20, 148, 156);           // chksum 先填空格参与计算
  buf[156] = 0x30;                    // typeflag '0' 普通文件
  writeStr('ustar', 257, 6);          // magic "ustar\0"
  writeStr('00', 263, 2);             // version
  if (prefix) writeStr(prefix, 345, 155);
  let sum = 0;
  for (let i = 0; i < 512; i++) sum += buf[i];
  const chk = sum.toString(8).padStart(6, '0');
  buf.write(chk, 148, 6, 'ascii');
  buf[154] = 0;
  buf[155] = 0x20;
  return buf;
}

const COPY_BUF = Buffer.alloc(1024 * 1024);

function writeTarEntry(outFd, arcname, filePath) {
  const stat = fs.statSync(filePath);
  fs.writeSync(outFd, tarHeader(arcname, stat.size, Math.floor(stat.mtimeMs / 1000)));
  const inFd = fs.openSync(filePath, 'r');
  try {
    let remaining = stat.size;
    while (remaining > 0) {
      const n = fs.readSync(inFd, COPY_BUF, 0, Math.min(COPY_BUF.length, remaining), null);
      if (n <= 0) throw new Error(`读取文件失败：${filePath}`);
      fs.writeSync(outFd, COPY_BUF.subarray(0, n));
      remaining -= n;
    }
  } finally {
    fs.closeSync(inFd);
  }
  const pad = (512 - (stat.size % 512)) % 512;
  if (pad) fs.writeSync(outFd, Buffer.alloc(pad, 0));
}

/**
 * 创建备份。preRestore=true 时文件名带 pre-restore 标记。
 * 返回 { name, size, createdAt }。
 */
function createBackup({ preRestore = false } = {}) {
  ensureBackupDir();
  // 先把 WAL 合并进主库，保证打包的 tmessage.db 是完整一致的
  store.checkpoint();

  const base = preRestore
    ? `tmessage-backup-pre-restore-${stampOf()}`
    : `tmessage-backup-${stampOf()}`;
  let name = `${base}.tar`;
  for (let i = 1; fs.existsSync(path.join(BACKUP_DIR, name)); i++) {
    name = `${base}-${i}.tar`;
  }
  const finalPath = path.join(BACKUP_DIR, name);
  const tmpPath = `${finalPath}.tmp-${crypto.randomBytes(4).toString('hex')}`;

  const entries = [{ arcname: 'tmessage.db', filePath: store.DB_FILE }];
  collectFiles(store.UPLOAD_DIR, 'uploads', entries);

  const fd = fs.openSync(tmpPath, 'w');
  try {
    for (const e of entries) writeTarEntry(fd, e.arcname, e.filePath);
    fs.writeSync(fd, Buffer.alloc(1024, 0)); // tar 结束标记：两个零块
    fs.fsyncSync(fd);
  } catch (err) {
    try { fs.closeSync(fd); } catch { /* ignore */ }
    try { fs.unlinkSync(tmpPath); } catch { /* ignore */ }
    throw err;
  }
  fs.closeSync(fd);
  fs.renameSync(tmpPath, finalPath); // 原子落盘，列表里不会出现半成品
  const stat = fs.statSync(finalPath);
  return { name, size: stat.size, createdAt: Math.floor(stat.mtimeMs) };
}

function listBackups() {
  ensureBackupDir();
  const out = [];
  for (const name of fs.readdirSync(BACKUP_DIR)) {
    if (!isValidBackupName(name)) continue;
    try {
      const stat = fs.statSync(path.join(BACKUP_DIR, name));
      if (!stat.isFile()) continue;
      out.push({ name, size: stat.size, createdAt: Math.floor(stat.mtimeMs) });
    } catch { /* ignore */ }
  }
  out.sort((a, b) => b.createdAt - a.createdAt || (a.name < b.name ? 1 : -1));
  return out;
}

function deleteBackup(name) {
  const file = backupPath(name);
  if (!file) return false;
  try {
    fs.unlinkSync(file);
    return true;
  } catch {
    return false;
  }
}

/* ---------------- ustar 解包 ---------------- */

function readCString(buf, offset, length) {
  const slice = buf.subarray(offset, offset + length);
  const nul = slice.indexOf(0);
  return slice.subarray(0, nul === -1 ? length : nul).toString('utf8');
}

function parseOctal(buf, offset, length) {
  const s = buf.subarray(offset, offset + length).toString('ascii')
    .replace(/\0/g, ' ').trim();
  if (!s) return 0;
  const n = parseInt(s, 8);
  if (!Number.isFinite(n) || n < 0) throw new Error('备份文件损坏（数值字段无效）');
  return n;
}

function verifyHeaderChecksum(header) {
  const stored = parseOctal(header, 148, 8);
  let sum = 0;
  for (let i = 0; i < 512; i++) {
    sum += i >= 148 && i < 156 ? 0x20 : header[i];
  }
  if (sum !== stored) throw new Error('备份文件损坏（校验和不匹配）');
}

/**
 * 把备份 tar 解到 destDir。条目白名单：tmessage.db 与 uploads/** 普通文件；
 * 拒绝绝对路径、.. 穿越、符号链接等一切其他条目类型。
 */
function extractTar(tarPath, destDir) {
  const fd = fs.openSync(tarPath, 'r');
  const header = Buffer.alloc(512);
  const extracted = [];
  try {
    for (;;) {
      const read = fs.readSync(fd, header, 0, 512, null);
      if (read === 0) break; // EOF
      if (read < 512) throw new Error('备份文件损坏（截断）');
      if (header.every((b) => b === 0)) break; // 结束零块
      verifyHeaderChecksum(header);
      const magic = readCString(header, 257, 6);
      if (magic !== 'ustar' && magic !== '') {
        throw new Error('备份文件格式不支持（非 ustar）');
      }
      const namePart = readCString(header, 0, 100);
      const prefix = readCString(header, 345, 155);
      const arcname = prefix ? `${prefix}/${namePart}` : namePart;
      const size = parseOctal(header, 124, 12);
      const typeflag = String.fromCharCode(header[156] || 0x30);

      const isDir = typeflag === '5';
      if (typeflag !== '0' && typeflag !== '\0' && !isDir) {
        throw new Error(`备份文件包含不支持的条目类型：${arcname}`);
      }
      if (
        !arcname || arcname.startsWith('/') || arcname.includes('\\') ||
        arcname.split('/').includes('..') ||
        !(arcname === 'tmessage.db' || arcname === 'uploads' ||
          arcname.startsWith('uploads/'))
      ) {
        throw new Error(`备份文件包含非法路径：${arcname}`);
      }

      const dest = path.join(destDir, ...arcname.split('/'));
      const rel = path.relative(destDir, dest);
      if (rel.startsWith('..') || path.isAbsolute(rel)) {
        throw new Error(`备份文件包含非法路径：${arcname}`);
      }

      if (isDir) {
        fs.mkdirSync(dest, { recursive: true });
      } else {
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        const outFd = fs.openSync(dest, 'w');
        try {
          let remaining = size;
          while (remaining > 0) {
            const n = fs.readSync(fd, COPY_BUF, 0,
              Math.min(COPY_BUF.length, remaining), null);
            if (n <= 0) throw new Error('备份文件损坏（数据截断）');
            fs.writeSync(outFd, COPY_BUF.subarray(0, n));
            remaining -= n;
          }
        } finally {
          fs.closeSync(outFd);
        }
        extracted.push(arcname);
      }
      if (isDir && size > 0) {
        // 目录条目理论上无数据，有则跳过
        let remaining = size;
        while (remaining > 0) {
          const n = fs.readSync(fd, COPY_BUF, 0,
            Math.min(COPY_BUF.length, remaining), null);
          if (n <= 0) throw new Error('备份文件损坏（数据截断）');
          remaining -= n;
        }
      }
      const pad = (512 - (size % 512)) % 512;
      if (pad) {
        const skipped = fs.readSync(fd, Buffer.alloc(pad), 0, pad, null);
        if (skipped < pad) throw new Error('备份文件损坏（截断）');
      }
    }
  } finally {
    fs.closeSync(fd);
  }
  return extracted;
}

/** 校验解包出的数据库可用：integrity_check + 关键表存在；顺带 checkpoint 折叠 WAL */
function validateDatabaseFile(dbPath) {
  let conn;
  try {
    conn = new DatabaseSync(dbPath);
  } catch (err) {
    throw new Error(`备份中的数据库无法打开：${err.message}`);
  }
  try {
    const row = conn.prepare('PRAGMA integrity_check').get();
    const result = row ? Object.values(row)[0] : '';
    if (result !== 'ok') throw new Error('备份中的数据库完整性校验失败');
    const tables = conn.prepare(
      `SELECT name FROM sqlite_master WHERE type = 'table'`).all()
      .map((r) => String(r.name));
    for (const t of ['users', 'messages', 'sessions']) {
      if (!tables.includes(t)) {
        throw new Error(`备份中的数据库缺少 ${t} 表，不是有效的 TMessage 备份`);
      }
    }
    try { conn.exec('PRAGMA wal_checkpoint(TRUNCATE);'); } catch { /* ignore */ }
  } finally {
    try { conn.close(); } catch { /* ignore */ }
  }
  for (const suffix of ['-wal', '-shm']) {
    try { fs.unlinkSync(dbPath + suffix); } catch { /* ignore */ }
  }
}

function moveIntoPlace(src, dest) {
  try {
    fs.renameSync(src, dest);
  } catch (err) {
    if (err.code !== 'EXDEV') throw err;
    // 跨文件系统：复制后删除（目录则递归复制）
    fs.cpSync(src, dest, { recursive: true });
    fs.rmSync(src, { recursive: true, force: true });
  }
}

/**
 * 热恢复：校验 -> pre-restore 快照 -> 关连接换文件 -> 重开（自动迁移）。
 * 任一步失败都尽量回滚到恢复前的数据并重开旧库。
 * 返回 { preRestore: 快照文件名 }。
 */
function restoreBackup(name) {
  const src = backupPath(name);
  if (!src || !fs.existsSync(src)) {
    const err = new Error('备份不存在');
    err.status = 404;
    throw err;
  }
  ensureBackupDir();
  const tmpDir = path.join(
    BACKUP_DIR, `.restore-${crypto.randomBytes(6).toString('hex')}`);
  fs.mkdirSync(tmpDir, { recursive: true });

  let preRestore = null;
  let oldDbTmp = null;
  let oldUploadsTmp = null;
  let swapped = false;
  try {
    const extracted = extractTar(src, tmpDir);
    if (!extracted.includes('tmessage.db')) {
      throw new Error('备份中没有 tmessage.db，不是有效的 TMessage 备份');
    }
    validateDatabaseFile(path.join(tmpDir, 'tmessage.db'));

    // 恢复前自动快照当前数据（出问题可再恢复回来）
    preRestore = createBackup({ preRestore: true }).name;

    store.checkpoint();
    store.closeDb();

    // 旧库/旧 uploads 先改名保留，确认新数据可用后再删
    oldDbTmp = `${store.DB_FILE}.pre-restore-${crypto.randomBytes(4).toString('hex')}`;
    if (fs.existsSync(store.DB_FILE)) fs.renameSync(store.DB_FILE, oldDbTmp);
    for (const suffix of ['-wal', '-shm']) {
      try { fs.unlinkSync(store.DB_FILE + suffix); } catch { /* ignore */ }
    }
    if (fs.existsSync(store.UPLOAD_DIR)) {
      oldUploadsTmp = `${store.UPLOAD_DIR}.pre-restore-${crypto.randomBytes(4).toString('hex')}`;
      moveIntoPlace(store.UPLOAD_DIR, oldUploadsTmp);
    }

    moveIntoPlace(path.join(tmpDir, 'tmessage.db'), store.DB_FILE);
    const tmpUploads = path.join(tmpDir, 'uploads');
    if (fs.existsSync(tmpUploads)) moveIntoPlace(tmpUploads, store.UPLOAD_DIR);
    else fs.mkdirSync(store.UPLOAD_DIR, { recursive: true });
    swapped = true;

    store.reopenDb(); // 建表/迁移/无管理员时提升最老用户
    store.countUsers(); // 冒烟：新库可查
  } catch (err) {
    // 回滚：换回旧库与旧 uploads 并重开（若已关连接/已换入）
    if (oldDbTmp || swapped) {
      try { store.closeDb(); } catch { /* ignore */ }
      try {
        fs.rmSync(store.DB_FILE, { force: true });
        for (const suffix of ['-wal', '-shm']) {
          fs.rmSync(store.DB_FILE + suffix, { force: true });
        }
        if (oldDbTmp && fs.existsSync(oldDbTmp)) {
          fs.renameSync(oldDbTmp, store.DB_FILE);
          oldDbTmp = null;
        }
        fs.rmSync(store.UPLOAD_DIR, { recursive: true, force: true });
        if (oldUploadsTmp && fs.existsSync(oldUploadsTmp)) {
          moveIntoPlace(oldUploadsTmp, store.UPLOAD_DIR);
          oldUploadsTmp = null;
        } else {
          fs.mkdirSync(store.UPLOAD_DIR, { recursive: true });
        }
        store.reopenDb();
      } catch (rollbackErr) {
        console.error('[backup] 恢复失败且回滚也失败，请用 pre-restore 快照手动恢复',
          rollbackErr);
      }
    }
    throw err;
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    if (oldDbTmp) fs.rmSync(oldDbTmp, { force: true });
    if (oldUploadsTmp) fs.rmSync(oldUploadsTmp, { recursive: true, force: true });
  }
  return { preRestore };
}

module.exports = {
  BACKUP_DIR,
  isValidBackupName,
  backupPath,
  createBackup,
  listBackups,
  deleteBackup,
  restoreBackup,
  dirStats,
};
