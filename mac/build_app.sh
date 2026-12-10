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
VERSION="$(node -p "require('../cli/package.json').version")"
cat > "$APP/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleIdentifier</key><string>com.kanoogi.kanman</string>
  <key>CFBundleName</key><string>KanMan</string>
  <key>CFBundleDisplayName</key><string>KanMan</string>
  <key>CFBundleExecutable</key><string>KanMan</string>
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
	open /Applications/KanMan.app
	echo "installed /Applications/KanMan.app"
fi
