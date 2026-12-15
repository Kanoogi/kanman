#!/bin/bash
# KanMan for Mac, the way users get it: a Developer ID signed, notarized installer for the
# Kanoogi store, and a signed update for KanMans already installed (Sparkle).
#
#   ./package_release.sh            build mac/.release/<version>/: KanMan-<version>.pkg (store),
#                                   KanMan-<version>.zip and appcast.xml (the update)
#   ./package_release.sh --feed     after the store has PUBLISHED <version>: put the zip, the
#                                   appcast and the pkg on the GitHub release v<version>. That is
#                                   what makes installed KanMans offer the update.
#   ./package_release.sh --skip-notary   sign but do not notarize (a local try only)
#
# The version is cli/package.json's. Signing ids and the notary profile come from mac/release.env
# (see release.env.example). The update key is Sparkle's EdDSA key in this Mac's login keychain,
# account "kanman" (make it once: <Sparkle>/bin/generate_keys --account kanman); its public half is
# sparkle-public-key.txt. The private half never leaves the keychain.
set -euo pipefail
cd "$(dirname "$0")"

FEED=0; SKIP_NOTARY=0
for a in "$@"; do case "$a" in
	--feed) FEED=1 ;;
	--skip-notary) SKIP_NOTARY=1 ;;
	*) echo "unknown option: $a" >&2; exit 2 ;;
esac; done

# set -a: build_app.sh (a child) reads KANMAN_BUILD_NODE.
if [ -f release.env ]; then set -a; . ./release.env; set +a; fi
VERSION="$(node -p "require('../cli/package.json').version")"
CLI_SRC_VERSION="$(sed -n "s/^export const CLI_VERSION = '\\(.*\\)';/\\1/p" ../cli/src/config.ts)"
if [[ "$CLI_SRC_VERSION" != "$VERSION" ]]; then
	echo "package_release.sh: cli/package.json says $VERSION but cli/src/config.ts CLI_VERSION says ${CLI_SRC_VERSION:-nothing}; bump both" >&2
	exit 1
fi
REPO="${KANMAN_REPO:-Kanoogi/kanman}"
TAG="v$VERSION"
OUT=".release/$VERSION"
PKG="$OUT/KanMan-$VERSION.pkg"
ZIP="$OUT/KanMan-$VERSION.zip"
APPCAST="$OUT/appcast.xml"
# Every KanMan reads the feed of the NEWEST GitHub release, and each release's appcast points at
# its own zip. Built into the app (build_app.sh), never read at run time.
export KANMAN_FEED_URL="https://github.com/$REPO/releases/latest/download/appcast.xml"
export KANMAN_SU_PUBLIC_KEY="$(tr -d '[:space:]' < sparkle-public-key.txt)"
SPARKLE_ACCOUNT="${SPARKLE_ACCOUNT:-kanman}"

