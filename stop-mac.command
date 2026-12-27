#!/bin/bash
# ═══════════════════════════════════════════════
#  PX-04_WORLD · 让呼吸之芯停下（macOS / Linux）
#  双击本文件即可。只停这颗心，不动别的进程。
# ═══════════════════════════════════════════════

PORT=7788
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$DIR" 2>/dev/null
PIDFILE="$DIR/.px04.pid"

FOUND=""

# 1) 优先用启动时记下的 PID，并核对它确实是本目录的 run.js
if [ -f "$PIDFILE" ]; then
  P=$(cat "$PIDFILE" 2>/dev/null | tr -d '[:space:]')
  if [ -n "$P" ] && kill -0 "$P" 2>/dev/null; then
    CMDLINE=$(ps -p "$P" -o command= 2>/dev/null)
    case "$CMDLINE" in
      *run.js*) FOUND="$P" ;;
    esac
  fi
fi

# 2) 没有记下的 PID，就找监听这个端口、且命令含 run.js 的进程
if [ -z "$FOUND" ] && command -v lsof >/dev/null 2>&1; then
  for p in $(lsof -nP -iTCP:$PORT -sTCP:LISTEN -t 2>/dev/null); do
    CMDLINE=$(ps -p "$p" -o command= 2>/dev/null)
    case "$CMDLINE" in
      *run.js*) FOUND="$p"; break ;;
    esac
  done
fi

if [ -z "$FOUND" ]; then
  echo "现在没有在跳（端口 $PORT 没有本工程的心在监听）。"
  rm -f "$PIDFILE"
else
  echo "正在让它停下……（PID: $FOUND）"
  kill "$FOUND" 2>/dev/null
  for i in 1 2 3 4 5 6; do
    kill -0 "$FOUND" 2>/dev/null || break
    sleep 0.5
  done
  if kill -0 "$FOUND" 2>/dev/null; then
    echo "它没停，再等一下……"
    kill -9 "$FOUND" 2>/dev/null
  fi
  rm -f "$PIDFILE"
  echo "已停止。心里记下的东西保存在 $DIR/.state 里，下次起来接着用。"
fi

echo
echo "（本窗口 8 秒后自动关闭）"
sleep 8
