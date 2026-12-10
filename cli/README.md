# kanoogi

The Kanoogi publisher CLI. Run `kanoogi help` for every command and option, and see
[SCHEMA.md](SCHEMA.md) for the `--json` answers.

```
kanoogi login                 sign in in your browser (asks only to read)
kanoogi whoami | orgs         who you are, and your publishers
kanoogi games                 Production and Test for each game
kanoogi releases <game>       a game's releases
kanoogi sessions | health <game> | logs <game> | logs --session <id>
kanoogi support list | support get <ticket>
kanoogi logout                sign out and revoke the sign-in at Kanoogi
```

Where the sign-in is kept: the macOS Keychain; the Secret Service (`secret-tool`) on Linux; a
file only you can read elsewhere. In CI, set `KANOOGI_PUBLISHER_TOKEN` to a token made in the
publisher dashboard instead. `--org <slug>` (or `KANOOGI_ORG`) picks a publisher; `--api` (or
`KANOOGI_API`) another Kanoogi.

The refresh token is rotated on every renewal and Kanoogi revokes a sign-in whose old refresh
token is presented twice, so renewal is serialised across processes with a lock in the CLI's
state folder.
