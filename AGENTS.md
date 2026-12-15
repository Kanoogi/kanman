# Working on KanMan (for AI assistants and people)

KanMan is the publisher manager for Kanoogi: a CLI (`cli/`, TypeScript, Node 20+) and a SwiftUI
Mac app (`mac/`) that runs the CLI and shows its answers. Read [README.md](README.md) first for
what it does and how a publisher uses it.

## The rules

1. **All logic lives in the CLI.** The Mac app runs `kanoogi <command> --json` and decodes the
   answer. Never give the app a feature the CLI does not have, and never make the app call
   Kanoogi itself.
2. **`cli/SCHEMA.md` is a contract.** A field of `kanoogi.cli/1` is never renamed or removed; new
   fields may be added. Change SCHEMA.md and `cli/test/cli.test.mjs` in the same commit as the
   code. A breaking change means a new schema name, and the app must accept it.
3. **Read only, for now.** Nothing in this repo publishes, flags a Test version or moves
   Production. Do not add a command that changes a publisher's games without the maintainers
   saying so.
4. **This repo is public.** Never commit a token, a sign-in, an email address, or the names of
   Kanoogi's internal tools, buckets, cloud projects or machines. The only Kanoogi address in
   the code is its public API, `https://main.kanoogi.com`.
5. **Never print or log a credential.** Sign-ins live in the macOS Keychain, the Linux Secret
   Service, or a mode-600 file (`cli/src/credentials.ts`).

## Layout

| Path | What |
|---|---|
| `cli/src/bin.ts`, `main.ts` | argument parsing, the text output, `--json` envelope |
| `cli/src/commands.ts` | one function per command; each returns the `data` SCHEMA.md documents |
| `cli/src/api.ts` | the publishing API client (an MCP client over HTTP) |
| `cli/src/oauth.ts`, `credentials.ts` | browser sign-in (OAuth with PKCE), refresh, where it is kept |
| `cli/src/project.ts`, `drift.ts` | `kanoogi.json` game folders, and "commits to ship" from GitHub |
| `cli/test/` | the tests, and `standin.mjs`: a local fake of Kanoogi's API and sign-in |
| `mac/Sources/KanMan/CLI.swift` | runs the bundled CLI binary (or `KANMAN_CLI`), decodes the envelope |
| `mac/Sources/KanMan/AppModel.swift` | app state: sign-in, publisher, game folders |
| `mac/Sources/KanMan/*View.swift` | the pages |
| `mac/build_app.sh` | builds the CLI binary (`cli/build-sea.mjs`: Node + the CLI in one file) and the app, with Sparkle, into `KanMan.app`; `--install` puts it in /Applications |
| `mac/pkg-scripts/postinstall` | runs as root after the installer: hands /Applications/KanMan.app to the console user, so Sparkle updates it without a password |
| `mac/package_release.sh` | the release: Developer ID signing, notarization, the store's `.pkg`, the signed Sparkle update; `--feed` publishes the update on GitHub Releases (README, "Shipping a version") |

## Build and test

```bash
cd cli && npm ci && npm test          # typecheck, bundle to dist/kanoogi.mjs, run every test
cd cli && npm run test:sea            # the same tests against the single-file binary (macOS)
cd mac && swift build                 # compile the app only
cd mac && ./build_app.sh --install    # the real app, installed and opened
```

`npm test` needs no account and no network: it runs the built CLI against the stand-in. Run it
before every commit that touches `cli/`, and `swift build` before every commit that touches `mac/`.

## Trying it without a Kanoogi account

```bash
cd cli && node test/serve-standin.mjs          # prints the stand-in's address and stays up
# in another terminal, with that address:
KANOOGI_API=<address> KANOOGI_CREDENTIAL_STORE=file KANOOGI_STATE_DIR=/tmp/kanman-try \
  node dist/kanoogi.mjs login --no-browser
```

The Mac app takes the same variables, plus `KANMAN_CLI=<path to dist/kanoogi.mjs>` to run a CLI
(or a `kanoogi` binary) you are working on instead of the bundled one, and `KANMAN_NODE` to pick the Node that runs a `.mjs`:

```bash
KANMAN_CLI=$PWD/cli/dist/kanoogi.mjs KANOOGI_API=<address> mac/KanMan.app/Contents/MacOS/KanMan
```

(Run the app's program directly like this: `open` does not hand variables to the app.)

## Environment variables

| Variable | Meaning |
|---|---|
| `KANOOGI_API` | which Kanoogi to talk to (default `https://main.kanoogi.com`) |
| `KANOOGI_ORG` | which publisher, like `--org` |
| `KANOOGI_PUBLISHER_TOKEN` | a dashboard-made token, for CI: no sign-in needed |
| `KANOOGI_CREDENTIAL_STORE` | `file` to keep the sign-in in a file instead of the keychain |
| `KANOOGI_STATE_DIR` | where the CLI keeps its state (and the file store) |
| `KANOOGI_GITHUB_API` | another GitHub API (tests) |
| `GITHUB_TOKEN` | reads private repos for "commits to ship" (else `gh auth token`) |
| `KANMAN_CLI`, `KANMAN_NODE` | the Mac app: which CLI file and which Node to run |

## Commits

Small commits, each with its tests, written for a reader who does not know the history: say what
changed for a publisher and why.
