# TMessage 客户端（Flutter 原生）

真原生客户端（非 WebView 套壳），中文界面。目标平台：**安卓 APK + Windows EXE**。
iOS 已取消（`ios/` 目录保留但不构建、不维护）。

- 安卓包名 / namespace：`com.kai.tmessage`（华为 Push Kit 申请用，勿改）
- Windows 产物名：`TMessage.exe`
- 视觉沿用网页版：绿 `#07C160`、自己气泡 `#95EC69`、圆角方形头像

## 功能

- 首次打开输入服务器地址（自动补 `http://`、去尾斜杠，支持 IP:端口 / 域名 / 路径前缀），
  请求 `/api/server-info` 验证，失败区分：连不上 / 超时 / 不是 TMessage 服务器 / 版本不兼容。
- 登录 / 注册（`inviteRequired` 时显示邀请码框，`registrationOpen=false` 时隐藏注册入口）。
- 服务器地址簿：可保存多台服务器（名称+地址），设置/登录页可添加/删除/切换，当前服务器有标识；
  token 按服务器地址隔离存 flutter_secure_storage（key 带地址标识），切换不串账号，
  切回已登录服务器且 token 有效时直达主界面。地址存 SharedPreferences，下次打开直达主界面，
  token 失效回登录页，启动连不上服务器有重试页。
- 会话列表（未读数、最后消息预览、在线点、搜索）、联系人（全部用户、在线状态、搜索）。
- 单聊：文本、图片、视频、语音（安卓按住说话上滑取消 / Windows 点击录音）、
  表情面板、引用回复、长按（Windows 右键）复制/引用/撤回/删除、历史消息上拉加载、
  打字状态、在线/最后活跃、图片全屏缩放预览、视频播放。
- 媒体（头像/图片/视频/语音）全部带 `Authorization` 头加载。
- SSE 长连接 `/api/events`，断线指数退避重连（1→2→4…30s），重连后刷新会话列表与当前会话增量。
- 本地通知：只显示「昵称 + 发来一条新消息」，设置里开预览才显示正文；正在看的会话不弹。
- 设置：改昵称/签名/头像、改密码、通知开关与预览开关、切换/清除当前服务器、退出登录、推送状态。
- 导航适配：窄屏底部导航（会话/联系人/设置）；宽屏（≥900px，Windows）左侧深色导航栏 +
  会话列表 + 右侧聊天双栏。

## 构建

环境：Flutter stable（开发时 3.50.4 / Dart 3.14.4），JDK 17+（开发时 Temurin 21）。
注意代码用了 `package:material_ui`（Flutter 3.47+ 把 material 拆出的新包），
请用较新的 Flutter stable 构建，不要用旧版。

```bash
flutter pub get
flutter analyze        # 应零问题
flutter test
```

### 安卓 APK（release 签名）

```bash
flutter build apk --release
# 产物：build/app/outputs/flutter-apk/app-release.apk
# 分架构减小体积（可选）：
flutter build apk --release --split-per-abi
```

签名：`android/app/tmessage-release.keystore` + `android/key.properties`
（两者都已 `.gitignore`，**不要提交、不要外传，务必另行备份**；
`build.gradle.kts` 读取 key.properties，release 绝不用 debug 签名）。
华为 AGC 里填的 SHA-256 指纹就是这把钥匙的指纹，换钥匙 = 推送与覆盖安装全部失效。

compileSdk 固定 37（flutter_local_notifications 23 要求），targetSdk 跟随 Flutter 默认（36），
minSdk 跟随 Flutter 默认（24）。`usesCleartextTraffic=true` 是为局域网 http 服务器放行，
公网部署应上 https 并收紧。

### Windows EXE（在 Windows 电脑上构建）

前置：Flutter stable、Visual Studio 2022（「使用 C++ 的桌面开发」工作负载）。

```powershell
flutter pub get
flutter build windows --release
# 产物目录：build\windows\x64\runner\Release\
# 整个 Release 文件夹一起分发（TMessage.exe + dll + data\），不能只拷 exe
```

## 推送（华为 Push Kit）

已集成，安卓专用，Windows 不触碰华为代码（`AppState` 按平台选实现）：

- AGC 项目 TMessage，包名 `com.kai.tmessage`，APP ID 120469593，推送开关已开。
- `android/app/agconnect-services.json` 由 AGC 下载放入（已 `.gitignore`，勿提交）。
- Gradle：`settings.gradle.kts` 与根 `build.gradle.kts` 加华为 maven 仓库
  `https://developer.huawei.com/repo/`，根工程 buildscript classpath
  `com.huawei.agconnect:agcp:1.9.6.301`，app 级 `apply(plugin = "com.huawei.agconnect")`
  （AGC 插件无 plugin marker 构件，不能写进 `plugins {}` 块）。
- 插件 `huawei_push 6.15.0+301`；Manifest 已加 `push_kit_auto_init_enabled`、
  后台透传广播接收器、HMS 服务 queries（插件自身 manifest 带来消息服务）。
