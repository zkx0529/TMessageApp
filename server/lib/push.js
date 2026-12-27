'use strict';
/**
 * 推送层：华为 Push Kit（鸿蒙/华为安卓）已实现；FCM 尚未实现（占位）。
 *
 * 配置读取顺序（华为）：
 *   1. 环境变量 TM_HUAWEI_APP_ID / TM_HUAWEI_CLIENT_ID / TM_HUAWEI_CLIENT_SECRET
 *      （三个齐全才用环境变量；只设了一部分会警告并回退到配置文件）
 *   2. server/config/push.json，形如
 *      { "huawei": { "appId": "", "clientId": "", "clientSecret": "" } }
 *      （模板见 config/push.example.json；真实 push.json 已被 .gitignore 排除，
 *        分发包里只有空模板。可用 TM_PUSH_CONFIG 指定其它路径。）
 *   3. 都没有：未配置，跳过推送并记日志，聊天功能不受影响。
 *
 * 配置在每次发送时重新读取，填好 push.json 后无需重启即可生效
 * （启动横幅的「华为推送」状态是启动那一刻读到的，重启可确认）。
 *
 * 发送流程：OAuth client_credentials 换 access_token（缓存到临近过期） ->
 *   POST https://push-api.cloud.huawei.com/v1/{appId}/messages:send
 * 逐设备发送，便于定位失效 token：
 *   - code 80000000：成功
 *   - code 80300007：该 token 全部失效 -> 删除这台设备记录
 *   - code 80100000：部分 token 失败 -> 解析 msg 里的 illegal_tokens，
 *     只删除明确列出的 token；解析不到就不删，只记日志
 *   - 其它错误码/网络错误：只记日志（不打印完整 token/密钥），绝不抛错崩溃。
 *
 * 隐私约定：推送标题=发送者昵称，正文=「发来一条新消息」，绝不包含消息正文
 * （推送经过第三方服务器且可能显示在锁屏上）。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const store = require('./db');

const SERVER_ROOT = path.join(__dirname, '..');
const DEFAULT_PUSH_CONFIG = path.join(SERVER_ROOT, 'config', 'push.json');
const OAUTH_URL = 'https://oauth-login.cloud.huawei.com/oauth2/v3/token';
const PUSH_URL_BASE = 'https://push-api.cloud.huawei.com/v1';
const HTTP_TIMEOUT_MS = 10000;

function pushConfigPath() {
  return process.env.TM_PUSH_CONFIG
    ? path.resolve(process.env.TM_PUSH_CONFIG)
    : DEFAULT_PUSH_CONFIG;
}

let lastConfigWarnKey = '';
function warnConfigOnce(key, message) {
  if (lastConfigWarnKey === key) return;
  lastConfigWarnKey = key;
  console.error(`[push] ${message}`);
}

/**
 * 读取华为推送配置。
 * @returns {{configured: boolean, source: 'env'|'file'|null,
 *            appId: string, clientId: string, clientSecret: string,
 *            configPath: string}}
 */
function loadHuaweiConfig() {
  const configPath = pushConfigPath();
  const env = {
    appId: String(process.env.TM_HUAWEI_APP_ID || '').trim(),
    clientId: String(process.env.TM_HUAWEI_CLIENT_ID || '').trim(),
    clientSecret: String(process.env.TM_HUAWEI_CLIENT_SECRET || '').trim(),
  };
  const envSet = [env.appId, env.clientId, env.clientSecret].filter(Boolean).length;
  if (envSet === 3) return { configured: true, source: 'env', ...env, configPath };
  if (envSet > 0) {
    warnConfigOnce('env-partial',
      '华为推送环境变量不完整（TM_HUAWEI_APP_ID/CLIENT_ID/CLIENT_SECRET 需三个齐全），' +
      '已忽略并回退到配置文件。');
  }

  let fileCfg = null;
  try {
    if (fs.existsSync(configPath)) {
      // 剥 UTF-8 BOM：Windows 记事本保存的 push.json 常带 BOM，JSON.parse 会报错
      const parsed = JSON.parse(fs.readFileSync(configPath, 'utf8').replace(/^\uFEFF/, ''));
      // 模板是 {huawei:{...}}；也容忍直接平铺 {appId,clientId,clientSecret}
      fileCfg = (parsed && typeof parsed === 'object' && parsed.huawei) || parsed;
    }
  } catch (err) {
    warnConfigOnce(`file-broken:${configPath}`,
      `推送配置文件读取失败（${configPath}）：${err.message}，本次跳过推送。`);
    return { configured: false, source: null, appId: '', clientId: '', clientSecret: '', configPath };
  }

  if (fileCfg && typeof fileCfg === 'object') {
    const cfg = {
      appId: String(fileCfg.appId || '').trim(),
      clientId: String(fileCfg.clientId || '').trim(),
      clientSecret: String(fileCfg.clientSecret || '').trim(),
    };
    const set = [cfg.appId, cfg.clientId, cfg.clientSecret].filter(Boolean).length;
    if (set === 3) return { configured: true, source: 'file', ...cfg, configPath };
    if (set > 0) {
      const missing = ['appId', 'clientId', 'clientSecret']
        .filter((k) => !cfg[k]).join('、');
      warnConfigOnce(`file-partial:${missing}`,
        `推送配置文件不完整（${configPath} 缺少 ${missing}），跳过推送。`);
    }
  }
  return { configured: false, source: null, appId: '', clientId: '', clientSecret: '', configPath };
}

