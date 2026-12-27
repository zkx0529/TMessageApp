# TMessage

可分发的自建聊天软件：任何人都能在自己的电脑上跑一个 TMessage 服务器，
朋友连你的服务器聊天。账号、消息、图片全部存在服务器主自己的机器上，
不依赖任何人的电脑、账号或 IP。iOS 已取消，不构建、不维护。

## 三端形态

| 形态 | 技术 | 说明 |
|---|---|---|
| 服务端 | Node.js ≥ 22.5（内置 `http` + `node:sqlite`，零第三方依赖） | Windows 一键包解压双击 `start.bat`（自带 Node 运行时）；macOS/Linux 用源码 `./start.sh`。首次运行自动生成邀请码 |
| 网页端 | 服务端内置 `public/` | 浏览器输入服务器 `IP:端口` 即用，注册/登录/聊天/图片/视频/语音全在网页里，无需安装 |
| 客户端 | Flutter 真原生（非 WebView 套壳） | 安卓 APK（包名 `com.kai.tmessage`，release 签名，华为 Push Kit 已集成）+ Windows EXE；多服务器地址簿切换 |
| 管理面板 | 服务端内置网页（`/admin`） | 首个注册用户自动管理员；仪表盘、用户管理（禁用/重置密码）、群管理（禁用/解散）、扫码加入二维码、个性化设置、备份/恢复、审计日志、公告；不看私聊/群聊正文，见[服务器主指南](docs/server-guide.md)第 8 节 |

推送：安卓走华为 Push Kit（服务端 `config/push.json` 填服务器主自己的
Client ID/Secret，未配置时本地通知兜底）；Windows/网页为本地通知（页面/App 开着才有）。

## 功能

- **单聊 + 群聊**：文本、图片、视频、语音、引用回复、撤回、打字状态；
  群聊可建群拉人、@提及成员，群主可踢人/转让群主，非成员与被踢者看不到群消息
- **已读回执**：单聊显示对方已读时间，群聊显示每条消息的已读人数
- **全局搜索**：跨会话搜关键词（只搜自己参与的单聊/群聊），可按类型筛选（如只看图片）
- **扫码加入**：管理面板生成加入二维码，朋友扫码自动填服务器地址+邀请码，
  不用手输；二维码等同邀请码，不要公开
- **邀请码注册 / 多服务器切换 / 公告 / 主题色**：注册可开放、邀请码或关闭；
  客户端可保存多台服务器切换，账号状态互不串扰

## 目录结构

```
TMessageApp/
├── server/     服务端源码（server.js、public/ 网页端、windows/ 防火墙与服务脚本）
├── client/     Flutter 客户端源码（安卓 + Windows）
├── docs/       使用与开发文档（见下）
└── releases/   分发产物（服务端 Windows 一键包等）
```


## 快速开始

### 服务器主（三步）

1. 解压 `releases/TMessage-Server-v2.0.0-windows.zip` 到任意目录（如 `D:\TMessage-Server`）。
2. 双击 `start.bat`，启动时按提示选 Y 添加防火墙规则；控制台会打印局域网地址和**自动生成的邀请码**。
3. 把「局域网地址 + 邀请码」私下发给朋友，或让朋友扫管理面板里的加入二维码。关掉控制台窗口即停服；长期运行见[服务器主指南](docs/server-guide.md)装 Windows 服务。

### 客户端用户（三步）

1. 安装安卓 APK 或解压运行 Windows 版 `TMessage.exe`（整个文件夹一起，不要只拷 exe）。
2. 扫服务器主给的加入二维码（自动填地址+邀请码），或首次打开手动填地址（如 `192.168.1.10:3000`，可不带 `http://`）。
3. 点注册：用户名、昵称、密码（≥8 位）+ 邀请码（扫码已自动填），提交后自动登录。详见[客户端使用指南](docs/client-guide.md)。

### 网页端

浏览器打开 `http://<服务器局域网IP>:3000`，注册（需邀请码）或登录即可聊天，
不用装任何东西。注意关掉页面就没有新消息通知。

## 产物清单

| 产物 | 位置 | 说明 |
|---|---|---|
| 服务端 Windows 一键包 | `releases/TMessage-Server-v2.0.0-windows.zip` | 解压 `start.bat` 启动，自带 Node 运行时；不含任何人的推送 Secret 与数据 |
| 安卓 APK | 构建产物 `client/build/app/outputs/flutter-apk/app-release.apk` | release 签名，包名 `com.kai.tmessage` |
| Windows EXE | 构建产物 `client/build/windows/x64/runner/Release/` | 整个 Release 文件夹分发（exe + dll + `data\`） |

构建方法见[开发与构建](docs/development.md)。

## 文档

- [docs/server-guide.md](docs/server-guide.md) — 安装、防火墙、邀请码/扫码加入、备份、推送配置、局域网外访问、Windows 服务、管理面板、群聊与已读/搜索
- [docs/client-guide.md](docs/client-guide.md) — 填地址/扫码加入、多服务器切换、建群、全局搜索、已读回执、通知、APK/EXE 安装
- [docs/development.md](docs/development.md) — 工具链、构建命令、签名与密钥文件
- `server/README-server.md` — 服务端细节（环境变量、API、安全配额）
- `client/README.md` — 客户端细节（功能、插件、推送集成）

## 已知限制

- 默认只在同一局域网可用；局域网外访问需 Tailscale 组网或 HTTPS 反代，
  **不要把明文 HTTP 直接暴露公网**（密码与聊天内容可被窃听）。
- 网页端关掉页面无通知（局域网 HTTP 做不了 Web Push）；手机离线通知依赖华为推送，
  且需服务器主自己配置凭据，非华为安卓机靠本地通知（FCM 未接）。
- 通用文件（非图片/视频/语音）消息不支持；单文件上传上限 80MB。
- 华为推送到达率、录音、通知权限等需在真机上实测验证。