- 登录后申请 token 并上报 `POST /api/devices {platform:"android", pushToken, deviceName}`，
  token 刷新自动重新上报。无 HMS Core / 申请失败时降级本地通知 + 本地 deviceId 占位注册，
  设置页「离线推送」一行显示当前状态，不崩溃。
- 前台透传消息：SSE 在线时不重复弹（长连接已提醒），SSE 断开时走本地通知逻辑；
  后台/被杀时透传消息由顶层回调唤起并弹本地通知；通知类消息由 HMS 系统托盘展示，
  点击后按 payload 的 `peerId` 跳转会话。
- **服务端发送约定**：payload 字段 `title`（或 `nickname`）、`body`（或 `preview`/`content`）、
  `peerId`（或 `senderId`）。通知正文预览仍受客户端设置开关控制（透传消息时生效；
  通知类消息正文由服务端决定，服务端应默认只发「发来一条新消息」类文案）。

未接通 / 待办：

- FCM 未接（非华为安卓机靠本地通知），如需再加实现，抽象层在 `lib/push/`。
- 华为推送的实际到达率、透传消息在各机型杀后台策略下的表现，需真机验证（尚未装机测试）。

## 插件清单（pubspec.lock 实际解析版本）

| 插件 | 版本 | 用途 |
|---|---|---|
| http | 1.7.0 | REST + SSE 长连接 + 二进制上传 |
| shared_preferences | 2.5.6 | 服务器地址、通知设置、deviceId |
| flutter_secure_storage | 11.2.0 | token 安全存储 |
| image_picker | 1.2.4 | 相册/相机选图、选视频 |
| file_picker | 13.6.3 | 文件选择（图片/视频/语音） |
| record | 7.2.0 | 语音录制（安卓 AAC m4a / Windows wav） |
| audioplayers | 6.8.1 | 语音播放（UrlSource 不支持请求头，先带头下载到缓存再播） |
| media_kit / media_kit_video / media_kit_libs_video | 1.2.6 / 2.0.1 / 1.0.7 | 视频播放（libmpv，安卓+Windows 统一，`Media(httpHeaders:)` 带 Authorization） |
| flutter_local_notifications | 23.2.0 | 本地通知（安卓+Windows 统一，23 起含 Windows 实现，不再需要 local_notifier） |
| path_provider | 2.1.7 | 临时目录（录音/语音缓存） |
| permission_handler | 13.1.1 | 麦克风权限 |
| huawei_push | 6.15.0+301 | 华为 Push Kit（仅安卓运行时初始化） |

视频方案说明：官方 `video_player` 不支持 Windows，`video_player_win` 社区版陈旧，
故选 media_kit 一套 API 覆盖安卓+Windows；代价是 APK 体积增大（libmpv 原生库）。

## 代码结构

```
lib/
  main.dart                 入口 + 启动状态机（地址页/登录/离线重试/主界面）
  app_theme.dart            主题（网页版配色）
  api/api_client.dart       REST 客户端、服务器地址容错与验证、上传
  models/models.dart        ServerInfo/User/Message 等模型
  services/
    app_state.dart          全局状态（ChangeNotifier）、SSE 事件分发、通知抑制
    sse_service.dart        SSE 长连接 + 指数退避重连
    notification_service.dart 本地通知（安卓/Windows）
    voice_player.dart       语音播放单例（带头下载缓存）
  push/
    push_service.dart       推送抽象层 + 本地占位实现
    huawei_push_service.dart 华为 Push Kit 实现 + 后台透传回调
  pages/                    server_setup / auth / home（自适应壳）/ conversations /
                            contacts / chat / settings / media_viewer
  widgets/                  头像、消息气泡、通用组件与时间格式化
```

## 已知限制

- 尚未真机/真 Windows 机器运行验证：录音、通知权限、华为推送到达、Windows 录音与通知
  都需要在目标设备上实测一遍。
- 通用文件（非图片/视频/语音）消息不在 API 契约内，文件选择器已限制为媒体类型。
- 视频气泡无缩略图（占位图 + 时长），点击进播放页；未做内嵌播放。
- 语音时长以录制计时为准；从文件发送的音频时长未知，气泡按 1 秒显示。
- 通知点击跳转：本地通知与华为通知均按 peerId 跳转；App 冷启动由通知拉起时
  先走启动恢复流程，登录态有效才直达会话。
- 明文 http 放行（安卓 cleartext）是为局域网自建服务器；公网请用 https。

### 安卓构建注意事项（实测踩坑，勿删相关配置）

- 华为 agcp 插件传递依赖旧 AGP 4.0.1，`android/build.gradle.kts` 里已 exclude，
  否则遮蔽 AGP 9.x 导致 `android {}` 脚本编译失败。
- agcp apply 时要从 `android/gradle/libs.versions.toml` 读 AGP 版本，
  该文件必须存在且 `agp` 版本与 settings.gradle.kts 一致。
- `android/app/proguard-rules.pro` 有华为 HMS 的 dontwarn/keep 规则，
  删掉会导致 R8 minifyRelease 失败。
- keystore 是 PKCS12 格式，`key.properties` 里 keyPassword 必须与 storePassword 相同。
