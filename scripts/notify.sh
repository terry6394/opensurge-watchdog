#!/bin/bash
set -eu
app="$1/OSGWatch.app"
mkdir -p "$app/Contents/MacOS"
cat > "$app/Contents/Info.plist" <<'XML'
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>local.opensurge.watchdog.alerts</string>
<key>CFBundleName</key><string>OpenSurge Watchdog</string>
<key>CFBundleExecutable</key><string>OSGWatch</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleVersion</key><string>1</string>
<key>LSUIElement</key><true/>
</dict></plist>
XML
/usr/bin/clang -fobjc-arc -fblocks -framework Foundation -framework UserNotifications "$(dirname "$0")/notify.m" -o "$app/Contents/MacOS/OSGWatch"
/usr/bin/codesign --force --sign - "$app"
/usr/bin/open -g "$app" --args --setup
