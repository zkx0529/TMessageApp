'use strict';
/**
 * 群聊数据层：groups / group_members 表的全部读写（建表与迁移见 lib/db.js）。
 *
 * 约定：
 *   - 每次访问都取 store.db（备份恢复重开连接后自动指向新库，不缓存连接）；
 *   - 群消息存 messages 表：group_id 指向群、receiver_id=0、
 *     mentions 为被 @ 的 userId 数组 JSON 文本；
 *   - 群已读水位在 group_members.last_read_message_id（消息 id，只进不退）；
 *   - 个人删除隐藏在 message_deletions 表（群消息删除只对自己不可见）。
 * 本模块只做数据操作与推送文案拼装；鉴权/HTTP/SSE/文件清理在 server.js。
 */
const store = require('./db');

const db = () => store.db;

/** 解析 messages.mentions（JSON 文本）-> userId 数组（异常时返回空数组） */
function parseMentions(raw) {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(String(raw));
    if (!Array.isArray(parsed)) return [];
    return [...new Set(parsed.map(Number).filter((n) => Number.isInteger(n) && n > 0))];
  } catch {
    return [];
  }
}

function getGroup(groupId) {
  return db().prepare('SELECT * FROM groups WHERE id = ?').get(Number(groupId));
}

function getMembership(groupId, userId) {
  return db().prepare(
    'SELECT * FROM group_members WHERE group_id = ? AND user_id = ?'
  ).get(Number(groupId), Number(userId));
}

/** 成员行（含用户资料），群主排前、其余按加入时间 */
function listMembers(groupId) {
  return db().prepare(`
    SELECT gm.group_id, gm.user_id, gm.role, gm.muted, gm.joined_at,
           gm.last_read_message_id,
           u.username, u.nickname, u.avatar, u.status, u.last_seen
    FROM group_members gm
    JOIN users u ON u.id = gm.user_id
    WHERE gm.group_id = ?
    ORDER BY (gm.role = 'owner') DESC, gm.joined_at ASC, gm.user_id ASC
  `).all(Number(groupId));
}

function memberIds(groupId) {
  return db().prepare(
    'SELECT user_id FROM group_members WHERE group_id = ? ORDER BY joined_at ASC, user_id ASC'
  ).all(Number(groupId)).map((r) => Number(r.user_id));
}

function memberCount(groupId) {
  const row = db().prepare(
    'SELECT COUNT(*) AS c FROM group_members WHERE group_id = ?'
  ).get(Number(groupId));
  return row ? Number(row.c) : 0;
}

/**
 * 建群：创建者为群主并自动入群，memberIds 为初始成员（去重、剔除创建者）。
 * 调用方负责校验 memberIds 均为存在的用户。单事务。
 */
function createGroup({ name, avatar = null, ownerId, memberIds: initial = [] }) {
  const now = Date.now();
  const owner = Number(ownerId);
  const others = [...new Set((initial || []).map(Number))]
    .filter((id) => Number.isInteger(id) && id > 0 && id !== owner);
  let groupId;
  db().exec('BEGIN');
  try {
    const info = db().prepare(`
      INSERT INTO groups (name, avatar, owner_id, announcement, status, created_at)
      VALUES (?, ?, ?, '', 'active', ?)`).run(name, avatar, owner, now);
    groupId = Number(info.lastInsertRowid);
    const insertMember = db().prepare(`
      INSERT INTO group_members (group_id, user_id, role, muted, joined_at, last_read_message_id)
      VALUES (?, ?, ?, 0, ?, NULL)`);
    insertMember.run(groupId, owner, 'owner', now);
    for (const uid of others) insertMember.run(groupId, uid, 'member', now);
    db().exec('COMMIT');
  } catch (err) {
    try { db().exec('ROLLBACK'); } catch { /* ignore */ }
    throw err;
  }
  return getGroup(groupId);
}

/** 加成员（已在群内的跳过），返回实际新加入的 userId 数组 */
function addMembers(groupId, userIds) {
  const gid = Number(groupId);
  const now = Date.now();
  const added = [];
  const insert = db().prepare(`
    INSERT OR IGNORE INTO group_members
      (group_id, user_id, role, muted, joined_at, last_read_message_id)
    VALUES (?, ?, 'member', 0, ?, NULL)`);
  for (const raw of userIds || []) {
    const uid = Number(raw);
    if (!Number.isInteger(uid) || uid <= 0) continue;
    // 新成员已读水位设为当前群内最大消息 id：入群前的历史不计未读
    const info = insert.run(gid, uid, now);
    if (Number(info.changes) > 0) {
      db().prepare(`
        UPDATE group_members SET last_read_message_id =
          (SELECT MAX(id) FROM messages WHERE group_id = ?)
        WHERE group_id = ? AND user_id = ?`).run(gid, gid, uid);
      added.push(uid);
    }
  }
  return added;
}

