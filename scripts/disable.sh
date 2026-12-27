#!/bin/bash
set -eu
label=local.opensurge.watchdog
file="$HOME/Library/LaunchAgents/$label.plist"
if [[ -f "$file" ]]; then
  [[ "$(/usr/bin/plutil -extract Label raw "$file")" == "$label" ]] || exit 1
  if /bin/launchctl print "gui/$(id -u)/$label" >/dev/null 2>&1; then
    /bin/launchctl bootout "gui/$(id -u)/$label"
  fi
  rm "$file"
fi
