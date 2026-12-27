/**
 * TMessage 服务端冒烟测试（Node 内置 fetch，零依赖）
 * 用法：node --no-warnings test/smoke.mjs   （或 npm test）
 * 起临时端口 + 临时数据目录，测完自动清理，不留 data 垃圾。
 * 覆盖场景：环境变量邀请码 / TM_INVITE_CODE=off 开放注册 /
 *           TM_REGISTRATION=closed 关闭注册 / 首次启动自动生成邀请码 /
 *           config.json 关闭注册。
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SERVER_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const TEST_INVITE = 'smoke-test-invite'; // 仅测试用假邀请码，非真实密钥

let passed = 0;
let failed = 0;
function check(name, cond, extra = '') {
  if (cond) { passed += 1; console.log(`  PASS ${name}`); }
  else { failed += 1; console.log(`  FAIL ${name} ${extra}`); }
}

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
    fs.mkdtempSync(path.join(os.tmpdir(), 'tmessage-smoke-'));
  // 剥掉外层环境里可能存在的 TM_* 配置，保证每个场景只受 extraEnv 控制，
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

async function stopServer({ child, dataDir }, opts = {}) {
  child.kill('SIGTERM');
  await Promise.race([
    new Promise((r) => child.once('exit', r)),
    new Promise((r) => setTimeout(r, 3000)),
  ]);
  if (child.exitCode === null) child.kill('SIGKILL');
  if (!opts.keepData) fs.rmSync(dataDir, { recursive: true, force: true });
}

async function api(base, method, p, { token, cookie, body, headers } = {}) {
  const h = { ...(headers || {}) };
  if (token) h.Authorization = `Bearer ${token}`;
  if (cookie) h.Cookie = cookie;
  let payload;
  if (body !== undefined) {
    h['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  const res = await fetch(base + p, { method, headers: h, body: payload });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* 非 JSON（如 export） */ }
  return { status: res.status, json, text, headers: res.headers };
}

// 1x1 透明 PNG（合法魔数 + 合法结构）
const PNG_1PX = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=',
  'base64'
);

