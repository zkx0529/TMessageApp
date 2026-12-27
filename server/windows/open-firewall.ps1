<#
.SYNOPSIS
  为 TMessage 服务端添加 Windows 防火墙入站放行规则（局域网访问需要）。
.DESCRIPTION
  创建入站规则 "TMessage Server (TCP <端口>)"，允许 TCP 指定端口入站。
  默认只对「专用」网络配置文件放行（家里/办公室局域网），更安全；
  如需对公用网络也放行，加 -Profile Any（不推荐在公共 Wi-Fi 下使用）。
  需要以管理员身份运行（脚本会自检并给出提示）。
.PARAMETER Port
  监听端口，默认 3000（与服务端 PORT 一致）。
.PARAMETER Profile
  防火墙配置文件：Private（默认）/ Public / Domain / Any。
.PARAMETER Force
  规则已存在时删除后按新参数重建（改端口/配置文件时用）。
.PARAMETER Remove
  删除该端口的放行规则（而不是添加）。
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\open-firewall.ps1
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\open-firewall.ps1 -Port 8080
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\open-firewall.ps1 -Remove
#>
[CmdletBinding()]
param(
  [int]$Port = 3000,
  [ValidateSet("Private", "Public", "Domain", "Any")]
  [string]$Profile = "Private",
  [switch]$Force,
  [switch]$Remove
)

$ErrorActionPreference = "Stop"
$RuleName = "TMessage Server (TCP $Port)"

# ---- 管理员检查 ----
$principal = New-Object Security.Principal.WindowsPrincipal(
  [Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  Write-Host "[错误] 添加/删除防火墙规则需要管理员权限。" -ForegroundColor Red
  Write-Host "       请右键 PowerShell -> 以管理员身份运行，再执行本脚本："
  Write-Host "       powershell -ExecutionPolicy Bypass -File .\open-firewall.ps1 -Port $Port"
  exit 1
}

$existing = Get-NetFirewallRule -DisplayName $RuleName -ErrorAction SilentlyContinue

if ($Remove) {
  if ($existing) {
    $existing | Remove-NetFirewallRule
    Write-Host "防火墙：已删除入站放行规则 $RuleName"
  } else {
    Write-Host "防火墙：规则 $RuleName 不存在，无需删除。"
  }
  exit 0
}

if ($existing -and -not $Force) {
  Write-Host "防火墙：规则已存在 $RuleName（如需按新参数重建，加 -Force）"
  exit 0
}
if ($existing -and $Force) {
  $existing | Remove-NetFirewallRule
  Write-Host "防火墙：已删除旧规则，正在重建..."
}

New-NetFirewallRule -DisplayName $RuleName -Direction Inbound `
  -Protocol TCP -LocalPort $Port -Action Allow -Profile $Profile | Out-Null
Write-Host "防火墙：已添加入站放行规则 $RuleName（配置文件：$Profile）"
Write-Host "局域网设备现在可以访问 http://<本机局域网IP>:$Port"
Write-Host "删除规则：powershell -ExecutionPolicy Bypass -File .\open-firewall.ps1 -Port $Port -Remove"
