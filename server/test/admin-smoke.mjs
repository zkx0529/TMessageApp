/**
 * TMessage 管理控制面板冒烟测试（Node 内置 fetch，零依赖）
 * 用法：node test/admin-smoke.mjs   （在 server/ 目录下）
 * 起临时端口 + 临时数据目录（TM_INVITE_CODE 固定测试邀请码），测完自动清理。
 *
 * 覆盖：首个用户自动管理员 / 普通用户访问 admin 接口 403 /
 *       overview+settings 读写并反映到 /api/server-info /
 *       禁用用户（登录 403、旧 token 401）与启用恢复 /
 *       管理员重置密码 / 不能取消最后一个管理员 /
 *       备份创建-列表-下载-恢复 / 审计日志 / 公告发布。
 *
 * 假定契约（与实现对齐处，合并后若接口形状不同只改这里）：
 *   GET  /api/admin/overview            管理员 200，普通用户 403
 *   GET  /api/admin/settings            -> {settings:{...}} 或扁平对象
 *   PUT  /api/admin/settings            {serverName, themeColor, announcement, registrationMode}
 *                                       registrationMode 取值 'open'|'invite'|'closed'
 *   PATCH /api/admin/users/:id          {disabled:true|false} / {role:'user'}
 *   POST /api/admin/users/:id/reset-password {newPassword}
 *   POST /api/admin/backups             创建；GET 列表；GET /:id/download 下载；
 *   POST /api/admin/backups/:id/restore 恢复（若返回 restartRequired 则重启同数据目录再验）
 *   GET  /api/admin/audit               -> {logs|audit|entries|items:[...]} 或数组
 *   POST /api/admin/announcement        {announcement}
 * 对少数未在规格中钉死的子接口（禁用/启用、重置密码、公告字段名、备份下载路径）
 * 做了小范围兼容回退，规格主路径优先。
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SERVER_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const TEST_INVITE = 'admin-smoke-invite'; // 仅测试用假邀请码，非真实密钥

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

async function startServer(extraEnv, opts = {}) {
  const port = await freePort();
  const dataDir = opts.dataDir ||
    fs.mkdtempSync(path.join(os.tmpdir(), 'tmessage-admin-smoke-'));
  // 剥掉外层 TM_* 配置，保证只受 extraEnv 控制，也不误用真实推送凭据。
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

async function stopServer({ child, dataDir }, opts = {}) {
  child.kill('SIGTERM');
  await Promise.race([
    new Promise((r) => child.once('exit', r)),
    new Promise((r) => setTimeout(r, 3000)),
  ]);
  if (child.exitCode === null) child.kill('SIGKILL');
  if (!opts.keepData) fs.rmSync(dataDir, { recursive: true, force: true });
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
  try { json = JSON.parse(text); } catch { /* 非 JSON */ }
  return { status: res.status, json, text, headers: res.headers };
}

// 从 {settings:{...}} / 扁平 / {data:{...}} 等形状里取设置对象
function pickSettings(json) {
  if (!json || typeof json !== 'object') return {};
  return json.settings || json.data || json;
}
// announcement 可能是字符串，也可能是 {text|content, updatedAt}
function announcementText(v) {
  if (typeof v === 'string') return v;
  if (v && typeof v === 'object') return v.text || v.content || v.announcement || '';
  return '';
}
function pickList(json, keys) {
  if (Array.isArray(json)) return json;
  for (const k of keys) if (Array.isArray(json?.[k])) return json[k];
  return [];
}

