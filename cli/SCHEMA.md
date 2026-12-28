# `kanoogi --json`: the answer schema (`kanoogi.cli/1`)

Every command run with `--json` prints exactly one JSON document on stdout. KanMan for Mac reads
nothing else, so this file is the contract: a field is never renamed or removed within
`kanoogi.cli/1`. New fields may appear. `test/cli.test.mjs` pins it.

## The envelope

Success (exit 0):

```json
{ "schema": "kanoogi.cli/1", "command": "games", "ok": true,
  "api": "https://main.kanoogi.com",
  "organization": { "id": "org_…", "slug": "my-studio", "name": "My Studio" },
  "data": { … } }
```

Failure:

```json
{ "schema": "kanoogi.cli/1", "command": "games", "ok": false,
  "error": { "code": "not_signed_in", "message": "Not signed in to https://main.kanoogi.com. Run kanoogi login." } }
```

| Exit | Meaning |
|---|---|
| 0 | ok |
| 1 | failed (see `error.code`) |
| 2 | usage: a bad command or option |
| 3 | not signed in, or the sign-in expired or was revoked: run `kanoogi login` |

Error codes include `not_signed_in`, `signin_expired`, `access_denied`, `login_timeout`,
`unknown_org`, `network`, `forbidden`, `usage`, `not_managed`, and any code the publishing API
returns (`not_found`, `unauthorized`, `forbidden`, …). Messages are for people; branch on the code.
An API message is passed on with its tool names turned into this CLI's commands and the
organization id dropped.

`organization` is the publisher the answer is about: `--org`, else the one chosen on the
Kanoogi page at sign-in. Login and logout carry `null`.

## `data`, per command

Times are ISO 8601 strings. A commit is a full 40-character SHA.

### `login`
`{ signedIn: true, api, store: "keychain"|"secret-service"|"file", scopes: [string], subject, organizations: [Organization] }`

### `logout`
`{ api, hadSignin: bool, revoked: bool }` (`revoked`: Kanoogi confirmed the sign-in is ended)

### `whoami`
`{ api, source: "signin"|"env", store, subject, scopes: [string], readOnly: bool, signedInAt, activeOrganization: Organization|null, organizations: [Organization & { roles: [string], owner: bool, permissions: [string] }] }`

### `orgs`
`{ active: string|null, organizations: [Organization & { roles, owner }] }`

### `games`
```
{ games: [ { id, slug, name, environments: [string],
             tracks: [Track],
             project: { path, repo: "owner/name"|null, branch: string|null, paths: string[] } | null,
             head: { branch, sha, date, subject } | null,
             repoProblem: string|null,
             desktop: Desktop | null } ],   // since 0.1.5; null unless the kanoogi.json names desktopBuilds or downloads
  unknownProjects: [ { path, game } ],
  projectProblems: [ { folder, code: "no_project"|"bad_project", message } ] }
```
A `--project` folder whose kanoogi.json cannot be read is listed in `projectProblems` and left
out; the games are still answered (since 0.1.4; before, one broken folder failed the command).

### `Desktop`
Builds a game makes and offers for download itself, outside Kanoogi's releases (a Mac installer on its own
download address), from the receipts in its folder, and what each public download actually serves.
```
{ builds: [DesktopBuild],          // newest first
  downloads: [ { platform, url,
                 status: "ok"|"missing"|"unreachable",
                 bytes: number|null, lastModified: string|null, crc32c: string|null,   // from the file's headers (HEAD only)
                 serving: { version, receipt, proof: "crc32c"|"size" } | null,         // the build it is; null: no receipt matches
                 problem: string|null } ],
  problems: [string] }             // receipts that could not be read; they are left out of builds
```
`proof: "size"` means the server gave no CRC-32C checksum and exactly one receipt has that size.

