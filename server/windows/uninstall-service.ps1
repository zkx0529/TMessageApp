<#
.SYNOPSIS
  停止并卸载 TMessageServer Windows 服务。
.DESCRIPTION
  只移除服务本身，默认保留数据目录 %ProgramData%\TMessage（数据库+上传文件）
  和防火墙规则。加 -RemoveData / -RemoveFirewall 才会一并删除（不可恢复，慎用）。
  需要以管理员身份运行。
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\uninstall-service.ps1
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\uninstall-service.ps1 -RemoveFirewall
#>
[CmdletBinding()]
param(
  [switch]$RemoveData,
  [switch]$RemoveFirewall,
  [string]$NssmPath = ""
)

$ErrorActionPreference = "Stop"
$ServiceName = "TMessageServer"
$DataDir = Join-Path $env:ProgramData "TMessage"

$principal = New-Object Security.Principal.WindowsPrincipal(
  [Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  Write-Host "[错误] 请以管理员身份运行 PowerShell 后重试。" -ForegroundColor Red
  exit 1
}

if (-not $NssmPath) {
  foreach ($candidate in @(
      (Join-Path $PSScriptRoot "nssm.exe"),
      (Join-Path (Split-Path -Parent $PSScriptRoot) "nssm.exe"))) {
    if (Test-Path $candidate) { $NssmPath = $candidate; break }
  }
}
if (-not $NssmPath) {
  $nssmCmd = Get-Command nssm -ErrorAction SilentlyContinue
  if ($nssmCmd) { $NssmPath = $nssmCmd.Source }
}

$svc = Get-Service -Name $ServiceName -ErrorAction SilentlyContinue
if (-not $svc) {
  Write-Host "服务 $ServiceName 不存在，无需卸载。"
} else {
  if ($NssmPath -and (Test-Path $NssmPath)) {
    & $NssmPath stop $ServiceName 2>$null | Out-Null
    Start-Sleep -Seconds 2
    & $NssmPath remove $ServiceName confirm | Out-Null
  } else {
    # 没有 NSSM 时退回系统命令删除服务
    Stop-Service -Name $ServiceName -Force -ErrorAction SilentlyContinue
    & sc.exe delete $ServiceName | Out-Null
  }
  Write-Host "服务 $ServiceName 已停止并卸载。"
}

if ($RemoveFirewall) {
  Get-NetFirewallRule -DisplayName "TMessage Server (TCP *)" -ErrorAction SilentlyContinue |
    Remove-NetFirewallRule
  Write-Host "防火墙放行规则已删除。"
} else {
  Write-Host "防火墙规则保留（加 -RemoveFirewall 一并删除）。"
}

if ($RemoveData) {
  if (Test-Path $DataDir) {
    Remove-Item -Recurse -Force $DataDir
    Write-Host "数据目录已删除: $DataDir（数据库与上传文件不可恢复）"
  }
} else {
  Write-Host "数据保留在: $DataDir（重装服务可继续使用；彻底删除加 -RemoveData）"
}
