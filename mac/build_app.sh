#!/bin/bash
# Build KanMan.app: the SwiftUI app, the kanoogi CLI as one executable with Node inside it
# (Contents/MacOS/kanoogi), and Sparkle (Contents/Frameworks).
#   ./build_app.sh            build ./KanMan.app
#   ./build_app.sh --builds  build a separate read-only local status viewer
#   ./build_app.sh --install  build, then replace /Applications/KanMan.app and open it
# Signed ad hoc and with no update feed: a build for this Mac. package_release.sh makes the
# signed, notarized build users install, and sets KANMAN_FEED_URL + KANMAN_SU_PUBLIC_KEY.
# Building needs Node 22 or newer, which is embedded in the CLI (KANMAN_BUILD_NODE picks which one;
# a release should embed an LTS Node). Running KanMan needs no Node.
set -euo pipefail
cd "$(dirname "$0")"
INSTALL=0
[ "${1:-}" = "--install" ] && INSTALL=1

echo "==> CLI"
(cd ../cli && { [ -d node_modules ] || npm ci --no-audit --no-fund; } && npm run build --silent && "${KANMAN_BUILD_NODE:-node}" build-sea.mjs)
file ../cli/dist/sea/kanoogi | grep -q arm64 || { echo "the CLI binary is not arm64" >&2; exit 1; }

echo "==> app"
# arm64 on purpose: a shell running under Rosetta otherwise builds x86_64 without a word.
arch -arm64 swift build -c release
BIN="$(arch -arm64 swift build -c release --show-bin-path)/KanMan"
file "$BIN" | grep -q arm64 || { echo "built binary is not arm64: $(file "$BIN")" >&2; exit 1; }
SPARKLE_FW="$(find .build -maxdepth 6 -type d -name Sparkle.framework -path '*artifacts*' | head -1)"
[ -n "$SPARKLE_FW" ] || { echo "Sparkle.framework not found in .build" >&2; exit 1; }

APP=KanMan.app
if [ "${1:-}" = "--builds" ]; then
    APP="KanMan Builds.app"
    [ -z "${KANMAN_FEED_URL:-}" ] || { echo "Local builds viewer cannot carry an update feed"; exit 1; }
fi
rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources" "$APP/Contents/Frameworks"
cp "$BIN" "$APP/Contents/MacOS/KanMan"
cp ../cli/dist/sea/kanoogi "$APP/Contents/MacOS/kanoogi"
# Sparkle is a framework and travels inside the bundle, or the app dies at launch on any other Mac.
cp -R "$SPARKLE_FW" "$APP/Contents/Frameworks/"
install_name_tool -add_rpath "@executable_path/../Frameworks" "$APP/Contents/MacOS/KanMan" 2>/dev/null || true

echo "==> icon"
ICONWORK="$(mktemp -d)"
swift icon/make_icon.swift "$ICONWORK/1024.png"
# macOS 26 draws the app switcher's icon from a compiled asset catalog (Assets.car,
# named by CFBundleIconName); with only AppIcon.icns, Cmd-Tab shows a blank tile.
# actool writes both Assets.car and AppIcon.icns (for older macOS); it needs Xcode.
SET="$ICONWORK/Icon.xcassets/AppIcon.appiconset"
mkdir -p "$SET"
echo '{"info":{"version":1,"author":"xcode"}}' > "$ICONWORK/Icon.xcassets/Contents.json"
IMAGES=""
for s in 16 32 128 256 512; do
	for k in 1 2; do
		f="icon_${s}x${s}@${k}x.png"
		sips -z $((s*k)) $((s*k)) "$ICONWORK/1024.png" --out "$SET/$f" >/dev/null
		IMAGES="$IMAGES{\"idiom\":\"mac\",\"size\":\"${s}x${s}\",\"scale\":\"${k}x\",\"filename\":\"$f\"},"
	done
done
echo "{\"images\":[${IMAGES%,}],\"info\":{\"version\":1,\"author\":\"xcode\"}}" > "$SET/Contents.json"
ICON_NAME=1
if xcrun --find actool >/dev/null 2>&1; then
	xcrun actool "$ICONWORK/Icon.xcassets" --compile "$APP/Contents/Resources" --platform macosx \
		--minimum-deployment-target 14.0 --app-icon AppIcon \
		--output-partial-info-plist "$ICONWORK/icon.plist" >/dev/null
	[ -f "$APP/Contents/Resources/Assets.car" ] && [ -f "$APP/Contents/Resources/AppIcon.icns" ] \
		|| { echo "actool did not write Assets.car and AppIcon.icns" >&2; exit 1; }
