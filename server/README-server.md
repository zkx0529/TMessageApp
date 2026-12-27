# TMessage 服务端（可分发自建版）

自己在一台电脑上跑一个 TMessage 服务器，朋友连你的服务器聊天：
数据（账号、消息、图片）全部存在你自己的机器上，不依赖任何人的电脑、账号或 IP。

零第三方依赖：Node.js **>= 22.5**（内置 `http` + `node:sqlite`），无需 `npm install`。
同时提供网页版（`public/`，Cookie 鉴权）与原生客户端 API（Bearer token 鉴权），
接口契约 `apiVersion: 1`。

本文分两部分：**第一部分给服务器主**（安装、启动、邀请码、防火墙、备份、推送），
**第二部分给客户端用户**（怎么连上服务器）。把第二部分发给朋友即可。

---

# 第一部分：服务器主指南

## 1. 安装与启动

### Windows（推荐用分发包）

1. 解压 `TMessage-Server-v2.0.0-windows.zip` 到任意目录
   （如 `D:\TMessage-Server`，不要放在需要管理员权限才能写的目录里前台运行）。
2. 双击 **`start.bat`**。分发包自带 Node 运行时（`runtime\node.exe`），
   **不需要预装 Node**；没有自带运行时时脚本会检测系统 Node，
   缺失或版本 < 22.5 会给出下载链接（https://nodejs.org/en/download
   或 `winget install OpenJS.NodeJS.LTS`）。
3. 启动时会问一次是否添加防火墙规则（5 秒不选默认不加，见第 4 节），
   然后自动打开浏览器。控制台窗口就是服务器，**关掉窗口 = 停服**，
   按 `Ctrl+C` 正常停止。长期运行请看第 5 节服务化。

### macOS / Linux（用源码）

```bash
./start.sh
# 或直接
node --no-warnings server.js
```

需自备 Node.js >= 22.5。

### 首次启动会发生什么

控制台打印完整信息，形如：

```
  ==============================================
   TMessage 服务已启动  v2.0.0 (apiVersion 1)
  ==============================================
   本机访问:  http://localhost:3000
   局域网访问: http://<本机局域网IP>:3000
   数据目录:  <解压目录>\data
   配置文件:  <解压目录>\data\config.json
   注册状态:  开放
   邀请码:    TM-XXXX-XXXX-XXXX
              ↑ 首次启动自动生成，已保存到上面的配置文件，重启后不变。
   华为推送:  未配置（离线消息不推送，聊天功能不受影响；…）
   【创建第一个账号】
   1. 浏览器打开 http://localhost:3000
   ...
```

- 默认监听 `0.0.0.0:3000`；端口被占且没设 `PORT` 时自动顺延（+1 最多 12 次），
  以控制台打印的实际端口为准。
- **邀请码自动生成**：没设环境变量、数据目录也没有 `config.json` 时，
  首次启动自动生成随机邀请码（如 `TM-ABCD-EFGH-JKMN`），保存到
  `<数据目录>/config.json` 并打印。重启沿用同一个，不会变。
- 按打印的步骤在浏览器里注册第一个账号（邀请码填打印的那个）。

数据位置（默认布局）：

| 内容 | 位置 |
|---|---|
| 数据库 | `data/tmessage.db`（+ `-wal`/`-shm`） |
| 服务器配置（邀请码等） | `data/config.json` |
| 上传文件（图片/视频/语音/头像） | `uploads/` |
| 推送配置（可选，含密钥） | `config/push.json`（默认不存在，见第 7 节） |

设了 `TM_DATA_DIR=<目录>` 时数据库/配置/上传都在该目录下
（`tmessage.db`、`config.json`、`uploads/`），Windows 服务化即如此。

## 2. 邀请码与注册管理

注册默认需要邀请码，避免任何能访问服务器的人都能注册。

