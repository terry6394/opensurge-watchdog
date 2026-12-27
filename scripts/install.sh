#!/bin/bash
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
root=$(pwd -P)
[[ "$(uname -s)" == Darwin && "$UID" -ne 0 ]] || { echo "Requires macOS and an ordinary login session."; exit 1; }
node_bin=$(node -p 'process.execPath')
node -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>22||a===22&&b>=19?0:1)' || { echo 'Node.js 22.19+ required'; exit 1; }
unset OSG_WATCH_HOME
if [[ ! -x node_modules/.bin/tsc ]]; then
  npm ci --ignore-scripts --no-fund --no-audit
fi
npm test
label=local.opensurge.watchdog
plist="$HOME/Library/LaunchAgents/$label.plist"
store="$HOME/Library/Application Support/OSGWatch"
target="$HOME/.local/bin/osg-watch"
mkdir -p "$store" "$(dirname "$plist")" "$(dirname "$target")"
[[ ! -L "$store" && -O "$store" ]] || exit 1
chmod 700 "$store"
if [[ ! -e "$store/config.json" ]]; then
  install -m 600 config.example.json "$store/config.json"
fi
if [[ -e "$target" || -L "$target" ]]; then
  grep -Fq '# osg-watch generated wrapper' "$target" || { echo "Existing command left intact: $target"; exit 1; }
fi
if [[ -f "$plist" ]]; then
  [[ "$(/usr/bin/plutil -extract Label raw "$plist")" == "$label" ]] || exit 1
fi
"$node_bin" dist/cli.js status >/dev/null
if /bin/launchctl print "gui/$UID/$label" >/dev/null 2>&1; then
  "$node_bin" dist/cli.js stop
  /bin/launchctl bootout "gui/$UID/$label"
fi
wrapper=$(mktemp "$target.XXXXXX")
printf '#!/bin/bash\n# osg-watch generated wrapper\nexec %q %q "$@"\n' "$node_bin" "$root/dist/cli.js" > "$wrapper"
chmod 700 "$wrapper"
mv "$wrapper" "$target"
tmp=$(mktemp "$plist.XXXXXX")
/usr/bin/plutil -create xml1 "$tmp"
/usr/bin/plutil -insert Label -string "$label" "$tmp"
/usr/bin/plutil -insert ProgramArguments -json '[]' "$tmp"
/usr/bin/plutil -insert ProgramArguments.0 -string "$node_bin" "$tmp"
/usr/bin/plutil -insert ProgramArguments.1 -string "$root/dist/cli.js" "$tmp"
/usr/bin/plutil -insert ProgramArguments.2 -string serve "$tmp"
/usr/bin/plutil -insert RunAtLoad -bool true "$tmp"
/usr/bin/plutil -insert WorkingDirectory -string "$root" "$tmp"
/usr/bin/plutil -insert StandardErrorPath -string "$store/service.stderr" "$tmp"
/usr/bin/plutil -lint "$tmp"
mv "$tmp" "$plist"
/bin/launchctl bootstrap "gui/$UID" "$plist"
echo 'Login startup installed. All probe timing runs inside osg-watch.'
if ! /bin/bash scripts/notify.sh "$store"; then echo 'Desktop notifications unavailable. Use osg-watch history.'; fi
for ((i=0;i<25;i++)); do
  if "$target" status --json | "$node_bin" -e 'const s=JSON.parse(require("fs").readFileSync(0));process.exit(s.fresh?0:1)'; then break; fi
  sleep 1
done
"$target" status
"$target" status --json | "$node_bin" -e 'const s=JSON.parse(require("fs").readFileSync(0));process.exit(s.fresh?0:1)' || { echo "No completed scan. See $store/service.stderr"; exit 1; }
