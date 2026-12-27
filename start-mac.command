#!/bin/bash
# ═══════════════════════════════════════════════
#  PX-04_WORLD · 启动呼吸之芯（macOS / Linux）
#  双击本文件：心在后台活起来，浏览器自动打开观测窗
#  这个终端窗口可以直接关掉，心照跳
# ═══════════════════════════════════════════════

PORT=7788
# 以脚本自身所在目录为工程根，搬到哪都能跑
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$DIR" || { echo "找不到工程目录：$DIR"; echo; echo "按回车关闭"; read -r; exit 1; }

if ! command -v node >/dev/null 2>&1; then
  echo "没找到 Node.js。"
  echo "请先安装 Node.js 18 或更高版本：https://nodejs.org/"
  echo
  echo "按回车关闭"; read -r; exit 1
fi

NODE_MAJOR=$(node -p "process.versions.node.split('.')[0]" 2>/dev/null)
if [ "${NODE_MAJOR:-0}" -lt 18 ] 2>/dev/null; then
  echo "当前 Node.js 版本是 $(node -v)，建议 18 或更高。仍然尝试启动……"
  echo
fi

# 端口是否已有人监听（用 node 探测，不依赖 lsof）
port_in_use() {
  node -e "
    var s=require('net').connect($PORT,'127.0.0.1');
    s.on('connect',function(){s.destroy();process.exit(0);});
    s.on('error',function(){process.exit(1);});
    setTimeout(function(){process.exit(1);},800);
  " >/dev/null 2>&1
}

if port_in_use; then
  echo "呼吸之芯已经在跳了（端口 $PORT），直接给你打开观测窗。"
else
  echo "正在唤醒呼吸之芯……"
  nohup node run.js --serve=$PORT >> "$DIR/run.log" 2>&1 &
  HEART_PID=$!
  echo "$HEART_PID" > "$DIR/.px04.pid"
  disown 2>/dev/null
  sleep 2
  if port_in_use; then
    echo "已启动（PID $HEART_PID）。它跑在后台，这个窗口关掉不影响。"
  else
    echo "启动失败。看看 $DIR/run.log 里写了什么。"
    tail -n 15 "$DIR/run.log" 2>/dev/null
    echo; echo "按回车关闭"; read -r; exit 1
  fi
fi

URL="http://127.0.0.1:$PORT"
if command -v open >/dev/null 2>&1; then
  open "$URL"
elif command -v xdg-open >/dev/null 2>&1; then
  xdg-open "$URL"
else
  echo "请手动在浏览器打开：$URL"
fi

echo
echo "观测窗：$URL"
echo "让心停下来：双击 stop-mac.command"
echo
echo "（本窗口 15 秒后自动关闭）"
sleep 15