| 想要的效果 | 做法 |
|---|---|
| 用自动生成的邀请码（默认） | 什么都不设，首次启动看控制台/ `data/config.json` |
| 自己定邀请码 | 编辑 `data/config.json` 的 `inviteCode` 后重启；或启动前设环境变量 `TM_INVITE_CODE=<自设码>` |
| 换邀请码（旧码泄露） | 改 `config.json` 的 `inviteCode` 为新码后重启；已注册账号不受影响 |
| 开放注册（不要邀请码） | `TM_INVITE_CODE=off`，或把 `config.json` 的 `inviteCode` 改为 `null`。**仅限可信局域网，公网切勿开放** |
| 关闭注册（只让已有账号登录） | `TM_REGISTRATION=closed`，或 `config.json` 里 `"registration": "closed"` |

优先级：环境变量 `TM_INVITE_CODE` > `config.json` 的 `inviteCode` > 自动生成。
关闭注册是「或」关系：环境变量或 config 任一关闭即关闭；重开需两处都放开。

分发邀请码：把邀请码私下发给朋友（当面/私聊），不要公开发布；
注册页会自动出现邀请码输入框。朋友都注册完后，建议关闭注册。

`config.json` 示例：

```json
{
  "inviteCode": "TM-ABCD-EFGH-JKMN",
  "registration": "open"
}
```

注意：邀请码会打印在控制台/服务日志里，日志文件不要外发。
配置文件损坏（非法 JSON）时服务拒绝启动并提示修复，避免误开放注册。

## 3. 网页端

不用装任何客户端：浏览器输入服务器地址 + 端口即可
（注册 / 登录 / 聊天 / 图片 / 视频 / 语音 / 头像 / 个性签名都在网页里），
地址以控制台打印的为准。

- 登录靠 Cookie（`tm_sid`，HttpOnly）；图片/视频/语音/头像走鉴权接口，
  未登录访问被拒绝（401）。
- 上传只允许图片（png/jpg/gif/webp）、视频（mp4/webm/mov）、
  音频（mp3/m4a/wav/ogg/webm），不符合的类型会给中文提示。
- 改密码后其他浏览器/设备的登录立即失效，失效页面自动退回登录页。

### 网页通知与限制

- 「设置 → 桌面通知」授权后，**页面保持打开**时收到新消息会弹浏览器通知，
  标题是对方昵称，正文默认只写「发来一条新消息」（可在设置里开正文预览）。
- **关掉页面就没有通知。** 后台推送（Web Push）需要 HTTPS + Service Worker，
  局域网 HTTP 做不了，本项目不提供、也不假装支持。手机离线通知走华为推送（第 7 节）。
- 通知与麦克风录音受浏览器安全上下文限制：`http://localhost:3000`（本机）可用；
  局域网 IP 的 HTTP 地址在多数浏览器里会被禁用，设置页会说明。
  要在局域网设备上用通知/录音，需要给服务端配 HTTPS（见第 6 节）。
- 权限被拒后页面内无法再次请求，需在浏览器站点设置里改回允许再刷新。

## 4. Windows 防火墙放行（局域网访问必需）

本机能开、局域网其他设备打不开，多半是防火墙拦了入站。三种方式任选：

**方式一：start.bat 启动时选 Y**（会调用下面的脚本，需要管理员权限）。

**方式二：脚本（推荐）**，管理员 PowerShell，在解压目录执行：

```powershell
powershell -ExecutionPolicy Bypass -File .\windows\open-firewall.ps1
# 改了端口：-Port 8080；删除规则：加 -Remove；重建：加 -Force
```

脚本会自检管理员权限，创建入站规则 `TMessage Server (TCP 3000)`，
默认只对「专用」网络放行（家里/办公室局域网）。用 NSSM 服务化安装时
加 `-OpenFirewall` 也会自动添加。

**方式三：手动图形界面**

1. 「控制面板 → 系统和安全 → Windows Defender 防火墙 → 高级设置」；
2. 左侧「入站规则」→ 右侧「新建规则…」；
3. 规则类型选「端口」→「TCP」，特定本地端口填 `3000`（与实际端口一致）；
4. 操作选「允许连接」，配置文件至少勾「专用」；
5. 名称填 `TMessage Server (TCP 3000)`，完成。

