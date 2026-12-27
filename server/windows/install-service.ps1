<#
.SYNOPSIS
  把 TMessage 服务端安装为 Windows 服务（服务名 TMessageServer），开机自启。
.DESCRIPTION
  使用 NSSM (https://nssm.cc) 把 node server.js 包装成 Windows 服务：
    - 数据目录固定为 %ProgramData%\TMessage（数据库 tmessage.db + uploads\），
      与程序目录分离，升级/移动程序不丢数据。
    - 日志写到 %ProgramData%\TMessage\logs\（自动轮转）。
    - 可选：添加 Windows 防火墙入站放行规则（-OpenFirewall）。
  需要以管理员身份运行（脚本会自检并给出提示）。
.PARAMETER Port
  监听端口，默认 3000。
.PARAMETER InviteCode
  注册邀请码。不设则首次启动自动生成随机邀请码，保存到
  %ProgramData%\TMessage\config.json 并写进服务日志（logs\tmessage.log）。
.PARAMETER Registration
  open（默认）或 closed（关闭注册）。
.PARAMETER OpenFirewall
  开关：添加防火墙入站规则放行该端口（局域网/公网访问需要）。
.PARAMETER NssmPath
  nssm.exe 路径；默认依次找脚本目录、程序目录、PATH。
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\install-service.ps1 -InviteCode "自设邀请码" -OpenFirewall
.NOTES
  没有 nssm.exe 时：winget install NSSM.NSSM
  或到 https://nssm.cc/download 下载，把 win64\nssm.exe 放到本目录。
  Node.js 需 >= 22.5：winget install OpenJS.NodeJS.LTS
#>
[CmdletBinding()]
param(
  [int]$Port = 3000,
  [string]$InviteCode = "",
  [ValidateSet("open", "closed")]
  [string]$Registration = "open",
  [switch]$OpenFirewall,
  [string]$NssmPath = ""
)

$ErrorActionPreference = "Stop"
$ServiceName = "TMessageServer"
$ServerDir = Split-Path -Parent $PSScriptRoot          # server\ 目录
$DataDir = Join-Path $env:ProgramData "TMessage"
$LogDir = Join-Path $DataDir "logs"

# ---- 管理员检查 ----
$principal = New-Object Security.Principal.WindowsPrincipal(
  [Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  Write-Host "[错误] 请以管理员身份运行 PowerShell 后重试（右键 PowerShell -> 以管理员身份运行）。" -ForegroundColor Red
  exit 1
}

# ---- Node 检查（优先用分发包自带的 runtime\node.exe，其次系统 PATH） ----
$bundledNode = Join-Path $ServerDir "runtime\node.exe"
if (Test-Path $bundledNode) {
  $nodeExe = $bundledNode
} else {
  $node = Get-Command node -ErrorAction SilentlyContinue
  if (-not $node) {
    Write-Host "[错误] 未找到 Node.js（包内 runtime\node.exe 也不存在）。" -ForegroundColor Red
    Write-Host "       请安装 Node.js 22.5 或更高版本："
    Write-Host "       winget install OpenJS.NodeJS.LTS"
    Write-Host "       或 https://nodejs.org/en/download 下载 LTS 安装包。"
    exit 1
  }
  $nodeExe = $node.Source
}
$nodeVersion = (& $nodeExe --version)
& $nodeExe -e "const p=process.versions.node.split('.').map(Number);process.exit(p[0]>22||(p[0]===22&&p[1]>=5)?0:1)"
if ($LASTEXITCODE -ne 0) {
  Write-Host "[错误] Node.js 版本太旧（$nodeVersion），需要 22.5 或更高版本。" -ForegroundColor Red
  Write-Host "       升级：winget install OpenJS.NodeJS.LTS 或 https://nodejs.org/en/download"
  exit 1
}
Write-Host "Node: $nodeExe ($nodeVersion)"

# ---- NSSM 检查 ----
if (-not $NssmPath) {
  foreach ($candidate in @(
      (Join-Path $PSScriptRoot "nssm.exe"),
      (Join-Path $ServerDir "nssm.exe"))) {
    if (Test-Path $candidate) { $NssmPath = $candidate; break }
  }
}
if (-not $NssmPath) {
  $nssmCmd = Get-Command nssm -ErrorAction SilentlyContinue
  if ($nssmCmd) { $NssmPath = $nssmCmd.Source }
}
if (-not $NssmPath -or -not (Test-Path $NssmPath)) {
  Write-Host "[错误] 未找到 nssm.exe（把 Node 程序包装成 Windows 服务的工具）。" -ForegroundColor Red
  Write-Host "       安装方式一（推荐）：winget install NSSM.NSSM"
  Write-Host "       安装方式二：到 https://nssm.cc/download 下载 zip，"
  Write-Host "                   把 win64\nssm.exe 复制到本目录：$PSScriptRoot"
  Write-Host "       装好后重新运行本脚本；或用 -NssmPath 指定路径。"
  exit 1
}
Write-Host "NSSM: $NssmPath"

# ---- 目录 ----
New-Item -ItemType Directory -Force -Path $DataDir, $LogDir,
  (Join-Path $DataDir "uploads") | Out-Null
Write-Host "程序目录: $ServerDir"
Write-Host "数据目录: $DataDir （数据库 tmessage.db + uploads\）"
Write-Host "日志目录: $LogDir"

# ---- 已有服务则先停并移除（便于改参数重装） ----
$existing = Get-Service -Name $ServiceName -ErrorAction SilentlyContinue
if ($existing) {
  Write-Host "检测到已有服务 $ServiceName，先停止并移除后重装（数据目录不受影响）..."
  & $NssmPath stop $ServiceName 2>$null | Out-Null
  Start-Sleep -Seconds 2
  & $NssmPath remove $ServiceName confirm | Out-Null
}

# ---- 安装服务 ----
& $NssmPath install $ServiceName $nodeExe "--no-warnings server.js" | Out-Null
& $NssmPath set $ServiceName AppDirectory $ServerDir | Out-Null
& $NssmPath set $ServiceName DisplayName "TMessage Server" | Out-Null
& $NssmPath set $ServiceName Description "TMessage 即时通讯服务端 (Node.js + SQLite)" | Out-Null
& $NssmPath set $ServiceName Start SERVICE_AUTO_START | Out-Null
# 崩溃自动重启（NSSM 默认行为，显式写明）
& $NssmPath set $ServiceName AppExit Default Restart | Out-Null
& $NssmPath set $ServiceName AppRestartDelay 3000 | Out-Null
# 日志 + 轮转（10MB）
& $NssmPath set $ServiceName AppStdout (Join-Path $LogDir "tmessage.log") | Out-Null
& $NssmPath set $ServiceName AppStderr (Join-Path $LogDir "tmessage-error.log") | Out-Null
& $NssmPath set $ServiceName AppRotateFiles 1 | Out-Null
& $NssmPath set $ServiceName AppRotateBytes 10485760 | Out-Null

# ---- 环境变量 ----
$envLines = @(
  "PORT=$Port",
  "TM_HOST=0.0.0.0",
  "TM_DATA_DIR=$DataDir",
  "TM_REGISTRATION=$Registration"
)
if ($InviteCode) {
  $envLines += "TM_INVITE_CODE=$InviteCode"
} else {
  Write-Host "邀请码：未通过 -InviteCode 指定，首次启动将自动生成随机邀请码，"
  Write-Host "        保存到 $DataDir\config.json，并打印到日志 $LogDir\tmessage.log。"
}
& $NssmPath set $ServiceName AppEnvironmentExtra ($envLines -join "`n") | Out-Null

# ---- 防火墙（可选） ----
if ($OpenFirewall) {
  $ruleName = "TMessage Server (TCP $Port)"
  if (-not (Get-NetFirewallRule -DisplayName $ruleName -ErrorAction SilentlyContinue)) {
    New-NetFirewallRule -DisplayName $ruleName -Direction Inbound `
      -Protocol TCP -LocalPort $Port -Action Allow | Out-Null
    Write-Host "防火墙：已添加入站放行规则 $ruleName"
  } else {
    Write-Host "防火墙：规则已存在 $ruleName"
  }
} else {
  Write-Host "防火墙：未修改（如需局域网访问，加 -OpenFirewall 重跑，或手动放行 TCP $Port）"
}

# ---- 启动 ----
& $NssmPath start $ServiceName | Out-Null
Start-Sleep -Seconds 2
$svc = Get-Service -Name $ServiceName
Write-Host ""
Write-Host "服务 $ServiceName 状态: $($svc.Status)"
Write-Host "本机访问: http://localhost:$Port"
Write-Host "局域网访问: http://<本机IP>:$Port"
Write-Host "邀请码: 见 $DataDir\config.json（或日志 $LogDir\tmessage.log 的启动横幅）"
Write-Host "华为推送（可选）: 把 $ServerDir\config\push.example.json 复制为 push.json 并填入凭据，见 README。"
Write-Host "卸载: powershell -ExecutionPolicy Bypass -File .\uninstall-service.ps1"
if ($svc.Status -ne "Running") {
  Write-Host "[提示] 服务未运行，请查看日志: $LogDir\tmessage-error.log" -ForegroundColor Yellow
  exit 1
}
