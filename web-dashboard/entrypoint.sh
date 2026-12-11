#!/usr/bin/env bash
set -euo pipefail

export DISPLAY=:101
mkdir -m 1777 -p /tmp/.X11-unix
Xvfb "$DISPLAY" -screen 0 1600x1000x24 -nolisten tcp &
xvfb=$!
for ((i=0; i<40; i++)); do
  [[ -S /tmp/.X11-unix/X101 ]] && break
  kill -0 "$xvfb"
  sleep .1
done
[[ -S /tmp/.X11-unix/X101 ]]

/opt/Muse4AI/muse4ai --password-store=basic &
app=$!
web=
stop() {
  trap '' TERM INT
  if [[ -n $web ]]; then kill "$web" 2>/dev/null || true; fi
  if kill -0 "$app" 2>/dev/null; then
    kill -TERM "$app" 2>/dev/null || true
    wait "$app" || true
  fi
  kill "$xvfb" 2>/dev/null || true
  wait "$xvfb" 2>/dev/null || true
}
trap stop EXIT
trap 'exit 0' TERM INT

socket_dir="$XDG_RUNTIME_DIR/muse4ai-dashboard"
for ((i=0; i<120; i++)); do
  if [[ -S $socket_dir/accounts.sock ]]; then
    if python3 -c 'import socket, sys; s=socket.socket(socket.AF_UNIX); s.connect(sys.argv[1]); s.close()' "$socket_dir/accounts.sock" 2>/dev/null; then break; fi
  fi
  kill -0 "$app"
  sleep .25
done
[[ -S $socket_dir/accounts.sock ]]
python3 /opt/web-dashboard/server.py "$socket_dir/ingress.sock" "$MUSE_DASH_OWNER" "$MUSE_DASH_ORIGIN" &
web=$!
wait -n "$app" "$web" "$xvfb"