手动 PowerShell 等价命令（管理员）：

```powershell
New-NetFirewallRule -DisplayName "TMessage Server (TCP 3000)" -Direction Inbound -Protocol TCP -LocalPort 3000 -Action Allow -Profile Private
```

## 5. Windows 服务化（开机自启，推荐长期运行）

用 [NSSM](https://nssm.cc) 把服务端包装为 Windows 服务 `TMessageServer`，
关掉控制台窗口也不停、开机自动启动、崩溃自动重启。

前置（管理员 PowerShell）：

```powershell
winget install NSSM.NSSM
# 或到 https://nssm.cc/download 下载，把 win64\nssm.exe 放到 windows\ 下
# Node：分发包自带 runtime\node.exe 可直接用；源码运行需 winget install OpenJS.NodeJS.LTS
```

安装（管理员 PowerShell，在 `windows\` 目录）：

```powershell
powershell -ExecutionPolicy Bypass -File .\install-service.ps1 -OpenFirewall
# 可选：-Port 3000 改端口；-InviteCode "自设邀请码" 指定邀请码；
#       -Registration closed 关闭注册
```

- 数据目录固定为 `%ProgramData%\TMessage`（数据库 + `config.json` + `uploads\`），
  与程序目录分离，升级/移动程序不丢数据；
- 不指定 `-InviteCode` 时首次启动自动生成邀请码，保存在
  `%ProgramData%\TMessage\config.json`，也打印在日志
  `%ProgramData%\TMessage\logs\tmessage.log` 的启动横幅里；
- 日志在 `%ProgramData%\TMessage\logs\`（10MB 自动轮转）；
- 改参数重装：直接重跑安装脚本（先卸旧服务，数据保留）。

卸载（默认保留数据与防火墙规则）：

```powershell
powershell -ExecutionPolicy Bypass -File .\uninstall-service.ps1
# 彻底清理：-RemoveData -RemoveFirewall（数据删除不可恢复）
```

## 6. 局域网外访问（选项与风险）

默认只能同一局域网访问。想在外面用手机连回家里的服务器，选项如下：

| 方案 | 做法概要 | 风险/代价 |
|---|---|---|
| **Tailscale 等组网（推荐）** | 服务器和手机都装 Tailscale 并登录同一账号，用 Tailscale 分配的 IP + 端口访问 | 流量加密、不用开公网端口；免费版够用；每台设备都要装客户端 |
| **端口转发** | 路由器把公网端口转发到服务器 IP:3000，手机用公网 IP/域名访问 | **明文 HTTP 暴露公网，见下方警告**；家里宽带多为 NAT 后可能根本没有公网 IP |
| **VPS + HTTPS** | 在云服务器上跑 TMessage，前置 Caddy/Nginx 自动申请证书，只开放 HTTPS | 要花钱租 VPS；数据在云上而非家里；配置最完整、最适合长期公网使用 |

> **公网明文警告**：不要把明文 HTTP 直接暴露到公网（端口转发/公网 IP 直连）——
> 密码、登录 Cookie、聊天内容在传输中都可被窃听或篡改。
> 确需公网访问时，先加 HTTPS 反向代理（如 Caddy/Nginx，自动申请证书），
> 只对外开放 HTTPS 端口，务必保留邀请码或关闭注册；
> 反代后如需按真实 IP 限流，再开 `TM_TRUST_PROXY=1`（仅限可信反代）。
> Tailscale 方案流量本身加密，局域网式访问可接受，但仍建议保留邀请码。

## 7. 华为推送配置（可选，手机离线通知）

不配置也能正常聊天，只是对方手机 App 不在线时收不到系统通知。
配置后：接收方离线时，服务端经华为 Push Kit 发通知
（标题=发送者昵称，正文=「发来一条新消息」，**不含消息正文**）；
失效的设备 token 会被自动清理（错误码 80300007 / 80100000 的 illegal_tokens）。

前提：你有自己的华为开发者账号和已开通 Push Kit 的应用
（每个服务器主用自己的应用凭据，不要用别人的）。

步骤：

1. 登录[华为开发者联盟 / AppGallery Connect](https://developer.huawei.com/consumer/cn/console)，
   进入你的项目 → **项目设置**（或应用信息页）。
2. 复制三样东西：**App ID**、**Client ID**、**Client Secret**
   （Client ID/Secret 在项目设置的 OAuth 2.0 客户端 / 应用凭据处）。
3. 在服务器目录里把模板复制为真实配置：
   `config\push.example.json` → `config\push.json`，填入：

   ```json
   {
     "huawei": {
       "appId": "<你的 App ID>",
       "clientId": "<你的 Client ID>",
       "clientSecret": "<你的 Client Secret>"
     }
   }
   ```

4. 重启服务（或等下一条离线消息——配置每次发送时重读），
   看控制台「华为推送：已配置」即生效。

也可以用环境变量代替文件：
`TM_HUAWEI_APP_ID` / `TM_HUAWEI_CLIENT_ID` / `TM_HUAWEI_CLIENT_SECRET`
（三个齐全才用环境变量，优先级高于 `config/push.json`）。

安全须知：

- `config/push.json` 含 Client Secret，**不要提交到 Git、不要发给别人、
  不要打进分发包**（`.gitignore` 已排除，分发包只带空模板）。
- Secret 泄露就去华为开发者中心重置，并更新 `push.json`。
- 推送失败只记日志、不会让服务崩溃；日志不打印完整 token 和密钥。

FCM（Google 服务安卓 / iOS）尚未实现，`TM_FCM_*` 环境变量目前只是占位。

## 8. 数据与备份

数据库为 SQLite **WAL 模式**：运行中数据目录里有三个文件
`tmessage.db`、`tmessage.db-wal`、`tmessage.db-shm`，**只拷 `.db` 会丢最近数据**。

备份内容：整个数据目录（数据库三件套 + `config.json` + `uploads/`），
外加 `config/push.json`（若配置了推送；含密钥，单独加密存放）。

安全备份方式（任选其一）：

1. **停服后拷贝**（最简单）：停止服务 → 拷贝整个数据目录。
2. **在线备份**：用 SQLite 的 `.backup` 生成一致性副本，服务不用停：

   ```bash
   sqlite3 <数据目录>/tmessage.db ".backup '<备份路径>/tmessage-backup.db'"
   ```

   （Windows 需另装 sqlite3 命令行；或用任意 SQLite 工具的备份功能。）
   `uploads/`、`config.json` 单独拷贝即可。
3. 恢复：停服 → 用备份替换数据目录（删掉旧的 `-wal`/`-shm`）→ 启动。

备份里含全部聊天记录与密码哈希，请加密存放、不要提交到 Git。

## 9. 环境变量

| 变量 | 默认 | 说明 |
|---|---|---|
| `PORT` | `3000` | 监听端口。未设置且端口被占时自动顺延（+1 最多 12 次）；设置了则占用即报错 |
| `TM_HOST` | `0.0.0.0` | 监听地址。只允许本机访问设 `127.0.0.1` |
| `TM_DATA_DIR` | （未设） | 数据目录。设置后数据库/配置/上传都在 `<dir>` 下；未设置用 `data/` + `uploads/`（原版布局） |
| `TM_INVITE_CODE` | （未设） | 注册邀请码。未设且无 `config.json` 时自动生成并保存；设为 `off` 表示开放注册无邀请码 |
| `TM_REGISTRATION` | `open` | `closed`（或 `0`/`false`/`off`）关闭注册；`config.json` 里关闭同样有效 |
| `TM_UPLOAD_DAILY_MB` | `500` | 单用户每日上传总量上限（MB，按服务器本地日期、上传台账统计） |
| `TM_TRUST_PROXY` | （未设） | `1` 时登录限流的 IP 取 `X-Forwarded-For` 首段。**仅**在可信反向代理后开启，否则可伪造绕过限流 |
| `TM_OPEN` | （未设） | `1` 时启动后自动打开浏览器（`start.bat`/`start.sh` 默认设置；`TM_OPEN=0` 关闭；服务模式不要设） |
| `TM_SKIP_FIREWALL_PROMPT` | （未设） | `1` 时 `start.bat` 不询问添加防火墙规则 |
| `TM_HUAWEI_APP_ID` / `TM_HUAWEI_CLIENT_ID` / `TM_HUAWEI_CLIENT_SECRET` | （未设） | 华为 Push Kit 凭据，优先于 `config/push.json`（见第 7 节） |
| `TM_PUSH_CONFIG` | `config/push.json` | 推送配置文件路径（相对服务器目录或绝对路径） |
| `TM_FCM_PROJECT_ID` / `TM_FCM_SERVICE_ACCOUNT` | （未设） | FCM 占位，尚未实现 |

前台启动时设置环境变量示例（PowerShell）：

```powershell
$env:TM_INVITE_CODE = "自设邀请码"
$env:PORT = "3000"
node --no-warnings server.js
```

## 10. 安全与配额（已内置）

- **鉴权**：`Authorization: Bearer <token>` 或 Cookie `tm_sid` 二选一；token 入库只存 sha256 哈希；改密码失效其他会话（保留当前）；登录对不存在用户也跑假 scrypt 防枚举。
- **注册**：邀请码（默认自动生成）/ 关闭注册开关；密码下限 8 位。
- **限流**（内存实现，重启清零）：登录/注册同 IP+用户名 5 次失败锁 5 分钟；消息 120 条/分钟/用户；上传 30 次/分钟/用户 + 每日总量配额。超限返回 429 中文提示。
- **上传**：扩展名白名单（图片 png/jpg/jpeg/gif/webp、视频 mp4/webm/mov、音频 mp3/m4a/wav/ogg/webm）+ MIME 一致性 + 文件头魔数校验，拒绝 html/svg/js/exe 及伪造扩展名；头像 dataURL 同样校验。单文件上限 80MB。
- **上传文件访问**：`GET /uploads/*` 必须鉴权，支持 Range；响应带 `nosniff`、`Content-Security-Policy: sandbox`、`Cache-Control: private`。撤回消息同步删除媒体文件（无其他引用时）；单删消息不删文件。
- **响应头**：全站 `nosniff`、`X-Frame-Options: DENY`、`Referrer-Policy: no-referrer` 与 CSP；500 只回通用文案。
- **推送**：`POST /api/devices` 登记设备，接收方离线时经华为 Push Kit 发送（已配置时），内容只含昵称提示，不含正文；失效 token 自动清理。

## 11. API 概要（apiVersion 1）

| 接口 | 说明 |
|---|---|
| `GET /api/server-info` | 公开：`{name, version, apiVersion, registrationOpen, inviteRequired}` |
| `POST /api/register` | `{username, nickname, password, inviteCode?}` → `{user, token}` + Cookie |
| `POST /api/login` | `{username, password}` → `{user, token}` + Cookie |
| `POST /api/logout` | Bearer 或 Cookie → `{ok:true}` |
| `GET/PATCH /api/me` | 资料读写（`username/nickname/avatar/signature/oldPassword+newPassword`） |
| `GET /api/users` | 用户列表（含 `online/unread/lastMessage`） |
| `GET /api/messages?peer=&limit=&before=` | 消息列表 + `hasMore` |
| `POST /api/messages` | 发消息 `{to, type, content, mediaUrl, mediaName, duration, quoteId}` |
| `POST /api/messages/:id/recall` / `/delete` | 撤回（删媒体文件）/ 单删 |
| `POST /api/typing` | `{to}` 输入状态 |
| `POST /api/upload` | 原始二进制，头 `X-File-Name`（encodeURIComponent）+ `Content-Type` + Bearer → `{url, name, size, mime, kind}` |
| `GET /uploads/:name` | 鉴权下载，支持 Range |
| `GET /api/events` | SSE：`message/recall/delete/typing/presence/user:new/user:update` |
| `POST /api/devices` | `{platform, pushToken, deviceName}` 登记推送设备 |
| `DELETE /api/devices` 或 `POST /api/devices/remove` | `{pushToken}` 注销设备（两个入口都可用） |
| `GET /api/search` / `/api/history` / `/api/export` | 搜索 / 记录漫游 / 导出 txt |

错误响应统一 `{error: "中文提示"}` + 对应 HTTP 状态码。

### Admin API（管理控制面板）

面板页面在 `/admin`；**首个注册用户自动成为管理员**（`user.role = "admin"`），
以下接口均需管理员鉴权（Bearer 或 Cookie），普通用户返回 403。
面板只能看运营元数据，**没有查看私聊正文的接口**。

| 接口 | 说明 |
|---|---|
| `GET /api/admin/overview` | 仪表盘概览（用户/消息/在线/占用等统计） |
| `GET /api/admin/settings` | 读取服务器设置（名称、主题色、公告、注册模式等） |
| `PUT /api/admin/settings` | 更新设置 `{serverName, themeColor, announcement, registrationMode}`（`registrationMode`: `open`/`invite`/`closed`），保存后反映到 `/api/server-info` |
| `GET /api/admin/users` | 用户列表（含 `role`、禁用状态） |
| `PATCH /api/admin/users/:id` | 改角色/禁用状态 `{role, disabled}`；最后一个管理员不能被降级或禁用；禁用后该用户会话立即失效且不能登录 |
| `POST /api/admin/users/:id/reset-password` | 重置用户密码 `{newPassword}`，旧密码与已有会话失效 |
| `GET /api/admin/backups` | 备份列表 |
| `POST /api/admin/backups` | 创建备份（数据库 + 上传 + 设置；**不含推送密钥** `config/push.json`） |
| `GET /api/admin/backups/:id/download` | 下载备份文件 |
| `POST /api/admin/backups/:id/restore` | 从备份恢复（数据回到备份时点；可能返回需重启提示） |
| `GET /api/admin/audit` | 审计日志（管理员关键操作记录） |
| `POST /api/admin/announcement` | 发布/更新公告 `{announcement}`，反映到 `/api/server-info` |

`GET /api/server-info` 相应扩展字段：服务器名称、主题色、公告与注册状态
（`registrationOpen`/`inviteRequired` 由 `registrationMode` 决定）。

## 12. 测试

```bash
npm test   # node --no-warnings test/smoke.mjs
```

起临时端口 + 临时数据目录跑冒烟测试（邀请码/开放/关闭/自动生成/config 关闭
五场景），测完自动清理。管理面板另有独立冒烟测试：
`node test/admin-smoke.mjs`（首个用户管理员、权限 403、设置、禁用/启用、
重置密码、最后管理员保护、备份恢复、审计、公告）。

---

# 第二部分：客户端用户指南

服务器主会给你两样东西：**服务器地址**和**邀请码**。

## 网页端（不用装任何东西）

1. 手机/电脑浏览器打开服务器地址，例如 `http://<服务器局域网IP>:3000`
   （和服务器在同一 Wi-Fi/局域网时用局域网地址；服务器主另有说明时按说明来）。
2. 第一次用点「注册」：填用户名（英文/数字）、昵称、密码（至少 8 位），
   邀请码填服务器主给的那个，提交后自动登录。
3. 之后直接登录即可。聊天、发图片/视频/语音都在网页里。
4. 注意：关掉网页就没有新消息通知；要通知请保持页面打开并在
   「设置 → 桌面通知」里开启（局域网 HTTP 地址可能被浏览器限制，
   本机 `localhost` 地址可用）。

## 原生客户端

1. 在客户端的「服务器地址」里填服务器主给的地址，
   形如 `http://<服务器局域网IP>:3000`（带 `http://` 和端口，不要带路径）。
2. 注册时同样需要邀请码；已有账号直接登录。
3. 连不上时先确认：和服务器在同一局域网（或已连上服务器主说的组网）、
   地址和端口没填错、服务器正在运行。仍不行把报错截图发给服务器主。
