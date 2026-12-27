'use strict';
/**
 * 数据层：Node.js >= 22.5 内置 node:sqlite（零第三方依赖）
 *
 * 数据目录规则（TM_DATA_DIR）：
 *   - 设置 TM_DATA_DIR=<dir> 时：数据库 = <dir>/tmessage.db，上传目录 = <dir>/uploads/
 *     （Windows 服务化时指向 %ProgramData%\TMessage，程序目录只读/升级不丢数据）
 *   - 未设置时（本地默认，保持原版布局）：数据库 = server/data/tmessage.db，
 *     上传目录 = server/uploads/
 */
const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const SERVER_ROOT = path.join(__dirname, '..');
const CUSTOM_DATA_DIR = process.env.TM_DATA_DIR
  ? path.resolve(process.env.TM_DATA_DIR)
  : null;

const DATA_DIR = CUSTOM_DATA_DIR || path.join(SERVER_ROOT, 'data');
const UPLOAD_DIR = CUSTOM_DATA_DIR
  ? path.join(CUSTOM_DATA_DIR, 'uploads')
  : path.join(SERVER_ROOT, 'uploads');
const DB_FILE = path.join(DATA_DIR, 'tmessage.db');

for (const dir of [DATA_DIR, UPLOAD_DIR]) {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

/**
 * 打开数据库并完成建表 + 迁移。备份恢复时需要关闭连接、替换文件、再重开，
 * 因此 db / q 用 let 持有，模块内函数闭包引用变量本身，重开后自动指向新连接；
 * 对外通过 getter 暴露（见文件末尾），调用方每次取 store.db / store.q 都是最新连接。
 */
function openDb() {
  const conn = new DatabaseSync(DB_FILE);
  conn.exec('PRAGMA journal_mode = WAL;');
  conn.exec('PRAGMA synchronous = NORMAL;');
  conn.exec('PRAGMA foreign_keys = ON;');
  createSchema(conn);
  migrate(conn);
  return conn;
}

function createSchema(db) {
  db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  username      TEXT    NOT NULL UNIQUE COLLATE NOCASE,
  nickname      TEXT    NOT NULL,
  password      TEXT    NOT NULL,
  avatar        TEXT,
  signature     TEXT    DEFAULT '',
  created_at    INTEGER NOT NULL,
  last_seen     INTEGER NOT NULL DEFAULT 0,
  role          TEXT    NOT NULL DEFAULT 'user',    -- admin | user
  status        TEXT    NOT NULL DEFAULT 'active'   -- active | disabled
);

CREATE TABLE IF NOT EXISTS messages (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  sender_id        INTEGER NOT NULL,
  receiver_id      INTEGER NOT NULL,   -- 单聊为对方 id；群聊置 0（见 group_id）
  type             TEXT    NOT NULL DEFAULT 'text',   -- text | image | voice | video
  content          TEXT,
  media_url        TEXT,
  media_name       TEXT,
  duration         REAL    DEFAULT 0,
  quote_id         INTEGER,
  recalled         INTEGER NOT NULL DEFAULT 0,
  deleted_sender   INTEGER NOT NULL DEFAULT 0,
  deleted_receiver INTEGER NOT NULL DEFAULT 0,
  read_at          INTEGER,            -- 单聊已读时间；群聊已读见 group_members
  created_at       INTEGER NOT NULL,
  group_id         INTEGER,            -- 群聊 id；单聊为 NULL
  mentions         TEXT                -- 群聊 @ 的 userId 数组（JSON 文本）
);

CREATE INDEX IF NOT EXISTS idx_msg_pair      ON messages (sender_id, receiver_id, id);
CREATE INDEX IF NOT EXISTS idx_msg_receiver  ON messages (receiver_id, read_at);

-- 群聊：status=disabled 时成员只能看不能发（管理面板停用）
CREATE TABLE IF NOT EXISTS groups (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  name         TEXT    NOT NULL,
  avatar       TEXT,
  owner_id     INTEGER NOT NULL,
  announcement TEXT    NOT NULL DEFAULT '',
  status       TEXT    NOT NULL DEFAULT 'active',   -- active | disabled
  created_at   INTEGER NOT NULL
);

-- 群成员：last_read_message_id 为该成员在群内的已读水位（消息 id）
CREATE TABLE IF NOT EXISTS group_members (
  group_id             INTEGER NOT NULL,
  user_id              INTEGER NOT NULL,
  role                 TEXT    NOT NULL DEFAULT 'member',  -- owner | member
  muted                INTEGER NOT NULL DEFAULT 0,          -- 个人免打扰
  joined_at            INTEGER NOT NULL,
  last_read_message_id INTEGER,
  PRIMARY KEY (group_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_group_member_user ON group_members (user_id, group_id);

-- 个人删除隐藏（群消息删除只对自己不可见；单聊同时写此表，
-- 与 deleted_sender/deleted_receiver 旧逻辑并行兼容）
CREATE TABLE IF NOT EXISTS message_deletions (
  message_id INTEGER NOT NULL,
  user_id    INTEGER NOT NULL,
  PRIMARY KEY (message_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_msg_deletion_user ON message_deletions (user_id, message_id);

-- token 列只存 sha256(token) 的十六进制哈希，库泄露也不能直接冒充登录
CREATE TABLE IF NOT EXISTS sessions (
  token      TEXT    PRIMARY KEY,
  user_id    INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_session_user ON sessions (user_id);

-- 推送设备（华为 Push / FCM 等的 token 登记，见 lib/push.js）
CREATE TABLE IF NOT EXISTS devices (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     INTEGER NOT NULL,
  platform    TEXT    NOT NULL,             -- android | windows | ios
  push_token  TEXT    NOT NULL,
  device_name TEXT    DEFAULT '',
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL,
  UNIQUE (user_id, push_token)
);

CREATE INDEX IF NOT EXISTS idx_device_user ON devices (user_id);

-- 上传台账：每日配额统计 + 撤回删文件时的引用核查辅助
CREATE TABLE IF NOT EXISTS uploads (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    INTEGER,
  filename   TEXT    NOT NULL UNIQUE,
  size       INTEGER NOT NULL,
  mime       TEXT    NOT NULL,
  kind       TEXT    NOT NULL,              -- image | video | audio
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_upload_user_time ON uploads (user_id, created_at);

-- 服务器设置（管理面板）：serverName/themeColor/announcement/
-- registrationMode(invite|open|closed)/inviteCode/maxUploadMB
CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT
);

-- 管理操作审计日志（只增不改）
CREATE TABLE IF NOT EXISTS audit_logs (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  admin_id   INTEGER,
  admin_name TEXT    NOT NULL DEFAULT '',
  action     TEXT    NOT NULL,
  detail     TEXT    NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_logs (id DESC);
`);
}

/**
 * 兼容旧库的迁移：已有 users 表缺 role/status 列时补列（默认 user/active），
 * settings/audit_logs 由 createSchema 的 IF NOT EXISTS 保证存在。
 * 迁移后若一个管理员都没有且已有用户，把最老的用户提升为管理员
 * （现有库的最老用户升级后自动成为管理员，数据与邀请码保留）。
 */
function migrate(db) {
  const cols = db.prepare('PRAGMA table_info(users)').all()
    .map((r) => String(r.name));
  if (!cols.includes('role')) {
    db.exec(`ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'user'`);
  }
  if (!cols.includes('status')) {
    db.exec(`ALTER TABLE users ADD COLUMN status TEXT NOT NULL DEFAULT 'active'`);
  }
  // 群聊迁移：旧 messages 表补 group_id/mentions（已有单聊行 group_id 为 NULL，
  // 账号/消息/邀请码原样保留）；groups/group_members/message_deletions
  // 由 createSchema 的 IF NOT EXISTS 保证存在。
  const msgCols = db.prepare('PRAGMA table_info(messages)').all()
    .map((r) => String(r.name));
  if (!msgCols.includes('group_id')) {
    db.exec(`ALTER TABLE messages ADD COLUMN group_id INTEGER`);
  }
  if (!msgCols.includes('mentions')) {
    db.exec(`ALTER TABLE messages ADD COLUMN mentions TEXT`);
  }
  db.exec(`CREATE INDEX IF NOT EXISTS idx_msg_group ON messages (group_id, id)`);
  const admins = db.prepare(
    `SELECT COUNT(*) AS c FROM users WHERE role = 'admin'`).get();
  if (!admins || Number(admins.c) === 0) {
    const oldest = db.prepare(
      'SELECT id FROM users ORDER BY created_at ASC, id ASC LIMIT 1').get();
    if (oldest) {
      db.prepare(`UPDATE users SET role = 'admin' WHERE id = ?`)
        .run(Number(oldest.id));
    }
  }
}

let db = openDb();

/* ---------------- 预编译语句 ---------------- */

function buildQueries(db) {
  return {
  insertUser: db.prepare(`INSERT INTO users (username, nickname, password, avatar, created_at, last_seen, role, status)
                          VALUES (?, ?, ?, ?, ?, 0, ?, ?)`),
  userById: db.prepare(`SELECT * FROM users WHERE id = ?`),
  userByName: db.prepare(`SELECT * FROM users WHERE username = ? COLLATE NOCASE`),
  allUsers: db.prepare(`SELECT * FROM users ORDER BY id ASC`),
  countUsers: db.prepare(`SELECT COUNT(*) AS c FROM users`),
  updateUser: db.prepare(`UPDATE users SET username = ?, nickname = ?, avatar = ?, signature = ? WHERE id = ?`),
  updatePassword: db.prepare(`UPDATE users SET password = ? WHERE id = ?`),
  touchSeen: db.prepare(`UPDATE users SET last_seen = ? WHERE id = ?`),

  insertMessage: db.prepare(`INSERT INTO messages
      (sender_id, receiver_id, type, content, media_url, media_name, duration, quote_id, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`),
  // 群消息：receiver_id 置 0，group_id 指向群，mentions 为 JSON 文本
  insertGroupMessage: db.prepare(`INSERT INTO messages
      (sender_id, receiver_id, type, content, media_url, media_name, duration, quote_id, created_at, group_id, mentions)
      VALUES (?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
  messageById: db.prepare(`SELECT * FROM messages WHERE id = ?`),
  recallMessage: db.prepare(`UPDATE messages SET recalled = 1, content = NULL, media_url = NULL, media_name = NULL
                             WHERE id = ?`),
  deleteForUser: db.prepare(`UPDATE messages SET deleted_sender = 1 WHERE id = ? AND sender_id = ?`),
  deleteForReceiver: db.prepare(`UPDATE messages SET deleted_receiver = 1 WHERE id = ? AND receiver_id = ?`),
  markRead: db.prepare(`UPDATE messages SET read_at = ?
                        WHERE receiver_id = ? AND sender_id = ? AND read_at IS NULL
                          AND group_id IS NULL`),
  hideMessageForUser: db.prepare(`INSERT OR IGNORE INTO message_deletions (message_id, user_id)
                                  VALUES (?, ?)`),
  // 某媒体 URL 是否仍被其他未撤回消息、用户头像或群头像引用
  mediaRefCount: db.prepare(`
    SELECT
      (SELECT COUNT(*) FROM messages WHERE media_url = ? AND recalled = 0 AND id != ?) +
      (SELECT COUNT(*) FROM users WHERE avatar = ?) +
      (SELECT COUNT(*) FROM groups WHERE avatar = ?) AS c`),

  insertSession: db.prepare(`INSERT INTO sessions (token, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)`),
  sessionByToken: db.prepare(`SELECT * FROM sessions WHERE token = ?`),
  deleteSession: db.prepare(`DELETE FROM sessions WHERE token = ?`),
  deleteOtherSessions: db.prepare(`DELETE FROM sessions WHERE user_id = ? AND token != ?`),
  cleanSessions: db.prepare(`DELETE FROM sessions WHERE expires_at < ?`),

  upsertDevice: db.prepare(`
    INSERT INTO devices (user_id, platform, push_token, device_name, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT (user_id, push_token)
    DO UPDATE SET platform = excluded.platform,
                  device_name = excluded.device_name,
                  updated_at = excluded.updated_at`),
  deleteDevice: db.prepare(`DELETE FROM devices WHERE user_id = ? AND push_token = ?`),
  devicesByUser: db.prepare(`SELECT * FROM devices WHERE user_id = ? ORDER BY updated_at DESC`),

  insertUpload: db.prepare(`INSERT INTO uploads (user_id, filename, size, mime, kind, created_at)
                            VALUES (?, ?, ?, ?, ?, ?)`),
  deleteUploadByName: db.prepare(`DELETE FROM uploads WHERE filename = ?`),
  uploadBytesSince: db.prepare(`SELECT COALESCE(SUM(size), 0) AS total FROM uploads
                                WHERE user_id = ? AND created_at >= ?`),

  getSetting: db.prepare(`SELECT value FROM settings WHERE key = ?`),
  setSetting: db.prepare(`INSERT INTO settings (key, value) VALUES (?, ?)
                          ON CONFLICT (key) DO UPDATE SET value = excluded.value`),
  allSettings: db.prepare(`SELECT key, value FROM settings`),

  insertAudit: db.prepare(`INSERT INTO audit_logs (admin_id, admin_name, action, detail, created_at)
                           VALUES (?, ?, ?, ?, ?)`),
  listAudit: db.prepare(`SELECT * FROM audit_logs ORDER BY id DESC LIMIT ?`),

  countAdmins: db.prepare(`SELECT COUNT(*) AS c FROM users WHERE role = 'admin'`),
  countActiveAdmins: db.prepare(
    `SELECT COUNT(*) AS c FROM users WHERE role = 'admin' AND status = 'active'`),
  setUserRole: db.prepare(`UPDATE users SET role = ? WHERE id = ?`),
  setUserStatus: db.prepare(`UPDATE users SET status = ? WHERE id = ?`),
  deleteAllSessions: db.prepare(`DELETE FROM sessions WHERE user_id = ?`),
  };
}

let q = buildQueries(db);

/** 关闭当前连接（备份恢复替换数据库文件前调用） */
function closeDb() {
  try { db.close(); } catch { /* 已关闭则忽略 */ }
}

/** 重新打开数据库（建表+迁移+无管理员时提升最老用户），恢复后调用 */
function reopenDb() {
  db = openDb();
  q = buildQueries(db);
  return db;
}

/** WAL checkpoint：把 -wal 内容合并进主库文件，备份打包前调用 */
function checkpoint() {
  db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
}

/* ---------------- 用户 ---------------- */

function createUser({ username, nickname, password, avatar = null, role = 'user', status = 'active' }) {
  const now = Date.now();
  const info = q.insertUser.run(
    username, nickname, password, avatar, now,
    role === 'admin' ? 'admin' : 'user',
    status === 'disabled' ? 'disabled' : 'active'
  );
  return q.userById.get(Number(info.lastInsertRowid));
}

function findUserByName(username) {
  return q.userByName.get(String(username || '').trim());
}

function getUser(id) {
  return q.userById.get(id);
}

function listUsers() {
  return q.allUsers.all();
}

function countUsers() {
  const row = q.countUsers.get();
  return row ? Number(row.c) : 0;
}

function updateProfile(id, { username, nickname, avatar, signature }) {
  q.updateUser.run(username, nickname, avatar, signature == null ? '' : signature, id);
  return q.userById.get(id);
}

function updatePassword(id, hash) {
  q.updatePassword.run(hash, id);
}

function touchSeen(id, ts = Date.now()) {
  q.touchSeen.run(ts, id);
}

/* ---------------- 会话（token 参数一律为 sha256 哈希） ---------------- */

function createSession(tokenHash, userId, ttlMs) {
  const now = Date.now();
  q.insertSession.run(tokenHash, userId, now, now + ttlMs);
  q.cleanSessions.run(now);
}

function getSession(tokenHash) {
  return q.sessionByToken.get(tokenHash);
}

function removeSession(tokenHash) {
  q.deleteSession.run(tokenHash);
}

/** 改密码后失效该用户除当前会话外的全部会话 */
function removeOtherSessions(userId, keepTokenHash) {
  q.deleteOtherSessions.run(userId, keepTokenHash || '');
}

/* ---------------- 设备 / 上传台账 ---------------- */

function upsertDevice(userId, { platform, pushToken, deviceName }) {
  const now = Date.now();
  q.upsertDevice.run(userId, platform, pushToken, deviceName || '', now, now);
}

function removeDevice(userId, pushToken) {
  q.deleteDevice.run(userId, pushToken);
}

function listDevices(userId) {
  return q.devicesByUser.all(userId);
}

function recordUpload(userId, { filename, size, mime, kind }) {
  q.insertUpload.run(userId == null ? null : userId, filename, size, mime, kind, Date.now());
}

function forgetUpload(filename) {
  q.deleteUploadByName.run(filename);
}

/** 某用户自 sinceTs 起的上传总字节数（每日配额） */
function uploadBytesSince(userId, sinceTs) {
  const row = q.uploadBytesSince.get(userId, sinceTs);
  return row ? Number(row.total) : 0;
}

/** 媒体 URL 是否仍被引用（excludeMessageId 为正在撤回的那条） */
function mediaStillReferenced(mediaUrl, excludeMessageId) {
  const row = q.mediaRefCount.get(mediaUrl, excludeMessageId || 0, mediaUrl, mediaUrl);
  return row ? Number(row.c) > 0 : false;
}

/* ---------------- 消息辅助 ---------------- */

function lastMessageBetween(a, b) {
  return db.prepare(`
    SELECT * FROM messages
    WHERE group_id IS NULL
      AND ((sender_id = ? AND receiver_id = ?) OR (sender_id = ? AND receiver_id = ?))
    ORDER BY id DESC LIMIT 1
  `).get(a, b, b, a);
}

function unreadCount(userId, peerId) {
  const row = db.prepare(`
    SELECT COUNT(*) AS c FROM messages
    WHERE group_id IS NULL
      AND receiver_id = ? AND sender_id = ? AND read_at IS NULL AND recalled = 0
  `).get(userId, peerId);
  return row ? Number(row.c) : 0;
}

/* ---------------- 设置 / 审计 / 管理 ---------------- */

function getSetting(key, fallback = null) {
  const row = q.getSetting.get(String(key));
  return row && row.value != null ? String(row.value) : fallback;
}

function setSetting(key, value) {
  q.setSetting.run(String(key), value == null ? '' : String(value));
}

/** 全部设置 -> { key: value }（值均为字符串，类型转换由调用方负责） */
function allSettings() {
  const out = {};
  for (const row of q.allSettings.all()) out[row.key] = row.value == null ? '' : String(row.value);
  return out;
}

/** 写审计日志。detail 只放可读说明，禁止写入密码/邀请码等敏感值 */
function audit(admin, action, detail = '') {
  const adminId = admin && admin.id != null ? Number(admin.id) : null;
  const adminName = admin ? String(admin.nickname || admin.username || '') : '';
  q.insertAudit.run(adminId, adminName, String(action), String(detail || ''), Date.now());
}

function listAudit(limit = 100) {
  const n = Math.min(Math.max(Number(limit) || 100, 1), 1000);
  return q.listAudit.all(n);
}

function countAdmins() {
  const row = q.countAdmins.get();
  return row ? Number(row.c) : 0;
}

function countActiveAdmins() {
  const row = q.countActiveAdmins.get();
  return row ? Number(row.c) : 0;
}

function setUserRole(id, role) {
  q.setUserRole.run(role === 'admin' ? 'admin' : 'user', Number(id));
  return q.userById.get(Number(id));
}

function setUserStatus(id, status) {
  q.setUserStatus.run(status === 'disabled' ? 'disabled' : 'active', Number(id));
  return q.userById.get(Number(id));
}

/** 删除某用户全部会话（禁用/重置密码/强制下线） */
function removeAllSessions(userId) {
  q.deleteAllSessions.run(Number(userId));
}

/** 管理面板用户搜索：按用户名/昵称模糊匹配，空关键词返回全部 */
function searchUsers(keyword) {
  const kw = String(keyword || '').trim();
  if (!kw) return q.allUsers.all();
  const like = '%' + kw.replace(/[\\%_]/g, (c) => '\\' + c) + '%';
  return db.prepare(`
    SELECT * FROM users
    WHERE username LIKE ? ESCAPE '\\' OR nickname LIKE ? ESCAPE '\\'
    ORDER BY id ASC
  `).all(like, like);
}

/**
 * 级联删除用户：消息（发出+收到，含其群消息）/会话/设备/上传台账/用户行，单事务。
 * 群聊处理：
 *   - 删除其全部群成员关系；
 *   - 其为群主的群：自动转让给加入最早的其他成员（joined_at 升序，
 *     同刻按 user_id 升序）；若无其他成员则解散该群（删群/成员/群消息）。
 * 返回其关联的媒体 URL 列表（消息 media_url + 头像 + 解散群的群头像/群消息媒体），
 * 调用方在事务外逐个核查是否仍被他人引用，无引用才删文件。
 */
function deleteUserCascade(userId) {
  const id = Number(userId);
  const user = q.userById.get(id);
  if (!user) return null;
  const mediaUrls = new Set();
  if (user.avatar) mediaUrls.add(String(user.avatar));
  for (const row of db.prepare(`
    SELECT DISTINCT media_url FROM messages
    WHERE (sender_id = ? OR receiver_id = ?) AND media_url IS NOT NULL
  `).all(id, id)) {
    if (row.media_url) mediaUrls.add(String(row.media_url));
  }
  // 其为群主且无其他成员的群将被解散：先收集群头像与群内全部消息媒体
  const ownedGroups = db.prepare(
    'SELECT id, avatar FROM groups WHERE owner_id = ?').all(id);
  const dissolvingGroupIds = [];
  for (const g of ownedGroups) {
    const others = db.prepare(`
      SELECT user_id FROM group_members
      WHERE group_id = ? AND user_id != ?
      ORDER BY joined_at ASC, user_id ASC`).all(Number(g.id), id);
    if (!others.length) {
      dissolvingGroupIds.push(Number(g.id));
      if (g.avatar) mediaUrls.add(String(g.avatar));
      for (const row of db.prepare(`
        SELECT DISTINCT media_url FROM messages
        WHERE group_id = ? AND media_url IS NOT NULL`).all(Number(g.id))) {
        if (row.media_url) mediaUrls.add(String(row.media_url));
      }
    }
  }
  db.exec('BEGIN');
  try {
    // 群主转让（有其他成员时）/ 解散（无其他成员时）
    for (const g of ownedGroups) {
      const gid = Number(g.id);
      if (dissolvingGroupIds.includes(gid)) {
        db.prepare(`DELETE FROM message_deletions WHERE message_id IN
                    (SELECT id FROM messages WHERE group_id = ?)`).run(gid);
        db.prepare('DELETE FROM messages WHERE group_id = ?').run(gid);
        db.prepare('DELETE FROM group_members WHERE group_id = ?').run(gid);
        db.prepare('DELETE FROM groups WHERE id = ?').run(gid);
      } else {
        const heir = db.prepare(`
          SELECT user_id FROM group_members
          WHERE group_id = ? AND user_id != ?
          ORDER BY joined_at ASC, user_id ASC LIMIT 1`).get(gid, id);
        if (heir) {
          db.prepare('UPDATE groups SET owner_id = ? WHERE id = ?')
            .run(Number(heir.user_id), gid);
          db.prepare(`UPDATE group_members SET role = 'owner'
                      WHERE group_id = ? AND user_id = ?`)
            .run(gid, Number(heir.user_id));
        }
      }
    }
    db.prepare('DELETE FROM group_members WHERE user_id = ?').run(id);
    db.prepare(`DELETE FROM message_deletions
                WHERE user_id = ? OR message_id IN
                  (SELECT id FROM messages WHERE sender_id = ? OR receiver_id = ?)`)
      .run(id, id, id);
    db.prepare('DELETE FROM messages WHERE sender_id = ? OR receiver_id = ?').run(id, id);
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
    db.prepare('DELETE FROM devices WHERE user_id = ?').run(id);
    db.prepare('DELETE FROM uploads WHERE user_id = ?').run(id);
    db.prepare('DELETE FROM users WHERE id = ?').run(id);
    db.exec('COMMIT');
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch { /* ignore */ }
    throw err;
  }
  return [...mediaUrls];
}

/** 消息统计（只计数，不返回正文）：总数/今日/按类型 */
function messageStats(startOfTodayTs) {
  const total = db.prepare('SELECT COUNT(*) AS c FROM messages').get();
  const today = db.prepare(
    'SELECT COUNT(*) AS c FROM messages WHERE created_at >= ?').get(startOfTodayTs);
  const byType = { text: 0, image: 0, voice: 0, video: 0 };
  for (const row of db.prepare(
    'SELECT type, COUNT(*) AS c FROM messages GROUP BY type').all()) {
    if (Object.prototype.hasOwnProperty.call(byType, row.type)) {
      byType[row.type] = Number(row.c);
    }
  }
  return {
    total: total ? Number(total.c) : 0,
    today: today ? Number(today.c) : 0,
    byType,
  };
}

const api = {
  createUser,
  findUserByName,
  getUser,
  listUsers,
  countUsers,
  updateProfile,
  updatePassword,
  touchSeen,
  createSession,
  getSession,
  removeSession,
  removeOtherSessions,
  upsertDevice,
  removeDevice,
  listDevices,
  recordUpload,
  forgetUpload,
  uploadBytesSince,
  mediaStillReferenced,
  lastMessageBetween,
  unreadCount,
  getSetting,
  setSetting,
  allSettings,
  audit,
  listAudit,
  countAdmins,
  countActiveAdmins,
  setUserRole,
  setUserStatus,
  removeAllSessions,
  searchUsers,
  deleteUserCascade,
  messageStats,
  closeDb,
  reopenDb,
  checkpoint,
  DB_FILE,
  DATA_DIR,
  UPLOAD_DIR,
};

// db / q 用 getter 暴露：备份恢复重开连接后，调用方取到的始终是当前连接
Object.defineProperties(api, {
  db: { enumerable: true, get: () => db },
  q: { enumerable: true, get: () => q },
});

module.exports = api;
