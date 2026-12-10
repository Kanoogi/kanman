# KanMan

The free manager for publishers on [Kanoogi](https://kanoogi.com): see what each of your games
is serving on Production and Test, how far your repo has moved past it, your dedicated servers,
health and logs, and your support tickets.

- **`cli/`**: `kanoogi`, the command-line tool (Node 20+, macOS, Windows, Linux, CI). All the
  logic lives here.
- **`mac/`**: KanMan for Mac (SwiftUI), a front end that runs the CLI with `--json`.

Both talk only to Kanoogi's public publishing API (`https://main.kanoogi.com/api/publishing/v1/mcp`)
and sign in with OAuth in your browser, where you choose which publisher the sign-in is for.

**Status: P1, read only.** Nothing here publishes, flags a Test version or moves Production yet.

## Quick start

```bash
cd cli && npm ci && npm run build
node dist/kanoogi.mjs login        # opens your browser
node dist/kanoogi.mjs games
```

```bash
cd mac && ./build_app.sh --install # builds the CLI too, then /Applications/KanMan.app
```

KanMan for Mac needs Node 20 or newer on the Mac for now (it finds Homebrew's or nvm's).

## A game folder: `kanoogi.json`

```json
{ "game": "my-game", "repo": "my-org/my-game", "branch": "main" }
```

`kanoogi games --project <folder>` (or KanMan's **Add Game Folder…**) then shows how many commits
on that branch each track has not shipped. Private repos are read with `GITHUB_TOKEN` or the
GitHub CLI's sign-in (`gh auth login`).

A game that shares its repo with other things (a monorepo) names the paths that are the game, so
only commits touching them count:

```json
{ "game": "my-game", "repo": "my-org/monorepo", "paths": ["engine/", "web/src/"] }
```

or points at a JSON file in the repo that already lists them: `"pathsFrom": "tools/game-paths.json#/units"`
reads every `"paths"` list under `/units` (a JSON pointer; without `#`, the whole file). GitHub
filters by path prefix, so each path is cut at its first wildcard (`src/*.wgsl` counts as `src`).

## Tests

```bash
cd cli && npm test   # builds, then runs the CLI against a local stand-in for Kanoogi
```

## Licence

MIT. See [LICENSE](LICENSE).