/** 供启动横幅报告状态（不含任何密钥值） */
function pushStatus() {
  const cfg = loadHuaweiConfig();
  return {
    huaweiConfigured: cfg.configured,
    source: cfg.source,
    configPath: cfg.configPath,
    fcmConfigured: Boolean(
      process.env.TM_FCM_PROJECT_ID && process.env.TM_FCM_SERVICE_ACCOUNT
    ),
  };
}

/* ---------------- OAuth access_token 缓存 ---------------- */

let tokenCache = { key: '', token: '', expiresAt: 0 };
let tokenInflight = null;

function configKey(cfg) {
  return crypto.createHash('sha256')
    .update(`${cfg.appId}\n${cfg.clientId}\n${cfg.clientSecret}`)
    .digest('hex');
}

async function fetchWithTimeout(url, options) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), HTTP_TIMEOUT_MS);
  try {
    return await fetch(url, { ...options, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function getAccessToken(cfg, forceRefresh = false) {
  const key = configKey(cfg);
  if (!forceRefresh && tokenCache.key === key && tokenCache.token &&
      tokenCache.expiresAt > Date.now() + 60000) {
    return tokenCache.token;
  }
  if (tokenInflight && tokenInflight.key === key && !forceRefresh) {
    return tokenInflight.promise;
  }
  const promise = (async () => {
    const body = new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: cfg.clientId,
      client_secret: cfg.clientSecret,
    });
    const res = await fetchWithTimeout(OAUTH_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.access_token) {
      const detail = data.error_description || data.error || `HTTP ${res.status}`;
      throw new Error(`华为 OAuth 获取 access_token 失败：${detail}`);
    }
    const ttlSec = Math.max(60, Number(data.expires_in) || 3600);
    tokenCache = { key, token: data.access_token, expiresAt: Date.now() + ttlSec * 1000 };
    return tokenCache.token;
  })();
  tokenInflight = { key, promise };
  try {
    return await promise;
  } finally {
    if (tokenInflight && tokenInflight.promise === promise) tokenInflight = null;
  }
}

/* ---------------- 发送 ---------------- */

/** 从 80100000 的 msg 里解析 illegal_tokens（msg 可能是 JSON 字符串） */
function parseIllegalTokens(msg) {
  if (!msg) return [];
  let obj = msg;
  if (typeof msg === 'string') {
    try { obj = JSON.parse(msg); } catch { return []; }
  }
  if (!obj || typeof obj !== 'object') return [];
  const list = obj.illegal_tokens || obj.illegalTokens || [];
  return Array.isArray(list) ? list.map(String) : [];
}

function sanitizeForLog(text, deviceToken) {
  let s = String(text || '');
  if (deviceToken) s = s.split(deviceToken).join('<token>');
  return s.slice(0, 300);
}

async function sendToDevice(cfg, accessToken, deviceToken, { title, body }) {
  const url = `${PUSH_URL_BASE}/${encodeURIComponent(cfg.appId)}/messages:send`;
  const payload = {
    validate_only: false,
    message: {
      android: {
        notification: {
          title: String(title || 'TMessage').slice(0, 100),
          body: String(body || '发来一条新消息').slice(0, 200),
          click_action: { type: 3 }, // 点击打开应用首页
        },
      },
      token: [deviceToken],
    },
  };
  const res = await fetchWithTimeout(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      Authorization: `Bearer ${accessToken}`,
    },
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({}));
  return { httpStatus: res.status, code: String(data.code || ''), msg: data.msg || '' };
}