# ── --feed: publish the update ─────────────────────────────────────────────
if [ "$FEED" = 1 ]; then
	for f in "$PKG" "$ZIP" "$APPCAST"; do [ -f "$f" ] || { echo "missing $f: build $VERSION first" >&2; exit 1; }; done
	command -v gh >/dev/null || { echo "needs the GitHub CLI (gh auth login)" >&2; exit 1; }
	# The update must be the build the store has: same pkg bytes as the one uploaded there.
	echo "pkg sha256 $(shasum -a 256 "$PKG" | cut -d' ' -f1) (must match the store's package digest)"
	spctl --assess --type install "$PKG" || { echo "REFUSING: Gatekeeper rejects $PKG" >&2; exit 1; }
	if gh release view "$TAG" --repo "$REPO" >/dev/null 2>&1; then
		gh release upload "$TAG" "$ZIP" "$APPCAST" "$PKG" --repo "$REPO" --clobber
	else
		gh release create "$TAG" "$ZIP" "$APPCAST" "$PKG" --repo "$REPO" --title "KanMan $VERSION" \
			--notes "KanMan for Mac $VERSION. Install it from KanMan's page on the Kanoogi store; installed copies update themselves."
	fi
	# Verify from what is served, not from the exit codes above.
	TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
	curl -fsSL -o "$TMP/appcast.xml" "$KANMAN_FEED_URL"
	cmp -s "$TMP/appcast.xml" "$APPCAST" || { echo "the served feed is not this build's appcast (is $TAG the newest release?)" >&2; exit 1; }
	URL="$(sed -n 's/.*url="\([^"]*\.zip\)".*/\1/p' "$APPCAST" | head -1)"
	curl -fsSL -o "$TMP/u.zip" "$URL"
	cmp -s "$TMP/u.zip" "$ZIP" || { echo "the served update is not this build's zip: $URL" >&2; exit 1; }
	echo "feed live: $KANMAN_FEED_URL offers $VERSION ($URL)"
	exit 0
fi

# ── build ─────────────────────────────────────────────────────────────────
for v in APP_SIGN_ID INSTALLER_SIGN_ID; do [ -n "${!v:-}" ] || { echo "$v is not set (mac/release.env)" >&2; exit 1; }; done
[ "$SKIP_NOTARY" = 1 ] || [ -n "${NOTARY_PROFILE:-}" ] || { echo "NOTARY_PROFILE is not set (mac/release.env)" >&2; exit 1; }
[ -n "$KANMAN_SU_PUBLIC_KEY" ] || { echo "sparkle-public-key.txt is empty" >&2; exit 1; }
security find-identity -v -p codesigning | grep -qF -- "$APP_SIGN_ID" || { echo "no signing identity $APP_SIGN_ID" >&2; exit 1; }
security find-identity -v -p basic | grep -qF -- "$INSTALLER_SIGN_ID" || { echo "no installer identity $INSTALLER_SIGN_ID" >&2; exit 1; }
[ "$SKIP_NOTARY" = 1 ] || xcrun notarytool history --keychain-profile "$NOTARY_PROFILE" >/dev/null

./build_app.sh
APP=KanMan.app
/usr/libexec/PlistBuddy -c "Print :SUFeedURL" "$APP/Contents/Info.plist" >/dev/null || { echo "the build has no update feed" >&2; exit 1; }

echo "==> sign (inside out)"
sign() { codesign --force --options runtime --timestamp --sign "$APP_SIGN_ID" "$@"; }
SPK="$APP/Contents/Frameworks/Sparkle.framework"
# Every executable in Sparkle, deepest first: it ships a bare Mach-O (Autoupdate) that is neither
# an .app nor an .xpc, and notarization refuses the whole app if it is missed.
for nested in "$SPK/Versions/B/XPCServices/Downloader.xpc" "$SPK/Versions/B/XPCServices/Installer.xpc" \
		"$SPK/Versions/B/Updater.app" "$SPK/Versions/B/Autoupdate"; do
	[ -e "$nested" ] && sign "$nested"
done
sign "$SPK"
sign --entitlements kanoogi.entitlements "$APP/Contents/MacOS/kanoogi"
sign "$APP"
codesign --verify --deep --strict "$APP"
"$APP/Contents/MacOS/kanoogi" --version >/dev/null || { echo "the signed CLI does not run" >&2; exit 1; }

rm -rf "$OUT"; mkdir -p "$OUT"
WORK="$(mktemp -d)"; trap 'rm -rf "$WORK"' EXIT
# The app is notarized BEFORE the installer is built around it: the zip Sparkle installs later is
# checked by Gatekeeper on its own, and a stapled pkg does nothing for it.
if [ "$SKIP_NOTARY" = 0 ]; then
	echo "==> notarize the app"
	ditto -c -k --keepParent "$APP" "$WORK/app.zip"
	xcrun notarytool submit "$WORK/app.zip" --keychain-profile "$NOTARY_PROFILE" --wait
	xcrun stapler staple "$APP"
	spctl --assess --type execute "$APP"
fi
ditto -c -k --keepParent "$APP" "$ZIP"

echo "==> installer"
mkdir -p "$WORK/root"
ditto "$APP" "$WORK/root/KanMan.app"
# Not relocatable: otherwise Installer "updates" any other copy of com.kanoogi.kanman it finds
# (a build folder, a Downloads folder) and /Applications gets nothing.
pkgbuild --analyze --root "$WORK/root" "$WORK/components.plist" >/dev/null
/usr/libexec/PlistBuddy -c "Set :0:BundleIsRelocatable false" "$WORK/components.plist"
# pkg-scripts/postinstall hands the app to the person at the Mac, so Sparkle updates it without a password.
pkgbuild --root "$WORK/root" --component-plist "$WORK/components.plist" --install-location /Applications \
	--scripts pkg-scripts --identifier com.kanoogi.kanman.pkg --version "$VERSION" "$WORK/component.pkg"
productbuild --package "$WORK/component.pkg" --sign "$INSTALLER_SIGN_ID" "$PKG"
if [ "$SKIP_NOTARY" = 0 ]; then
	echo "==> notarize the installer"
	xcrun notarytool submit "$PKG" --keychain-profile "$NOTARY_PROFILE" --wait
	xcrun stapler staple "$PKG"
	spctl --assess --type install "$PKG"
fi

echo "==> update feed"
GEN="$(find .build -maxdepth 7 -type f -name generate_appcast -path '*artifacts*' | head -1)"
[ -n "$GEN" ] || { echo "generate_appcast not found in .build" >&2; exit 1; }
mkdir -p "$WORK/feed"; cp "$ZIP" "$WORK/feed/"
"$GEN" --account "$SPARKLE_ACCOUNT" --download-url-prefix "https://github.com/$REPO/releases/download/$TAG/" \
	-o "$APPCAST" "$WORK/feed"
# A feed entry without a signature updates nobody: Sparkle refuses it.
grep -q 'sparkle:edSignature=' "$APPCAST" || { echo "appcast has no EdDSA signature" >&2; exit 1; }

echo
echo "built $PKG ($(du -h "$PKG" | cut -f1)), sha256 $(shasum -a 256 "$PKG" | cut -d' ' -f1)"
echo "built $ZIP and $APPCAST"
echo "Next: the store (register, upload the pkg as macos-arm64, submit, approval, publish),"
echo "then ./package_release.sh --feed"
