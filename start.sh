#!/usr/bin/env bash
# Local Waters (みんなで地元の水中世界を作ろう) — One-command launcher
#
# Single Mac (default — opens native fullscreen app or browser):
#   ./start.sh
#   ./start.sh --browser
#
# Multi-Mac synchronized tank over LAN:
#   Master Mac (e.g. vertical monitor on right):
#     ./start.sh --screen picard --audio
#   Additional Mac(s) on the same LAN:
#     ./start.sh --master <MASTER_LAN_IP> --screen scotty
#     ./start.sh --master <MASTER_LAN_IP> --screen spock

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")" && pwd)"
PORT="${AQUARIUM_PORT:-18880}"
MASTER=""
SCREEN="scotty"
AUDIO_MODE="auto"
USE_BROWSER=0
SERVER_ONLY=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    --port)        PORT="$2"; shift 2 ;;
    --master)      MASTER="$2"; shift 2 ;;
    --screen)      SCREEN="$2"; shift 2 ;;
    --audio)       AUDIO_MODE="on"; shift ;;
    --mute)        AUDIO_MODE="off"; shift ;;
    --browser)     USE_BROWSER=1; shift ;;
    --server-only) SERVER_ONLY=1; shift ;;
    -h|--help)
      sed -n '2,15p' "$0"
      exit 0
      ;;
    *) echo "Unknown option: $1" >&2; exit 1 ;;
  esac
done

# Friendly screen aliases for general users (left / center / vertical)
case "$SCREEN" in
  left)             SCREEN="spock" ;;
  center|main)      SCREEN="scotty" ;;
  right|vertical)   SCREEN="picard" ;;
esac

# Build & start local C++20 master server when --master is not given
SERVER_PID=""
if [[ -z "$MASTER" ]]; then
  if [[ ! -x "$ROOT_DIR/aquarium_server" ]] || [[ "$ROOT_DIR/src/aquarium_server.cpp" -nt "$ROOT_DIR/aquarium_server" ]]; then
    echo "[Local Waters] Building C++20 simulation engine..."
    clang++ -std=c++20 -O3 -Wall -Wextra -pthread \
      "$ROOT_DIR/src/aquarium_server.cpp" -o "$ROOT_DIR/aquarium_server"
  fi
  if ! curl -sf "http://127.0.0.1:${PORT}/api/meta" >/dev/null 2>&1; then
    echo "[Local Waters] Starting C++20 server on port ${PORT}..."
    AQUARIUM_PORT="$PORT" AQUARIUM_WEB_DIR="$ROOT_DIR/web" \
      "$ROOT_DIR/aquarium_server" >/tmp/local-waters-server.log 2>&1 &
    SERVER_PID=$!
    for _ in $(seq 1 30); do
      if curl -sf "http://127.0.0.1:${PORT}/api/meta" >/dev/null 2>&1; then
        break
      fi
      sleep 0.1
    done
  fi
  MASTER="127.0.0.1"
fi

if [[ "$SERVER_ONLY" -eq 1 ]]; then
  echo "[Local Waters] Server running at http://0.0.0.0:${PORT}"
  wait "$SERVER_PID"
  exit 0
fi

AUDIO_Q=""
if [[ "$AUDIO_MODE" == "on" ]]; then
  AUDIO_Q="&audio=1"
elif [[ "$AUDIO_MODE" == "off" ]]; then
  AUDIO_Q="&mute=1"
elif [[ "$MASTER" == "127.0.0.1" ]]; then
  AUDIO_Q="&audio=1"
fi

URL="http://${MASTER}:${PORT}/?screen=${SCREEN}${AUDIO_Q}"
echo "[Local Waters] Opening ${URL}"

if [[ "$USE_BROWSER" -eq 1 ]] || [[ "$(uname -s)" != "Darwin" ]]; then
  if command -v open >/dev/null 2>&1; then
    open "$URL"
  elif command -v xdg-open >/dev/null 2>&1; then
    xdg-open "$URL"
  else
    echo "Open in your browser: $URL"
  fi
  if [[ -n "$SERVER_PID" ]]; then
    echo "[Local Waters] Press Ctrl+C to stop the local server."
    trap 'kill "$SERVER_PID" 2>/dev/null || true' EXIT INT TERM
    wait "$SERVER_PID"
  fi
  exit 0
fi

# Build & launch native borderless macOS WKWebView app
APP="$ROOT_DIR/LocalWaters.app"
if [[ ! -x "$APP/Contents/MacOS/LocalWaters" ]] || [[ "$ROOT_DIR/macos/AquariumApp.swift" -nt "$APP/Contents/MacOS/LocalWaters" ]]; then
  echo "[Local Waters] Building macOS fullscreen viewer..."
  mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
  cat > "$APP/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleExecutable</key>
  <string>LocalWaters</string>
  <key>CFBundleIdentifier</key>
  <string>org.localwaters.app</string>
  <key>CFBundleName</key>
  <string>Local Waters</string>
  <key>CFBundleDisplayName</key>
  <string>Local Waters</string>
  <key>CFBundleVersion</key>
  <string>1.0.0</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>NSHighResolutionCapable</key>
  <true/>
  <key>NSAppTransportSecurity</key>
  <dict>
    <key>NSAllowsArbitraryLoads</key>
    <true/>
  </dict>
</dict>
</plist>
PLIST
  swiftc -O "$ROOT_DIR/macos/AquariumApp.swift" \
    -framework AppKit -framework WebKit \
    -o "$APP/Contents/MacOS/LocalWaters"
fi

"$APP/Contents/MacOS/LocalWaters" --url "$URL" &
APP_PID=$!
trap 'kill "$APP_PID" 2>/dev/null || true; [[ -n "$SERVER_PID" ]] && kill "$SERVER_PID" 2>/dev/null || true' EXIT INT TERM
wait "$APP_PID"