async function main() {
  let srv = await startServer({ TM_INVITE_CODE: TEST_INVITE });
  const dataDir = srv.dataDir;
  try {
    // ---- 1. 首个注册用户自动管理员，第二个是普通用户 ----
    console.log('\n[1] 首个用户自动管理员');
    const regAdmin = await api(srv.base, 'POST', '/api/register', {
      body: { username: 'admin1', nickname: 'Admin', password: 'adminpass123', inviteCode: TEST_INVITE },
    });
    check('首个用户注册成功', okStatus(regAdmin.status) && !!regAdmin.json?.token,
      `got ${regAdmin.status} ${JSON.stringify(regAdmin.json)}`);
    let adminToken = regAdmin.json?.token;
    const adminId = regAdmin.json?.user?.id;
    let adminRole = regAdmin.json?.user?.role;
    if (adminRole === undefined && adminToken) {
      const me = await api(srv.base, 'GET', '/api/me', { token: adminToken });
      adminRole = me.json?.user?.role;
    }
    check('首个用户 role=admin', adminRole === 'admin', `role=${adminRole}`);

    const regUser = await api(srv.base, 'POST', '/api/register', {
      body: { username: 'user1', nickname: 'User', password: 'userpass123', inviteCode: TEST_INVITE },
    });
    check('第二个用户注册成功', okStatus(regUser.status) && !!regUser.json?.token,
      `got ${regUser.status} ${JSON.stringify(regUser.json)}`);
    let userToken = regUser.json?.token;
    const userId = regUser.json?.user?.id;
    check('第二个用户不是管理员',
      regUser.json?.user?.role !== 'admin', `role=${regUser.json?.user?.role}`);

    // ---- 2. 普通用户访问 admin 接口 403 ----
    console.log('\n[2] 普通用户无权访问管理接口');
    const userOverview = await api(srv.base, 'GET', '/api/admin/overview', { token: userToken });
    check('普通用户 GET /api/admin/overview 403', userOverview.status === 403,
      `got ${userOverview.status}`);
    const anonOverview = await api(srv.base, 'GET', '/api/admin/overview');
    check('未登录 GET /api/admin/overview 401/403',
      anonOverview.status === 401 || anonOverview.status === 403,
      `got ${anonOverview.status}`);

    // ---- 3. 管理员 overview/settings，PUT 后 server-info 反映 ----
    console.log('\n[3] 管理员 overview / settings');
    const overview = await api(srv.base, 'GET', '/api/admin/overview', { token: adminToken });
    check('管理员 GET /api/admin/overview 200 且为对象',
      overview.status === 200 && !!overview.json && typeof overview.json === 'object',
      `got ${overview.status} ${JSON.stringify(overview.json)}`);

    const settings0 = await api(srv.base, 'GET', '/api/admin/settings', { token: adminToken });
    check('管理员 GET /api/admin/settings 200',
      settings0.status === 200 && typeof pickSettings(settings0.json) === 'object',
      `got ${settings0.status} ${JSON.stringify(settings0.json)}`);

    const putSettings = await api(srv.base, 'PUT', '/api/admin/settings', {
      token: adminToken,
      body: {
        serverName: 'Admin Smoke Server',
        themeColor: '#3366ff',
        announcement: '设置里的公告',
        registrationMode: 'closed',
      },
    });
    check('PUT /api/admin/settings 成功', okStatus(putSettings.status),
      `got ${putSettings.status} ${JSON.stringify(putSettings.json)}`);

    const info1 = await api(srv.base, 'GET', '/api/server-info');
    check('server-info 反映 serverName',
      info1.json?.name === 'Admin Smoke Server' ||
      info1.json?.serverName === 'Admin Smoke Server',
      JSON.stringify(info1.json));
    check('server-info 反映 themeColor',
      info1.json?.themeColor === '#3366ff', JSON.stringify(info1.json));
    check('server-info 反映 announcement',
      announcementText(info1.json?.announcement) === '设置里的公告',
      JSON.stringify(info1.json));
    check('registrationMode=closed 时 server-info registrationOpen=false',
      info1.json?.registrationOpen === false, JSON.stringify(info1.json));

    // 恢复为邀请码注册，避免影响后续步骤（也顺带验证可改回）
    const putBack = await api(srv.base, 'PUT', '/api/admin/settings', {
      token: adminToken, body: { registrationMode: 'invite' },
    });
    const info2 = await api(srv.base, 'GET', '/api/server-info');
    check('registrationMode 改回 invite 后 registrationOpen=true 且 inviteRequired=true',
      okStatus(putBack.status) && info2.json?.registrationOpen === true &&
      info2.json?.inviteRequired === true,
      `put=${putBack.status} info=${JSON.stringify(info2.json)}`);

    // ---- 4. 禁用普通用户：登录 403、旧 token 401；启用后可登录 ----
    console.log('\n[4] 禁用 / 启用用户');
    async function setDisabled(disabled) {
      let r = await api(srv.base, 'PATCH', `/api/admin/users/${userId}`, {
        token: adminToken, body: { disabled },
      });
      if (r.status === 404 || r.status === 405) {
        r = await api(srv.base, 'POST',
          `/api/admin/users/${userId}/${disabled ? 'disable' : 'enable'}`,
          { token: adminToken, body: {} });
      }
      return r;
    }
    const disable = await setDisabled(true);
    check('管理员禁用普通用户成功', okStatus(disable.status),
      `got ${disable.status} ${JSON.stringify(disable.json)}`);

    const disabledLogin = await api(srv.base, 'POST', '/api/login', {
      body: { username: 'user1', password: 'userpass123' },
    });
    check('被禁用用户登录 403', disabledLogin.status === 403,
      `got ${disabledLogin.status}`);
    const meDisabled = await api(srv.base, 'GET', '/api/me', { token: userToken });
    check('被禁用用户原 token 访问 /api/me 401', meDisabled.status === 401,
      `got ${meDisabled.status}`);

    const enable = await setDisabled(false);
    check('管理员启用普通用户成功', okStatus(enable.status),
      `got ${enable.status} ${JSON.stringify(enable.json)}`);
    const enabledLogin = await api(srv.base, 'POST', '/api/login', {
      body: { username: 'user1', password: 'userpass123' },
    });
    check('启用后可重新登录', enabledLogin.status === 200 && !!enabledLogin.json?.token,
      `got ${enabledLogin.status}`);
    if (enabledLogin.json?.token) userToken = enabledLogin.json.token;

    // ---- 5. 管理员重置普通用户密码 ----
    console.log('\n[5] 管理员重置密码');
    let reset = await api(srv.base, 'POST', `/api/admin/users/${userId}/reset-password`, {
      token: adminToken, body: { newPassword: 'resetpass456' },
    });
    if (reset.status === 404 || reset.status === 405) {
      reset = await api(srv.base, 'PATCH', `/api/admin/users/${userId}`, {
        token: adminToken, body: { password: 'resetpass456' },
      });
    }
    check('管理员重置密码成功', okStatus(reset.status),
      `got ${reset.status} ${JSON.stringify(reset.json)}`);
    // 若实现是「系统生成新密码并返回」，以返回值为准
    const newPassword =
      reset.json?.newPassword || reset.json?.password || 'resetpass456';

    const oldPwLogin = await api(srv.base, 'POST', '/api/login', {
      body: { username: 'user1', password: 'userpass123' },
    });
    check('重置后旧密码失效（401/403）',
      oldPwLogin.status === 401 || oldPwLogin.status === 403,
      `got ${oldPwLogin.status}`);
    const newPwLogin = await api(srv.base, 'POST', '/api/login', {
      body: { username: 'user1', password: newPassword },
    });
    check('重置后新密码可登录',
      newPwLogin.status === 200 && !!newPwLogin.json?.token,
      `got ${newPwLogin.status}`);
    if (newPwLogin.json?.token) userToken = newPwLogin.json.token;

    // ---- 6. 不能取消最后一个管理员 ----
    console.log('\n[6] 最后一个管理员保护');
    const demote = await api(srv.base, 'PATCH', `/api/admin/users/${adminId}`, {
      token: adminToken, body: { role: 'user' },
    });
    check('PATCH 自己降级被拒绝（4xx）',
      demote.status >= 400 && demote.status < 500,
      `got ${demote.status} ${JSON.stringify(demote.json)}`);
    const overviewAfter = await api(srv.base, 'GET', '/api/admin/overview', { token: adminToken });
    check('降级被拒后仍是管理员（overview 200）', overviewAfter.status === 200,
      `got ${overviewAfter.status}`);

    // ---- 7. 备份：创建 / 列表 / 下载 / 发消息后恢复 / 恢复后可登录 ----
    console.log('\n[7] 备份与恢复');
    const createBackup = await api(srv.base, 'POST', '/api/admin/backups', {
      token: adminToken, body: {},
    });
    check('POST /api/admin/backups 创建成功', okStatus(createBackup.status),
      `got ${createBackup.status} ${JSON.stringify(createBackup.json)}`);
    const created = createBackup.json?.backup || createBackup.json || {};
    let backupId = created.id || created.name || created.filename || created.file;

    const listBackups = await api(srv.base, 'GET', '/api/admin/backups', { token: adminToken });
    const backups = pickList(listBackups.json, ['backups', 'items', 'data']);
    check('GET /api/admin/backups 列表非空',
      listBackups.status === 200 && backups.length >= 1,
      `got ${listBackups.status} ${JSON.stringify(listBackups.json)}`);
    const listed = backups.find((b) =>
      backupId && (b.id === backupId || b.name === backupId ||
        b.filename === backupId || b.file === backupId)) || backups[0];
    check('备份列表包含刚创建的备份', !!listed &&
      (!backupId || listed === backups.find((b) =>
        b.id === backupId || b.name === backupId ||
        b.filename === backupId || b.file === backupId)),
      JSON.stringify(backups));
    if (!backupId && listed) {
      backupId = listed.id || listed.name || listed.filename || listed.file;
    }
    check('能确定备份标识（id/文件名）', !!backupId, JSON.stringify(listed));

    if (backupId) {
      const dlPath = `/api/admin/backups/${encodeURIComponent(backupId)}/download`;
      let dl = await fetch(srv.base + dlPath, {
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      if (dl.status === 404) {
        dl = await fetch(
          `${srv.base}/api/admin/backups/${encodeURIComponent(backupId)}`,
          { headers: { Authorization: `Bearer ${adminToken}` } });
      }
      const dlBytes = Buffer.from(await dl.arrayBuffer());
      check('下载备份内容非空', dl.status === 200 && dlBytes.length > 0,
        `got ${dl.status} bytes=${dlBytes.length}`);

      // 备份之后发一条消息，恢复后这条消息应不存在（回到备份时点）
      const sent = await api(srv.base, 'POST', '/api/messages', {
        token: adminToken,
        body: { to: userId, type: 'text', content: '备份后消息-restore-marker' },
      });
      check('备份后发消息成功', sent.status === 200, `got ${sent.status}`);

      const restore = await api(srv.base, 'POST',
        `/api/admin/backups/${encodeURIComponent(backupId)}/restore`,
        { token: adminToken, body: {} });
      check('POST 恢复备份成功', okStatus(restore.status),
        `got ${restore.status} ${JSON.stringify(restore.json)}`);

      // 若接口要求重启才生效（restartRequired），重启同一数据目录再验；
      // 否则恢复应已在线生效。两种情况都重新登录（恢复可能使旧会话失效）。
      const needRestart = restore.json?.restartRequired === true ||
        restore.json?.requiresRestart === true ||
        restore.json?.restart === true;
      if (needRestart) {
        console.log('  （恢复接口要求重启，重启同一数据目录后继续验证）');
        await stopServer(srv, { keepData: true });
        srv = await startServer({ TM_INVITE_CODE: TEST_INVITE }, { dataDir });
      } else {
        // 在线恢复可能短暂不可用，等 server-info 恢复响应
        const deadline = Date.now() + 10000;
        for (;;) {
          try {
            const r = await fetch(`${srv.base}/api/server-info`);
            if (r.ok) break;
          } catch { /* 恢复中 */ }
          if (Date.now() > deadline) break;
          await new Promise((r) => setTimeout(r, 200));
        }
      }

      const relogin = await api(srv.base, 'POST', '/api/login', {
        body: { username: 'admin1', password: 'adminpass123' },
      });
      check('恢复后管理员仍可登录',
        relogin.status === 200 && !!relogin.json?.token, `got ${relogin.status}`);
      if (relogin.json?.token) adminToken = relogin.json.token;

      const userRelogin = await api(srv.base, 'POST', '/api/login', {
        body: { username: 'user1', password: newPassword },
      });
      check('恢复后普通用户（备份时密码）仍可登录',
        userRelogin.status === 200 && !!userRelogin.json?.token,
        `got ${userRelogin.status}`);
      if (userRelogin.json?.token) userToken = userRelogin.json.token;

      const msgs = await api(srv.base, 'GET',
        `/api/messages?peer=${userId}&limit=50`, { token: adminToken });
      check('恢复后备份时点之后的消息不存在',
        msgs.status === 200 &&
        !(msgs.json?.messages || []).some(
          (m) => m.content === '备份后消息-restore-marker'),
        `got ${msgs.status} ${JSON.stringify(msgs.json?.messages?.map((m) => m.content))}`);
    }

    // ---- 8. 审计日志有记录 ----
    console.log('\n[8] 审计日志');
    const audit = await api(srv.base, 'GET', '/api/admin/audit', { token: adminToken });
    const auditRows = pickList(audit.json, ['logs', 'audit', 'entries', 'items', 'data']);
    check('GET /api/admin/audit 非空（禁用/设置等操作已记录）',
      audit.status === 200 && auditRows.length >= 1,
      `got ${audit.status} ${JSON.stringify(audit.json)}`);

    // ---- 9. 公告发布后 server-info 更新 ----
    console.log('\n[9] 公告');
    let ann = await api(srv.base, 'POST', '/api/admin/announcement', {
      token: adminToken, body: { announcement: '系统维护公告-test' },
    });
    if (ann.status === 400) {
      ann = await api(srv.base, 'POST', '/api/admin/announcement', {
        token: adminToken, body: { text: '系统维护公告-test' },
      });
    }
    check('POST /api/admin/announcement 成功', okStatus(ann.status),
      `got ${ann.status} ${JSON.stringify(ann.json)}`);
    const info3 = await api(srv.base, 'GET', '/api/server-info');
    check('server-info.announcement 已更新',
      announcementText(info3.json?.announcement) === '系统维护公告-test',
      JSON.stringify(info3.json));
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