async function scenarioInvite() {
  console.log('\n[场景 A] 设邀请码');
  const srv = await startServer({ TM_INVITE_CODE: TEST_INVITE });
  const { base } = srv;
  try {
    const info = await api(base, 'GET', '/api/server-info');
    check('server-info 200 且字段齐全',
      info.status === 200 && info.json.name === 'TMessage' &&
      typeof info.json.version === 'string' && info.json.apiVersion === 1 &&
      info.json.registrationOpen === true && info.json.inviteRequired === true,
      JSON.stringify(info.json));
    check('安全响应头存在',
      info.headers.get('x-content-type-options') === 'nosniff' &&
      info.headers.get('x-frame-options') === 'DENY' &&
      (info.headers.get('content-security-policy') || '').includes("default-src 'self'"));

    const noInvite = await api(base, 'POST', '/api/register', {
      body: { username: 'alice', nickname: 'Alice', password: 'password123' },
    });
    check('无邀请码注册被拒 403', noInvite.status === 403, `got ${noInvite.status}`);

    const wrongInvite = await api(base, 'POST', '/api/register', {
      body: { username: 'alice', nickname: 'Alice', password: 'password123', inviteCode: 'nope' },
    });
    check('错邀请码注册被拒 403', wrongInvite.status === 403, `got ${wrongInvite.status}`);

    const shortPw = await api(base, 'POST', '/api/register', {
      body: { username: 'alice', nickname: 'Alice', password: 'short', inviteCode: TEST_INVITE },
    });
    check('密码 <8 位被拒 400', shortPw.status === 400, `got ${shortPw.status}`);

    const regA = await api(base, 'POST', '/api/register', {
      body: { username: 'alice', nickname: 'Alice', password: 'password123', inviteCode: TEST_INVITE },
    });
    check('带邀请码注册成功并返回 token+Cookie',
      regA.status === 200 && !!regA.json.token && regA.json.user.username === 'alice' &&
      (regA.headers.get('set-cookie') || '').includes('tm_sid='),
      `got ${regA.status} ${JSON.stringify(regA.json)}`);
    const aliceToken = regA.json.token;
    const aliceId = regA.json.user.id;

    const regB = await api(base, 'POST', '/api/register', {
      body: { username: 'bob', nickname: 'Bob', password: 'password456', inviteCode: TEST_INVITE },
    });
    check('注册 bob 成功', regB.status === 200 && !!regB.json.token);
    const bobToken = regB.json.token;
    const bobId = regB.json.user.id;

    const badLogin = await api(base, 'POST', '/api/login', {
      body: { username: 'alice', password: 'wrong-password' },
    });
    check('错密码登录 401', badLogin.status === 401, `got ${badLogin.status}`);

    const ghostLogin = await api(base, 'POST', '/api/login', {
      body: { username: 'nosuchuser', password: 'whatever123' },
    });
    check('不存在用户登录同样 401（防枚举）', ghostLogin.status === 401);

    const login = await api(base, 'POST', '/api/login', {
      body: { username: 'alice', password: 'password123' },
    });
    check('登录成功返回 token', login.status === 200 && !!login.json.token);
    const aliceToken2 = login.json.token;

    const me = await api(base, 'GET', '/api/me', { token: aliceToken });
    check('Bearer 调 /api/me', me.status === 200 && me.json.user.id === aliceId);

    const meNoAuth = await api(base, 'GET', '/api/me');
    check('无鉴权 /api/me 401', meNoAuth.status === 401);

    const patch = await api(base, 'PATCH', '/api/me', {
      token: aliceToken, body: { signature: 'hello signature' },
    });
    check('PATCH signature 生效',
      patch.status === 200 && patch.json.user.signature === 'hello signature');

    const users = await api(base, 'GET', '/api/users', { token: aliceToken });
    const bobRow = (users.json.users || []).find((u) => u.id === bobId);
    check('Bearer 调 /api/users 含契约字段',
      users.status === 200 && !!bobRow &&
      'username' in bobRow && 'nickname' in bobRow && 'avatar' in bobRow &&
      'signature' in bobRow && 'createdAt' in bobRow && 'lastSeen' in bobRow &&
      'online' in bobRow && 'unread' in bobRow && 'lastMessage' in bobRow);

    const sent = await api(base, 'POST', '/api/messages', {
      token: aliceToken, body: { to: bobId, type: 'text', content: '你好 Bob' },
    });
    check('发文本消息',
      sent.status === 200 && sent.json.message.content === '你好 Bob' &&
      sent.json.message.mine === true && sent.json.message.senderId === aliceId);

    const inbox = await api(base, 'GET', `/api/messages?peer=${aliceId}&limit=10`, { token: bobToken });
    check('对方拉消息列表含 hasMore',
      inbox.status === 200 && Array.isArray(inbox.json.messages) &&
      inbox.json.messages.some((m) => m.content === '你好 Bob' && m.mine === false) &&
      typeof inbox.json.hasMore === 'boolean');

    const typing = await api(base, 'POST', '/api/typing', {
      token: aliceToken, body: { to: bobId },
    });
    check('typing 接口 ok', typing.status === 200 && typing.json.ok === true);

    // ---- 上传 ----
    async function upload(token, filename, mime, buf) {
      const res = await fetch(`${base}/api/upload`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': mime,
          'X-File-Name': encodeURIComponent(filename),
        },
        body: buf,
      });
      let json = null;
      try { json = await res.json(); } catch { /* ignore */ }
      return { status: res.status, json };
    }

    const upPng = await upload(aliceToken, 'pic.png', 'image/png', PNG_1PX);
    check('上传合法 PNG 成功 kind=image',
      upPng.status === 200 && upPng.json.kind === 'image' &&
      /^\/uploads\//.test(upPng.json.url) && upPng.json.size === PNG_1PX.length,
      `got ${upPng.status} ${JSON.stringify(upPng.json)}`);
    const pngUrl = upPng.json.url;

    const upHtml = await upload(aliceToken, 'evil.html', 'text/html',
      Buffer.from('<script>alert(1)</script>'));
    check('上传 html 被拒 400', upHtml.status === 400, `got ${upHtml.status}`);

    const upSvg = await upload(aliceToken, 'evil.svg', 'image/svg+xml',
      Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'));
    check('上传 svg 被拒 400', upSvg.status === 400, `got ${upSvg.status}`);

    const upForged = await upload(aliceToken, 'fake.png', 'image/png',
      Buffer.from('this is not a png at all........'));
    check('伪造魔数（文本冒充 png）被拒 400', upForged.status === 400, `got ${upForged.status}`);

    const upMismatch = await upload(aliceToken, 'pic.png', 'image/jpeg', PNG_1PX);
    check('MIME 与扩展名不一致被拒 400', upMismatch.status === 400, `got ${upMismatch.status}`);

    const noAuthFile = await fetch(base + pngUrl);
    check('无鉴权访问 /uploads 401', noAuthFile.status === 401, `got ${noAuthFile.status}`);

    const authFile = await fetch(base + pngUrl, {
      headers: { Authorization: `Bearer ${bobToken}` },
    });
    const fileBytes = Buffer.from(await authFile.arrayBuffer());
    check('带 Bearer 访问 /uploads 200 且内容一致',
      authFile.status === 200 && fileBytes.equals(PNG_1PX));
    check('/uploads 安全头 nosniff+sandbox+private',
      authFile.headers.get('x-content-type-options') === 'nosniff' &&
      authFile.headers.get('content-security-policy') === 'sandbox' &&
      (authFile.headers.get('cache-control') || '').includes('private'));

    const ranged = await fetch(base + pngUrl, {
      headers: { Authorization: `Bearer ${bobToken}`, Range: 'bytes=0-3' },
    });
    check('Range 请求 206', ranged.status === 206 &&
      (ranged.headers.get('content-range') || '').startsWith('bytes 0-3/'));
    await ranged.arrayBuffer();

    // ---- 图片消息 + 撤回删文件 ----
    const imgMsg = await api(base, 'POST', '/api/messages', {
      token: aliceToken,
      body: { to: bobId, type: 'image', mediaUrl: pngUrl, mediaName: 'pic.png' },
    });
    check('发图片消息', imgMsg.status === 200 && imgMsg.json.message.mediaUrl === pngUrl);
    const recall = await api(base, 'POST',
      `/api/messages/${imgMsg.json.message.id}/recall`, { token: aliceToken, body: {} });
    check('撤回图片消息 ok', recall.status === 200 && recall.json.ok === true);
    const afterRecall = await fetch(base + pngUrl, {
      headers: { Authorization: `Bearer ${aliceToken}` },
    });
    check('撤回后媒体文件已删除（404）', afterRecall.status === 404, `got ${afterRecall.status}`);

    // ---- devices ----
    const dev = await api(base, 'POST', '/api/devices', {
      token: bobToken,
      body: { platform: 'android', pushToken: 'fake-push-token-1', deviceName: 'Test Phone' },
    });
    check('devices 注册 ok', dev.status === 200 && dev.json.ok === true);
    // 无华为推送配置时：离线消息照常发送成功，只记「未配置」日志、不崩溃
    const offlineMsg = await api(base, 'POST', '/api/messages', {
      token: aliceToken, body: { to: bobId, type: 'text', content: '离线推送测试' },
    });
    await new Promise((r) => setTimeout(r, 400));
    check('无推送配置时离线发消息仍成功且日志提示未配置',
      offlineMsg.status === 200 && srv.log().includes('华为推送未配置'),
      `status=${offlineMsg.status}`);
    const devBad = await api(base, 'POST', '/api/devices', {
      token: bobToken, body: { platform: 'symbian', pushToken: 'x' },
    });
    check('devices 非法 platform 被拒', devBad.status === 400);
    const devDel = await api(base, 'DELETE', '/api/devices', {
      token: bobToken, body: { pushToken: 'fake-push-token-1' },
    });
    check('DELETE /api/devices（带 body）ok', devDel.status === 200 && devDel.json.ok === true);
    await api(base, 'POST', '/api/devices', {
      token: bobToken,
      body: { platform: 'windows', pushToken: 'fake-push-token-2', deviceName: 'Test PC' },
    });
    const devRemove = await api(base, 'POST', '/api/devices/remove', {
      token: bobToken, body: { pushToken: 'fake-push-token-2' },
    });
    check('POST /api/devices/remove ok', devRemove.status === 200 && devRemove.json.ok === true);

    // ---- SSE 连通 ----
    const sseCtrl = new AbortController();
    const sseRes = await fetch(`${base}/api/events`, {
      headers: { Authorization: `Bearer ${bobToken}` }, signal: sseCtrl.signal,
    });
    const reader = sseRes.body.getReader();
    const first = await reader.read();
    const firstText = new TextDecoder().decode(first.value || new Uint8Array());
    check('SSE Bearer 连接成功', sseRes.status === 200 && firstText.includes('connected'));
    sseCtrl.abort();

    // ---- search / history / export 保留 ----
    const search = await api(base, 'GET', '/api/search?q=' + encodeURIComponent('你好'), { token: bobToken });
    check('search 可用', search.status === 200 && search.json.results.length >= 1);
    const history = await api(base, 'GET', '/api/history?limit=10', { token: bobToken });
    check('history 可用', history.status === 200 && Array.isArray(history.json.items));
    const exp = await api(base, 'GET', `/api/export?peer=${aliceId}`, { token: bobToken });
    check('export 可用', exp.status === 200 && exp.text.includes('TMessage'));

    // ---- 改密码失效其他会话 ----
    const changePw = await api(base, 'PATCH', '/api/me', {
      token: aliceToken,
      body: { oldPassword: 'password123', newPassword: 'newpassword789' },
    });
    check('改密码成功', changePw.status === 200);
    const meOldSession = await api(base, 'GET', '/api/me', { token: aliceToken2 });
    check('改密码后其他会话 token 失效 401', meOldSession.status === 401,
      `got ${meOldSession.status}`);
    const meCurrent = await api(base, 'GET', '/api/me', { token: aliceToken });
    check('改密码后当前会话保留', meCurrent.status === 200);
    const loginNew = await api(base, 'POST', '/api/login', {
      body: { username: 'alice', password: 'newpassword789' },
    });
    check('新密码可登录', loginNew.status === 200 && !!loginNew.json.token);

    // ---- logout ----
    const logout = await api(base, 'POST', '/api/logout', { token: loginNew.json.token, body: {} });
    check('logout ok', logout.status === 200 && logout.json.ok === true);
    const meAfterLogout = await api(base, 'GET', '/api/me', { token: loginNew.json.token });
    check('logout 后 token 失效', meAfterLogout.status === 401);

    // ---- 登录限流：同 IP+用户名连错 5 次锁定 ----
    let lastStatus = 0;
    for (let i = 0; i < 5; i += 1) {
      const r = await api(base, 'POST', '/api/login', {
        body: { username: 'bob', password: 'wrong-' + i },
      });
      lastStatus = r.status;
    }
    check('连错 5 次均为 401', lastStatus === 401, `got ${lastStatus}`);
    const locked = await api(base, 'POST', '/api/login', {
      body: { username: 'bob', password: 'password456' }, // 正确密码也被锁
    });
    check('第 6 次（正确密码）被锁定 429', locked.status === 429, `got ${locked.status}`);
  } finally {
    await stopServer(srv);
  }
}

