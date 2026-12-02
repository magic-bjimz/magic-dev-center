#!/bin/bash
# Manage the launchd agent that keeps MagicDev Center running at http://localhost:4600.
# Usage: ./scripts/agent.sh install|uninstall|restart|status|logs
set -euo pipefail

LABEL="com.magic-bjimz.magic-dev-center"
APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
LOG="$HOME/Library/Logs/magic-dev-center.log"
BUN="$(command -v bun)"
DOMAIN="gui/$(id -u)"

write_plist() {
  local env_arg=""
  if [[ -f "$APP_DIR/.env" ]]; then
    env_arg="    <string>--env-file=$APP_DIR/.env</string>"
  fi
  cat >"$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array>
    <string>$BUN</string>
$env_arg
    <string>run</string>
    <string>$APP_DIR/server.ts</string>
  </array>
  <key>WorkingDirectory</key><string>$APP_DIR</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key><string>$(dirname "$BUN"):/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
    <key>HOME</key><string>$HOME</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>10</integer>
  <key>StandardOutPath</key><string>$LOG</string>
  <key>StandardErrorPath</key><string>$LOG</string>
</dict>
</plist>
EOF
}

case "${1:-}" in
  install)
    mkdir -p "$(dirname "$PLIST")"
    launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
    write_plist
    launchctl bootstrap "$DOMAIN" "$PLIST"
    echo "Installed. http://localhost:4600 (logs: $LOG)"
    ;;
  uninstall)
    launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
    rm -f "$PLIST"
    echo "Uninstalled."
    ;;
  restart)
    launchctl kickstart -k "$DOMAIN/$LABEL"
    echo "Restarted."
    ;;
  status)
    launchctl print "$DOMAIN/$LABEL" | grep -E '^\s+(state|pid|last exit code) ='
    ;;
  logs)
    tail -n 50 -f "$LOG"
    ;;
  *)
    echo "Usage: $0 install|uninstall|restart|status|logs" >&2
    exit 1
    ;;
esac
