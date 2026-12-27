# TMessage 开发与构建

项目根目录含 `server\`、`client\`、`docs\`、`releases\`。
服务端细节见 `server/README-server.md`，客户端细节见 `client/README.md`，本文只讲工具链与构建。

## 1. 工具链位置

| 工具 | 位置 / 说明 |
|---|---|
| Flutter | `E:\dev\flutter`（stable；开发时 3.50.4 / Dart 3.14.4）。代码用了 `package:material_ui`（Flutter 3.47+ 拆出的新包），**不要用旧版 Flutter 构建** |
| Android SDK | `E:\dev\android-sdk`（compileSdk 固定 37，targetSdk 跟随 Flutter 默认） |
| Visual Studio BuildTools | 构建 Windows EXE 用，需「使用 C++ 的桌面开发」工作负载 |
| JDK | 17+（开发时 Temurin 21） |
| Node.js | 服务端运行/测试用，≥ 22.5（内置 `node:sqlite`）；分发包自带运行时，用户侧免装 |

构建前确认 `flutter` 在 PATH 中（或用 `E:\dev\flutter\bin\flutter.bat` 全路径），
`flutter doctor` 无关键报错。

## 2. 构建命令

先做常规检查（在 `client\` 目录）：

```powershell
flutter pub get
flutter analyze        # 应零问题
flutter test
```

### 安卓 APK（release 签名）

```powershell
cd client
flutter build apk --release
# 产物：build\app\outputs\flutter-apk\app-release.apk
# 分架构减小体积（可选）：
flutter build apk --release --split-per-abi
```

包名 `com.kai.tmessage`（华为 Push Kit 申请用，勿改）。

### Windows EXE

```powershell
cd client
flutter pub get
flutter build windows --release
# 产物目录：build\windows\x64\runner\Release\
# 整个 Release 文件夹一起分发（TMessage.exe + dll + data\），不能只拷 exe
```

### 服务端打包（Windows 一键包）

产物：`releases\TMessage-Server-v<版本>-windows.zip`。打包内容为 `server\` 源码
（`server.js`、`lib\`、`public\`、`windows\`、`start.bat`、`start.sh`、`package.json`、
`README-server.md`）+ 自带 Node 运行时 `runtime\node.exe` + 空模板 `config\push.example.json`。

打包前检查（缺一不可）：

- [ ] **不带** `config\push.json`（含 Client Secret，只带 `push.example.json` 空模板）
- [ ] **不带** `data\`、`uploads\`（含邀请码、数据库、用户文件）
- [ ] 版本号与 `server\package.json` 一致，zip 文件名同步更新
- [ ] 解压到干净目录实测：双击 `start.bat` 能启动、自动生成邀请码、浏览器能注册登录

服务端测试：`cd server && npm test`（临时端口 + 临时数据目录跑冒烟测试，测完自动清理）。

## 3. 签名 keystore（务必备份）

- 位置：`client\android\app\tmessage-release.keystore`
- 密码等配置：`client\android\key.properties`（`build.gradle.kts` 读取，release 绝不用 debug 签名）
- 两者都已 `.gitignore`，**不要提交 GitHub、不要外传**；密码不在本文档记录。

> ⚠️ **备份警告**：keystore + key.properties 必须另行备份（如加密压缩存网盘/U 盘）。
> 华为 AGC 里填的 SHA-256 指纹就是这把钥匙的指纹——**丢了或换钥匙 =
> 华为推送失效 + 新版 APK 无法覆盖安装旧版（用户只能卸载重装、丢本地数据）**，且不可恢复。

## 4. agconnect-services.json（华为推送）

- 位置：`client\android\app\agconnect-services.json`，由华为 AppGallery Connect
  项目 TMessage（包名 `com.kai.tmessage`）下载放入，推送开关已开。
- 已 `.gitignore`，**不提交 GitHub**；换电脑构建时需从 AGC 重新下载放入该位置，
  缺失会导致安卓构建/推送初始化失败。
- 服务端侧的推送凭据是另一回事：服务器主在 `server\config\push.json` 填自己的
  Client ID/Secret，见[服务器主指南](服务器主指南.md)第 5 节。两者不要混淆、都不要外传。