else
	# Command Line Tools alone have no actool: ship AppIcon.icns only, and no CFBundleIconName
	# (naming an icon the bundle has no catalog for gives the generic icon everywhere).
	echo "    no actool (Xcode is not installed): AppIcon.icns only"
	ICON_NAME=0
	mkdir "$ICONWORK/AppIcon.iconset"
	cp "$SET"/icon_*.png "$ICONWORK/AppIcon.iconset/"
	for f in "$ICONWORK"/AppIcon.iconset/icon_*@1x.png; do mv "$f" "${f%@1x.png}.png"; done
	iconutil -c icns "$ICONWORK/AppIcon.iconset" -o "$APP/Contents/Resources/AppIcon.icns"
fi
rm -rf "$ICONWORK"
VERSION="$(node -p "require('../cli/package.json').version")"
# A new build number every build: macOS keeps the icon it drew for a bundle id and
# build number, so an unchanged number kept showing an old blank icon in Cmd-Tab.
BUILD="$(date -u +%Y%m%d%H%M)"
cat > "$APP/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleIdentifier</key><string>com.kanoogi.kanman</string>
  <key>CFBundleName</key><string>KanMan</string>
  <key>CFBundleDisplayName</key><string>KanMan</string>
  <key>CFBundleExecutable</key><string>KanMan</string>
  <key>CFBundleIconFile</key><string>AppIcon</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>${VERSION}</string>
  <key>CFBundleVersion</key><string>${BUILD}</string>
  <key>LSMinimumSystemVersion</key><string>14.0</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>LSApplicationCategoryType</key><string>public.app-category.developer-tools</string>
</dict></plist>
PLIST
if [ "${1:-}" = "--builds" ]; then
    PB=/usr/libexec/PlistBuddy
    "$PB" -c "Set :CFBundleIdentifier com.kanoogi.kanman.localbuilds" "$APP/Contents/Info.plist"
    "$PB" -c "Set :CFBundleName KanMan Builds" "$APP/Contents/Info.plist"
    "$PB" -c "Set :CFBundleDisplayName KanMan Builds" "$APP/Contents/Info.plist"
    "$PB" -c "Add :KanManLocalBuildsOnly bool true" "$APP/Contents/Info.plist"
fi
# The update feed and the key its archives must be signed with are BUILT IN, never read at run
# time: a feed that could be pointed elsewhere would make the signature pointless.
if [ -n "${KANMAN_FEED_URL:-}" ]; then
	[ -n "${KANMAN_SU_PUBLIC_KEY:-}" ] || { echo "KANMAN_FEED_URL needs KANMAN_SU_PUBLIC_KEY" >&2; exit 1; }
	PB=/usr/libexec/PlistBuddy
	$PB -c "Add :SUFeedURL string $KANMAN_FEED_URL" "$APP/Contents/Info.plist"
	$PB -c "Add :SUPublicEDKey string $KANMAN_SU_PUBLIC_KEY" "$APP/Contents/Info.plist"
	$PB -c "Add :SUEnableAutomaticChecks bool true" "$APP/Contents/Info.plist"
	$PB -c "Add :SUScheduledCheckInterval integer 86400" "$APP/Contents/Info.plist"
fi
[ "$ICON_NAME" = 1 ] && /usr/libexec/PlistBuddy -c "Add :CFBundleIconName string AppIcon" "$APP/Contents/Info.plist"
codesign --force --deep --sign - "$APP" >/dev/null
echo "built $(pwd)/$APP (CLI $VERSION)"

if [ "$INSTALL" = 1 ]; then
	osascript -e 'tell application "KanMan" to quit' >/dev/null 2>&1 || true
	sleep 1
	rm -rf /Applications/KanMan.app
	cp -R "$APP" /Applications/KanMan.app
	touch /Applications/KanMan.app   # Finder and the Dock re-read the icon
	/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f /Applications/KanMan.app
	killall Dock iconservicesagent 2>/dev/null || true
	sleep 2
	open /Applications/KanMan.app
	echo "installed /Applications/KanMan.app"
fi