### `DesktopBuild`
A receipt as the game's repo keeps it (one JSON file per build, `"schema": "kanman.desktop-build/1"`), plus
`receipt`, its path in the game folder:
```
{ platform: "mac"|string, app: string|null, version, commit: string|null, builtAt: string|null,
  file: { name: string|null, bytes, sha256, crc32c: string|null },   // crc32c: base64 of the 4 bytes, big-endian
  signedBy: string|null, notarization: { id, stapled } | null,
  uploads: [ { url, at } ], receipt }
```

### `releases <game>`
```
{ game, tracks: [Track],
  releases: [ { releaseId, version, status, environmentId, createdAt, updatedAt, commit, tracks: ["production"|"test"|"preview"],
                profiles: [string],      // e.g. "web", "native_desktop"; [] when the release names none
                platforms: [string],     // where it plays: "Web", "Mac", "Windows", "Linux"
                packages: [Package],     // installable packages, [] for a release with none
                downloads: [Download],   // when the release is published: its download links
                client: { entry, totalBytes, files: [ { name, bytes, digest } ] } | null } ],  // the web client, null without one
  nextCursor: string|null,
  submission: { releaseId, version, status, submittedAt, updatedAt } | null,
  deployments: [ { track, releaseId, version, status, reason, updatedAt } ] }
```

### `Package`
```
{ target: "macos-arm64"|"macos-universal"|"windows-x64"|"linux-x64"|"linux-arm64"|string,
  platform: string,          // for people: "Mac (universal)", "Windows (x64)", ...; the target itself when unknown
  fileName: string|null, bytes: number|null, digest: string|null }   // digest: SHA-256, hex
```
Known targets come first, in the order above.

### `Download`
`Package & { url: string, primary: bool }`. `url` is absolute (on the Kanoogi site the CLI
talks to). It downloads the file for someone signed in to Kanoogi who may play the game (a
browser with their sign-in); anyone else gets 404. `primary` marks the store's first offer.

### `Track`
```
{ track: "production"|"test"|"preview", version, releaseId,
  commit: string|null,      // what the release was built from, when it records one
  madeAt: string|null,      // when the release was registered
  pinnedAt: string|null,    // when the track was pointed at it
  audience: string|null,    // "public", "game alpha", …
  deployment: { status, reason, updatedAt } | null,   // managed games
  platforms: [string],      // where the release plays: "Web", "Mac", "Windows", "Linux"
  packages: [Package],      // its installable packages; [] for a web-only release
  downloads: [Download],    // Production only: the published download links; [] otherwise
  primaryDownload: string|null,   // the target the store offers first
  waiting?: Waiting|null }  // games only, when a kanoogi.json names the repo
```

### `Waiting`
`{ kind: "commits", count, capped, byDate }` · `{ kind: "diverged", ahead }` · `{ kind: "repo_behind", count }` · `{ kind: "unknown", reason }`

`byDate: true` means the release records no commit, so `count` is the commits made on the branch
since the release was registered. `capped: true` means at least `count`. When the project names
`paths`, `count` is always by date and counts only commits touching those paths (`project.paths`;
empty means the whole repo), and `head` is the newest such commit.

### The server's own answers

These are the publishing API's answers, unchanged, under `data`. Their shape is the API's
(`kanoogi_*` tools at `/api/publishing/v1/mcp`):

| Command | `data` |
|---|---|
| `sessions [game]` | `kanoogi_server_sessions` (`sessions`, `serverTime`, `yourCredits`, …) |
| `health <game>` | `{ game, health: kanoogi_game_health, testUsage: kanoogi_test_usage \| { unavailable } }` |
| `logs <game>` | `kanoogi_game_logs` (`entries`, `available`, `truncated`, …). Only for a platform-managed game: health is asked first, and a game whose health says `managed: false` fails with `not_managed` (its logs are per session: `sessions <game>`, then `logs --session <id>`) |
| `logs --session <id>` | `kanoogi_server_session_logs` |
| `support list` | `kanoogi_support_list` (`items`, `nextCursor`) |
| `support get <ticket>` | `{ ticket: kanoogi_support_get, messages: kanoogi_support_messages }` |

## `builds status` (local, read-only)

### Game test activity

