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
- **Node.js 20 or newer** ([nodejs.org](https://nodejs.org), or `brew install node`), and `git`.
- **For KanMan for Mac:** macOS 14 or newer and Swift (Xcode, or the Command Line Tools:
  `xcode-select --install`). With full Xcode the app also gets an asset-catalog icon; without it
  the build still works.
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

To update KanMan later: `git pull`, then `./build_app.sh --install` again.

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
| KanMan says it needs Node.js | install Node 20+; KanMan looks in Homebrew, `/usr/local/bin`, nvm, then your login shell. `KANMAN_NODE=/path/to/node` overrides |
| "0 commits to ship" never changes for a private repo | `gh auth login`, or set `GITHUB_TOKEN` |
| KanMan's icon is a grey tile in ⌘-Tab or the Dock | macOS kept an old icon: `rm "$(getconf DARWIN_USER_CACHE_DIR)com.apple.dock.iconcache"; killall Dock` |
| macOS will not open KanMan | build it yourself with `build_app.sh` (it is signed for this Mac only); do not copy a built app from another Mac |

Where the sign-in is kept: the macOS Keychain; the Secret Service (`secret-tool`) on Linux; a file
only you can read elsewhere. `kanoogi logout` removes it and revokes it at Kanoogi.

## Tests

```bash
cd cli && npm test   # builds, then runs the CLI against a local stand-in for Kanoogi
```

The stand-in needs no account and no network. To try KanMan against it by hand, see
[AGENTS.md](AGENTS.md#trying-it-without-a-kanoogi-account).

## Licence

MIT. See [LICENSE](LICENSE).