async function scenarioOpen() {
  console.log('\n[场景 B] 开放注册 TM_INVITE_CODE=off（无邀请码）');
  const srv = await startServer({ TM_INVITE_CODE: 'off' });
  try {
    const info = await api(srv.base, 'GET', '/api/server-info');
    check('server-info inviteRequired=false registrationOpen=true',
      info.json.inviteRequired === false && info.json.registrationOpen === true);
    const reg = await api(srv.base, 'POST', '/api/register', {
      body: { username: 'carol', nickname: 'Carol', password: 'password123' },
    });
    check('无邀请码可直接注册', reg.status === 200 && !!reg.json.token);
    const web = await fetch(srv.base + '/');
    const html = await web.text();
    check('网页版首页可访问', web.status === 200 && html.includes('TMessage'));
  } finally {
    await stopServer(srv);
  }
}

async function scenarioClosed() {
  console.log('\n[场景 C] 关闭注册 TM_REGISTRATION=closed');
  const srv = await startServer({ TM_REGISTRATION: 'closed' });
  try {
    const info = await api(srv.base, 'GET', '/api/server-info');
    check('server-info registrationOpen=false', info.json.registrationOpen === false);
    const reg = await api(srv.base, 'POST', '/api/register', {
      body: { username: 'dave', nickname: 'Dave', password: 'password123' },
    });
    check('关闭注册时注册被拒 403', reg.status === 403, `got ${reg.status}`);
  } finally {
    await stopServer(srv);
  }
}

