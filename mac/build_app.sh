#!/bin/bash
# Build KanMan.app: the SwiftUI app with the kanoogi CLI (cli/dist/kanoogi.mjs) inside it.
#   ./build_app.sh            build ./KanMan.app
#   ./build_app.sh --install  build, then replace /Applications/KanMan.app and open it
# Signed ad hoc for now; Developer ID signing and notarization are P4.
set -euo pipefail
cd "$(dirname "$0")"
INSTALL=0
[ "${1:-}" = "--install" ] && INSTALL=1

echo "==> CLI"
(cd ../cli && { [ -d node_modules ] || npm ci --no-audit --no-fund; } && npm run build --silent)

echo "==> app"
swift build -c release
BIN="$(swift build -c release --show-bin-path)/KanMan"

APP=KanMan.app
rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
cp "$BIN" "$APP/Contents/MacOS/KanMan"
cp ../cli/dist/kanoogi.mjs "$APP/Contents/Resources/kanoogi.mjs"

echo "==> icon"
ICONWORK="$(mktemp -d)"
swift icon/make_icon.swift "$ICONWORK/1024.png"
mkdir "$ICONWORK/AppIcon.iconset"
for s in 16 32 128 256 512; do
	sips -z $s $s "$ICONWORK/1024.png" --out "$ICONWORK/AppIcon.iconset/icon_${s}x${s}.png" >/dev/null
	sips -z $((s*2)) $((s*2)) "$ICONWORK/1024.png" --out "$ICONWORK/AppIcon.iconset/icon_${s}x${s}@2x.png" >/dev/null
done
iconutil -c icns "$ICONWORK/AppIcon.iconset" -o "$APP/Contents/Resources/AppIcon.icns"
rm -rf "$ICONWORK"
VERSION="$(node -p "require('../cli/package.json').version")"
cat > "$APP/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleIdentifier</key><string>com.kanoogi.kanman</string>
  <key>CFBundleName</key><string>KanMan</string>
  <key>CFBundleDisplayName</key><string>KanMan</string>
  <key>CFBundleExecutable</key><string>KanMan</string>
  <key>CFBundleIconFile</key><string>AppIcon</string>
  <key>CFBundleIconName</key><string>AppIcon</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>${VERSION}</string>
  <key>CFBundleVersion</key><string>${VERSION}</string>
  <key>LSMinimumSystemVersion</key><string>14.0</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>LSApplicationCategoryType</key><string>public.app-category.developer-tools</string>
</dict></plist>
PLIST
codesign --force --sign - "$APP" >/dev/null
echo "built $(pwd)/$APP (CLI $VERSION)"

if [ "$INSTALL" = 1 ]; then
	osascript -e 'tell application "KanMan" to quit' >/dev/null 2>&1 || true
	sleep 1
	rm -rf /Applications/KanMan.app
	cp -R "$APP" /Applications/KanMan.app
	touch /Applications/KanMan.app   # Finder and the Dock re-read the icon
	open /Applications/KanMan.app
	echo "installed /Applications/KanMan.app"
fi
