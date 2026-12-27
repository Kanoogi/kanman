# KanMan

The free manager for publishers on [Kanoogi](https://kanoogi.com): see what each of your games
is serving on Production and Test, how far your repo has moved past it, your dedicated servers,
health and logs, and your support tickets.

- **`cli/`**: `kanoogi`, the command-line tool (Node 20+, macOS, Windows, Linux, CI). All the
  logic lives here.
- **`mac/`**: KanMan for Mac (SwiftUI), a front end that runs the CLI with `--json` and shows
  its answers. It does nothing the CLI cannot.

Both talk only to Kanoogi's public publishing API (`https://main.kanoogi.com/api/publishing/v1/mcp`)
and sign in with OAuth in your browser, where you choose which publisher the sign-in is for.

**Status: read only.** Nothing here publishes, flags a Test version or moves Production yet.
Use the publisher dashboard on Kanoogi for those.

Using an AI assistant on this repo? Point it at [AGENTS.md](AGENTS.md).

## What you need

- **A Kanoogi account that belongs to a publisher.** Sign up at kanoogi.com, then have the
  publisher's owner invite you (publisher dashboard → Members). KanMan shows only publishers your
  account is a member of; with none, there is nothing to sign in to.
- **For KanMan for Mac:** a Mac with Apple silicon and macOS 14 or newer. Nothing else: the
  app carries its own copy of the CLI, with Node inside it.
- **For the command line on its own, or to build KanMan yourself:** Node.js 22 or newer
  ([nodejs.org](https://nodejs.org)) and `git`; to build the app, Swift too (Xcode, or the
  Command Line Tools: `xcode-select --install`).
- Optional: the GitHub CLI (`gh auth login`) or `GITHUB_TOKEN`, to compare a **private** game repo
  with what is live (see "A game folder" below).

## Getting started

### 1. The command line

```bash
git clone https://github.com/Kanoogi/kanman.git
cd kanman/cli
npm ci
npm run build                     # writes dist/kanoogi.mjs
node dist/kanoogi.mjs login       # opens your browser: sign in, pick your publisher, press Allow
node dist/kanoogi.mjs whoami      # who you are and which publisher
node dist/kanoogi.mjs games       # Production and Test for each of your games
```

To type `kanoogi` instead of `node dist/kanoogi.mjs`, run `npm link` once in `cli/`.
`kanoogi help` lists every command and option; [cli/README.md](cli/README.md) has the details.

### 2. KanMan for Mac

Get **KanMan** on the Kanoogi store (kanoogi.com → Store → KanMan, published by Chris Taylor Apps): press
**Get**, then **Download for Mac**, and open the installer. It is signed and notarized by Apple,
so it opens without a warning, and it needs no Node.

KanMan checks for a newer version once a day, and on demand from **KanMan → Check for Updates…**.
When one is out it offers to install it and restart. The installer puts KanMan in /Applications and
hands it to the account that installed it, so updates install without an administrator password.
(A copy installed with the 0.1.0 or 0.1.1 installer still asks; installing again from the store page
fixes that.)

To build it yourself instead (from this repo, for this Mac only, with no update check):

```bash
cd kanman/mac
./build_app.sh --install          # builds the CLI and the app, puts it in /Applications, opens it
```

Then press **Sign in with Kanoogi** (the same browser sign-in), and use the sidebar:

| Page | What it shows |
|---|---|
| Games | each game's Production, Test and Preview release, where it plays, download links, and how many commits your repo has not shipped |
| Releases | every release of a game, and which track points at it |
| Servers | dedicated server sessions, newest first, and their last log lines |
| Support | your support tickets and their messages |

The toolbar's publisher menu switches publisher; **Account → Sign Out** signs out and revokes the
sign-in at Kanoogi. ⌘R refreshes.

A KanMan you built yourself does not update itself: `git pull`, then `./build_app.sh --install`.

## A game folder: `kanoogi.json`

Put a `kanoogi.json` at the top of a game's repo to tell KanMan which Kanoogi game it is:

```json
{ "game": "my-game", "repo": "my-org/my-game", "branch": "main" }
```

`kanoogi games --project <folder>` (or KanMan's **Add Game Folder…** at the bottom of Games) then
shows how many commits on that branch each track has not shipped. Private repos are read with
`GITHUB_TOKEN` or the GitHub CLI's sign-in (`gh auth login`).

A game that shares its repo with other things (a monorepo) names the paths that are the game, so
only commits touching them count:

```json
{ "game": "my-game", "repo": "my-org/monorepo", "paths": ["engine/", "web/src/"] }
```

or points at a JSON file in the repo that already lists them: `"pathsFrom": "tools/game-paths.json#/units"`
reads every `"paths"` list under `/units` (a JSON pointer; without `#`, the whole file). GitHub
filters by path prefix, so each path is cut at its first wildcard (`src/*.wgsl` counts as `src`).

A game that offers a desktop build for download itself, outside Kanoogi's releases, can have KanMan
show its builds and check what each public download serves:

```json
{ "game": "my-game", "desktopBuilds": "release/mac-builds",
  "downloads": [ { "platform": "mac", "url": "https://example.com/downloads/MyGame-latest.pkg" } ] }
```

`desktopBuilds` is a folder of build receipts, one JSON file per build, in the shape `cli/SCHEMA.md`
calls `DesktopBuild` (`"schema": "kanman.desktop-build/1"`): its version, commit, size, sha256 and
CRC-32C, signer, notarization and uploads. Your build script writes them; commit them with the build.
For each address in `downloads`, KanMan asks for the file's headers only (never the file) and says which
build it serves, matching the size and, when the server gives one (Cloud Storage does), the CRC-32C,
or warns that it serves a file with no receipt.

"(by date)" after a count means KanMan counted the commits made since the release was made,
because the release names no commit or the game names its paths (GitHub's compare cannot filter
by path).

## In CI

Make a publisher token in the publisher dashboard and set it as `KANOOGI_PUBLISHER_TOKEN`; the CLI
then needs no sign-in. Add `--json` for a machine-readable answer ([cli/SCHEMA.md](cli/SCHEMA.md)).

## When something is wrong

| You see | Do this |
|---|---|
| "Not signed in" / exit code 3 | `kanoogi login` again (KanMan shows its sign-in screen by itself) |
| The wrong publisher | pick it in KanMan's toolbar, or `--org <slug>`; `kanoogi orgs` lists yours |
| No publishers at all | your account is not a member of one yet: ask its owner to invite you |
| "The kanoogi CLI is missing from KanMan.app" | install KanMan again from its store page |
| "0 commits to ship" never changes for a private repo | `gh auth login`, or set `GITHUB_TOKEN` |
| KanMan's icon is a grey tile in ⌘-Tab or the Dock | macOS kept an old icon: `rm "$(getconf DARWIN_USER_CACHE_DIR)com.apple.dock.iconcache"; killall Dock` |
| macOS will not open KanMan | install it from the store; a KanMan built with `build_app.sh` is signed for the Mac that built it only, so do not copy one to another Mac |

Where the sign-in is kept: the macOS Keychain; the Secret Service (`secret-tool`) on Linux; a file
only you can read elsewhere. `kanoogi logout` removes it and revokes it at Kanoogi.

## Shipping a version of KanMan (maintainers)

Needs the Mac that holds the release keys: a Developer ID Application and a Developer ID Installer
certificate, a `notarytool` keychain profile, KanMan's Sparkle update key (login keychain, account
`kanman`; its public half is [mac/sparkle-public-key.txt](mac/sparkle-public-key.txt)), and an
official Node 22+ to embed. Copy [mac/release.env.example](mac/release.env.example) to
`mac/release.env` (git ignores it) and fill it in.

1. Raise `version` in `cli/package.json` (it is KanMan's version too) and `CLI_VERSION` in `cli/src/config.ts` to match (`package_release.sh` refuses when they differ), and land it.
2. `cd mac && ./package_release.sh`: builds the app, signs it inside out, notarizes and staples
   the app, then wraps it in a signed, notarized installer, and writes the signed update:
   `mac/.release/<version>/KanMan-<version>.pkg`, `.zip` and `appcast.xml`.
3. On Kanoogi, as the publisher Chris Taylor Apps: register a release of `kanman` for that version with the
   pkg as its `macos-arm64` package, upload it, flag it for Test if you want to try it first,
   then submit it. Kanoogi reviews it, then you publish it.
4. Only once it is published: `./package_release.sh --feed`. It puts the zip, the appcast and the
   pkg on the GitHub release `v<version>` and checks the served feed is this build's. Every
   installed KanMan offers the update from then on. Never run it before the store has the version.

## Tests

```bash
cd cli && npm test   # builds, then runs the CLI against a local stand-in for Kanoogi
```

The stand-in needs no account and no network. To try KanMan against it by hand, see
[AGENTS.md](AGENTS.md#trying-it-without-a-kanoogi-account).

## Licence

MIT. See [LICENSE](LICENSE).

## Local Builds

Choose **Local Builds** in the Mac app or run `kanoogi builds status`. This
read-only view shows recent jobs on this computer independently of publisher
sign-in. Use `--project <folder>` to filter CLI results by the game, repository
and branch in that folder's `kanoogi.json`. The unfiltered view covers all local
reports for this OS account.

Your existing controller writes a small [status file](cli/SCHEMA.md#builds-status-local-read-only)
to the CLI state directory under `builds/<game>.json`. On a Mac the default
parent is `~/Library/Application Support/kanoogi`. No repository scripts are
executed. A missing heartbeat turns the status stale after six minutes.
Build results are separate from desktop downloads and published releases.

For a separate status window without sign-in, run `cd mac && ./build_app.sh --builds`
and open `KanMan Builds.app`. It has its own bundle ID and leaves the installed app alone.
The window checks for updates every 30 seconds, when the app becomes active
and when the Mac wakes. You can also choose **Refresh**. If a status read stalls
for 10 seconds, the window hides the old results, shows an error and retries
automatically on the next poll. Run `cd mac && swift test` to test refresh and recovery.