function removeMember(groupId, userId) {
  const info = db().prepare(
    'DELETE FROM group_members WHERE group_id = ? AND user_id = ?'
  ).run(Number(groupId), Number(userId));
  return Number(info.changes) > 0;
}

/** 更新群资料字段（name/announcement/avatar 中实际传入的），返回更新后的群行 */
function updateGroup(groupId, fields) {
  const sets = [];
  const params = [];
  for (const key of ['name', 'announcement', 'avatar', 'status']) {
    if (fields[key] !== undefined) {
      sets.push(`${key} = ?`);
      params.push(fields[key]);
    }
  }
  if (sets.length) {
    params.push(Number(groupId));
    db().prepare(`UPDATE groups SET ${sets.join(', ')} WHERE id = ?`).run(...params);
  }
  return getGroup(groupId);
}

/** 转让群主：groups.owner_id + 双方成员 role 同步更新（单事务） */
function transferOwnership(groupId, fromUserId, toUserId) {
  const gid = Number(groupId);
  db().exec('BEGIN');
  try {
    db().prepare('UPDATE groups SET owner_id = ? WHERE id = ?')
      .run(Number(toUserId), gid);
    db().prepare(`UPDATE group_members SET role = 'member'
                  WHERE group_id = ? AND user_id = ?`)
      .run(gid, Number(fromUserId));
    db().prepare(`UPDATE group_members SET role = 'owner'
                  WHERE group_id = ? AND user_id = ?`)
      .run(gid, Number(toUserId));
    db().exec('COMMIT');
  } catch (err) {
    try { db().exec('ROLLBACK'); } catch { /* ignore */ }
    throw err;
  }
  return getGroup(gid);
}

function setMuted(groupId, userId, muted) {
  db().prepare(
    'UPDATE group_members SET muted = ? WHERE group_id = ? AND user_id = ?'
  ).run(muted ? 1 : 0, Number(groupId), Number(userId));
}

/**
 * 解散群：删群/成员/群消息/个人删除记录（单事务）。
 * 返回 { memberIds, mediaUrls }：memberIds 供 SSE 通知，
 * mediaUrls（群头像 + 群消息媒体）供调用方核查引用后删文件。
 */
function dissolveGroup(groupId) {
  const gid = Number(groupId);
  const group = getGroup(gid);
  if (!group) return null;
  const members = memberIds(gid);
  const mediaUrls = new Set();
  if (group.avatar) mediaUrls.add(String(group.avatar));
  for (const row of db().prepare(`
    SELECT DISTINCT media_url FROM messages
    WHERE group_id = ? AND media_url IS NOT NULL`).all(gid)) {
    if (row.media_url) mediaUrls.add(String(row.media_url));
  }
  db().exec('BEGIN');
  try {
    db().prepare(`DELETE FROM message_deletions WHERE message_id IN
                  (SELECT id FROM messages WHERE group_id = ?)`).run(gid);
    db().prepare('DELETE FROM messages WHERE group_id = ?').run(gid);
    db().prepare('DELETE FROM group_members WHERE group_id = ?').run(gid);
    db().prepare('DELETE FROM groups WHERE id = ?').run(gid);
    db().exec('COMMIT');
  } catch (err) {
    try { db().exec('ROLLBACK'); } catch { /* ignore */ }
    throw err;
  }
  return { memberIds: members, mediaUrls: [...mediaUrls] };
}

/* ---------------- 已读 / 未读 ---------------- */

/** 群内最大消息 id（无消息返回 0） */
function maxMessageId(groupId) {
  const row = db().prepare(
    'SELECT MAX(id) AS m FROM messages WHERE group_id = ?'
  ).get(Number(groupId));
  return row && row.m != null ? Number(row.m) : 0;
}

/**
 * 把成员已读水位推进到群内最新消息（只进不退）。
 * 返回 { lastReadMessageId, advanced }：advanced 表示水位实际前进了。
 */
function markGroupRead(groupId, userId) {
  const gid = Number(groupId);
  const uid = Number(userId);
  const membership = getMembership(gid, uid);
  if (!membership) return { lastReadMessageId: 0, advanced: false };
  const before = Number(membership.last_read_message_id || 0);
  const target = Math.max(before, maxMessageId(gid));
  if (target > before) {
    db().prepare(`
      UPDATE group_members SET last_read_message_id = ?
      WHERE group_id = ? AND user_id = ?`).run(target, gid, uid);
  }
  return { lastReadMessageId: target, advanced: target > before };
}

/** 发送者发消息后把自己的已读水位推进到该消息 */
function advanceReadTo(groupId, userId, messageId) {
  db().prepare(`
    UPDATE group_members
    SET last_read_message_id = MAX(COALESCE(last_read_message_id, 0), ?)
    WHERE group_id = ? AND user_id = ?`)
    .run(Number(messageId), Number(groupId), Number(userId));
}