let unconfiguredLogged = false;

/**
 * 给某用户的所有已登记设备发推送。失败只记日志，永不抛错。
 * @param {number} userId 接收方用户 id
 * @param {{title: string, body: string}} payload 标题与正文（不含聊天内容）
 * @returns {Promise<{devices: number, sent: number, failed: number,
 *                    removed: number, skipped: boolean}>}
 */
async function sendPush(userId, { title, body }) {
  const result = { devices: 0, sent: 0, failed: 0, removed: 0, skipped: true };
  let devices = [];
  try {
    devices = store.listDevices(Number(userId));
  } catch (err) {
    console.error('[push] 查询设备失败', err && err.message);
    return result;
  }
  result.devices = devices.length;
  if (!devices.length) return result;

  // 华为通道只发 android 设备；windows 靠 SSE+托盘，ios 待 FCM/APNs
  const androidDevices = devices.filter((d) => d.platform === 'android');
  if (!androidDevices.length) {
    console.log(
      `[push] user=${userId} 无 android 设备（共 ${devices.length} 台），跳过华为推送`
    );
    return result;
  }

  const cfg = loadHuaweiConfig();
  if (!cfg.configured) {
    if (!unconfiguredLogged) {
      unconfiguredLogged = true;
      console.log(
        '[push] 华为推送未配置，离线消息不推送（聊天不受影响）。' +
        `配置方法：把 config/push.example.json 复制为 ${cfg.configPath} 并填入 ` +
        'appId/clientId/clientSecret，或设置环境变量 ' +
        'TM_HUAWEI_APP_ID/TM_HUAWEI_CLIENT_ID/TM_HUAWEI_CLIENT_SECRET，见 README。'
      );
    }
    return result;
  }
  unconfiguredLogged = false;
  result.skipped = false;

  let accessToken;
  try {
    accessToken = await getAccessToken(cfg);
  } catch (err) {
    console.error('[push]', sanitizeForLog(err && err.message));
    result.failed = androidDevices.length;
    return result;
  }

  for (const d of androidDevices) {
    try {
      let r = await sendToDevice(cfg, accessToken, d.push_token, { title, body });
      if (r.httpStatus === 401) {
        // access_token 失效：清缓存换新 token 重试一次
        tokenCache = { key: '', token: '', expiresAt: 0 };
        accessToken = await getAccessToken(cfg, true);
        r = await sendToDevice(cfg, accessToken, d.push_token, { title, body });
      }

      if (r.code === '80000000') {
        result.sent += 1;
      } else if (r.code === '80300007') {
        // 全部 token 失效（逐设备发送时即这一台）：清理设备记录
        try { store.removeDevice(Number(userId), d.push_token); } catch { /* ignore */ }
        result.removed += 1;
        console.log(
          `[push] user=${userId} 设备 token 已失效（80300007），已删除该设备记录` +
          `（${d.device_name || '未命名设备'}）`
        );
      } else if (r.code === '80100000') {
        const illegal = parseIllegalTokens(r.msg);
        if (illegal.includes(d.push_token)) {
          try { store.removeDevice(Number(userId), d.push_token); } catch { /* ignore */ }
          result.removed += 1;
          console.log(
            `[push] user=${userId} 设备 token 不合法（80100000 illegal_tokens），` +
            `已删除该设备记录（${d.device_name || '未命名设备'}）`
          );
        } else {
          result.failed += 1;
          console.error(
            `[push] user=${userId} 部分 token 发送失败（80100000），` +
            '未明确列出失效 token，不删除设备：' +
            sanitizeForLog(typeof r.msg === 'string' ? r.msg : JSON.stringify(r.msg), d.push_token)
          );
        }
      } else {
        result.failed += 1;
        console.error(
          `[push] user=${userId} 华为推送失败 HTTP ${r.httpStatus} ` +
          `code=${r.code || '-'} msg=` +
          sanitizeForLog(typeof r.msg === 'string' ? r.msg : JSON.stringify(r.msg), d.push_token)
        );
      }
    } catch (err) {
      result.failed += 1;
      console.error('[push]', sanitizeForLog(err && err.message, d.push_token));
    }
  }
  return result;
}

module.exports = {
  sendPush,
  pushStatus,
  loadHuaweiConfig,
  get HUAWEI_CONFIGURED() { return loadHuaweiConfig().configured; },
  get FCM_CONFIGURED() { return pushStatus().fcmConfigured; },
};