async function scenarioAutoInvite() {
  console.log('\n[场景 D] 首次启动自动生成邀请码（无环境变量、无 config）');
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tmessage-smoke-auto-'));
  let inviteCode = '';
  const srv = await startServer({}, { dataDir });
  try {
    const info = await api(srv.base, 'GET', '/api/server-info');
    check('自动邀请码时 inviteRequired=true registrationOpen=true',
      info.json.inviteRequired === true && info.json.registrationOpen === true,
      JSON.stringify(info.json));
    const cfgPath = path.join(dataDir, 'config.json');
    check('config.json 已生成到数据目录', fs.existsSync(cfgPath));
    inviteCode = JSON.parse(fs.readFileSync(cfgPath, 'utf8')).inviteCode || '';
    check('自动邀请码格式 TM-XXXX-XXXX-XXXX 且已打印到控制台',
      /^TM-[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/.test(inviteCode) &&
      srv.log().includes(inviteCode),
      `code=${inviteCode}`);
    const noInvite = await api(srv.base, 'POST', '/api/register', {
      body: { username: 'erin', nickname: 'Erin', password: 'password123' },
    });
    check('自动邀请码场景无码注册被拒 403', noInvite.status === 403);
    const reg = await api(srv.base, 'POST', '/api/register', {
      body: {
        username: 'erin', nickname: 'Erin', password: 'password123',
        inviteCode,
      },
    });
    check('用自动生成邀请码注册成功', reg.status === 200 && !!reg.json.token);
  } finally {
    await stopServer(srv, { keepData: true });
  }
  // 重启同一数据目录：邀请码不变，老账号可登录，新账号仍可用同一邀请码
  const srv2 = await startServer({}, { dataDir });
  try {
    const cfg2 = JSON.parse(
      fs.readFileSync(path.join(dataDir, 'config.json'), 'utf8'));
    check('重启后邀请码不变（沿用 config.json）', cfg2.inviteCode === inviteCode);
    const login = await api(srv2.base, 'POST', '/api/login', {
      body: { username: 'erin', password: 'password123' },
    });
    check('重启后老账号可登录', login.status === 200 && !!login.json.token);
    const reg2 = await api(srv2.base, 'POST', '/api/register', {
      body: {
        username: 'frank', nickname: 'Frank', password: 'password123',
        inviteCode,
      },
    });
    check('重启后同一邀请码可注册新账号', reg2.status === 200 && !!reg2.json.token);
  } finally {
    await stopServer(srv2);
  }
}

async function scenarioConfigClosed() {
  console.log('\n[场景 E] config.json 关闭注册');
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tmessage-smoke-cfg-'));
  fs.writeFileSync(path.join(dataDir, 'config.json'), JSON.stringify({
    inviteCode: 'cfg-invite', registration: 'closed',
  }));
  const srv = await startServer({}, { dataDir });
  try {
    const info = await api(srv.base, 'GET', '/api/server-info');
    check('config 关闭时 registrationOpen=false inviteRequired=true',
      info.json.registrationOpen === false && info.json.inviteRequired === true,
      JSON.stringify(info.json));
    const reg = await api(srv.base, 'POST', '/api/register', {
      body: {
        username: 'grace', nickname: 'Grace', password: 'password123',
        inviteCode: 'cfg-invite',
      },
    });
    check('config 关闭注册时带对邀请码也被拒 403', reg.status === 403,
      `got ${reg.status}`);
  } finally {
    await stopServer(srv);
  }
}

try {
  await scenarioInvite();
  await scenarioOpen();
  await scenarioClosed();
  await scenarioAutoInvite();
  await scenarioConfigClosed();
} catch (err) {
  failed += 1;
  console.error('\n测试异常:', err);
}
console.log(`\n结果: ${passed} 通过, ${failed} 失败`);
process.exit(failed ? 1 : 0);
