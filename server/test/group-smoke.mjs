/**
 * TMessage 群聊 / 体验包冒烟测试（Node 内置 fetch，零依赖）
 * 用法：node test/group-smoke.mjs   （在 server/ 目录下；或任意目录 node server/test/group-smoke.mjs）
 * 起临时端口 + 临时数据目录 + 固定测试邀请码，测完自动清理，不留 data 垃圾。
 *
 * 覆盖：
 *   1. 建群（A 群主 + B、C 成员）、群列表、发群文本消息成员可看；
 *   2. 非成员 D 看群消息 403、发群消息 403；
 *   3. 踢人后 C 不能看新消息（403）；
 *   4. 已读：B 打开群（POST /api/read {groupId}）后 A 看到 readCount>=1；
 *      单聊已读 readAt；
 *   5. 全局搜索：只返回参与会话结果，D 搜不到群内消息；type=image 筛选；
 *   6. @提及：mentions 含 B 的消息 B 能收到且接口返回 mentions 正确；
 *   7. 扫码：GET /api/admin/join-info 的 uri 形如
 *      tmessage://join?server=...&invite=...，解析出 invite 能注册新用户；
 *      join-qr.svg 返回 SVG 内容；
 *   8. 面板群管理：admin 禁用群后成员发消息被拒，解散后群不存在；
 *   9. 群主转让后新群主可踢人、旧群主不可。
 *
 * 假定契约（规格主路径；合并后若接口形状不同只改这里）：
 *   POST   /api/groups                          {name, memberIds:[id...]}
 *                                               -> {group:{id,name,ownerId,members|memberIds}}
 *   GET    /api/groups                          -> {groups:[{id,name,ownerId,...}]}
 *   GET    /api/groups/:id/messages?limit=50    -> {messages:[...], hasMore}
 *   POST   /api/groups/:id/messages             {type:'text', content, mentions?:[userId...]}
 *                                               -> {message:{id,content,groupId,mentions,readCount}}
 *   DELETE /api/groups/:id/members/:userId      群主踢人
 *   POST   /api/groups/:id/transfer             {userId} 转让群主（兼容 newOwnerId）
 *   POST   /api/read                            {groupId} 群已读 / {peerId} 单聊已读
 *   GET    /api/search/all?q=关键词[&type=image]    -> {results:[{id,content,type,groupId?,peerId?}]}
 *   GET    /api/admin/join-info                 （管理员）-> {uri:'tmessage://join?server=..&invite=..'}
 *   GET    /api/admin/join-qr.svg               （管理员）-> image/svg+xml
 *   PATCH  /api/admin/groups/:id                {disabled:true} 禁用群
 *   DELETE /api/admin/groups/:id                解散群
 *   单聊消息对象含 readAt（对方已读时间，未读为 null/缺失）；
 *   群消息对象含 readCount（已读人数，不含发送者）与 mentions（userId 数组，
 *   兼容 [{id|userId}] 对象数组）。
 *
 * 容错：对规格未钉死的别名路由只在主路径返回 404/405 时回退一次
 * （如 GET /api/messages?groupId=、POST /api/messages {groupId}、
 * POST /api/groups/:id/kick、POST /api/admin/groups/:id/disable|dissolve），
 * 且一旦某变体成功，后续同类请求固定用该变体——这样非成员/被踢者的
 * 403 断言测的是同一条已验证可用的路由，不会被别名探测掩盖。
 * 响应包裹层（{group} / 裸对象、{groups} / 数组等）做形状兼容。
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SERVER_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const TEST_INVITE = 'group-smoke-invite'; // 仅测试用假邀请码，非真实密钥
const KEYWORD = '群搜关键词XYZ123'; // 全局搜索唯一关键词，避免与其它消息串扰

let passed = 0;
let failed = 0;
function check(name, cond, extra = '') {
  if (cond) { passed += 1; console.log(`  PASS ${name}`); }
  else { failed += 1; console.log(`  FAIL ${name} ${extra}`); }
}
const okStatus = (s) => s === 200 || s === 201;

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

async function startServer(extraEnv) {
  const port = await freePort();
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tmessage-group-smoke-'));
  // 剥掉外层环境里可能存在的 TM_* 配置，保证只受 extraEnv 控制，
  // 也避免测试误用真实华为推送凭据真发推送。
  const cleanEnv = { ...process.env };
  for (const k of Object.keys(cleanEnv)) {
    if (k.startsWith('TM_')) delete cleanEnv[k];
  }
  const child = spawn(process.execPath, ['--no-warnings', 'server.js'], {
    cwd: SERVER_DIR,
    env: {
      ...cleanEnv,
      PORT: String(port),
      TM_HOST: '127.0.0.1',
      TM_DATA_DIR: dataDir,
      ...extraEnv,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  child.stdout.on('data', (d) => { log += d; });
  child.stderr.on('data', (d) => { log += d; });
  const base = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 15000;
  for (;;) {
    if (child.exitCode !== null) throw new Error(`服务提前退出:\n${log}`);
    try {
      const r = await fetch(`${base}/api/server-info`);
      if (r.ok) break;
    } catch { /* 还没起来 */ }
    if (Date.now() > deadline) throw new Error(`服务启动超时:\n${log}`);
    await new Promise((r) => setTimeout(r, 150));
  }
  return { child, base, dataDir, log: () => log };
}