An optional `data.gameTests` array lists local game tests, independent of build
verdicts. It is absent for older controllers and when nothing matches. The
same game, repo and branch filter applies to `--project`. A test can be visible
without a build. The CLI reads `game-tests/activity.json` from the state
directory, with owner-only permissions, atomic replacement, a 512 KiB limit
and up to 32 distinct records. Invalid activity adds one to `rejected` and
leaves valid build reports available.

```json
{
  "schema": "kanman.game-tests/1",
  "tests": [{
    "id": "0123456789abcdef0123456789abcdef",
    "game": "sample", "repo": "studio/sample", "branch": "main",
    "title": "Input smoke test", "owner": "QA",
    "session": "codex://threads/12345678-1234-1234-1234-123456789abc",
    "machine": "local", "location": "window", "display": "Test window",
    "mode": "silent", "state": "running",
    "startedAt": 1798350000, "updatedAt": 1798350005,
    "clients": [{ "app": "Sample", "pid": 123 }]
  }]
}
```

Times are Unix seconds displayed in UTC. Job IDs are 32 lowercase hex
characters. Session links accept only the illustrated Codex UUID form.
Location is `window` or `device`. Mode is `silent`, `audio-test` or
`interactive`. State is `starting`, `running`, `retained`, `finished`,
`failed`, `cancelled` or `stale`. The CLI marks active states stale after
30 seconds without a heartbeat. Each job names up to four direct clients.
Running and retained tests must name at least one. PIDs describe the
original launch and never authorize a process action. Mode reports the
launcher's policy. The viewer does not measure speaker output.

A client may also report a display-only `url` for a headed browser window
and an integer `exitCode` once the supervisor observed that child exit
(negative for a signal on POSIX). Use a safe HTTP(S) launch URL, at most
500 characters, with a plain hostname, optional port and simple path.
No credentials, sensitive paths, queries or fragments. The URL identifies
the initial page. Visibility during play and closure of any separate test
server require operator confirmation. An absent exit code proves nothing
about whether a client remains open.

### Build snapshots

No account is required. The envelope has `organization: null`. The API field is unused.
`data` contains `builds` and a count of `rejected` files. Each item in `builds` is
one publisher-reported local snapshot, with a computed `status`. The CLI reads
`builds/<game>.json` in its state directory. Write UTF-8 JSON by atomic rename.
Use owner-only permissions (directory 0700, files 0600). Limit each file to
64 KiB, one target per game, up to 100 files. Use plain identifiers for labels.
No arbitrary log text, links, commands or credentials are accepted.

```json
{
  "schema": "kanman.build-status/1",
  "game": "sample",
  "repo": "studio/sample",
  "branch": "main",
  "target": "linux",
  "recipe": "full",
  "head": "0123456789abcdef0123456789abcdef01234567",
  "condition": "complete",
  "updatedAt": 1798300000,
  "jobs": [{
    "id": 17, "state": "passed", "updatedAt": 1798299980,
    "sha": "0123456789abcdef0123456789abcdef01234567",
    "counts": {"pass": 14, "fail": 0, "skipped": 2, "cancelled": 0},
    "checksum": "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
    "gates": {"compile": "passed", "tests": "passed"}
  }]
}
```

Timestamps are Unix seconds. `condition` is building, pending, busy, review, offline,
unavailable, paused or complete. Only offline and paused allow a null head. For
complete, the exact head must have a terminal passed or failed job. Its state
becomes `status`, otherwise `status` follows condition. A snapshot older than
six minutes always yields `stale`. Refresh even when the branch is idle.

Keep up to ten jobs newest first, with unique positive integer IDs and unique full
lowercase commit hashes. Queued, running and unavailable jobs omit counts, gates
and checksum. Passed and failed jobs require all three. Use a lowercase SHA-256
receipt digest and up to 100 named gate verdicts (passed, failed, incomplete).
Passing requires every reported gate passed, positive passes, zero failures and
zero cancellations. Failure needs at least one failed gate. The digest identifies
the publisher's evidence. The CLI has no access to the underlying logs.
