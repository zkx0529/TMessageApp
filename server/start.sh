#!/usr/bin/env bash
# TMessage 一键启动脚本（macOS / Linux）
cd "$(dirname "$0")" || exit 1

echo ""
echo "  ============================================"
echo "   TMessage - starting..."
echo "  ============================================"
echo ""

if ! command -v node >/dev/null 2>&1; then
  echo "  [ERROR] 未检测到 Node.js，请先安装 Node.js 22.5 或更高版本：https://nodejs.org/en/download"
  exit 1
fi

if ! node -e "const p=process.versions.node.split('.').map(Number);process.exit(p[0]>22||(p[0]===22&&p[1]>=5)?0:1)"; then
  echo "  [ERROR] Node.js 版本太旧（当前 $(node --version)），需要 22.5 或更高版本：https://nodejs.org/en/download"
  exit 1
fi

# 邀请码：不设置时首次启动自动生成并打印、保存到 data/config.json
# TM_INVITE_CODE=off 表示开放注册无邀请码；TM_OPEN=0 不自动打开浏览器
TM_OPEN="${TM_OPEN:-1}" exec node --no-warnings server.js