/** 某成员在群内的未读数（他人发的、未撤回、未被自己删除、水位之后） */
function unreadCount(groupId, userId, lastReadMessageId) {
  const row = db().prepare(`
    SELECT COUNT(*) AS c FROM messages m
    WHERE m.group_id = ? AND m.id > ? AND m.sender_id != ? AND m.recalled = 0
      AND NOT EXISTS (SELECT 1 FROM message_deletions d
                      WHERE d.message_id = m.id AND d.user_id = ?)
  `).get(Number(groupId), Number(lastReadMessageId || 0),
    Number(userId), Number(userId));
  return row ? Number(row.c) : 0;
}

/**
 * 群消息已读人数（不含发送者）：成员水位 >= 该消息 id 的人数。
 * members 可传入已查好的成员行避免重复查询。
 */
function readCountFor(groupId, messageId, senderId, members) {
  const rows = members || listMembers(groupId);
  let count = 0;
  for (const m of rows) {
    if (Number(m.user_id) === Number(senderId)) continue;
    if (Number(m.last_read_message_id || 0) >= Number(messageId)) count++;
  }
  return count;
}

/** 群内最后一条对 viewer 可见的消息（含发送者昵称；被自己删除的跳过） */
function lastMessage(groupId, viewerId) {
  return db().prepare(`
    SELECT m.*, u.nickname AS sender_nickname
    FROM messages m LEFT JOIN users u ON u.id = m.sender_id
    WHERE m.group_id = ?
      AND NOT EXISTS (SELECT 1 FROM message_deletions d
                      WHERE d.message_id = m.id AND d.user_id = ?)
    ORDER BY m.id DESC LIMIT 1
  `).get(Number(groupId), Number(viewerId));
}

/** 我参与的全部群（附我的成员行与成员数），排序由调用方按最后消息时间做 */
function listGroupsForUser(userId) {
  return db().prepare(`
    SELECT g.*, gm.role AS my_role, gm.muted AS my_muted,
           gm.last_read_message_id AS my_last_read,
           (SELECT COUNT(*) FROM group_members WHERE group_id = g.id) AS member_count
    FROM groups g
    JOIN group_members gm ON gm.group_id = g.id AND gm.user_id = ?
  `).all(Number(userId));
}

/** 管理面板群列表（只计数，不含消息正文） */
function adminListGroups() {
  return db().prepare(`
    SELECT g.id, g.name, g.avatar, g.owner_id, g.status, g.created_at,
           u.nickname AS owner_nickname, u.username AS owner_username,
           (SELECT COUNT(*) FROM group_members WHERE group_id = g.id) AS member_count,
           (SELECT COUNT(*) FROM messages WHERE group_id = g.id) AS message_count
    FROM groups g LEFT JOIN users u ON u.id = g.owner_id
    ORDER BY g.id ASC
  `).all();
}

/**
 * 删用户前预判其群影响（供 server 在级联删除后发 SSE 通知）：
 * [{ groupId, memberIds（不含被删者）, willDissolve, newOwnerId }]
 * willDissolve = 被删者是群主且无其他成员；newOwnerId = 转让对象（最早成员）。
 */
function userGroupImpacts(userId) {
  const uid = Number(userId);
  const rows = db().prepare(`
    SELECT g.id AS group_id, g.owner_id
    FROM groups g JOIN group_members gm ON gm.group_id = g.id
    WHERE gm.user_id = ?`).all(uid);
  return rows.map((r) => {
    const gid = Number(r.group_id);
    const others = listMembers(gid)
      .filter((m) => Number(m.user_id) !== uid)
      .sort((a, b) => (Number(a.joined_at) - Number(b.joined_at)) ||
        (Number(a.user_id) - Number(b.user_id)));
    const isOwner = Number(r.owner_id) === uid;
    return {
      groupId: gid,
      memberIds: others.map((m) => Number(m.user_id)),
      willDissolve: isOwner && others.length === 0,
      newOwnerId: isOwner && others.length ? Number(others[0].user_id) : null,
    };
  });
}

/**
 * 群消息离线推送文案（不含消息正文）：
 *   被 @ 者：「{发送者昵称} 在 {群名} @了你」
 *   普通成员：「{群名} 有新消息」
 * 标题为群名。muted/在线成员不推的判断在 server.js。
 */
function buildGroupPush({ senderNickname, groupName, mentioned }) {
  const group = String(groupName || '群聊');
  return {
    title: group,
    body: mentioned
      ? `${String(senderNickname || '有人')} 在 ${group} @了你`
      : `${group} 有新消息`,
  };
}

module.exports = {
  parseMentions,
  getGroup,
  getMembership,
  listMembers,
  memberIds,
  memberCount,
  createGroup,
  addMembers,
  removeMember,
  updateGroup,
  transferOwnership,
  setMuted,
  dissolveGroup,
  maxMessageId,
  markGroupRead,
  advanceReadTo,
  unreadCount,
  readCountFor,
  lastMessage,
  listGroupsForUser,
  adminListGroups,
  userGroupImpacts,
  buildGroupPush,
};