async function stopServer({ child, dataDir }) {
  child.kill('SIGTERM');
  await Promise.race([
    new Promise((r) => child.once('exit', r)),
    new Promise((r) => setTimeout(r, 3000)),
  ]);
  if (child.exitCode === null) child.kill('SIGKILL');
  fs.rmSync(dataDir, { recursive: true, force: true });
}

async function api(base, method, p, { token, body } = {}) {
  const h = {};
  if (token) h.Authorization = `Bearer ${token}`;
  let payload;
  if (body !== undefined) {
    h['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  const res = await fetch(base + p, { method, headers: h, body: payload });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* 非 JSON（如 SVG） */ }
  return { status: res.status, json, text, headers: res.headers };
}

// ---- 响应形状兼容小工具 ----
function pickList(json, keys) {
  if (Array.isArray(json)) return json;
  for (const k of keys) if (Array.isArray(json?.[k])) return json[k];
  return [];
}
const pickGroup = (json) => json?.group || json?.data || json || {};
const groupIdOf = (g) => Number(g?.id ?? g?.groupId) || null;
const ownerIdOf = (g) =>
  Number(g?.ownerId ?? g?.owner_id ?? g?.creatorId ?? g?.creator_id) || null;
function memberIdsOf(g) {
  const raw = g?.memberIds || g?.members || g?.member_ids;
  if (!Array.isArray(raw)) return null; // 接口没给成员表时返回 null，调用方不硬断言
  return raw.map((m) => Number(m?.id ?? m?.userId ?? m)).filter(Boolean);
}
const pickMessage = (json) => json?.message || json?.data || json || {};
const messagesOf = (json) => pickList(json, ['messages', 'items', 'data']);
const resultsOf = (json) => pickList(json, ['results', 'items', 'messages', 'data']);
function mentionIdsOf(msg) {
  const raw = msg?.mentions ?? msg?.mentionIds ?? msg?.mentionedUserIds;
  if (!Array.isArray(raw)) return null;
  return raw.map((m) => Number(m?.id ?? m?.userId ?? m)).filter(Boolean);
}
function readCountOf(msg) {
  if (typeof msg?.readCount === 'number') return msg.readCount;
  if (typeof msg?.read_count === 'number') return msg.read_count;
  if (Array.isArray(msg?.readBy)) return msg.readBy.length;
  if (Array.isArray(msg?.readers)) return msg.readers.length;
  return null;
}
const readAtOf = (msg) => msg?.readAt ?? msg?.read_at ?? null;

// 1x1 透明 PNG（合法魔数 + 合法结构，同 smoke.mjs）
const PNG_1PX = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=',
  'base64'
);

async function main() {
  const srv = await startServer({ TM_INVITE_CODE: TEST_INVITE });
  const { base } = srv;
  try {
    // ---- 0. 注册：首个用户是管理员（面板群管理/扫码用），再注册 A/B/C/D ----
    console.log('\n[0] 注册管理员与 A/B/C/D');
    async function register(username, nickname) {
      const r = await api(base, 'POST', '/api/register', {
        body: { username, nickname, password: 'password123', inviteCode: TEST_INVITE },
      });
      check(`注册 ${username} 成功`, okStatus(r.status) && !!r.json?.token && !!r.json?.user?.id,
        `got ${r.status} ${JSON.stringify(r.json)}`);
      return { token: r.json?.token, id: Number(r.json?.user?.id), username, nickname };
    }
    const admin = await register('grpadmin', '管理员');
    const A = await register('grpalice', 'Alice');
    const B = await register('grpbob', 'Bob');
    const C = await register('grpcarol', 'Carol');
    const D = await register('grpdave', 'Dave'); // 非成员

    // ---- 群接口封装（主路径优先，404/405 才回退别名，成功后固定变体） ----
    let getGroupMsgsVariant = null; // 'nested' | 'query'
    async function getGroupMessages(user, gid) {
      const nested = () => api(base, 'GET', `/api/groups/${gid}/messages?limit=50`,
        { token: user.token });
      const query = () => api(base, 'GET', `/api/messages?groupId=${gid}&limit=50`,
        { token: user.token });
      if (getGroupMsgsVariant === 'query') return query();
      const r = await nested();
      if ((r.status === 404 || r.status === 405) && !getGroupMsgsVariant) {
        const alt = await query();
        if (okStatus(alt.status)) { getGroupMsgsVariant = 'query'; return alt; }
        return r;
      }
      if (okStatus(r.status)) getGroupMsgsVariant = 'nested';
      return r;
    }

    let sendGroupVariant = null; // 'nested' | 'flat'
    async function sendGroupMessage(user, gid, body) {
      const nested = () => api(base, 'POST', `/api/groups/${gid}/messages`,
        { token: user.token, body });
      const flat = () => api(base, 'POST', '/api/messages',
        { token: user.token, body: { ...body, groupId: gid } });
      if (sendGroupVariant === 'flat') return flat();
      const r = await nested();
      if ((r.status === 404 || r.status === 405) && !sendGroupVariant) {
        const alt = await flat();
        if (okStatus(alt.status)) { sendGroupVariant = 'flat'; return alt; }
        return r;
      }
      if (okStatus(r.status)) sendGroupVariant = 'nested';
      return r;
    }

    async function listGroups(user) {
      const r = await api(base, 'GET', '/api/groups', { token: user.token });
      return { ...r, groups: pickList(r.json, ['groups', 'items', 'data']) };
    }
    const inList = (groups, gid) => groups.some((g) => groupIdOf(g) === gid);

    async function createGroup(owner, name, memberIds) {
      let r = await api(base, 'POST', '/api/groups', {
        token: owner.token, body: { name, memberIds },
      });
      if (!okStatus(r.status) && [400, 404, 405].includes(r.status)) {
        // 字段名别名回退（members），只在主路径被拒时试
        const alt = await api(base, 'POST', '/api/groups', {
          token: owner.token, body: { name, members: memberIds },
        });
        if (okStatus(alt.status)) r = alt;
      }
      return r;
    }

    // ---- 1. 建群（A 群主 + B、C）、群列表、群文本成员可看 ----
    console.log('\n[1] 建群 / 群列表 / 群消息');
    const created = await createGroup(A, '测试群', [B.id, C.id]);
    const group = pickGroup(created.json);
    const gid = groupIdOf(group);
    check('A 建群成功并返回群 id', okStatus(created.status) && !!gid,
      `got ${created.status} ${JSON.stringify(created.json)}`);
    check('群名正确且群主是 A',
      group.name === '测试群' && (ownerIdOf(group) === null || ownerIdOf(group) === A.id),
      JSON.stringify(group));
    const members = memberIdsOf(group);
    check('建群响应成员含 A/B/C（接口给成员表时）',
      !!gid && (members === null || (members.includes(A.id) && members.includes(B.id) &&
        members.includes(C.id))),
      `members=${JSON.stringify(members)}`);
    if (!gid) throw new Error('建群失败，后续群聊用例无法继续');

    const listA = await listGroups(A);
    check('A 群列表含该群', listA.status === 200 && inList(listA.groups, gid),
      `got ${listA.status} ${JSON.stringify(listA.json)}`);
    const listB = await listGroups(B);
    check('B 群列表含该群', listB.status === 200 && inList(listB.groups, gid),
      `got ${listB.status} ${JSON.stringify(listB.json)}`);
    const listD = await listGroups(D);
    check('非成员 D 群列表不含该群',
      listD.status === 200 && !inList(listD.groups, gid),
      `got ${listD.status} ${JSON.stringify(listD.json)}`);

    const sent1 = await sendGroupMessage(A, gid,
      { type: 'text', content: `大家好 ${KEYWORD}` });
    const msg1 = pickMessage(sent1.json);
    check('A 发群文本消息成功',
      okStatus(sent1.status) && msg1.content === `大家好 ${KEYWORD}` &&
      Number(msg1.senderId ?? A.id) === A.id,
      `got ${sent1.status} ${JSON.stringify(sent1.json)}`);

    const seenByB = await getGroupMessages(B, gid);
    check('成员 B 能看群消息',
      seenByB.status === 200 &&
      messagesOf(seenByB.json).some((m) => m.content === `大家好 ${KEYWORD}`),
      `got ${seenByB.status} ${JSON.stringify(seenByB.json)}`);
    const seenByC = await getGroupMessages(C, gid);
    check('成员 C 能看群消息',
      seenByC.status === 200 &&
      messagesOf(seenByC.json).some((m) => m.content === `大家好 ${KEYWORD}`),
      `got ${seenByC.status}`);

    // ---- 2. 非成员 D：看 403、发 403 ----
    console.log('\n[2] 非成员 D 无权访问群');
    const dRead = await getGroupMessages(D, gid);
    check('非成员 D 看群消息 403', dRead.status === 403, `got ${dRead.status}`);
    const dSend = await sendGroupMessage(D, gid, { type: 'text', content: 'D 乱入' });
    check('非成员 D 发群消息 403', dSend.status === 403, `got ${dSend.status}`);

    // ---- 6. @提及（在踢人前测，B/C 都是成员） ----
    console.log('\n[6] @提及');
    const sentMention = await sendGroupMessage(A, gid, {
      type: 'text', content: '@Bob 看一下这条', mentions: [B.id],
    });
    const mentionMsg = pickMessage(sentMention.json);
    const sentMentions = mentionIdsOf(mentionMsg);
    check('发 @提及消息成功且响应 mentions 含 B',
      okStatus(sentMention.status) && sentMentions !== null &&
      sentMentions.includes(B.id),
      `got ${sentMention.status} ${JSON.stringify(sentMention.json)}`);
    const bInbox = await getGroupMessages(B, gid);
    const receivedMention = messagesOf(bInbox.json)
      .find((m) => m.content === '@Bob 看一下这条');
    const receivedMentions = receivedMention ? mentionIdsOf(receivedMention) : null;
    check('B 收到 @提及消息且 mentions 含 B',
      bInbox.status === 200 && !!receivedMention &&
      receivedMentions !== null && receivedMentions.includes(B.id),
      `got ${bInbox.status} mentions=${JSON.stringify(receivedMentions)}`);

    // ---- 4. 已读：群 readCount + 单聊 readAt ----
    console.log('\n[4] 已读（群 readCount / 单聊 readAt）');
    // 新发一条 B 还没打开看过的消息，再由 B 打开群标记已读
    const sentRead = await sendGroupMessage(A, gid,
      { type: 'text', content: '已读测试消息' });
    const readMsgId = Number(pickMessage(sentRead.json).id) || null;
    check('A 发已读测试群消息成功', okStatus(sentRead.status) && !!readMsgId,
      `got ${sentRead.status} ${JSON.stringify(sentRead.json)}`);

    let markGroupRead = await api(base, 'POST', '/api/read', {
      token: B.token, body: { groupId: gid },
    });
    if (markGroupRead.status === 400) { // 字段别名回退
      markGroupRead = await api(base, 'POST', '/api/read', {
        token: B.token, body: { group: gid },
      });
    }
    check('B POST /api/read {groupId} 成功', okStatus(markGroupRead.status),
      `got ${markGroupRead.status} ${JSON.stringify(markGroupRead.json)}`);

    const aView = await getGroupMessages(A, gid);
    const readMsgForA = messagesOf(aView.json).find((m) => Number(m.id) === readMsgId);
    const rc = readMsgForA ? readCountOf(readMsgForA) : null;
    check('A 看到该群消息 readCount>=1',
      aView.status === 200 && rc !== null && rc >= 1,
      `got ${aView.status} readCount=${rc} msg=${JSON.stringify(readMsgForA)}`);

    // 单聊：A -> B，B 打开（POST /api/read {peerId}）后 A 看到 readAt
    const dm = await api(base, 'POST', '/api/messages', {
      token: A.token, body: { to: B.id, type: 'text', content: '单聊已读测试' },
    });
    const dmId = Number(pickMessage(dm.json).id) || null;
    check('A 发单聊消息成功', okStatus(dm.status) && !!dmId, `got ${dm.status}`);
    let markDmRead = await api(base, 'POST', '/api/read', {
      token: B.token, body: { peerId: A.id },
    });
    if (markDmRead.status === 400) { // 字段别名回退
      markDmRead = await api(base, 'POST', '/api/read', {
        token: B.token, body: { peer: A.id },
      });
    }
    check('B POST /api/read {peerId} 成功', okStatus(markDmRead.status),
      `got ${markDmRead.status} ${JSON.stringify(markDmRead.json)}`);
    const dmView = await api(base, 'GET', `/api/messages?peer=${B.id}&limit=50`,
      { token: A.token });
    const dmForA = messagesOf(dmView.json).find((m) => Number(m.id) === dmId);
    check('A 看到单聊消息 readAt 已填',
      dmView.status === 200 && !!dmForA && !!readAtOf(dmForA),
      `got ${dmView.status} readAt=${dmForA && readAtOf(dmForA)}`);

    // ---- 5. 全局搜索：参与会话才返回 + type=image 筛选 ----
    console.log('\n[5] 全局搜索');
    // 先在群里发一张带关键词的图片消息，供 type=image 筛选
    const uploadRes = await fetch(`${base}/api/upload`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${A.token}`,
        'Content-Type': 'image/png',
        'X-File-Name': encodeURIComponent(`${KEYWORD}.png`),
      },
      body: PNG_1PX,
    });
    const uploadJson = await uploadRes.json().catch(() => null);
    check('上传搜索用图片成功',
      uploadRes.status === 200 && !!uploadJson?.url,
      `got ${uploadRes.status} ${JSON.stringify(uploadJson)}`);
    let imgMsgId = null;
    if (uploadJson?.url) {
      const sentImg = await sendGroupMessage(A, gid, {
        type: 'image', mediaUrl: uploadJson.url,
        mediaName: `${KEYWORD}.png`, content: `${KEYWORD} 图片`,
      });
      imgMsgId = Number(pickMessage(sentImg.json).id) || null;
      check('A 发群图片消息成功', okStatus(sentImg.status) && !!imgMsgId,
        `got ${sentImg.status} ${JSON.stringify(sentImg.json)}`);
    }

    const searchB = await api(base, 'GET',
      `/api/search/all?q=${encodeURIComponent(KEYWORD)}`, { token: B.token });
    const bResults = resultsOf(searchB.json);
    check('成员 B 搜关键词能搜到群内消息',
      searchB.status === 200 &&
      bResults.some((r) => Number(r.id) === Number(msg1.id) ||
        String(r.content || '').includes(KEYWORD)),
      `got ${searchB.status} ${JSON.stringify(searchB.json)}`);

    const searchD = await api(base, 'GET',
      `/api/search/all?q=${encodeURIComponent(KEYWORD)}`, { token: D.token });
    const dResults = resultsOf(searchD.json);
    check('非成员 D 搜不到群内消息',
      searchD.status === 200 &&
      !dResults.some((r) => Number(r.id) === Number(msg1.id) ||
        String(r.content || '').includes(KEYWORD)),
      `got ${searchD.status} ${JSON.stringify(searchD.json)}`);

    // type=image：主路径 q+type；若图片消息不带可搜正文，回退只按 type 筛
    let imgSearch = await api(base, 'GET',
      `/api/search/all?q=${encodeURIComponent(KEYWORD)}&type=image`, { token: B.token });
    let imgResults = resultsOf(imgSearch.json);
    const hasGroupImage = (rows) => rows.some((r) =>
      Number(r.id) === imgMsgId || r.type === 'image');
    if (imgSearch.status === 200 && !hasGroupImage(imgResults)) {
      const alt = await api(base, 'GET', '/api/search/all?type=image', { token: B.token });
      if (alt.status === 200 && hasGroupImage(resultsOf(alt.json))) {
        imgSearch = alt;
        imgResults = resultsOf(alt.json);
      }
    }
    check('type=image 筛选能搜到群图片消息',
      imgSearch.status === 200 && hasGroupImage(imgResults),
      `got ${imgSearch.status} ${JSON.stringify(imgSearch.json)}`);
    check('type=image 结果不含文本消息',
      imgResults.every((r) => !r.type || r.type === 'image') &&
      !imgResults.some((r) => Number(r.id) === Number(msg1.id)),
      JSON.stringify(imgResults));

    // ---- 3. 踢人：C 被踢后看不到新消息 ----
    console.log('\n[3] 踢人');
    async function kick(owner, groupId, targetId) {
      let r = await api(base, 'DELETE', `/api/groups/${groupId}/members/${targetId}`,
        { token: owner.token });
      if (r.status === 404 || r.status === 405) {
        r = await api(base, 'POST', `/api/groups/${groupId}/kick`,
          { token: owner.token, body: { userId: targetId } });
      }
      if (r.status === 404 || r.status === 405) {
        r = await api(base, 'POST', `/api/groups/${groupId}/members/remove`,
          { token: owner.token, body: { userId: targetId } });
      }
      return r;
    }
    const kicked = await kick(A, gid, C.id);
    check('群主 A 踢 C 成功', okStatus(kicked.status),
      `got ${kicked.status} ${JSON.stringify(kicked.json)}`);
    const afterKickMsg = await sendGroupMessage(A, gid,
      { type: 'text', content: '踢人后的新消息' });
    check('踢人后 A 仍可发群消息', okStatus(afterKickMsg.status),
      `got ${afterKickMsg.status}`);
    const cAfterKick = await getGroupMessages(C, gid);
    check('被踢的 C 看群消息 403（看不到新消息）', cAfterKick.status === 403,
      `got ${cAfterKick.status}`);
    const listCAfter = await listGroups(C);
    check('被踢的 C 群列表不再含该群',
      listCAfter.status === 200 && !inList(listCAfter.groups, gid),
      `got ${listCAfter.status}`);

    // ---- 9. 群主转让：新群主可踢人、旧群主不可（独立第二群） ----
    console.log('\n[9] 群主转让');
    const created2 = await createGroup(A, '转让测试群', [B.id, C.id]);
    const gid2 = groupIdOf(pickGroup(created2.json));
    check('A 建转让测试群成功', okStatus(created2.status) && !!gid2,
      `got ${created2.status} ${JSON.stringify(created2.json)}`);
    if (gid2) {
      let transfer = await api(base, 'POST', `/api/groups/${gid2}/transfer`, {
        token: A.token, body: { userId: B.id, newOwnerId: B.id },
      });
      if (transfer.status === 404 || transfer.status === 405) {
        transfer = await api(base, 'PATCH', `/api/groups/${gid2}`, {
          token: A.token, body: { ownerId: B.id },
        });
      }
      check('A 转让群主给 B 成功', okStatus(transfer.status),
        `got ${transfer.status} ${JSON.stringify(transfer.json)}`);
      const listBAfterTransfer = await listGroups(B);
      const g2ForB = listBAfterTransfer.groups.find((g) => groupIdOf(g) === gid2);
      check('转让后群主是 B（列表给 ownerId 时）',
        !!g2ForB && (ownerIdOf(g2ForB) === null || ownerIdOf(g2ForB) === B.id),
        JSON.stringify(g2ForB));

      const oldOwnerKick = await kick(A, gid2, C.id);
      check('旧群主 A 踢人被拒 403', oldOwnerKick.status === 403,
        `got ${oldOwnerKick.status} ${JSON.stringify(oldOwnerKick.json)}`);
      const newOwnerKick = await kick(B, gid2, C.id);
      check('新群主 B 踢 C 成功', okStatus(newOwnerKick.status),
        `got ${newOwnerKick.status} ${JSON.stringify(newOwnerKick.json)}`);
    }

    // ---- 7. 扫码加入：join-info uri + 解析 invite 注册 + join-qr.svg ----
    console.log('\n[7] 扫码加入');
    const joinInfo = await api(base, 'GET', '/api/admin/join-info',
      { token: admin.token });
    const joinUri = joinInfo.json?.uri || joinInfo.json?.url ||
      joinInfo.json?.joinUri || '';
    check('管理员 GET /api/admin/join-info 200 且含 uri',
      joinInfo.status === 200 && typeof joinUri === 'string' && joinUri.length > 0,
      `got ${joinInfo.status} ${JSON.stringify(joinInfo.json)}`);
    check('uri 格式 tmessage://join?server=...&invite=...',
      /^tmessage:\/\/join\?server=[^&]+&invite=.+$/.test(joinUri), `uri=${joinUri}`);
    let parsedServer = '';
    let parsedInvite = '';
    try {
      const u = new URL(joinUri);
      parsedServer = u.searchParams.get('server') || '';
      parsedInvite = u.searchParams.get('invite') || '';
    } catch { /* 上一条 check 已报格式问题 */ }
    check('uri 可解析出 server 与 invite',
      !!parsedServer && !!parsedInvite,
      `server=${parsedServer} invite=${parsedInvite ? '(有)' : '(空)'}`);
    if (parsedInvite) {
      const regE = await api(base, 'POST', '/api/register', {
        body: {
          username: 'grperin', nickname: 'Erin',
          password: 'password123', inviteCode: parsedInvite,
        },
      });
      check('用 uri 解析出的 invite 能注册新用户',
        okStatus(regE.status) && !!regE.json?.token,
        `got ${regE.status} ${JSON.stringify(regE.json)}`);
    }

    let qr = await api(base, 'GET', '/api/admin/join-qr.svg', { token: admin.token });
    if (qr.status === 404 || qr.status === 405) {
      qr = await api(base, 'GET', '/api/admin/join-info/qr.svg', { token: admin.token });
    }
    if (qr.status === 404 || qr.status === 405) {
      qr = await api(base, 'GET', '/api/join-qr.svg', { token: admin.token });
    }
    check('join-qr.svg 返回 SVG 内容',
      qr.status === 200 && qr.text.includes('<svg'),
      `got ${qr.status} ct=${qr.headers.get('content-type')} body=${qr.text.slice(0, 80)}`);
    check('join-qr.svg Content-Type 为 image/svg+xml',
      (qr.headers.get('content-type') || '').includes('image/svg+xml'),
      `ct=${qr.headers.get('content-type')}`);

    // ---- 8. 面板群管理：禁用后成员发消息被拒，解散后群不存在 ----
    console.log('\n[8] 面板群管理（禁用 / 解散）');
    let disable = await api(base, 'PATCH', `/api/admin/groups/${gid}`, {
      token: admin.token, body: { disabled: true },
    });
    if (disable.status === 404 || disable.status === 405) {
      disable = await api(base, 'POST', `/api/admin/groups/${gid}/disable`,
        { token: admin.token, body: {} });
    }
    check('管理员禁用群成功', okStatus(disable.status),
      `got ${disable.status} ${JSON.stringify(disable.json)}`);
    const sendWhileDisabled = await sendGroupMessage(B, gid,
      { type: 'text', content: '禁用期间的消息' });
    check('群被禁用后成员发消息被拒',
      [400, 403, 409, 423].includes(sendWhileDisabled.status),
      `got ${sendWhileDisabled.status} ${JSON.stringify(sendWhileDisabled.json)}`);

    let dissolve = await api(base, 'DELETE', `/api/admin/groups/${gid}`,
      { token: admin.token });
    if (dissolve.status === 404 || dissolve.status === 405) {
      dissolve = await api(base, 'POST', `/api/admin/groups/${gid}/dissolve`,
        { token: admin.token, body: {} });
    }
    check('管理员解散群成功', okStatus(dissolve.status),
      `got ${dissolve.status} ${JSON.stringify(dissolve.json)}`);
    const listAAfterDissolve = await listGroups(A);
    check('解散后 A 群列表不再含该群',
      listAAfterDissolve.status === 200 && !inList(listAAfterDissolve.groups, gid),
      `got ${listAAfterDissolve.status} ${JSON.stringify(listAAfterDissolve.json)}`);
    const msgsAfterDissolve = await getGroupMessages(A, gid);
    check('解散后看群消息 404/403（群不存在）',
      msgsAfterDissolve.status === 404 || msgsAfterDissolve.status === 403,
      `got ${msgsAfterDissolve.status}`);
  } finally {
    await stopServer(srv);
  }
}

try {
  await main();
} catch (err) {
  failed += 1;
  console.error('\n测试异常:', err);
}
console.log(`\n结果: ${passed} 通过, ${failed} 失败`);
process.exit(failed ? 1 : 0);
